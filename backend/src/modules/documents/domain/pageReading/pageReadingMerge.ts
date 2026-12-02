import { normalizeText, type PdfPageBox, type PdfPageLayout, type PdfTextRun } from "@radioso/document-parser";

import type { PageReadingBlock } from "../../../../shared/domain/documentPageReading.js";
import { figureMarker, pageMarker } from "./figureMarkers.js";

/**
 * A reading's block and a picture or a grid on the page are the same thing when this share of the
 * smaller of the two boxes overlaps: a model's box is rough, but it lands on what it describes.
 */
const MIN_OVERLAP = 0.3;

interface Insertion {
  textOffset: number;
  top: number;
  text: string;
}

const area = (box: PdfPageBox): number => Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top);

const overlapShare = (left: PdfPageBox, right: PdfPageBox): number => {
  const intersection = area({
    left: Math.max(left.left, right.left),
    top: Math.max(left.top, right.top),
    right: Math.min(left.right, right.right),
    bottom: Math.min(left.bottom, right.bottom),
  });
  const smaller = Math.min(area(left), area(right));
  return smaller > 0 ? intersection / smaller : 0;
};

/** A reading's box, given as shares of the page, in the page's points. */
const onPage = (block: PageReadingBlock, page: PdfPageLayout): PdfPageBox => ({
  left: block.box.left * page.width,
  top: block.box.top * page.height,
  right: block.box.right * page.width,
  bottom: block.box.bottom * page.height,
});

/**
 * Where a block covering `box` goes in its page's text: before the first run below the box, read
 * in the box's column when runs share its span, else at the end of the page. A table's or a drawn
 * figure's own labels sit inside its box, so they stay ahead of it.
 */
const offsetBelow = (box: PdfPageBox, runs: readonly PdfTextRun[], pageTextLength: number): number => {
  const column = runs.filter((run) => run.left < box.right && box.left < run.right);
  let below: PdfTextRun | null = null;
  for (const run of column.length > 0 ? column : runs) {
    if (run.baseline <= box.bottom) continue;
    if (!below || run.baseline < below.baseline || (run.baseline === below.baseline && run.start < below.start)) below = run;
  }
  return below?.start ?? pageTextLength;
};

const quoted = (text: string): string[] =>
  text.split("\n").map((line) => (line.trim().length > 0 ? `> ${line.trimEnd()}` : ">"));

const renderFigure = (block: PageReadingBlock, pictureSha256: string | null): string => {
  const description = block.description.replace(/\s+/g, " ").trim();
  const details = block.markdown.trim();
  const body = [
    ...(description ? quoted(description) : []),
    ...(description && details ? [">"] : []),
    ...(details ? quoted(details) : []),
  ];
  return [figureMarker(pictureSha256), ...body].join("\n");
};

/** Each block paired with the thing on the page it sits on, best overlap first, each thing once. */
const matchByOverlap = <T>(
  page: PdfPageLayout,
  blocks: readonly PageReadingBlock[],
  things: readonly T[],
  boxOf: (thing: T) => PdfPageBox,
): Map<PageReadingBlock, T> => {
  const candidates = blocks.flatMap((block) => things.map((thing) => ({
    block,
    thing,
    share: overlapShare(onPage(block, page), boxOf(thing)),
  }))).filter((candidate) => candidate.share >= MIN_OVERLAP)
    .sort((left, right) => right.share - left.share);
  const matched = new Map<PageReadingBlock, T>();
  const taken = new Set<T>();
  for (const { block, thing } of candidates) {
    if (matched.has(block) || taken.has(thing)) continue;
    matched.set(block, thing);
    taken.add(thing);
  }
  return matched;
};

const insertionsFor = (page: PdfPageLayout, blocks: readonly PageReadingBlock[]): Insertion[] => {
  const pictures = matchByOverlap(page, blocks.filter((block) => block.kind === "figure"), page.pictures, (picture) => picture.box);
  const grids = matchByOverlap(page, blocks.filter((block) => block.kind === "table"), page.tables, (grid) => grid);
  return blocks.flatMap((block): Insertion[] => {
    if (block.kind === "table") {
      const markdown = block.markdown.trim();
      // The grid the parser found is exact where the reading's box is rough.
      const box = grids.get(block) ?? onPage(block, page);
      return markdown ? [{ textOffset: offsetBelow(box, page.runs, page.text.length), top: box.top, text: markdown }] : [];
    }
    const picture = pictures.get(block);
    if (!block.description.trim() && !block.markdown.trim()) return [];
    const box = onPage(block, page);
    return [{
      textOffset: picture ? picture.textOffset : offsetBelow(box, page.runs, page.text.length),
      top: picture ? picture.box.top : box.top,
      text: renderFigure(block, picture?.key ?? null),
    }];
  });
};

const withInsertions = (text: string, insertions: readonly Insertion[]): string => {
  const ordered = [...insertions].sort((left, right) => left.textOffset - right.textOffset || left.top - right.top);
  let merged = "";
  let cursor = 0;
  for (const insertion of ordered) {
    const at = Math.min(Math.max(insertion.textOffset, cursor), text.length);
    merged += `${text.slice(cursor, at)}\n\n${insertion.text}\n\n`;
    cursor = at;
  }
  return merged + text.slice(cursor);
};

/**
 * A PDF's stored text once its pages are read: every page's text layer verbatim, each page after
 * the first under a marker naming it, with each table and figure a reading found added where it
 * sits. A figure that describes an embedded picture goes where that picture is anchored and names
 * it; a table goes
 * after the text inside the grid it sits on (or its own box, when no grid holds it), and a figure
 * drawn rather than embedded after the text inside its box.
 */
export const mergePageReadings = (input: {
  pages: readonly PdfPageLayout[];
  readings: ReadonlyMap<number, readonly PageReadingBlock[]>;
}): string => normalizeText(input.pages
  .map((page, index) => {
    const text = withInsertions(page.text, insertionsFor(page, input.readings.get(page.pageNumber) ?? []));
    // The first page goes unmarked, so the document still opens with its own first line.
    return index === 0 ? `\n\n${text}` : `\n\n${pageMarker(page.pageNumber)}\n${text}`;
  })
  .join(""));
