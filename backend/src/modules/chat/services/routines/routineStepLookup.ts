import type { ConversationTraceStage, RoutineStepLookup } from "@radioso/conversation-contract";

import { isAgentRetrievalEnabled } from "../../../agents/public.js";
import { REQUEST_FOCUS_MAX_LENGTH } from "../../../answerCoverage/public.js";
import type { RetrievalPipelineResult } from "../../../retrieval/public.js";
import { CHAT_TURN_ROUTE } from "../../../../shared/domain/chatTurnRoute.js";
import type { AppLogger } from "../../../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../../../shared/observability/metrics/metricsRegistry.js";
import type { RetrievalCoverageVerdictSink } from "../../contracts/answerCoverage.js";
import {
  ROUTINE_STEP_LOOKUP_STAGE_KIND,
  type RoutineStepLookupOutcome,
  type RoutineStepLookupRecord,
} from "../../contracts/routineStepLookup.js";
import type { AnswerCoverageHeadRecorder } from "../answerCoverageHeadRecorder.js";
import { buildDeterministicZeroEvidenceAssessment } from "../answerCoverageFromHead.js";
import type { ChatSessionPreparer, PreparedSession } from "../chatSessionPreparer.js";
import { applyCoverageAssessment } from "../coverageSessionProjection.js";
import { isTurnCancellation } from "../conversationTurnRegistry.js";

/** What a lookup needs from the turn: the agent's own search, and where its counting goes. */
export interface RoutineStepLookupPorts {
  /** The chat's retrieval path for `query`, under the agent's source scope and retrieval settings. */
  search(query: string, responseLanguage: string | undefined): Promise<RetrievalPipelineResult>;
  /** Records the visitor's question against the session the answer is written from. */
  coverageSink?(answering: () => PreparedSession): RetrievalCoverageVerdictSink;
  logger?: Pick<AppLogger, "warn">;
  metrics?: Pick<MetricsRegistry, "incrementCounter"> | null;
}

/**
 * The turn's lookup ports, over its own retrieval path; none when the agent has retrieval off. A
 * looked-up question is recorded as a retrieval answer's verdict is, and never yields the turn.
 */
export const routineStepLookupPorts = (
  session: PreparedSession,
  turn: {
    chatSessionPreparer: Pick<ChatSessionPreparer, "lookUpRetrieval">;
    coverageHeadRecorder?: Pick<AnswerCoverageHeadRecorder, "wrapVerdictSink">;
    logger?: Pick<AppLogger, "warn">;
    metrics?: Pick<MetricsRegistry, "incrementCounter"> | null;
  },
): RoutineStepLookupPorts | undefined => {
  if (!isAgentRetrievalEnabled(session.agent)) {
    return undefined;
  }
  const { chatSessionPreparer, coverageHeadRecorder, logger, metrics } = turn;
  const proceed: RetrievalCoverageVerdictSink = { report: async () => ({ decision: "proceed" }) };
  return {
    search: (query, responseLanguage) => chatSessionPreparer.lookUpRetrieval(session, query, responseLanguage),
    ...(coverageHeadRecorder
      ? {
          coverageSink: (answering) => coverageHeadRecorder.wrapVerdictSink(
            { getSession: answering, onAssessment: (assessment) => { applyCoverageAssessment(session, assessment); } },
            proceed,
          ),
        }
      : {}),
    logger,
    metrics,
  };
};

/** A search that found something, and the verdict sink a visitor's question is counted through. */
export interface FoundRoutineFact {
  query: string;
  retrieval: RetrievalPipelineResult;
  coverageVerdict(answering: () => PreparedSession): RetrievalCoverageVerdictSink | undefined;
}

const record = (
  input: { session: PreparedSession; ports: RoutineStepLookupPorts },
  lookup: RoutineStepLookup,
  outcome: RoutineStepLookupOutcome,
  excerptCount: number,
  startedAt: string,
): void => {
  input.session.routineStepLookup = { outcome, askedBy: lookup.askedBy, excerptCount, startedAt };
  input.ports.metrics?.incrementCounter("routine_step_lookup_total", {
    help: "Facts a routine step's reply asked to have looked up, by how the lookup ended.",
    labels: { outcome, asked_by: lookup.askedBy },
  });
};

/**
 * Runs one routine step lookup and records what happened on the session. Resolves the found
 * evidence, or null when the step is to reply on its own: nothing found, a search that could
 * not run, or a withheld query. A visitor's question the search finds nothing for is counted
 * unanswered, as an ordinary turn with no excerpts is; a step's own question is not counted.
 * Only cancellation rejects.
 */
export const runRoutineStepLookup = async (
  input: {
    session: PreparedSession;
    ports: RoutineStepLookupPorts;
    responseLanguage: string | undefined;
    signal?: AbortSignal;
  },
  lookup: RoutineStepLookup,
): Promise<FoundRoutineFact | null> => {
  const startedAt = new Date().toISOString();
  const { session, ports } = input;
  if (lookup.withheld) {
    record(input, lookup, "withheld", 0, startedAt);
    return null;
  }
  const failed = (errorClass: string): null => {
    ports.logger?.warn({
      event: "routine_step_lookup_failed",
      workspaceId: session.conversation.workspaceId,
      conversationId: session.conversation.id,
      errorClass,
    }, "A routine step's lookup could not run; the step replies without it");
    record(input, lookup, "failed", 0, startedAt);
    return null;
  };
  let retrieval: RetrievalPipelineResult;
  try {
    retrieval = await ports.search(lookup.query, input.responseLanguage);
  } catch (error) {
    input.signal?.throwIfAborted();
    if (isTurnCancellation(error)) {
      throw error;
    }
    return failed(error instanceof Error ? error.constructor.name : typeof error);
  }
  input.signal?.throwIfAborted();
  // The agent's capability to search was refused, so nothing was searched.
  if (retrieval.diagnostics.retrievalSkipped) {
    return failed("retrieval_skipped");
  }
  // The turn searched, so its route and activity say so, whatever it found.
  session.retrieval = retrieval;
  session.turnRoute = CHAT_TURN_ROUTE.RETRIEVAL;
  const coverageVerdict = (answering: () => PreparedSession): RetrievalCoverageVerdictSink | undefined =>
    lookup.askedBy === "visitor" ? ports.coverageSink?.(answering) : undefined;
  if (retrieval.contexts.length === 0) {
    record(input, lookup, "empty", 0, startedAt);
    await coverageVerdict(() => ({ ...session, effectiveQuery: lookup.query }))?.report({
      assessment: buildDeterministicZeroEvidenceAssessment(lookup.query.slice(0, REQUEST_FOCUS_MAX_LENGTH)),
    });
    return null;
  }
  record(input, lookup, "found", retrieval.contexts.length, startedAt);
  return { query: lookup.query, retrieval, coverageVerdict };
};

const STAGE_STATUS: Record<RoutineStepLookupOutcome, ConversationTraceStage["status"]> = {
  found: "applied",
  empty: "applied",
  failed: "failed",
  withheld: "skipped",
};

/** The routine turn's one bounded trace entry for its lookup. */
export const routineStepLookupStage = (lookup: RoutineStepLookupRecord): ConversationTraceStage => ({
  id: ROUTINE_STEP_LOOKUP_STAGE_KIND,
  kind: ROUTINE_STEP_LOOKUP_STAGE_KIND,
  status: STAGE_STATUS[lookup.outcome],
  startedAt: lookup.startedAt,
  outputs: { outcome: lookup.outcome, askedBy: lookup.askedBy, excerptCount: lookup.excerptCount },
});
