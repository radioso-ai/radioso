/**
 * The payment rules every prepaid pack shares, whatever it grants: when a checkout has settled
 * enough to grant the pack, which grant a later refund or dispute points back to, and how much of
 * that grant the refund takes back. Pure: knows Radioso's pack rules and the narrow Stripe shapes
 * from `stripeGateway.ts`, never the SDK, the database, or the ledger that holds the grant.
 */
import { isTopUpPrice } from "./planPricing.js";
import type {
  StripeChargeEventData,
  StripeChargePurchase,
  StripeCheckoutPaymentStatus,
  StripeCheckoutSessionEventData,
  StripeDisputeEventData,
} from "./stripeGateway.js";

type PackGrantDecision = { grant: true } | { grant: false; reason: "unpaid" | "no_payment_required" };

/**
 * A pack is granted only once its money is collected. `unpaid` waits for Stripe's
 * `async_payment_succeeded`; `no_payment_required` is never granted, since a pack checkout takes
 * no promotion code and a pack that cost nothing means something slipped past checkout.
 */
export const packGrantDecision = (status: StripeCheckoutPaymentStatus): PackGrantDecision =>
  status === "paid" ? { grant: true } : { grant: false, reason: status };

/** Whether a checkout session sold a pack: a one-off payment for the pack's price. */
export const isPackCheckout = (session: StripeCheckoutSessionEventData): boolean =>
  session.mode === "payment" && isTopUpPrice({ lookup_key: session.priceLookupKey });

/**
 * One grant per checkout session, whichever event settles it -- `completed` for a card,
 * `async_payment_succeeded` for a delayed method -- so a second settling event finds the grant
 * already made. A refund finds the same grant again through the session.
 */
export const checkoutPackReference = (sessionId: string): string => `checkout_session:${sessionId}`;

/** One grant per auto-top-up invoice, shared by the sweep's own charge call and `invoice.paid`. */
export const autoTopUpPackReference = (invoiceId: string): string => `auto_top_up:${invoiceId}`;

interface PackGrantRef {
  accountId: string;
  reference: string;
}

/** The pack grant a charge paid for, or null when it paid for anything else (a subscription invoice, another product). */
export const packGrantForPurchase = (purchase: StripeChargePurchase | null): PackGrantRef | null => {
  if (purchase?.kind === "checkout_session") {
    const { session } = purchase;
    return session.clientReferenceId && isPackCheckout(session)
      ? { accountId: session.clientReferenceId, reference: checkoutPackReference(session.id) }
      : null;
  }
  if (purchase?.kind === "invoice") {
    const { id, metadata } = purchase.invoice;
    return metadata.radioso_kind === "auto_top_up" && metadata.account_id
      ? { accountId: metadata.account_id, reference: autoTopUpPackReference(id) }
      : null;
  }
  return null;
};

const shareOf = (returned: number, paid: number): number => (paid > 0 ? Math.min(1, Math.max(0, returned / paid)) : 0);

/** How much of the price a refund has given back so far; Stripe's `amount_refunded` is already cumulative. */
export const refundedShare = (charge: StripeChargeEventData): number => shareOf(charge.amountRefunded, charge.amount);

/** A dispute pulls its amount back on top of whatever was already refunded on the same charge. */
export const disputedShare = (dispute: StripeDisputeEventData): number =>
  shareOf(dispute.charge.amountRefunded + dispute.amount, dispute.charge.amount);
