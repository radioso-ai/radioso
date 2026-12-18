import type { HandOffDeliveryOutcome } from "../contracts/setupOutcomes.js";

/**
 * What a hand-off's notice came to, read from a `notification_deliveries` outcome. One reading
 * serves the setup plan (`hand_off_tested`) and the first-conversation card, so the two never
 * report the same notice differently. Pure.
 */

/** Why a notice was not sent: the delivery's own refusal outcomes, as stored. */
export const noticeRefusalReasons = ["skipped_unconfirmed", "skipped_revoked", "skipped_suppressed", "skipped_cap", "failed"] as const;
export type NoticeRefusalReason = (typeof noticeRefusalReasons)[number];

export type HandOffDelivery =
  | { readonly outcome: "sent" }
  /** The `log` or `noop` mail driver recorded the notice without sending it. */
  | { readonly outcome: "not_dispatched" }
  | { readonly outcome: "refused"; readonly reason: NoticeRefusalReason };

/** A stored outcome the table's constraint does not allow reads as a failed notice, never a sent one. */
export const handOffDeliveryOf = (storedOutcome: string): HandOffDelivery => {
  if (storedOutcome === "sent") return { outcome: "sent" };
  if (storedOutcome === "not_dispatched") return { outcome: "not_dispatched" };
  const reason = noticeRefusalReasons.find((candidate) => candidate === storedOutcome);
  return { outcome: "refused", reason: reason ?? "failed" };
};

/** The delivery as the setup plan reports it: sent, recorded but not sent, or refused. */
export const handOffDeliveryOutcomeOf = (storedOutcome: string): HandOffDeliveryOutcome => handOffDeliveryOf(storedOutcome).outcome;

/** What the first conversation's card says about the conversation's hand-off. */
export type HandOffResult =
  | { readonly kind: "handoff_sent" }
  | { readonly kind: "mail_not_sent" }
  | { readonly kind: "notice_refused"; readonly reason: NoticeRefusalReason }
  /** A routine handed off and dispatch has not recorded its notice yet. */
  | { readonly kind: "notice_queued" }
  | { readonly kind: "answered" };

/** The conversation's latest delivery row, if any, and whether one of its routine runs ended in a hand-off. */
export const handOffResultOf = (input: { readonly delivery: string | null; readonly routineHandedOff: boolean }): HandOffResult => {
  if (input.delivery === null) return input.routineHandedOff ? { kind: "notice_queued" } : { kind: "answered" };
  const delivery = handOffDeliveryOf(input.delivery);
  if (delivery.outcome === "sent") return { kind: "handoff_sent" };
  if (delivery.outcome === "not_dispatched") return { kind: "mail_not_sent" };
  return { kind: "notice_refused", reason: delivery.reason };
};
