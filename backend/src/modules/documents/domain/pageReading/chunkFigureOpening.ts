import type { FigureSpan } from "./figureMarkers.js";

/**
 * A chunk's text, opened with its figure's description when the chunk was cut from inside the
 * figure past that line (a long table's later rows, the last of its labels), so a chunk holding
 * only those still says which figure it reads. The description is repeated as a line of the same
 * quote; the chunk's offsets stay the span of its own text, as a table's continuation chunk repeats
 * the table's header. A chunk holding any of the description, a chunk of a figure without one, and
 * a chunk starting outside every figure keep their text as it is.
 */
export const withFigureOpening = (chunk: { content: string; startOffset: number }, figures: readonly FigureSpan[]): string => {
  const opening = figures.find((figure) => figure.opening && figure.opening.end <= chunk.startOffset && chunk.startOffset < figure.end)?.opening;
  return opening ? `${opening.line}\n>\n${chunk.content}` : chunk.content;
};
