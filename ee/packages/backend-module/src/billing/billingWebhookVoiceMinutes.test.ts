import { describe, expect, it, vi } from "vitest";

import { PLAN_CATALOG } from "@radioso/plan-catalog";

import type { BillingCustomerRepository } from "./billingCustomerRepository.js";
import { handleBillingWebhookEvent, type BillingWebhookHandlerDeps } from "./billingWebhookHandler.js";
import type { StripeWebhookEvent } from "./stripeGateway.js";

const accountId = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const PACK_SECONDS = PLAN_CATALOG.voiceMinutes.packMinutes * 60;

const autoTopUpFakes = () => ({
  findById: vi.fn(async () => null),
  markPaid: vi.fn(async () => undefined),
  markFailed: vi.fn(async () => true),
  disable: vi.fn(async () => undefined),
});

/** Only the event claim matters on these paths: no customer row is read or written. */
const createDeps = () => {
  const processed = new Set<string>();
  const repository = {
    markEventProcessed: vi.fn(async (claim: { eventId: string }) => !processed.has(claim.eventId) && Boolean(processed.add(claim.eventId))),
    withTransaction: async <T>(callback: (tx: BillingCustomerRepository) => Promise<T>): Promise<T> => callback(repository as unknown as BillingCustomerRepository),
  };
  const usage = {
    assignProfile: vi.fn(async () => undefined),
    addCredits: vi.fn(async () => ({ credits: 300, applied: true })),
    addVoiceSeconds: vi.fn(async () => ({ balanceSeconds: PACK_SECONDS, applied: true })),
  };
  const autoTopUps = { conversations: autoTopUpFakes(), voice_minutes: autoTopUpFakes() };
  const noticeMailSend = vi.fn(async () => ({ dispatched: true }));
  const auditRecord = vi.fn(async () => undefined);
  const deps: BillingWebhookHandlerDeps = {
    repository: repository as unknown as BillingCustomerRepository,
    usage,
    gateway: { getProduct: vi.fn(async () => null), voidInvoice: vi.fn(async () => undefined) },
    autoTopUps,
    noticeMail: { send: noticeMailSend },
    accountAdministrators: { list: vi.fn(async () => [{ email: "owner@example.com", displayName: "Owner" }]) },
    audit: { record: auditRecord },
    logger: { info: vi.fn(), warn: vi.fn() },
    appBaseUrl: "https://app.example.com",
  };
  return { deps, usage, autoTopUps, noticeMailSend, auditRecord };
};

const voicePackCheckout = (eventId: string): StripeWebhookEvent => ({
  id: eventId,
  type: "checkout.session.completed",
  session: {
    id: "cs_voice",
    mode: "payment",
    customerId: "cus_1",
    clientReferenceId: accountId,
    subscriptionId: null,
    priceId: "price_voice",
    priceLookupKey: PLAN_CATALOG.voiceMinutes.stripeLookupKey,
    productId: null,
    interval: null,
    currentPeriodEnd: null,
  },
});

const voiceAutoTopUpInvoice = (type: "invoice.paid" | "invoice.payment_failed", eventId: string): StripeWebhookEvent =>
  ({
    id: eventId,
    type,
    invoice: {
      id: "in_voice",
      customerId: "cus_1",
      metadata: { radioso_kind: "auto_top_up", radioso_pack: "voice_minutes", account_id: accountId, auto_top_up_id: "atu_voice" },
      hostedInvoiceUrl: null,
    },
  }) as StripeWebhookEvent;

describe("voice minutes bought through Stripe", () => {
  it("grants a bought voice pack as seconds on the balance, once per event, and spends no conversation credits", async () => {
    const { deps, usage, auditRecord } = createDeps();

    const first = await handleBillingWebhookEvent(voicePackCheckout("evt_voice_1"), deps);
    const replay = await handleBillingWebhookEvent(voicePackCheckout("evt_voice_1"), deps);

    expect(first.outcome).toBe("voice_minutes_granted");
    expect(replay.outcome).toBe("duplicate");
    expect(usage.addVoiceSeconds).toHaveBeenCalledOnce();
    expect(usage.addVoiceSeconds).toHaveBeenCalledWith({ accountId, seconds: PACK_SECONDS, reference: "evt_voice_1", source: "purchase" });
    expect(usage.addCredits).not.toHaveBeenCalled();
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({
      accountId,
      eventType: "billing.voice_minutes_granted",
      metadata: expect.objectContaining({ voiceMinutes: PLAN_CATALOG.voiceMinutes.packMinutes }),
    }));
  });

  it("settles a paid voice auto top-up on the voice pack's own row", async () => {
    const { deps, usage, autoTopUps } = createDeps();

    const result = await handleBillingWebhookEvent(voiceAutoTopUpInvoice("invoice.paid", "evt_voice_paid"), deps);

    expect(result.outcome).toBe("auto_top_up_paid");
    expect(usage.addVoiceSeconds).toHaveBeenCalledWith({ accountId, seconds: PACK_SECONDS, reference: "auto_top_up:in_voice", source: "auto_top_up" });
    expect(autoTopUps.voice_minutes.markPaid).toHaveBeenCalledWith("atu_voice");
    expect(autoTopUps.conversations.markPaid).not.toHaveBeenCalled();
  });

  it("turns off voice auto top-up alone when its charge fails, and says so", async () => {
    const { deps, autoTopUps, noticeMailSend } = createDeps();

    const result = await handleBillingWebhookEvent(voiceAutoTopUpInvoice("invoice.payment_failed", "evt_voice_failed"), deps);

    expect(result.outcome).toBe("auto_top_up_failed");
    expect(autoTopUps.voice_minutes.disable).toHaveBeenCalledWith({ accountId, reason: "payment_failed" });
    expect(autoTopUps.conversations.disable).not.toHaveBeenCalled();
    expect(noticeMailSend).toHaveBeenCalledWith(expect.objectContaining({ subject: "Voice auto top-up is off", kind: "billing_notice" }));
  });
});
