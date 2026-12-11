import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

import { PLAN_CATALOG, findPlan } from "@radioso/plan-catalog";

import type {
  BillingCustomerPatch,
  BillingCustomerRepository,
  BillingCustomerRow,
  ProcessedEventClaim,
} from "./billingCustomerRepository.js";
import type { AutoTopUpRepository, AutoTopUpSettingsRow } from "./autoTopUpRepository.js";
import type { CreditGrantReversal } from "../usageLimits/creditLedger.js";
import { handleBillingWebhookEvent, type BillingWebhookHandlerDeps } from "./billingWebhookHandler.js";
import {
  STRIPE_WEBHOOK_EVENT_TYPES,
  type StripeChargeEventData,
  type StripeCheckoutSessionEventData,
  type StripeHandledWebhookEventType,
  type StripeWebhookEvent,
} from "./stripeGateway.js";

/** In-memory fake. `withTransaction` runs the callback against the same fake (no real rollback --
 *  transactional atomicity is covered by `billingCustomerRepository.integration.test.ts`). */
class FakeBillingCustomerRepository implements BillingCustomerRepository {
  rows = new Map<string, BillingCustomerRow>();
  processedEvents = new Set<string>();

  async findByAccount(accountId: string): Promise<BillingCustomerRow | null> {
    return this.rows.get(accountId) ?? null;
  }

  async findByStripeCustomer(stripeCustomerId: string): Promise<BillingCustomerRow | null> {
    for (const row of this.rows.values()) {
      if (row.stripeCustomerId === stripeCustomerId) {
        return row;
      }
    }
    return null;
  }

  async upsertCustomer(patch: BillingCustomerPatch): Promise<BillingCustomerRow> {
    const hasOwn = (key: keyof BillingCustomerPatch): boolean =>
      Object.prototype.hasOwnProperty.call(patch, key);
    const existing = this.rows.get(patch.accountId);
    const now = new Date();
    const row: BillingCustomerRow = {
      accountId: patch.accountId,
      stripeCustomerId: patch.stripeCustomerId,
      stripeSubscriptionId: hasOwn("stripeSubscriptionId")
        ? patch.stripeSubscriptionId ?? null
        : existing?.stripeSubscriptionId ?? null,
      priceId: hasOwn("priceId") ? patch.priceId ?? null : existing?.priceId ?? null,
      interval: hasOwn("interval") ? patch.interval ?? null : existing?.interval ?? null,
      status: hasOwn("status") ? patch.status ?? "none" : existing?.status ?? "none",
      billingEmail: hasOwn("billingEmail") ? patch.billingEmail ?? null : existing?.billingEmail ?? null,
      currentPeriodEnd: hasOwn("currentPeriodEnd")
        ? patch.currentPeriodEnd ?? null
        : existing?.currentPeriodEnd ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.rows.set(patch.accountId, row);
    return row;
  }

  async markEventProcessed(claim: ProcessedEventClaim): Promise<boolean> {
    if (this.processedEvents.has(claim.eventId)) {
      return false;
    }
    this.processedEvents.add(claim.eventId);
    return true;
  }

  async withTransaction<T>(callback: (tx: BillingCustomerRepository) => Promise<T>): Promise<T> {
    return callback(this);
  }
}

const createDeps = (overrides: Partial<BillingWebhookHandlerDeps> = {}): {
  deps: BillingWebhookHandlerDeps;
  repository: FakeBillingCustomerRepository;
  assignProfile: ReturnType<typeof vi.fn>;
  addCredits: ReturnType<typeof vi.fn>;
  reverseCreditGrant: ReturnType<typeof vi.fn>;
  getProduct: ReturnType<typeof vi.fn>;
  autoTopUpRows: Map<string, { status: "pending" | "paid" | "failed" }>;
  findAutoTopUpById: ReturnType<typeof vi.fn>;
  markPaid: ReturnType<typeof vi.fn>;
  markFailed: ReturnType<typeof vi.fn>;
  disableAutoTopUp: ReturnType<typeof vi.fn>;
  getAutoTopUpSettings: ReturnType<typeof vi.fn>;
  voidInvoice: ReturnType<typeof vi.fn>;
  noticeMailSend: ReturnType<typeof vi.fn>;
  accountAdministratorsList: ReturnType<typeof vi.fn>;
  auditRecord: ReturnType<typeof vi.fn>;
  logger: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };
} => {
  const repository = new FakeBillingCustomerRepository();
  const assignProfile = vi.fn(async () => undefined);
  const addCredits = vi.fn(async () => ({ credits: 300, applied: true }));
  const reverseCreditGrant = vi.fn(
    async (): Promise<CreditGrantReversal> => ({ found: true, reversedConversations: 300, unrecoverableConversations: 0 }),
  );
  const getProduct = vi.fn(async (id: string) => ({ id, metadata: {} }));
  const autoTopUpRows = new Map<string, { status: "pending" | "paid" | "failed" }>();
  const findAutoTopUpById = vi.fn(async (id: string) => {
    const row = autoTopUpRows.get(id);
    return row ? ({ ...row } as unknown as Awaited<ReturnType<AutoTopUpRepository["findById"]>>) : null;
  });
  const markPaid = vi.fn(async () => undefined);
  const markFailed = vi.fn(async () => true);
  const disableAutoTopUp = vi.fn(async () => undefined);
  const getAutoTopUpSettings = vi.fn(async (): Promise<Pick<AutoTopUpSettingsRow, "enabled"> | null> => null);
  const voidInvoice = vi.fn(async () => undefined);
  const noticeMailSend = vi.fn(async () => ({ dispatched: true }));
  const accountAdministratorsList = vi.fn(async () => [{ email: "owner@example.com", displayName: "Owner" }]);
  const auditRecord = vi.fn(async () => undefined);
  const logger = { info: vi.fn(), warn: vi.fn() };

  const deps: BillingWebhookHandlerDeps = {
    repository,
    usage: {
      assignProfile,
      addCredits,
      addVoiceSeconds: vi.fn(async () => ({ balanceSeconds: 0, applied: true })),
      reverseCreditGrant,
      reverseVoiceGrant: vi.fn(async () => ({ found: false as const })),
    },
    gateway: { getProduct, voidInvoice },
    autoTopUps: {
      conversations: {
        findById: findAutoTopUpById,
        markPaid,
        markFailed,
        disable: disableAutoTopUp,
        getSettings: getAutoTopUpSettings as unknown as AutoTopUpRepository["getSettings"],
      },
      voice_minutes: {
        findById: vi.fn(async () => null),
        markPaid: vi.fn(),
        markFailed: vi.fn(async () => false),
        disable: vi.fn(),
        getSettings: vi.fn(async () => null),
      },
    },
    noticeMail: { send: noticeMailSend },
    accountAdministrators: { list: accountAdministratorsList },
    audit: { record: auditRecord },
    logger,
    appBaseUrl: "https://app.example.com",
    ...overrides,
  };
  return {
    deps,
    repository,
    assignProfile,
    addCredits,
    reverseCreditGrant,
    getProduct,
    autoTopUpRows,
    findAutoTopUpById,
    markPaid,
    markFailed,
    disableAutoTopUp,
    getAutoTopUpSettings,
    voidInvoice,
    noticeMailSend,
    accountAdministratorsList,
    auditRecord,
    logger,
  };
};

const satellitePlan = PLAN_CATALOG.plans.find((plan) => plan.id === "satellite")!;
const planetPlan = PLAN_CATALOG.plans.find((plan) => plan.id === "planet")!;

/** A one-off top-up pack checkout; tests override what the scenario turns on. */
const packSession = (
  overrides: Partial<StripeCheckoutSessionEventData> & Pick<StripeCheckoutSessionEventData, "clientReferenceId">,
): StripeCheckoutSessionEventData => ({
  id: "cs_pack",
  mode: "payment",
  customerId: "cus_1",
  subscriptionId: null,
  priceId: "price_topup",
  priceLookupKey: PLAN_CATALOG.topUp.stripeLookupKey,
  productId: null,
  interval: null,
  currentPeriodEnd: null,
  paymentStatus: "paid",
  metadata: { kind: "topup" },
  payment: null,
  ...overrides,
});

/** The charge behind a pack checkout, fully refunded unless the test says otherwise. */
const packCharge = (accountId: string, overrides: Partial<StripeChargeEventData> = {}): StripeChargeEventData => ({
  id: "ch_pack",
  amount: 5_000,
  amountRefunded: 5_000,
  amountDisputed: 0,
  purchase: { kind: "checkout_session", session: packSession({ clientReferenceId: accountId }) },
  ...overrides,
});

/** Every test that triggers a best-effort branded email awaits the handler's own promise, which
 *  already awaits `sendBillingNotice` internally before returning -- no extra flush needed. */
describe("handleBillingWebhookEvent", () => {
  let accountId: string;

  beforeEach(() => {
    accountId = randomUUID();
  });

  it("checkout.session.completed (subscription) upserts the customer row, assigns the plan, and emails the plan change", async () => {
    const { deps, repository, assignProfile, auditRecord, getProduct, noticeMailSend } = createDeps();
    getProduct.mockResolvedValueOnce({ id: "prod_satellite", metadata: { plan: "satellite" } });
    repository.rows.set(accountId, {
      accountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      priceId: null,
      interval: null,
      status: "none",
      billingEmail: "billing@example.com",
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const event: StripeWebhookEvent = {
      id: "evt_1",
      type: "checkout.session.completed",
      session: {
        id: "cs_1",
        mode: "subscription",
        customerId: "cus_1",
        clientReferenceId: accountId,
        subscriptionId: "sub_1",
        priceId: satellitePlan.stripe!.monthLookupKey,
        priceLookupKey: satellitePlan.stripe!.monthLookupKey,
        productId: "prod_satellite",
        interval: "month",
        currentPeriodEnd: 1_700_000_000,
        paymentStatus: "paid",
        metadata: {},
        payment: null,
      },
    };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("plan_assigned");
    expect(assignProfile).toHaveBeenCalledWith(accountId, "satellite");
    expect(repository.rows.get(accountId)?.status).toBe("active");
    expect(repository.rows.get(accountId)?.stripeSubscriptionId).toBe("sub_1");
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ accountId, eventType: "billing.plan_assigned" }),
    );
    // Owners/admins only -- never the Stripe customer's billing email, even though one is set.
    expect(noticeMailSend).toHaveBeenCalledTimes(1);
    expect(noticeMailSend).toHaveBeenCalledWith(
      expect.objectContaining({ to: "owner@example.com", kind: "billing_notice" }),
    );
    const content = noticeMailSend.mock.calls[0][0].content;
    expect(content.paragraphs.join(" ")).toContain(`Satellite: ${satellitePlan.monthlyConversations} conversations a month`);
  });

  it("checkout.session.completed (payment, paid) grants the catalog's top-up credits once per checkout session", async () => {
    const { deps, addCredits, auditRecord } = createDeps();

    const event: StripeWebhookEvent = {
      id: "evt_2",
      type: "checkout.session.completed",
      session: {
        id: "cs_2",
        mode: "payment",
        customerId: "cus_1",
        clientReferenceId: accountId,
        subscriptionId: null,
        priceId: "price_topup",
        priceLookupKey: PLAN_CATALOG.topUp.stripeLookupKey,
        productId: null,
        interval: null,
        currentPeriodEnd: null,
        paymentStatus: "paid",
        metadata: { kind: "topup" },
        payment: null,
      },
    };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("credits_granted");
    expect(addCredits).toHaveBeenCalledWith({
      accountId,
      conversations: PLAN_CATALOG.topUp.conversations,
      reference: "checkout_session:cs_2",
    });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ accountId, eventType: "billing.credits_granted" }),
    );
  });

  it("customer.subscription.updated assigns the new plan and emails the plan change when the price changed", async () => {
    const { deps, repository, assignProfile, getProduct, noticeMailSend } = createDeps();
    repository.rows.set(accountId, {
      accountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      priceId: satellitePlan.stripe!.monthLookupKey,
      interval: "month",
      status: "active",
      billingEmail: "owner@example.com",
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    getProduct.mockResolvedValueOnce({ id: "prod_planet", metadata: { plan: "planet" } });

    const event: StripeWebhookEvent = {
      id: "evt_3",
      type: "customer.subscription.updated",
      subscription: {
        id: "sub_1",
        customerId: "cus_1",
        status: "active",
        priceId: planetPlan.stripe!.monthLookupKey,
        productId: "prod_planet",
        interval: "month",
        currentPeriodEnd: 1_700_100_000,
      },
    };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("plan_assigned");
    expect(assignProfile).toHaveBeenCalledWith(accountId, "planet");
    expect(repository.rows.get(accountId)?.priceId).toBe(planetPlan.stripe!.monthLookupKey);
    expect(noticeMailSend).toHaveBeenCalledWith(expect.objectContaining({ to: "owner@example.com" }));
  });

  it("customer.subscription.updated only syncs the row when the price is unchanged, and sends no email", async () => {
    const { deps, assignProfile, noticeMailSend } = createDeps();
    const { repository } = createDeps();
    repository.rows.set(accountId, {
      accountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      priceId: satellitePlan.stripe!.monthLookupKey,
      interval: "month",
      status: "active",
      billingEmail: null,
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    deps.repository = repository;

    const event: StripeWebhookEvent = {
      id: "evt_4",
      type: "customer.subscription.updated",
      subscription: {
        id: "sub_1",
        customerId: "cus_1",
        status: "active",
        priceId: satellitePlan.stripe!.monthLookupKey,
        productId: "prod_satellite",
        interval: "month",
        currentPeriodEnd: 1_700_200_000,
      },
    };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("subscription_updated");
    expect(assignProfile).not.toHaveBeenCalled();
    expect(noticeMailSend).not.toHaveBeenCalled();
  });

  it("customer.subscription.deleted returns the account to the catalog's default plan and emails that the subscription ended", async () => {
    const { deps, repository, assignProfile, auditRecord, noticeMailSend } = createDeps();
    repository.rows.set(accountId, {
      accountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      priceId: satellitePlan.stripe!.monthLookupKey,
      interval: "month",
      status: "active",
      billingEmail: "owner@example.com",
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const event: StripeWebhookEvent = {
      id: "evt_5",
      type: "customer.subscription.deleted",
      subscription: {
        id: "sub_1",
        customerId: "cus_1",
        status: "canceled",
        priceId: null,
        productId: null,
        interval: null,
        currentPeriodEnd: null,
      },
    };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("subscription_canceled");
    expect(assignProfile).toHaveBeenCalledWith(accountId, PLAN_CATALOG.defaultPlanId);
    expect(repository.rows.get(accountId)?.status).toBe("canceled");
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ accountId, eventType: "billing.subscription_canceled" }),
    );
    expect(noticeMailSend).toHaveBeenCalledWith(expect.objectContaining({ to: "owner@example.com" }));
    const content = noticeMailSend.mock.calls[0][0].content;
    const defaultPlan = findPlan(PLAN_CATALOG.defaultPlanId)!;
    expect(content.paragraphs.join(" ")).toContain(`${defaultPlan.name}: ${defaultPlan.monthlyConversations} conversations a month`);
  });

  it("invoice.paid (subscription) sets the row active and never assigns a plan or sends an email", async () => {
    const { deps, repository, assignProfile, noticeMailSend } = createDeps();
    repository.rows.set(accountId, {
      accountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      priceId: satellitePlan.stripe!.monthLookupKey,
      interval: "month",
      status: "past_due",
      billingEmail: "owner@example.com",
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const event: StripeWebhookEvent = {
      id: "evt_6",
      type: "invoice.paid",
      invoice: { id: "in_1", customerId: "cus_1", metadata: {}, hostedInvoiceUrl: null },
    };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("active");
    expect(repository.rows.get(accountId)?.status).toBe("active");
    expect(assignProfile).not.toHaveBeenCalled();
    expect(noticeMailSend).not.toHaveBeenCalled();
  });

  it("invoice.payment_failed (subscription) marks past_due, emails owners/admins only, and never downgrades", async () => {
    const { deps, repository, assignProfile, auditRecord, noticeMailSend } = createDeps();
    repository.rows.set(accountId, {
      accountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      priceId: satellitePlan.stripe!.monthLookupKey,
      interval: "month",
      status: "active",
      billingEmail: "billing@example.com",
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const event: StripeWebhookEvent = {
      id: "evt_7",
      type: "invoice.payment_failed",
      invoice: { id: "in_2", customerId: "cus_1", metadata: {}, hostedInvoiceUrl: null },
    };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("payment_failed");
    expect(repository.rows.get(accountId)?.status).toBe("past_due");
    expect(assignProfile).not.toHaveBeenCalled();
    // Owners/admins only -- never the Stripe customer's billing email, even though one is set.
    expect(noticeMailSend).toHaveBeenCalledTimes(1);
    expect(noticeMailSend).toHaveBeenCalledWith(expect.objectContaining({ to: "owner@example.com" }));
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ accountId, eventType: "billing.payment_failed" }),
    );
  });

  it("invoice.payment_failed never fails the webhook when the notice email itself errors", async () => {
    const { deps, repository, logger } = createDeps({
      noticeMail: { send: vi.fn(async () => { throw new Error("mail provider rejected owner@example.com"); }) },
    });
    repository.rows.set(accountId, {
      accountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      priceId: null,
      interval: null,
      status: "active",
      billingEmail: null,
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const event: StripeWebhookEvent = {
      id: "evt_8b",
      type: "invoice.payment_failed",
      invoice: { id: "in_3b", customerId: "cus_1", metadata: {}, hostedInvoiceUrl: null },
    };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("payment_failed");
    // The error itself, which the app logger's serializer reduces to its class and code: the
    // provider's message names the recipient.
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ accountId, eventId: "evt_8b", err: expect.any(Error) }),
      "billing notice email failed",
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("owner@example.com");
  });

  it("returns unmapped_price and warns when the product has no catalog plan metadata", async () => {
    const { deps, assignProfile, logger } = createDeps();

    const event: StripeWebhookEvent = {
      id: "evt_9",
      type: "checkout.session.completed",
      session: {
        id: "cs_9",
        mode: "subscription",
        customerId: "cus_1",
        clientReferenceId: accountId,
        subscriptionId: "sub_9",
        priceId: "price_unknown",
        priceLookupKey: "price_unknown",
        productId: "prod_unknown",
        interval: "month",
        currentPeriodEnd: null,
        paymentStatus: "paid",
        metadata: {},
        payment: null,
      },
    };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("unmapped_price");
    expect(assignProfile).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "unmapped_price" }),
      expect.any(String),
    );
  });

  it("returns unknown_customer and warns when no row matches the Stripe customer id", async () => {
    const { deps, logger } = createDeps();

    const event: StripeWebhookEvent = {
      id: "evt_10",
      type: "invoice.paid",
      invoice: { id: "in_4", customerId: "cus_unrecognized", metadata: {}, hostedInvoiceUrl: null },
    };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("unknown_customer");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "unknown_customer" }),
      expect.any(String),
    );
  });

  it("replaying the same event id is a no-op the second time", async () => {
    const { deps, addCredits, auditRecord } = createDeps();
    const event: StripeWebhookEvent = {
      id: "evt_11",
      type: "checkout.session.completed",
      session: {
        id: "cs_11",
        mode: "payment",
        customerId: "cus_1",
        clientReferenceId: accountId,
        subscriptionId: null,
        priceId: "price_topup",
        priceLookupKey: PLAN_CATALOG.topUp.stripeLookupKey,
        productId: null,
        interval: null,
        currentPeriodEnd: null,
        paymentStatus: "paid",
        metadata: { kind: "topup" },
        payment: null,
      },
    };

    const first = await handleBillingWebhookEvent(event, deps);
    const second = await handleBillingWebhookEvent(event, deps);

    expect(first.outcome).toBe("credits_granted");
    expect(second.outcome).toBe("duplicate");
    expect(addCredits).toHaveBeenCalledTimes(1);
    expect(auditRecord).toHaveBeenCalledTimes(1);
  });

  it("acts on every event type the webhook endpoint subscribes to", async () => {
    // The typed payload union and the subscribed list name the same event types...
    type TypedEventType<E> = E extends { type: infer K extends string } ? (string extends K ? never : K) : never;
    expectTypeOf<TypedEventType<StripeWebhookEvent>>().toEqualTypeOf<StripeHandledWebhookEventType>();

    // ...and the handler acts on each of them. Keyed by the list, so a type added there without a
    // payload here fails to compile.
    const customerId = "cus_unknown";
    const subscription = {
      id: "sub_1",
      customerId,
      status: "active",
      priceId: null,
      productId: null,
      interval: null,
      currentPeriodEnd: null,
    };
    const events: { [K in StripeHandledWebhookEventType]: Extract<StripeWebhookEvent, { type: K }> } = {
      "checkout.session.completed": {
        id: "evt_sub_1",
        type: "checkout.session.completed",
        session: {
          id: "cs_1",
          mode: "subscription",
          customerId,
          clientReferenceId: null,
          subscriptionId: null,
          priceId: null,
          priceLookupKey: null,
          productId: null,
          interval: null,
          currentPeriodEnd: null,
          paymentStatus: "paid",
          metadata: {},
          payment: null,
        },
      },
      "customer.subscription.updated": { id: "evt_sub_2", type: "customer.subscription.updated", subscription },
      "customer.subscription.deleted": { id: "evt_sub_3", type: "customer.subscription.deleted", subscription },
      "invoice.paid": { id: "evt_sub_4", type: "invoice.paid", invoice: { id: "in_1", customerId, metadata: {}, hostedInvoiceUrl: null } },
      "invoice.payment_failed": {
        id: "evt_sub_5",
        type: "invoice.payment_failed",
        invoice: { id: "in_2", customerId, metadata: {}, hostedInvoiceUrl: null },
      },
      "checkout.session.async_payment_succeeded": {
        id: "evt_sub_6",
        type: "checkout.session.async_payment_succeeded",
        session: packSession({ clientReferenceId: null }),
      },
      "checkout.session.async_payment_failed": {
        id: "evt_sub_7",
        type: "checkout.session.async_payment_failed",
        session: packSession({ clientReferenceId: null }),
      },
      "charge.refunded": { id: "evt_sub_8", type: "charge.refunded", charge: packCharge(accountId) },
      "charge.dispute.funds_withdrawn": {
        id: "evt_sub_9",
        type: "charge.dispute.funds_withdrawn",
        dispute: { id: "dp_1", charge: packCharge(accountId, { amountRefunded: 0, amountDisputed: 5_000 }) },
      },
    };

    for (const type of STRIPE_WEBHOOK_EVENT_TYPES) {
      const { deps } = createDeps();
      const result = await handleBillingWebhookEvent(events[type], deps);
      expect(result.outcome, type).not.toBe("ignored");
    }
  });

  it("ignores event types outside the billing table without touching the repository", async () => {
    const { deps, repository } = createDeps();
    const claimSpy = vi.spyOn(repository, "markEventProcessed");

    const event: StripeWebhookEvent = { id: "evt_12", type: "payment_intent.succeeded" };

    const result = await handleBillingWebhookEvent(event, deps);

    expect(result.outcome).toBe("ignored");
    expect(claimSpy).not.toHaveBeenCalled();
  });

  describe("prepaid packs: settled payment only, refunds and disputes taken back", () => {
    it("checkout.session.completed with a delayed payment still processing grants nothing yet", async () => {
      const { deps, repository, addCredits, auditRecord, logger } = createDeps();
      const claimSpy = vi.spyOn(repository, "markEventProcessed");

      const result = await handleBillingWebhookEvent(
        { id: "evt_unpaid", type: "checkout.session.completed", session: packSession({ clientReferenceId: accountId, paymentStatus: "unpaid" }) },
        deps,
      );

      expect(result.outcome).toBe("pack_grant_skipped");
      expect(addCredits).not.toHaveBeenCalled();
      expect(claimSpy).not.toHaveBeenCalled();
      expect(auditRecord).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ eventId: "evt_unpaid", accountId, outcome: "pack_grant_skipped", reason: "unpaid" }),
        "billing webhook",
      );
    });

    it("checkout.session.async_payment_succeeded grants the pack under the checkout session's own reference", async () => {
      const { deps, addCredits, auditRecord, logger } = createDeps();

      const result = await handleBillingWebhookEvent(
        { id: "evt_async_ok", type: "checkout.session.async_payment_succeeded", session: packSession({ clientReferenceId: accountId }) },
        deps,
      );

      expect(result.outcome).toBe("credits_granted");
      expect(addCredits).toHaveBeenCalledWith({
        accountId,
        conversations: PLAN_CATALOG.topUp.conversations,
        reference: "checkout_session:cs_pack",
      });
      expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({ accountId, eventType: "billing.credits_granted" }));
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ type: "checkout.session.async_payment_succeeded", outcome: "credits_granted" }),
        "billing webhook",
      );
    });

    it("a second event settling the same checkout session grants nothing more and audits nothing", async () => {
      const { deps, addCredits, auditRecord } = createDeps();
      addCredits
        .mockResolvedValueOnce({ credits: 300, applied: true })
        .mockResolvedValueOnce({ credits: 300, applied: false });
      const session = packSession({ clientReferenceId: accountId });

      const first = await handleBillingWebhookEvent({ id: "evt_settle_1", type: "checkout.session.completed", session }, deps);
      const second = await handleBillingWebhookEvent(
        { id: "evt_settle_2", type: "checkout.session.async_payment_succeeded", session },
        deps,
      );

      expect(first.outcome).toBe("credits_granted");
      expect(second.outcome).toBe("already_granted");
      expect(addCredits.mock.calls.map(([input]) => (input as { reference: string }).reference)).toEqual([
        "checkout_session:cs_pack",
        "checkout_session:cs_pack",
      ]);
      expect(auditRecord).toHaveBeenCalledTimes(1);
    });

    it("checkout.session.async_payment_failed grants nothing and logs the failed payment", async () => {
      const { deps, addCredits, auditRecord, logger } = createDeps();

      const result = await handleBillingWebhookEvent(
        {
          id: "evt_async_failed",
          type: "checkout.session.async_payment_failed",
          session: packSession({ clientReferenceId: accountId, paymentStatus: "unpaid" }),
        },
        deps,
      );

      expect(result.outcome).toBe("pack_grant_skipped");
      expect(addCredits).not.toHaveBeenCalled();
      expect(auditRecord).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ accountId, outcome: "pack_grant_skipped", reason: "async_payment_failed" }),
        "billing webhook",
      );
    });

    it("a pack checkout that needed no payment is never granted, and warns", async () => {
      const { deps, addCredits, logger } = createDeps();

      const result = await handleBillingWebhookEvent(
        {
          id: "evt_free_pack",
          type: "checkout.session.completed",
          session: packSession({ clientReferenceId: accountId, paymentStatus: "no_payment_required" }),
        },
        deps,
      );

      expect(result.outcome).toBe("free_pack_refused");
      expect(addCredits).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ accountId, outcome: "free_pack_refused", reason: "no_payment_required" }),
        "billing webhook",
      );
    });

    it("async payment events for a subscription checkout are not a pack", async () => {
      const { deps, addCredits, assignProfile } = createDeps();
      const session = packSession({ clientReferenceId: accountId, mode: "subscription", priceLookupKey: null });

      const succeeded = await handleBillingWebhookEvent({ id: "evt_sub_async_ok", type: "checkout.session.async_payment_succeeded", session }, deps);
      const failed = await handleBillingWebhookEvent({ id: "evt_sub_async_failed", type: "checkout.session.async_payment_failed", session }, deps);

      expect(succeeded.outcome).toBe("not_a_pack");
      expect(failed.outcome).toBe("not_a_pack");
      expect(addCredits).not.toHaveBeenCalled();
      expect(assignProfile).not.toHaveBeenCalled();
    });

    it("charge.refunded in full takes back the unspent pack and audits the reversal", async () => {
      const { deps, reverseCreditGrant, auditRecord, logger } = createDeps();

      const result = await handleBillingWebhookEvent({ id: "evt_refund", type: "charge.refunded", charge: packCharge(accountId) }, deps);

      expect(result.outcome).toBe("pack_reversed");
      expect(reverseCreditGrant).toHaveBeenCalledWith({ accountId, reference: "checkout_session:cs_pack", share: 1 });
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId,
          eventType: "billing.pack_reversed",
          eventStatus: "success",
          metadata: expect.objectContaining({ eventId: "evt_refund", chargeId: "ch_pack", reversedConversations: 300, unrecoverableConversations: 0 }),
        }),
      );
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ accountId, outcome: "pack_reversed", reversedConversations: 300, unrecoverableConversations: 0 }),
        "billing webhook",
      );
    });

    it("charge.refunded in part reverses in proportion to the amount refunded so far", async () => {
      const { deps, reverseCreditGrant } = createDeps();

      await handleBillingWebhookEvent(
        { id: "evt_partial_refund", type: "charge.refunded", charge: packCharge(accountId, { amountRefunded: 1_250 }) },
        deps,
      );

      expect(reverseCreditGrant).toHaveBeenCalledWith({ accountId, reference: "checkout_session:cs_pack", share: 0.25 });
    });

    it("charge.refunded on a pack already partly spent takes back what is left and flags the rest for staff", async () => {
      const { deps, reverseCreditGrant, auditRecord, logger } = createDeps();
      reverseCreditGrant.mockResolvedValueOnce({ found: true, reversedConversations: 100, unrecoverableConversations: 200 });

      const result = await handleBillingWebhookEvent({ id: "evt_refund_spent", type: "charge.refunded", charge: packCharge(accountId) }, deps);

      expect(result.outcome).toBe("pack_reversal_partial");
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "billing.pack_reversed",
          eventStatus: "failure",
          metadata: expect.objectContaining({ reversedConversations: 100, unrecoverableConversations: 200 }),
        }),
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "pack_reversal_partial", unrecoverableConversations: 200 }),
        "billing webhook",
      );
    });

    it("charge.refunded on a pack spent in full takes nothing and flags it for staff", async () => {
      const { deps, reverseCreditGrant, auditRecord } = createDeps();
      reverseCreditGrant.mockResolvedValueOnce({ found: true, reversedConversations: 0, unrecoverableConversations: 300 });

      const result = await handleBillingWebhookEvent({ id: "evt_refund_gone", type: "charge.refunded", charge: packCharge(accountId) }, deps);

      expect(result.outcome).toBe("pack_reversal_nothing_left");
      expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({ eventType: "billing.pack_reversed", eventStatus: "failure" }));
    });

    it("a refund an earlier reversal already covered changes nothing and audits nothing", async () => {
      const { deps, reverseCreditGrant, auditRecord } = createDeps();
      reverseCreditGrant.mockResolvedValueOnce({ found: true, reversedConversations: 0, unrecoverableConversations: 0 });

      const result = await handleBillingWebhookEvent({ id: "evt_refund_again", type: "charge.refunded", charge: packCharge(accountId) }, deps);

      expect(result.outcome).toBe("pack_reversal_already_applied");
      expect(auditRecord).not.toHaveBeenCalled();
    });

    it("charge.dispute.funds_withdrawn reverses the withdrawn share and turns auto top-up off", async () => {
      const { deps, reverseCreditGrant, getAutoTopUpSettings, disableAutoTopUp, auditRecord } = createDeps();
      getAutoTopUpSettings.mockResolvedValueOnce({ enabled: true });

      const result = await handleBillingWebhookEvent(
        {
          id: "evt_dispute",
          type: "charge.dispute.funds_withdrawn",
          dispute: { id: "dp_1", charge: packCharge(accountId, { amountRefunded: 1_250, amountDisputed: 2_500 }) },
        },
        deps,
      );

      expect(result.outcome).toBe("pack_reversed");
      expect(reverseCreditGrant).toHaveBeenCalledWith({ accountId, reference: "checkout_session:cs_pack", share: 0.75 });
      // The card that just disputed a pack must not be charged for the next one.
      expect(disableAutoTopUp).toHaveBeenCalledWith({ accountId, reason: "payment_disputed" });
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId,
          eventType: "billing.auto_top_up_disabled",
          metadata: expect.objectContaining({ eventId: "evt_dispute", reason: "payment_disputed" }),
        }),
      );
    });

    it("a pack dispute leaves auto top-up alone when it was already off", async () => {
      const { deps, getAutoTopUpSettings, disableAutoTopUp, auditRecord } = createDeps();
      getAutoTopUpSettings.mockResolvedValue({ enabled: false });

      await handleBillingWebhookEvent(
        {
          id: "evt_dispute_off",
          type: "charge.dispute.funds_withdrawn",
          dispute: { id: "dp_2", charge: packCharge(accountId, { amountRefunded: 0, amountDisputed: 5_000 }) },
        },
        deps,
      );

      expect(disableAutoTopUp).not.toHaveBeenCalled();
      expect(auditRecord).not.toHaveBeenCalledWith(expect.objectContaining({ eventType: "billing.auto_top_up_disabled" }));
    });

    it("a refund that takes conversations back turns off that pack's auto top-up, so the sweep does not buy it straight back", async () => {
      const { deps, getAutoTopUpSettings, disableAutoTopUp, auditRecord } = createDeps();
      getAutoTopUpSettings.mockResolvedValue({ enabled: true });

      await handleBillingWebhookEvent({ id: "evt_refund_on", type: "charge.refunded", charge: packCharge(accountId) }, deps);

      expect(disableAutoTopUp).toHaveBeenCalledExactlyOnceWith({ accountId, reason: "payment_refunded" });
      expect(deps.autoTopUps.voice_minutes.disable).not.toHaveBeenCalled();
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId,
          eventType: "billing.auto_top_up_disabled",
          metadata: expect.objectContaining({ eventId: "evt_refund_on", pack: "conversations", reason: "payment_refunded" }),
        }),
      );
    });

    it("a refund that takes nothing back leaves auto top-up on", async () => {
      const { deps, reverseCreditGrant, getAutoTopUpSettings, disableAutoTopUp } = createDeps();
      getAutoTopUpSettings.mockResolvedValue({ enabled: true });
      reverseCreditGrant.mockResolvedValueOnce({ found: true, reversedConversations: 0, unrecoverableConversations: 300 });

      await handleBillingWebhookEvent({ id: "evt_refund_spent", type: "charge.refunded", charge: packCharge(accountId) }, deps);

      expect(disableAutoTopUp).not.toHaveBeenCalled();
    });

    it("recognises a pack by its checkout's own kind, even after the pack price's lookup key moved", async () => {
      const { deps, addCredits, reverseCreditGrant } = createDeps();
      const movedKey = packSession({ clientReferenceId: accountId, priceLookupKey: "radioso_topup_next" });

      const granted = await handleBillingWebhookEvent(
        { id: "evt_moved_grant", type: "checkout.session.async_payment_succeeded", session: movedKey },
        deps,
      );
      const refunded = await handleBillingWebhookEvent(
        { id: "evt_moved_refund", type: "charge.refunded", charge: packCharge(accountId, { purchase: { kind: "checkout_session", session: movedKey } }) },
        deps,
      );

      expect(granted.outcome).toBe("credits_granted");
      expect(addCredits).toHaveBeenCalledWith(expect.objectContaining({ reference: "checkout_session:cs_pack" }));
      expect(refunded.outcome).toBe("pack_reversed");
      expect(reverseCreditGrant).toHaveBeenCalledWith({ accountId, reference: "checkout_session:cs_pack", share: 1 });
    });

    it("a paid one-off checkout that matches no pack is audited for staff, not just logged", async () => {
      const { deps, addCredits, auditRecord } = createDeps();

      const result = await handleBillingWebhookEvent(
        { id: "evt_unknown_one_off", type: "checkout.session.completed", session: packSession({ clientReferenceId: accountId, metadata: {} }) },
        deps,
      );

      expect(result.outcome).toBe("unmapped_price");
      expect(addCredits).not.toHaveBeenCalled();
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId,
          eventType: "billing.pack_grant_unmatched",
          eventStatus: "failure",
          metadata: expect.objectContaining({ eventId: "evt_unknown_one_off", checkoutSessionId: "cs_pack" }),
        }),
      );
    });

    it("a refund on a payment that looks like a pack but resolves to none is audited for staff", async () => {
      const { deps, reverseCreditGrant, auditRecord, logger } = createDeps();
      const unknownOneOff = packCharge(accountId, {
        purchase: { kind: "checkout_session", session: packSession({ clientReferenceId: accountId, metadata: {} }) },
      });
      const autoTopUpWithoutAccount = packCharge(accountId, {
        purchase: {
          kind: "invoice",
          invoice: { id: "in_orphan", customerId: "cus_1", metadata: { radioso_kind: "auto_top_up" }, hostedInvoiceUrl: null },
        },
      });

      const first = await handleBillingWebhookEvent({ id: "evt_unknown_refund", type: "charge.refunded", charge: unknownOneOff }, deps);
      const second = await handleBillingWebhookEvent({ id: "evt_orphan_refund", type: "charge.refunded", charge: autoTopUpWithoutAccount }, deps);

      expect([first.outcome, second.outcome]).toEqual(["pack_reversal_unmatched", "pack_reversal_unmatched"]);
      expect(reverseCreditGrant).not.toHaveBeenCalled();
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ accountId, eventType: "billing.pack_reversal_unmatched", eventStatus: "failure" }),
      );
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: null, eventType: "billing.pack_reversal_unmatched", eventStatus: "failure" }),
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ eventId: "evt_orphan_refund", outcome: "pack_reversal_unmatched", reason: "no_account" }),
        "billing webhook",
      );
    });

    it("a pack refunded before its grant landed is granted and reversed in the same step", async () => {
      const { deps, addCredits, reverseCreditGrant, auditRecord, logger } = createDeps();
      const session = packSession({
        clientReferenceId: accountId,
        payment: { id: "ch_pack", amount: 5_000, amountRefunded: 5_000, amountDisputed: 0 },
      });

      const result = await handleBillingWebhookEvent({ id: "evt_late_grant", type: "checkout.session.completed", session }, deps);

      expect(result.outcome).toBe("credits_granted");
      expect(addCredits).toHaveBeenCalledWith(expect.objectContaining({ reference: "checkout_session:cs_pack" }));
      expect(reverseCreditGrant).toHaveBeenCalledWith({ accountId, reference: "checkout_session:cs_pack", share: 1 });
      expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({ eventType: "billing.credits_granted" }));
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: "billing.pack_reversed", metadata: expect.objectContaining({ chargeId: "ch_pack" }) }),
      );
      expect(logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: "credits_granted", reversedConversations: 300 }),
        "billing webhook",
      );
    });

    it("a pack with nothing refunded is granted without touching the reversal", async () => {
      const { deps, reverseCreditGrant } = createDeps();
      const session = packSession({
        clientReferenceId: accountId,
        payment: { id: "ch_pack", amount: 5_000, amountRefunded: 0, amountDisputed: 0 },
      });

      await handleBillingWebhookEvent({ id: "evt_clean_grant", type: "checkout.session.completed", session }, deps);

      expect(reverseCreditGrant).not.toHaveBeenCalled();
    });

    it("a reversal whose audit write fails still reports its counts in a warning", async () => {
      const { deps, auditRecord, logger } = createDeps();
      auditRecord.mockRejectedValueOnce(new Error("audit store unavailable"));

      const result = await handleBillingWebhookEvent({ id: "evt_refund_audit_down", type: "charge.refunded", charge: packCharge(accountId) }, deps);

      expect(result.outcome).toBe("pack_reversed");
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          eventId: "evt_refund_audit_down",
          accountId,
          auditEventType: "billing.pack_reversed",
          reversedConversations: 300,
          unrecoverableConversations: 0,
        }),
        "billing audit failed",
      );
    });

    it("charge.refunded for an auto top-up invoice reverses that pack's grant", async () => {
      const { deps, reverseCreditGrant } = createDeps();
      const charge = packCharge(accountId, {
        purchase: {
          kind: "invoice",
          invoice: {
            id: "in_auto",
            customerId: "cus_1",
            metadata: { radioso_kind: "auto_top_up", account_id: accountId, auto_top_up_id: "atu_1" },
            hostedInvoiceUrl: null,
          },
        },
      });

      const result = await handleBillingWebhookEvent({ id: "evt_auto_refund", type: "charge.refunded", charge }, deps);

      expect(result.outcome).toBe("pack_reversed");
      expect(reverseCreditGrant).toHaveBeenCalledWith({ accountId, reference: "auto_top_up:in_auto", share: 1 });
    });

    it("charge.refunded for anything but a pack changes nothing", async () => {
      const { deps, repository, reverseCreditGrant } = createDeps();
      const claimSpy = vi.spyOn(repository, "markEventProcessed");
      const subscriptionInvoice = packCharge(accountId, {
        purchase: { kind: "invoice", invoice: { id: "in_sub", customerId: "cus_1", metadata: {}, hostedInvoiceUrl: null } },
      });

      const invoiceRefund = await handleBillingWebhookEvent({ id: "evt_sub_refund", type: "charge.refunded", charge: subscriptionInvoice }, deps);
      const unknownRefund = await handleBillingWebhookEvent(
        { id: "evt_other_refund", type: "charge.refunded", charge: packCharge(accountId, { purchase: null }) },
        deps,
      );

      expect(invoiceRefund.outcome).toBe("not_a_pack");
      expect(unknownRefund.outcome).toBe("not_a_pack");
      expect(reverseCreditGrant).not.toHaveBeenCalled();
      expect(claimSpy).not.toHaveBeenCalled();
    });

    it("charge.refunded for a pack with no matching grant is flagged for staff", async () => {
      const { deps, reverseCreditGrant, auditRecord, logger } = createDeps();
      reverseCreditGrant.mockResolvedValueOnce({ found: false });

      const result = await handleBillingWebhookEvent({ id: "evt_refund_unmatched", type: "charge.refunded", charge: packCharge(accountId) }, deps);

      expect(result.outcome).toBe("pack_reversal_unmatched");
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ accountId, eventType: "billing.pack_reversal_unmatched", eventStatus: "failure" }),
      );
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ outcome: "pack_reversal_unmatched" }), "billing webhook");
    });

    it("replaying a refund event is a no-op the second time", async () => {
      const { deps, reverseCreditGrant, auditRecord } = createDeps();
      const event: StripeWebhookEvent = { id: "evt_refund_replay", type: "charge.refunded", charge: packCharge(accountId) };

      const first = await handleBillingWebhookEvent(event, deps);
      const second = await handleBillingWebhookEvent(event, deps);

      expect(first.outcome).toBe("pack_reversed");
      expect(second.outcome).toBe("duplicate");
      expect(reverseCreditGrant).toHaveBeenCalledTimes(1);
      expect(auditRecord).toHaveBeenCalledTimes(1);
    });
  });

  describe("auto top-up invoices (radioso_kind metadata)", () => {
    it("invoice.paid grants credits idempotently, marks the row paid, and leaves the subscription status untouched", async () => {
      const { deps, repository, addCredits, markPaid, auditRecord } = createDeps();
      repository.rows.set(accountId, {
        accountId,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        priceId: satellitePlan.stripe!.monthLookupKey,
        interval: "month",
        status: "active",
        billingEmail: null,
        currentPeriodEnd: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const autoTopUpId = randomUUID();
      const event: StripeWebhookEvent = {
        id: "evt_atu_1",
        type: "invoice.paid",
        invoice: {
          id: "in_atu_1",
          customerId: "cus_1",
          metadata: { radioso_kind: "auto_top_up", account_id: accountId, auto_top_up_id: autoTopUpId },
          hostedInvoiceUrl: null,
        },
      };

      const first = await handleBillingWebhookEvent(event, deps);
      const second = await handleBillingWebhookEvent(event, deps);

      expect(first.outcome).toBe("auto_top_up_paid");
      expect(second.outcome).toBe("duplicate");
      expect(addCredits).toHaveBeenCalledTimes(1);
      expect(addCredits).toHaveBeenCalledWith({
        accountId,
        conversations: PLAN_CATALOG.topUp.conversations,
        reference: "auto_top_up:in_atu_1",
      });
      expect(markPaid).toHaveBeenCalledTimes(1);
      expect(markPaid).toHaveBeenCalledWith(autoTopUpId);
      // The subscription row itself is untouched by the auto-top-up path.
      expect(repository.rows.get(accountId)?.status).toBe("active");
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ accountId, eventType: "billing.auto_top_up_paid" }),
      );
    });

    it("invoice.paid whose audit write fails still settles the pack and warns instead", async () => {
      const { deps, auditRecord, logger } = createDeps();
      auditRecord.mockRejectedValueOnce(new Error("audit store unavailable"));

      const result = await handleBillingWebhookEvent(
        {
          id: "evt_atu_audit_down",
          type: "invoice.paid",
          invoice: {
            id: "in_atu_audit_down",
            customerId: "cus_1",
            metadata: { radioso_kind: "auto_top_up", account_id: accountId, auto_top_up_id: "atu_audit_down" },
            hostedInvoiceUrl: null,
          },
        },
        deps,
      );

      expect(result.outcome).toBe("auto_top_up_paid");
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ eventId: "evt_atu_audit_down", auditEventType: "billing.auto_top_up_paid" }),
        "billing audit failed",
      );
    });

    it("invoice.paid is a confirming no-op, not a second audited grant, when the dispatcher's own charge already settled it", async () => {
      // `addCredits.applied: false` is exactly what the real, reference-deduped `addCredits`
      // returns once the dispatcher's own `settlePaid` already granted under this reference --
      // this is a brand-new event id, so `applyIdempotently`'s claim alone would not catch it.
      const alreadySettledAddCredits = vi.fn(async () => ({ credits: 300, applied: false }));
      const { deps, repository, markPaid, auditRecord } = createDeps({
        usage: {
          assignProfile: vi.fn(async () => undefined),
          addCredits: alreadySettledAddCredits,
          addVoiceSeconds: vi.fn(async () => ({ balanceSeconds: 0, applied: false })),
          reverseCreditGrant: vi.fn(async () => ({ found: false as const })),
          reverseVoiceGrant: vi.fn(async () => ({ found: false as const })),
        },
      });
      repository.rows.set(accountId, {
        accountId,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        priceId: null,
        interval: null,
        status: "active",
        billingEmail: null,
        currentPeriodEnd: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const autoTopUpId = randomUUID();
      const event: StripeWebhookEvent = {
        id: "evt_atu_already_settled",
        type: "invoice.paid",
        invoice: {
          id: "in_already_settled",
          customerId: "cus_1",
          metadata: { radioso_kind: "auto_top_up", account_id: accountId, auto_top_up_id: autoTopUpId },
          hostedInvoiceUrl: null,
        },
      };

      const result = await handleBillingWebhookEvent(event, deps);

      expect(result.outcome).toBe("already_settled");
      expect(alreadySettledAddCredits).toHaveBeenCalledTimes(1);
      expect(markPaid).toHaveBeenCalledWith(autoTopUpId);
      expect(auditRecord).not.toHaveBeenCalled();
    });

    it("invoice.payment_failed disables auto top-up, marks the row failed, voids the invoice, emails owners/admins only, and does not set past_due", async () => {
      const { deps, repository, markFailed, disableAutoTopUp, voidInvoice, auditRecord, noticeMailSend } = createDeps();
      repository.rows.set(accountId, {
        accountId,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        priceId: satellitePlan.stripe!.monthLookupKey,
        interval: "month",
        status: "active",
        billingEmail: "billing@example.com",
        currentPeriodEnd: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const autoTopUpId = randomUUID();
      const event: StripeWebhookEvent = {
        id: "evt_atu_2",
        type: "invoice.payment_failed",
        invoice: {
          id: "in_atu_2",
          customerId: "cus_1",
          metadata: { radioso_kind: "auto_top_up", account_id: accountId, auto_top_up_id: autoTopUpId },
          hostedInvoiceUrl: "https://invoice.stripe.com/i/atu2",
        },
      };

      const result = await handleBillingWebhookEvent(event, deps);

      expect(result.outcome).toBe("auto_top_up_failed");
      expect(markFailed).toHaveBeenCalledWith({ id: autoTopUpId, failureCode: "payment_failed" });
      expect(disableAutoTopUp).toHaveBeenCalledWith({ accountId, reason: "payment_failed" });
      expect(voidInvoice).toHaveBeenCalledWith("in_atu_2");
      // Must NOT set the subscription status to past_due.
      expect(repository.rows.get(accountId)?.status).toBe("active");
      // Owners/admins only -- never the Stripe customer's billing email, even though one is set.
      expect(noticeMailSend).toHaveBeenCalledTimes(1);
      expect(noticeMailSend).toHaveBeenCalledWith(expect.objectContaining({ to: "owner@example.com" }));
      const content = noticeMailSend.mock.calls[0][0].content;
      expect(content.paragraphs.some((p: string) => p.includes("http"))).toBe(false);
      expect(content.cta?.href).toBe(`https://app.example.com/account/${accountId}/account?tab=usage`);
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ accountId, eventType: "billing.auto_top_up_failed" }),
      );
    });

    it("invoice.payment_failed does nothing when invoice.paid commits the transition first, even though the pre-check still saw it pending", async () => {
      const { deps, repository, markFailed, disableAutoTopUp, voidInvoice, auditRecord, noticeMailSend } = createDeps();
      repository.rows.set(accountId, {
        accountId,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        priceId: null,
        interval: null,
        status: "active",
        billingEmail: null,
        currentPeriodEnd: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const autoTopUpId = randomUUID();
      // The pre-check (findById) still sees "pending" -- `invoice.paid`'s own transition commits
      // only after that read, but before `markFailed`'s atomic update below runs.
      markFailed.mockResolvedValueOnce(false);
      const event: StripeWebhookEvent = {
        id: "evt_atu_7",
        type: "invoice.payment_failed",
        invoice: {
          id: "in_atu_7",
          customerId: "cus_1",
          metadata: { radioso_kind: "auto_top_up", account_id: accountId, auto_top_up_id: autoTopUpId },
          hostedInvoiceUrl: null,
        },
      };

      const result = await handleBillingWebhookEvent(event, deps);

      expect(result.outcome).toBe("superseded");
      expect(disableAutoTopUp).not.toHaveBeenCalled();
      expect(voidInvoice).not.toHaveBeenCalled();
      expect(noticeMailSend).not.toHaveBeenCalled();
      expect(auditRecord).not.toHaveBeenCalledWith(
        expect.objectContaining({ eventType: "billing.auto_top_up_failed" }),
      );
    });

    it("replaying an auto-top-up invoice.payment_failed event is a no-op the second time", async () => {
      const { deps, repository, markFailed } = createDeps();
      repository.rows.set(accountId, {
        accountId,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        priceId: null,
        interval: null,
        status: "active",
        billingEmail: null,
        currentPeriodEnd: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const autoTopUpId = randomUUID();
      const event: StripeWebhookEvent = {
        id: "evt_atu_3",
        type: "invoice.payment_failed",
        invoice: {
          id: "in_atu_3",
          customerId: "cus_1",
          metadata: { radioso_kind: "auto_top_up", account_id: accountId, auto_top_up_id: autoTopUpId },
          hostedInvoiceUrl: null,
        },
      };

      const first = await handleBillingWebhookEvent(event, deps);
      const second = await handleBillingWebhookEvent(event, deps);

      expect(first.outcome).toBe("auto_top_up_failed");
      expect(second.outcome).toBe("duplicate");
      expect(markFailed).toHaveBeenCalledTimes(1);
    });

    it("invoice.payment_failed arriving after the row is already paid does nothing: no disable, no email, no void", async () => {
      const { deps, repository, autoTopUpRows, markFailed, disableAutoTopUp, voidInvoice, auditRecord, noticeMailSend } = createDeps();
      repository.rows.set(accountId, {
        accountId,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        priceId: null,
        interval: null,
        status: "active",
        billingEmail: "billing@example.com",
        currentPeriodEnd: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const autoTopUpId = randomUUID();
      autoTopUpRows.set(autoTopUpId, { status: "paid" });
      const event: StripeWebhookEvent = {
        id: "evt_atu_4",
        type: "invoice.payment_failed",
        invoice: {
          id: "in_atu_4",
          customerId: "cus_1",
          metadata: { radioso_kind: "auto_top_up", account_id: accountId, auto_top_up_id: autoTopUpId },
          hostedInvoiceUrl: null,
        },
      };

      const result = await handleBillingWebhookEvent(event, deps);

      expect(result.outcome).toBe("superseded");
      expect(markFailed).not.toHaveBeenCalled();
      expect(disableAutoTopUp).not.toHaveBeenCalled();
      expect(voidInvoice).not.toHaveBeenCalled();
      expect(noticeMailSend).not.toHaveBeenCalled();
      expect(auditRecord).not.toHaveBeenCalled();
    });

    it("invoice.paid arriving after the row is already failed grants credits, marks it paid, and counts toward the cap", async () => {
      const { deps, repository, addCredits, markPaid, auditRecord } = createDeps();
      repository.rows.set(accountId, {
        accountId,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        priceId: null,
        interval: null,
        status: "active",
        billingEmail: null,
        currentPeriodEnd: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const autoTopUpId = randomUUID();
      const event: StripeWebhookEvent = {
        id: "evt_atu_5",
        type: "invoice.paid",
        invoice: {
          id: "in_atu_5",
          customerId: "cus_1",
          metadata: { radioso_kind: "auto_top_up", account_id: accountId, auto_top_up_id: autoTopUpId },
          hostedInvoiceUrl: null,
        },
      };

      const result = await handleBillingWebhookEvent(event, deps);

      expect(result.outcome).toBe("auto_top_up_paid");
      expect(addCredits).toHaveBeenCalledWith({
        accountId,
        conversations: PLAN_CATALOG.topUp.conversations,
        reference: "auto_top_up:in_atu_5",
      });
      // `markPaid` is the repository's own job to transition failed -> paid; this just confirms
      // the handler calls it unconditionally regardless of the row's current status.
      expect(markPaid).toHaveBeenCalledWith(autoTopUpId);
      expect(auditRecord).toHaveBeenCalledWith(
        expect.objectContaining({ accountId, eventType: "billing.auto_top_up_paid" }),
      );
    });

    it("invoice.payment_failed swallows a void failure (the invoice was paid meanwhile) and still disables + emails", async () => {
      const { deps, repository, disableAutoTopUp, noticeMailSend } = createDeps();
      const failingVoidInvoice = vi.fn(async () => {
        throw new Error("Invoice is already paid and cannot be voided");
      });
      deps.gateway = { getProduct: vi.fn(), voidInvoice: failingVoidInvoice };
      repository.rows.set(accountId, {
        accountId,
        stripeCustomerId: "cus_1",
        stripeSubscriptionId: "sub_1",
        priceId: null,
        interval: null,
        status: "active",
        billingEmail: null,
        currentPeriodEnd: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const autoTopUpId = randomUUID();
      const event: StripeWebhookEvent = {
        id: "evt_atu_6",
        type: "invoice.payment_failed",
        invoice: {
          id: "in_atu_6",
          customerId: "cus_1",
          metadata: { radioso_kind: "auto_top_up", account_id: accountId, auto_top_up_id: autoTopUpId },
          hostedInvoiceUrl: null,
        },
      };

      const result = await handleBillingWebhookEvent(event, deps);

      expect(result.outcome).toBe("auto_top_up_failed");
      expect(failingVoidInvoice).toHaveBeenCalledWith("in_atu_6");
      expect(disableAutoTopUp).toHaveBeenCalledWith({ accountId, reason: "payment_failed" });
      expect(noticeMailSend).toHaveBeenCalled();
    });
  });
});
