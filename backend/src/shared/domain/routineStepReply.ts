/**
 * Which visitor messages a routine took as a field's value (#2029): a name, an email address, a
 * date, a yes. Such a message fills a field and asks nothing, so Audience Pulse leaves it out of its
 * questions and facet extraction never restates it.
 *
 * A turn records `routineStepReply: true` on its visitor message, in the turn's transaction, when
 * `isRoutineStepReplyTurn` (`modules/chat/services/routines/visitorMessageMarks.ts`) holds: a
 * running routine took the message for its step, or a finished one as a correction, and the reply
 * answered nothing from the workspace's content. The decision is structural, from the turn's trace
 * and its reply's outcome and citations, never from the message's words.
 */
const ROUTINE_STEP_REPLY_METADATA_KEY = "routineStepReply";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The metadata field that marks a reply to a running routine's step. */
export const routineStepReplyMetadata = (): Record<string, true> => ({ [ROUTINE_STEP_REPLY_METADATA_KEY]: true });

/** Whether a message's metadata marks it as a reply to a running routine's step. */
export const isRoutineStepReply = (metadata: unknown): boolean =>
  isRecord(metadata) && metadata[ROUTINE_STEP_REPLY_METADATA_KEY] === true;
