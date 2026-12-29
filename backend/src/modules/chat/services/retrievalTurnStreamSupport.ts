import type { AnswerCoverageAssessment } from "../contracts/answerCoverage.js";
import type { AnswerLinkGuard } from "./answerLinkGuard.js";
import type { PreparedSession } from "./chatSessionPreparer.js";
import type { ReplyBlockTurn } from "./replyBlocks/replyBlockTurn.js";

/** One grounded envelope call: what it answers from, how it is attributed, and what it may be told. */
export interface GroundedEnvelopeRequest {
  session: PreparedSession;
  query: string;
  /** The Results (or page) prompt the answer is written from. */
  prompt: string;
  accountId: string | undefined;
  attemptKey: string;
  linkGuard: AnswerLinkGuard;
  signal?: AbortSignal;
  /** The coverage verdict already reported for this turn, when the call is not asked for its own. */
  knownAssessment?: AnswerCoverageAssessment;
  /** An envelope without text comes back as it is, because the caller declines it instead of failing the turn. */
  declinesBlank?: boolean;
  replyTurn?: ReplyBlockTurn | null;
  /** A review's instruction for a regeneration, read after everything the first draft read (#1959). */
  revision?: string;
}

export class GroundingStreamGateBoundError extends Error {
  constructor() {
    super("grounding_stream_gate_bound");
    this.name = "GroundingStreamGateBoundError";
  }
}

/** Abort reason for the model stream when a coverage verdict sink yields the turn (#1260, FR-006). */
export class CoverageVerdictYieldedError extends Error {
  constructor() {
    super("coverage_verdict_yielded");
    this.name = "CoverageVerdictYieldedError";
  }
}

/** The compose-stage trace metrics that were measured; none when nothing was. */
export const measuredTraceMetrics = (metrics: Record<string, number | undefined>): { traceMetrics?: Record<string, number> } => {
  const measured = Object.fromEntries(
    Object.entries(metrics).filter((entry): entry is [string, number] => entry[1] !== undefined),
  );
  return Object.keys(measured).length > 0 ? { traceMetrics: measured } : {};
};

/** How many links the answer carried to addresses its model was not given; none when it carried none. */
export const unwrappedLinkCount = (unwrapped: readonly unknown[]): number | undefined => unwrapped.length || undefined;

export const combineAbortSignals = (turnSignal: AbortSignal | undefined, gateSignal: AbortSignal): AbortSignal =>
  turnSignal ? AbortSignal.any([turnSignal, gateSignal]) : gateSignal;
