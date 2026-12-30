import type { RetrievedCandidate } from "../domain/retrievalPipelineTypes.js";
import type { RetrievedChunk } from "../domain/vectorSearch.js";
import { scoreCorroboratingRank } from "./candidateScoring.js";
import { addCandidateSource, toUnrankedCandidate } from "./unrankedCandidate.js";

const VISITOR_QUESTION_SOURCE = "visitor_question" as const;

/**
 * Joins the `count` closest hits of the visitor's own words to the turn's ranked candidates. One
 * the ranking already holds is marked where it stands; the others follow the whole ranking, so
 * no ranked candidate moves. Further hits are left out.
 */
export const joinVisitorQuestionBest = (
  ranked: readonly RetrievedCandidate[],
  hits: readonly RetrievedChunk[],
  count: number,
): RetrievedCandidate[] => {
  const best = [...hits].sort((left, right) => right.similarity - left.similarity).slice(0, count);
  const rankByChunkId = new Map(best.map((hit, index) => [hit.chunkId, index + 1]));
  const rankedChunkIds = new Set(ranked.map((candidate) => candidate.chunkId));
  return [
    ...ranked.map((candidate) => {
      const visitorQuestionRank = rankByChunkId.get(candidate.chunkId);
      return visitorQuestionRank === undefined
        ? candidate
        : { ...addCandidateSource(candidate, VISITOR_QUESTION_SOURCE), visitorQuestionRank };
    }),
    ...best.flatMap((hit, index) => rankedChunkIds.has(hit.chunkId) ? [] : [{
      ...toUnrankedCandidate(hit, { source: VISITOR_QUESTION_SOURCE, score: scoreCorroboratingRank(index + 1) }),
      visitorQuestionRank: index + 1,
    }]),
  ];
};

/** Whether the candidate is one of the closest hits of the visitor's own words. */
export const isVisitorQuestionBest = (candidate: Pick<RetrievedCandidate, "visitorQuestionRank">): boolean =>
  candidate.visitorQuestionRank !== undefined;

/** Whether only the visitor's own words found the candidate, so it has no place in the ranking. */
export const isFoundOnlyByVisitorQuestion = (
  candidate: Pick<RetrievedCandidate, "visitorQuestionRank" | "retrievalSources">,
): boolean =>
  isVisitorQuestionBest(candidate)
  && candidate.retrievalSources.every((source) => source === VISITOR_QUESTION_SOURCE);
