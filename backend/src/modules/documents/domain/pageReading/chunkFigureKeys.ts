import type { FigureSpan } from "./figureMarkers.js";

/**
 * The chunk-metadata key naming the pictures a chunk's text carries the reading of. A picture is
 * anchored to one chunk, but a long reading spans several; every chunk it covers names its key
 * here, so an answer that cites any of them can show the picture.
 */
export const FIGURE_KEYS_METADATA_KEY = "figureKeys";

/** The chunk's metadata plus the key of every figure its text overlaps; the shared metadata is never mutated. */
export const withChunkFigureKeys = (
  metadata: Record<string, unknown>,
  chunk: { startOffset: number; endOffset: number },
  spans: readonly FigureSpan[],
): Record<string, unknown> => {
  const keys = [...new Set(spans
    .filter((span) => chunk.startOffset < span.end && span.start < chunk.endOffset)
    .flatMap((span) => (span.key ? [span.key] : [])))];
  return keys.length === 0 ? metadata : { ...metadata, [FIGURE_KEYS_METADATA_KEY]: keys };
};

/** The chunk metadata without the figure keys, for prompts that read metadata as plain facts. */
export const withoutFigureKeys = (metadata: Record<string, unknown>): Record<string, unknown> =>
  FIGURE_KEYS_METADATA_KEY in metadata
    ? Object.fromEntries(Object.entries(metadata).filter(([key]) => key !== FIGURE_KEYS_METADATA_KEY))
    : metadata;
