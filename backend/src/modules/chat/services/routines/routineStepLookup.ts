import type { ConversationTrace, ConversationTraceStage, RoutineSensitiveContent, RoutineStepLookup } from "@radioso/conversation-contract";

import { isAgentRetrievalEnabled } from "../../../agents/public.js";
import { REQUEST_FOCUS_MAX_LENGTH } from "../../../answerCoverage/public.js";
import type { RetrievalPipelineResult } from "../../../retrieval/public.js";
import { CHAT_TURN_ROUTE } from "../../../../shared/domain/chatTurnRoute.js";
import { sensitiveTurnMetadata } from "../../../../shared/domain/sensitiveTranscript.js";
import type { AppLogger } from "../../../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../../../shared/observability/metrics/metricsRegistry.js";
import type { RetrievalCoverageVerdictSink } from "../../contracts/answerCoverage.js";
import {
  ROUTINE_STEP_LOOKUP_STAGE_KIND,
  type RoutineStepLookupOutcome,
  type RoutineStepLookupRecord,
  type SearchingLookup,
} from "../../contracts/routineStepLookup.js";
import type { AnswerCoverageHeadRecorder } from "../answerCoverageHeadRecorder.js";
import { buildDeterministicZeroEvidenceAssessment } from "../answerCoverageFromHead.js";
import type { ChatSessionPreparer, PreparedSession } from "../chatSessionPreparer.js";
import { applyCoverageAssessment } from "../coverageSessionProjection.js";
import { isTurnCancellation } from "../conversationTurnRegistry.js";

/** What a lookup needs from the turn: the agent's own search, and where its counting goes. */
export interface RoutineStepLookupPorts {
  /** The chat's retrieval path for the lookup's query, under the agent's source scope and retrieval settings. */
  search(lookup: SearchingLookup, responseLanguage: string | undefined): Promise<RetrievalPipelineResult>;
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
    search: (lookup, responseLanguage) => chatSessionPreparer.lookUpRetrieval(session, lookup, responseLanguage),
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

/** A search that ran. */
export interface SearchedRoutineFact {
  query: string;
  askedBy: RoutineStepLookup["askedBy"];
  retrieval: RetrievalPipelineResult;
  /**
   * What the grounded answer reports its verdict to, before any of its text: it records how the
   * lookup ended and counts a visitor's question, and yields when the excerpts do not answer it.
   */
  coverageVerdict(answering: () => PreparedSession): RetrievalCoverageVerdictSink;
}

interface RoutineStepLookupRun {
  session: PreparedSession;
  ports: RoutineStepLookupPorts;
  responseLanguage: string | undefined;
  sensitive?: RoutineSensitiveContent;
  signal?: AbortSignal;
}

const record = (
  input: Pick<RoutineStepLookupRun, "session" | "ports">,
  lookup: RoutineStepLookup,
  outcome: RoutineStepLookupOutcome,
  excerptCount: number,
  startedAt: string,
): void => {
  const { session } = input;
  session.routineStepLookups = [...(session.routineStepLookups ?? []), { outcome, askedBy: lookup.askedBy, excerptCount, startedAt }];
  input.ports.metrics?.incrementCounter("routine_step_lookup_total", {
    help: "Facts a routine step's reply asked to have looked up, by how the lookup ended.",
    labels: { outcome, asked_by: lookup.askedBy },
  });
};

/**
 * Runs one routine step lookup and records what happened on the session. Null when nothing was
 * searched: a withheld query, or a search that could not run. A visitor's question the documents
 * do not answer is counted unanswered, as an ordinary turn's is; a step's own is not counted.
 * Only cancellation rejects.
 */
export const runRoutineStepLookup = async (
  input: RoutineStepLookupRun,
  lookup: RoutineStepLookup,
): Promise<SearchedRoutineFact | null> => {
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
    retrieval = await ports.search(lookup, input.responseLanguage);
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
  // Recorded as an ordinary answer's verdict is; the message is marked only when the turn commits,
  // so a run that holds a sensitive value says here that the stored request reads as withheld.
  const counted = (answering: () => PreparedSession): RetrievalCoverageVerdictSink | undefined =>
    lookup.askedBy === "visitor" ? ports.coverageSink?.(() => withSensitiveMessage(answering(), input.sensitive)) : undefined;
  const excerptCount = retrieval.contexts.length;
  if (excerptCount === 0) {
    record(input, lookup, "empty", 0, startedAt);
    await counted(() => ({ ...session, effectiveQuery: lookup.query }))?.report({
      assessment: buildDeterministicZeroEvidenceAssessment(lookup.query.slice(0, REQUEST_FOCUS_MAX_LENGTH)),
    });
  }
  return {
    query: lookup.query,
    askedBy: lookup.askedBy,
    retrieval,
    coverageVerdict: (answering) => ({
      report: async ({ assessment }) => {
        const unsettled = assessment.availability === "assessed" && assessment.coverage === "unanswered";
        record(input, lookup, unsettled ? "unsettled" : "found", excerptCount, startedAt);
        await counted(answering)?.report({ assessment });
        return { decision: unsettled ? "yield_turn" : "proceed" };
      },
    }),
  };
};

const withSensitiveMessage = (session: PreparedSession, sensitive: RoutineSensitiveContent | undefined): PreparedSession =>
  sensitive
    ? { ...session, userMessage: { ...session.userMessage, metadata: { ...session.userMessage.metadata, ...sensitiveTurnMetadata(sensitive.slotKeys) } } }
    : session;

const STAGE_STATUS: Record<RoutineStepLookupOutcome, ConversationTraceStage["status"]> = {
  found: "applied",
  unsettled: "applied",
  empty: "applied",
  failed: "failed",
  withheld: "skipped",
};

/** The bounded trace entry of one lookup; a turn runs at most one for each who asks. */
const routineStepLookupStage = (lookup: RoutineStepLookupRecord): ConversationTraceStage => ({
  id: `${ROUTINE_STEP_LOOKUP_STAGE_KIND}:${lookup.askedBy}`,
  kind: ROUTINE_STEP_LOOKUP_STAGE_KIND,
  status: STAGE_STATUS[lookup.outcome],
  startedAt: lookup.startedAt,
  outputs: { outcome: lookup.outcome, askedBy: lookup.askedBy, excerptCount: lookup.excerptCount },
});

/** The turn's trace with the lookups its reply ran. */
export const withRoutineStepLookupStages = <TTrace extends ConversationTrace | undefined>(
  trace: TTrace,
  session: Pick<PreparedSession, "routineStepLookups">,
): TTrace =>
  trace && session.routineStepLookups
    ? { ...trace, stages: [...trace.stages, ...session.routineStepLookups.map(routineStepLookupStage)] }
    : trace;
