import { RerankService } from "./rerankService.js";
import { PromptContextSelectorService } from "./promptContextSelectorService.js";
import { answerCandidatePoolSize, semanticBestOf } from "../domain/answerCandidatePool.js";
import { isFoundOnlyByVisitorQuestion, isVisitorQuestionBest } from "./visitorQuestionHits.js";
import { RETRIEVAL_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import { type Clock, formatIsoDate, systemClock } from "../../../shared/domain/clock.js";
import { runTimeZone, type CandidatePreparationStageResult, type ContextSelectionStage as ContextSelectionStageContract } from "./retrievalPipelineStages.js";
import { getContextSelectionClauses, prefersLexicalMatches } from "./retrievalShapeResolver.js";
import type {
  FinalPromptContext,
  RerankedCandidate,
  RerankStatus,
  RetrievedCandidate,
  TemporalQueryMode,
} from "../domain/retrievalPipelineTypes.js";
import type { RequestedDateRange } from "../domain/temporal/requestedDateRange.js";
import { orderTemporalPromptContexts } from "./temporal/temporalContextOrdering.js";
import { composeRangeAnswerPool, rangeAnswerSelectionStages } from "./temporal/rangeAnswerComposer.js";

interface SelectedContexts {
  rerankedContexts: RerankedCandidate[];
  rerankStatus: RerankStatus;
  temporalOrdering: { applied: boolean; today: string; datedContextCount: number };
  contexts: FinalPromptContext[];
}

export class ContextSelectionStageService implements ContextSelectionStageContract {
  constructor(
    private readonly rerankService: RerankService,
    private readonly promptContextSelectorService: PromptContextSelectorService,
    private readonly clock: Clock = systemClock,
  ) {}

  async execute(input: CandidatePreparationStageResult) {
    const rangeCandidates = input.rangeCandidates ?? [];
    const selection = rangeCandidates.length > 0 && input.temporalDateRange
      ? await this.selectRangeAnswer(input, rangeCandidates, input.temporalDateRange)
      : await this.selectAnswer(input);

    return {
      ...input,
      rerankedContexts: selection.rerankedContexts,
      rerankStatus: selection.rerankStatus,
      temporalDeterministicSortEnabled: input.settings.temporalDeterministicSortEnabled ?? true,
      temporalDeterministicSortApplied: selection.temporalOrdering.applied,
      temporalDeterministicSortToday: selection.temporalOrdering.today,
      temporalDeterministicSortDatedContextCount: selection.temporalOrdering.datedContextCount,
      contexts: selection.contexts,
    };
  }

  // Order, then select: an upcoming listing keeps its soonest events through the cut.
  private async selectAnswer(input: CandidatePreparationStageResult): Promise<SelectedContexts> {
    const contextTopK = RETRIEVAL_BEHAVIOR.finalContextTopK;
    const poolSize = answerCandidatePoolSize(input.settings.rerankTopK, contextTopK);
    // The closest hits of the visitor's own words come beside the pool, not out of it.
    const pool = [
      ...input.scoredCandidates.slice(0, poolSize),
      ...input.scoredCandidates.slice(poolSize).filter(isVisitorQuestionBest),
    ];
    const reranked = await this.rank(input, pool, { keepPoolOrder: false });
    const temporalOrdering = this.orderForPrompt(input, reranked.contexts);
    return {
      rerankedContexts: reranked.contexts,
      rerankStatus: reranked.status,
      temporalOrdering,
      contexts: this.selectForPrompt(input, temporalOrdering.orderedContexts, contextTopK),
    };
  }

  // A lexical-preferred shape's term hits lead its order, and other documents' first passages
  // are taken before any second one, so the question's closest semantic matches could lose
  // their room. Their room is reserved first, out of the same token budget and document counts,
  // and the selected passages then keep the shape's order in the prompt. In every shape, the
  // closest hits of the visitor's own words take the last places, which cost the order no more
  // than that many passages.
  private selectForPrompt(
    input: CandidatePreparationStageResult,
    ordered: RerankedCandidate[],
    topK: number,
  ): FinalPromptContext[] {
    const lexicalPreferred = prefersLexicalMatches(input.shapeSelection?.resolvedRun);
    const semanticBest = lexicalPreferred
      ? semanticBestOf(ordered, RETRIEVAL_BEHAVIOR.hybrid.semanticBestKeptInAnswer)
      : [];
    const visitorQuestionBest = ordered.filter(isVisitorQuestionBest);
    const ranked = ordered.filter((context) => !isFoundOnlyByVisitorQuestion(context));
    if (!lexicalPreferred && visitorQuestionBest.length === 0) {
      return this.promptContextSelectorService.select({ contexts: ordered, topK });
    }
    const selected = this.promptContextSelectorService.selectInStages([
      { contexts: semanticBest, until: Math.min(semanticBest.length, topK), fillPastDocumentCap: true },
      { contexts: ranked, until: topK - visitorQuestionBest.length, fillPastDocumentCap: true },
      { contexts: visitorQuestionBest, until: topK, fillPastDocumentCap: true },
      { contexts: ranked, until: topK, fillPastDocumentCap: true },
    ]);
    if (!lexicalPreferred) {
      return selected;
    }
    const place = new Map(ordered.map((context, index) => [context.chunkId, index]));
    return selected
      .sort((left, right) => (place.get(left.chunkId) ?? 0) - (place.get(right.chunkId) ?? 0))
      .map((context, promptPosition) => ({ ...context, promptPosition }));
  }

  // Select, then order: the range's most relevant passages, and the best candidates outside it,
  // reach the answer under the composer's quotas, and only the selected passages are put in
  // date order for the prompt.
  private async selectRangeAnswer(
    input: CandidatePreparationStageResult,
    rangeCandidates: RetrievedCandidate[],
    range: RequestedDateRange,
  ): Promise<SelectedContexts> {
    const { dateRangeListingContextTopK, dateRangeReservedOutsidePassages } = RETRIEVAL_BEHAVIOR.temporal;
    const plan = composeRangeAnswerPool({
      rangeCandidates,
      generalCandidates: input.scoredCandidates.filter((candidate) => !isFoundOnlyByVisitorQuestion(candidate)),
      range,
      temporalQueryMode: temporalQueryModeOf(input) ?? "none",
      poolSize: answerCandidatePoolSize(input.settings.rerankTopK, dateRangeListingContextTopK),
      reservedCount: dateRangeReservedOutsidePassages,
    });
    // The pool's own order is the relevance order when reranking is off: the lookup's
    // similarity for the range, the ranked order outside it.
    const reranked = await this.rank(input, plan.pool, { keepPoolOrder: true });
    const selected = this.promptContextSelectorService.selectInStages(rangeAnswerSelectionStages({
      ranked: reranked.contexts,
      groups: plan.groups,
      maxPassages: dateRangeListingContextTopK,
      minPassages: RETRIEVAL_BEHAVIOR.finalContextTopK,
    }));
    const inRange = (context: FinalPromptContext): boolean => plan.groups.get(context.chunkId) === "range";
    const rangeFirst = [...selected.filter(inRange), ...selected.filter((context) => !inRange(context))];
    const temporalOrdering = this.orderForPrompt(input, rangeFirst);
    return {
      rerankedContexts: reranked.contexts,
      rerankStatus: reranked.status,
      temporalOrdering,
      contexts: temporalOrdering.orderedContexts.map((context, promptPosition) => ({ ...context, promptPosition })),
    };
  }

  private async rank(
    input: CandidatePreparationStageResult,
    pool: RetrievedCandidate[],
    options: { keepPoolOrder: boolean },
  ): Promise<{ contexts: RerankedCandidate[]; status: RerankStatus }> {
    const clauses = getContextSelectionClauses(input.shapeSelection?.resolvedRun);
    const rerankEnabled = clauses.ranking.rerankMode === "disabled"
      ? false
      : input.settings.rerankEnabled;
    if (!rerankEnabled && (options.keepPoolOrder || prefersLexicalMatches(input.shapeSelection?.resolvedRun))) {
      return { contexts: this.keepPreparedOrder(pool, pool.length), status: "skipped" };
    }
    return this.rerankService.rerank({
      query: input.activeParsedQuery.semanticQuery || input.activeQuery,
      contexts: pool,
      enabled: rerankEnabled,
      topK: pool.length,
      workspaceContext: { workspaceId: input.request.workspaceId },
      usageContext: input.request.usageContext,
      timeZone: runTimeZone(input.request),
    });
  }

  private orderForPrompt<T extends RerankedCandidate>(input: CandidatePreparationStageResult, contexts: T[]) {
    return orderTemporalPromptContexts({
      contexts,
      enabled: input.settings.temporalDeterministicSortEnabled ?? true,
      queryShape: input.rewrittenQuery?.structuredResult?.queryShape ?? input.shapeSelection?.queryShape,
      temporalQueryMode: temporalQueryModeOf(input),
      today: formatIsoDate(this.clock(), runTimeZone(input.request)),
      dateRange: input.temporalDateRange,
    });
  }

  private keepPreparedOrder(contexts: RetrievedCandidate[], topK: number): RerankedCandidate[] {
    return contexts.slice(0, topK).map((context, index) => ({
      ...context,
      relevanceScore: context.similarity,
      rerankPosition: index,
    }));
  }
}

const temporalQueryModeOf = (input: CandidatePreparationStageResult): TemporalQueryMode | undefined =>
  input.temporalQueryMode ?? input.rewrittenQuery?.structuredResult?.temporalQueryMode;
