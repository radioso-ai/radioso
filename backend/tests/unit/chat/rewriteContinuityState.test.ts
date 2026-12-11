import { describe, expect, it } from "vitest";

import {
  buildRewriteContinuityState,
  normalizeRewriteContinuityState,
} from "../../../src/modules/chat/services/rewriteContinuityState.js";
import type {
  RetrievalExecutionDiagnostics,
  RewriteContinuityState,
  StructuredRewriteResult,
} from "../../../src/modules/retrieval/public.js";

const MARCH = { dateFrom: "2027-03-01", dateTo: "2027-03-31" };
const APRIL = { dateFrom: "2027-04-01", dateTo: "2027-04-30" };

const rewrite = (overrides: Partial<StructuredRewriteResult> = {}): StructuredRewriteResult => ({
  rewrittenQuery: "workshops",
  turnKind: "fresh_subject",
  proposedActiveSubject: "workshops",
  relatedEntities: [],
  unresolved: false,
  confidence: 0.9,
  ...overrides,
});

const diagnostics = (overrides: Partial<RetrievalExecutionDiagnostics> = {}): RetrievalExecutionDiagnostics => ({
  rewriteStatus: "applied",
  rerankStatus: "skipped",
  originalCandidateCount: 0,
  rewrittenCandidateCount: 0,
  normalizedCandidateCount: 0,
  finalContextCount: 0,
  candidateFallbackApplied: false,
  fallbackApplied: false,
  ...overrides,
});

const previousState: RewriteContinuityState = {
  activeSubject: "workshops",
  relatedEntities: [],
  groundedTitles: [],
  requestedDateRange: MARCH,
};

describe("rewrite continuity state: the period the latest request resolved to", () => {
  it("records the period a turn's rewrite resolved", () => {
    const state = buildRewriteContinuityState({
      diagnostics: diagnostics({ rewriteRan: true, rewriteProposal: rewrite({ requestedDateRange: MARCH }) }),
      citations: [],
    });

    expect(state?.requestedDateRange).toEqual(MARCH);
  });

  it("replaces the earlier period with the one the latest rewrite resolved", () => {
    const state = buildRewriteContinuityState({
      previousState,
      diagnostics: diagnostics({ rewriteRan: true, rewriteProposal: rewrite({ requestedDateRange: APRIL }) }),
      citations: [],
    });

    expect(state?.requestedDateRange).toEqual(APRIL);
  });

  it("clears the period when the latest rewrite resolved none", () => {
    const state = buildRewriteContinuityState({
      previousState,
      diagnostics: diagnostics({ rewriteRan: true, rewriteProposal: rewrite() }),
      citations: [],
    });

    expect(state).toBeDefined();
    expect(state?.requestedDateRange).toBeUndefined();
  });

  it("clears the period when the turn rewrote nothing, so it is always the latest request's own", () => {
    const skipped = buildRewriteContinuityState({
      previousState,
      diagnostics: diagnostics({ rewriteStatus: "skipped", rewriteRan: false }),
      citations: [],
    });
    // A direct reply's or a routine step's diagnostics carry a placeholder proposal, but no rewrite ran.
    const direct = buildRewriteContinuityState({
      previousState,
      diagnostics: diagnostics({ rewriteStatus: "skipped", retrievalSkipped: true, rewriteRan: false, rewriteProposal: rewrite() }),
      citations: [],
    });
    const failed = buildRewriteContinuityState({
      previousState,
      diagnostics: diagnostics({ rewriteStatus: "fallback", rewriteRan: true }),
      citations: [],
    });

    for (const state of [skipped, direct, failed]) {
      expect(state).toBeDefined();
      expect(state?.requestedDateRange).toBeUndefined();
    }
  });

  it("keeps a state that holds only a period", () => {
    const state = buildRewriteContinuityState({
      diagnostics: diagnostics({ rewriteRan: true, rewriteProposal: rewrite({ proposedActiveSubject: undefined, requestedDateRange: MARCH }) }),
      citations: [],
    });

    expect(state).toEqual({ activeSubject: undefined, relatedEntities: [], groundedTitles: [], requestedDateRange: MARCH });
  });

  it("drops a period that is not a usable date range", () => {
    const state = buildRewriteContinuityState({
      previousState,
      diagnostics: diagnostics({
        rewriteRan: true,
        rewriteProposal: rewrite({ requestedDateRange: { dateFrom: "2027-03-31", dateTo: "2027-03-01" } }),
      }),
      citations: [],
    });

    expect(state?.requestedDateRange).toBeUndefined();
  });
});

describe("normalizeRewriteContinuityState requested date range", () => {
  it("reads a stored period back", () => {
    expect(normalizeRewriteContinuityState({ groundedTitles: [], requestedDateRange: MARCH })).toEqual({
      activeSubject: undefined,
      relatedEntities: [],
      groundedTitles: [],
      requestedDateRange: MARCH,
    });
  });

  it.each([
    ["a malformed date", { dateFrom: "2027-02-30", dateTo: "2027-03-31" }],
    ["an inverted range", { dateFrom: "2027-03-31", dateTo: "2027-03-01" }],
    ["a runaway range", { dateFrom: "2020-01-01", dateTo: "2029-12-31" }],
    ["a string", "2027-03"],
  ])("drops a stored period that is %s", (_label, requestedDateRange) => {
    const state = normalizeRewriteContinuityState({ activeSubject: "workshops", requestedDateRange });

    expect(state).toEqual({ activeSubject: "workshops", relatedEntities: [], groundedTitles: [] });
  });

  it("reads a state written before it carried a period", () => {
    expect(normalizeRewriteContinuityState({ activeSubject: "workshops", groundedTitles: [] })?.requestedDateRange).toBeUndefined();
  });
});
