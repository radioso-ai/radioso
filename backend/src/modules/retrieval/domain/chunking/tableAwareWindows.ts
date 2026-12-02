import type { ChunkOutput } from "./chunkingStrategy.js";
import { findMarkdownTables, type MarkdownTable } from "./markdownTables.js";

type Span = Pick<ChunkOutput, "startOffset" | "endOffset">;
type Piece = Span & { content: string };

/**
 * Reshapes text windows so no Markdown table is cut mid-table.
 *
 * - A window that cuts a table is clipped to the text outside it, so the table
 *   is never half in one chunk and half in the next.
 * - A table that fits `maxChars` becomes one chunk, unless a window already
 *   holds all of it.
 * - A larger table splits only between rows, and every chunk after the first
 *   opens with the table's header and separator lines, so a row's values keep
 *   their column names. The header counts toward `maxChars`.
 *
 * A continuation chunk's `content` is the header followed by its rows, so it is
 * not a slice of `text`; its offsets are the real span of those rows. A single
 * row too long for `maxChars` stays whole, without a repeated header when the
 * header would not fit beside it.
 */
export const keepTablesWhole = (text: string, windows: readonly Span[], maxChars: number): ChunkOutput[] => {
  const tables = findMarkdownTables(text);
  const plain = (span: Span): Piece => ({ ...span, content: text.slice(span.startOffset, span.endOffset) });

  if (tables.length === 0) {
    return reindex(windows.map(plain));
  }

  let remaining = windows.map((window) => ({ ...window }));
  for (const table of tables) {
    remaining = remaining.flatMap((window) => clipAround(text, window, table));
  }

  const pieces: Piece[] = remaining.map(plain);
  for (const table of tables) {
    const held = remaining.some((window) => window.startOffset <= table.startOffset && window.endOffset >= table.endOffset);
    if (!held) pieces.push(...tablePieces(text, table, maxChars));
  }

  return reindex(pieces.sort((left, right) => left.startOffset - right.startOffset || left.endOffset - right.endOffset));
};

const reindex = (pieces: Piece[]): ChunkOutput[] => pieces.map((piece, chunkIndex) => ({ chunkIndex, ...piece }));

/** The parts of a window that lie outside a table it only partly covers; a window that holds the table whole or misses it is returned as is. */
const clipAround = (text: string, window: Span, table: MarkdownTable): Span[] => {
  const overlaps = window.startOffset < table.endOffset && window.endOffset > table.startOffset;
  const holds = window.startOffset <= table.startOffset && window.endOffset >= table.endOffset;
  if (!overlaps || holds) return [window];

  const clipped: Span[] = [];
  if (window.startOffset < table.startOffset) clipped.push({ startOffset: window.startOffset, endOffset: table.startOffset });
  if (window.endOffset > table.endOffset) clipped.push({ startOffset: table.endOffset, endOffset: window.endOffset });
  return clipped.flatMap((span) => trimWhitespace(text, span));
};

const trimWhitespace = (text: string, span: Span): Span[] => {
  let { startOffset, endOffset } = span;
  while (startOffset < endOffset && /\s/.test(text[startOffset])) startOffset += 1;
  while (endOffset > startOffset && /\s/.test(text[endOffset - 1])) endOffset -= 1;
  return startOffset < endOffset ? [{ startOffset, endOffset }] : [];
};

const tablePieces = (text: string, table: MarkdownTable, maxChars: number): Piece[] => {
  if (table.endOffset - table.startOffset <= maxChars || table.rows.length === 0) {
    return [{ startOffset: table.startOffset, endOffset: table.endOffset, content: text.slice(table.startOffset, table.endOffset) }];
  }

  const pieces: Piece[] = [];
  const headerCost = table.headerBlock.length + 1;
  let rowIndex = 0;
  let first = true;

  while (rowIndex < table.rows.length) {
    // A first chunk starts at the table itself, so its header is the text's own.
    const leading = first ? table.rows[0].startOffset - table.startOffset : headerCost;
    const startOffset = table.rows[rowIndex].startOffset;
    let last = rowIndex;
    while (
      last + 1 < table.rows.length
      && leading + table.rows[last + 1].endOffset - startOffset <= maxChars
    ) {
      last += 1;
    }

    const endOffset = table.rows[last].endOffset;
    const rowsFit = leading + endOffset - startOffset <= maxChars;
    if (first) {
      pieces.push({ startOffset: table.startOffset, endOffset, content: text.slice(table.startOffset, endOffset) });
    } else if (rowsFit) {
      pieces.push({ startOffset, endOffset, content: `${table.headerBlock}\n${text.slice(startOffset, endOffset)}` });
    } else {
      pieces.push({ startOffset, endOffset, content: text.slice(startOffset, endOffset) });
    }
    first = false;
    rowIndex = last + 1;
  }

  return pieces;
};
