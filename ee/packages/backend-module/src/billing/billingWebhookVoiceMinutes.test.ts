import { describe, expect, it, vi } from "vitest";

import { PLAN_CATALOG } from "@radioso/plan-catalog";

import type { AutoTopUpSettingsRow } from "./autoTopUpRepository.js";
import type { BillingCustomerRepository } from "./billingCustomerRepository.js";
import { handleBillingWebhookEvent, type BillingWebhookHandlerDeps } from "./billingWebhookHandler.js";
import type { StripeChargeEventData, StripeCheckoutSessionEventData, StripeWebhookEvent } from "./stripeGateway.js";

const accountId = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const PACK_SECONDS = PLAN_CATALOG.voiceMinutes.packMinutes * 60;

const autoTopUpFakes = () => ({
  findById: vi.fn(async () => null),
  markPaid: vi.fn(async () => undefined),
  markFailed: vi.fn(async () => true),
  disable: vi.fn(async () => undefined),
  getSettings: vi.fn(async (): Promise<AutoTopUpSettingsRow | null> => null),
});

/** Only the event claim matters on these paths: no customer row is read or written. */
const createDeps = () => {
  const processed = new Set<string>();
  const repository = {
    markEventProcessed: vi.fn(async (claim: { eventId: string }) => !processed.has(claim.eventId) && Boolean(processed.add(claim.eventId))),
    withTransaction: async <T>(callback: (tx: BillingCustomerRepository) => Promise<T>): Promise<T> => callback(repository as unknown as BillingCustomerRepository),
  };
  // The ledger grants once per reference, as the real one does.
  const voiceGrants = new Set<string>();
  const usage = {
    assignProfile: vi.fn(async () => undefined),
    addCredits: vi.fn(async () => ({ credits: 300, applied: true })),
    addVoiceSeconds: vi.fn(async (input: { reference: string }) => {
      const applied = !voiceGrants.has(input.reference);
      voiceGrants.add(input.reference);
      return { balanceSeconds: PACK_SECONDS, applied };
    }),
    reverseCreditGrant: vi.fn(async () => ({ found: false as const })),
    reverseVoiceGrant: vi.fn(
      async (): Promise<{ found: true; reversedSeconds: number; unrecoverableSeconds: number } | { found: false }> => ({
        found: true,
        reversedSeconds: PACK_SECONDS,
        unrecoverableSeconds: 0,
      }),
    ),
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

const voicePackSession = (overrides: Partial<StripeCheckoutSessionEventData> = {}): StripeCheckoutSessionEventData => ({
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
  paymentStatus: "paid",
  metadata: { accountId, kind: "voice_minutes" },
  payment: null,
  ...overrides,
});

const voicePackCheckout = (eventId: string, overrides: Partial<StripeCheckoutSessionEventData> = {}): StripeWebhookEvent => ({
  id: eventId,
  type: "checkout.session.completed",
  session: voicePackSession(overrides),
});

const voiceAutoTopUpInvoice = (type: "invoice.paid" | "invoice.payment_failed", eventId: string): StripeWebhookEvent => ({
  id: eventId,
  type,
  invoice: {
    id: "in_voice",
    customerId: "cus_1",
    metadata: { radioso_kind: "auto_top_up", radioso_pack: "voice_minutes", account_id: accountId, auto_top_up_id: "atu_voice" },
    hostedInvoiceUrl: null,
  },
});

const voicePackCharge = (overrides: Partial<StripeChargeEventData> = {}): StripeChargeEventData => ({
  id: "ch_voice",
  amount: 5_000,
  amountRefunded: 5_000,
  amountDisputed: 0,
  purchase: { kind: "checkout_session", session: voicePackSession() },
  ...overrides,
});

describe("voice minutes bought through Stripe", () => {
  it("grants a bought voice pack as seconds on the balance, once per checkout session, and spends no conversation credits", async () => {
    const { deps, usage, auditRecord } = createDeps();

    const first = await handleBillingWebhookEvent(voicePackCheckout("evt_voice_1"), deps);
    const replay = await handleBillingWebhookEvent(voicePackCheckout("evt_voice_1"), deps);
    const secondSettlingEvent = await handleBillingWebhookEvent(
      { id: "evt_voice_2", type: "checkout.session.async_payment_succeeded", session: voicePackSession() },
      deps,
    );

    expect(first.outcome).toBe("voice_minutes_granted");
    expect(replay.outcome).toBe("duplicate");
    expect(secondSettlingEvent.outcome).toBe("already_granted");
    expect(usage.addVoiceSeconds).toHaveBeenCalledWith({ accountId, seconds: PACK_SECONDS, reference: "checkout_session:cs_voice", source: "purchase" });
    expect(usage.addCredits).not.toHaveBeenCalled();
    expect(auditRecord).toHaveBeenCalledOnce();
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({
      accountId,
      eventType: "billing.voice_minutes_granted",
      metadata: expect.objectContaining({ voiceMinutes: PLAN_CATALOG.voiceMinutes.packMinutes }),
    }));
  });

  it("grants a voice pack only once its money is in: nothing while a delayed payment processes, nothing for a free checkout", async () => {
    const { deps, usage } = createDeps();

    const processing = await handleBillingWebhookEvent(voicePackCheckout("evt_voice_unpaid", { paymentStatus: "unpaid" }), deps);
    const failed = await handleBillingWebhookEvent(
      { id: "evt_voice_failed_debit", type: "checkout.session.async_payment_failed", session: voicePackSession({ paymentStatus: "unpaid" }) },
      deps,
    );
    const free = await handleBillingWebhookEvent(
      voicePackCheckout("evt_voice_free", { id: "cs_voice_free", paymentStatus: "no_payment_required" }),
      deps,
    );
    expect([processing.outcome, failed.outcome, free.outcome]).toEqual(["pack_grant_skipped", "pack_grant_skipped", "free_pack_refused"]);
    expect(usage.addVoiceSeconds).not.toHaveBeenCalled();

    const settled = await handleBillingWebhookEvent(
      { id: "evt_voice_settled", type: "checkout.session.async_payment_succeeded", session: voicePackSession() },
      deps,
    );
    expect(settled.outcome).toBe("voice_minutes_granted");
    expect(usage.addVoiceSeconds).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reference: "checkout_session:cs_voice" }));
  });

  it("recognises a voice pack by its checkout's kind, even after the pack price's lookup key moved", async () => {
    const { deps, usage } = createDeps();

    const result = await handleBillingWebhookEvent(voicePackCheckout("evt_voice_moved", { priceLookupKey: "radioso_voice_minutes_next" }), deps);

    expect(result.outcome).toBe("voice_minutes_granted");
    expect(usage.addVoiceSeconds).toHaveBeenCalledOnce();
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

describe("refunded and disputed voice packs", () => {
  it("a refunded voice pack gives back its unspent minutes on the voice ledger and audits what was already spent", async () => {
    const { deps, usage, auditRecord } = createDeps();
    usage.reverseVoiceGrant.mockResolvedValueOnce({ found: true, reversedSeconds: 600, unrecoverableSeconds: 300 });

    const result = await handleBillingWebhookEvent(
      { id: "evt_voice_refund", type: "charge.refunded", charge: voicePackCharge({ amountRefunded: 2_500 }) },
      deps,
    );

    expect(result.outcome).toBe("pack_reversal_partial");
    expect(usage.reverseVoiceGrant).toHaveBeenCalledWith({ accountId, reference: "checkout_session:cs_voice", share: 0.5 });
    expect(usage.reverseCreditGrant).not.toHaveBeenCalled();
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({
      accountId,
      eventType: "billing.pack_reversed",
      eventStatus: "failure",
      metadata: expect.objectContaining({ pack: "voice_minutes", reversedVoiceSeconds: 600, unrecoverableVoiceSeconds: 300 }),
    }));
  });

  it("a refunded voice auto top-up reverses that invoice's voice grant", async () => {
    const { deps, usage } = createDeps();
    const charge = voicePackCharge({
      purchase: {
        kind: "invoice",
        invoice: {
          id: "in_voice",
          customerId: "cus_1",
          metadata: { radioso_kind: "auto_top_up", radioso_pack: "voice_minutes", account_id: accountId, auto_top_up_id: "atu_voice" },
          hostedInvoiceUrl: null,
        },
      },
    });

    const result = await handleBillingWebhookEvent({ id: "evt_voice_auto_refund", type: "charge.refunded", charge }, deps);

    expect(result.outcome).toBe("pack_reversed");
    expect(usage.reverseVoiceGrant).toHaveBeenCalledWith({ accountId, reference: "auto_top_up:in_voice", share: 1 });
  });

  it("a disputed voice pack turns off every auto top-up charging that card, and audits each", async () => {
    const { deps, usage, autoTopUps, auditRecord } = createDeps();
    autoTopUps.voice_minutes.getSettings.mockResolvedValue({ enabled: true } as AutoTopUpSettingsRow);
    autoTopUps.conversations.getSettings.mockResolvedValue({ enabled: true } as AutoTopUpSettingsRow);

    const result = await handleBillingWebhookEvent(
      {
        id: "evt_voice_dispute",
        type: "charge.dispute.funds_withdrawn",
        dispute: { id: "dp_voice", charge: voicePackCharge({ amountRefunded: 0, amountDisputed: 5_000 }) },
      },
      deps,
    );

    expect(result.outcome).toBe("pack_reversed");
    expect(usage.reverseVoiceGrant).toHaveBeenCalledWith({ accountId, reference: "checkout_session:cs_voice", share: 1 });
    expect(autoTopUps.voice_minutes.disable).toHaveBeenCalledWith({ accountId, reason: "payment_disputed" });
    expect(autoTopUps.conversations.disable).toHaveBeenCalledWith({ accountId, reason: "payment_disputed" });
    for (const pack of ["voice_minutes", "conversations"]) {
      expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({
        accountId,
        eventType: "billing.auto_top_up_disabled",
        metadata: expect.objectContaining({ eventId: "evt_voice_dispute", pack, reason: "payment_disputed" }),
      }));
    }
  });

  it("a voice pack refunded before its grant landed is granted and reversed in the same step", async () => {
    const { deps, usage } = createDeps();

    const result = await handleBillingWebhookEvent(
      voicePackCheckout("evt_voice_late", { payment: { id: "ch_voice", amount: 5_000, amountRefunded: 5_000, amountDisputed: 0 } }),
      deps,
    );

    expect(result.outcome).toBe("voice_minutes_granted");
    expect(usage.addVoiceSeconds).toHaveBeenCalledWith(expect.objectContaining({ reference: "checkout_session:cs_voice" }));
    expect(usage.reverseVoiceGrant).toHaveBeenCalledWith({ accountId, reference: "checkout_session:cs_voice", share: 1 });
  });
});
