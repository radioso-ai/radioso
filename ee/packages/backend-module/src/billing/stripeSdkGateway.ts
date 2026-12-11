import Stripe from "stripe";

import type { BillingInterval } from "./planPricing.js";
import {
  StripeDefinitiveChargeError,
  StripeSignatureVerificationError,
  type StripeChargeAmounts,
  type StripeChargeEventData,
  type StripeChargePurchase,
  type StripeCheckoutPaymentStatus,
  type StripeCheckoutSessionEventData,
  type StripeCheckoutSessionParams,
  type StripeCustomerRef,
  type StripeDisputeEventData,
  type StripeGateway,
  type StripeInvoiceEventData,
  type StripePortalSessionParams,
  type StripePriceRef,
  type StripeProductRef,
  type StripeSubscriptionEventData,
  type StripeTopUpChargeParams,
  type StripeTopUpChargeResult,
  type StripeTopUpInvoiceDraftParams,
  type StripeWebhookEvent,
} from "./stripeGateway.js";

/**
 * Adapts the `stripe` SDK to the narrow {@link StripeGateway} port. Everything Stripe-specific
 * (API calls, expansions, raw field shapes) lives here; nothing outside this file imports `stripe`.
 */
export class StripeSdkGateway implements StripeGateway {
  private readonly client: Stripe;
  private readonly webhookSecret: string;

  constructor(input: { secretKey: string; webhookSecret: string }) {
    this.client = new Stripe(input.secretKey);
    this.webhookSecret = input.webhookSecret;
  }

  async findPriceByLookupKey(key: string): Promise<StripePriceRef | null> {
    const result = await this.client.prices.list({ lookup_keys: [key], active: true, limit: 1 });
    const price = result.data[0];
    if (!price) {
      return null;
    }
    return { id: price.id, lookupKey: price.lookup_key ?? null, productId: refId(price.product) };
  }

  async getProduct(id: string): Promise<StripeProductRef | null> {
    try {
      const product = await this.client.products.retrieve(id);
      return { id: product.id, metadata: product.metadata ?? {} };
    } catch {
      return null;
    }
  }

  async createCustomer(input: { email: string; accountId: string }): Promise<StripeCustomerRef> {
    const customer = await this.client.customers.create({
      email: input.email || undefined,
      metadata: { accountId: input.accountId },
    });
    return { id: customer.id };
  }

  async createCheckoutSession(params: StripeCheckoutSessionParams): Promise<{ url: string }> {
    const shared: Stripe.Checkout.SessionCreateParams = {
      mode: params.mode,
      customer: params.customerId,
      client_reference_id: params.clientReferenceId,
      line_items: params.lineItems.map((item) => ({ price: item.price, quantity: item.quantity })),
      automatic_tax: { enabled: true },
      tax_id_collection: { enabled: true },
      billing_address_collection: "required",
      allow_promotion_codes: params.allowPromotionCodes,
      success_url: params.successUrl,
      cancel_url: params.cancelUrl,
    };
    const modeParams: Stripe.Checkout.SessionCreateParams =
      params.mode === "subscription"
        ? {
            customer_update: { address: "auto", name: "auto" },
            subscription_data: { metadata: params.subscriptionMetadata ?? {} },
          }
        : {
            customer_update: { address: "auto", name: "auto" },
            metadata: params.paymentMetadata ?? {},
            invoice_creation: { enabled: true },
          };

    const session = await this.client.checkout.sessions.create({ ...shared, ...modeParams });
    if (!session.url) {
      throw new Error("Stripe did not return a checkout session URL");
    }
    return { url: session.url };
  }

  async createPortalSession(params: StripePortalSessionParams): Promise<{ url: string }> {
    const session = await this.client.billingPortal.sessions.create({
      customer: params.customerId,
      return_url: params.returnUrl,
    });
    return { url: session.url };
  }

  async createTopUpInvoiceDraft(params: StripeTopUpInvoiceDraftParams): Promise<{ invoiceId: string }> {
    try {
      // Resolved explicitly: `InvoiceCreateParams.default_payment_method`'s own fallback ("the
      // subscription's default payment method, if any, or the customer's invoice settings")
      // applies when Stripe can tie the invoice to that subscription. This invoice is deliberately
      // standalone (no `subscription` field -- it is an out-of-cycle charge, not a renewal), so we
      // read the subscription's payment method ourselves rather than rely on that fallback.
      const subscription = await this.client.subscriptions.retrieve(params.subscriptionId);
      const defaultPaymentMethod = subscription.default_payment_method
        ? refId(subscription.default_payment_method)
        : undefined;

      const invoice = await this.client.invoices.create(
        {
          customer: params.customerId,
          collection_method: "charge_automatically",
          // Stripe must never retry collection on its own schedule -- a retry outside our control
          // could succeed on an invoice we already decided, from `invoice.payment_failed`, to void.
          // Only `chargeTopUpInvoice`'s own explicit `pay` call (and a later re-drive) may attempt it.
          auto_advance: false,
          automatic_tax: { enabled: true },
          // Explicit even though it is the API default: a stray pending item for this customer
          // (e.g. a future manual adjustment) must never ride along on an auto-top-up charge.
          pending_invoice_items_behavior: "exclude",
          ...(defaultPaymentMethod ? { default_payment_method: defaultPaymentMethod } : {}),
          metadata: params.metadata,
        },
        { idempotencyKey: params.idempotencyKey },
      );

      return { invoiceId: invoice.id };
    } catch (error) {
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        // A deleted subscription, or any other parameter Stripe rejects outright, never resolves
        // itself on retry -- definitive, same as a declined charge.
        throw new StripeDefinitiveChargeError(error.message, error.code ?? error.type);
      }
      throw error;
    }
  }

  async chargeTopUpInvoice(params: StripeTopUpChargeParams): Promise<StripeTopUpChargeResult> {
    try {
      // State-based, not just idempotency-key-based: Stripe keeps an idempotency key for 24h, so
      // a re-drive outside that window (never happens today -- the dispatcher gives up well
      // inside it -- but this is the cheap, durable guard regardless) must still recognize an
      // item a partial-success attempt already created, rather than trusting the key alone.
      const existingLines = await this.client.invoices.listLineItems(params.invoiceId, { limit: 100 });
      const hasTopUpLine = existingLines.data.some((line) => {
        const price = line.pricing?.price_details?.price;
        return price ? refId(price) === params.priceId : false;
      });
      if (!hasTopUpLine) {
        await this.client.invoiceItems.create(
          { customer: params.customerId, invoice: params.invoiceId, pricing: { price: params.priceId } },
          { idempotencyKey: `${params.idempotencyKey}:item` },
        );
      }

      const finalized = await this.client.invoices.finalizeInvoice(params.invoiceId, undefined, {
        idempotencyKey: `${params.idempotencyKey}:finalize`,
      });
      if (finalized.status === "paid") {
        return { status: "paid" };
      }

      // `auto_advance: false` means finalizing never attempts collection by itself; this is the
      // one and only payment attempt for this charge.
      const paid = await this.client.invoices.pay(finalized.id, undefined, {
        idempotencyKey: `${params.idempotencyKey}:pay`,
      });
      return { status: paid.status === "paid" ? "paid" : "open" };
    } catch (error) {
      if (error instanceof Stripe.errors.StripeCardError || error instanceof Stripe.errors.StripeInvalidRequestError) {
        throw new StripeDefinitiveChargeError(error.message, error.code ?? error.type);
      }
      // Ambiguous (network, timeout, 5xx, rate limit, auth, ...): rethrown as-is. The caller must
      // not treat this as a failed charge -- Stripe may have already collected payment.
      throw error;
    }
  }

  async voidInvoice(invoiceId: string): Promise<void> {
    await this.client.invoices.voidInvoice(invoiceId);
  }

  async isInvoicePaid(invoiceId: string): Promise<boolean> {
    const invoice = await this.client.invoices.retrieve(invoiceId);
    return invoice.status === "paid";
  }

  async constructWebhookEvent(rawBody: Buffer, signature: string): Promise<StripeWebhookEvent> {
    let event: Stripe.Event;
    try {
      event = this.client.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    } catch {
      throw new StripeSignatureVerificationError();
    }
    return this.adaptEvent(event);
  }

  private async adaptEvent(event: Stripe.Event): Promise<StripeWebhookEvent> {
    switch (event.type) {
      case "checkout.session.completed":
        return {
          id: event.id,
          type: "checkout.session.completed",
          session: await this.adaptCheckoutSession(event.data.object),
        };
      case "checkout.session.async_payment_succeeded":
        return {
          id: event.id,
          type: "checkout.session.async_payment_succeeded",
          session: await this.adaptCheckoutSession(event.data.object),
        };
      case "checkout.session.async_payment_failed":
        return {
          id: event.id,
          type: "checkout.session.async_payment_failed",
          session: await this.adaptCheckoutSession(event.data.object),
        };
      case "charge.refunded":
        return { id: event.id, type: "charge.refunded", charge: await this.adaptCharge(event.data.object) };
      case "charge.dispute.funds_withdrawn":
        return {
          id: event.id,
          type: "charge.dispute.funds_withdrawn",
          dispute: await this.adaptDispute(event.data.object),
        };
      case "customer.subscription.updated":
        return {
          id: event.id,
          type: "customer.subscription.updated",
          subscription: adaptSubscription(event.data.object),
        };
      case "customer.subscription.deleted":
        return {
          id: event.id,
          type: "customer.subscription.deleted",
          subscription: adaptSubscription(event.data.object),
        };
      case "invoice.paid":
        return { id: event.id, type: "invoice.paid", invoice: adaptInvoice(event.data.object) };
      case "invoice.payment_failed":
        return { id: event.id, type: "invoice.payment_failed", invoice: adaptInvoice(event.data.object) };
      default:
        return { id: event.id, type: event.type };
    }
  }

  /** `readPayment` reads the charge behind a one-off payment session too, so the grant can see a
   *  refund or dispute that arrived before it. A session read only to name a refunded purchase
   *  skips it: the refund event already carries the charge. */
  private async adaptCheckoutSession(
    raw: Stripe.Checkout.Session,
    options: { readPayment: boolean } = { readPayment: true },
  ): Promise<StripeCheckoutSessionEventData> {
    const full = await this.client.checkout.sessions.retrieve(raw.id, {
      expand: ["line_items.data.price"],
    });
    const lineItem = full.line_items?.data[0];
    const price = lineItem?.price ?? null;

    let productId: string | null = price ? refId(price.product) : null;
    let interval: BillingInterval | null = price?.recurring ? normalizeInterval(price.recurring.interval) : null;
    let currentPeriodEnd: number | null = null;

    if (full.mode === "subscription" && typeof full.subscription === "string") {
      const subscription = await this.client.subscriptions.retrieve(full.subscription);
      const item = subscription.items.data[0];
      if (item) {
        productId = refId(item.price.product);
        interval = normalizeInterval(item.price.recurring?.interval);
        currentPeriodEnd = item.current_period_end ?? null;
      }
    }

    return {
      id: full.id,
      mode: normalizeMode(full.mode),
      customerId: full.customer ? refId(full.customer) : null,
      clientReferenceId: full.client_reference_id ?? null,
      subscriptionId: full.subscription ? refId(full.subscription) : null,
      priceId: price?.id ?? null,
      priceLookupKey: price?.lookup_key ?? null,
      productId,
      interval,
      currentPeriodEnd,
      paymentStatus: normalizePaymentStatus(full.payment_status),
      metadata: full.metadata ?? {},
      payment:
        options.readPayment && full.mode === "payment" && full.payment_intent
          ? await this.readSettledCharge(refId(full.payment_intent))
          : null,
    };
  }

  private async readSettledCharge(paymentIntentId: string): Promise<StripeChargeAmounts | null> {
    const paymentIntent = await this.client.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] });
    const charge = paymentIntent.latest_charge;
    return charge && typeof charge !== "string" ? this.adaptChargeAmounts(charge) : null;
  }

  private async adaptChargeAmounts(charge: Stripe.Charge): Promise<StripeChargeAmounts> {
    return {
      id: charge.id,
      amount: charge.amount,
      amountRefunded: charge.amount_refunded,
      amountDisputed: charge.disputed ? await this.withdrawnDisputeAmount(charge.id) : 0,
    };
  }

  /** What open and lost disputes have withdrawn from a charge. An inquiry withdraws nothing, and a
   *  won dispute has given its funds back. */
  private async withdrawnDisputeAmount(chargeId: string): Promise<number> {
    const disputes = await this.client.disputes.list({ charge: chargeId, limit: 10 });
    return disputes.data
      .filter((dispute) => FUNDS_WITHDRAWN_DISPUTE_STATUSES.has(dispute.status))
      .reduce((total, dispute) => total + dispute.amount, 0);
  }

  private async adaptCharge(charge: Stripe.Charge): Promise<StripeChargeEventData> {
    return {
      ...(await this.adaptChargeAmounts(charge)),
      purchase: charge.payment_intent ? await this.resolvePurchase(refId(charge.payment_intent)) : null,
    };
  }

  private async adaptDispute(dispute: Stripe.Dispute): Promise<StripeDisputeEventData> {
    const charge = typeof dispute.charge === "string" ? await this.client.charges.retrieve(dispute.charge) : dispute.charge;
    return { id: dispute.id, charge: await this.adaptCharge(charge) };
  }

  /**
   * What a payment intent paid for: the checkout session that created it, else the invoice it
   * settled (an auto-top-up pack, or a subscription invoice). A checkout session comes first: a
   * one-off checkout also creates an invoice after payment, and the session is what names the pack.
   */
  private async resolvePurchase(paymentIntentId: string): Promise<StripeChargePurchase | null> {
    const sessions = await this.client.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 });
    const session = sessions.data[0];
    if (session) {
      return { kind: "checkout_session", session: await this.adaptCheckoutSession(session, { readPayment: false }) };
    }
    const payments = await this.client.invoicePayments.list({
      payment: { type: "payment_intent", payment_intent: paymentIntentId },
      limit: 1,
      expand: ["data.invoice"],
    });
    const invoice = payments.data[0]?.invoice;
    return invoice && typeof invoice !== "string" && !invoice.deleted
      ? { kind: "invoice", invoice: adaptInvoice(invoice) }
      : null;
  }
}

const refId = (value: string | { id: string } | null | undefined): string => {
  if (!value) {
    throw new Error("Expected a Stripe object reference but received none");
  }
  return typeof value === "string" ? value : value.id;
};

const normalizeInterval = (value: string | null | undefined): BillingInterval | null =>
  value === "month" || value === "year" ? value : null;

// Stripe's own `Session.Mode` type is `'payment' | 'setup' | 'subscription' | (string & {})` --
// a forward-compatible "branded string" that widens past our narrower literal union.
const normalizeMode = (value: string): "subscription" | "payment" | "setup" =>
  value === "subscription" || value === "setup" ? value : "payment";

/** Dispute statuses whose funds have left the account: still open, or lost. The `warning_*`
 *  inquiry statuses withdraw nothing, and `won` has returned the funds. */
const FUNDS_WITHDRAWN_DISPUTE_STATUSES: ReadonlySet<string> = new Set(["needs_response", "under_review", "lost"]);

// Same branded-string widening as `Session.Mode`. A status this code doesn't know reads as
// `unpaid`, so nothing is granted on it.
const normalizePaymentStatus = (value: string): StripeCheckoutPaymentStatus =>
  value === "paid" || value === "no_payment_required" ? value : "unpaid";

const adaptSubscription = (subscription: Stripe.Subscription): StripeSubscriptionEventData => {
  const item = subscription.items.data[0];
  return {
    id: subscription.id,
    customerId: refId(subscription.customer),
    status: subscription.status,
    priceId: item?.price.id ?? null,
    productId: item ? refId(item.price.product) : null,
    interval: item?.price.recurring ? normalizeInterval(item.price.recurring.interval) : null,
    currentPeriodEnd: item?.current_period_end ?? null,
  };
};

const adaptInvoice = (invoice: Stripe.Invoice): StripeInvoiceEventData => ({
  id: invoice.id,
  customerId: invoice.customer ? refId(invoice.customer) : "",
  metadata: invoice.metadata ?? {},
  hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
});
