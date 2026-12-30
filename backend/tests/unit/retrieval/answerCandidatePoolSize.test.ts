import { describe, expect, it } from "vitest";

import {
  answerCandidatePoolSize,
  dateRangeLookupDepth,
  keepWithinReach,
  semanticBestOf,
} from "../../../src/modules/retrieval/domain/answerCandidatePool.js";
import { RETRIEVAL_BEHAVIOR } from "../../../src/shared/domain/behaviorConfig.js";

const { finalContextTopK } = RETRIEVAL_BEHAVIOR;
const { dateRangeListingContextTopK } = RETRIEVAL_BEHAVIOR.temporal;

describe("answerCandidatePoolSize", () => {
  it("raises a rerankTopK below the final context floor up to the floor", () => {
    expect(answerCandidatePoolSize(5)).toBe(finalContextTopK);
  });

  it("keeps a rerankTopK between the floor and the candidate limit as-is", () => {
    expect(answerCandidatePoolSize(30)).toBe(30);
  });

  it("caps a rerankTopK above the candidate limit at the candidate limit", () => {
    expect(answerCandidatePoolSize(80)).toBe(RETRIEVAL_BEHAVIOR.rerank.candidateLimit);
  });
});

describe("date listing passage limit", () => {
  it("fits a date listing's passages in the prompt token budget even at full passage size", () => {
    // The prompt selector estimates a passage at one token per four characters.
    const fullPassageTokens = Math.ceil(RETRIEVAL_BEHAVIOR.promptContextMaxCharsPerContext / 4);
    expect(dateRangeListingContextTopK * fullPassageTokens)
      .toBeLessThanOrEqual(RETRIEVAL_BEHAVIOR.promptContextTokenBudget);
    expect(dateRangeListingContextTopK).toBeGreaterThan(finalContextTopK);
  });
});

describe("dateRangeLookupDepth", () => {
  it("fetches a busy week of range passages, and never fewer than a raised answer pool can use", () => {
    expect(RETRIEVAL_BEHAVIOR.temporal.dateRangeLookupDepth).toBe(40);
    expect(dateRangeLookupDepth(5)).toBe(40);
    expect(dateRangeLookupDepth(45)).toBe(45);
    expect(dateRangeLookupDepth(80)).toBe(RETRIEVAL_BEHAVIOR.rerank.candidateLimit);
  });
});

describe("keepWithinReach", () => {
  const candidate = (chunkId: string, semanticScore: number) => ({ chunkId, semanticScore });
  const ids = (candidates: Array<{ chunkId: string }>) => candidates.map((entry) => entry.chunkId);

  it("leaves an order alone when its best semantic matches are already within reach", () => {
    const ordered = [
      candidate("term-1", 0),
      candidate("semantic-1", 0.8),
      candidate("term-2", 0),
      candidate("semantic-2", 0.7),
      candidate("term-3", 0),
    ];

    const result = keepWithinReach(ordered, { kept: semanticBestOf(ordered, 2), within: 4 });

    expect(ids(result.candidates)).toEqual(ids(ordered));
    expect(result.liftedCount).toBe(0);
  });

  it("moves a best semantic match ranked past the reach to its end, and shifts only what it displaces", () => {
    const ordered = [
      candidate("term-1", 0),
      candidate("semantic-2", 0.5),
      candidate("term-2", 0),
      candidate("term-3", 0),
      candidate("term-4", 0),
      candidate("semantic-1", 0.9),
      candidate("semantic-3", 0.2),
    ];

    const result = keepWithinReach(ordered, { kept: semanticBestOf(ordered, 2), within: 4 });

    expect(ids(result.candidates)).toEqual([
      "term-1",
      "semantic-2",
      "term-2",
      "semantic-1",
      "term-3",
      "term-4",
      "semantic-3",
    ]);
    expect(result.liftedCount).toBe(1);
  });

  it("keeps the order of several lifted matches, and counts only candidates semantic search found", () => {
    const ordered = [
      ...Array.from({ length: 5 }, (_, index) => candidate(`term-${index + 1}`, 0)),
      candidate("semantic-2", 0.6),
      candidate("semantic-1", 0.7),
    ];

    const result = keepWithinReach(ordered, { kept: semanticBestOf(ordered, 3), within: 4 });

    expect(ids(result.candidates)).toEqual([
      "term-1",
      "term-2",
      "semantic-2",
      "semantic-1",
      "term-3",
      "term-4",
      "term-5",
    ]);
    expect(result.liftedCount).toBe(2);
  });
});
