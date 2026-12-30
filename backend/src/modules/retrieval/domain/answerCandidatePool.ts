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

interface SemanticallyRanked {
  semanticScore: number;
  semanticRank?: number;
  visitorQuestionRank?: number;
}

const UNRANKED = Number.MAX_SAFE_INTEGER;

/** The `count` candidates semantic search ranks closest to the question, closest first. */
export const semanticBestOf = <T extends SemanticallyRanked>(
  candidates: readonly T[],
  count: number,
): T[] =>
  candidates
    .filter((candidate) => candidate.semanticScore > 0)
    .sort((left, right) =>
      (left.semanticRank ?? UNRANKED) - (right.semanticRank ?? UNRANKED) || right.semanticScore - left.semanticScore)
    .slice(0, count);

const visitorQuestionBestOf = <T extends SemanticallyRanked>(candidates: readonly T[], count: number): T[] =>
  candidates
    .filter((candidate) => candidate.visitorQuestionRank !== undefined)
    .sort((left, right) => (left.visitorQuestionRank ?? UNRANKED) - (right.visitorQuestionRank ?? UNRANKED))
    .slice(0, count);

/**
 * The candidates an answer keeps room for wherever the ranked order puts them: the closest
 * matches to the visitor's own words when they were searched beside a rewrite, and, in a
 * lexical-preferred shape, the closest matches of the turn's semantic search.
 */
export const candidatesKeptInAnswer = <T extends SemanticallyRanked>(
  candidates: readonly T[],
  options: { lexicalPreferred: boolean },
): T[] => {
  const { semanticBestKeptInAnswer, visitorQuestionBestKeptInAnswer } = RETRIEVAL_BEHAVIOR.hybrid;
  return [...new Set([
    ...(options.lexicalPreferred ? semanticBestOf(candidates, semanticBestKeptInAnswer) : []),
    ...visitorQuestionBestOf(candidates, visitorQuestionBestKeptInAnswer),
  ])];
};

/**
 * Keeps the `kept` candidates within the first `within` places of a ranked order. One ranked
 * further down moves up to the end of that span, after the candidates already there; the
 * candidates it displaces move down just past it, and every other candidate keeps its relative
 * order. A lexical-preferred shape's term hits still lead the answer pool, but they cannot push
 * the question's closest semantic matches out of it.
 */
export const keepWithinReach = <T>(
  candidates: readonly T[],
  options: { kept: readonly T[]; within: number },
): { candidates: T[]; liftedCount: number } => {
  const kept = new Set(options.kept);
  const others = candidates.filter((candidate) => !kept.has(candidate));
  const othersWithin = new Set(others.slice(0, Math.max(0, options.within - kept.size)));
  const liftedCount = candidates.slice(options.within).filter((candidate) => kept.has(candidate)).length;
  return {
    candidates: [
      ...candidates.filter((candidate) => kept.has(candidate) || othersWithin.has(candidate)),
      ...others.filter((candidate) => !othersWithin.has(candidate)),
    ],
    liftedCount,
  };
};
