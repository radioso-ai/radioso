import type { ConversationTraceStage } from "@radioso/conversation-contract";
import { describe, expect, it } from "vitest";

import { declineReasonOfSkillOutcome, SKILL_TURN_OUTCOME } from "../../src/modules/chat/services/assistantTurnOutcomeTypes.js";
import type { TurnTraceEnvelope } from "../../src/modules/chat/services/turnTraceEnvelope.js";
import { replayTurnReport, testTurnFactsOfReplay } from "../../src/modules/chat/services/testTurnFacts.js";
import { parseTestTurnFacts, type TestTurnFacts } from "../../src/shared/domain/testTurnFacts.js";

const trace = (stages: ConversationTraceStage[]): TurnTraceEnvelope => ({
  version: 1,
  spine: { traceId: "trace-1", startedAt: "2026-12-22T10:00:00.000Z", stages },
});

const coverageStage = (outputs: Record<string, unknown>): ConversationTraceStage => ({
  id: "answer_coverage_head", kind: "answer_coverage_head", status: "applied", outputs,
});

const assessed = (coverage: string, reason: string) => coverageStage({ availability: "assessed", coverage, reason });

const grounding = (verdict: "grounded" | "degraded" | "no_support", declineReason?: "content_gap" | "out_of_scope" | "generation_unavailable") => ({
  protocolVersion: 2 as const, parseStatus: "valid_v2" as const, verdict,
  claimCount: 0, sourcedClaimCount: 0, unsourcedClaimCount: 0, invalidSourceCount: 0, assertionMismatch: false,
  ...(declineReason ? { declineReason } : {}),
});

const cite = { documentId: "doc-1", chunkId: "chunk-1", title: "Parking", sourceUrl: null } as never;


describe("testTurnFactsOfReplay", () => {
  it("reads a grounded answer: its coverage, its verdict and how many sources it cites", () => {
    expect(testTurnFactsOfReplay({
      citations: [cite, cite],
      groundingSummary: grounding("grounded"),
      turnTrace: trace([assessed("answered", "sufficient_evidence")]),
    })).toEqual<TestTurnFacts>({
      coverage: { coverage: "answered", reason: "sufficient_evidence" },
      grounding: "grounded",
      declineReason: null,
      routine: "none",
      citationCount: 2,
    });
  });

  it("reads a no-context decline: unanswered, no support, a content gap, nothing cited", () => {
    expect(testTurnFactsOfReplay({
      grounding: "no_support",
      declineReason: "content_gap",
      turnTrace: trace([assessed("unanswered", "insufficient_evidence")]),
    })).toEqual<TestTurnFacts>({
      coverage: { coverage: "unanswered", reason: "insufficient_evidence" },
      grounding: "no_support",
      declineReason: "content_gap",
      routine: "none",
      citationCount: 0,
    });
  });

  it("reads conflicting evidence from the coverage head", () => {
    const facts = testTurnFactsOfReplay({
      citations: [cite],
      grounding: "degraded",
      turnTrace: trace([assessed("partial", "conflicting_evidence")]),
    });
    expect(facts.coverage).toEqual({ coverage: "partial", reason: "conflicting_evidence" });
    expect(facts.grounding).toBe("degraded");
  });

  it("takes the first assessed coverage stage and skips the repeat a double report leaves", () => {
    const facts = testTurnFactsOfReplay({
      turnTrace: trace([
        { id: "answer_coverage_head_repeat", kind: "answer_coverage_head", status: "fallback", outputs: { reason: "already_reported" } },
        assessed("answered", "sufficient_evidence"),
        assessed("unanswered", "insufficient_evidence"),
      ]),
    });
    expect(facts.coverage).toEqual({ coverage: "answered", reason: "sufficient_evidence" });
  });

  it("has no coverage when the turn recorded none, or recorded one it could not assess", () => {
    expect(testTurnFactsOfReplay({ turnTrace: trace([]) }).coverage).toBeNull();
    expect(testTurnFactsOfReplay({ turnTrace: trace([coverageStage({ availability: "failed" })]) }).coverage).toBeNull();
    expect(testTurnFactsOfReplay({ turnTrace: trace([assessed("mostly", "sufficient_evidence")]) }).coverage).toBeNull();
    expect(testTurnFactsOfReplay({}).coverage).toBeNull();
  });

  it("reads a routine that is still collecting details", () => {
    expect(testTurnFactsOfReplay({ routineEnd: "collecting" }).routine).toBe("collecting");
  });

  it("reads a routine that ended by handing the conversation to a person", () => {
    const facts = testTurnFactsOfReplay({
      routineEnd: "completed",
      handoff: { routineId: "r", stepId: "end", terminalKind: "handoff", collected: {} } as never,
    });
    expect(facts.routine).toBe("handed_off");
  });

  it("reads a routine that ended without a hand-off as completed", () => {
    expect(testTurnFactsOfReplay({ routineEnd: "completed" }).routine).toBe("completed");
  });

  it("reads no routine as none", () => {
    expect(testTurnFactsOfReplay({}).routine).toBe("none");
  });

  it("prefers the presented answer's grounding verdict, which a system-composed decline carries without a summary", () => {
    expect(testTurnFactsOfReplay({ grounding: "no_support" }).grounding).toBe("no_support");
    expect(testTurnFactsOfReplay({ grounding: "degraded", groundingSummary: grounding("grounded") }).grounding).toBe("degraded");
  });

  it("reads a decline the grounding summary does not carry from the turn's own decline reason", () => {
    expect(testTurnFactsOfReplay({ declineReason: "generation_unavailable" }).declineReason).toBe("generation_unavailable");
    expect(testTurnFactsOfReplay({ groundingSummary: grounding("no_support", "out_of_scope") }).declineReason).toBe("out_of_scope");
  });

  it("never carries the answer, a quote or a title", () => {
    const facts = testTurnFactsOfReplay({ citations: [cite], groundingSummary: grounding("grounded"), turnTrace: trace([assessed("answered", "sufficient_evidence")]) });
    expect(JSON.stringify(facts)).not.toContain("Parking");
  });
});

describe("replayTurnReport", () => {
  const saved = (status: "active" | "completed") => ({ kind: "save" as const, state: { sessionId: "s", routineId: "r", path: ["ask"], variables: { secret: "x" }, status } });

  it("reports only enums: where the routine ended up, why the turn declined, and its grounding verdict", () => {
    expect(replayTurnReport({ skillName: "assistant.chat", skillOutcome: "x" }, saved("active"))).toEqual({ routineEnd: "collecting" });
    expect(replayTurnReport({ skillName: "assistant.chat", skillOutcome: "x" }, saved("completed"))).toEqual({ routineEnd: "completed" });
    expect(replayTurnReport({ skillName: "retrieval.answer", skillOutcome: "no_context", grounding: "no_support" }, null))
      .toEqual({ declineReason: "content_gap", grounding: "no_support" });
  });

  it("reports no routine position for a cleared routine or none, and never a slot value", () => {
    expect(replayTurnReport({ skillName: "a", skillOutcome: "b" }, { kind: "clear", sessionId: "s" })).toEqual({});
    expect(replayTurnReport({ skillName: "a", skillOutcome: "b" }, undefined)).toEqual({});
    expect(JSON.stringify(replayTurnReport({ skillName: "a", skillOutcome: "b" }, saved("active")))).not.toContain("secret");
  });
});

describe("declineReasonOfSkillOutcome", () => {
  it("names the decline a retrieval skill outcome stands for, and none for an answer", () => {
    expect(declineReasonOfSkillOutcome(SKILL_TURN_OUTCOME.RETRIEVAL_NO_CONTEXT)).toBe("content_gap");
    expect(declineReasonOfSkillOutcome(SKILL_TURN_OUTCOME.RETRIEVAL_OUT_OF_SCOPE)).toBe("out_of_scope");
    expect(declineReasonOfSkillOutcome(SKILL_TURN_OUTCOME.RETRIEVAL_UNAVAILABLE)).toBe("generation_unavailable");
    expect(declineReasonOfSkillOutcome(SKILL_TURN_OUTCOME.RETRIEVAL_GROUNDED)).toBeUndefined();
    expect(declineReasonOfSkillOutcome(SKILL_TURN_OUTCOME.ASSISTANT_CONVERSATIONAL)).toBeUndefined();
  });
});

describe("parseTestTurnFacts", () => {
  const stored: TestTurnFacts = {
    coverage: { coverage: "unanswered", reason: "insufficient_evidence" },
    grounding: "no_support", declineReason: "content_gap", routine: "none", citationCount: 0,
  };

  it("reads back what a turn stored", () => {
    expect(parseTestTurnFacts(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
  });

  it("reads an entry stored before facts existed as null", () => {
    expect(parseTestTurnFacts(undefined)).toBeNull();
    expect(parseTestTurnFacts(null)).toBeNull();
  });

  it("reads anything that is not a whole, known shape as null rather than guessing", () => {
    expect(parseTestTurnFacts({ ...stored, routine: "waiting" })).toBeNull();
    expect(parseTestTurnFacts({ ...stored, citationCount: -1 })).toBeNull();
    expect(parseTestTurnFacts({ ...stored, coverage: { coverage: "answered" } })).toBeNull();
    expect(parseTestTurnFacts("answered")).toBeNull();
  });
});
