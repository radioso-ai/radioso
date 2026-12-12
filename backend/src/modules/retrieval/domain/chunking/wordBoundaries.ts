import type { ChunkOutput } from "./chunkingStrategy.js";
import { findLinkSpans } from "./linkBoundaries.js";

/** A chunk boundary moves at most this many characters to reach whitespace. */
export const MAX_WORD_BOUNDARY_SHIFT = 120;

const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u;
const WHITESPACE = /\s/;

/** The character that ends at `index` (exclusive), whole when it is an astral pair. */
const charBefore = (text: string, index: number): string => {
  if (index <= 0) return "";
  const code = text.charCodeAt(index - 1);
  const isLowSurrogate = code >= 0xdc00 && code <= 0xdfff;
  return isLowSurrogate && index >= 2 ? text.slice(index - 2, index) : text[index - 1];
};

/** The character that starts at `index`, whole when it is an astral pair. */
const charAt = (text: string, index: number): string => {
  if (index >= text.length) return "";
  const code = text.charCodeAt(index);
  const isHighSurrogate = code >= 0xd800 && code <= 0xdbff;
  return isHighSurrogate && index + 1 < text.length ? text.slice(index, index + 2) : text[index];
};

const isWordChar = (char: string): boolean => char !== "" && WORD_CHAR.test(char);

interface WorkingRange {
  chunk: ChunkOutput;
  start: number;
  end: number;
  moved: boolean;
  /** The provider shaped this chunk's content (a table's header rows): it is not a plain source slice. */
  shaped: boolean;
}

/**
 * Moves a chunk boundary that falls inside a word to the nearest whitespace, so a chunk does not
 * end in half a word. A word is a run of letters, digits and combining marks; a boundary is inside
 * one when such characters sit on both sides of it with nothing between.
 *
 * The boundary moves back to the closest whitespace within `MAX_WORD_BOUNDARY_SHIFT` characters,
 * and never past the start of its chunk. With none there, it moves forward to the end of the word
 * within the same bound, and never past the end of the next chunk. With no whitespace in either
 * direction (a long URL, or text written without spaces such as Chinese or Thai) the boundary stays
 * where the provider put it.
 *
 * Links belong to `keepLinksWhole`: a boundary inside a link is left for that pass, and a boundary
 * never moves into a link or across one, so the label before a URL stays with it.
 *
 * Like `keepLinksWhole`, it never drops or repeats text: offsets stay ordered, a moved chunk's
 * `content` is the source slice between its offsets, whitespace is trimmed from the edges it
 * creates, and chunks whose content is not a plain source slice (tables) and the boundaries next to
 * them stay exactly as the provider produced them. Each boundary looks at no more than
 * `2 * MAX_WORD_BOUNDARY_SHIFT` characters, so the work is linear in the number of chunks.
 */
export const keepWordsWhole = (source: string, chunks: ChunkOutput[]): ChunkOutput[] => {
  if (chunks.length < 2) {
    return chunks;
  }

  const spans = findLinkSpans(source);
  const ranges: WorkingRange[] = chunks.map((chunk) => ({
    chunk,
    start: chunk.startOffset,
    end: chunk.endOffset,
    moved: false,
    shaped: chunk.content !== source.slice(chunk.startOffset, chunk.endOffset),
  }));

  for (let index = 0; index < ranges.length - 1; index += 1) {
    const current = ranges[index];
    const next = ranges[index + 1];
    if (current.shaped || next.shaped || current.end !== next.start) {
      continue;
    }
    if (!isWordChar(charBefore(source, current.end)) || !isWordChar(charAt(source, current.end))) {
      continue;
    }

    const neighbours = linkNeighbours(spans, current.end);
    if (neighbours.inside) {
      continue;
    }

    const cut = findWhitespaceCut(source, current, next, neighbours);
    if (cut === null) {
      continue;
    }
    current.end = cut.end;
    next.start = cut.nextStart;
    current.moved = true;
    next.moved = true;
  }

  if (!ranges.some((range) => range.moved)) {
    return chunks;
  }

  return ranges.map((range, chunkIndex) => {
    if (!range.moved) {
      return range.chunk.chunkIndex === chunkIndex ? range.chunk : { ...range.chunk, chunkIndex };
    }
    return {
      chunkIndex,
      content: source.slice(range.start, range.end),
      startOffset: range.start,
      endOffset: range.end,
    };
  });
};

const findWhitespaceCut = (
  source: string,
  current: WorkingRange,
  next: WorkingRange,
  links: { previousEnd: number; nextStart: number },
): { end: number; nextStart: number } | null => {
  const boundary = current.end;

  // Back: the last whitespace before the boundary, leaving the current chunk non-empty.
  const backLimit = Math.max(current.start + 1, boundary - MAX_WORD_BOUNDARY_SHIFT, links.previousEnd);
  for (let i = boundary - 1; i >= backLimit; i -= 1) {
    if (WHITESPACE.test(source[i])) {
      let end = i;
      while (end > current.start && WHITESPACE.test(source[end - 1])) end -= 1;
      if (end > current.start) {
        return { end, nextStart: i + 1 };
      }
      break;
    }
  }

  // Forward: the first whitespace after the boundary, leaving the next chunk non-empty.
  const forwardLimit = Math.min(next.end - 1, boundary + MAX_WORD_BOUNDARY_SHIFT, links.nextStart - 1);
  for (let i = boundary; i <= forwardLimit; i += 1) {
    if (WHITESPACE.test(source[i])) {
      let nextStart = i;
      while (nextStart < next.end && WHITESPACE.test(source[nextStart])) nextStart += 1;
      if (nextStart < next.end) {
        return { end: i, nextStart };
      }
      break;
    }
  }

  return null;
};

/**
 * Where the links around `boundary` are: whether it falls inside one, the end of the last link
 * that starts before it, and the start of the first link at or after it. Binary search, so each
 * boundary costs logarithmic time in the number of links.
 */
const linkNeighbours = (
  spans: Array<{ start: number; end: number }>,
  boundary: number,
): { inside: boolean; previousEnd: number; nextStart: number } => {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (spans[mid].start < boundary) low = mid + 1;
    else high = mid;
  }
  const previous = low > 0 ? spans[low - 1] : undefined;
  const following = spans[low];
  return {
    inside: previous !== undefined && previous.end > boundary,
    previousEnd: previous?.end ?? 0,
    nextStart: following?.start ?? Number.POSITIVE_INFINITY,
  };
};
