import { describe, expect, it } from "vitest";

import { CandidatePreparationStageService } from "../../src/modules/retrieval/services/candidatePreparationStage.js";
import { CandidatePreparationService } from "../../src/modules/retrieval/services/candidatePreparationService.js";
import { MetadataRuleScoringService } from "../../src/modules/retrieval/services/metadataRuleScoringService.js";
import { selectRetrievalAnswerShape } from "../../src/modules/retrieval/services/retrievalShapeResolver.js";
import { RETRIEVAL_BEHAVIOR } from "../../src/shared/domain/behaviorConfig.js";
import type { CandidateRetrievalStageResult } from "../../src/modules/retrieval/services/retrievalPipelineStages.js";
import type { RetrievedChunk } from "../../src/modules/retrieval/public.js";
import type { RetrievalMetadataRule } from "../../src/modules/settings/contracts/retrieval.js";
import type { RetrievedCandidate } from "../../src/modules/retrieval/domain/retrievalPipelineTypes.js";
import { answerCandidatePoolSize } from "../../src/modules/retrieval/domain/answerCandidatePool.js";
import { ContextSelectionStageService } from "../../src/modules/retrieval/services/contextSelectionStage.js";
import { PromptContextSelectorService } from "../../src/modules/retrieval/services/promptContextSelectorService.js";
import { RerankService } from "../../src/modules/retrieval/services/rerankService.js";

const semanticChunk = (index: number, overrides: Partial<RetrievedChunk> = {}): RetrievedChunk => ({
  chunkId: `chunk-${index}`,
  documentId: `doc-${index}`,
  title: `Document ${index}`,
  content: `Document ${index} content`,
  searchText: `Document ${index} content`,
  similarity: 0.4 + index / 1000,
  chunkIndex: index,
  startOffset: 0,
  endOffset: 20,
  metadata: {},
  ...overrides,
});

const buildInput = (rewrittenContexts: RetrievedChunk[]): CandidateRetrievalStageResult => ({
  request: {
    workspaceId: "workspace-1",
    query: "when is the next family camp?",
    history: [],
  },
  settings: {
    workspaceId: "workspace-1",
    queryRewriteEnabled: true,
    temporalStructuredLookupEnabled: true,
    temporalBoostUpcomingEnabled: true,
    temporalDeterministicSortEnabled: true,
    semanticRewriteInstructions: "",
    lexicalRewriteInstructions: "",
    suggestedQuestionsEnabled: true,
    suggestedQuestionsCount: 3,
    rerankEnabled: false,
    vectorTopK: 60,
    similarityThreshold: 0.14,
    rerankTopK: 15,
    customInstruction: "",
    metadataRules: [
      {
        id: "future-date-boost",
        field: "dateFrom",
        valueType: "date",
        operator: "gt",
        value: "2026-01-01",
        effect: "boost",
        enabled: true,
        triggerMode: "always_on",
      },
    ],
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  },
  contextWindow: {
    selectedMessages: [],
    truncated: false,
    selectionReason: "no-history",
  },
  originalParsedQuery: {
    originalQuery: "when is the next family camp?",
    semanticQuery: "when is the next family camp?",
    lexicalQuery: "next family camp",
  },
  originalPreparedQuery: {
    originalQuery: "when is the next family camp?",
    semanticQuery: "when is the next family camp?",
    lexicalQuery: "next family camp",
  },
  rewrittenQuery: {
    originalQuery: "when is the next family camp?",
    rewrittenQuery: "when is the next family camp?",
    effectiveQuery: "when is the next family camp?",
    status: "applied",
    semanticQuery: "when is the next family camp?",
    lexicalQuery: "next family camp",
    responseLanguagePolicy: "match_user_question",
    retrievalSubqueries: [
      {
        id: "primary",
        label: "when is the next family camp?",
        semanticQuery: "when is the next family camp?",
        lexicalQuery: "next family camp",
        responseLanguagePolicy: "match_user_question",
      },
    ],
    rewriteApplied: true,
    retrievalEligible: true,
    confidence: 0.9,
  },
  activeQuery: "when is the next family camp?",
  activeParsedQuery: {
    originalQuery: "when is the next family camp?",
    semanticQuery: "when is the next family camp?",
    lexicalQuery: "next family camp",
  },
  activeSemanticQuery: "when is the next family camp?",
  activeRetrievalSubqueries: [
    {
      id: "primary",
      label: "when is the next family camp?",
      semanticQuery: "when is the next family camp?",
      lexicalQuery: "next family camp",
      responseLanguagePolicy: "match_user_question",
    },
  ],
  triggerAnalysis: {
    status: "skipped_not_configured",
    consideredRules: [],
    matchedRuleIds: [],
    unmatchedRuleIds: [],
    matchCount: 0,
    matcherVersion: "none",
  },
  promptHistory: [],
  promptHistoryReset: false,
  continuityDecision: "unresolved",
  activeEmbedding: [0.1, 0.2],
  activeEmbeddingDurationMs: 10,
  originalContexts: [],
  rewrittenContexts,
  lexicalContexts: [],
  temporalContexts: [],
  temporalQueryMode: "none",
  temporalStructuredLookupEnabled: true,
  retrievalBranches: [],
  vectorFallbackApplied: false,
});

describe("candidate preparation stage", () => {
  it("applies metadata boosts before capping merged candidates", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );

    const candidateCount = RETRIEVAL_BEHAVIOR.hybrid.mergedCandidateCap + 1;
    const rewrittenContexts = Array.from({ length: candidateCount }, (_, index) =>
      semanticChunk(index, {
        similarity: 0.9 - index / 1000,
      }),
    );

    const boostedCandidate = semanticChunk(candidateCount + 10, {
      chunkId: "future-family-camp",
      documentId: "future-family-camp-doc",
      title: "International Valmora Family Camp",
      content: "Family camp in July 2026",
      searchText: "Family camp in July 2026",
      similarity: 0.75,
      metadata: {
        dateFrom: "2026-07-05",
      },
    });

    rewrittenContexts[RETRIEVAL_BEHAVIOR.hybrid.mergedCandidateCap] = boostedCandidate;

    const result = await stage.execute(buildInput(rewrittenContexts));

    expect(result.normalizedCandidates).toHaveLength(candidateCount);
    expect(result.scoredCandidates).toHaveLength(RETRIEVAL_BEHAVIOR.hybrid.mergedCandidateCap);
    expect(result.scoredCandidates.some((candidate) => candidate.chunkId === "future-family-camp")).toBe(true);
    expect(result.mergedCandidates.some((candidate) => candidate.chunkId === "future-family-camp")).toBe(true);
    expect(result.appliedConstraints).toContainEqual({
      signalKey: "metadata.dateFrom",
      mode: "boost_only",
      outcome: "applied",
      summary: "dateFrom > 2026-01-01",
    });
  });

  it("applies lexical-preferred resolved shape clauses before capping candidates", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );
    const candidateCount = RETRIEVAL_BEHAVIOR.hybrid.mergedCandidateCap + 1;
    const rewrittenContexts = Array.from({ length: candidateCount }, (_, index) =>
      semanticChunk(index, {
        similarity: 0.99 - index / 1000,
      }),
    );
    const lexicalCandidate = semanticChunk(999, {
      chunkId: "lexical-definition",
      documentId: "lexical-definition-doc",
      title: "BM25",
      content: "BM25 definition content",
      searchText: "BM25 definition content",
      similarity: 0.2,
    });

    const result = await stage.execute({
      ...buildInput(rewrittenContexts),
      rewrittenQuery: {
        ...buildInput([]).rewrittenQuery,
        structuredResult: {
          rewrittenQuery: "BM25",
          queryShape: "definition_lookup",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      },
      shapeSelection: selectRetrievalAnswerShape({
        query: "BM25",
        rewrittenQuery: {
          ...buildInput([]).rewrittenQuery,
          structuredResult: {
            rewrittenQuery: "BM25",
            queryShape: "definition_lookup",
            turnKind: "fresh_subject",
            relatedEntities: [],
            unresolved: false,
            confidence: 0.9,
          },
        },
      }),
      lexicalContexts: [lexicalCandidate],
    });

    expect(result.scoredCandidates[0]?.chunkId).toBe("lexical-definition");
    expect(result.scoredCandidates.some((candidate) => candidate.chunkId === "lexical-definition")).toBe(true);
  });

  it("applies built-in upcoming event boost only for temporal event lookups when enabled", async () => {
    // Fixed clock: the fixture event date must stay "upcoming" regardless of
    // when the suite runs.
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
      () => new Date("2026-07-01T12:00:00.000Z"),
    );
    const datedCandidate = semanticChunk(1, {
      chunkId: "future-event",
      similarity: 0.4,
      metadata: { dateFrom: "2026-07-03" },
    });

    const boosted = await stage.execute({
      ...buildInput([datedCandidate]),
      settings: {
        ...buildInput([]).settings,
        metadataRules: [],
        temporalBoostUpcomingEnabled: true,
      },
      rewrittenQuery: {
        ...buildInput([]).rewrittenQuery,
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
      temporalQueryMode: "listing",
    });

    const unboosted = await stage.execute({
      ...buildInput([datedCandidate]),
      settings: {
        ...buildInput([]).settings,
        metadataRules: [],
        temporalBoostUpcomingEnabled: false,
      },
      rewrittenQuery: boosted.rewrittenQuery,
      temporalQueryMode: "listing",
    });

    expect(boosted.scoredCandidates[0]?.attributeMatchScore).toBeGreaterThan(0);
    expect(boosted.scoredCandidates[0]?.similarity).toBeGreaterThan(unboosted.scoredCandidates[0]?.similarity ?? 0);
    expect(boosted.scoredCandidates[0]?.similarity).toBeLessThanOrEqual(1);
    expect(boosted.scoredCandidates[0]?.fusedScore).toBe(boosted.scoredCandidates[0]?.similarity);
    expect(unboosted.scoredCandidates[0]?.attributeMatchScore).toBe(0);
  });

  it("boosts the events in a requested range instead of every upcoming event, whatever the temporal mode", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
      () => new Date("2026-10-21T12:00:00.000Z"),
    );
    const inRange = semanticChunk(1, {
      chunkId: "december-retreat",
      similarity: 0.4,
      metadata: { dateFrom: "2026-12-08", dateTo: "2026-12-10" },
    });
    const soonerUpcoming = semanticChunk(2, {
      chunkId: "november-class",
      similarity: 0.4,
      metadata: { dateFrom: "2026-11-04", dateTo: "2026-11-04" },
    });

    const result = await stage.execute({
      ...buildInput([inRange, soonerUpcoming]),
      settings: {
        ...buildInput([]).settings,
        metadataRules: [],
        temporalBoostUpcomingEnabled: true,
      },
      temporalQueryMode: "none",
      temporalDateRange: { dateFrom: "2026-12-07", dateTo: "2026-12-13" },
    });

    const scoreOf = (chunkId: string) =>
      result.scoredCandidates.find((candidate) => candidate.chunkId === chunkId)?.attributeMatchScore;
    expect(scoreOf("december-retreat")).toBeGreaterThan(0);
    expect(scoreOf("november-class")).toBe(0);
  });

  it("enacts only matched trigger rules and records backoff for empty hard filters", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );

    const result = await stage.execute({
      ...buildInput([
        semanticChunk(1, {
          metadata: {
            language: "en",
            dateFrom: "2026-06-20",
          },
        }),
      ]),
      settings: {
        ...buildInput([]).settings,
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
          {
            id: "matched-events",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "event",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact when the user asks about upcoming events.",
          },
          {
            id: "unmatched-definitions",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "glossary",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact for pure definitions.",
          },
        ],
      },
      triggerAnalysis: {
        status: "applied",
        consideredRules: [
          {
            ruleId: "matched-events",
            matched: true,
            matchStrength: 0.94,
            reason: "The question is clearly asking about upcoming events.",
            triggerInstructionPreview: "Enact when the user asks about upcoming events.",
          },
          {
            ruleId: "unmatched-definitions",
            matched: false,
            matchStrength: 0.03,
            reason: "The question is not definition-seeking.",
            triggerInstructionPreview: "Enact for pure definitions.",
          },
        ],
        matchedRuleIds: ["matched-events"],
        unmatchedRuleIds: ["unmatched-definitions"],
        matchCount: 1,
        matcherVersion: "test",
      },
    });

    expect(result.appliedConstraints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ signalKey: "metadata.language", mode: "boost_only" }),
        expect.objectContaining({ signalKey: "metadata.category", mode: "hard_filter" }),
      ]),
    );
    expect(result.appliedConstraints).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ summary: "category equals glossary" })]),
    );
    expect(result.triggerBackoff).toMatchObject({
      applied: true,
      reason: "empty_filtered_candidates",
      relaxedRuleIds: ["matched-events"],
    });
    expect(result.appliedConstraints).toContainEqual({
      signalKey: "metadata.category",
      mode: "hard_filter",
      outcome: "relaxed",
      summary: "category equals event",
    });
    expect(result.appliedConstraints).not.toContainEqual({
      signalKey: "metadata.category",
      mode: "hard_filter",
      outcome: "applied",
      summary: "category equals event",
    });
    expect(result.scoredCandidates).toHaveLength(1);
  });

  it("backs off trigger hard filters when they leave only weak support", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );

    const result = await stage.execute({
      ...buildInput([
        semanticChunk(1, {
          metadata: {
            category: "event",
            language: "en",
          },
        }),
        semanticChunk(2, {
          metadata: {
            category: "glossary",
            language: "en",
          },
        }),
        semanticChunk(3, {
          metadata: {
            category: "glossary",
            language: "en",
          },
        }),
        semanticChunk(4, {
          metadata: {
            category: "glossary",
            language: "en",
          },
        }),
      ]),
      settings: {
        ...buildInput([]).settings,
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
          {
            id: "matched-events",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "event",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact when the user asks about upcoming events.",
          },
        ],
      },
      triggerAnalysis: {
        status: "applied",
        consideredRules: [
          {
            ruleId: "matched-events",
            matched: true,
            matchStrength: 0.94,
            reason: "The question is clearly asking about upcoming events.",
            triggerInstructionPreview: "Enact when the user asks about upcoming events.",
          },
        ],
        matchedRuleIds: ["matched-events"],
        unmatchedRuleIds: [],
        matchCount: 1,
        matcherVersion: "test",
      },
    });

    expect(result.triggerBackoff).toMatchObject({
      applied: true,
      reason: "weak_filtered_support",
      relaxedRuleIds: ["matched-events"],
      restoredCandidateCount: 4,
    });
    expect(result.appliedConstraints).toContainEqual({
      signalKey: "metadata.category",
      mode: "hard_filter",
      outcome: "relaxed",
      summary: "category equals event",
    });
    expect(result.appliedConstraints).not.toContainEqual({
      signalKey: "metadata.category",
      mode: "hard_filter",
      outcome: "applied",
      summary: "category equals event",
    });
    expect(result.scoredCandidates).toHaveLength(4);
  });

  it("relaxes only the weakest trigger hard filters needed to restore support", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );

    const result = await stage.execute({
      ...buildInput([
        semanticChunk(1, {
          metadata: {
            category: "event",
            registrationStatus: "open",
            language: "en",
          },
        }),
        semanticChunk(2, {
          metadata: {
            category: "event",
            registrationStatus: "closed",
            language: "en",
          },
        }),
        semanticChunk(3, {
          metadata: {
            category: "event",
            registrationStatus: "closed",
            language: "en",
          },
        }),
        semanticChunk(4, {
          metadata: {
            category: "event",
            registrationStatus: "closed",
            language: "en",
          },
        }),
      ]),
      settings: {
        ...buildInput([]).settings,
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
          {
            id: "events-only",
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
            id: "open-registration-only",
            field: "registrationStatus",
            valueType: "string",
            operator: "equals",
            value: "open",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact for open registration windows.",
          },
        ],
      },
      triggerAnalysis: {
        status: "applied",
        consideredRules: [
          {
            ruleId: "events-only",
            matched: true,
            matchStrength: 0.97,
            reason: "The user is clearly asking about an event.",
            triggerInstructionPreview: "Enact for upcoming events.",
          },
          {
            ruleId: "open-registration-only",
            matched: true,
            matchStrength: 0.86,
            reason: "The query may also care about open registration.",
            triggerInstructionPreview: "Enact for open registration windows.",
          },
        ],
        matchedRuleIds: ["events-only", "open-registration-only"],
        unmatchedRuleIds: [],
        matchCount: 2,
        matcherVersion: "test",
      },
    });

    expect(result.triggerBackoff).toMatchObject({
      applied: true,
      reason: "weak_filtered_support",
      relaxedRuleIds: ["open-registration-only"],
      restoredCandidateCount: 4,
    });
    expect(result.appliedConstraints).toContainEqual({
      signalKey: "metadata.category",
      mode: "hard_filter",
      outcome: "applied",
      summary: "category equals event",
    });
    expect(result.appliedConstraints).toContainEqual({
      signalKey: "metadata.registrationStatus",
      mode: "hard_filter",
      outcome: "relaxed",
      summary: "registrationStatus equals open",
    });
    expect(result.appliedConstraints).not.toContainEqual({
      signalKey: "metadata.category",
      mode: "hard_filter",
      outcome: "relaxed",
      summary: "category equals event",
    });
    expect(result.scoredCandidates).toHaveLength(4);
  });

  it("does not treat an all-junk lexical pool as useful hard-filter backoff support", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );
    const lexicalContexts = Array.from({ length: 4 }, (_, index) =>
      semanticChunk(index, {
        similarity: 1 - index / 10,
        lexicalRankScore: 0.001 - index / 10_000,
        metadata: { category: index === 0 ? "event" : "article" },
      }),
    );

    const result = await stage.execute({
      ...buildInput([]),
      lexicalContexts,
      settings: {
        ...buildInput([]).settings,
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
            triggerInstruction: "Enact for event requests.",
          },
        ],
      },
      triggerAnalysis: {
        status: "applied",
        consideredRules: [
          {
            ruleId: "events-only",
            matched: true,
            matchStrength: 0.95,
            reason: "The question asks about events.",
            triggerInstructionPreview: "Enact for event requests.",
          },
        ],
        matchedRuleIds: ["events-only"],
        unmatchedRuleIds: [],
        matchCount: 1,
        matcherVersion: "test",
      },
    });

    expect(result.triggerBackoff).toEqual({
      applied: false,
      reason: undefined,
      relaxedRuleIds: [],
      restoredCandidateCount: undefined,
    });
    expect(result.scoredCandidates).toHaveLength(1);
  });

  it("does not relax trigger hard filters when an always-on filter is the bottleneck", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );

    const result = await stage.execute({
      ...buildInput([
        semanticChunk(1, {
          metadata: {
            category: "event",
            language: "en",
          },
        }),
        semanticChunk(2, {
          metadata: {
            category: "event",
            language: "et",
          },
        }),
        semanticChunk(3, {
          metadata: {
            category: "event",
            language: "lv",
          },
        }),
        semanticChunk(4, {
          metadata: {
            category: "event",
            language: "de",
          },
        }),
      ]),
      settings: {
        ...buildInput([]).settings,
        metadataRules: [
          {
            id: "always-on-language",
            field: "language",
            valueType: "string",
            operator: "equals",
            value: "en",
            effect: "filter",
            enabled: true,
            triggerMode: "always_on",
          },
          {
            id: "events-only",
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
      },
      triggerAnalysis: {
        status: "applied",
        consideredRules: [
          {
            ruleId: "events-only",
            matched: true,
            matchStrength: 0.97,
            reason: "The user is clearly asking about an event.",
            triggerInstructionPreview: "Enact for upcoming events.",
          },
        ],
        matchedRuleIds: ["events-only"],
        unmatchedRuleIds: [],
        matchCount: 1,
        matcherVersion: "test",
      },
    });

    expect(result.triggerBackoff).toEqual({
      applied: false,
      reason: undefined,
      relaxedRuleIds: [],
      restoredCandidateCount: undefined,
    });
    expect(result.appliedConstraints).toContainEqual({
      signalKey: "metadata.language",
      mode: "hard_filter",
      outcome: "applied",
      summary: "language equals en",
    });
    expect(result.appliedConstraints).toContainEqual({
      signalKey: "metadata.category",
      mode: "hard_filter",
      outcome: "applied",
      summary: "category equals event",
    });
    expect(result.appliedConstraints).not.toContainEqual({
      signalKey: "metadata.category",
      mode: "hard_filter",
      outcome: "relaxed",
      summary: "category equals event",
    });
    expect(result.scoredCandidates).toHaveLength(1);
  });

  it("does not boost a candidate whose date is not a calendar date", async () => {
    const stage = new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
      () => new Date("2026-10-21T12:00:00.000Z"),
    );

    const result = await stage.execute({
      ...buildInput([semanticChunk(1, { chunkId: "bad-date", metadata: { dateFrom: "2026-13-40" } })]),
      settings: { ...buildInput([]).settings, metadataRules: [] },
      temporalQueryMode: "listing",
    });

    expect(result.scoredCandidates[0]?.attributeMatchScore).toBe(0);
  });

  describe("temporal candidates", () => {
    const italianOnlyRule = {
      id: "italian-only",
      field: "language",
      valueType: "string" as const,
      operator: "equals" as const,
      value: "it",
      effect: "filter" as const,
      enabled: true,
      triggerMode: "match_turn" as const,
      triggerInstruction: "Enact when the visitor writes in Italian.",
    };
    const italianTurn = (input: ReturnType<typeof buildInput>): ReturnType<typeof buildInput> => ({
      ...input,
      settings: { ...input.settings, metadataRules: [italianOnlyRule] },
      triggerAnalysis: {
        status: "applied",
        consideredRules: [{
          ruleId: "italian-only",
          matched: true,
          matchStrength: 0.95,
          reason: "The visitor writes in Italian.",
          triggerInstructionPreview: "Enact when the visitor writes in Italian.",
        }],
        matchedRuleIds: ["italian-only"],
        unmatchedRuleIds: [],
        matchCount: 1,
        matcherVersion: "test",
      },
    });
    const dated = (id: string, language: string): RetrievedChunk =>
      semanticChunk(0, {
        chunkId: id,
        documentId: `doc-${id}`,
        metadata: { dateFrom: "2026-12-09", dateTo: "2026-12-09", language },
      });
    const stage = () => new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
      () => new Date("2026-10-21T12:00:00.000Z"),
    );

    it("keeps a requested range's candidates apart from the ranked list, through the turn's filter rules", async () => {
      const italianSemantic = [1, 2, 3, 4].map((index) =>
        semanticChunk(index, { metadata: { language: "it" }, similarity: 0.8 }));

      const result = await stage().execute({
        ...italianTurn(buildInput(italianSemantic)),
        temporalQueryMode: "topic_refinement",
        temporalDateRange: { dateFrom: "2026-12-07", dateTo: "2026-12-13" },
        temporalLookupRanking: "similarity",
        temporalContexts: [dated("range-en", "en"), dated("range-it", "it")],
      });

      expect(result.rangeCandidates?.map((candidate) => candidate.chunkId)).toEqual(["range-it"]);
      expect(result.scoredCandidates.map((candidate) => candidate.chunkId)).not.toContain("range-it");
    });

    it("keeps temporal candidates inside the request's document scope", async () => {
      const base = buildInput([semanticChunk(1), semanticChunk(2)]);
      const scoped = { ...base, request: { ...base.request, documentScope: ["doc-1", "doc-range-in-scope"] } };

      const range = await stage().execute({
        ...scoped,
        temporalQueryMode: "none",
        temporalDateRange: { dateFrom: "2026-12-07", dateTo: "2026-12-13" },
        temporalLookupRanking: "date",
        temporalContexts: [dated("range-in-scope", "it"), dated("range-out-of-scope", "it")],
      });
      const upcoming = await stage().execute({
        ...scoped,
        temporalQueryMode: "listing",
        temporalContexts: [dated("range-in-scope", "it"), dated("range-out-of-scope", "it")],
      });

      expect(range.rangeCandidates?.map((candidate) => candidate.chunkId)).toEqual(["range-in-scope"]);
      expect(upcoming.scoredCandidates.map((candidate) => candidate.chunkId)).not.toContain("range-out-of-scope");
      expect(upcoming.scoredCandidates.map((candidate) => candidate.chunkId)).toContain("range-in-scope");
    });
  });
  // #1576: a lexical hit holding only part of the query corroborates other evidence.
  describe("some-terms lexical matches", () => {
    const stage = () => new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );
    const someTermsChunk = (id: string): RetrievedChunk => semanticChunk(0, {
      chunkId: id,
      documentId: `doc-${id}`,
      similarity: 0.8,
      lexicalRankScore: 0.6,
      lexicalTermCoverage: "some_terms",
    });
    const definitionLookup = (input: CandidateRetrievalStageResult): CandidateRetrievalStageResult => {
      const rewrittenQuery = {
        ...input.rewrittenQuery,
        structuredResult: {
          rewrittenQuery: "BM25",
          queryShape: "definition_lookup" as const,
          turnKind: "fresh_subject" as const,
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      };
      return {
        ...input,
        rewrittenQuery,
        shapeSelection: selectRetrievalAnswerShape({ query: "BM25", rewrittenQuery }),
      };
    };

    it("do not make a turn with no other evidence look answerable", async () => {
      const result = await stage().execute({
        ...buildInput([]),
        lexicalContexts: [someTermsChunk("partial-1"), someTermsChunk("partial-2")],
      });

      expect(result.scoredCandidates).toEqual([]);
    });

    it("join the candidates when semantic search found something", async () => {
      const result = await stage().execute({
        ...buildInput([semanticChunk(1)]),
        lexicalContexts: [someTermsChunk("partial-1")],
      });

      expect(result.scoredCandidates.map((candidate) => candidate.chunkId)).toEqual(["chunk-1", "partial-1"]);
    });

    it("join the candidates when another lexical branch found every term", async () => {
      const result = await stage().execute({
        ...buildInput([]),
        lexicalContexts: [
          someTermsChunk("partial-1"),
          semanticChunk(2, { lexicalRankScore: 0.2, similarity: 1, lexicalTermCoverage: "all_terms" }),
        ],
      });

      expect(result.scoredCandidates.map((candidate) => candidate.chunkId)).toEqual(["chunk-2", "partial-1"]);
    });

    it("left alone by a hard filter, still let the filter back off", async () => {
      const result = await stage().execute({
        ...buildInput([semanticChunk(1, { metadata: { category: "course" } })]),
        lexicalContexts: [semanticChunk(0, {
          chunkId: "partial-event",
          documentId: "doc-partial-event",
          similarity: 0.8,
          lexicalRankScore: 0.6,
          lexicalTermCoverage: "some_terms",
          metadata: { category: "event" },
        })],
        settings: {
          ...buildInput([]).settings,
          metadataRules: [{
            id: "matched-events",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "event",
            effect: "filter",
            enabled: true,
            triggerMode: "match_turn",
            triggerInstruction: "Enact when the user asks about events.",
          }],
        },
        triggerAnalysis: {
          status: "applied",
          consideredRules: [{
            ruleId: "matched-events",
            matched: true,
            matchStrength: 0.94,
            reason: "The question asks about events.",
            triggerInstructionPreview: "Enact when the user asks about events.",
          }],
          matchedRuleIds: ["matched-events"],
          unmatchedRuleIds: [],
          matchCount: 1,
          matcherVersion: "test",
        },
      });

      expect(result.triggerBackoff).toMatchObject({
        applied: true,
        reason: "empty_filtered_candidates",
        relaxedRuleIds: ["matched-events"],
      });
      expect(result.scoredCandidates.map((candidate) => candidate.chunkId)).toEqual(["chunk-1", "partial-event"]);
    });

    // The production shape (d9d2becd): semantic search returns more candidates than the
    // answer pool holds, and the page that answers sits low among them.
    it("lift a low-ranked semantic candidate into the answer pool, and add none of their own", async () => {
      const settings = { ...buildInput([]).settings, rerankTopK: 12 };
      const poolSize = answerCandidatePoolSize(settings.rerankTopK);
      const semantic = Array.from({ length: 15 }, (_, index) => semanticChunk(index + 1, { similarity: 0.9 - index / 100 }));
      const target = semantic[14];
      const poolOf = (candidates: RetrievedCandidate[]) => candidates.slice(0, poolSize).map((candidate) => candidate.chunkId);

      const without = await stage().execute({ ...buildInput(semantic), settings });
      const withPartial = await stage().execute({
        ...buildInput(semantic),
        settings,
        lexicalContexts: [
          { ...target, similarity: 0.6, lexicalRankScore: 0.1, lexicalTermCoverage: "some_terms" },
          someTermsChunk("lexical-only"),
        ],
      });

      expect(poolSize).toBeLessThan(semantic.length);
      expect(poolOf(without.scoredCandidates)).not.toContain(target.chunkId);
      expect(poolOf(withPartial.scoredCandidates)).toContain(target.chunkId);
      expect(withPartial.scoredCandidates[0]?.chunkId).toBe(target.chunkId);
      // A partial match semantic search did not find ranks below every semantic
      // candidate, so it stays out of a full pool.
      expect(poolOf(withPartial.scoredCandidates)).not.toContain("lexical-only");
      expect(withPartial.scoredCandidates.at(-1)?.chunkId).toBe("lexical-only");
    });

    it("are not the lexical hits a lexical-preferred shape puts first", async () => {
      const semantic = [1, 2, 3].map((index) => semanticChunk(index, { similarity: 0.9 - index / 100 }));

      const result = await stage().execute({
        ...definitionLookup(buildInput(semantic)),
        lexicalContexts: [someTermsChunk("partial-1")],
      });

      expect(result.scoredCandidates.map((candidate) => candidate.chunkId)).toEqual([
        "chunk-1",
        "chunk-2",
        "chunk-3",
        "partial-1",
      ]);
    });
  });

  // A turn read as a follow-up searches for the earlier subject, and beside it for the
  // visitor's message as written.
  describe("the closest matches to the visitor's own words", () => {
    const stage = () => new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );
    const answerOf = async (input: CandidateRetrievalStageResult, reranker = new RerankService()) => {
      const prepared = await stage().execute(input);
      const answer = await new ContextSelectionStageService(reranker, new PromptContextSelectorService(10_000))
        .execute(prepared);
      return answer.contexts.map((context) => context.chunkId);
    };
    const reach = RETRIEVAL_BEHAVIOR.finalContextTopK;
    const reserved = RETRIEVAL_BEHAVIOR.hybrid.visitorQuestionBestKeptInAnswer;
    const hits = (name: string, count: number, similarity: number, overrides: Partial<RetrievedChunk> = {}): RetrievedChunk[] =>
      Array.from({ length: count }, (_, index) => semanticChunk(index + 1, {
        chunkId: `${name}-${index + 1}`,
        documentId: `${name}-doc-${index + 1}`,
        title: `${name} ${index + 1}`,
        content: `A passage about ${name}, number ${index + 1}, long enough to be useful in the answer.`,
        similarity: similarity - index / 100,
        ...overrides,
      }));
    const roomHits = hits("room", 20, 0.7);
    const idsOf = (chunks: RetrievedChunk[]) => chunks.map((chunk) => chunk.chunkId);
    const settings = { ...buildInput([]).settings, rerankTopK: 5, metadataRules: [] };
    const followUp = (visitorQuestionContexts: RetrievedChunk[], rewriteHits = roomHits): CandidateRetrievalStageResult =>
      ({ ...buildInput(rewriteHits), settings, visitorQuestionContexts });
    const allTerms = (chunks: RetrievedChunk[]): RetrievedChunk[] => chunks.map((chunk, index) => ({
      ...chunk,
      similarity: 1 - index / 50,
      lexicalRankScore: 0.4 - index / 100,
      lexicalTermCoverage: "all_terms" as const,
    }));
    const definitionLookup = (input: CandidateRetrievalStageResult): CandidateRetrievalStageResult => {
      const rewrittenQuery = {
        ...input.rewrittenQuery,
        structuredResult: {
          rewrittenQuery: "single room: breakfast time",
          queryShape: "definition_lookup" as const,
          turnKind: "referential_followup" as const,
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      };
      return { ...input, rewrittenQuery, shapeSelection: selectRetrievalAnswerShape({ query: "single room", rewrittenQuery }) };
    };

    it("reach the answer to a question of its own, although the earlier subject's pages rank ahead", async () => {
      // The subject's keyword search finds the same pages, which lifts them further (#2087).
      const answer = await answerOf({
        ...followUp(hits("breakfast", 1, 0.35)),
        lexicalContexts: allTerms(roomHits),
      });

      expect(answer).toContain("breakfast-1");
      expect(answer.filter((id) => id.startsWith("room"))).toEqual(idsOf(roomHits.slice(0, reach - 1)));
    });

    it("take no more than their two places from a follow-up that says nothing by itself", async () => {
      // "Tell me more" resembles many pages a little, and here more closely than the rewrite does.
      const answer = await answerOf(followUp(hits("unrelated", 20, 0.8)));

      expect(answer).toEqual([...idsOf(roomHits.slice(0, reach - reserved)), "unrelated-1", "unrelated-2"]);
    });

    // Hits the visitor's words share with the subject's keyword search must not lift them, and a
    // rule must neither lift the visitor's hits nor count them as evidence that it can stand.
    const keywordHits = hits("keyword", 20, 0.9);
    const manual = { documentId: "manual", title: "Manual" };
    const rule = (overrides: Partial<RetrievalMetadataRule>): RetrievalMetadataRule => ({
      id: "rule",
      field: "kind",
      valueType: "string",
      operator: "equals",
      value: "policy",
      effect: "boost",
      triggerMode: "always_on",
      enabled: true,
      ...overrides,
    });
    const policies = hits("policy", 6, 0.8, { metadata: { kind: "policy" } });
    it.each<[string, () => CandidateRetrievalStageResult]>([
      ["share chunks with the subject's keyword search", () => ({
        ...followUp([...keywordHits.slice(6, 16), ...hits("unrelated", 3, 0.5)], roomHits.slice(0, 15)),
        lexicalContexts: allTerms(keywordHits),
      })],
      ["join a search with few hits", () => ({
        ...followUp(hits("unrelated", 20, 0.8), roomHits.slice(0, 3)),
        lexicalContexts: allTerms(keywordHits),
      })],
      ["join a turn only keyword search found hits for", () => ({
        ...followUp([...keywordHits.slice(6, 16)], []),
        lexicalContexts: allTerms(keywordHits),
      })],
      ["match an operator's boost", () => ({
        ...followUp(policies),
        settings: { ...settings, metadataRules: [rule({}), rule({ id: "rule-2" })] },
      })],
      ["pass a triggered filter that no other hit passes", () => ({
        ...followUp(policies),
        settings: { ...settings, metadataRules: [rule({ effect: "filter", triggerMode: "match_turn", triggerInstruction: "Policies" })] },
        triggerAnalysis: {
          status: "applied",
          consideredRules: [{ ruleId: "rule", matched: true, matchStrength: 0.9, reason: "Asks for a policy.", triggerInstructionPreview: "Policies" }],
          matchedRuleIds: ["rule"],
          unmatchedRuleIds: [],
          matchCount: 1,
          matcherVersion: "test",
        },
      })],
      ["come from the documents of the best passages, in a pool wider than the answer", () => ({
        ...followUp([1, 2].map((index) => ({ ...hits("sibling", 2, 0.8)[index - 1], documentId: `room-doc-${index}`, title: `room ${index}` }))),
        settings: { ...settings, rerankTopK: 20 },
      })],
      ["join passages of one long document, in a pool wider than the answer", () => ({
        ...followUp(hits("unrelated", 20, 0.8), hits("manual", 15, 0.7, manual)),
        settings: { ...settings, rerankTopK: 20 },
      })],
    ])("take at most the last two places, and move no other passage, when they %s", async (_case, input) => {
      const without = await answerOf({ ...input(), visitorQuestionContexts: [] });
      const answer = await answerOf(input());

      const kept = without.filter((id) => answer.includes(id));
      expect(without.length).toBeGreaterThan(0);
      expect(answer).toEqual(expect.arrayContaining(without.slice(0, reach - reserved)));
      expect(answer.filter((id) => without.includes(id))).toEqual(kept);
      expect(answer.filter((id) => !without.includes(id)).length).toBeLessThanOrEqual(reserved);
    });

    it("change nothing when the earlier subject's search already ranks them", async () => {
      const visitorHits = [roomHits[4], roomHits[1], ...hits("unrelated", 5, 0.2)];

      expect(await answerOf(followUp(visitorHits))).toEqual(await answerOf(followUp([])));
    });

    it("join the subject's closest matches in a lexical-preferred shape, without taking their places", async () => {
      const contents = allTerms(hits("contents", 14, 1));
      const answer = await answerOf(definitionLookup({
        ...followUp(hits("breakfast", 4, 0.9)),
        lexicalContexts: contents,
      }));

      expect(answer).toEqual([
        ...idsOf(contents.slice(0, reach - 3 - reserved)),
        "room-1", "room-2", "room-3", "breakfast-1", "breakfast-2",
      ]);
    });

    it("leave the reranker every passage it would have ranked without them", async () => {
      const best = ["room-11", "room-12"];
      const reranker = new RerankService({
        async rerank({ contexts }) {
          return contexts.map(({ chunkId }) => ({ chunkId, relevanceScore: best.includes(chunkId) ? 0.9 : 0.5 }));
        },
      });

      const answer = await answerOf(
        { ...followUp(hits("unrelated", 5, 0.8)), settings: { ...settings, rerankEnabled: true } },
        reranker,
      );

      expect(answer.slice(0, 2)).toEqual(best);
      expect(answer.slice(-reserved)).toEqual(["unrelated-1", "unrelated-2"]);
    });

    it.each<[string, (input: CandidateRetrievalStageResult) => CandidateRetrievalStageResult, RerankService]>([
      ["by default", (input) => input, new RerankService()],
      ["in a definition lookup", (input) => definitionLookup(input), new RerankService()],
      ["with reranking on", (input) => ({ ...input, settings: { ...input.settings, rerankEnabled: true } }), new RerankService({
        async rerank({ contexts }) {
          return contexts.map(({ chunkId }) => ({ chunkId, relevanceScore: 1 - Number(chunkId.split("-")[1]) / 100 }));
        },
      })],
    ])("cost the weakest two passages, not a document's second and third, %s", async (_case, shape, reranker) => {
      // The three best passages share a page, and other pages follow.
      const ranked = roomHits.map((hit, index) => index < 3 ? { ...hit, documentId: "room-doc-1", title: "room 1" } : hit);
      const strongest = idsOf(ranked.slice(0, reach - reserved));

      const foundOnlyByThem = await answerOf(shape(followUp(hits("unrelated", 5, 0.8), ranked.slice(0, reach))), reranker);
      const rankedPastThePool = await answerOf(shape(followUp(ranked.slice(reach, reach + reserved), ranked)), reranker);

      expect(foundOnlyByThem).toEqual(expect.arrayContaining([...strongest, "unrelated-1", "unrelated-2"]));
      expect(rankedPastThePool).toEqual(expect.arrayContaining([...strongest, "room-13", "room-14"]));
    });

    it("cost nothing when they are copies of passages the answer already holds", async () => {
      // Longer than the prompt shows, so the answer holds them shortened.
      const long = roomHits.map((hit) => ({ ...hit, content: `${hit.content} `.repeat(20) }));
      const copies = long.slice(0, 2).map((hit, index) => ({ ...hit, chunkId: `copy-${index + 1}`, documentId: `copy-doc-${index + 1}` }));

      expect(await answerOf(followUp(copies, long))).toEqual(await answerOf(followUp([], long)));
    });

    it("come after the passages of one long document, which other documents' first passages otherwise precede", async () => {
      const manualHits = hits("manual", 15, 0.7, manual);

      const answer = await answerOf(followUp(hits("unrelated", 5, 0.8), manualHits));

      expect(answer).toEqual([...idsOf(manualHits.slice(0, reach - reserved)), "unrelated-1", "unrelated-2"]);
    });

    it("bring back no keyword hit that holds only part of the subject", async () => {
      const partial = keywordHits.map((hit) => ({ ...hit, lexicalRankScore: 0.1, lexicalTermCoverage: "some_terms" as const }));

      const answer = await answerOf({ ...followUp(hits("breakfast", 3, 0.4), []), lexicalContexts: partial });

      expect(answer).toEqual(["breakfast-1", "breakfast-2"]);
    });

    it("stay out of an answer about a named period, which fills its places by date", async () => {
      const events = Array.from({ length: 20 }, (_, index) => ({
        ...hits("event", 20, 0.6)[index],
        metadata: { dateFrom: `2027-03-${String(index + 1).padStart(2, "0")}` },
      }));
      const march = (visitorHits: RetrievedChunk[]): CandidateRetrievalStageResult => ({
        ...followUp(visitorHits, events),
        temporalContexts: events,
        temporalDateRange: { dateFrom: "2027-03-01", dateTo: "2027-03-31" },
        temporalLookupRanking: "similarity",
      });

      const answer = await answerOf(march(hits("unrelated", 5, 0.8)));

      expect(answer.length).toBeGreaterThan(reach);
      expect(answer).toEqual(await answerOf(march([])));
    });

    it("are the answer when the earlier subject's search finds nothing", async () => {
      expect(await answerOf(followUp(hits("breakfast", 3, 0.4), []))).toEqual(["breakfast-1", "breakfast-2"]);
    });
  });

  // A short subject term in a long manual holds on its contents pages as well as in the
  // section that answers the question, which semantic search ranks first.
  describe("the closest semantic matches", () => {
    const stage = () => new CandidatePreparationStageService(
      new CandidatePreparationService(),
      new MetadataRuleScoringService(),
    );
    const selection = (tokenBudget = 10_000) => new ContextSelectionStageService(
      new RerankService(),
      new PromptContextSelectorService(tokenBudget),
    );
    const reach = RETRIEVAL_BEHAVIOR.finalContextTopK;
    const defaultSettings = { ...buildInput([]).settings, rerankTopK: 5, metadataRules: [] };
    const chunkIds = (candidates: Array<{ chunkId: string }>) => candidates.map((candidate) => candidate.chunkId);
    const definitionLookup = (input: CandidateRetrievalStageResult): CandidateRetrievalStageResult => {
      const rewrittenQuery = {
        ...input.rewrittenQuery,
        structuredResult: {
          rewrittenQuery: "valve module flow limit",
          queryShape: "definition_lookup" as const,
          turnKind: "fresh_subject" as const,
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      };
      return {
        ...input,
        rewrittenQuery,
        shapeSelection: selectRetrievalAnswerShape({ query: "valve module flow limit", rewrittenQuery }),
      };
    };
    const manualChunk = (chunkId: string, index: number, content: string, similarity: number): RetrievedChunk =>
      semanticChunk(index, {
        chunkId,
        documentId: "irrigation-manual",
        title: "Irrigation controller manual",
        content,
        searchText: content,
        similarity,
      });
    const contentsHits = Array.from({ length: 13 }, (_, index) => ({
      ...manualChunk(
        `contents-${index + 1}`,
        index + 1,
        `Contents, part ${index + 1}: valve module wiring, valve module status lights, page ${index + 3}.`,
        1 - index / 20,
      ),
      lexicalRankScore: 0.4 - index / 50,
      lexicalTermCoverage: "all_terms" as const,
    }));
    const semanticHits = [
      manualChunk("flow-limit", 40, "To set a valve module's flow limit, open Settings, then Valves, and enter litres per minute.", 0.667),
      manualChunk("valve-overview", 41, "Each valve module drives up to four zones and reports its state to the controller.", 0.52),
      manualChunk("pump-relay", 42, "The pump relay starts the pump whenever a valve module opens a zone.", 0.48),
      manualChunk("winterizing", 43, "Before the first frost, drain every zone and close the main supply.", 0.3),
    ];

    it("keep their place in the answer when a lexical-preferred shape ranks thirteen term hits ahead of them", async () => {
      const prepared = await stage().execute({
        ...definitionLookup(buildInput(semanticHits)),
        settings: defaultSettings,
        lexicalContexts: contentsHits,
      });

      expect(chunkIds(prepared.scoredCandidates.slice(0, reach))).toEqual([
        ...contentsHits.slice(0, reach - 3).map((hit) => hit.chunkId),
        "flow-limit",
        "valve-overview",
        "pump-relay",
      ]);
      expect(chunkIds(prepared.scoredCandidates.slice(reach))).toEqual([
        ...contentsHits.slice(reach - 3).map((hit) => hit.chunkId),
        "winterizing",
      ]);
      expect(prepared.semanticBestLiftedCount).toBe(3);

      const answer = await selection().execute(prepared);
      expect(answer.rerankStatus).toBe("skipped");
      expect(chunkIds(answer.contexts)).toContain("flow-limit");
    });

    it("keep their place even when the operator's rerank top K widens the pool past the answer", async () => {
      const prepared = await stage().execute({
        ...definitionLookup(buildInput(semanticHits)),
        settings: { ...defaultSettings, rerankEnabled: true, rerankTopK: 30 },
        lexicalContexts: contentsHits,
      });

      const answer = await selection().execute(prepared);

      expect(answer.rerankStatus).toBe("skipped");
      expect(answer.rerankedContexts.length).toBeGreaterThan(reach);
      expect(chunkIds(answer.contexts)).toEqual(expect.arrayContaining(["flow-limit", "valve-overview", "pump-relay"]));
    });

    it("leave a rare name's lexical hit first in a lexical-preferred shape", async () => {
      const semantic = Array.from({ length: 15 }, (_, index) => semanticChunk(index + 1, { similarity: 0.9 - index / 100 }));
      const rareName = semanticChunk(99, {
        chunkId: "rare-name",
        documentId: "glossary",
        title: "Glossary",
        content: "QX-7: the controller's weekly watering budget, in litres.",
        searchText: "QX-7: the controller's weekly watering budget, in litres.",
        similarity: 1,
        lexicalRankScore: 0.02,
        lexicalTermCoverage: "all_terms",
      });

      const prepared = await stage().execute({
        ...definitionLookup(buildInput(semantic)),
        settings: defaultSettings,
        lexicalContexts: [rareName],
      });
      const answer = await selection().execute(prepared);

      expect(chunkIds(prepared.scoredCandidates.slice(0, 4))).toEqual(["rare-name", "chunk-1", "chunk-2", "chunk-3"]);
      expect(prepared.semanticBestLiftedCount).toBe(0);
      expect(answer.contexts[0]?.chunkId).toBe("rare-name");
    });

    it("reach the answer first when other documents' hits fill a widened pool", async () => {
      const manualContents = contentsHits.slice(0, 9);
      const otherDocuments = Array.from({ length: 10 }, (_, index) => ({
        ...semanticChunk(200 + index, {
          chunkId: `other-${index + 1}`,
          documentId: `other-doc-${index + 1}`,
          title: `Valve module note ${index + 1}`,
          content: `Note ${index + 1}: the valve module ships in a box with mounting screws and a seal.`,
          searchText: `Note ${index + 1}: the valve module ships in a box with mounting screws and a seal.`,
          similarity: 0.3 - index / 100,
        }),
        lexicalRankScore: 0.1 - index / 1000,
        lexicalTermCoverage: "all_terms" as const,
      }));

      const prepared = await stage().execute({
        ...definitionLookup(buildInput(semanticHits)),
        settings: { ...defaultSettings, rerankTopK: 30 },
        lexicalContexts: [...manualContents, ...otherDocuments],
      });
      const answer = await selection().execute(prepared);

      expect(chunkIds(answer.contexts)).toHaveLength(reach);
      expect(chunkIds(answer.contexts)).toEqual(expect.arrayContaining(["flow-limit", "valve-overview", "pump-relay"]));
    });

    it("reach the answer first when the prompt's token budget runs out early", async () => {
      const prepared = await stage().execute({
        ...definitionLookup(buildInput(semanticHits)),
        settings: defaultSettings,
        lexicalContexts: contentsHits,
      });
      // Room for about four passages of this length.
      const answer = await selection(100).execute(prepared);

      expect(answer.contexts.length).toBeLessThan(reach);
      expect(chunkIds(answer.contexts)).toEqual(expect.arrayContaining(["flow-limit", "valve-overview", "pump-relay"]));
    });

    it("keep their place after an upcoming listing's events lead the order", async () => {
      const events = Array.from({ length: reach }, (_, index) => semanticChunk(300 + index, {
        chunkId: `event-${index + 1}`,
        documentId: `event-doc-${index + 1}`,
        title: `Irrigation workshop ${index + 1}`,
        content: `Irrigation workshop ${index + 1}: installing a valve module, hands on.`,
        searchText: `Irrigation workshop ${index + 1}: installing a valve module, hands on.`,
        similarity: 0.5,
        metadata: { dateFrom: `2099-01-${String(index + 10).padStart(2, "0")}` },
      }));

      const prepared = await stage().execute({
        ...definitionLookup(buildInput(semanticHits)),
        settings: defaultSettings,
        lexicalContexts: contentsHits,
        temporalQueryMode: "listing",
        temporalContexts: events,
      });

      expect(prepared.scoredCandidates[0]?.chunkId).toBe("event-1");
      expect(chunkIds(prepared.scoredCandidates.slice(0, reach))).toEqual(
        expect.arrayContaining(["flow-limit", "valve-overview", "pump-relay"]),
      );
      expect(prepared.semanticBestLiftedCount).toBe(3);
    });

    it("leave every other shape's order alone, an operator's boost rule included", async () => {
      // Twelve pages found by both searches, and boosted, outrank a page only semantic search found.
      const both = Array.from({ length: 12 }, (_, index) => semanticChunk(index + 1, {
        similarity: 0.6 - index / 100,
        metadata: { category: "faq" },
      }));
      const best = semanticChunk(50, { chunkId: "semantic-best", documentId: "doc-best", similarity: 0.667 });
      const lexical = both.map((chunk, index) => ({
        ...chunk,
        similarity: 1 - index / 20,
        lexicalRankScore: 0.4 - index / 50,
        lexicalTermCoverage: "all_terms" as const,
      }));

      const prepared = await stage().execute({
        ...buildInput([...both, best]),
        settings: {
          ...defaultSettings,
          metadataRules: [{
            id: "faq-boost",
            field: "category",
            valueType: "string",
            operator: "equals",
            value: "faq",
            effect: "boost",
            enabled: true,
            triggerMode: "always_on",
          }],
        },
        lexicalContexts: lexical,
      });

      expect(chunkIds(prepared.scoredCandidates)).toEqual([...both.map((chunk) => chunk.chunkId), "semantic-best"]);
      expect(prepared.semanticBestLiftedCount).toBe(0);
    });
  });
});
