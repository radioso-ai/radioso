import type { MessageRecord } from "../../../shared/domain/messageRecord.js";
import type { ResolvedSkillRun, SkillDiagnostic } from "../../skills/public.js";
import type { AppliedConstraint, ParsedQueryInterpretation } from "./queryConstraintTypes.js";
import type { RetrievedChunk } from "./vectorSearch.js";
import type { RequestedDateRange, RequestedDateRangeDropReason } from "./temporal/requestedDateRange.js";

export interface ConversationContextWindow {
  selectedMessages: MessageRecord[];
  truncated: boolean;
  selectionReason: string;
}

export interface RewriteContinuityState {
  activeSubject?: string;
  relatedEntities: string[];
  groundedTitles: string[];
  /**
   * The period the latest rewritten request resolved to, offered to the next turn's
   * interpretation so a follow-up can keep it. Absent when that request named none.
   */
  requestedDateRange?: RequestedDateRange;
}

export const REWRITE_STATUS = {
  SKIPPED: "skipped",
  APPLIED: "applied",
  FALLBACK: "fallback",
  REJECTED: "rejected",
} as const;

export type RewriteStatus = (typeof REWRITE_STATUS)[keyof typeof REWRITE_STATUS];

export const REWRITE_TURN_KIND = {
  FRESH_SUBJECT: "fresh_subject",
  REFERENTIAL_FOLLOWUP: "referential_followup",
  // Asks the previous question again with something added, naming only the addition
  // ("I mean in the routine"): the earlier subject still holds.
  NARROWING_FOLLOWUP: "narrowing_followup",
  REFERENTIAL_RELATION: "referential_relation",
  EXPLICIT_RECENTER: "explicit_recenter",
  COMPARATIVE: "comparative",
  AMBIGUOUS: "ambiguous",
} as const;

export type RewriteTurnKind = (typeof REWRITE_TURN_KIND)[keyof typeof REWRITE_TURN_KIND];

/** Every turn kind a rewrite can carry, the one value set a model's response schema offers. */
export const REWRITE_TURN_KINDS = Object.values(REWRITE_TURN_KIND) as [RewriteTurnKind, ...RewriteTurnKind[]];

export type ResponseLanguagePolicy = "match_user_question";

export type RetrievalAnswerShapeName =
  | "definition_lookup"
  | "event_date_lookup"
  | "policy_answer"
  | "exploratory_summary"
  | "follow_up_grounding"
  | "default_hybrid";

export type RetrievalQueryShape =
  | RetrievalAnswerShapeName
  | "general_grounding";

export type TemporalQueryMode = "none" | "listing" | "topic_refinement";

export interface StructuredRewriteResult {
  /**
   * Model-written scratch clause naming what this turn resolves to and how,
   * written before the resolved query fields. Present only when the model
   * returned a non-null string; a fresh, self-contained request omits it.
   */
  resolutionNote?: string;
  rewrittenQuery: string;
  semanticQuery?: string;
  lexicalQuery?: string;
  responseLanguagePolicy?: ResponseLanguagePolicy;
  queryShape?: RetrievalQueryShape;
  temporalQueryMode?: TemporalQueryMode;
  /**
   * The dates the question asks about, resolved by the model against today's date. Absent
   * when the question names no date or period, or when the model's range was unusable.
   */
  requestedDateRange?: RequestedDateRange;
  /** Why the model's range was set aside; absent when it was kept or the model returned none. */
  requestedDateRangeDropReason?: RequestedDateRangeDropReason;
  retrievalSubqueries?: RetrievalSubquery[];
  turnKind: RewriteTurnKind;
  proposedActiveSubject?: string;
  /**
   * The referential subject the rewrite itself added to the retrieval queries, as
   * opposed to subject text the model already wrote into them. Set by the rewrite,
   * never by the model.
   */
  anchoredSubject?: string;
  relatedEntities: string[];
  unresolved: boolean;
  confidence: number;
}

export interface RetrievalSubquery {
  id: string;
  label: string;
  semanticQuery: string;
  lexicalQuery: string;
  reason?: string;
  responseLanguagePolicy?: ResponseLanguagePolicy;
  lexicalPlan?: LexicalQueryPlan;
}

export interface LexicalSearchOption {
  label: string;
  lexicalQuery: string;
  phrases: string[];
  requiredTerms: string[];
  excludedTerms: string[];
  /**
   * Set on an alternative whose terms are a strict part of a sibling alternative's: the sibling's
   * terms. Its hits hold only part of what the sibling searches for, so they count as part matches
   * of it unless a heading of the chunk names the alternative (`lexicalRelaxation.ts`).
   */
  relaxationOf?: string[];
}

export interface LexicalQueryPlan {
  options: LexicalSearchOption[];
}

export type ContinuityDecision = "unchanged" | "reused" | "updated" | "unresolved" | "rejected";

export type TriggerAnalysisStatus =
  | "skipped_not_configured"
  | "skipped_unavailable"
  | "skipped_non_retrieval"
  | "applied"
  | "fallback";

export interface TriggerRuleDecision {
  ruleId: string;
  matched: boolean;
  matchStrength: number;
  reason: string;
  triggerInstructionPreview: string;
}

export interface TriggerAnalysisResult {
  status: TriggerAnalysisStatus;
  consideredRules: TriggerRuleDecision[];
  matchedRuleIds: string[];
  unmatchedRuleIds: string[];
  matchCount: number;
  matcherVersion: string;
  failureReason?: string;
}

export interface TriggerBackoffDecision {
  applied: boolean;
  reason?: "empty_filtered_candidates" | "weak_filtered_support";
  relaxedRuleIds: string[];
  restoredCandidateCount?: number;
}

export interface RewrittenRetrievalQuery {
  originalQuery: string;
  rewrittenQuery: string;
  effectiveQuery: string;
  semanticQuery: string;
  lexicalQuery: string;
  responseLanguagePolicy?: ResponseLanguagePolicy;
  retrievalSubqueries?: RetrievalSubquery[];
  rewriteApplied: boolean;
  retrievalEligible: boolean;
  status: RewriteStatus;
  confidence: number;
  structuredResult?: StructuredRewriteResult;
  fallbackReason?: string;
  rejectionReason?: string;
}

export type RetrievalSource = "semantic_original" | "semantic_rewritten" | "lexical" | "temporal" | "visitor_question";

export interface RetrievedCandidate extends RetrievedChunk {
  retrievalSources: RetrievalSource[];
  retrievalText: string;
  semanticScore: number;
  lexicalScore: number;
  fusedScore?: number;
  semanticRank?: number;
  /** Set on the closest hits of the visitor's own words, which keep a place in the answer: 1 is the closest. */
  visitorQuestionRank?: number;
  lexicalRank?: number;
  attributeMatchScore?: number;
}

export interface RerankedCandidate extends RetrievedCandidate {
  relevanceScore: number;
  rerankPosition: number;
}

export interface FinalPromptContext extends RerankedCandidate {
  promptPosition: number;
  estimatedTokenCost: number;
}

export type RerankStatus = "skipped" | "applied" | "fallback";
export type ActivityStageStatus = "applied" | "skipped" | "fallback" | "rejected" | "unavailable" | "failed";
export type RetrievalExecutionSurface = "assistant" | "retrieval" | "mcp_capability";
export type RetrievalExecutionPath =
  | "assistant_direct"
  | "assistant_retrieval"
  | "retrieval_search"
  | "retrieval_answer"
  | "mcp_grounded_answer";

export interface RetrievalExecutionMetadata {
  surface: RetrievalExecutionSurface;
  path: RetrievalExecutionPath;
  retrievalInvoked: boolean;
}

export interface RetrievalAnswerShapeSelection {
  shapeName: RetrievalAnswerShapeName;
  queryShape: RetrievalQueryShape;
  selectionMode: "deterministic" | "probabilistic";
  selectionReason: string;
  selectionConfidence?: number;
  resolvedRun: ResolvedSkillRun;
}

export interface AgenticTraceSummary {
  terminatedReason: string;
  stepsTaken: number;
  toolResultTokensUsed: number;
  wallTimeMs: number;
  resolvedBudgets: {
    maxSteps: number;
    maxToolResultTokens: number;
    maxWallTimeMs: number;
  };
  finalRationale: string | null;
  selectedChunkIds: string[];
}

export interface ActivitySummary {
  traceId?: string;
  skillName?: string;
  surface?: string;
  path?: string;
  status?: "success" | "skipped" | "blocked" | "failed" | "fallback" | "pending";
  outcome?: string;
  primaryCounts?: Record<string, number>;
  assistant?: Record<string, unknown>;
  contact?: Record<string, unknown>;
  execution?: RetrievalExecutionMetadata;
  agentic?: AgenticTraceSummary;
  parsedQuery?: {
    originalQuery: string;
    semanticQuery: string;
    lexicalQuery: string;
  };
  retrievalSubqueries?: Array<{
    id: string;
    label: string;
    semanticQuery: string;
    lexicalQuery: string;
    reason?: string;
    responseLanguagePolicy?: ResponseLanguagePolicy;
  }>;
  retrievalSkipped?: boolean;
  responseLanguagePolicy?: ResponseLanguagePolicy;
  candidateCounts?: {
    semantic: number;
    lexical: number;
    temporal?: number;
    merged: number;
    final: number;
  };
  appliedConstraints?: AppliedConstraint[];
  fallbackApplied?: boolean;
  rerankStatus?: RerankStatus;
  temporalDeterministicSort?: {
    enabled: boolean;
    applied: boolean;
    today?: string;
    datedContextCount: number;
  };
  rewrite?: {
    status: RewriteStatus;
    eligible: boolean;
    ran: boolean;
    materialDisagreement: boolean;
    continuityDecision?: ContinuityDecision;
    rejectionReason?: string;
    fallbackReason?: string;
  };
  triggerAnalysis?: TriggerAnalysisResult;
  triggerBackoff?: TriggerBackoffDecision;
  shapeName?: RetrievalAnswerShapeName;
  queryShape?: RetrievalQueryShape;
  resolvedSteps?: Array<Record<string, unknown>>;
  skillDiagnostic?: SkillDiagnostic;
}

export interface ActivityStage {
  stageId: string;
  kind: string;
  label: string;
  status: ActivityStageStatus;
  startedAt?: string;
  durationMs?: number;
  settings?: Record<string, unknown>;
  inputs?: Record<string, unknown>;
  outputs?: Record<string, unknown>;
  metrics?: Record<string, number>;
  reason?: string;
}

export interface ActivityLink {
  fromStageId: string;
  toStageId: string;
  kind: "sequence" | "branch" | "converge";
}

export interface ActivityTrace {
  traceId: string;
  startedAt: string;
  completedAt?: string;
  totalDurationMs?: number;
  stages: ActivityStage[];
  links: ActivityLink[];
  summary?: ActivitySummary;
}

export interface RetrievalExecutionDiagnostics {
  execution?: RetrievalExecutionMetadata;
  rewriteStatus: RewriteStatus;
  rerankStatus: RerankStatus;
  originalCandidateCount: number;
  rewrittenCandidateCount: number;
  lexicalCandidateCount?: number;
  temporalCandidateCount?: number;
  temporalQueryMode?: TemporalQueryMode;
  temporalDateRange?: RequestedDateRange;
  temporalStructuredLookupEnabled?: boolean;
  temporalDeterministicSortEnabled?: boolean;
  temporalDeterministicSortApplied?: boolean;
  temporalDeterministicSortToday?: string;
  temporalDeterministicSortDatedContextCount?: number;
  normalizedCandidateCount: number;
  finalContextCount: number;
  queryEmbeddingDurationMs?: number;
  semanticRetrievalDurationMs?: number;
  lexicalRetrievalDurationMs?: number;
  semanticRetrievalAvailability?: "available" | "degraded" | "unavailable";
  semanticRetrievalFailureReason?:
    | "query_embedding_unavailable"
    | "vector_search_unavailable"
    | null;
  degradedRetrievalChannels?: Array<"lexical" | "temporal">;
  retrievalSkipped?: boolean;
  parsedQuery?: ParsedQueryInterpretation;
  appliedConstraints?: AppliedConstraint[];
  candidateFallbackApplied: boolean;
  fallbackApplied: boolean;
  rewriteEligible?: boolean;
  rewriteRan?: boolean;
  materialDisagreement?: boolean;
  continuityDecision?: ContinuityDecision;
  rewriteProposal?: StructuredRewriteResult;
  retrievalSubqueries?: RetrievalSubquery[];
  responseLanguagePolicy?: ResponseLanguagePolicy;
  rejectionReason?: string;
  fallbackReason?: string;
  triggerAnalysis?: TriggerAnalysisResult;
  triggerBackoff?: TriggerBackoffDecision;
  shapeSelection?: RetrievalAnswerShapeSelection;
  skillDiagnostic?: SkillDiagnostic;
}
