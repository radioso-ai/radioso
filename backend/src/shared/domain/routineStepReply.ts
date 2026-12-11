/**
 * Which visitor messages answer a step of a routine that was already running (#2029): a name, an
 * email address, a date, a yes. Such a message fills a field the routine asked for and asks
 * nothing, so Audience Pulse leaves it out of its questions and facet extraction never restates it.
 *
 * The turn whose routine was running before the message, and took the message as its step's
 * answer, records `routineStepReply: true` on the message's metadata in the turn's transaction.
 * The turn that starts a routine records nothing: its message asked for what the routine does.
 * The decision is structural, from the engine's routine stage, never from the message's words.
 */
const ROUTINE_STEP_REPLY_METADATA_KEY = "routineStepReply";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The metadata field that marks a reply to a running routine's step. */
export const routineStepReplyMetadata = (): Record<string, true> => ({ [ROUTINE_STEP_REPLY_METADATA_KEY]: true });

/** Whether a message's metadata marks it as a reply to a running routine's step. */
export const isRoutineStepReply = (metadata: unknown): boolean =>
  isRecord(metadata) && metadata[ROUTINE_STEP_REPLY_METADATA_KEY] === true;
