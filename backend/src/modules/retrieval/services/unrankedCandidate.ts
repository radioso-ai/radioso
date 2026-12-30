import type { RetrievalSource, RetrievedCandidate } from "../domain/retrievalPipelineTypes.js";
import type { RetrievedChunk } from "../domain/vectorSearch.js";
import { clampNormalizedScore } from "./candidateScoring.js";
import { buildRetrievalText } from "./searchTextRenderer.js";

/** A chunk only a search outside candidate fusion found, as a candidate with the score that search gives it. */
export const toUnrankedCandidate = (
  chunk: RetrievedChunk,
  from: { source: RetrievalSource; score: number },
): RetrievedCandidate => {
  const fusedScore = clampNormalizedScore(from.score);
  return {
    ...chunk,
    retrievalSources: [from.source],
    retrievalText: chunk.searchText ?? buildRetrievalText({ title: chunk.title, content: chunk.content }),
    semanticScore: 0,
    lexicalScore: 0,
    fusedScore,
    similarity: fusedScore,
    attributeMatchScore: 0,
  };
};

/** Marks a ranked candidate that a search outside candidate fusion also found. */
export const addCandidateSource = (candidate: RetrievedCandidate, source: RetrievalSource): RetrievedCandidate => ({
  ...candidate,
  retrievalSources: candidate.retrievalSources.includes(source)
    ? candidate.retrievalSources
    : [...candidate.retrievalSources, source],
});
