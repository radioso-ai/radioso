import type { FirstConversationFacts } from "../contracts/firstConversation.js";
import { noticeRefusalReasons, type NoticeChannel, type NoticeRefusalReason } from "../contracts/setupOutcomes.js";

/**
 * What a hand-off's notice came to, read from a `notification_deliveries` outcome. One reading
 * serves the setup plan (`hand_off_tested`) and the first-conversation card, so the two never
 * report the same notice differently. Pure.
 */

type HandOffDelivery =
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

/** One delivery row of a notice, newest first when listed: a mail copy or the webhook post. */
interface NoticeRow {
  readonly requestId: string;
  readonly outcome: string;
  readonly channel: NoticeChannel;
}

/**
 * How well a row speaks for its notice: a mail that went out names the person it reached, then a
 * webhook that answered, then a mail only recorded (the `log` driver still gets its mail-setup
 * hint), then the rest.
 */
const noticeRank = (row: NoticeRow): number => {
  if (row.outcome === "sent") return row.channel === "email" ? 0 : 1;
  return row.outcome === "not_dispatched" ? 2 : 3;
};

/**
 * The latest notice among delivery rows listed newest first. One notice leaves a row per address
 * and one for its webhook, so the rows that share the newest row's request are one notice, and the
 * row that speaks for it is the best by `noticeRank`, the newest among equals.
 */
export const latestNoticeOf = <Row extends NoticeRow>(rows: ReadonlyArray<Row>): Row | null => {
  const [newest] = rows;
  if (newest === undefined) return null;
  return rows
    .filter((row) => row.requestId === newest.requestId)
    .reduce((best, row) => (noticeRank(row) < noticeRank(best) ? row : best));
};

/** What the first conversation's card says about the conversation's hand-off. */
export type HandOffResult =
  | { readonly kind: "handoff_sent" }
  | { readonly kind: "mail_not_sent" }
  | { readonly kind: "notice_refused"; readonly reason: NoticeRefusalReason }
  /** A routine handed off and dispatch has not recorded its notice yet. */
  | { readonly kind: "notice_queued" }
  /** A routine run is still open, so what comes of the hand-off is not known yet. */
  | { readonly kind: "routine_running" }
  /** No hand-off so far: the routine, if one ran, ended without one. */
  | { readonly kind: "answered" };

/**
 * The state so far, never a final outcome: the conversation's latest delivery row, if any,
 * whether one of its routine runs ended in a hand-off, and whether a run is still open.
 */
export const handOffResultOf = (input: { readonly delivery: string | null; readonly routineHandedOff: boolean; readonly routineRunning: boolean }): HandOffResult => {
  if (input.delivery === null) {
    if (input.routineHandedOff) return { kind: "notice_queued" };
    return input.routineRunning ? { kind: "routine_running" } : { kind: "answered" };
  }
  const delivery = handOffDeliveryOf(input.delivery);
  if (delivery.outcome === "sent") return { kind: "handoff_sent" };
  if (delivery.outcome === "not_dispatched") return { kind: "mail_not_sent" };
  return { kind: "notice_refused", reason: delivery.reason };
};

/** Where a notice that went out was sent: the operator's own destination, and null for any notice that did not go out. */
export const handOffRecipientOf = (facts: Pick<FirstConversationFacts, "latestDelivery" | "latestDeliveryRecipient">): string | null =>
  facts.latestDelivery !== null && handOffDeliveryOf(facts.latestDelivery).outcome === "sent" ? (facts.latestDeliveryRecipient ?? null) : null;

/** The result for a conversation as the repository read it; a run with no outcome is still open. */
export const handOffResultOfConversation = (facts: Pick<FirstConversationFacts, "latestDelivery" | "routineHandedOff" | "routine">): HandOffResult =>
  handOffResultOf({ delivery: facts.latestDelivery, routineHandedOff: facts.routineHandedOff, routineRunning: facts.routine !== null && facts.routine.outcome === null });
