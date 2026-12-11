import { PLAN_CATALOG, STRIPE_PLAN_METADATA_KEY, findPlan, type PlanId } from "@radioso/plan-catalog";

import type { AccountAdministratorDirectoryPort, NoticeMailPort } from "../radiosoModuleTypes.js";
import type { BillingCustomerRepository } from "./billingCustomerRepository.js";
import type { AutoTopUpDisabledReason, AutoTopUpRepository } from "./autoTopUpRepository.js";
import {
  buildAutoTopUpFailedEmail,
  buildPaymentFailedEmail,
  buildPlanChangedEmail,
  buildSubscriptionEndedEmail,
  resolveBillingNoticeRecipients,
} from "./billingEmailContent.js";
import { autoTopUpPackReference, checkoutPack, checkoutPackReference, packGrantDecision, packGrantForPurchase, returnedShare } from "./packPayments.js";
import { planIdForProduct, statusFromStripe } from "./planPricing.js";
import type { StripeChargeEventData, StripeCheckoutSessionEventData, StripeGateway, StripeWebhookEvent } from "./stripeGateway.js";
import {
  grantTopUpPack,
  reverseTopUpPack,
  topUpPackGrantFacts,
  topUpPackOf,
  topUpPackReversalFacts,
  type TopUpPackGrants,
  type TopUpPackKind,
  type TopUpPackReversal,
} from "./topUpPacks.js";

/** The subset of `EnterpriseUsageLimitService` this handler needs -- narrow enough that a fake
 *  satisfies it in tests without depending on the real service. */
export interface BillingUsageLimitPort extends TopUpPackGrants {
  assignProfile(accountId: string, profileKey: string): Promise<unknown>;
}

export interface BillingAuditPort {
  record(input: {
    accountId?: string | null;
    workspaceId?: string | null;
    eventType: string;
    eventStatus: "success" | "failure";
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}

export interface BillingWebhookLogger {
  info(entry: Record<string, unknown>, message?: string): void;
  warn(entry: Record<string, unknown>, message?: string): void;
}

export interface BillingWebhookHandlerDeps {
  repository: BillingCustomerRepository;
  usage: BillingUsageLimitPort;
  gateway: Pick<StripeGateway, "getProduct" | "voidInvoice">;
  /** Each pack's auto top-up rows and settings; an invoice's `radioso_pack` picks one. */
  autoTopUps: Record<TopUpPackKind, Pick<AutoTopUpRepository, "findById" | "markPaid" | "markFailed" | "disable" | "getSettings">>;
  noticeMail: NoticeMailPort;
  accountAdministrators: AccountAdministratorDirectoryPort;
  audit: BillingAuditPort;
  logger: BillingWebhookLogger;
  /** Base dashboard URL used only for a branded notice's call to action. */
  appBaseUrl: string;
  metadataKey?: string;
}

interface BillingWebhookResult {
  outcome: string;
}

/** What one event came to. `facts` are the few counts or reasons the log line needs -- never a
 *  payload field, a customer detail, or anything card-related. */
interface EventOutcome {
  outcome: string;
  accountId: string | null;
  facts?: Readonly<Record<string, string | number>>;
}

const toDate = (unixSeconds: number | null): Date | null =>
  unixSeconds === null ? null : new Date(unixSeconds * 1000);

/** Outcomes that warrant a `warn` line instead of `info` (per the design memo's logging rule). */
const WARN_OUTCOMES = new Set([
  "unmapped_price",
  "unknown_customer",
  "free_pack_refused",
  "pack_reversal_partial",
  "pack_reversal_nothing_left",
  "pack_reversal_unmatched",
]);

const logOutcome = (logger: BillingWebhookLogger, event: { id: string; type: string }, result: EventOutcome): void => {
  const { outcome, accountId, facts } = result;
  const entry = { eventId: event.id, type: event.type, accountId, outcome, ...facts };
  if (WARN_OUTCOMES.has(outcome)) {
    logger.warn(entry, "billing webhook");
  } else {
    logger.info(entry, "billing webhook");
  }
};

/**
 * Records an audit entry for a change that has already committed. A failed write must not fail
 * the webhook: Stripe's retry would find the event claimed and return `duplicate`, losing the
 * record for good. So the same facts fall back to a warning instead.
 */
const recordAuditSafely = async (deps: BillingWebhookHandlerDeps, input: Parameters<BillingAuditPort["record"]>[0]): Promise<void> => {
  try {
    await deps.audit.record(input);
  } catch (error) {
    deps.logger.warn(
      { ...input.metadata, accountId: input.accountId ?? null, auditEventType: input.eventType, err: error },
      "billing audit failed",
    );
  }
};

/**
 * Claims the event id inside a transaction, then runs `apply` only if the claim succeeded.
 * `markEventProcessed` is called exactly once, BEFORE any side effect. The claim and the
 * customer-row writes share the transaction, so a failure rolls them back together and Stripe's
 * retry sees no marker. Usage-service calls (`assignProfile`, `addCredits`) and the auto-top-up
 * row/settings writes run on their own connections and are NOT covered by the rollback -- they
 * are safe to re-run only because each is idempotent on its own, and because this claim already
 * guarantees `apply` runs at most once per event id. Keep anything non-idempotent out of `apply`.
 */
const applyIdempotently = async (
  repository: BillingCustomerRepository,
  claim: { eventId: string; eventType: string; accountId: string; outcome: string },
  apply: (tx: BillingCustomerRepository) => Promise<void>,
): Promise<"applied" | "duplicate"> =>
  repository.withTransaction(async (tx) => {
    const claimed = await tx.markEventProcessed(claim);
    if (!claimed) {
      return "duplicate";
    }
    await apply(tx);
    return "applied";
  });

const resolvePlanId = async (
  deps: BillingWebhookHandlerDeps,
  productId: string | null,
): Promise<PlanId | null> => {
  if (!productId) {
    return null;
  }
  const product = await deps.gateway.getProduct(productId);
  return product ? planIdForProduct(product, deps.metadataKey ?? STRIPE_PLAN_METADATA_KEY) : null;
};

/**
 * Sends one branded notice to active owners + admins -- the only recipients a billing or usage
 * notice ever goes to; a former member's address on the Stripe customer never receives one.
 * Called only AFTER the triggering transaction has committed -- every caller awaits
 * `applyIdempotently` first -- and is itself best-effort: any failure (resolving recipients, or
 * any individual send) is logged and swallowed, never raised to the webhook caller. A webhook
 * must return 200 on its own side effects alone; a notice email is a courtesy, not part of the
 * contract Stripe retries against.
 */
const sendBillingNotice = async (
  deps: BillingWebhookHandlerDeps,
  input: {
    accountId: string;
    eventId: string;
    build: () => { subject: string; content: Parameters<NoticeMailPort["send"]>[0]["content"] };
  },
): Promise<void> => {
  try {
    const administrators = await deps.accountAdministrators.list(input.accountId);
    const recipients = resolveBillingNoticeRecipients(administrators);
    if (recipients.length === 0) {
      return;
    }
    const { subject, content } = input.build();
    const results = await Promise.allSettled(
      recipients.map((email) =>
        deps.noticeMail.send({
          to: email,
          subject,
          kind: "billing_notice",
          content,
          idempotencyKey: `billing:${input.eventId}:${email}`,
        }),
      ),
    );
    for (const result of results) {
      if (result.status === "rejected") {
        deps.logger.warn(
          // The error itself: the app logger's serializer keeps its class and code, never the
          // provider's message, which can name the recipient.
          { accountId: input.accountId, eventId: input.eventId, err: result.reason },
          "billing notice email failed",
        );
      }
    }
  } catch (error) {
    deps.logger.warn({ accountId: input.accountId, eventId: input.eventId, err: error }, "billing notice email failed");
  }
};

const planDisplay = (planId: string): { name: string; monthlyConversations: number } => {
  const plan = findPlan(planId);
  return { name: plan?.name ?? planId, monthlyConversations: plan?.monthlyConversations ?? 0 };
};

/**
 * The one path that grants a pack bought through Checkout, for both events that can settle it:
 * `completed` when the payment was collected at checkout, `async_payment_succeeded` when a delayed
 * method (SEPA Direct Debit and the like) cleared later. Grants only a paid session, under the
 * session's own reference, so whichever settling event arrives second finds the grant already made.
 *
 * A refund or dispute Stripe delivered before this grant found no grant to reverse, so the grant
 * itself settles it: it reads the payment's returned share as it stands now and reverses that
 * absolute share at once. The ledger accounts each share only once, so a refund event handled
 * before or after this changes nothing twice.
 */
const grantCheckoutPack = async (
  event: { id: string; type: string },
  session: StripeCheckoutSessionEventData,
  deps: BillingWebhookHandlerDeps,
): Promise<EventOutcome> => {
  const accountId = session.clientReferenceId;
  const pack = checkoutPack(session);
  if (!accountId || !pack) {
    if (session.paymentStatus === "paid") {
      // Every one-off checkout Radioso creates sells a pack, so paid money that names no pack or
      // no account needs a person, not just a log line.
      await recordAuditSafely(deps, {
        accountId,
        workspaceId: null,
        eventType: "billing.pack_grant_unmatched",
        eventStatus: "failure",
        metadata: { eventId: event.id, eventType: event.type, checkoutSessionId: session.id },
      });
    }
    return { outcome: accountId ? "unmapped_price" : "unknown_customer", accountId };
  }
  const decision = packGrantDecision(session.paymentStatus);
  if (!decision.grant) {
    const outcome = decision.reason === "no_payment_required" ? "free_pack_refused" : "pack_grant_skipped";
    return { outcome, accountId, facts: { reason: decision.reason, pack } };
  }

  const outcome = pack === "voice_minutes" ? "voice_minutes_granted" : "credits_granted";
  const reference = checkoutPackReference(session.id);
  const share = session.payment ? returnedShare(session.payment) : 0;
  let granted = false;
  const settled: { reversal: TopUpPackReversal | null; autoTopUpsOff: AutoTopUpShutOff | null } = {
    reversal: null,
    autoTopUpsOff: null,
  };
  const result = await applyIdempotently(
    deps.repository,
    { eventId: event.id, eventType: event.type, accountId, outcome },
    async () => {
      const grant = await grantTopUpPack(deps.usage, pack, { accountId, reference, source: "purchase" });
      granted = grant.applied;
      if (share > 0) {
        const reversal = await reverseTopUpPack(deps.usage, pack, { accountId, reference, share });
        const disputed = (session.payment?.amountDisputed ?? 0) > 0;
        settled.reversal = reversal;
        settled.autoTopUpsOff = await turnOffAutoTopUps(deps, accountId, autoTopUpShutOff(deps, pack, { disputed, reversal }));
      }
    },
  );
  if (result === "duplicate") {
    return { outcome: "duplicate", accountId };
  }
  if (granted) {
    await recordAuditSafely(deps, {
      accountId,
      workspaceId: null,
      eventType: `billing.${outcome}`,
      eventStatus: "success",
      metadata: { eventId: event.id, eventType: event.type, ...topUpPackGrantFacts(pack) },
    });
  }
  const { reversal, autoTopUpsOff } = settled;
  await auditAutoTopUpsTurnedOff(deps, accountId, autoTopUpsOff, {
    eventId: event.id,
    eventType: event.type,
    chargeId: session.payment?.id ?? null,
  });
  const facts = reversal?.found
    ? { pack, ...(await auditReversal(deps, { event, pack, accountId, reference, chargeId: session.payment?.id ?? null, share, reversal })) }
    : undefined;
  return { outcome: granted ? outcome : "already_granted", accountId, facts };
};

const handleCheckoutCompleted = async (
  event: Extract<StripeWebhookEvent, { type: "checkout.session.completed" }>,
  deps: BillingWebhookHandlerDeps,
): Promise<EventOutcome> => {
  const { session } = event;
  if (session.mode === "payment") {
    return grantCheckoutPack(event, session, deps);
  }
  if (!session.clientReferenceId) {
    return { outcome: "unknown_customer", accountId: null };
  }
  const accountId = session.clientReferenceId;

  // mode === "subscription" (or "setup", which we never sell -- treated the same as an
  // unresolvable price rather than a distinct branch).
  const planId = await resolvePlanId(deps, session.productId);
  if (!planId || !session.customerId) {
    return { outcome: "unmapped_price", accountId };
  }

  const result = await applyIdempotently(
    deps.repository,
    { eventId: event.id, eventType: event.type, accountId, outcome: "plan_assigned" },
    async (tx) => {
      await tx.upsertCustomer({
        accountId,
        stripeCustomerId: session.customerId!,
        stripeSubscriptionId: session.subscriptionId,
        priceId: session.priceId,
        interval: session.interval,
        status: "active",
        currentPeriodEnd: toDate(session.currentPeriodEnd),
      });
      await deps.usage.assignProfile(accountId, planId);
    },
  );
  if (result === "duplicate") {
    return { outcome: "duplicate", accountId };
  }
  await deps.audit.record({
    accountId,
    workspaceId: null,
    eventType: "billing.plan_assigned",
    eventStatus: "success",
    metadata: { eventId: event.id, eventType: event.type, planId },
  });
  const display = planDisplay(planId);
  await sendBillingNotice(deps, {
    accountId,
    eventId: event.id,
    build: () => buildPlanChangedEmail({ accountId, planName: display.name, monthlyConversations: display.monthlyConversations, appBaseUrl: deps.appBaseUrl }),
  });
  return { outcome: "plan_assigned", accountId };
};

/** A delayed payment cleared: grant the pack the `completed` event held back. A subscription's
 *  own delayed payment needs nothing here -- its invoice events carry it. */
const handleAsyncPaymentSucceeded = async (
  event: Extract<StripeWebhookEvent, { type: "checkout.session.async_payment_succeeded" }>,
  deps: BillingWebhookHandlerDeps,
): Promise<EventOutcome> =>
  event.session.mode === "payment"
    ? grantCheckoutPack(event, event.session, deps)
    : { outcome: "not_a_pack", accountId: event.session.clientReferenceId };

/** A delayed payment failed: the `completed` event granted nothing, so there is nothing to undo. */
const handleAsyncPaymentFailed = (
  event: Extract<StripeWebhookEvent, { type: "checkout.session.async_payment_failed" }>,
): EventOutcome => {
  const { session } = event;
  if (!checkoutPack(session)) {
    return { outcome: "not_a_pack", accountId: session.clientReferenceId };
  }
  return { outcome: "pack_grant_skipped", accountId: session.clientReferenceId, facts: { reason: "async_payment_failed" } };
};

const reversalOutcome = (reversal: Extract<TopUpPackReversal, { found: true }>): string => {
  if (reversal.unrecoverable > 0) {
    return reversal.reversed > 0 ? "pack_reversal_partial" : "pack_reversal_nothing_left";
  }
  return reversal.reversed > 0 ? "pack_reversed" : "pack_reversal_already_applied";
};

/**
 * Audits what one reversal changed and returns its counts, named in the pack's unit, for the log
 * line. Both counts are this reversal's own, never a running total, so staff can sum the entries.
 * A part the account already spent is a failure for staff to follow up with the customer; a
 * reversal that changed nothing (a share an earlier one already covered) audits nothing.
 */
const auditReversal = async (
  deps: BillingWebhookHandlerDeps,
  input: {
    event: { id: string; type: string };
    pack: TopUpPackKind;
    accountId: string;
    reference: string;
    chargeId: string | null;
    share: number;
    reversal: Extract<TopUpPackReversal, { found: true }>;
  },
): Promise<Record<string, number>> => {
  const { event, pack, accountId, reference, chargeId, share, reversal } = input;
  const counts = topUpPackReversalFacts(pack, reversal);
  if (reversalOutcome(reversal) !== "pack_reversal_already_applied") {
    await recordAuditSafely(deps, {
      accountId,
      workspaceId: null,
      eventType: "billing.pack_reversed",
      eventStatus: reversal.unrecoverable > 0 ? "failure" : "success",
      metadata: { eventId: event.id, eventType: event.type, pack, chargeId, reference, share, ...counts },
    });
  }
  return counts;
};

interface AutoTopUpShutOff {
  packs: TopUpPackKind[];
  reason: Extract<AutoTopUpDisabledReason, "payment_disputed" | "payment_refunded">;
}

/**
 * Which auto top-ups a returned payment turns off. A dispute turns off every one the account has,
 * since each charges the card that disputed. A refund that took units back turns off that pack's
 * alone: the balance it lowered would otherwise send the next sweep to buy the same pack straight
 * back onto the card it was just refunded to.
 */
const autoTopUpShutOff = (
  deps: BillingWebhookHandlerDeps,
  pack: TopUpPackKind,
  input: { disputed: boolean; reversal: TopUpPackReversal },
): AutoTopUpShutOff | null => {
  if (input.disputed) {
    return { packs: Object.keys(deps.autoTopUps) as TopUpPackKind[], reason: "payment_disputed" };
  }
  return input.reversal.found && input.reversal.reversed > 0 ? { packs: [pack], reason: "payment_refunded" } : null;
};

/** Turns off each named auto top-up that is on. Reports the packs it turned off. */
const turnOffAutoTopUps = async (
  deps: BillingWebhookHandlerDeps,
  accountId: string,
  shutOff: AutoTopUpShutOff | null,
): Promise<AutoTopUpShutOff | null> => {
  if (!shutOff) {
    return null;
  }
  const turnedOff: TopUpPackKind[] = [];
  for (const pack of shutOff.packs) {
    const autoTopUps = deps.autoTopUps[pack];
    const settings = await autoTopUps.getSettings(accountId);
    if (settings?.enabled) {
      await autoTopUps.disable({ accountId, reason: shutOff.reason });
      turnedOff.push(pack);
    }
  }
  return { packs: turnedOff, reason: shutOff.reason };
};

const auditAutoTopUpsTurnedOff = async (
  deps: BillingWebhookHandlerDeps,
  accountId: string,
  turnedOff: AutoTopUpShutOff | null,
  metadata: Record<string, unknown>,
): Promise<void> => {
  for (const pack of turnedOff?.packs ?? []) {
    await recordAuditSafely(deps, {
      accountId,
      workspaceId: null,
      eventType: "billing.auto_top_up_disabled",
      eventStatus: "success",
      metadata: { ...metadata, pack, reason: turnedOff!.reason },
    });
  }
};

/**
 * A refund or dispute on a pack's payment: takes back the unspent part of that pack's grant, on
 * the pack's own ledger, in proportion to how much of the price the customer has had back so far.
 * What was already spent stays spent and is audited for staff. A dispute turns the account's auto
 * top-ups off, and a refund that took units back turns off that pack's (see `autoTopUpShutOff`). A
 * charge for anything but a pack is left alone; one that can only be a pack but names none is
 * audited for staff.
 */
const reversePackPayment = async (
  event: { id: string; type: string },
  charge: StripeChargeEventData,
  deps: BillingWebhookHandlerDeps,
  options: { disputed: boolean },
): Promise<EventOutcome> => {
  const match = packGrantForPurchase(charge.purchase);
  if (match.match === "not_a_pack") {
    return { outcome: "not_a_pack", accountId: null };
  }
  const baseMetadata = { eventId: event.id, eventType: event.type, chargeId: charge.id };
  if (match.match === "unresolved") {
    await recordAuditSafely(deps, {
      accountId: match.accountId,
      workspaceId: null,
      eventType: "billing.pack_reversal_unmatched",
      eventStatus: "failure",
      metadata: { ...baseMetadata, reason: match.reason },
    });
    return { outcome: "pack_reversal_unmatched", accountId: match.accountId, facts: { reason: match.reason } };
  }
  const { pack, accountId, reference } = match;
  const share = returnedShare(charge);

  // Replaced inside the claimed transaction below, which always runs before it is read; a holder
  // keeps TypeScript from narrowing it to this placeholder across the callback.
  const settled: { reversal: TopUpPackReversal; autoTopUpsOff: AutoTopUpShutOff | null } = {
    reversal: { found: false },
    autoTopUpsOff: null,
  };
  const result = await applyIdempotently(
    deps.repository,
    { eventId: event.id, eventType: event.type, accountId, outcome: "pack_reversal" },
    async () => {
      // Safe to re-run on a retry: the ledger reverses toward an absolute share of the grant.
      settled.reversal = await reverseTopUpPack(deps.usage, pack, { accountId, reference, share });
      const shutOff = autoTopUpShutOff(deps, pack, { disputed: options.disputed, reversal: settled.reversal });
      settled.autoTopUpsOff = await turnOffAutoTopUps(deps, accountId, shutOff);
    },
  );
  if (result === "duplicate") {
    return { outcome: "duplicate", accountId };
  }
  const { reversal, autoTopUpsOff } = settled;
  await auditAutoTopUpsTurnedOff(deps, accountId, autoTopUpsOff, baseMetadata);
  if (!reversal.found) {
    // A refund that reached us before its pack's grant is reversed when that grant lands. A pack
    // granted before grants were keyed by checkout session or invoice never matches, so this entry
    // is staff's cue to reverse it by hand.
    await recordAuditSafely(deps, {
      accountId,
      workspaceId: null,
      eventType: "billing.pack_reversal_unmatched",
      eventStatus: "failure",
      metadata: { ...baseMetadata, pack, reference, share, reason: "no_grant" },
    });
    return { outcome: "pack_reversal_unmatched", accountId, facts: { reason: "no_grant", pack } };
  }
  const counts = await auditReversal(deps, { event, pack, accountId, reference, chargeId: charge.id, share, reversal });
  return { outcome: reversalOutcome(reversal), accountId, facts: { pack, ...counts } };
};

const handleSubscriptionUpdated = async (
  event: Extract<StripeWebhookEvent, { type: "customer.subscription.updated" }>,
  deps: BillingWebhookHandlerDeps,
): Promise<{ outcome: string; accountId: string | null }> => {
  const { subscription } = event;
  const row = await deps.repository.findByStripeCustomer(subscription.customerId);
  if (!row) {
    return { outcome: "unknown_customer", accountId: null };
  }
  const accountId = row.accountId;
  const status = statusFromStripe(subscription.status);
  const priceChanged = subscription.priceId !== null && subscription.priceId !== row.priceId;

  let planId: PlanId | null = null;
  if (priceChanged) {
    planId = await resolvePlanId(deps, subscription.productId);
  }
  const outcome = priceChanged && !planId ? "unmapped_price" : priceChanged ? "plan_assigned" : "subscription_updated";
  if (outcome === "unmapped_price") {
    return { outcome, accountId };
  }

  const result = await applyIdempotently(
    deps.repository,
    { eventId: event.id, eventType: event.type, accountId, outcome },
    async (tx) => {
      await tx.upsertCustomer({
        accountId,
        stripeCustomerId: subscription.customerId,
        stripeSubscriptionId: subscription.id,
        priceId: subscription.priceId,
        interval: subscription.interval,
        status,
        currentPeriodEnd: toDate(subscription.currentPeriodEnd),
      });
      if (priceChanged && planId) {
        await deps.usage.assignProfile(accountId, planId);
      }
    },
  );
  if (result === "duplicate") {
    return { outcome: "duplicate", accountId };
  }
  if (outcome === "plan_assigned" && planId) {
    await deps.audit.record({
      accountId,
      workspaceId: null,
      eventType: "billing.plan_assigned",
      eventStatus: "success",
      metadata: { eventId: event.id, eventType: event.type, planId },
    });
    const display = planDisplay(planId);
    await sendBillingNotice(deps, {
      accountId,
      eventId: event.id,
      build: () => buildPlanChangedEmail({ accountId, planName: display.name, monthlyConversations: display.monthlyConversations, appBaseUrl: deps.appBaseUrl }),
    });
  }
  return { outcome, accountId };
};

const handleSubscriptionDeleted = async (
  event: Extract<StripeWebhookEvent, { type: "customer.subscription.deleted" }>,
  deps: BillingWebhookHandlerDeps,
): Promise<{ outcome: string; accountId: string | null }> => {
  const { subscription } = event;
  const row = await deps.repository.findByStripeCustomer(subscription.customerId);
  if (!row) {
    return { outcome: "unknown_customer", accountId: null };
  }
  const accountId = row.accountId;
  const planId = PLAN_CATALOG.defaultPlanId;

  const result = await applyIdempotently(
    deps.repository,
    { eventId: event.id, eventType: event.type, accountId, outcome: "subscription_canceled" },
    async (tx) => {
      await tx.upsertCustomer({ accountId, stripeCustomerId: subscription.customerId, status: "canceled" });
      await deps.usage.assignProfile(accountId, planId);
    },
  );
  if (result === "duplicate") {
    return { outcome: "duplicate", accountId };
  }
  await deps.audit.record({
    accountId,
    workspaceId: null,
    eventType: "billing.subscription_canceled",
    eventStatus: "success",
    metadata: { eventId: event.id, eventType: event.type, planId },
  });
  const display = planDisplay(planId);
  await sendBillingNotice(deps, {
    accountId,
    eventId: event.id,
    build: () => buildSubscriptionEndedEmail({ accountId, planName: display.name, monthlyConversations: display.monthlyConversations, appBaseUrl: deps.appBaseUrl }),
  });
  return { outcome: "subscription_canceled", accountId };
};

const handleInvoicePaid = async (
  event: Extract<StripeWebhookEvent, { type: "invoice.paid" }>,
  deps: BillingWebhookHandlerDeps,
): Promise<{ outcome: string; accountId: string | null }> => {
  const { invoice } = event;

  if (invoice.metadata.radioso_kind === "auto_top_up") {
    return handleAutoTopUpInvoicePaid(event, deps);
  }

  const row = await deps.repository.findByStripeCustomer(invoice.customerId);
  if (!row) {
    return { outcome: "unknown_customer", accountId: null };
  }
  const accountId = row.accountId;

  const result = await applyIdempotently(
    deps.repository,
    { eventId: event.id, eventType: event.type, accountId, outcome: "active" },
    async (tx) => {
      await tx.upsertCustomer({ accountId, stripeCustomerId: invoice.customerId, status: "active" });
    },
  );
  return { outcome: result === "duplicate" ? "duplicate" : "active", accountId };
};

/**
 * `invoice.paid` for a pack created by the auto-top-up sweep (`radioso_kind: auto_top_up` in the
 * invoice's own metadata, read before any customer lookup; `radioso_pack` names the pack). Always
 * attempts to grant the pack -- the grant dedupes on `reference`, and a conversation pack repays
 * any grace debt first, same as a one-off top-up purchase -- and resolves the row to `paid` from either
 * `pending` or `failed`: an out-of-order `invoice.payment_failed` for the same charge may have
 * already marked it failed before this event arrived (a retried attempt that ultimately
 * succeeded, or plain out-of-order delivery), and this still counts it toward the monthly cap
 * once resolved. The dispatcher may already have settled this same pack synchronously from its
 * own charge call -- the grant's `applied` is `false` when that already happened, under the exact
 * same reference this uses, and this webhook is then a pure backup: it still confirms the grant
 * and the row, but audits nothing, since nothing new happened here. Leaves the subscription's
 * status row untouched: this invoice is out of band from the subscription's own billing cycle.
 */
const handleAutoTopUpInvoicePaid = async (
  event: Extract<StripeWebhookEvent, { type: "invoice.paid" }>,
  deps: BillingWebhookHandlerDeps,
): Promise<{ outcome: string; accountId: string | null }> => {
  const { invoice } = event;
  const accountId = invoice.metadata.account_id;
  const autoTopUpId = invoice.metadata.auto_top_up_id;
  if (!accountId || !autoTopUpId) {
    return { outcome: "unmapped_price", accountId: accountId ?? null };
  }
  const pack = topUpPackOf(invoice.metadata.radioso_pack);

  let granted = false;
  const result = await applyIdempotently(
    deps.repository,
    { eventId: event.id, eventType: event.type, accountId, outcome: "auto_top_up_paid" },
    async () => {
      const grant = await grantTopUpPack(deps.usage, pack, {
        accountId,
        reference: autoTopUpPackReference(invoice.id),
        source: "auto_top_up",
      });
      granted = grant.applied;
      await deps.autoTopUps[pack].markPaid(autoTopUpId);
    },
  );
  if (result === "duplicate") {
    return { outcome: "duplicate", accountId };
  }
  if (!granted) {
    // Already settled -- most likely the dispatcher's own charge call saw "paid" and granted
    // the pack synchronously, before this webhook ever arrived. Confirmed, not reported.
    return { outcome: "already_settled", accountId };
  }
  await recordAuditSafely(deps, {
    accountId,
    workspaceId: null,
    eventType: "billing.auto_top_up_paid",
    eventStatus: "success",
    metadata: { eventId: event.id, autoTopUpId, pack, ...topUpPackGrantFacts(pack) },
  });
  return { outcome: "auto_top_up_paid", accountId };
};

const handleInvoicePaymentFailed = async (
  event: Extract<StripeWebhookEvent, { type: "invoice.payment_failed" }>,
  deps: BillingWebhookHandlerDeps,
): Promise<{ outcome: string; accountId: string | null }> => {
  const { invoice } = event;

  if (invoice.metadata.radioso_kind === "auto_top_up") {
    return handleAutoTopUpInvoicePaymentFailed(event, deps);
  }

  const row = await deps.repository.findByStripeCustomer(invoice.customerId);
  if (!row) {
    return { outcome: "unknown_customer", accountId: null };
  }
  const accountId = row.accountId;

  const result = await applyIdempotently(
    deps.repository,
    { eventId: event.id, eventType: event.type, accountId, outcome: "payment_failed" },
    async (tx) => {
      // Never downgrades: Stripe's own dunning handles retries, and `customer.subscription.deleted`
      // is the only trigger back to the free plan.
      await tx.upsertCustomer({ accountId, stripeCustomerId: invoice.customerId, status: "past_due" });
    },
  );
  if (result === "duplicate") {
    return { outcome: "duplicate", accountId };
  }
  await deps.audit.record({
    accountId,
    workspaceId: null,
    eventType: "billing.payment_failed",
    eventStatus: "success",
    metadata: { eventId: event.id, eventType: event.type },
  });
  await sendBillingNotice(deps, {
    accountId,
    eventId: event.id,
    build: () => buildPaymentFailedEmail({ accountId, appBaseUrl: deps.appBaseUrl }),
  });
  return { outcome: "payment_failed", accountId };
};

/**
 * `invoice.payment_failed` for an auto-top-up pack. Order-safe against `invoice.paid` for the
 * SAME invoice arriving first (a retried charge that succeeded, or ordinary out-of-order webhook
 * delivery). The `findById` read is a fast path only -- it can never be the sole guard, since
 * `invoice.paid` can commit between that read and the transition below. The real guard is
 * `markFailed`'s atomic `pending -> failed` transition: disabling, voiding, and emailing all run
 * only when that transition is the one that actually changed the row. If it reports `false` --
 * paid won the race either before or during this handler -- this is a pure no-op: no disable, no
 * email, no void, since the paid webhook already resolved it. Never fails the webhook on a
 * declined one-off charge by setting the subscription itself `past_due`; the subscription row is
 * never touched here.
 */
const handleAutoTopUpInvoicePaymentFailed = async (
  event: Extract<StripeWebhookEvent, { type: "invoice.payment_failed" }>,
  deps: BillingWebhookHandlerDeps,
): Promise<{ outcome: string; accountId: string | null }> => {
  const { invoice } = event;
  const accountId = invoice.metadata.account_id;
  const autoTopUpId = invoice.metadata.auto_top_up_id;
  if (!accountId || !autoTopUpId) {
    return { outcome: "unmapped_price", accountId: accountId ?? null };
  }
  const pack = topUpPackOf(invoice.metadata.radioso_pack);
  const autoTopUps = deps.autoTopUps[pack];

  const existing = await autoTopUps.findById(autoTopUpId);
  if (existing?.status === "paid") {
    return { outcome: "superseded", accountId };
  }

  let changed = false;
  const result = await applyIdempotently(
    deps.repository,
    { eventId: event.id, eventType: event.type, accountId, outcome: "auto_top_up_failed" },
    async () => {
      changed = await autoTopUps.markFailed({ id: autoTopUpId, failureCode: "payment_failed" });
      if (changed) {
        await autoTopUps.disable({ accountId, reason: "payment_failed" });
      }
    },
  );
  if (result === "duplicate") {
    return { outcome: "duplicate", accountId };
  }
  if (!changed) {
    // `invoice.paid` committed the transition first, between our pre-check above and this one --
    // its own markPaid already resolved the row; nothing here was ours to do.
    return { outcome: "superseded", accountId };
  }
  try {
    await deps.gateway.voidInvoice(invoice.id);
  } catch {
    // Already void (the sweep's own decline handling voided it first) or already paid -- either
    // way, nothing left to undo.
  }
  await deps.audit.record({
    accountId,
    workspaceId: null,
    eventType: "billing.auto_top_up_failed",
    eventStatus: "success",
    metadata: { eventId: event.id, autoTopUpId, pack },
  });
  await sendBillingNotice(deps, {
    accountId,
    eventId: event.id,
    build: () => buildAutoTopUpFailedEmail({ accountId, appBaseUrl: deps.appBaseUrl, pack }),
  });
  return { outcome: "auto_top_up_failed", accountId };
};

export const handleBillingWebhookEvent = async (
  event: StripeWebhookEvent,
  deps: BillingWebhookHandlerDeps,
): Promise<BillingWebhookResult> => {
  // The union's catch-all member (`{ id: string; type: string }`, for event types we never act
  // on) has a non-literal `type`, so `switch (event.type)` cannot narrow it away from the literal
  // cases below -- each branch re-asserts the member the runtime switch already guarantees.
  let result: EventOutcome;
  switch (event.type) {
    case "checkout.session.completed":
      result = await handleCheckoutCompleted(
        event as Extract<StripeWebhookEvent, { type: "checkout.session.completed" }>,
        deps,
      );
      break;
    case "customer.subscription.updated":
      result = await handleSubscriptionUpdated(
        event as Extract<StripeWebhookEvent, { type: "customer.subscription.updated" }>,
        deps,
      );
      break;
    case "customer.subscription.deleted":
      result = await handleSubscriptionDeleted(
        event as Extract<StripeWebhookEvent, { type: "customer.subscription.deleted" }>,
        deps,
      );
      break;
    case "invoice.paid":
      result = await handleInvoicePaid(event as Extract<StripeWebhookEvent, { type: "invoice.paid" }>, deps);
      break;
    case "invoice.payment_failed":
      result = await handleInvoicePaymentFailed(
        event as Extract<StripeWebhookEvent, { type: "invoice.payment_failed" }>,
        deps,
      );
      break;
    case "checkout.session.async_payment_succeeded":
      result = await handleAsyncPaymentSucceeded(
        event as Extract<StripeWebhookEvent, { type: "checkout.session.async_payment_succeeded" }>,
        deps,
      );
      break;
    case "checkout.session.async_payment_failed":
      result = handleAsyncPaymentFailed(
        event as Extract<StripeWebhookEvent, { type: "checkout.session.async_payment_failed" }>,
      );
      break;
    case "charge.refunded": {
      const { charge } = event as Extract<StripeWebhookEvent, { type: "charge.refunded" }>;
      result = await reversePackPayment(event, charge, deps, { disputed: false });
      break;
    }
    case "charge.dispute.funds_withdrawn": {
      // Only once funds are withdrawn: an inquiry (`warning_*`) takes no money and is left alone.
      const { dispute } = event as Extract<StripeWebhookEvent, { type: "charge.dispute.funds_withdrawn" }>;
      result = await reversePackPayment(event, dispute.charge, deps, { disputed: true });
      break;
    }
    default:
      result = { outcome: "ignored", accountId: null };
      break;
  }
  logOutcome(deps.logger, event, result);
  return { outcome: result.outcome };
};
