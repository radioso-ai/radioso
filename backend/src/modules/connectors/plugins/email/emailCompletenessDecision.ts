/**
 * What the completeness check makes of the model's per-ask verdict (#1961, #1973). The model
 * reports three things about each ask: what the customer wants from it, whether the business has to
 * take a step for it first, and whether the drafted reply answers it. Whether the reply may go out
 * is decided here, in code. Pure: no model, no text.
 */

export const ASK_KINDS = ["question", "self_service", "business_action"] as const;
/** What the customer wants from an ask: to know something, to do something themselves, or something only the business can do. */
type AskKind = typeof ASK_KINDS[number];

export const ASK_REPLIES = ["answers", "does_not_answer"] as const;
/** Whether the drafted reply answers an ask: gives the information, how to do it, or the policy; or leaves it unanswered. */
type AskReply = typeof ASK_REPLIES[number];

export interface JudgedAsk {
  kind: AskKind;
  /** The ask is about something the customer does, and the business has to act for it first. */
  businessStepFirst: boolean;
  reply: AskReply;
}

/** Why an ask holds the reply: it needs the business to act, or the reply leaves it unanswered. */
type UnmetAsk = "needs_business" | "unanswered";

type CompletenessVerdict = "complete" | "partial" | "not_answered";

export interface CompletenessDecision {
  completeness: CompletenessVerdict;
  unansweredAsks: number;
  /** Each ask with why it holds the reply, or null when the reply meets it: enums only, for the trace. */
  asks: readonly (JudgedAsk & { unmet: UnmetAsk | null })[];
}

/**
 * An ask that needs the business is never met by an automatic reply. The review turn behind it
 * runs no skill with an outward effect, so "done" would be a claim nothing backs, and an automatic
 * reply flags no teammate, so "will be done" would be a promise nobody hears. Such an ask holds the
 * reply for a person, whatever the reply says.
 */
const unmetAsk = (ask: JudgedAsk): UnmetAsk | null => {
  if (ask.kind === "business_action" || ask.businessStepFirst) return "needs_business";
  return ask.reply === "does_not_answer" ? "unanswered" : null;
};

/**
 * A reply is complete when it meets every ask. A customer who asked nothing is answered completely.
 * Any unmet ask makes it `partial`, or `not_answered` when no ask is met.
 */
export const decideCompleteness = (judged: readonly JudgedAsk[]): CompletenessDecision => {
  const asks = judged.map((ask) => ({ ...ask, unmet: unmetAsk(ask) }));
  const unansweredAsks = asks.filter((ask) => ask.unmet !== null).length;
  const completeness: CompletenessVerdict =
    unansweredAsks === 0 ? "complete" : unansweredAsks === asks.length ? "not_answered" : "partial";
  return { completeness, unansweredAsks, asks };
};
