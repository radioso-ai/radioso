/**
 * The payment rules every prepaid pack shares, whatever it grants: when a checkout has settled
 * enough to grant the pack, which grant a later refund or dispute points back to, and how much of
 * that grant the money returned takes back. Pure: knows Radioso's pack rules and the narrow Stripe
 * shapes from `stripeGateway.ts`, never the SDK, the database, or the ledger that holds the grant.
 * Which pack a purchase bought comes from `topUpPacks.ts`, as does each pack's own grant and
 * reversal; the decisions here apply to every pack unchanged.
 */
import type {
  StripeChargeAmounts,
  StripeChargePurchase,
  StripeCheckoutPaymentStatus,
  StripeCheckoutSessionEventData,
} from "./stripeGateway.js";
import { topUpPackForCheckoutKind, topUpPackOf, type TopUpPackKind } from "./topUpPacks.js";

type PackGrantDecision = { grant: true } | { grant: false; reason: "unpaid" | "no_payment_required" };

/**
 * A pack is granted only once its money is collected. `unpaid` waits for Stripe's
 * `async_payment_succeeded`; `no_payment_required` is never granted, since a pack checkout takes
 * no promotion code and a pack that cost nothing means something slipped past checkout.
 */
export const packGrantDecision = (status: StripeCheckoutPaymentStatus): PackGrantDecision =>
  status === "paid" ? { grant: true } : { grant: false, reason: status };

/** The pack a checkout session sold: a one-off payment Radioso created as one, named by its
 *  metadata `kind`. Null for any other checkout. */
export const checkoutPack = (session: StripeCheckoutSessionEventData): TopUpPackKind | null =>
  session.mode === "payment" ? topUpPackForCheckoutKind(session.metadata.kind) : null;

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
  | { match: "pack"; pack: TopUpPackKind; accountId: string; reference: string }
  | { match: "unresolved"; accountId: string | null; reason: "no_account" | "unrecognised_checkout" }
  | { match: "not_a_pack" };

export const packGrantForPurchase = (purchase: StripeChargePurchase | null): PackPurchaseMatch => {
  if (purchase?.kind === "checkout_session") {
    const { session } = purchase;
    if (session.mode !== "payment") {
      return { match: "not_a_pack" };
    }
    const pack = checkoutPack(session);
    if (!pack) {
      return { match: "unresolved", accountId: session.clientReferenceId, reason: "unrecognised_checkout" };
    }
    return session.clientReferenceId
      ? { match: "pack", pack, accountId: session.clientReferenceId, reference: checkoutPackReference(session.id) }
      : { match: "unresolved", accountId: null, reason: "no_account" };
  }
  if (purchase?.kind === "invoice") {
    const { id, metadata } = purchase.invoice;
    if (metadata.radioso_kind !== "auto_top_up") {
      return { match: "not_a_pack" };
    }
    const pack = topUpPackOf(metadata.radioso_pack);
    return metadata.account_id
      ? { match: "pack", pack, accountId: metadata.account_id, reference: autoTopUpPackReference(id) }
      : { match: "unresolved", accountId: null, reason: "no_account" };
  }
  return { match: "not_a_pack" };
};

/**
 * How much of the price the customer has had back so far, from 0 to 1: every refund (Stripe's
 * `amount_refunded` is already cumulative) plus whatever open or lost disputes withdrew.
 */
export const returnedShare = (charge: StripeChargeAmounts): number =>
  charge.amount > 0 ? Math.min(1, Math.max(0, (charge.amountRefunded + charge.amountDisputed) / charge.amount)) : 0;
