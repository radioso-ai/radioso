import type { ConversationTrace } from "@radioso/conversation-contract";

import { sensitiveMessageMarks, type SensitiveMessageMarks } from "./sensitiveTurnMarker.js";

/** What a turn's transaction records on the visitor's messages, from what its routine did with them. */
export interface VisitorMessageMarks extends SensitiveMessageMarks {
  /**
   * The turn's visitor message when the routine running before it took the message as its step's
   * answer (#2029): marked a routine-step reply in the turn's transaction, and any facet already
   * extracted from it removed.
   */
  routineStepReplyMessageId?: string;
}

/**
 * Whether the turn's routine was running before the visitor's message and took it: the engine's
 * `routine_resume` stage. The turn that starts a routine runs `routine_activate`, and a routine
 * that yields the turn to a question records no routine stage, so both leave the message a question.
 */
const continuesRunningRoutine = (trace: ConversationTrace | undefined): boolean =>
  (trace?.stages ?? []).some((stage) => stage.kind === "routine_resume" && stage.status === "applied");

/** The marks a turn's transaction records: the sensitive slots (#1543, #1544) and a routine-step reply (#2029). */
export const visitorMessageMarks = (input: Parameters<typeof sensitiveMessageMarks>[0]): VisitorMessageMarks => ({
  ...sensitiveMessageMarks(input),
  ...(continuesRunningRoutine(input.engineTrace) ? { routineStepReplyMessageId: input.session.userMessage.id } : {}),
});
