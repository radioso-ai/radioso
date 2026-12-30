import { RETRIEVAL_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";

/** The most passages any answer prompt holds. */
export const maxAnswerContextPassages = Math.max(
  RETRIEVAL_BEHAVIOR.finalContextTopK,
  RETRIEVAL_BEHAVIOR.temporal.dateRangeListingContextTopK,
);

/**
 * The document a passage counts against for the answer's `promptContextMaxPerDocument` limit:
 * passages under one title count together, and a passage with no title counts by its document.
 */
export const answerDocumentKey = (passage: { title: string; documentId: string }): string => {
  const titleKey = passage.title.replace(/\s+/g, " ").trim().toLowerCase();
  return titleKey ? `title:${titleKey}` : `document:${passage.documentId}`;
};

/**
 * How many fused candidates stay in play for the answer: at least enough to fill the answer's
 * prompt context target (`contextTopK`, by default `finalContextTopK`), raised further by the
 * operator's rerank top K, but never past the reranker's candidate limit. This is the single
 * pool size every later stage (reranking when enabled, or the fused order when it isn't) draws
 * from — raising `vectorTopK` alone cannot grow it.
 */
export const answerCandidatePoolSize = (
  rerankTopK: number,
  contextTopK: number = RETRIEVAL_BEHAVIOR.finalContextTopK,
): number =>
  Math.min(
    Math.max(rerankTopK, contextTopK),
    RETRIEVAL_BEHAVIOR.rerank.candidateLimit,
  );

/**
 * How many passages a requested-range lookup fetches: `temporal.dateRangeLookupDepth`, or more
 * when an operator-raised rerank top K gives the answer pool room for more.
 */
export const dateRangeLookupDepth = (rerankTopK: number): number =>
  Math.max(
    RETRIEVAL_BEHAVIOR.temporal.dateRangeLookupDepth,
    answerCandidatePoolSize(rerankTopK, RETRIEVAL_BEHAVIOR.temporal.dateRangeListingContextTopK),
  );

/** The `count` candidates semantic search ranks closest to the question, closest first. */
export const semanticBestOf = <T extends { semanticScore: number }>(
  candidates: readonly T[],
  count: number,
): T[] =>
  candidates
    .filter((candidate) => candidate.semanticScore > 0)
    .sort((left, right) => right.semanticScore - left.semanticScore)
    .slice(0, count);

/**
 * Keeps the `count` candidates semantic search ranks closest to the question within the first
 * `within` places of a ranked order. One ranked further down moves up to the end of that span,
 * after the candidates already there; the candidates it displaces move down just past it, and
 * every other candidate keeps its relative order. A lexical-preferred shape's term hits still
 * lead the answer pool, but they cannot push the question's closest semantic matches out of it.
 */
export const keepSemanticBest = <T extends { semanticScore: number }>(
  candidates: readonly T[],
  options: { count: number; within: number },
): { candidates: T[]; liftedCount: number } => {
  const best = new Set(semanticBestOf(candidates, options.count));
  const others = candidates.filter((candidate) => !best.has(candidate));
  const othersWithin = new Set(others.slice(0, Math.max(0, options.within - best.size)));
  const liftedCount = candidates.slice(options.within).filter((candidate) => best.has(candidate)).length;
  return {
    candidates: [
      ...candidates.filter((candidate) => best.has(candidate) || othersWithin.has(candidate)),
      ...others.filter((candidate) => !othersWithin.has(candidate)),
    ],
    liftedCount,
  };
};
