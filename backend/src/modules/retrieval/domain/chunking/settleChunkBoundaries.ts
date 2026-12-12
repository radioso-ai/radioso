import type { ChunkOutput } from "./chunkingStrategy.js";
import { keepLinksWhole } from "./linkBoundaries.js";
import { keepWordsWhole } from "./wordBoundaries.js";

/**
 * Moves provider chunk boundaries off words and links. Words go first: a cut inside a URL then
 * backs up to the space before it. Links go second, so no later move can leave one cut.
 */
export const settleChunkBoundaries = (source: string, chunks: ChunkOutput[], chunkSize: number): ChunkOutput[] =>
  keepLinksWhole(source, keepWordsWhole(source, chunks), chunkSize);
