/**
 * The payment rules every prepaid pack shares, whatever it grants: when a checkout has settled
 * enough to grant the pack, which grant a later refund or dispute points back to, and how much of
 * that grant the money returned takes back. Pure: knows Radioso's pack rules and the narrow Stripe
 * shapes from `stripeGateway.ts`, never the SDK, the database, or the ledger that holds the grant.
 * A new pack kind adds its own matcher, grant, and reversal; the decisions here apply unchanged.
 */
import type {
  StripeChargeAmounts,
  StripeChargePurchase,
  StripeCheckoutPaymentStatus,
  StripeCheckoutSessionEventData,
} from "./stripeGateway.js";

/** The `kind` a top-up pack checkout carries in its session metadata, set when the session is
 *  created. It names the pack for good, while the price's lookup key moves with each price change. */
export const TOP_UP_CHECKOUT_KIND = "topup";

type PackGrantDecision = { grant: true } | { grant: false; reason: "unpaid" | "no_payment_required" };

/**
 * A pack is granted only once its money is collected. `unpaid` waits for Stripe's
 * `async_payment_succeeded`; `no_payment_required` is never granted, since a pack checkout takes
 * no promotion code and a pack that cost nothing means something slipped past checkout.
 */
export const packGrantDecision = (status: StripeCheckoutPaymentStatus): PackGrantDecision =>
  status === "paid" ? { grant: true } : { grant: false, reason: status };

/** Whether a checkout session sold a top-up pack: a one-off payment Radioso created as one. */
export const isPackCheckout = (session: StripeCheckoutSessionEventData): boolean =>
  session.mode === "payment" && session.metadata.kind === TOP_UP_CHECKOUT_KIND;

/**
 * One grant per checkout session, whichever event settles it -- `completed` for a card,
 * `async_payment_succeeded` for a delayed method -- so a second settling event finds the grant
 * already made. A refund finds the same grant again through the session.
 */
export const checkoutPackReference = (sessionId: string): string => `checkout_session:${sessionId}`;

/** One grant per auto-top-up invoice, shared by the sweep's own charge call and `invoice.paid`. */
export const autoTopUpPackReference = (invoiceId: string): string => `auto_top_up:${invoiceId}`;

/**
 * What a charge's purchase comes to. `unresolved` is a payment that can only have been a pack --
 * every one-off checkout and every `auto_top_up` invoice Radioso creates is one -- but that names
 * no pack or no account, so staff must look at it by hand.
 */
type PackPurchaseMatch =
  | { kind: "pack"; accountId: string; reference: string }
  | { kind: "unresolved"; accountId: string | null; reason: "no_account" | "unrecognised_checkout" }
  | { kind: "not_a_pack" };

export const packGrantForPurchase = (purchase: StripeChargePurchase | null): PackPurchaseMatch => {
  if (purchase?.kind === "checkout_session") {
    const { session } = purchase;
    if (session.mode !== "payment") {
      return { kind: "not_a_pack" };
    }
    if (!isPackCheckout(session)) {
      return { kind: "unresolved", accountId: session.clientReferenceId, reason: "unrecognised_checkout" };
    }
    return session.clientReferenceId
      ? { kind: "pack", accountId: session.clientReferenceId, reference: checkoutPackReference(session.id) }
      : { kind: "unresolved", accountId: null, reason: "no_account" };
  }
  if (purchase?.kind === "invoice") {
    const { id, metadata } = purchase.invoice;
    if (metadata.radioso_kind !== "auto_top_up") {
      return { kind: "not_a_pack" };
    }
    return metadata.account_id
      ? { kind: "pack", accountId: metadata.account_id, reference: autoTopUpPackReference(id) }
      : { kind: "unresolved", accountId: null, reason: "no_account" };
  }
  return { kind: "not_a_pack" };
};

/**
 * How much of the price the customer has had back so far, from 0 to 1: every refund (Stripe's
 * `amount_refunded` is already cumulative) plus whatever open or lost disputes withdrew.
 */
export const returnedShare = (charge: StripeChargeAmounts): number =>
  charge.amount > 0 ? Math.min(1, Math.max(0, (charge.amountRefunded + charge.amountDisputed) / charge.amount)) : 0;
