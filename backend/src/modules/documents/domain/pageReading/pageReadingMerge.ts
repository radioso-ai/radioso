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

/**
 * A figure's block: its marker, its description, then the labels and values it shows and each
 * table drawn inside its picture, all quoted, so the figure's span runs through its last table row.
 * The line after the marker is always the description, a bare `>` when the reading gave none, so a
 * reader of the stored text never takes a value or a table row for it.
 */
const renderFigure = (figure: PageReadingBlock, tables: readonly PageReadingBlock[], pictureSha256: string | null): string => {
  const description = figure.description.replace(/\s+/g, " ").trim();
  const parts = [figure.markdown.trim(), ...tables.map((table) => table.markdown.trim())].filter((part) => part.length > 0);
  return [
    figureMarker(pictureSha256),
    description ? `> ${description}` : ">",
    ...parts.flatMap((part, index) => [...(description || index > 0 ? [">"] : []), ...quoted(part)]),
  ].join("\n");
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

type PagePicture = PdfPageLayout["pictures"][number];

/**
 * What a reading adds to its page, before it is placed: a figure, with the embedded picture it
 * describes and the tables drawn inside that picture, or a table standing on its own, with the
 * parser's grid it sits on.
 */
type ReadingUnit =
  | { kind: "figure"; figure: PageReadingBlock; picture: PagePicture | null; tables: PageReadingBlock[] }
  | { kind: "table"; table: PageReadingBlock; grid: PdfPageBox | null };

const intersection = (left: PdfPageBox, right: PdfPageBox): PdfPageBox => ({
  left: Math.max(left.left, right.left),
  top: Math.max(left.top, right.top),
  right: Math.min(left.right, right.right),
  bottom: Math.min(left.bottom, right.bottom),
});

/**
 * The figure a table is drawn inside: the one with most of the table's own box on the part of the
 * figure's picture the figure covers. Measured by the table's own share, a photo in one of its
 * cells, or a photo printed on part of a larger scan, never takes the table.
 */
const figureHolding = (
  page: PdfPageLayout,
  table: PageReadingBlock,
  pictureOf: ReadonlyMap<PageReadingBlock, PagePicture>,
): PageReadingBlock | undefined => {
  const box = onPage(table, page);
  const own = area(box);
  let holder: { figure: PageReadingBlock; share: number } | undefined;
  for (const [figure, picture] of pictureOf) {
    const share = own > 0 ? area(intersection(box, intersection(picture.box, onPage(figure, page)))) / own : 0;
    if (share >= MIN_OVERLAP && share > (holder?.share ?? 0)) holder = { figure, share };
  }
  return holder?.figure;
};

const hasContent = (block: PageReadingBlock): boolean => block.description.trim().length > 0 || block.markdown.trim().length > 0;

/**
 * A page's reading as units, in the reading's order. A block belongs to the picture it sits on: a
 * table drawn inside an embedded picture that a figure describes is part of that figure. A table
 * the page rules with a grid of its own is the page's, and so is any other table.
 */
const readingUnits = (page: PdfPageLayout, blocks: readonly PageReadingBlock[]): ReadingUnit[] => {
  // A figure the reading found nothing in adds nothing, so it describes no picture.
  const figures = blocks.filter((block) => block.kind === "figure" && hasContent(block));
  const tables = blocks.filter((block) => block.kind === "table" && block.markdown.trim().length > 0);
  const pictureOf = matchByOverlap(page, figures, page.pictures, (picture) => picture.box);
  const grids = matchByOverlap(page, tables, page.tables, (grid) => grid);
  const figureOf = new Map(tables.flatMap((table) => {
    const figure = grids.has(table) ? undefined : figureHolding(page, table, pictureOf);
    return figure ? [[table, figure] as const] : [];
  }));
  return blocks.flatMap((block): ReadingUnit[] => {
    if (figures.includes(block)) {
      const own = tables.filter((table) => figureOf.get(table) === block);
      return [{ kind: "figure", figure: block, picture: pictureOf.get(block) ?? null, tables: own }];
    }
    return tables.includes(block) && !figureOf.has(block) ? [{ kind: "table", table: block, grid: grids.get(block) ?? null }] : [];
  });
};

const insertionFor = (page: PdfPageLayout, unit: ReadingUnit): Insertion => {
  if (unit.kind === "table") {
    // The grid the parser found is exact where the reading's box is rough.
    const box = unit.grid ?? onPage(unit.table, page);
    return { textOffset: offsetBelow(box, page.runs, page.text.length), top: box.top, text: unit.table.markdown.trim() };
  }
  const { picture } = unit;
  const box = onPage(unit.figure, page);
  return {
    textOffset: picture ? picture.textOffset : offsetBelow(box, page.runs, page.text.length),
    top: picture ? picture.box.top : box.top,
    text: renderFigure(unit.figure, unit.tables, picture?.key ?? null),
  };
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
 * it, with every table drawn inside that picture in its block; any other table goes after the text
 * inside the grid it sits on (or its own box, when no grid holds it), and a figure drawn rather
 * than embedded after the text inside its box.
 */
export const mergePageReadings = (input: {
  pages: readonly PdfPageLayout[];
  readings: ReadonlyMap<number, readonly PageReadingBlock[]>;
}): string => normalizeText(input.pages
  .map((page, index) => {
    const units = readingUnits(page, input.readings.get(page.pageNumber) ?? []);
    const text = withInsertions(page.text, units.map((unit) => insertionFor(page, unit)));
    // The first page goes unmarked, so the document still opens with its own first line.
    return index === 0 ? `\n\n${text}` : `\n\n${pageMarker(page.pageNumber)}\n${text}`;
  })
  .join(""));
