import { describe, expect, it, vi } from "vitest";

import { QueryRewriteService } from "../../src/modules/retrieval/services/queryRewriteService.js";
import { QueryInterpretationStageService } from "../../src/modules/retrieval/services/queryInterpretationStage.js";
import { CandidateRetrievalStageService } from "../../src/modules/retrieval/services/candidateRetrievalStage.js";
import { RetrievalContextStageService } from "../../src/modules/retrieval/services/retrievalContextStage.js";
import { ConversationContextService } from "../../src/modules/retrieval/services/conversationContextService.js";
import { RetrievalDiagnosticsStageService } from "../../src/modules/retrieval/services/retrievalDiagnosticsStage.js";
import { RetrievalExecutionTelemetryService } from "../../src/modules/retrieval/services/retrievalExecutionTelemetryService.js";
import { PromptAssemblyStageService } from "../../src/modules/retrieval/services/promptAssemblyStage.js";
import type { PromptBuilder } from "../../src/modules/retrieval/services/promptBuilder.js";
import { CandidatePreparationService } from "../../src/modules/retrieval/services/candidatePreparationService.js";
import { CandidatePreparationStageService } from "../../src/modules/retrieval/services/candidatePreparationStage.js";
import { MetadataRuleScoringService } from "../../src/modules/retrieval/services/metadataRuleScoringService.js";
import { ContextSelectionStageService } from "../../src/modules/retrieval/services/contextSelectionStage.js";
import { RerankService } from "../../src/modules/retrieval/services/rerankService.js";
import { PromptContextSelectorService } from "../../src/modules/retrieval/services/promptContextSelectorService.js";
import { selectRetrievalAnswerShape } from "../../src/modules/retrieval/services/retrievalShapeResolver.js";
import type { RetrievalQueryShape } from "../../src/modules/retrieval/domain/retrievalPipelineTypes.js";
import type { TemporalCandidateRetrievalPort } from "../../src/modules/retrieval/domain/temporal/temporalCandidateRetrieval.js";
import type { RetrievedChunk } from "../../src/modules/retrieval/domain/vectorSearch.js";
import { RETRIEVAL_BEHAVIOR } from "../../src/shared/domain/behaviorConfig.js";
import {
  buildCandidatePreparationTraceAttributes,
  buildCandidateRetrievalTraceAttributes,
  buildContextSelectionTraceAttributes,
  buildPromptAssemblyTraceAttributes,
  buildQueryInterpretationTraceAttributes,
  buildRetrievalPipelineTraceAttributes,
} from "../../src/modules/retrieval/services/retrievalPipelineStages.js";
import { hathaRajaYogaCandidates } from "../fixtures/retrievalSenseCorpus.js";
import { lexicalSearchStub } from "../support/lexicalSearchStub.js";

const embeddingSpace = { id: "space-active", dimensions: 3, distanceMetric: "cosine" as const };
const emptyChunkHydrator = { async hydrate() { return []; } };

const baseCandidateRetrievalInput = (documentScope?: string[]) => ({
  request: {
    workspaceId: "workspace-1",
    query: "tell me about yoga",
    history: [],
    ...(documentScope ? { documentScope } : {}),
  },
  settings: {
    workspaceId: "workspace-1",
        queryRewriteEnabled: false,
        temporalStructuredLookupEnabled: true,
        temporalBoostUpcomingEnabled: true,
        temporalDeterministicSortEnabled: true,
        semanticRewriteInstructions: "",
    lexicalRewriteInstructions: "",
    suggestedQuestionsEnabled: true,
    suggestedQuestionsCount: 3,
    rerankEnabled: false,
    vectorTopK: 20,
    similarityThreshold: 0.2,
    rerankTopK: 5,
    customInstruction: "",
    metadataRules: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  contextWindow: { selectedMessages: [], truncated: false, selectionReason: "full-history" },
  originalParsedQuery: { semanticQuery: "yoga", lexicalQuery: "yoga" },
  originalPreparedQuery: { semanticQuery: "yoga", lexicalQuery: "yoga" },
  rewrittenQuery: {
    originalQuery: "tell me about yoga",
    rewrittenQuery: "tell me about yoga",
    effectiveQuery: "tell me about yoga",
    semanticQuery: "yoga",
    lexicalQuery: "yoga",
    responseIntent: "retrieval" as const,
    rewriteApplied: false,
    retrievalEligible: true,
    status: "skipped" as const,
    confidence: 1,
  },
  responseIntent: "retrieval" as const,
  activeQuery: "tell me about yoga",
  activeParsedQuery: { semanticQuery: "yoga", lexicalQuery: "yoga" },
  activeSemanticQuery: "yoga",
  activeRetrievalSubqueries: [
    {
      id: "primary",
      label: "primary",
      semanticQuery: "yoga",
      lexicalQuery: "yoga",
    },
  ],
  triggerAnalysis: {
    status: "skipped_not_configured" as const,
    consideredRules: [],
    matchedRuleIds: [],
    unmatchedRuleIds: [],
    matchCount: 0,
    matcherVersion: "none",
  },
  promptHistory: [],
  promptHistoryReset: false,
  continuityDecision: "unchanged" as const,
  activeEmbedding: [],
  activeEmbeddingDurationMs: 0,
  originalContexts: [],
  rewrittenContexts: hathaRajaYogaCandidates().slice(0, 4),
  lexicalContexts: [],
  retrievalBranches: [],
  vectorFallbackApplied: false,
});

describe("retrieval pipeline stages", () => {
  it("uses a precomputed rewrite proposal without calling the rewrite gateway", async () => {
    const gateway = {
      rewrite: vi.fn(async () => {
        throw new Error("rewrite gateway should not be called");
      }),
    };
    const stage = new QueryInterpretationStageService(new QueryRewriteService(gateway));

    const result = await stage.execute({
      request: {
        workspaceId: "workspace-1",
        query: "tell me about it",
        history: [],
        precomputedRewriteProposal: {
          rewrittenQuery: "known topic details",
          semanticQuery: "known topic details",
          lexicalQuery: "known topic",
          queryShape: "general_grounding",
          temporalQueryMode: "none",
          retrievalSubqueries: [
            {
              id: "",
              label: "known topic",
              semanticQuery: "known topic details",
              lexicalQuery: "known topic",
            },
          ],
          turnKind: "referential_followup",
          proposedActiveSubject: "known topic",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.91,
        },
      },
      settings: {
        workspaceId: "workspace-1",
        queryRewriteEnabled: true,
        semanticRewriteInstructions: "",
        lexicalRewriteInstructions: "",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [
          {
            id: "m1",
            conversationId: "c1",
            workspaceId: "workspace-1",
            role: "user",
            content: "Tell me about known topic",
            createdAt: new Date(),
          },
        ],
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(gateway.rewrite).not.toHaveBeenCalled();
    expect(result.rewrittenQuery).toMatchObject({
      rewrittenQuery: "known topic details",
      semanticQuery: "known topic details",
      lexicalQuery: "known topic",
      status: "applied",
      retrievalEligible: true,
    });
  });

  it("assembles answer prompts with the detector response language from the request", () => {
    const calls: Array<Parameters<PromptBuilder["build"]>[0]> = [];
    const promptBuilder = {
      build(input: Parameters<PromptBuilder["build"]>[0]) {
        calls.push(input);
        return {
          systemPrompt: "system",
          prompt: "prompt",
          citations: [],
        };
      },
    } as unknown as PromptBuilder;
    const stage = new PromptAssemblyStageService(promptBuilder);

    const result = stage.execute({
      request: {
        workspaceId: "workspace-1",
        query: "What is meditation?",
        history: [],
        responseIdentity: null,
        responseLanguage: "English",
        responseBehavior: { citationDisplayEnabled: true },
        spokenReply: true,
      },
      settings: {
        workspaceId: "workspace-1",
        queryRewriteEnabled: true,
        semanticRewriteInstructions: "",
        lexicalRewriteInstructions: "",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      rewrittenQuery: {
        originalQuery: "What is meditation?",
        rewrittenQuery: "What is meditation?",
        effectiveQuery: "What is meditation?",
        semanticQuery: "What is meditation?",
        lexicalQuery: "What is meditation?",
        responseLanguagePolicy: "match_user_question",
        rewriteApplied: false,
        retrievalEligible: false,
        status: "skipped",
        confidence: 0,
        structuredResult: {
          rewrittenQuery: "What is meditation?",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.5,
          responseLanguage: "Italian",
        },
      },
      activeQuery: "What is meditation?",
      promptHistory: [],
      contexts: [],
    } as never);

    expect(calls[0]?.settings.responseLanguage).toBe("English");
    expect(calls[0]?.settings.responseLanguagePolicy).toBe("match_user_question");
    expect(calls[0]?.answerLayout).toBe("spoken");
    expect(result.answerLayout).toBe("spoken");
    expect(result.responseSettings.responseLanguagePolicy).toBe("match_user_question");
  });

  it("lays the answer out from the selected shape, the reader's channel, and for listening when the caller hears it", () => {
    const calls: Array<Parameters<PromptBuilder["build"]>[0]> = [];
    const promptBuilder = {
      build(input: Parameters<PromptBuilder["build"]>[0]) {
        calls.push(input);
        return { systemPrompt: "system", prompt: "prompt", citations: [] };
      },
    } as unknown as PromptBuilder;
    const stage = new PromptAssemblyStageService(promptBuilder);
    const query = "How do I fit the relay module on a retrofit?";
    const assemble = (queryShape: RetrievalQueryShape | undefined, spokenReply: boolean, markdownTables?: boolean) => {
      const rewrittenQuery = {
        originalQuery: query,
        rewrittenQuery: query,
        effectiveQuery: query,
        semanticQuery: query,
        lexicalQuery: query,
        responseLanguagePolicy: "match_user_question" as const,
        rewriteApplied: false,
        retrievalEligible: true,
        status: "skipped" as const,
        confidence: 1,
        ...(queryShape
          ? {
              structuredResult: {
                rewrittenQuery: query,
                queryShape,
                turnKind: "fresh_subject" as const,
                relatedEntities: [],
                unresolved: false,
                confidence: 1,
              },
            }
          : {}),
      };
      return stage.execute({
        request: {
          workspaceId: "workspace-1",
          query,
          history: [],
          responseIdentity: null,
          spokenReply,
          ...(markdownTables === undefined ? {} : { markdownTables }),
        },
        settings: { customInstruction: "", suggestedQuestionsEnabled: false, suggestedQuestionsCount: 0 },
        rewrittenQuery,
        ...(queryShape ? { shapeSelection: selectRetrievalAnswerShape({ query, rewrittenQuery }) } : {}),
        activeQuery: query,
        promptHistory: [],
        contexts: [],
      } as never);
    };

    expect(assemble("policy_answer", false).answerLayout).toBe("procedure");
    expect(calls.at(-1)?.answerLayout).toBe("procedure");
    expect(assemble("definition_lookup", false).answerLayout).toBe("written");
    expect(calls.at(-1)?.answerLayout).toBe("written");
    expect(assemble(undefined, false).answerLayout).toBe("written");
    expect(assemble("policy_answer", true).answerLayout).toBe("spoken");
    expect(calls.at(-1)?.answerLayout).toBe("spoken");
    // A channel that draws no tables gets a procedure's table rows as lines.
    expect(assemble("policy_answer", false, false).answerLayout).toBe("procedure_without_tables");
    expect(calls.at(-1)?.answerLayout).toBe("procedure_without_tables");
    expect(assemble("policy_answer", false, true).answerLayout).toBe("procedure");
    expect(buildPromptAssemblyTraceAttributes(assemble("policy_answer", false))).toMatchObject({
      "retrieval.assembly.answer_layout": "procedure",
    });
  });

  it("applies documentScope at candidate preparation before rerank inputs are built", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );

    const result = await stage.execute(baseCandidateRetrievalInput(["doc-raja"]));

    expect(result.normalizedCandidates.map((candidate) => candidate.documentId)).toEqual(["doc-raja", "doc-raja"]);
    expect(result.mergedCandidates.map((candidate) => candidate.documentId)).toEqual(["doc-raja", "doc-raja"]);
    expect(result.scoredCandidates.map((candidate) => candidate.documentId)).toEqual(["doc-raja", "doc-raja"]);
  });

  it("requests temporal candidates for event listing rewrites when structured lookup is enabled", async () => {
    const temporalCalls: Parameters<TemporalCandidateRetrievalPort["findInWindow"]>[0][] = [];
    const temporalCandidate = {
      chunkId: "future-retreat",
      documentId: "doc-future-retreat",
      title: "Future Retreat",
      content: "Future retreat happens tomorrow.",
      searchText: "Future Retreat Future retreat happens tomorrow.",
      similarity: 0.001,
      chunkIndex: 0,
      startOffset: 0,
      endOffset: 32,
      metadata: { dateFrom: "2026-07-03", dateTo: "2026-07-03" },
    };
    const stage = new CandidateRetrievalStageService(
      {
        async embedQueries() {
          return { space: embeddingSpace, vectors: [[0.1, 0.2]] };
        },
      },
      { async search() { return []; } },
      lexicalSearchStub({ async search() { return []; } }),
      emptyChunkHydrator,
      {
        async findInWindow(input) {
          temporalCalls.push(input);
          return [temporalCandidate];
        },
      },
      () => new Date("2026-07-02T12:00:00.000Z"),
    );

    const result = await stage.execute({
      ...baseCandidateRetrievalInput(),
      rewrittenQuery: {
        ...baseCandidateRetrievalInput().rewrittenQuery,
        structuredResult: {
          rewrittenQuery: "upcoming events",
          semanticQuery: "upcoming events",
          lexicalQuery: "events",
          queryShape: "event_date_lookup",
          temporalQueryMode: "listing",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      },
    });

    expect(temporalCalls).toEqual([
      {
        workspaceId: "workspace-1",
        window: { kind: "upcoming", today: "2026-07-02" },
        topK: 20,
        metadataFilter: undefined,
        sourceFilter: undefined,
      },
    ]);
    expect(result.temporalContexts).toEqual([temporalCandidate]);
    expect(result.temporalDateRange).toBeUndefined();
    expect(buildCandidateRetrievalTraceAttributes(result)).toMatchObject({
      "retrieval.temporal.mode": "listing",
      "retrieval.temporal.structured_lookup.enabled": true,
      "retrieval.candidates.temporal.count": 1,
    });
  });

  it("does not request temporal candidates when structured lookup is disabled", async () => {
    let temporalCalls = 0;
    const stage = new CandidateRetrievalStageService(
      {
        async embedQueries() {
          return { space: embeddingSpace, vectors: [[0.1, 0.2]] };
        },
      },
      { async search() { return []; } },
      lexicalSearchStub({ async search() { return []; } }),
      emptyChunkHydrator,
      {
        async findInWindow() {
          temporalCalls += 1;
          return [];
        },
      },
    );

    const result = await stage.execute({
      ...baseCandidateRetrievalInput(),
      settings: {
        ...baseCandidateRetrievalInput().settings,
        temporalStructuredLookupEnabled: false,
      },
      rewrittenQuery: {
        ...baseCandidateRetrievalInput().rewrittenQuery,
        structuredResult: {
          rewrittenQuery: "upcoming events",
          queryShape: "event_date_lookup",
          temporalQueryMode: "listing",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      },
    });

    expect(temporalCalls).toBe(0);
    expect(result.temporalContexts).toEqual([]);
    expect(buildCandidateRetrievalTraceAttributes(result)).toMatchObject({
      "retrieval.temporal.mode": "listing",
      "retrieval.temporal.structured_lookup.enabled": false,
      "retrieval.candidates.temporal.count": 0,
    });
  });

  describe("requested date range", () => {
    const week = { dateFrom: "2026-12-07", dateTo: "2026-12-13" };
    const temporalRewrite = (overrides: Record<string, unknown>) => ({
      ...baseCandidateRetrievalInput().rewrittenQuery,
      structuredResult: {
        rewrittenQuery: "events in the week of 7 December",
        semanticQuery: "events in the week of 7 December",
        lexicalQuery: "events December",
        queryShape: "event_date_lookup" as const,
        temporalQueryMode: "listing" as const,
        requestedDateRange: week,
        turnKind: "fresh_subject" as const,
        relatedEntities: [],
        unresolved: false,
        confidence: 0.9,
        ...overrides,
      },
    });
    const questionVector = [0.1, 0.2, 0.3];
    const recordingStage = () => {
      const calls: Parameters<TemporalCandidateRetrievalPort["findInWindow"]>[0][] = [];
      const stage = new CandidateRetrievalStageService(
        {
          async embedQueries() {
            return { space: embeddingSpace, vectors: [questionVector] };
          },
        },
        { async search() { return []; } },
        lexicalSearchStub({ async search() { return []; } }),
        emptyChunkHydrator,
        {
          async findInWindow(input) {
            calls.push(input);
            return [];
          },
        },
        () => new Date("2026-10-21T12:00:00.000Z"),
      );
      return { stage, calls };
    };

    it("looks up the events overlapping the range a question names, ranked by similarity to it, as deep as a busy week", async () => {
      const { stage, calls } = recordingStage();

      const result = await stage.execute({
        ...baseCandidateRetrievalInput(),
        rewrittenQuery: temporalRewrite({}),
      });

      expect(calls).toEqual([
        {
          workspaceId: "workspace-1",
          window: {
            kind: "requested_range",
            range: week,
            similarTo: { space: embeddingSpace, queryVector: questionVector },
          },
          topK: RETRIEVAL_BEHAVIOR.temporal.dateRangeLookupDepth,
          metadataFilter: undefined,
          sourceFilter: undefined,
        },
      ]);
      expect(result.temporalDateRange).toEqual(week);
      expect(result.temporalLookupRanking).toBe("similarity");
      expect(buildCandidateRetrievalTraceAttributes(result)).toMatchObject({
        "retrieval.temporal.mode": "listing",
        "retrieval.temporal.date_range.requested": true,
        "retrieval.temporal.date_range.days": 7,
        "retrieval.temporal.lookup_ranking": "similarity",
      });
    });

    it("fetches as deep as an operator-raised answer pool", async () => {
      const { stage, calls } = recordingStage();

      await stage.execute({
        ...baseCandidateRetrievalInput(),
        settings: { ...baseCandidateRetrievalInput().settings, rerankTopK: 45 },
        rewrittenQuery: temporalRewrite({}),
      });

      expect(calls[0]?.topK).toBe(45);
    });

    it.each([
      ["a topic question about an event's dates", { temporalQueryMode: "topic_refinement" }],
      ["a question with no temporal mode", { temporalQueryMode: "none" }],
      ["a question of another shape", { queryShape: "general_grounding", temporalQueryMode: "none" }],
    ])("runs the range lookup for %s", async (_label, overrides) => {
      const { stage, calls } = recordingStage();

      const result = await stage.execute({
        ...baseCandidateRetrievalInput(),
        rewrittenQuery: temporalRewrite(overrides),
      });

      expect(calls).toEqual([
        expect.objectContaining({
          window: expect.objectContaining({ kind: "requested_range", range: week }),
        }),
      ]);
      expect(result.temporalDateRange).toEqual(week);
    });

    it("orders the range lookup by date when the question has no embedding", async () => {
      const calls: Parameters<TemporalCandidateRetrievalPort["findInWindow"]>[0][] = [];
      const stage = new CandidateRetrievalStageService(
        { async embedQueries() { throw new Error("embedding provider down"); } },
        { async search() { return []; } },
        lexicalSearchStub({ async search() { return []; } }),
        emptyChunkHydrator,
        {
          async findInWindow(input) {
            calls.push(input);
            return [];
          },
        },
        () => new Date("2026-10-21T12:00:00.000Z"),
      );

      const result = await stage.execute({
        ...baseCandidateRetrievalInput(),
        rewrittenQuery: temporalRewrite({ temporalQueryMode: "topic_refinement" }),
      });

      expect(calls[0]?.window).toEqual({ kind: "requested_range", range: week });
      expect(result.temporalLookupRanking).toBe("date");
    });

    it("runs no range lookup when structured lookup is off, and keeps the range for ranking", async () => {
      const { stage, calls } = recordingStage();

      const result = await stage.execute({
        ...baseCandidateRetrievalInput(),
        settings: { ...baseCandidateRetrievalInput().settings, temporalStructuredLookupEnabled: false },
        rewrittenQuery: temporalRewrite({}),
      });

      expect(calls).toEqual([]);
      expect(result.temporalDateRange).toEqual(week);
      expect(result.temporalLookupRanking).toBeUndefined();
    });

    it.each(["too_long", "invalid"] as const)(
      "runs no upcoming fallback for a listing question whose range was dropped as %s",
      async (requestedDateRangeDropReason) => {
        const { stage, calls } = recordingStage();

        const result = await stage.execute({
          ...baseCandidateRetrievalInput(),
          rewrittenQuery: temporalRewrite({ requestedDateRange: undefined, requestedDateRangeDropReason }),
        });

        expect(calls).toEqual([]);
        expect(result.temporalQueryMode).toBe("none");
        expect(result.temporalLookupRanking).toBeUndefined();
      },
    );

    it("runs no lookup for a topic question that names no period", async () => {
      const { stage, calls } = recordingStage();

      await stage.execute({
        ...baseCandidateRetrievalInput(),
        rewrittenQuery: temporalRewrite({ temporalQueryMode: "topic_refinement", requestedDateRange: undefined }),
      });

      expect(calls).toEqual([]);
    });

    const course = (id: string, date: string, similarity: number): RetrievedChunk => ({
      chunkId: `chunk-${id}`,
      documentId: `doc-${id}`,
      title: `Course ${id}`,
      content: `Course ${id} meets on ${date}. Bring a mat and arrive ten minutes early.`,
      searchText: `Course ${id} ${date}`,
      similarity,
      chunkIndex: 0,
      startOffset: 0,
      endOffset: 80,
      metadata: { dateFrom: date, dateTo: date },
    });
    // Undated general context, like a venue or pricing page: the kind of passage the
    // range answer's reserved slots exist for. Named apart from `course` so a fixture's
    // name always says whether it carries a date.
    const generalContextPage = (id: string, similarity: number): RetrievedChunk => ({
      chunkId: `chunk-${id}`,
      documentId: `doc-${id}`,
      title: `Page ${id}`,
      content: `Page ${id}: arrive ten minutes early and bring a mat.`,
      searchText: `Page ${id}`,
      similarity,
      chunkIndex: 0,
      startOffset: 0,
      endOffset: 80,
    });

    // Runs a listing question for `range` through retrieval, preparation, and context
    // selection over `inRangeCount` courses in December plus 15 sooner November courses
    // (dated elsewhere, the "outside" group, unless `outsideCandidates` overrides it) that
    // the semantic search ranks above every December course.
    const answerContextsForRange = async (input: {
      range: { dateFrom: string; dateTo: string };
      inRangeCount: number;
      rewrite?: Record<string, unknown>;
      outsideCandidates?: RetrievedChunk[];
    }) => {
      const clock = () => new Date("2026-10-21T12:00:00.000Z");
      const rangeDays = Math.round(
        (Date.parse(`${input.range.dateTo}T00:00:00Z`) - Date.parse(`${input.range.dateFrom}T00:00:00Z`)) / 86_400_000,
      ) + 1;
      const firstDay = Number(input.range.dateFrom.slice(8, 10));
      const inRangeCourses = Array.from({ length: input.inRangeCount }, (_value, index) =>
        course(`december-${index + 1}`, `2026-12-${String(firstDay + (index % rangeDays)).padStart(2, "0")}`, 0));
      const outsideCandidates = input.outsideCandidates ?? Array.from({ length: 15 }, (_value, index) =>
        course(`november-${index + 1}`, `2026-11-${String(2 + index).padStart(2, "0")}`, 0.9 - index / 100));
      const dateOf = (chunk: RetrievedChunk) => String(chunk.metadata?.dateFrom);
      const temporal: TemporalCandidateRetrievalPort = {
        async findInWindow(lookup) {
          const window = lookup.window;
          return inRangeCourses
            .filter((chunk) => window.kind === "requested_range"
              ? dateOf(chunk) >= window.range.dateFrom && dateOf(chunk) <= window.range.dateTo
              : dateOf(chunk) >= window.today)
            .sort((left, right) => dateOf(left).localeCompare(dateOf(right)))
            .slice(0, lookup.topK);
        },
      };
      const retrieval = new CandidateRetrievalStageService(
        {
          async embedQueries() {
            return { space: embeddingSpace, vectors: [[0.1, 0.2]] };
          },
        },
        { async search() { return []; } },
        lexicalSearchStub({ async search() { return []; } }),
        { async hydrate() { return outsideCandidates; } },
        temporal,
        clock,
      );
      const preparation = new CandidatePreparationStageService(
        new CandidatePreparationService(),
        new MetadataRuleScoringService(),
        clock,
      );
      const selection = new ContextSelectionStageService(
        new RerankService(undefined, undefined, clock),
        new PromptContextSelectorService(),
        clock,
      );

      const retrieved = await retrieval.execute({
        ...baseCandidateRetrievalInput(),
        rewrittenQuery: temporalRewrite({ ...input.rewrite, requestedDateRange: input.range }),
      });
      const selected = await selection.execute(await preparation.execute(retrieved));
      return { contexts: selected.contexts, inRangeCourses };
    };

    it("brings every event of a busy requested week into the answer, and excludes the best matches outside it when none are undated", async () => {
      // The 15 November courses are dated elsewhere and nothing outside the week is undated,
      // so there is nothing legitimate for the reserve; it goes unfilled rather than taking
      // the best-matching wrong-period events.
      const { contexts, inRangeCourses } = await answerContextsForRange({ range: week, inRangeCount: 16 });

      expect(contexts).toHaveLength(16);
      expect(new Set(contexts.map((context) => context.documentId)))
        .toEqual(new Set(inRangeCourses.map((chunk) => chunk.documentId)));
      const dates = contexts.map((context) => String(context.metadata?.dateFrom));
      expect(dates).toEqual([...dates].sort());
      expect(contexts.some((context) => context.documentId.startsWith("doc-november-"))).toBe(false);
    });

    it("brings a busy requested week into the answer for a topic question too, with the best matches outside it", async () => {
      // Search ranks the November courses above every December course, so for a question about
      // a named topic they are its best matches, and the answer keeps their real dates.
      const { contexts, inRangeCourses } = await answerContextsForRange({
        range: week,
        inRangeCount: 16,
        rewrite: { temporalQueryMode: "topic_refinement" },
      });

      // Every week course, soonest first, then the reserved best matches from outside the week.
      const reserved = RETRIEVAL_BEHAVIOR.temporal.dateRangeReservedOutsidePassages;
      expect(contexts).toHaveLength(16 + reserved);
      const leading = contexts.slice(0, 16);
      expect(new Set(leading.map((context) => context.documentId)))
        .toEqual(new Set(inRangeCourses.map((chunk) => chunk.documentId)));
      const dates = leading.map((context) => String(context.metadata?.dateFrom));
      expect(dates).toEqual([...dates].sort());
      expect(contexts.slice(16).every((context) => context.documentId.startsWith("doc-november-"))).toBe(true);
    });

    it("brings a busy requested week into the answer for a question with no temporal label too, excluding the best matches outside it", async () => {
      const { contexts, inRangeCourses } = await answerContextsForRange({
        range: week,
        inRangeCount: 16,
        rewrite: { queryShape: "general_grounding", temporalQueryMode: "none" },
      });

      expect(contexts).toHaveLength(16);
      expect(new Set(contexts.map((context) => context.documentId)))
        .toEqual(new Set(inRangeCourses.map((chunk) => chunk.documentId)));
      const dates = contexts.map((context) => String(context.metadata?.dateFrom));
      expect(dates).toEqual([...dates].sort());
      expect(contexts.some((context) => context.documentId.startsWith("doc-november-"))).toBe(false);
    });

    it("fills a sparse day's answer with dated-elsewhere events from outside it, up to the ordinary passage count", async () => {
      // Nothing undated exists outside the day either, so the sparse-range fill reaches the
      // November courses — "nothing today; the next ones are..." — same as before this fix.
      const { contexts, inRangeCourses } = await answerContextsForRange({
        range: { dateFrom: "2026-12-07", dateTo: "2026-12-07" },
        inRangeCount: 2,
      });

      expect(contexts).toHaveLength(RETRIEVAL_BEHAVIOR.finalContextTopK);
      expect(contexts.slice(0, 2).map((context) => context.documentId))
        .toEqual(inRangeCourses.map((chunk) => chunk.documentId));
      expect(contexts.slice(2).every((context) => context.documentId.startsWith("doc-november-"))).toBe(true);
    });

    it("holds at most the date listing limit when a requested range has more events than fit, reclaiming the reserve when nothing outside it is undated", async () => {
      const { contexts } = await answerContextsForRange({
        range: { dateFrom: "2026-12-01", dateTo: "2026-12-31" },
        inRangeCount: 30,
      });

      // 30 December events are plenty to fill the listing limit on their own; with nothing
      // undated among the November courses outside the range, the range reclaims the reserve
      // too, same as when there is no outside candidate at all.
      const { dateRangeListingContextTopK } = RETRIEVAL_BEHAVIOR.temporal;
      expect(contexts).toHaveLength(dateRangeListingContextTopK);
      expect(contexts.every((context) => context.documentId.startsWith("doc-december-"))).toBe(true);
    });

    it("mixes a partial reserve with range reclaim when only some outside candidates are undated", async () => {
      const pages = [
        ...Array.from({ length: 2 }, (_value, index) => generalContextPage(`page-${index + 1}`, 0.6 - index / 100)),
        ...Array.from({ length: 10 }, (_value, index) => course(`november-${index + 1}`, "2026-11-20", 0.5 - index / 100)),
      ];
      const { contexts } = await answerContextsForRange({
        range: { dateFrom: "2026-12-01", dateTo: "2026-12-31" },
        inRangeCount: 30,
        outsideCandidates: pages,
      });

      const { dateRangeListingContextTopK } = RETRIEVAL_BEHAVIOR.temporal;
      expect(contexts).toHaveLength(dateRangeListingContextTopK);
      expect(contexts.filter((context) => context.documentId.startsWith("doc-page-"))).toHaveLength(2);
      expect(contexts.some((context) => context.documentId.startsWith("doc-november-"))).toBe(false);
    });

    it("keeps a passage dated in another period out of a busy week's reserve, even when it outranks the undated pages", async () => {
      // A digest for the adjacent week, dated entirely before the requested one, ranked
      // above the undated pages: its reserved slot goes to the week's own courses, and the
      // fourth page, ranked below the four best outside matches, stays out.
      const adjacentWeekDigest = course("adjacent-week-digest", "2026-11-30", 0.95);
      const pages = [adjacentWeekDigest, ...Array.from({ length: 4 }, (_value, index) =>
        generalContextPage(`page-${index + 1}`, 0.6 - index / 100))];
      const { contexts } = await answerContextsForRange({ range: week, inRangeCount: 16, outsideCandidates: pages });

      expect(contexts).toHaveLength(16 + 3);
      expect(contexts.some((context) => context.documentId === "doc-adjacent-week-digest")).toBe(false);
      expect(contexts.filter((context) => context.documentId.startsWith("doc-page-")).map((context) => context.documentId))
        .toEqual(["doc-page-1", "doc-page-2", "doc-page-3"]);
    });

  });

  it("keeps absent documentScope behavior identical", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );
    const input = baseCandidateRetrievalInput();

    const result = await stage.execute(input);

    expect(result.normalizedCandidates.map((candidate) => candidate.chunkId)).toEqual(
      hathaRajaYogaCandidates().slice(0, 4).map((candidate) => candidate.chunkId),
    );
    expect(result.mergedCandidates.map((candidate) => candidate.chunkId)).toEqual(
      hathaRajaYogaCandidates().slice(0, 4).map((candidate) => candidate.chunkId),
    );
  });

  it("builds privacy-safe bounded retrieval span attributes", () => {
    const request = {
      workspaceId: "workspace-1",
      query: "What is the admin password?",
      history: [
        {
          id: "message-1",
          conversationId: "conversation-1",
          workspaceId: "workspace-1",
          role: "user",
          content: "secret conversation text",
          createdAt: new Date(),
        },
      ],
      execution: {
        surface: "assistant",
        path: "assistant_retrieval",
        retrievalInvoked: true,
      },
      usageContext: {
        workspaceId: "workspace-1",
        requestId: "request-1",
        surface: "assistant",
        attemptKey: "attempt-1",
      },
    };
    const pipelineAttributes = buildRetrievalPipelineTraceAttributes(request);

    expect(pipelineAttributes).toMatchObject({
      "radioso.workspace_id": "workspace-1",
      "radioso.request_id": "request-1",
      "retrieval.execution.surface": "assistant",
      "retrieval.execution.path": "assistant_retrieval",
      "retrieval.history.count": 1,
    });
    expect(JSON.stringify(pipelineAttributes)).not.toContain("admin password");
    expect(JSON.stringify(pipelineAttributes)).not.toContain("secret conversation text");

    const interpretationResult = {
      request,
      rewrittenQuery: {
        status: "fallback",
        retrievalEligible: true,
        confidence: 0.62,
      },
      promptHistory: [{}, {}, {}],
      promptHistoryReset: false,
      triggerAnalysis: {
        status: "applied",
        consideredRules: new Array(1_500).fill({}),
        matchedRuleIds: new Array(1_500).fill("rule"),
        unmatchedRuleIds: [],
        matchCount: 1_500,
        matcherVersion: "test",
      },
    };
    expect(buildQueryInterpretationTraceAttributes(interpretationResult)).toMatchObject({
      "retrieval.rewrite.status": "fallback",
      "retrieval.query_history.count": 3,
      "retrieval.trigger.match_count": 1_000,
      "retrieval.trigger.considered_rule.count": 1_000,
    });

    const candidateRetrievalResult = {
      ...interpretationResult,
      originalContexts: new Array(1_500).fill({}),
      rewrittenContexts: [],
      lexicalContexts: [{}, { lexicalTermCoverage: "some_terms" as const }],
      retrievalBranches: [
        {},
        { lexicalSomeTermsPass: { outcome: "ran" as const, durationMs: 12 } },
        { lexicalSomeTermsPass: { outcome: "timed_out" as const, durationMs: 150 } },
        { lexicalSomeTermsPass: { outcome: "failed" as const, durationMs: 3 } },
        { lexicalSomeTermsPass: { outcome: "skipped" as const, reason: "connections_busy" as const, durationMs: 0 as const } },
      ],
      vectorFallbackApplied: false,
      activeRetrievalSubqueries: new Array(1_500).fill({}),
    };
    expect(buildCandidateRetrievalTraceAttributes(candidateRetrievalResult)).toMatchObject({
      "retrieval.candidates.semantic_original.count": 1_000,
      "retrieval.candidates.semantic_rewritten.count": 0,
      "retrieval.candidates.lexical.count": 2,
      "retrieval.candidates.lexical.some_terms.count": 1,
      "retrieval.lexical.some_terms_pass.ran.count": 1,
      "retrieval.lexical.some_terms_pass.timed_out.count": 1,
      "retrieval.lexical.some_terms_pass.failed.count": 1,
      "retrieval.lexical.some_terms_pass.connections_busy.count": 1,
      "retrieval.lexical.some_terms_pass.max_duration_ms": 150,
      "retrieval.branch.count": 5,
      "retrieval.subquery.count": 1_000,
    });

    const candidatePreparationResult = {
      ...candidateRetrievalResult,
      normalizedCandidates: new Array(4).fill({}),
      mergedCandidates: new Array(5).fill({}),
      scoredCandidates: new Array(6).fill({}),
      semanticBestLiftedCount: 2,
      appliedConstraints: new Array(7).fill({}),
      candidateFallbackApplied: true,
    };
    expect(buildCandidatePreparationTraceAttributes(candidatePreparationResult)).toMatchObject({
      "retrieval.candidates.normalized.count": 4,
      "retrieval.candidates.merged.count": 5,
      "retrieval.candidates.scored.count": 6,
      "retrieval.candidates.semantic_best_lifted.count": 2,
      "retrieval.constraint.count": 7,
      "retrieval.candidate_fallback.applied": true,
    });

    expect(buildContextSelectionTraceAttributes({
      ...candidatePreparationResult,
      rerankStatus: "skipped",
      rerankedContexts: new Array(2).fill({}),
      temporalDeterministicSortEnabled: true,
      temporalDeterministicSortApplied: true,
      temporalDeterministicSortDatedContextCount: 2,
      contexts: new Array(1).fill({}),
    })).toMatchObject({
      "retrieval.rerank.status": "skipped",
      "retrieval.candidates.reranked.count": 2,
      "retrieval.temporal.deterministic_sort.enabled": true,
      "retrieval.temporal.deterministic_sort.applied": true,
      "retrieval.temporal.deterministic_sort.dated_context.count": 2,
      "retrieval.context.final.count": 1,
    });
  });

  it("orders event date lookup contexts deterministically before prompt selection", async () => {
    const stage = new ContextSelectionStageService(
      new RerankService(undefined, undefined, () => new Date("2026-07-02T23:30:00.000Z")),
      new PromptContextSelectorService(10_000),
      () => new Date("2026-07-02T23:30:00.000Z"),
    );
    const scoredCandidates = [
      {
        chunkId: "undated-rank-1",
        documentId: "doc-undated",
        title: "Undated",
        content: "Undated event details.",
        similarity: 0.99,
        retrievalSources: ["semantic_original"],
        retrievalText: "Undated event details.",
        semanticScore: 0.99,
        lexicalScore: 0,
      },
      {
        chunkId: "august-rank-2",
        documentId: "doc-august",
        title: "August",
        content: "August event details.",
        similarity: 0.98,
        retrievalSources: ["semantic_original"],
        retrievalText: "August event details.",
        semanticScore: 0.98,
        lexicalScore: 0,
        metadata: { dateFrom: "2026-08-10", dateTo: "2026-08-10" },
      },
      {
        chunkId: "july-rank-3",
        documentId: "doc-july",
        title: "July",
        content: "July event details.",
        similarity: 0.97,
        retrievalSources: ["semantic_original"],
        retrievalText: "July event details.",
        semanticScore: 0.97,
        lexicalScore: 0,
        metadata: { dateFrom: "2026-07-03", dateTo: "2026-07-03" },
      },
    ];

    const result = await stage.execute({
      ...baseCandidateRetrievalInput(),
      settings: {
        ...baseCandidateRetrievalInput().settings,
        rerankEnabled: false,
        temporalDeterministicSortEnabled: true,
      },
      rewrittenQuery: {
        ...baseCandidateRetrievalInput().rewrittenQuery,
        structuredResult: {
          rewrittenQuery: "events by actuality",
          queryShape: "event_date_lookup",
          temporalQueryMode: "listing",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      },
      temporalQueryMode: "listing",
      scoredCandidates,
    } as never);

    expect(result.rerankedContexts.map((context) => context.chunkId)).toEqual([
      "undated-rank-1",
      "august-rank-2",
      "july-rank-3",
    ]);
    expect(result.contexts.map((context) => context.chunkId)).toEqual([
      "july-rank-3",
      "august-rank-2",
      "undated-rank-1",
    ]);
    expect(result).toMatchObject({
      temporalDeterministicSortEnabled: true,
      temporalDeterministicSortApplied: true,
      temporalDeterministicSortToday: "2026-07-02",
      temporalDeterministicSortDatedContextCount: 2,
    });

    const disabled = await stage.execute({
      ...baseCandidateRetrievalInput(),
      settings: {
        ...baseCandidateRetrievalInput().settings,
        rerankEnabled: false,
        temporalDeterministicSortEnabled: false,
      },
      rewrittenQuery: {
        ...baseCandidateRetrievalInput().rewrittenQuery,
        structuredResult: {
          rewrittenQuery: "events by actuality",
          queryShape: "event_date_lookup",
          temporalQueryMode: "listing",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      },
      temporalQueryMode: "listing",
      scoredCandidates,
    } as never);

    expect(disabled.contexts.map((context) => context.chunkId)).toEqual([
      "undated-rank-1",
      "august-rank-2",
      "july-rank-3",
    ]);
    expect(disabled.temporalDeterministicSortApplied).toBe(false);
  });

  it("keeps structured query literals during query interpretation", async () => {
    const stage = new QueryInterpretationStageService(new QueryRewriteService());

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "Find retreats in Estonia under 300 EUR",
        history: [],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: false,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(result.activeParsedQuery.semanticQuery).toBe("Find retreats in Estonia under 300 EUR");
    expect(result.activeParsedQuery.lexicalQuery).toBe("Find retreats in Estonia under 300 EUR");
    expect(result.activeQuery).toBe("Find retreats in Estonia under 300 EUR");
    expect(result.promptHistory).toEqual([]);
    expect(result.triggerAnalysis).toMatchObject({
      status: "skipped_not_configured",
      matchedRuleIds: [],
      matchCount: 0,
    });
  });

  it("propagates non-retrieval response intent and skips trigger analysis", async () => {
    const stage = new QueryInterpretationStageService(
      new QueryRewriteService({
        async rewrite() {
          return {
            rewrittenQuery: "Thanks again",
            semanticQuery: "Thanks again",
            lexicalQuery: "Thanks again",
            turnKind: "ambiguous",
            relatedEntities: [],
            unresolved: false,
            confidence: 0.94,
          };
        },
      }, {
        async analyze() {
          return {
            status: "applied" as const,
            consideredRules: [],
            matchedRuleIds: [],
            unmatchedRuleIds: [],
            matchCount: 0,
            matcherVersion: "should-not-run",
          };
        },
      }),
    );

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "Thanks again",
        history: [],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: true,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [
          {
            id: "events-only",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "event",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact when the user is asking about upcoming events.",
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(result.triggerAnalysis).toMatchObject({
      status: "applied",
      matcherVersion: "should-not-run",
      matchCount: 0,
    });
  });

  it("keeps intent routing active when query rewriting is disabled", async () => {
    let rewriteCalls = 0;
    const stage = new QueryInterpretationStageService(
      new QueryRewriteService({
        async rewrite() {
          rewriteCalls += 1;
          return {
            rewrittenQuery: "Thanks",
            semanticQuery: "Thanks",
            lexicalQuery: "Thanks",
            turnKind: "ambiguous",
            relatedEntities: [],
            unresolved: false,
            confidence: 0.94,
          };
        },
      }, {
        async analyze() {
          throw new Error("trigger analysis should not run for social-only turns");
        },
      }),
    );

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "Thanks",
        history: [],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: false,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [
          {
            id: "events-only",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "event",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact when the user is asking about upcoming events.",
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(rewriteCalls).toBe(0);
    expect(result.rewrittenQuery).toMatchObject({
      status: "skipped",
      rewriteApplied: false,
      retrievalEligible: false,
    });
    expect(result.activeQuery).toBe("Thanks");
    expect(result.triggerAnalysis).toMatchObject({
      status: "fallback",
      matcherVersion: "fallback",
      matchCount: 0,
    });
  });

  it("skips trigger matching when no triggerable rules are configured", async () => {
    let triggerCalls = 0;
    const stage = new QueryInterpretationStageService(
      new QueryRewriteService(undefined, {
        async analyze() {
          triggerCalls += 1;
          return {
            status: "applied",
            consideredRules: [],
            matchedRuleIds: [],
            unmatchedRuleIds: [],
            matchCount: 0,
            matcherVersion: "test",
          };
        },
      }),
    );

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "What is mononuclear disease?",
        history: [],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: false,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [
          {
            id: "always-on-language",
            field: "language",
            valueType: "string",
            operator: "equals",
            value: "en",
            effect: "boost",
            enabled: true,
            triggerMode: "always_on",
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(triggerCalls).toBe(0);
    expect(result.triggerAnalysis).toMatchObject({
      status: "skipped_not_configured",
      matchedRuleIds: [],
      unmatchedRuleIds: [],
      matchCount: 0,
    });
  });

  it("records matched triggerable rules during query interpretation", async () => {
    const stage = new QueryInterpretationStageService(
      new QueryRewriteService(undefined, {
        async analyze() {
          return {
            status: "applied",
            consideredRules: [
              {
                ruleId: "events-filter",
                matched: true,
                matchStrength: 0.93,
                reason: "The user is asking for an upcoming event.",
                triggerInstructionPreview: "Enact for upcoming events.",
              },
              {
                ruleId: "definitions-filter",
                matched: false,
                matchStrength: 0.08,
                reason: "The user is not asking for a definition-only answer.",
                triggerInstructionPreview: "Enact for pure definitions.",
              },
            ],
            matchedRuleIds: ["events-filter"],
            unmatchedRuleIds: ["definitions-filter"],
            matchCount: 1,
            matcherVersion: "test",
          };
        },
      }),
    );

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "When is the next conference?",
        history: [],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: false,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [
          {
            id: "events-filter",
            field: "dateFrom",
            valueType: "date",
            operator: "gte",
            value: "today()",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact for upcoming events.",
          },
          {
            id: "definitions-filter",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "glossary",
            effect: "boost",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact for pure definitions.",
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(result.triggerAnalysis).toMatchObject({
      status: "applied",
      matchedRuleIds: ["events-filter"],
      unmatchedRuleIds: ["definitions-filter"],
      matchCount: 1,
      matcherVersion: "test",
    });
  });

  it("suppresses low-confidence trigger matches from enactment", async () => {
    const stage = new QueryInterpretationStageService(
      new QueryRewriteService(undefined, {
        async analyze() {
          return {
            status: "applied",
            consideredRules: [
              {
                ruleId: "events-filter",
                matched: true,
                matchStrength: 0.42,
                reason: "The query loosely overlaps with upcoming events.",
                triggerInstructionPreview: "Enact for upcoming events.",
              },
            ],
            matchedRuleIds: ["events-filter"],
            unmatchedRuleIds: [],
            matchCount: 1,
            matcherVersion: "test",
          };
        },
      }),
    );

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "Tell me something interesting happening soon.",
        history: [],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: false,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [
          {
            id: "events-filter",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "event",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact for upcoming events.",
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(result.triggerAnalysis.matchedRuleIds).toEqual([]);
    expect(result.triggerAnalysis.unmatchedRuleIds).toEqual(["events-filter"]);
    expect(result.triggerAnalysis.matchCount).toBe(0);
    expect(result.triggerAnalysis.consideredRules[0]).toMatchObject({
      ruleId: "events-filter",
      matched: false,
      matchStrength: 0.42,
    });
    expect(result.triggerAnalysis.consideredRules[0]?.reason).toContain("below the enactment threshold");
  });

  it("supports multiple trigger rules crossing the enactment threshold", async () => {
    const stage = new QueryInterpretationStageService(
      new QueryRewriteService(undefined, {
        async analyze() {
          return {
            status: "applied",
            consideredRules: [
              {
                ruleId: "events-filter",
                matched: true,
                matchStrength: 0.94,
                reason: "The user is asking about an upcoming event.",
                triggerInstructionPreview: "Enact for upcoming events.",
              },
              {
                ruleId: "active-registration-filter",
                matched: true,
                matchStrength: 0.88,
                reason: "The question is also about currently open registration windows.",
                triggerInstructionPreview: "Enact for active registrations.",
              },
            ],
            matchedRuleIds: ["events-filter", "active-registration-filter"],
            unmatchedRuleIds: [],
            matchCount: 2,
            matcherVersion: "test",
          };
        },
      }),
    );

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "Which upcoming camps still have open registration?",
        history: [],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: false,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [
          {
            id: "events-filter",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "event",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact for upcoming events.",
          },
          {
            id: "active-registration-filter",
            field: "registrationStatus",
            valueType: "string",
            operator: "equals",
            value: "open",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact for active registrations.",
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(result.triggerAnalysis.matchedRuleIds).toEqual(["events-filter", "active-registration-filter"]);
    expect(result.triggerAnalysis.matchCount).toBe(2);
  });

  it("calls trigger analysis with the active query and no raw history context", async () => {
    let triggerAnalysisInput:
      | {
          query: string;
          activeQuery: string;
          contextMessages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
        }
      | undefined;

    const stage = new QueryInterpretationStageService(
      new QueryRewriteService(
        {
          async rewrite({ contextMessages }) {
            expect(contextMessages).toHaveLength(2);
            return {
              rewrittenQuery: "When is the conference in Riga?",
              semanticQuery: "When is the conference in Riga?",
              lexicalQuery: "conference Riga date",
              turnKind: "referential_followup",
              proposedActiveSubject: "conference in Riga",
              relatedEntities: ["conference"],
              unresolved: false,
              confidence: 0.93,
            };
          },
        },
        {
	          async analyze({ query, activeQuery, contextMessages }) {
	            const normalizedContextMessages: Array<{ role: "user" | "assistant"; content: string }> = contextMessages
	              .filter((message) => message.role === "user" || message.role === "assistant")
	              .map((message) => ({
	                role: message.role as "user" | "assistant",
	                content: message.content,
	              }));

	            triggerAnalysisInput = {
	              query,
	              activeQuery,
	              contextMessages: normalizedContextMessages,
	            };

            return {
              status: "applied",
              consideredRules: [
                {
                  ruleId: "events-filter",
                  matched: true,
                  matchStrength: 0.94,
                  reason: "The resolved follow-up is still asking about the conference schedule.",
                  triggerInstructionPreview: "Enact for upcoming events.",
                },
              ],
              matchedRuleIds: ["events-filter"],
              unmatchedRuleIds: [],
              matchCount: 1,
              matcherVersion: "test",
            };
          },
        },
      ),
    );

    const history = [
      {
        id: "u1",
        conversationId: "c1",
        workspaceId: "a1",
        role: "user" as const,
        content: "Tell me about the conference in Riga.",
        createdAt: new Date(),
      },
      {
        id: "a1",
        conversationId: "c1",
        workspaceId: "a1",
        role: "assistant" as const,
        content: "The conference in Riga is our annual event.",
        createdAt: new Date(),
      },
    ];

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "When is it?",
        history,
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: true,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [
          {
            id: "events-filter",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "event",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact for upcoming events.",
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: history,
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(result.activeQuery).toBe("When is the conference in Riga?");
    expect(triggerAnalysisInput).toEqual({
      query: "When is it?",
      activeQuery: "When is the conference in Riga?",
      contextMessages: [],
    });
    expect(result.triggerAnalysis.matchedRuleIds).toEqual(["events-filter"]);
  });

  it("keeps prompt history even when rewrite marks a fresh subject", async () => {
    const stage = new QueryInterpretationStageService(
      new QueryRewriteService({
        async rewrite() {
          return {
            rewrittenQuery: "Eestis hetkel kehtiv kaibemaksumaar (kaibemaks)",
            semanticQuery: "Eestis hetkel kehtiv kaibemaksumaar",
            lexicalQuery: "Eestis kehtiv km maar (kaibemaks)",
            turnKind: "fresh_subject",
            proposedActiveSubject: "kaibemaksumaar Eestis",
            relatedEntities: ["tulumaks"],
            unresolved: false,
            confidence: 0.74,
          };
        },
      }),
    );

    const history = [
      {
        id: "u1",
        conversationId: "c1",
        workspaceId: "a1",
        role: "user" as const,
        content: "Mis juhtub, kui ma ei maksa tulumaksu?",
        createdAt: new Date(),
      },
      {
        id: "a1",
        conversationId: "c1",
        workspaceId: "a1",
        role: "assistant" as const,
        content: "Tulumaksu vastus",
        createdAt: new Date(),
      },
    ];

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "mis on hetkel kehtiv kaibemaks?",
        history,
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: true,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: history,
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(result.activeQuery).toBe("Eestis hetkel kehtiv kaibemaksumaar");
    expect(result.activeQuery).toBe("Eestis hetkel kehtiv kaibemaksumaar");
    expect(result.activeParsedQuery.semanticQuery).toBe("Eestis hetkel kehtiv kaibemaksumaar");
    expect(result.activeParsedQuery.lexicalQuery).toBe("Eestis kehtiv km maar (kaibemaks)");
    expect(result.promptHistory).toEqual(history);
    expect(result.promptHistoryReset).toBe(false);
  });

  it("uses distinct semantic and lexical rewritten queries when both are provided", async () => {
    const stage = new QueryInterpretationStageService(
      new QueryRewriteService({
        async rewrite() {
          return {
            rewrittenQuery: "tulumaksuseadus 2015 paragraaf 4",
            semanticQuery: "tulumaksuseadus 2015 paragraaf 4",
            lexicalQuery: "tulumaksuseadus 2015 § 4",
            turnKind: "referential_followup",
            proposedActiveSubject: "tulumaksuseadus 2015",
            relatedEntities: [],
            unresolved: false,
            confidence: 0.91,
          };
        },
      }),
    );

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "tulumaksuseadus 2015 paragraaf 4",
        history: [       
          {
            id: "u1",
            conversationId: "c1",
            workspaceId: "a1",
            role: "user" as const,
            content: "räägi tulumaksuseadusest",
            createdAt: new Date(),
          },
        ],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: true,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer section symbols and citation notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [
          {
            id: "u1",
            conversationId: "c1",
            workspaceId: "a1",
            role: "user" as const,
            content: "räägi tulumaksuseadusest",
            createdAt: new Date(),
          },
        ],
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(result.activeQuery).toBe("tulumaksuseadus 2015 paragraaf 4");
    expect(result.activeSemanticQuery).toBe("tulumaksuseadus 2015 paragraaf 4");
    expect(result.activeParsedQuery.lexicalQuery).toBe("tulumaksuseadus 2015 § 4");
  });

  it("applies focused lexical rewrites for standalone searches without prior history", async () => {
    const stage = new QueryInterpretationStageService(
      new QueryRewriteService({
        async rewrite() {
          return {
            rewrittenQuery: "tulumaksuseadus paragrahv 4 osa 5",
            semanticQuery: "tulumaksuseadus paragrahv 4 osa 5",
            lexicalQuery: "tulumaksuseadus § 4 lg 5",
            turnKind: "fresh_subject",
            proposedActiveSubject: "tulumaksuseadus",
            relatedEntities: [],
            unresolved: false,
            confidence: 0.88,
          };
        },
      }),
    );

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "tulumaksuseadus paragrahv 4 osa 5",
        history: [],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: true,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer section symbols and legal citation notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "no-history",
      },
    });

    expect(result.rewrittenQuery.status).toBe("applied");
    expect(result.activeSemanticQuery).toBe("tulumaksuseadus paragrahv 4 osa 5");
    expect(result.activeParsedQuery.lexicalQuery).toBe("tulumaksuseadus § 4 lg 5");
    expect(result.promptHistory).toEqual([]);
  });

  it("keeps prompt history smaller than the rewrite context window", async () => {
    const stage = new QueryInterpretationStageService(new QueryRewriteService());
    const history = Array.from({ length: 10 }, (_, index) => ({
      id: `m${index + 1}`,
      conversationId: "c1",
      workspaceId: "a1",
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `turn-${index + 1}`,
      createdAt: new Date(),
    }));

    const result = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "tell me more",
        history,
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: false,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: history,
        truncated: false,
        selectionReason: "full-history",
      },
    });

    expect(result.promptHistory.map((message) => message.content)).toEqual(["turn-7", "turn-8", "turn-9", "turn-10"]);
  });

  it("keeps decomposed retrieval branches for history-free comparative turns", async () => {
    const interpretationStage = new QueryInterpretationStageService(
      new QueryRewriteService({
        async rewrite() {
          return {
            rewrittenQuery: "who is freya and tomas",
            semanticQuery: "who is freya and tomas",
            lexicalQuery: "who is freya and tomas",
            retrievalSubqueries: [
              {
                id: "",
                label: "Freya",
                semanticQuery: "who is freya",
                lexicalQuery: "freya",
              },
              {
                id: "",
                label: "Tomas",
                semanticQuery: "who is tomas",
                lexicalQuery: "tomas",
              },
            ],
            turnKind: "comparative",
            proposedActiveSubject: "Freya",
            relatedEntities: ["Tomas"],
            unresolved: false,
            confidence: 0.92,
          };
        },
      }),
    );

    const interpreted = await interpretationStage.execute({
      request: {
        workspaceId: "a1",
        query: "who is freya and tomas?",
        history: [],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: true,
        semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
        lexicalRewriteInstructions: "Prefer exact literals and names.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "no-history",
      },
    });

    expect(interpreted.activeRetrievalSubqueries).toHaveLength(2);
    expect(interpreted.activeRetrievalSubqueries.map((subquery) => subquery.label)).toEqual(["Freya", "Tomas"]);

    const vectorQueries: string[] = [];
    const lexicalQueries: string[] = [];
    const retrievalStage = new CandidateRetrievalStageService(
      {
        async embedQueries(input) {
          return {
            space: embeddingSpace,
            vectors: input.texts.map((_: string, index: number) => [index + 1]),
          };
        },
      },
      {
        async search(input) {
          vectorQueries.push(String(input.queryVector[0]));
          return [
            {
              chunkId: `semantic-${input.queryVector[0]}`,
              documentId: `doc-semantic-${input.queryVector[0]}`,
              embeddingSpaceId: input.space.id,
              version: "1",
              score: 0.9,
            },
          ];
        },
      },
      lexicalSearchStub({
        async search(input) {
          lexicalQueries.push(input.query);
          return [
            {
              chunkId: `lexical-${input.query}`,
              documentId: `doc-lexical-${input.query}`,
              title: input.query,
              content: "profile",
              similarity: 0.8,
            },
          ];
        },
      }),
      {
        async hydrate(input) {
          return input.candidates.map((candidate) => ({
            chunkId: candidate.chunkId,
            documentId: candidate.documentId ?? `doc-${candidate.chunkId}`,
            title: candidate.chunkId,
            content: "profile",
            similarity: candidate.score,
          }));
        },
      },
    );

    const retrieved = await retrievalStage.execute(interpreted);

    expect(vectorQueries).toEqual(["1", "2"]);
    expect(lexicalQueries).toEqual(["freya", "tomas"]);
    expect(retrieved.retrievalBranches).toHaveLength(2);
    expect(retrieved.retrievalBranches.map((branch) => branch.label)).toEqual(["Freya", "Tomas"]);
    expect(retrieved.originalContexts).toHaveLength(0);
    expect(retrieved.rewrittenContexts).toHaveLength(2);
    expect(retrieved.lexicalContexts).toHaveLength(2);
  });

  it("splits vector results between original and rewritten contexts", async () => {
    const contextStage = new RetrievalContextStageService(
      {
        getDefaults() {
          return {
            workspaceId: "a1",
            queryRewriteEnabled: true,
            semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
            lexicalRewriteInstructions: "Prefer exact notation.",
            suggestedQuestionsEnabled: true,
            suggestedQuestionsCount: 3,
            rerankEnabled: false,
            vectorTopK: 20,
            similarityThreshold: 0.2,
            rerankTopK: 5,
            customInstruction: "",
            metadataRules: [],
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        },
      },
      new ConversationContextService(),
    );
    const interpretationStage = new QueryInterpretationStageService(
      new QueryRewriteService({
        async rewrite() {
          return {
            rewrittenQuery: "summer retreat pricing",
            semanticQuery: "summer retreat pricing",
            lexicalQuery: "summer retreat price",
            turnKind: "referential_followup",
            proposedActiveSubject: "summer retreat",
            relatedEntities: [],
            unresolved: false,
            confidence: 0.9,
          };
        },
      }),
    );
    const retrievalStage = new CandidateRetrievalStageService(
      {
        async embedQueries() {
          return { space: embeddingSpace, vectors: [[1, 0, 0]] };
        },
      },
      {
        async search(input) {
          return [
            {
              chunkId: "c1",
              documentId: "d1",
              embeddingSpaceId: input.space.id,
              version: "1",
              score: 0.6,
            },
          ];
        },
      },
      lexicalSearchStub({
        async search() {
          return [];
        },
      }),
      {
        async hydrate(input) {
          return input.candidates.map((candidate) => ({
            chunkId: candidate.chunkId,
            documentId: candidate.documentId ?? `doc-${candidate.chunkId}`,
            title: "Summer Retreat",
            content: "Summer retreat in Estonia costs 290 EUR.",
            similarity: candidate.score,
          }));
        },
      },
    );

    const context = await contextStage.execute({
      workspaceId: "a1",
      query: "Is it under 300 EUR?",
      history: [
        {
          id: "1",
          conversationId: "c1",
          workspaceId: "a1",
          role: "user",
          content: "Tell me about the summer retreat",
          createdAt: new Date(),
        },
      ],
    });
    const interpretation = await interpretationStage.execute(context);
    const result = await retrievalStage.execute(interpretation);

    expect(result.originalContexts).toEqual([]);
    expect(result.rewrittenContexts).toHaveLength(1);
    // The visitor's own words are a search of their own, kept apart from the rewrite's.
    expect(result.visitorQuestionContexts?.map((context) => context.chunkId)).toEqual(["c1"]);
    expect(result.retrievalBranches.map((branch) => branch.source)).toEqual(["rewritten", "rewritten", "original"]);
    expect(result.lexicalContexts).toEqual([]);
    expect(result.activeQuery).toBe("summer retreat pricing");
    expect(result.activeParsedQuery.lexicalQuery).toBe("summer retreat price");
    expect(result.activeRetrievalSubqueries.map((subquery) => subquery.lexicalQuery)).toEqual([
      "summer retreat price",
      "summer retreat",
      "",
    ]);
  });

  it("reports rejected rewrites as having run in diagnostics", async () => {
    const stage = new RetrievalDiagnosticsStageService(new RetrievalExecutionTelemetryService());

    const diagnostics = await stage.execute({
      request: {
        workspaceId: "a1",
        query: "what about her later work?",
        history: [],
      },
      settings: {
        workspaceId: "a1",
        queryRewriteEnabled: true,
        semanticRewriteInstructions: "Keep meaning.",
        lexicalRewriteInstructions: "Prefer exact notation.",
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
        rerankEnabled: false,
        vectorTopK: 20,
        similarityThreshold: 0.2,
        rerankTopK: 5,
        customInstruction: "",
        metadataRules: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "full-history",
      },
      originalParsedQuery: {
        originalQuery: "what about her later work?",
        semanticQuery: "what about her later work?",
        lexicalQuery: "what about her later work?",
      },
      originalPreparedQuery: {
        originalQuery: "what about her later work?",
        semanticQuery: "what about her later work?",
        lexicalQuery: "what about her later work?",
      },
      rewrittenQuery: {
        originalQuery: "what about her later work?",
        rewrittenQuery: "What did Tomas publish later?",
        effectiveQuery: "what about her later work?",
        semanticQuery: "what about her later work?",
        lexicalQuery: "what about her later work?",
        rewriteApplied: false,
        retrievalEligible: false,
        status: "rejected",
        confidence: 0.9,
        rejectionReason: "rewrite_not_materially_different",
      },
      activeQuery: "what about her later work?",
      activeParsedQuery: {
        originalQuery: "what about her later work?",
        semanticQuery: "what about her later work?",
        lexicalQuery: "what about her later work?",
      },
      activeSemanticQuery: "what about her later work?",
      activeRetrievalSubqueries: [
        {
          id: "primary",
          label: "what about her later work?",
          semanticQuery: "what about her later work?",
          lexicalQuery: "what about her later work?",
        },
      ],
      triggerAnalysis: {
        status: "skipped_not_configured",
        consideredRules: [],
        matchedRuleIds: [],
        unmatchedRuleIds: [],
        matchCount: 0,
        matcherVersion: "test",
      },
      promptHistory: [],
      promptHistoryReset: false,
      continuityDecision: "rejected",
      activeEmbedding: [1, 0, 0],
      activeEmbeddingDurationMs: 0,
      originalContexts: [],
      rewrittenContexts: [],
      lexicalContexts: [],
      retrievalBranches: [],
      vectorFallbackApplied: false,
      normalizedCandidates: [],
      mergedCandidates: [],
      scoredCandidates: [],
      appliedConstraints: [],
      candidateFallbackApplied: false,
      triggerBackoff: {
        applied: false,
        relaxedRuleIds: [],
      },
      rerankedContexts: [],
      rerankStatus: "skipped",
      contexts: [],
      systemPrompt: "system prompt",
      prompt: "prompt",
      answerLayout: "written",
      citations: [],
      responseSettings: {
        citationDisplayEnabled: true,
        suggestedQuestionsEnabled: true,
        suggestedQuestionsCount: 3,
      },
    });

    expect(diagnostics.rewriteStatus).toBe("rejected");
    expect(diagnostics.rewriteRan).toBe(true);
  });
});
