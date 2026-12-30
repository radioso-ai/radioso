import type { MessageRecord } from "../../../shared/domain/messageRecord.js";
import type { RetrievalSettingsRecord } from "../../settings/contracts/retrieval.js";
import type { ResponseIdentity } from "../../../shared/domain/responseIdentity.js";
import type { ModelCallUsageContext } from "../../../shared/domain/modelCallUsageContext.js";
import { DEFAULT_TIME_ZONE, type ReferenceTimeZone } from "../../../shared/domain/referenceTimeZone.js";
import type { AgenticRetrievalToolFactory } from "./agenticRetrievalRunner.js";
import type { RetrievalResponseBehavior } from "../public.js";
import type {
  ConversationContextWindow,
  RetrievalSubquery,
  ResponseLanguagePolicy,
  RewrittenRetrievalQuery,
  RetrievalAnswerShapeSelection,
  RetrievalExecutionMetadata,
  StructuredRewriteResult,
  TemporalQueryMode,
  TriggerAnalysisResult,
  TriggerBackoffDecision,
} from "../domain/retrievalPipelineTypes.js";
import type { AppliedConstraint, ParsedQueryInterpretation } from "../domain/queryConstraintTypes.js";
import type { RetrievalSourceFilter, RetrievalSourceScope } from "../domain/retrievalSourceFilter.js";
import { isSomeTermsLexicalMatch, type RetrievedChunk } from "../domain/vectorSearch.js";
import type { LexicalSomeTermsPassReport } from "../domain/lexicalSomeTermsMatch.js";
import { type RequestedDateRange, requestedDateRangeDays } from "../domain/temporal/requestedDateRange.js";
import type { PromptBuildResult } from "./promptBuilder.js";
import type { AnswerLayout } from "../domain/answerLayout.js";

export interface RetrievalPipelineRequest {
  workspaceId: string;
  query: string;
  history: MessageRecord[];
  responseIdentity?: ResponseIdentity | null;
  responseBehaviorEnabled?: boolean;
  responseBehavior?: RetrievalResponseBehavior;
  responseLanguagePolicy?: ResponseLanguagePolicy;
  responseLanguage?: string;
  /** The caller hears the answer rather than reads it, so it is laid out for speech. */
  spokenReply?: boolean;
  /**
   * Whether the reader's channel draws Markdown tables. False where it shows a table's pipes as
   * text, and a procedure then gives its table rows as lines. Drawn when absent.
   */
  markdownTables?: boolean;
  metadataFilter?: Record<string, unknown>;
  documentScope?: string[];
  sourceScope?: RetrievalSourceScope;
  sourceFilter?: RetrievalSourceFilter;
  execution?: RetrievalExecutionMetadata;
  usageContext?: Omit<ModelCallUsageContext, "operation">;
  agentSkillSettings?: Record<string, unknown>;
  agenticToolFactories?: ReadonlyArray<AgenticRetrievalToolFactory>;
  retrievalSettingsOverride?: Partial<RetrievalSettingsRecord>;
  precomputedRewriteProposal?: StructuredRewriteResult;
  /**
   * The zone "today" is read in for this run. A chat turn supplies the one it resolved; when
   * absent, the pipeline reads the workspace's setting, else UTC.
   */
  referenceTimeZone?: ReferenceTimeZone;
}

/**
 * The zone a run reads today in, for a stage to hand on to the services that print or compare a
 * date, which require one. `interpret` resolves it on every run; a stage input assembled without
 * one reads UTC.
 */
export const runTimeZone = (request: RetrievalPipelineRequest): string =>
  request.referenceTimeZone?.timeZone ?? DEFAULT_TIME_ZONE;

export interface RetrievalContextStageResult {
  request: RetrievalPipelineRequest;
  settings: RetrievalSettingsRecord;
  contextWindow: ConversationContextWindow;
}

export interface QueryInterpretationStageResult extends RetrievalContextStageResult {
  interpretationSource?: "query_interpretation" | "turn_interpretation";
  originalParsedQuery: ParsedQueryInterpretation;
  originalPreparedQuery: ParsedQueryInterpretation;
  rewrittenQuery: RewrittenRetrievalQuery;
  activeQuery: string;
  activeParsedQuery: ParsedQueryInterpretation;
  activeSemanticQuery: string;
  activeRetrievalSubqueries: RetrievalSubquery[];
  triggerAnalysis: TriggerAnalysisResult;
  promptHistory: MessageRecord[];
  promptHistoryReset: boolean;
  continuityDecision: "unchanged" | "updated" | "unresolved" | "rejected";
  shapeSelection?: RetrievalAnswerShapeSelection;
}

export interface RetrievalBranchResult {
  subqueryId: string;
  label: string;
  semanticQuery: string;
  lexicalQuery: string;
  reason?: string;
  responseLanguagePolicy?: ResponseLanguagePolicy;
  source: "original" | "rewritten";
  // Whether a semantic search ran for this branch's semantic query this turn.
  // False only for branches dropped by the per-turn distinct-semantic cap, which
  // are lexical-only. Branches that share an already-searched semantic query are
  // true and reuse that search's contexts (the trace deduplicates by query). The
  // trace uses this to avoid reporting a semantic search that did not happen.
  semanticSearched: boolean;
  semanticContexts: RetrievedChunk[];
  lexicalContexts: RetrievedChunk[];
  // What this branch's lexical some-terms pass did. Absent on a hand-built fixture,
  // which the trace reads as skipped.
  lexicalSomeTermsPass?: LexicalSomeTermsPassReport;
  // Measured around this branch's own search, not the enclosing stage. Branches
  // that share a semantic query share the one search issued for it, so they carry
  // identical semantic timing. The semantic pair is absent when the branch issued
  // no semantic search (outside the per-turn cap); a branch assembled without
  // either pair (a hand-built fixture) is traced with the channel's group window.
  semanticSearchStartedAtMs?: number;
  semanticSearchDurationMs?: number;
  lexicalSearchStartedAtMs?: number;
  lexicalSearchDurationMs?: number;
}

/** One branch per semantic search: branches that share a semantic query share its search and its hits. */
export const distinctSemanticSearches = <T extends Pick<RetrievalBranchResult, "semanticQuery" | "semanticSearched">>(
  branches: readonly T[],
): T[] =>
  branches.filter((branch, index) =>
    branch.semanticSearched && branches.findIndex((other) => other.semanticQuery === branch.semanticQuery) === index);

export type SemanticRetrievalAvailability =
  | "available"
  | "degraded"
  | "unavailable";

export type SemanticRetrievalFailureReason =
  | "query_embedding_unavailable"
  | "vector_search_unavailable";

// Retrieval channels that degrade to empty instead of failing the turn. Semantic
// degradation is reported separately because it carries a failure reason and a
// three-valued availability; these channels are simply present or absent.
export type DegradableRetrievalChannel = "lexical" | "temporal";

// `similarity` when the question's embedding ranked the range's chunks, `date` without one.
export type TemporalLookupRanking = "similarity" | "date";

export const DEGRADABLE_RETRIEVAL_CHANNELS: readonly DegradableRetrievalChannel[] = [
  "lexical",
  "temporal",
];

export interface CandidateRetrievalStageResult extends QueryInterpretationStageResult {
  activeEmbedding: number[];
  activeEmbeddingDurationMs: number;
  // Measured per branch, not derived from the enclosing stage: the branches overlap,
  // so these spans can start at different times and can sum past the stage duration.
  semanticRetrievalStartedAtMs?: number;
  semanticRetrievalDurationMs?: number;
  lexicalRetrievalStartedAtMs?: number;
  lexicalRetrievalDurationMs?: number;
  originalContexts: RetrievedChunk[];
  rewrittenContexts: RetrievedChunk[];
  lexicalContexts: RetrievedChunk[];
  temporalContexts?: RetrievedChunk[];
  temporalQueryMode?: TemporalQueryMode;
  /**
   * The validated range the question names, whatever the rewrite labelled it. The structured
   * lookup reads it, and boosting and prompt ordering rank by it.
   */
  temporalDateRange?: RequestedDateRange;
  /** How the range lookup ordered its chunks; present only when a range lookup ran. */
  temporalLookupRanking?: TemporalLookupRanking;
  temporalStructuredLookupEnabled?: boolean;
  retrievalBranches: RetrievalBranchResult[];
  vectorFallbackApplied: boolean;
  semanticRetrievalAvailability?: SemanticRetrievalAvailability;
  semanticRetrievalFailureReason?: SemanticRetrievalFailureReason | null;
  degradedRetrievalChannels?: DegradableRetrievalChannel[];
}

export interface CandidatePreparationStageResult extends CandidateRetrievalStageResult {
  normalizedCandidates: import("../domain/retrievalPipelineTypes.js").RetrievedCandidate[];
  mergedCandidates: import("../domain/retrievalPipelineTypes.js").RetrievedCandidate[];
  scoredCandidates: import("../domain/retrievalPipelineTypes.js").RetrievedCandidate[];
  /**
   * How many of the question's closest semantic matches the ranked order had placed past the
   * answer's reach, and candidate preparation moved back within it.
   */
  semanticBestLiftedCount?: number;
  /**
   * A range lookup's candidates within the request's document scope and metadata rules, in the
   * lookup's order. Present only when a range lookup ran; they stay out of the ranked lists,
   * and context selection composes the answer from both.
   */
  rangeCandidates?: import("../domain/retrievalPipelineTypes.js").RetrievedCandidate[];
  appliedConstraints: AppliedConstraint[];
  candidateFallbackApplied: boolean;
  triggerBackoff: TriggerBackoffDecision;
}

export interface ContextSelectionStageResult extends CandidatePreparationStageResult {
  rerankedContexts: import("../domain/retrievalPipelineTypes.js").RerankedCandidate[];
  rerankStatus: import("../domain/retrievalPipelineTypes.js").RerankStatus;
  temporalDeterministicSortEnabled?: boolean;
  temporalDeterministicSortApplied?: boolean;
  temporalDeterministicSortToday?: string;
  temporalDeterministicSortDatedContextCount?: number;
  contexts: import("../domain/retrievalPipelineTypes.js").FinalPromptContext[];
}

export interface PromptAssemblyStageResult extends ContextSelectionStageResult {
  systemPrompt: string;
  prompt: string;
  /** The layout the system prompt asks the answer to take. */
  answerLayout: AnswerLayout;
  citations: PromptBuildResult["citations"];
  responseSettings: {
    citationDisplayEnabled: boolean;
    suggestedQuestionsEnabled: RetrievalSettingsRecord["suggestedQuestionsEnabled"];
    suggestedQuestionsCount: RetrievalSettingsRecord["suggestedQuestionsCount"];
    customInstruction?: RetrievalSettingsRecord["customInstruction"];
    responseLanguagePolicy?: ResponseLanguagePolicy;
    responseLanguage?: string;
    citationHoldEnabled?: RetrievalSettingsRecord["citationHoldEnabled"];
  };
}

export interface QueryInterpretationStage {
  execute(input: RetrievalContextStageResult): Promise<QueryInterpretationStageResult>;
  analyzeTriggers?(input: QueryInterpretationStageResult): Promise<TriggerAnalysisResult>;
}

export interface RetrievalContextStage {
  execute(input: RetrievalPipelineRequest): Promise<RetrievalContextStageResult>;
}

export interface CandidateRetrievalStage {
  execute(input: QueryInterpretationStageResult): Promise<CandidateRetrievalStageResult>;
}

export interface CandidatePreparationStage {
  execute(input: CandidateRetrievalStageResult): Promise<CandidatePreparationStageResult>;
}

export interface ContextSelectionStage {
  execute(input: CandidatePreparationStageResult): Promise<ContextSelectionStageResult>;
}

export interface PromptAssemblyStage {
  execute(input: ContextSelectionStageResult): PromptAssemblyStageResult;
}

export interface RetrievalDiagnosticsStage {
  execute(input: PromptAssemblyStageResult): Promise<import("../domain/retrievalPipelineTypes.js").RetrievalExecutionDiagnostics>;
}

export type TraceAttributes = Record<string, unknown>;

type TraceRetrievalPipelineRequest = {
  workspaceId?: unknown;
  history?: Array<unknown>;
  usageContext?: {
    requestId?: unknown;
    surface?: unknown;
    attemptKey?: unknown;
  };
  execution?: {
    surface?: unknown;
    path?: unknown;
    retrievalInvoked?: unknown;
  };
};

type TraceRetrievalContextInput = {
  request?: TraceRetrievalPipelineRequest;
  contextWindow?: {
    selectedMessages?: Array<unknown>;
    truncated?: boolean;
  };
};

type TraceQueryInterpretationInput = TraceRetrievalContextInput & {
  interpretationSource?: unknown;
  rewrittenQuery?: {
    status?: unknown;
    retrievalEligible?: unknown;
  };
  promptHistory?: Array<unknown>;
  promptHistoryReset?: unknown;
  triggerAnalysis?: {
    status?: unknown;
    matchCount?: number;
    consideredRules?: Array<unknown>;
  };
};

type TraceCandidateRetrievalInput = TraceQueryInterpretationInput & {
  originalContexts?: Array<unknown>;
  rewrittenContexts?: Array<unknown>;
  lexicalContexts?: Array<Pick<RetrievedChunk, "lexicalTermCoverage">>;
  temporalContexts?: Array<unknown>;
  temporalQueryMode?: TemporalQueryMode;
  temporalDateRange?: RequestedDateRange;
  temporalLookupRanking?: TemporalLookupRanking;
  temporalStructuredLookupEnabled?: boolean;
  retrievalBranches?: Array<{ lexicalSomeTermsPass?: LexicalSomeTermsPassReport }>;
  activeRetrievalSubqueries?: Array<unknown>;
  vectorFallbackApplied?: unknown;
  semanticRetrievalAvailability?: unknown;
  semanticRetrievalFailureReason?: unknown;
  degradedRetrievalChannels?: unknown;
};

type TraceCandidatePreparationInput = TraceCandidateRetrievalInput & {
  normalizedCandidates?: Array<unknown>;
  mergedCandidates?: Array<unknown>;
  scoredCandidates?: Array<unknown>;
  semanticBestLiftedCount?: number;
  appliedConstraints?: Array<unknown>;
  candidateFallbackApplied?: unknown;
};

type TraceContextSelectionInput = TraceCandidatePreparationInput & {
  rerankStatus?: unknown;
  rerankedContexts?: Array<unknown>;
  temporalDeterministicSortEnabled?: boolean;
  temporalDeterministicSortApplied?: boolean;
  temporalDeterministicSortDatedContextCount?: number;
  contexts?: Array<unknown>;
};

type TracePromptAssemblyInput = TraceContextSelectionInput & {
  citations?: Array<unknown>;
  answerLayout?: AnswerLayout;
  responseSettings?: {
    citationDisplayEnabled?: unknown;
    suggestedQuestionsEnabled?: unknown;
    suggestedQuestionsCount?: number;
    responseLanguagePolicy?: unknown;
    responseLanguage?: unknown;
  };
};

export const RETRIEVAL_TRACE_SPAN_NAMES = {
  pipelineRun: "retrieval.pipeline.run",
  pipelineInterpret: "retrieval.pipeline.interpret",
  pipelineRunInterpreted: "retrieval.pipeline.run_interpreted",
  pipelineNoRetrieval: "retrieval.pipeline.no_retrieval",
  context: "retrieval.stage.context",
  queryInterpretation: "retrieval.stage.query_interpretation",
  triggerAnalysis: "retrieval.stage.trigger_analysis",
  answerShapeSelection: "retrieval.stage.answer_shape_selection",
  candidateRetrieval: "retrieval.stage.candidate_retrieval",
  candidatePreparation: "retrieval.stage.candidate_preparation",
  contextSelection: "retrieval.stage.context_selection",
  promptAssembly: "retrieval.stage.prompt_assembly",
  diagnostics: "retrieval.stage.diagnostics",
  telemetry: "retrieval.telemetry.completed",
} as const;

const MAX_TRACE_COUNT = 1_000;

const boundedTraceCount = (value: number | undefined): number =>
  Math.min(MAX_TRACE_COUNT, Math.max(0, value ?? 0));

const compactTraceAttributes = (attributes: TraceAttributes): TraceAttributes =>
  Object.fromEntries(
    Object.entries(attributes).filter(([, value]) => value !== undefined && value !== null),
  );

export const buildRetrievalPipelineTraceAttributes = (request?: TraceRetrievalPipelineRequest): TraceAttributes => {
  if (!request) {
    return {};
  }

  return compactTraceAttributes({
    "radioso.workspace_id": request.workspaceId,
    "radioso.request_id": request.usageContext?.requestId,
    "retrieval.execution.surface": request.execution?.surface ?? request.usageContext?.surface ?? "retrieval",
    "retrieval.execution.path": request.execution?.path ?? request.usageContext?.attemptKey ?? "pipeline",
    "retrieval.execution.invoked": request.execution?.retrievalInvoked,
    "retrieval.history.count": boundedTraceCount(request.history?.length),
  });
};

export const buildRetrievalContextTraceAttributes = (result: TraceRetrievalContextInput): TraceAttributes =>
  compactTraceAttributes({
    ...buildRetrievalPipelineTraceAttributes(result.request),
    "retrieval.context.selected_message.count": boundedTraceCount(result.contextWindow?.selectedMessages?.length),
    "retrieval.context.truncated": result.contextWindow?.truncated,
  });

export const buildQueryInterpretationTraceAttributes = (result: TraceQueryInterpretationInput): TraceAttributes =>
  compactTraceAttributes({
    ...buildRetrievalPipelineTraceAttributes(result.request),
    "retrieval.interpretation.source": result.interpretationSource,
    "retrieval.rewrite.status": result.rewrittenQuery?.status,
    "retrieval.rewrite.eligible": result.rewrittenQuery?.retrievalEligible,
    "retrieval.query_history.count": boundedTraceCount(result.promptHistory?.length),
    "retrieval.query_history.reset": result.promptHistoryReset,
    "retrieval.trigger.status": result.triggerAnalysis?.status,
    "retrieval.trigger.match_count": boundedTraceCount(result.triggerAnalysis?.matchCount),
    "retrieval.trigger.considered_rule.count": boundedTraceCount(result.triggerAnalysis?.consideredRules?.length),
  });

// Bounded, low-cardinality: the channel set is closed, so this yields at most four
// distinct values. "none" is emitted explicitly so a healthy turn is distinguishable
// from a turn that predates the attribute.
export const formatDegradedChannels = (channels: unknown): string | undefined => {
  if (!Array.isArray(channels)) {
    return undefined;
  }
  const known = DEGRADABLE_RETRIEVAL_CHANNELS.filter((channel) => channels.includes(channel));
  return known.length === 0 ? "none" : known.join(",");
};

// Per-turn counts of the lexical branches whose some-terms pass ran, ran out of time,
// failed, or was skipped for a busy connection pool, and the slowest pass, so a turn
// with no partial matches is told apart from one whose pass never finished.
const someTermsPassTraceAttributes = (
  branches: Array<{ lexicalSomeTermsPass?: LexicalSomeTermsPassReport }> | undefined,
): TraceAttributes => {
  const passes = (branches ?? []).flatMap((branch) => (branch.lexicalSomeTermsPass ? [branch.lexicalSomeTermsPass] : []));
  return {
    "retrieval.lexical.some_terms_pass.ran.count": boundedTraceCount(passes.filter((pass) => pass.outcome === "ran").length),
    "retrieval.lexical.some_terms_pass.timed_out.count": boundedTraceCount(
      passes.filter((pass) => pass.outcome === "timed_out").length,
    ),
    "retrieval.lexical.some_terms_pass.failed.count": boundedTraceCount(passes.filter((pass) => pass.outcome === "failed").length),
    "retrieval.lexical.some_terms_pass.connections_busy.count": boundedTraceCount(
      passes.filter((pass) => pass.outcome === "skipped" && pass.reason === "connections_busy").length,
    ),
    "retrieval.lexical.some_terms_pass.max_duration_ms": Math.max(0, ...passes.map((pass) => Math.round(pass.durationMs))),
  };
};

export const buildCandidateRetrievalTraceAttributes = (result: TraceCandidateRetrievalInput): TraceAttributes =>
  compactTraceAttributes({
    ...buildQueryInterpretationTraceAttributes(result),
    "retrieval.candidates.semantic_original.count": boundedTraceCount(result.originalContexts?.length),
    "retrieval.candidates.semantic_rewritten.count": boundedTraceCount(result.rewrittenContexts?.length),
    "retrieval.candidates.lexical.count": boundedTraceCount(result.lexicalContexts?.length),
    "retrieval.candidates.lexical.some_terms.count": boundedTraceCount(
      result.lexicalContexts?.filter(isSomeTermsLexicalMatch).length,
    ),
    ...someTermsPassTraceAttributes(result.retrievalBranches),
    "retrieval.candidates.temporal.count": boundedTraceCount(result.temporalContexts?.length),
    "retrieval.temporal.mode": result.temporalQueryMode,
    "retrieval.temporal.structured_lookup.enabled": result.temporalStructuredLookupEnabled,
    "retrieval.temporal.date_range.requested": result.temporalDateRange !== undefined,
    "retrieval.temporal.date_range.days": result.temporalDateRange
      ? requestedDateRangeDays(result.temporalDateRange)
      : undefined,
    "retrieval.temporal.lookup_ranking": result.temporalLookupRanking,
    "retrieval.branch.count": boundedTraceCount(result.retrievalBranches?.length),
    "retrieval.subquery.count": boundedTraceCount(result.activeRetrievalSubqueries?.length),
    "retrieval.vector_fallback.applied": result.vectorFallbackApplied,
    "retrieval.semantic.availability": result.semanticRetrievalAvailability,
    "retrieval.semantic.failure_reason": result.semanticRetrievalFailureReason,
    "retrieval.degraded_channels": formatDegradedChannels(result.degradedRetrievalChannels),
  });

export const buildCandidatePreparationTraceAttributes = (result: TraceCandidatePreparationInput): TraceAttributes =>
  compactTraceAttributes({
    ...buildCandidateRetrievalTraceAttributes(result),
    "retrieval.candidates.normalized.count": boundedTraceCount(result.normalizedCandidates?.length),
    "retrieval.candidates.merged.count": boundedTraceCount(result.mergedCandidates?.length),
    "retrieval.candidates.scored.count": boundedTraceCount(result.scoredCandidates?.length),
    "retrieval.candidates.semantic_best_lifted.count": boundedTraceCount(result.semanticBestLiftedCount),
    "retrieval.constraint.count": boundedTraceCount(result.appliedConstraints?.length),
    "retrieval.candidate_fallback.applied": result.candidateFallbackApplied,
  });

export const buildContextSelectionTraceAttributes = (result: TraceContextSelectionInput): TraceAttributes =>
  compactTraceAttributes({
    ...buildCandidatePreparationTraceAttributes(result),
    "retrieval.rerank.status": result.rerankStatus,
    "retrieval.candidates.reranked.count": boundedTraceCount(result.rerankedContexts?.length),
    "retrieval.temporal.deterministic_sort.enabled": result.temporalDeterministicSortEnabled,
    "retrieval.temporal.deterministic_sort.applied": result.temporalDeterministicSortApplied,
    "retrieval.temporal.deterministic_sort.dated_context.count": boundedTraceCount(result.temporalDeterministicSortDatedContextCount),
    "retrieval.context.final.count": boundedTraceCount(result.contexts?.length),
  });

export const buildPromptAssemblyTraceAttributes = (result: TracePromptAssemblyInput): TraceAttributes =>
  compactTraceAttributes({
    ...buildContextSelectionTraceAttributes(result),
    "retrieval.assembly.citation.count": boundedTraceCount(result.citations?.length),
    "retrieval.assembly.answer_layout": result.answerLayout,
    "retrieval.response.citation_display.enabled": result.responseSettings?.citationDisplayEnabled,
    "retrieval.response.suggested_questions.enabled": result.responseSettings?.suggestedQuestionsEnabled,
    "retrieval.response.suggested_questions.count": boundedTraceCount(result.responseSettings?.suggestedQuestionsCount),
    "retrieval.response.language_policy": result.responseSettings?.responseLanguagePolicy,
    "retrieval.response.language": result.responseSettings?.responseLanguage,
  });
