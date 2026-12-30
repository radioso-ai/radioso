import { describe, expect, it } from "vitest";

import { ActivityTraceAssembler } from "../../src/modules/retrieval/services/retrievalActivityTraceAssembler.js";
import type { ActivityTraceAssemblerInput } from "../../src/modules/retrieval/services/retrievalActivityTraceAssembler.js";
import type { RetrievedCandidate } from "../../src/modules/retrieval/domain/retrievalPipelineTypes.js";
import { activityTraceInputFixture } from "../support/retrievalTraceFixtures.js";

const baseInput = (): ActivityTraceAssemblerInput => activityTraceInputFixture();

describe("activity trace assembler", () => {
  it("emits branch stages for decomposed retrieval subqueries", () => {
    const assembler = new ActivityTraceAssembler();

    const trace = assembler.assemble(baseInput());

    expect(trace.stages.filter((stage) => stage.kind === "semantic_rewritten")).toHaveLength(2);
    expect(trace.stages.filter((stage) => stage.kind === "lexical")).toHaveLength(2);
    expect(trace.stages).toContainEqual(
      expect.objectContaining({
        stageId: "trigger_analysis",
        kind: "trigger_analysis",
        status: "applied",
      }),
    );
    expect(trace.summary?.retrievalSubqueries).toEqual([
      expect.objectContaining({ label: "Freya", lexicalQuery: "freya", responseLanguagePolicy: "match_user_question" }),
      expect.objectContaining({ label: "Tomas", lexicalQuery: "tomas", responseLanguagePolicy: "match_user_question" }),
    ]);
    expect(trace.summary?.responseLanguagePolicy).toBe("match_user_question");
    expect(trace.summary?.triggerAnalysis).toMatchObject({
      matchedRuleIds: ["events-only"],
      matchCount: 1,
    });
    expect(trace.summary?.triggerBackoff).toMatchObject({
      applied: true,
      relaxedRuleIds: ["events-only"],
    });
    expect(trace.summary?.appliedConstraints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          signalKey: "metadata.category",
          outcome: "relaxed",
          summary: "category equals event",
        }),
      ]),
    );
  });

  it("reports no keyword search for the visitor's own words, which are searched by meaning only", () => {
    const input = baseInput();
    const [first] = input.prompt.retrievalBranches;
    input.prompt.retrievalBranches = [first, {
      ...first,
      subqueryId: "visitor_question",
      label: "When is breakfast?",
      semanticQuery: "When is breakfast?",
      lexicalQuery: "",
      source: "original",
      lexicalContexts: [],
    }];

    const { stages } = new ActivityTraceAssembler().assemble(input);

    expect(stages.filter((stage) => stage.kind === "lexical").map((stage) => stage.stageId)).toEqual(["lexical"]);
    expect(stages.filter((stage) => stage.kind.startsWith("semantic")).map((stage) => [stage.kind, stage.inputs?.query])).toEqual([
      ["semantic_rewritten", first.semanticQuery],
      ["semantic_original", "When is breakfast?"],
    ]);
  });

  it("counts each lexical branch's some-terms matches and tags every lexical chunk with its coverage", () => {
    const input = baseInput();
    const [first, second] = input.prompt.retrievalBranches;
    input.prompt.retrievalBranches = [
      {
        ...first,
        lexicalContexts: [
          { chunkId: "ln1", documentId: "d1", title: "Freya", content: "Freya profile", similarity: 1, lexicalTermCoverage: "all_terms" },
          { chunkId: "ln2", documentId: "d1", title: "Freya", content: "Freya dates", similarity: 0.5, lexicalTermCoverage: "some_terms" },
        ],
        lexicalSomeTermsPass: { outcome: "ran", durationMs: 42 },
      },
      { ...second, lexicalSomeTermsPass: { outcome: "timed_out", durationMs: 150 } },
    ];
    input.prompt.retrievalBranches.push({
      ...second,
      subqueryId: "subquery_3",
      label: "Busy",
      lexicalSomeTermsPass: { outcome: "skipped", reason: "connections_busy", durationMs: 0 },
    });

    const trace = new ActivityTraceAssembler().assemble(input);

    const [firstLexical, secondLexical, busyLexical] = trace.stages.filter((stage) => stage.kind === "lexical");
    expect(firstLexical?.metrics).toMatchObject({ candidateCount: 2, someTermsCandidateCount: 1, someTermsPassDurationMs: 42 });
    expect(firstLexical?.outputs?.someTermsPass).toBe("ran");
    expect(firstLexical?.outputs?.chunks).toEqual([
      expect.objectContaining({ chunkId: "ln1", lexicalTermCoverage: "all_terms" }),
      expect.objectContaining({ chunkId: "ln2", lexicalTermCoverage: "some_terms" }),
    ]);
    // A hit with no coverage value holds every term.
    // A pass that ran out of time is told apart from one that found nothing.
    expect(secondLexical?.metrics).toMatchObject({ candidateCount: 1, someTermsCandidateCount: 0, someTermsPassDurationMs: 150 });
    expect(secondLexical?.outputs?.someTermsPass).toBe("timed_out");
    expect(secondLexical?.outputs).not.toHaveProperty("someTermsPassSkipReason");
    expect(busyLexical?.outputs).toMatchObject({ someTermsPass: "skipped", someTermsPassSkipReason: "connections_busy" });
    expect(secondLexical?.outputs?.chunks).toEqual([
      expect.objectContaining({ chunkId: "la1", lexicalTermCoverage: "all_terms" }),
    ]);
  });

  it("reports a lexical branch without a pass report as skipped", () => {
    const trace = new ActivityTraceAssembler().assemble(baseInput());

    for (const stage of trace.stages.filter((candidate) => candidate.kind === "lexical")) {
      expect(stage.outputs?.someTermsPass).toBe("skipped");
      expect(stage.metrics?.someTermsPassDurationMs).toBe(0);
    }
  });

  it("falls back to the whole measured group span when a branch carries no timing of its own", () => {
    // The fixture's branches carry no semanticSearch*/lexicalSearch* fields (as an
    // older code path or fixture would produce), so every branch stage falls back to
    // the group-level window rather than an even split of it — an even split would
    // report two 300ms searches for one 600ms window.
    const trace = new ActivityTraceAssembler().assemble(baseInput());

    for (const stage of trace.stages.filter((candidate) => candidate.kind === "semantic_rewritten")) {
      expect(stage).toMatchObject({ startedAt: "2026-04-12T14:14:16.030Z", durationMs: 600 });
    }
    for (const stage of trace.stages.filter((candidate) => candidate.kind === "lexical")) {
      expect(stage).toMatchObject({ startedAt: "2026-04-12T14:14:16.630Z", durationMs: 400 });
    }
  });

  it("uses a branch's own measured timing for its stage instead of the group window", () => {
    const assembler = new ActivityTraceAssembler();
    const input = baseInput();
    input.prompt.retrievalBranches = [
      {
        ...input.prompt.retrievalBranches[0],
        semanticSearchStartedAtMs: Date.parse("2026-04-12T14:14:16.100Z"),
        semanticSearchDurationMs: 50,
        lexicalSearchStartedAtMs: Date.parse("2026-04-12T14:14:16.200Z"),
        lexicalSearchDurationMs: 30,
      },
      {
        ...input.prompt.retrievalBranches[1],
        semanticSearchStartedAtMs: Date.parse("2026-04-12T14:14:16.400Z"),
        semanticSearchDurationMs: 500,
        lexicalSearchStartedAtMs: Date.parse("2026-04-12T14:14:16.900Z"),
        lexicalSearchDurationMs: 5,
      },
    ];

    const trace = assembler.assemble(input);

    const semanticStages = trace.stages.filter((stage) => stage.kind === "semantic_rewritten");
    const lexicalStages = trace.stages.filter((stage) => stage.kind === "lexical");
    expect(semanticStages[0]).toMatchObject({ startedAt: "2026-04-12T14:14:16.100Z", durationMs: 50 });
    expect(semanticStages[1]).toMatchObject({ startedAt: "2026-04-12T14:14:16.400Z", durationMs: 500 });
    expect(lexicalStages[0]).toMatchObject({ startedAt: "2026-04-12T14:14:16.200Z", durationMs: 30 });
    expect(lexicalStages[1]).toMatchObject({ startedAt: "2026-04-12T14:14:16.900Z", durationMs: 5 });
    // Distinct from each other and from the group window — the whole point of
    // per-branch timing: a 50ms branch must not read as the 600ms group window.
    expect(semanticStages[0]?.durationMs).not.toBe(semanticStages[1]?.durationMs);
    expect(semanticStages[0]?.durationMs).not.toBe(600);
  });

  it("collapses branches that share a semantic query into a single semantic stage", () => {
    const assembler = new ActivityTraceAssembler();
    const input = baseInput();
    // Lexical-alternative split: both branches share one semantic query but run
    // distinct lexical searches (the common "OR" case).
    const sharedSemantic = "how to contact support";
    input.prompt.retrievalBranches = [
      {
        subqueryId: "subquery_1",
        label: "email",
        semanticQuery: sharedSemantic,
        lexicalQuery: "email",
        responseLanguagePolicy: "match_user_question",
        source: "rewritten",
        semanticSearched: true,
        semanticContexts: [
          { chunkId: "s1", documentId: "d1", title: "Contact", content: "contact", similarity: 0.9 },
        ],
        lexicalContexts: [
          { chunkId: "l1", documentId: "d1", title: "Email", content: "email", similarity: 1 },
        ],
        // Both branches share one semantic query, so they share this one search's timing.
        semanticSearchStartedAtMs: Date.parse("2026-04-12T14:14:16.500Z"),
        semanticSearchDurationMs: 120,
        lexicalSearchStartedAtMs: Date.parse("2026-04-12T14:14:16.600Z"),
        lexicalSearchDurationMs: 15,
      },
      {
        subqueryId: "subquery_2",
        label: "phone",
        semanticQuery: sharedSemantic,
        lexicalQuery: "phone",
        responseLanguagePolicy: "match_user_question",
        source: "rewritten",
        semanticSearched: true,
        // Same shared semantic search → identical contexts as the first branch.
        semanticContexts: [
          { chunkId: "s1", documentId: "d1", title: "Contact", content: "contact", similarity: 0.9 },
        ],
        lexicalContexts: [
          { chunkId: "l2", documentId: "d1", title: "Phone", content: "phone", similarity: 1 },
        ],
        semanticSearchStartedAtMs: Date.parse("2026-04-12T14:14:16.500Z"),
        semanticSearchDurationMs: 120,
        lexicalSearchStartedAtMs: Date.parse("2026-04-12T14:14:16.700Z"),
        lexicalSearchDurationMs: 25,
      },
    ];

    const trace = assembler.assemble(input);

    const semanticStages = trace.stages.filter((stage) => stage.kind === "semantic_rewritten");
    expect(semanticStages).toHaveLength(1);
    expect(semanticStages[0]?.stageId).toBe("semantic_rewritten");
    expect(semanticStages[0]?.label).toBe("Semantic retrieval");
    expect(semanticStages[0]).toMatchObject({ startedAt: "2026-04-12T14:14:16.500Z", durationMs: 120 });
    // Lexical fan-out is preserved, each with its own branch timing.
    const lexicalStages = trace.stages.filter((stage) => stage.kind === "lexical");
    expect(lexicalStages).toHaveLength(2);
    expect(lexicalStages[0]).toMatchObject({ startedAt: "2026-04-12T14:14:16.600Z", durationMs: 15 });
    expect(lexicalStages[1]).toMatchObject({ startedAt: "2026-04-12T14:14:16.700Z", durationMs: 25 });
  });

  it("omits a semantic stage for lexical-only (capped) branches", () => {
    const assembler = new ActivityTraceAssembler();
    const input = baseInput();
    // Third branch fell outside the per-turn semantic cap: lexical-only.
    input.prompt.retrievalBranches = [
      {
        subqueryId: "subquery_1",
        label: "alpha",
        semanticQuery: "who is alpha",
        lexicalQuery: "alpha",
        responseLanguagePolicy: "match_user_question",
        source: "rewritten",
        semanticSearched: true,
        semanticContexts: [
          { chunkId: "s1", documentId: "d1", title: "Alpha", content: "alpha", similarity: 0.9 },
        ],
        lexicalContexts: [
          { chunkId: "l1", documentId: "d1", title: "Alpha", content: "alpha", similarity: 1 },
        ],
      },
      {
        subqueryId: "subquery_2",
        label: "beta",
        semanticQuery: "who is beta",
        lexicalQuery: "beta",
        responseLanguagePolicy: "match_user_question",
        source: "rewritten",
        semanticSearched: true,
        semanticContexts: [
          { chunkId: "s2", documentId: "d2", title: "Beta", content: "beta", similarity: 0.88 },
        ],
        lexicalContexts: [
          { chunkId: "l2", documentId: "d2", title: "Beta", content: "beta", similarity: 1 },
        ],
      },
      {
        subqueryId: "subquery_3",
        label: "gamma",
        semanticQuery: "who is gamma",
        lexicalQuery: "gamma",
        responseLanguagePolicy: "match_user_question",
        source: "rewritten",
        semanticSearched: false,
        semanticContexts: [],
        lexicalContexts: [
          { chunkId: "l3", documentId: "d3", title: "Gamma", content: "gamma", similarity: 1 },
        ],
      },
    ];

    const trace = assembler.assemble(input);

    // Only the two searched semantic queries produce semantic stages...
    expect(trace.stages.filter((stage) => stage.kind === "semantic_rewritten")).toHaveLength(2);
    // ...but every branch still contributes a lexical stage.
    expect(trace.stages.filter((stage) => stage.kind === "lexical")).toHaveLength(3);
  });

  it("labels normalized fused and per-source scores in candidate trace output", () => {
    const assembler = new ActivityTraceAssembler();
    const input = baseInput();
    const candidate: RetrievedCandidate = {
      chunkId: "n1",
      documentId: "d1",
      title: "Freya",
      content: "Freya profile",
      similarity: 0.93,
      fusedScore: 0.93,
      retrievalSources: ["semantic_rewritten", "lexical"],
      retrievalText: "Freya profile",
      semanticScore: 0.9,
      lexicalScore: 1,
      lexicalRankScore: 0.4,
      semanticRank: 1,
      lexicalRank: 1,
    };
    input.prompt.normalizedCandidates = [candidate];
    input.prompt.mergedCandidates = [candidate];
    input.prompt.scoredCandidates = [candidate];

    const trace = assembler.assemble(input);
    const preparation = trace.stages.find((stage) => stage.kind === "candidate_preparation");
    const outputs = preparation?.outputs as {
      topCandidates?: Array<Record<string, unknown>>;
    } | undefined;

    expect(outputs?.topCandidates?.[0]).toMatchObject({
      similarity: 0.93,
      fusedScore: 0.93,
      semanticScore: 0.9,
      lexicalScore: 1,
      lexicalRankScore: 0.4,
      semanticRank: 1,
      lexicalRank: 1,
    });
    for (const field of ["similarity", "fusedScore", "semanticScore", "lexicalScore"] as const) {
      expect(outputs?.topCandidates?.[0]?.[field]).toEqual(expect.any(Number));
      expect(outputs?.topCandidates?.[0]?.[field]).toBeGreaterThanOrEqual(0);
      expect(outputs?.topCandidates?.[0]?.[field]).toBeLessThanOrEqual(1);
    }
  });

  it("counts the closest semantic matches candidate preparation moved back within the answer's reach", () => {
    const assembler = new ActivityTraceAssembler();
    const input = baseInput();
    const preparationMetrics = () =>
      assembler.assemble(input).stages.find((stage) => stage.kind === "candidate_preparation")?.metrics;

    expect(preparationMetrics()).toMatchObject({ semanticBestLiftedCount: 0 });

    input.prompt.semanticBestLiftedCount = 2;
    expect(preparationMetrics()).toMatchObject({ semanticBestLiftedCount: 2 });
  });

  it("records the answer's layout on the prompt assembly stage", () => {
    const assembler = new ActivityTraceAssembler();
    const input = baseInput();
    const promptAssemblySettings = () =>
      assembler.assemble(input).stages.find((stage) => stage.kind === "prompt_assembly")?.settings;

    expect(promptAssemblySettings()).toMatchObject({ answerLayout: "written" });

    input.prompt.answerLayout = "procedure";
    expect(promptAssemblySettings()).toMatchObject({ answerLayout: "procedure" });
  });

  it("surfaces turnKind and resolutionNote in the interpretation stage output", () => {
    const assembler = new ActivityTraceAssembler();
    const input = baseInput();
    input.prompt.rewrittenQuery.structuredResult = {
      resolutionNote: "the user is still asking about freya, so keep that subject",
      rewrittenQuery: "who is freya and tomas?",
      turnKind: "referential_followup",
      relatedEntities: [],
      unresolved: false,
      confidence: 0.9,
    };

    const trace = assembler.assemble(input);
    const interpretation = trace.stages.find((stage) => stage.kind === "query_interpretation");
    const outputs = interpretation?.outputs as {
      turnKind?: string | null;
      resolutionNote?: string | null;
    } | undefined;

    expect(outputs?.turnKind).toBe("referential_followup");
    expect(outputs?.resolutionNote).toBe("the user is still asking about freya, so keep that subject");
  });

  it("omits resolutionNote from the interpretation stage output when the rewrite has none", () => {
    const assembler = new ActivityTraceAssembler();

    const trace = assembler.assemble(baseInput());
    const interpretation = trace.stages.find((stage) => stage.kind === "query_interpretation");
    const outputs = interpretation?.outputs as {
      resolutionNote?: string | null;
    } | undefined;

    expect(outputs?.resolutionNote).toBeNull();
  });

  it("surfaces the subject and entities the interpreter resolved in the interpretation stage output", () => {
    const assembler = new ActivityTraceAssembler();
    const input = baseInput();
    input.prompt.rewrittenQuery.structuredResult = {
      rewrittenQuery: "Le soluzioni super coscienti: preventivo con pernottamento",
      turnKind: "referential_followup",
      proposedActiveSubject: "Le soluzioni super coscienti",
      anchoredSubject: "Le soluzioni super coscienti",
      relatedEntities: ["corso residenziale"],
      unresolved: false,
      confidence: 0.93,
    };

    const trace = assembler.assemble(input);
    const outputs = trace.stages.find((stage) => stage.kind === "query_interpretation")?.outputs;

    expect(outputs).toMatchObject({
      proposedActiveSubject: "Le soluzioni super coscienti",
      relatedEntities: ["corso residenziale"],
      subjectAnchored: true,
      anchoredSubject: "Le soluzioni super coscienti",
    });
  });

  it("records no resolved subject when the rewrite has none", () => {
    const outputs = new ActivityTraceAssembler()
      .assemble(baseInput())
      .stages.find((stage) => stage.kind === "query_interpretation")?.outputs;

    expect(outputs).toMatchObject({
      proposedActiveSubject: null,
      relatedEntities: [],
      subjectAnchored: false,
      anchoredSubject: null,
    });
  });

  it("records the requested date range on the interpretation and temporal stages", () => {
    const input = baseInput();
    const week = { dateFrom: "2026-12-07", dateTo: "2026-12-13" };
    input.prompt.rewrittenQuery.structuredResult = {
      rewrittenQuery: "events in the week of 7 December",
      queryShape: "event_date_lookup",
      temporalQueryMode: "listing",
      requestedDateRange: week,
      turnKind: "fresh_subject",
      relatedEntities: [],
      unresolved: false,
      confidence: 0.9,
    };
    input.prompt.temporalQueryMode = "none";
    input.prompt.temporalDateRange = week;
    input.prompt.temporalLookupRanking = "similarity";

    const trace = new ActivityTraceAssembler().assemble(input);
    const interpretation = trace.stages.find((stage) => stage.kind === "query_interpretation");
    const temporal = trace.stages.find((stage) => stage.kind === "temporal_retrieval");

    expect(interpretation?.outputs).toMatchObject({ requestedDateRange: week, requestedDateRangeDropReason: null });
    expect(temporal?.inputs).toEqual({ dateRange: week, lookupRanking: "similarity" });
    expect(temporal?.metrics).toMatchObject({ dateRangeDays: 7 });
  });

  it("records an upcoming lookup's temporal stage without a date range", () => {
    const input = baseInput();
    input.prompt.temporalQueryMode = "listing";

    const trace = new ActivityTraceAssembler().assemble(input);
    const interpretation = trace.stages.find((stage) => stage.kind === "query_interpretation");
    const temporal = trace.stages.find((stage) => stage.kind === "temporal_retrieval");

    expect(interpretation?.outputs).toMatchObject({ requestedDateRange: null });
    expect(temporal?.inputs).toEqual({ dateRange: null, lookupRanking: null });
    expect(temporal?.metrics).not.toHaveProperty("dateRangeDays");
  });

  it("records why the rewrite dropped a requested date range, without the dates", () => {
    const input = baseInput();
    input.prompt.rewrittenQuery.structuredResult = {
      rewrittenQuery: "events this year and next",
      queryShape: "event_date_lookup",
      temporalQueryMode: "listing",
      requestedDateRangeDropReason: "too_long",
      turnKind: "fresh_subject",
      relatedEntities: [],
      unresolved: false,
      confidence: 0.9,
    };
    input.prompt.temporalQueryMode = "listing";

    const trace = new ActivityTraceAssembler().assemble(input);
    const interpretation = trace.stages.find((stage) => stage.kind === "query_interpretation");

    expect(interpretation?.outputs).toMatchObject({ requestedDateRange: null, requestedDateRangeDropReason: "too_long" });
  });
});
