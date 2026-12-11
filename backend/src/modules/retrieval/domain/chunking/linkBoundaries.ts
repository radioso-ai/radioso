import type { ChunkOutput } from "./chunkingStrategy.js";

interface LinkSpan {
  start: number;
  end: number;
}

/**
 * URL-legal ASCII (RFC 3986 unreserved, reserved and `%`) minus brackets and parentheses, which
 * delimit Markdown links. Whitespace, `|`, `<`, `>`, quotes and non-ASCII text end a URL.
 */
const URL_CHARS = String.raw`[A-Za-z0-9\-._~:/?#@!$&'*+,;=%]`;

/**
 * Links in prose, found by syntax alone: a Markdown link or image `[text](target)`, an
 * autolink `<scheme://...>`, or a bare `scheme://...` run of URL characters (without trailing
 * sentence punctuation). Alternatives are tried left to right, so a bare URL used as link text
 * belongs to its enclosing Markdown link.
 * Every quantifier ahead of a literal is bounded and stops at the next opener, so the work per
 * start position is constant and a long run with no match cannot make a scan quadratic.
 */
const LINK_PATTERN = new RegExp(
  String.raw`!?\[[^[\]\n]{0,300}\]\(${URL_CHARS}{0,2000}(?:\s+(?:"[^"\n]{0,500}"|'[^'\n]{0,500}'))?\)` +
    String.raw`|<[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/${URL_CHARS}{0,2000}>` +
    String.raw`|[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/${URL_CHARS}+(?<![.,;:!?'*])`,
  "g",
);

/** A chunk may always grow by this many characters to keep a link whole. */
const MIN_OVERFLOW_CHARS = 256;
/** Past that floor, a chunk may grow by up to this share of the configured chunk size. */
const OVERFLOW_RATIO = 0.5;

export const findLinkSpans = (text: string): LinkSpan[] =>
  Array.from(text.matchAll(LINK_PATTERN), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));

interface WorkingRange {
  chunk: ChunkOutput;
  start: number;
  end: number;
  moved: boolean;
  /** The provider shaped this chunk's content (a table's header rows): it is not a plain source slice. */
  shaped: boolean;
}

/**
 * Moves chunk boundaries out of links so a link is never cut between two chunks and the
 * text that introduces it keeps it. A boundary inside a link moves to the link's end when
 * that grows the chunk by at most `max(256, 0.5 * chunkSize)` characters, else to the link's
 * start, so the whole link opens the next chunk. A link that starts at the chunk's own start
 * and is too long to extend over is left as the provider cut it.
 *
 * Text is never dropped or repeated: offsets stay ordered, a moved chunk's `content` is the
 * source slice between its offsets, and a chunk emptied by the move is removed. Chunks whose
 * content is not a plain source slice (table chunks carry their header rows) and the boundaries
 * next to them stay exactly as the provider produced them.
 */
export const keepLinksWhole = (source: string, chunks: ChunkOutput[], chunkSize: number): ChunkOutput[] => {
  const spans = findLinkSpans(source);
  if (spans.length === 0 || chunks.length < 2) {
    return chunks;
  }

  const maxOverflow = Math.max(MIN_OVERFLOW_CHARS, Math.floor(chunkSize * OVERFLOW_RATIO));
  const ranges: WorkingRange[] = chunks.map((chunk) => ({
    chunk,
    start: chunk.startOffset,
    end: chunk.endOffset,
    moved: false,
    shaped: chunk.content !== source.slice(chunk.startOffset, chunk.endOffset),
  }));
  let spanIndex = 0;

  for (let index = 0; index < ranges.length - 1; index += 1) {
    const current = ranges[index];
    // Chunk ends only move forward, so spans that finished before this end never matter again.
    while (spanIndex < spans.length && spans[spanIndex].end <= current.end) {
      spanIndex += 1;
    }
    const span = spans[spanIndex];
    if (!span || span.start >= current.end || current.shaped) {
      continue;
    }

    if (span.end - current.end <= maxOverflow) {
      if (rangesCoveredBy(ranges, index + 1, span.end).some((range) => range.shaped)) {
        continue;
      }
      current.end = span.end;
      current.moved = true;
      dropRangesBefore(ranges, index + 1, source, span.end);
    } else if (span.start > current.start && !ranges[index + 1].shaped) {
      current.end = trimEnd(source, current.start, span.start);
      current.moved = true;
      const next = ranges[index + 1];
      next.start = Math.min(next.start, span.start);
      next.moved = true;
    }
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

/** The ranges from `index` on that start before `offset`. */
const rangesCoveredBy = (ranges: WorkingRange[], index: number, offset: number): WorkingRange[] => {
  const covered: WorkingRange[] = [];
  for (let i = index; i < ranges.length && ranges[i].start < offset; i += 1) {
    covered.push(ranges[i]);
  }
  return covered;
};

/** Starts the range at `index` no earlier than `offset` (past whitespace), removing ranges it empties. */
const dropRangesBefore = (ranges: WorkingRange[], index: number, source: string, offset: number): void => {
  while (index < ranges.length) {
    const range = ranges[index];
    if (range.start >= offset && !/\s/.test(source[range.start] ?? "")) {
      return;
    }
    range.start = Math.max(range.start, offset);
    range.moved = true;
    while (range.start < range.end && /\s/.test(source[range.start] ?? "")) {
      range.start += 1;
    }
    if (range.start < range.end) {
      return;
    }
    ranges.splice(index, 1);
  }
};

const trimEnd = (source: string, start: number, end: number): number => {
  let trimmed = end;
  while (trimmed > start && /\s/.test(source[trimmed - 1] ?? "")) {
    trimmed -= 1;
  }
  return trimmed;
};
