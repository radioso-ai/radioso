import { FenceTracker, quoteParts } from "./codeFences.js";

export interface MarkdownTableRow {
  startOffset: number;
  endOffset: number;
}

export interface MarkdownTable {
  startOffset: number;
  endOffset: number;
  /** The header line and the separator line, joined by a newline, as the document writes them. */
  headerBlock: string;
  rows: MarkdownTableRow[];
}

interface Line {
  text: string;
  startOffset: number;
  endOffset: number;
}

// Lines that open another block (heading, fence, quote, list item) end a table even when they hold a pipe.
const BLOCK_OPENER = /^ {0,3}(?:#{1,6}(?:\s|$)|`{3,}|~{3,}|>|[-*+]\s|\d{1,9}[.)]\s)/;
const SEPARATOR_CELL = /^\s*:?-+:?\s*$/;

/** Cells of a pipe-delimited line; a pipe escaped with a backslash belongs to its cell. */
const splitCells = (line: string): string[] => {
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === "\\" && index + 1 < line.length) {
      current += character + line[index + 1];
      index += 1;
    } else if (character === "|") {
      cells.push(current);
      current = "";
    } else {
      current += character;
    }
  }
  cells.push(current);

  const trimmed = line.trim();
  if (trimmed.startsWith("|")) cells.shift();
  if (cells.length > 0 && trimmed.endsWith("|") && !trimmed.endsWith("\\|")) cells.pop();
  return cells;
};

const hasPipe = (line: string): boolean => line.replace(/\\./g, "").includes("|");

const isSeparatorOf = (header: string, candidate: string): boolean => {
  if (!hasPipe(candidate)) return false;
  const cells = splitCells(candidate);
  return cells.length === splitCells(header).length && cells.every((cell) => SEPARATOR_CELL.test(cell));
};

const splitLines = (text: string): Line[] => {
  const lines: Line[] = [];
  let startOffset = 0;
  while (startOffset <= text.length) {
    const newline = text.indexOf("\n", startOffset);
    const lineEnd = newline === -1 ? text.length : newline;
    const endOffset = lineEnd > startOffset && text[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;
    lines.push({ text: text.slice(startOffset, endOffset), startOffset, endOffset });
    if (newline === -1) break;
    startOffset = newline + 1;
  }
  return lines;
};

/**
 * GitHub-flavoured Markdown pipe tables: a header line with at least one pipe,
 * then a separator line with the same number of cells, then rows up to the first
 * blank line or line without a pipe. Tables inside code fences are code.
 */
export const findMarkdownTables = (text: string): MarkdownTable[] => {
  const lines = splitLines(text);
  const tables: MarkdownTable[] = [];
  const fences = new FenceTracker();
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (fences.feed(line.text).code) {
      index += 1;
      continue;
    }

    const separator = lines[index + 1];
    const header = quoteParts(line.text);
    const separatorParts = separator ? quoteParts(separator.text) : null;
    if (
      !hasPipe(header.body)
      || !separator
      || !separatorParts
      || separatorParts.depth !== header.depth
      || !isSeparatorOf(header.body, separatorParts.body)
    ) {
      index += 1;
      continue;
    }

    // A quoted table keeps its rows in the same blockquote: rows share its depth.
    const isRow = (candidate: string): boolean => {
      const parts = quoteParts(candidate);
      return parts.depth === header.depth && parts.body.trim() !== "" && hasPipe(parts.body) && !BLOCK_OPENER.test(parts.body);
    };
    const rows: MarkdownTableRow[] = [];
    let next = index + 2;
    while (next < lines.length && isRow(lines[next].text)) {
      rows.push({ startOffset: lines[next].startOffset, endOffset: lines[next].endOffset });
      next += 1;
    }
    tables.push({
      startOffset: line.startOffset,
      endOffset: rows.at(-1)?.endOffset ?? separator.endOffset,
      headerBlock: `${line.text.trimEnd()}\n${separator.text.trimEnd()}`,
      rows,
    });
    index = next;
  }

  return tables;
};
