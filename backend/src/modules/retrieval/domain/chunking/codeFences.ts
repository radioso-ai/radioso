// Each `>` may follow up to three spaces and be followed by one space or tab, as CommonMark reads a quote.
const QUOTE_PREFIX = /^(?: {0,3}>[ \t]?)+/;
const FENCE_OPENING = /^ {0,3}(`{3,}|~{3,})(.*)$/;
// A closer carries nothing but whitespace after its marker (as `FENCE_CLOSE` in `markdownSplitBoundary.ts`).
const FENCE_CLOSING = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** A line split into its blockquote depth (how many `>` open it) and the text after them. */
export const quoteParts = (line: string): { depth: number; body: string } => {
  const prefix = QUOTE_PREFIX.exec(line)?.[0] ?? "";
  return { depth: prefix.split(">").length - 1, body: line.slice(prefix.length) };
};

interface FenceLineState {
  /** The line belongs to a fenced code block: its opener, its content or its closer. */
  code: boolean;
  opens: boolean;
  closes: boolean;
  /** A fence left open by earlier lines ended with its blockquote, just before this line. */
  endedBefore: boolean;
}

/**
 * Follows fenced code blocks line by line, at the top level and inside blockquotes. A quoted fence
 * is code only while its quote lasts: it closes on a matching closer (same character, at least as
 * long) at its own quote depth, or when a line leaves the quote.
 */
export class FenceTracker {
  private open: { marker: string; depth: number } | null = null;

  feed(line: string): FenceLineState {
    const { depth, body } = quoteParts(line);
    let endedBefore = false;

    if (this.open) {
      if (depth >= this.open.depth) {
        const closer = depth === this.open.depth ? FENCE_CLOSING.exec(body)?.[1] : undefined;
        const closes = closer !== undefined && closer[0] === this.open.marker[0] && closer.length >= this.open.marker.length;
        if (closes) this.open = null;
        return { code: true, opens: false, closes, endedBefore };
      }
      this.open = null;
      endedBefore = true;
    }
    const opening = FENCE_OPENING.exec(body);
    // A backtick fence's info string cannot hold a backtick: such a line is inline code, not a fence.
    const marker = opening && !(opening[1][0] === "`" && opening[2].includes("`")) ? opening[1] : null;
    if (marker) {
      this.open = { marker, depth };
      return { code: true, opens: true, closes: false, endedBefore };
    }
    return { code: false, opens: false, closes: false, endedBefore };
  }
}

/** [start, end) offsets of the fenced code blocks in `text`; a fence left open runs to the end of its quote, or of the text. */
export const findFencedCodeRanges = (text: string): Array<readonly [number, number]> => {
  const blocks: Array<readonly [number, number]> = [];
  const tracker = new FenceTracker();
  let openedAt: number | null = null;
  let previousLineEnd = 0;
  let lineStart = 0;
  while (lineStart <= text.length) {
    const newline = text.indexOf("\n", lineStart);
    const lineEnd = newline < 0 ? text.length : newline;
    const state = tracker.feed(text.slice(lineStart, lineEnd));
    if (state.endedBefore && openedAt !== null) {
      blocks.push([openedAt, previousLineEnd]);
      openedAt = null;
    }
    if (state.opens) openedAt = lineStart;
    if (state.closes && openedAt !== null) {
      blocks.push([openedAt, lineEnd]);
      openedAt = null;
    }
    previousLineEnd = lineEnd;
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  if (openedAt !== null) blocks.push([openedAt, text.length]);
  return blocks;
};
