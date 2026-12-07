import type { VoiceTurnFacts } from "../../chat/contracts/index.js";
import { failureFieldsOf } from "../../../shared/observability/errorClass.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import { VOICE_TURN_LOG_EVENT, type VoiceTurnInput } from "../domain.js";
import {
  recordVoiceTurnAbandoned,
  recordVoiceTurnLanguage,
  recordVoiceTurnOutcome,
  recordVoiceTurnSuperseded,
  recordVoiceTurnUsageRefused,
  type VoiceTurnMetricsSink,
} from "./voiceTurnMetrics.js";
import { chatTurnOf, languageFields, type VoiceTurnRecord } from "./voiceTurnRecord.js";

/**
 * When the caller first heard the turn, from its start: the policy's first speech, timed from the
 * switched turn's start on a follow-up that speaks a switched turn's answer. Unknown (null) on a
 * follow-up that holds no switched turn here, which can time only its own request, and on a
 * response that is not streamed, whose speech reaches the runtime only with the outcome.
 */
const firstSpeechMsOf = (record: VoiceTurnRecord): number | null =>
  record.languageSwitch === "unheld" || !record.streamsSpeech ? null : record.policy?.firstSpeechMs ?? null;

/**
 * The facts the turn keeps on the reply it spoke of its own, with that reply's id; null when it
 * stored none. A replay speaks an earlier turn's reply, which keeps that turn's facts, and a turn
 * that switched the call's language speaks nothing: its follow-up keeps the facts of its answer.
 */
export const turnFactsOf = (record: VoiceTurnRecord): { assistantMessageId: string; facts: VoiceTurnFacts } | null => {
  const assistantMessageId = chatTurnOf(record).reply?.messageId;
  if (!assistantMessageId || record.result === "replayed" || record.languageSwitch === "emitted") {
    return null;
  }
  const outcome = record.switched?.reply.outcome() ?? record.outcome;
  return {
    assistantMessageId,
    facts: {
      firstSpeechMs: firstSpeechMsOf(record),
      bridged: record.policy?.bridged ?? false,
      turnLimitReached: record.policy?.turnLimitReached ?? false,
      outcome: outcome?.kind ?? null,
    },
  };
};

/** Where the turn's one log line and its series go. */
interface VoiceTurnReportSinks {
  logger: Pick<AppLogger, "info" | "warn">;
  metrics?: VoiceTurnMetricsSink | null;
}

/**
 * Counts the finished turn in its series and writes its one `voice.turn` log line: ids, timings
 * and closed values only, never what was said.
 */
export const logVoiceTurn = (
  sinks: VoiceTurnReportSinks,
  input: VoiceTurnInput,
  record: VoiceTurnRecord,
  request: { startedAt: number; finishedAt: number; streamAbandoned: boolean },
  failure: unknown,
): void => {
  const { metrics, logger } = sinks;
  const spokenTexts = [...record.spoken.operatorReplies, ...record.spoken.answer].map((piece) => piece.text).concat(record.spoken.fallback ?? []);
  const supersededAt = spokenTexts.some((text) => text.length > 0) ? "after_speech" : "before_speech";
  if (record.result === "superseded") {
    recordVoiceTurnSuperseded(metrics, supersededAt);
  }
  if (request.streamAbandoned) {
    recordVoiceTurnAbandoned(metrics);
  }
  if (record.usageRefusal) {
    recordVoiceTurnUsageRefused(metrics, record.usageRefusal);
  }
  // A turn that switched the call's language counts neither its outcome nor its lines' language
  // here: the follow-up that speaks its answer counts the lines' language, and the switched
  // reply's outcome is counted once as it ends. A follow-up that found no switched turn counts
  // no outcome either.
  const handoffReason = chatTurnOf(record).handoffReason;
  // A turn that switched delivered only the switch, and its follow-up maybe a part of the answer;
  // the switched reply's own outcome is the turn's, counted once by `countSwitchedOutcome`.
  const outcome = record.switched?.reply.outcome() ?? record.outcome;
  if (outcome && record.languageSwitch === undefined) {
    recordVoiceTurnOutcome(metrics, outcome.kind, handoffReason);
  }
  if (record.language && record.languageSwitch !== "emitted") {
    recordVoiceTurnLanguage(metrics, record.language.source);
  }
  // A failure of the switched turn's reply is that turn's to report, once.
  const failedWithSwitchedTurn = record.result === "failed" && record.switched?.speaker === record && record.switched.reply.failedWith(failure);
  // One line per turn, named by one event whichever message it carries: the alert counts it by
  // this event and the line's fields.
  const fields = {
    event: VOICE_TURN_LOG_EVENT,
    workspaceId: input.session.workspaceId,
    agentId: input.session.agentId,
    vendor: input.session.vendor,
    transport: input.transport,
    conversationId: record.conversationId,
    result: record.result,
    ...(record.result === "superseded" ? { supersededAt } : {}),
    durationMs: request.finishedAt - request.startedAt,
    // The runtime closed the request before the outcome reached it, whatever `result` says.
    streamAbandoned: request.streamAbandoned,
    speechPieceCount: record.speechPieceCount,
    ...(record.operatorReplyClaims.spokenCount > 0 ? { spokenOperatorReplies: record.operatorReplyClaims.spokenCount } : {}),
    ...(outcome ? { outcome: outcome.kind } : {}),
    ...(handoffReason ? { handoffReason } : {}),
    ...(chatTurnOf(record).reply?.partial ? { storedPartialReply: true } : {}),
    // The first-speech time the turn's facts keep, by the same rule.
    ...(record.policy ? { ...record.policy, firstSpeechMs: firstSpeechMsOf(record) } : {}),
    ...languageFields(record.language, input),
    ...(record.languageSwitch ? { languageSwitch: record.languageSwitch } : {}),
    ...(record.charge ? { meteredSeconds: record.charge.seconds, vendorCredential: record.charge.vendorCredential } : {}),
    usageRefused: record.usageRefusal !== undefined,
    ...(record.usageRefusal ? { usageRefusedResource: record.usageRefusal } : {}),
  };
  if (failedWithSwitchedTurn) {
    logger.info(fields, "Voice language switch follow-up ended with its switched turn's failure");
  } else if (record.result === "failed") {
    logger.warn({ ...fields, ...failureFieldsOf(failure) }, "Voice turn failed");
  } else if (record.result === "refused") {
    // An expected end while the account is out of its allowance: the caller heard the fallback line.
    logger.info(fields, "Voice turn refused by the account's usage limit");
  } else if (record.result === "abandoned") {
    // The runtime gave up on the request before the turn reached its outcome, whatever else the
    // turn reached: the caller heard no end to it.
    logger.warn(fields, "Voice turn abandoned before it finished");
  } else if (record.languageSwitch === "unheld") {
    // The expected path when the switched turn runs on another instance: the caller heard its
    // stored answer whole, or the fallback line.
    logger.info(fields, "Voice language switch follow-up found no switched turn here");
  } else if (record.policy?.turnLimitReached) {
    // The caller heard the fallback line, or kept waiting when the agent has none for the locale.
    logger.warn(fields, "Voice turn reached the turn limit");
  } else {
    logger.info(fields, "Voice turn finished");
  }
};
