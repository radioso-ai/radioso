import type { PdfPageBox, PdfPageLayout } from "@radioso/document-parser";

import type { PageReadingBlock } from "../../../../shared/domain/documentPageReading.js";
import { blockBoxOnPage, boxArea, MIN_OVERLAP, overlapShare } from "./pageBoxes.js";

/**
 * How much structure a page's reading kept, read from Markdown syntax and the prompt's own path
 * arrow alone, never from words, so it holds for every language. The prompt writes a figure's
 * labels one per line, its case-to-settings mappings as Markdown table rows, and each line joining
 * its labels as a path (`<start> → <next> → <end>`). A reading of a large figure that comes back as
 * many lines with neither lost what the figure says: which case goes with which setting, and where
 * each line leads. It happens by chance, so reading the page again usually brings them back.
 */

/**
 * A figure written in at least this many lines lists more than a picture's callouts. One label per
 * line, an 11-row table of cases and settings read cell by cell comes to 22 lines before the
 * diagram beside it adds any, while a settings screen's fields or a photo's callouts stay under 20.
 */
const MIN_BARE_LIST_LINES = 20;

/**
 * A picture covering at least this share of its page is large enough to carry a table and a
 * diagram in small print, as a workshop poster does; a manual's screenshots and photos sit under it.
 */
const MIN_LARGE_PICTURE_PAGE_SHARE = 0.25;

const PATH_ARROW = "→";
/** A Markdown table's separator row: pipes, dashes, colons and spaces only. */
const TABLE_SEPARATOR = /^[\s|:-]*-[\s|:-]*$/;

const linesOf = (markdown: string): string[] => markdown.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);

const isTableRow = (line: string): boolean => line.includes("|") && !TABLE_SEPARATOR.test(line);

/** Table rows (header and body, not the separator) plus path lines. */
const structuredLines = (markdown: string): number =>
  linesOf(markdown).filter((line) => isTableRow(line) || line.includes(PATH_ARROW)).length;

const isBareLabelList = (block: PageReadingBlock): boolean =>
  block.kind === "figure" && linesOf(block.markdown).length >= MIN_BARE_LIST_LINES && structuredLines(block.markdown) === 0;

/** The page's pictures covering at least the large share of it, each clipped to the page. */
const largePictures = (page: Pick<PdfPageLayout, "width" | "height" | "pictures">): PdfPageBox[] =>
  page.pictures
    .map(({ box }) => ({
      left: Math.max(0, box.left),
      top: Math.max(0, box.top),
      right: Math.min(page.width, box.right),
      bottom: Math.min(page.height, box.bottom),
    }))
    .filter((box) => boxArea(box) >= page.width * page.height * MIN_LARGE_PICTURE_PAGE_SHARE);

/**
 * Whether a page's reading wrote a figure sitting on one of the page's large pictures as a bare
 * list of labels: many lines, no table row and no path. A small picture, or a figure with a few
 * labels, is left as read.
 */
export const leavesLargeFigureBare = (
  page: Pick<PdfPageLayout, "width" | "height" | "pictures">,
  blocks: readonly PageReadingBlock[],
): boolean => {
  const large = largePictures(page);
  return large.length > 0 && blocks.some((block) =>
    isBareLabelList(block) && large.some((picture) => overlapShare(blockBoxOnPage(block, page), picture) >= MIN_OVERLAP));
};

const score = (blocks: readonly PageReadingBlock[]) => ({
  structured: blocks.reduce((total, block) => total + structuredLines(block.markdown), 0),
  length: blocks.reduce((total, block) => total + block.description.length + block.markdown.length, 0),
});

/**
 * Whether `candidate` is the better of two readings of the same page: more table rows and path
 * lines, or as many and longer. Equal readings keep the incumbent.
 */
export const readsBetter = (candidate: readonly PageReadingBlock[], incumbent: readonly PageReadingBlock[]): boolean => {
  const [next, current] = [score(candidate), score(incumbent)];
  return next.structured > current.structured || (next.structured === current.structured && next.length > current.length);
};
