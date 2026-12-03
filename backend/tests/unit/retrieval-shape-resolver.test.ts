import { describe, expect, it } from "vitest";

import {
  answerLayoutFor,
  answerShapeApplies,
  buildRetrievalAnswerSkillDiagnostic,
  selectRetrievalAnswerShape,
  type RetrievalAnswerShapeSelection,
} from "../../src/modules/retrieval/services/retrievalShapeResolver.js";
import type { RetrievalQueryShape } from "../../src/modules/retrieval/domain/retrievalPipelineTypes.js";
import { validateSkillDiagnostic } from "../../src/modules/skills/public.js";

const selectionFor = (queryShape: RetrievalQueryShape): RetrievalAnswerShapeSelection =>
  selectRetrievalAnswerShape({
    query: "question",
    rewrittenQuery: {
      originalQuery: "question",
      rewrittenQuery: "question",
      effectiveQuery: "question",
      semanticQuery: "question",
      lexicalQuery: "question",
      rewriteApplied: false,
      retrievalEligible: true,
      status: "skipped",
      confidence: 1,
      structuredResult: {
        rewrittenQuery: "question",
        queryShape,
        turnKind: "fresh_subject",
        relatedEntities: [],
        unresolved: false,
        confidence: 1,
      },
    },
  });

const expectSelection = (
  query: string,
  expected: Pick<RetrievalAnswerShapeSelection, "shapeName" | "queryShape">,
) => {
  const selection = selectRetrievalAnswerShape({
    query,
    rewrittenQuery: {
      originalQuery: query,
      rewrittenQuery: query,
      effectiveQuery: query,
      semanticQuery: query,
      lexicalQuery: query,
      rewriteApplied: false,
      retrievalEligible: true,
      status: "skipped",
      confidence: 1,
      structuredResult: {
        rewrittenQuery: query,
        queryShape: expected.queryShape,
        turnKind: "fresh_subject",
        relatedEntities: [],
        unresolved: false,
        confidence: 1,
      },
    },
  });

  expect(selection).toMatchObject({
    ...expected,
    selectionMode: expected.shapeName === "default_hybrid" ? "deterministic" : "probabilistic",
  });
  expect(selection.selectionReason.length).toBeGreaterThan(0);
};

describe("retrieval shape resolver", () => {
  it("selects definition lookup from structured query shape metadata", () => {
    expectSelection("BM25", {
      shapeName: "definition_lookup",
      queryShape: "definition_lookup",
    });
  });

  it("does not inspect English query text when structured metadata is absent", () => {
    const query = "What is a session cookie?";
    const selection = selectRetrievalAnswerShape({
      query,
      rewrittenQuery: {
        originalQuery: query,
        rewrittenQuery: query,
        effectiveQuery: query,
        semanticQuery: query,
        lexicalQuery: query,
        rewriteApplied: false,
        retrievalEligible: true,
        status: "skipped",
        confidence: 1,
      },
      });

    expect(selection).toMatchObject({
      shapeName: "default_hybrid",
      queryShape: "general_grounding",
      selectionMode: "deterministic",
    });
  });

  it("supports multilingual definition lookup through structured metadata", () => {
    expectSelection("¿Qué significa BM25?", {
      shapeName: "definition_lookup",
      queryShape: "definition_lookup",
    });
  });

  it("selects event date lookup from structured query shape metadata", () => {
    expectSelection("kontserdi aeg", {
      shapeName: "event_date_lookup",
      queryShape: "event_date_lookup",
    });
  });

  it("selects policy answer from structured query shape metadata", () => {
    expectSelection("cancellation requirements", {
      shapeName: "policy_answer",
      queryShape: "policy_answer",
    });
  });

  it("selects exploratory summary from structured query shape metadata", () => {
    expectSelection("program comparison", {
      shapeName: "exploratory_summary",
      queryShape: "exploratory_summary",
    });
  });

  it("falls back to the default hybrid shape for uncertain queries", () => {
    const selection = selectRetrievalAnswerShape({
      query: "Freya Tomas",
      });

    expect(selection).toMatchObject({
      shapeName: "default_hybrid",
      queryShape: "general_grounding",
      selectionMode: "deterministic",
    });
  });

  it("resolves definition lookup into a context selection override", () => {
    const selection = selectRetrievalAnswerShape({
      query: "BM25",
        rewrittenQuery: {
        originalQuery: "BM25",
        rewrittenQuery: "BM25",
        effectiveQuery: "BM25",
        semanticQuery: "BM25",
        lexicalQuery: "BM25",
        rewriteApplied: true,
        retrievalEligible: true,
        status: "applied",
        confidence: 0.9,
        structuredResult: {
          rewrittenQuery: "BM25",
          queryShape: "definition_lookup",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      },
    });

    expect(selection.resolvedRun.resolvedSteps.find((step) => step.name === "context_selection")).toMatchObject({
      overrideApplied: true,
      clauses: {
        ranking: {
          rerankMode: "disabled",
          lexicalBias: "preferred",
        },
        finalContextLimit: "behavior_default",
      },
    });
    expect(selection.resolvedRun.resolvedSteps.find((step) => step.name === "prompt_assembly")).toMatchObject({
      overrideApplied: false,
      clauses: {
        citations: "settings_default",
      },
    });
  });

  it("builds a valid retrieval answer skill diagnostic", () => {
    const selection = selectRetrievalAnswerShape({
      query: "What is BM25?",
        rewrittenQuery: {
        originalQuery: "What is BM25?",
        rewrittenQuery: "BM25",
        effectiveQuery: "BM25",
        semanticQuery: "BM25",
        lexicalQuery: "BM25",
        rewriteApplied: true,
        retrievalEligible: true,
        status: "applied",
        confidence: 0.9,
        structuredResult: {
          rewrittenQuery: "BM25",
          queryShape: "definition_lookup",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      },
    });

    const parsed = validateSkillDiagnostic(buildRetrievalAnswerSkillDiagnostic(selection, {
      callerSurface: "retrieval_api",
      rerankStatus: "skipped",
      candidateCounts: {
        semantic: 1,
        lexical: 2,
        merged: 2,
        final: 1,
      },
      fallbackApplied: false,
      supportStatus: "not_checked",
    }));

    expect(parsed.success).toBe(true);
    expect(parsed.success ? parsed.data : undefined).toMatchObject({
      skillName: "retrieval.answer",
      shapeName: "definition_lookup",
      strategy: "fixed",
      selectionMode: "probabilistic",
      callerSurface: "retrieval_api",
      outcome: "success",
      evidence: {
        queryShape: "definition_lookup",
        retrievalShape: "definition_lookup",
        retrievalStrategy: "fixed",
      },
    });
  });

  it("reports the execution strategy (not the shape) in strategy and evidence.retrievalStrategy", () => {
    const selection = selectRetrievalAnswerShape({ query: "What is BM25?" });

    const diagnostic = buildRetrievalAnswerSkillDiagnostic(selection, {
      callerSurface: "retrieval_api",
      strategy: "reasoning",
      rerankStatus: "skipped",
      candidateCounts: { semantic: 1, lexical: 0, merged: 1, final: 1 },
      fallbackApplied: false,
      supportStatus: "not_checked",
    });

    expect(diagnostic.strategy).toBe("reasoning");
    expect(diagnostic.evidence?.retrievalStrategy).toBe("reasoning");
    // Shape stays the shape; the two axes are distinct.
    expect(diagnostic.evidence?.retrievalShape).toBe(selection.shapeName);
  });

  describe("answer layout", () => {
    it("lays a procedural question's answer out as a procedure: one line per step or case", () => {
      const selection = selectionFor("policy_answer");

      expect(selection.resolvedRun.resolvedSteps.find((step) => step.name === "prompt_assembly")).toMatchObject({
        overrideApplied: true,
        appliedOverride: { answerLayout: "procedure" },
      });
      expect(answerLayoutFor(selection.resolvedRun, { spokenReply: false })).toBe("procedure");
    });

    it.each<RetrievalQueryShape>([
      "definition_lookup",
      "event_date_lookup",
      "exploratory_summary",
      "follow_up_grounding",
      "general_grounding",
      "default_hybrid",
    ])("keeps the written layout for a %s question", (queryShape) => {
      expect(answerLayoutFor(selectionFor(queryShape).resolvedRun, { spokenReply: false })).toBe("written");
    });

    it("keeps the written layout when no shape was selected", () => {
      expect(answerLayoutFor(undefined, { spokenReply: false })).toBe("written");
      expect(answerLayoutFor(selectRetrievalAnswerShape({ query: "question" }).resolvedRun, {})).toBe("written");
    });

    it("gives a procedure's table rows as lines on a channel that draws no tables", () => {
      expect(answerLayoutFor(selectionFor("policy_answer").resolvedRun, { markdownTables: false })).toBe("procedure_without_tables");
      expect(answerLayoutFor(selectionFor("policy_answer").resolvedRun, { markdownTables: true })).toBe("procedure");
      // The written layout draws no tables anywhere, so the channel leaves it as it is.
      expect(answerLayoutFor(selectionFor("definition_lookup").resolvedRun, { markdownTables: false })).toBe("written");
      expect(answerLayoutFor(selectionFor("policy_answer").resolvedRun, { spokenReply: true, markdownTables: false })).toBe("spoken");
    });

    it("lays a spoken reply out for listening whatever the question's shape", () => {
      expect(answerLayoutFor(selectionFor("policy_answer").resolvedRun, { spokenReply: true })).toBe("spoken");
      expect(answerLayoutFor(selectionFor("definition_lookup").resolvedRun, { spokenReply: true })).toBe("spoken");
      expect(answerLayoutFor(undefined, { spokenReply: true })).toBe("spoken");
    });

    it("reads an unknown layout clause as the written layout", () => {
      const run = selectionFor("policy_answer").resolvedRun;
      const unknownLayoutRun = {
        ...run,
        resolvedSteps: run.resolvedSteps.map((step) =>
          step.name === "prompt_assembly" ? { ...step, clauses: { ...step.clauses, answerLayout: "poster" } } : step,
        ),
      };

      expect(answerLayoutFor(unknownLayoutRun, { spokenReply: false })).toBe("written");
    });
  });

  describe("where the question's shape shapes the answer", () => {
    // One gate for the deterministic and the agentic pipeline, so a path never takes a layout on
    // one pipeline and the written layout on the other.
    it.each(["assistant_retrieval", "retrieval_answer", "mcp_grounded_answer"] as const)("on the %s path", (path) => {
      expect(answerShapeApplies({ surface: "assistant", path, retrievalInvoked: true })).toBe(true);
    });

    it.each(["assistant_direct", "retrieval_search"] as const)("not on the %s path", (path) => {
      expect(answerShapeApplies({ surface: "assistant", path, retrievalInvoked: false })).toBe(false);
    });

    it("not on a run that states no path", () => {
      expect(answerShapeApplies(undefined)).toBe(false);
    });
  });
});
