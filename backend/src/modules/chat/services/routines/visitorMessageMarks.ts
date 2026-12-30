import type { ConversationTrace, RoutineStepLookupAskedBy } from "@radioso/conversation-contract";

import { ASSISTANT_TURN_OUTCOME } from "../assistantTurnOutcomeTypes.js";
import type { ChatPresentedAnswer } from "../chatAnswerPresenter.js";
import { presentedAnswerOutcome } from "../presentedSkillTurn.js";
import { ROUTINE_STEP_LOOKUP_STAGE_KIND } from "../../contracts/routineStepLookup.js";
import { sensitiveMessageMarks, type SensitiveMessageMarks } from "./sensitiveTurnMarker.js";

/** What a turn's transaction records on the visitor's messages, from what its routine did with them. */
export interface VisitorMessageMarks extends SensitiveMessageMarks {
  /**
   * The turn's visitor message when a routine took it as a field's value and the reply answered
   * nothing (#2029): marked a routine-step reply in the turn's transaction, and any facet already
   * extracted from it removed.
   */
  routineStepReplyMessageId?: string;
}

/**
 * The stages of a turn whose routine took the visitor's message as a field's value: a routine
 * running before the message took it for its step, or a finished routine took it as a correction.
 * The turn that starts a routine runs `routine_activate`, and a routine that yields the turn records
 * no routine stage, so both leave the message a question.
 */
const ROUTINE_STEP_STAGE_KINDS: ReadonlySet<string> = new Set(["routine_resume", "routine_slot_correction"]);

/**
 * Whether a turn took its visitor message as a routine step's reply (#2029): a routine stage above
 * applied, and the reply answered nothing. A reply with any answer outcome but
 * `non_retrieval_response` was drawn from the workspace's content (a routine step grounded on a
 * search records no coverage verdict, so its outcome is the only record that it answered), a step
 * reply that cites a source answered from it, and a turn that assessed an answer's coverage
 * answered the message too; each leaves it a question. A reply that looked a fact up says who
 * asked: for the visitor's own question the message stays a question, whatever the search found;
 * for the step's instruction, the grounded reply answered nothing the message asked.
 * `backend/scripts/backfillRoutineStepReplies.sql` applies the same rule to a `chat.answer` audit
 * event, whose `answerOutcome`, `citationCount`, and `turnTrace.spine` carry these inputs.
 */
export const isRoutineStepReplyTurn = (turn: {
  trace: ConversationTrace | undefined;
  answerOutcome: string | undefined;
  citationCount: number;
}): boolean => {
  const stages = turn.trace?.stages ?? [];
  const lookedUpFor = (askedBy: RoutineStepLookupAskedBy): boolean =>
    stages.some((stage) => stage.kind === ROUTINE_STEP_LOOKUP_STAGE_KIND && stage.outputs?.askedBy === askedBy);
  const repliedFromContent = turn.answerOutcome !== ASSISTANT_TURN_OUTCOME.NON_RETRIEVAL_RESPONSE || turn.citationCount > 0;
  return stages.some((stage) => ROUTINE_STEP_STAGE_KINDS.has(stage.kind) && stage.status === "applied")
    && !lookedUpFor("visitor")
    && (lookedUpFor("step") || !repliedFromContent)
    && !stages.some((stage) => stage.kind === "answer_coverage_head" && stage.outputs?.availability === "assessed");
};

/** The marks a turn's transaction records: the sensitive slots (#1543, #1544) and a routine-step reply (#2029). */
export const visitorMessageMarks = (
  input: Parameters<typeof sensitiveMessageMarks>[0] & { presentation: ChatPresentedAnswer },
): VisitorMessageMarks => ({
  ...sensitiveMessageMarks(input),
  ...(isRoutineStepReplyTurn({
    trace: input.engineTrace,
    answerOutcome: presentedAnswerOutcome(input.presentation),
    citationCount: input.presentation.citations?.length ?? 0,
  })
    ? { routineStepReplyMessageId: input.session.userMessage.id }
    : {}),
});
