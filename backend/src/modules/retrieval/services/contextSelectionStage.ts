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
    const pool = input.scoredCandidates
      .filter((candidate) => !isFoundOnlyByVisitorQuestion(candidate))
      .slice(0, poolSize);
    // The closest hits of the visitor's own words come beside the pool, not out of it.
    const pooledChunkIds = new Set(pool.map((candidate) => candidate.chunkId));
    const besidePool = input.scoredCandidates.filter((candidate) =>
      isVisitorQuestionBest(candidate) && !pooledChunkIds.has(candidate.chunkId));
    const reranked = await this.rank(input, [...pool, ...besidePool], { keepPoolOrder: false });
    const temporalOrdering = this.orderForPrompt(input, reranked.contexts);
    return {
      rerankedContexts: reranked.contexts,
      rerankStatus: reranked.status,
      temporalOrdering,
      contexts: this.selectForPrompt(input, temporalOrdering.orderedContexts, { pooledChunkIds, topK: contextTopK }),
    };
  }

  // A lexical-preferred shape's term hits lead its order, and other documents' first passages
  // are taken before any second one, so the question's closest semantic matches could lose
  // their room. Their room is reserved first, out of the same token budget and document counts,
  // and the selected passages then keep the shape's order in the prompt.
  private selectForPrompt(
    input: CandidatePreparationStageResult,
    ordered: RerankedCandidate[],
    { pooledChunkIds, topK }: { pooledChunkIds: ReadonlySet<string>; topK: number },
  ): FinalPromptContext[] {
    const ranked = ordered.filter((context) => pooledChunkIds.has(context.chunkId));
    if (!prefersLexicalMatches(input.shapeSelection?.resolvedRun)) {
      const selected = this.promptContextSelectorService.select({ contexts: ranked, topK });
      return this.addVisitorQuestionBest(selected, { ordered, reserved: [], topK });
    }
    const reserved = semanticBestOf(ranked, RETRIEVAL_BEHAVIOR.hybrid.semanticBestKeptInAnswer);
    const selected = this.promptContextSelectorService.selectInStages([
      { contexts: reserved, until: Math.min(reserved.length, topK), fillPastDocumentCap: true },
      { contexts: ranked, until: topK, fillPastDocumentCap: true },
    ]);
    const place = placesOf(ordered);
    return this.addVisitorQuestionBest(selected, { ordered, reserved, topK })
      .sort((left, right) => place(left) - place(right))
      .map((context, promptPosition) => ({ ...context, promptPosition }));
  }

  // The closest hits of the visitor's own words go after the passages the turn's ranking
  // selected. When the prompt is full, the lowest-ranked of those that are not reserved make
  // room, so the ranking gives up its weakest passages and nothing else changes. They come back
  // when a hit is not taken after all, such as a copy of a passage already selected.
  private addVisitorQuestionBest(
    selected: FinalPromptContext[],
    options: { ordered: RerankedCandidate[]; reserved: RerankedCandidate[]; topK: number },
  ): FinalPromptContext[] {
    const selectedChunkIds = new Set(selected.map((context) => context.chunkId));
    const missing = options.ordered.filter((context) =>
      isVisitorQuestionBest(context) && !selectedChunkIds.has(context.chunkId));
    if (missing.length === 0) {
      return selected;
    }
    const place = placesOf(options.ordered);
    const reservedChunkIds = new Set(options.reserved.map((context) => context.chunkId));
    const givenUp = new Set(selected
      .filter((context) => !reservedChunkIds.has(context.chunkId) && !isVisitorQuestionBest(context))
      .sort((left, right) => place(right) - place(left))
      .slice(0, Math.max(0, selected.length + missing.length - options.topK)));
    // Selected again from the untrimmed passages, each kept one in a stage of its own: it keeps
    // its place, and a copy of a passage the prompt shortens is still recognised.
    const untrimmed = new Map(options.ordered.map((context) => [context.chunkId, context]));
    const untrimmedOf = (contexts: FinalPromptContext[]): RerankedCandidate[] =>
      contexts.map((context) => untrimmed.get(context.chunkId) ?? context);
    const kept = untrimmedOf(selected.filter((context) => !givenUp.has(context)));
    return this.promptContextSelectorService.selectInStages([
      ...kept.map((context, index) => ({ contexts: [context], until: index + 1, fillPastDocumentCap: true })),
      { contexts: missing, until: options.topK, fillPastDocumentCap: true },
      { contexts: untrimmedOf(selected), until: options.topK, fillPastDocumentCap: true },
    ]);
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

/** Each context's place in a ranked order. */
const placesOf = (ordered: RerankedCandidate[]): ((context: RerankedCandidate) => number) => {
  const places = new Map(ordered.map((context, index) => [context.chunkId, index]));
  return (context) => places.get(context.chunkId) ?? 0;
};

const temporalQueryModeOf = (input: CandidatePreparationStageResult): TemporalQueryMode | undefined =>
  input.temporalQueryMode ?? input.rewrittenQuery?.structuredResult?.temporalQueryMode;
