/**
 * What the completeness check makes of the model's per-ask verdict (#1961, #1973). The model
 * reports three things about each ask, each from its own source: what the customer wants from it
 * (the mail), whether the passages put a business step before it (the passages), and what the
 * drafted reply does with it (the reply). Whether the reply may go out is decided here, in code.
 * Pure: no model, no text.
 */

export const ASK_KINDS = ["question", "self_service", "business_action"] as const;
/** What the customer wants from an ask: to know something, to do something themselves, or something only the business can do. */
type AskKind = typeof ASK_KINDS[number];

export const ASK_REPLIES = ["done", "answers", "does_not_answer"] as const;
/**
 * What the drafted reply does with an ask: says the business has done it or will do it, answers
 * it without saying so (information, how to, the policy), or leaves it unanswered.
 */
type AskReply = typeof ASK_REPLIES[number];

export interface JudgedAsk {
  kind: AskKind;
  /** The ask is about something the customer does, and the passages say the business has to act first. */
  businessStepFirst: boolean;
  reply: AskReply;
}

/** Why an ask holds the reply: it is left unanswered, or it needs the business and the reply does not say it is done. */
type UnmetAsk = "unanswered" | "business_action_not_done";

type CompletenessVerdict = "complete" | "partial" | "not_answered";

export interface CompletenessDecision {
  completeness: CompletenessVerdict;
  unansweredAsks: number;
  /** Each ask with why it holds the reply, or null when the reply meets it: enums only, for the trace. */
  asks: readonly (JudgedAsk & { unmet: UnmetAsk | null })[];
}

const needsTheBusiness = (ask: JudgedAsk): boolean => ask.kind === "business_action" || ask.businessStepFirst;

const unmetAsk = (ask: JudgedAsk): UnmetAsk | null => {
  if (ask.reply === "does_not_answer") return "unanswered";
  if (needsTheBusiness(ask) && ask.reply !== "done") return "business_action_not_done";
  return null;
};

/**
 * A reply is complete when it meets every ask: it answers each, and says that each act the business
 * has to take is done or will be done. A customer who asked nothing is answered completely. Any
 * unmet ask makes it `partial`, or `not_answered` when no ask is met.
 */
export const decideCompleteness = (judged: readonly JudgedAsk[]): CompletenessDecision => {
  const asks = judged.map((ask) => ({ ...ask, unmet: unmetAsk(ask) }));
  const unansweredAsks = asks.filter((ask) => ask.unmet !== null).length;
  const completeness: CompletenessVerdict =
    unansweredAsks === 0 ? "complete" : unansweredAsks === asks.length ? "not_answered" : "partial";
  return { completeness, unansweredAsks, asks };
};
