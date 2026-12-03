import type { PdfPageBox, PdfPageLayout } from "@radioso/document-parser";

import type { PageReadingBlock } from "../../../../shared/domain/documentPageReading.js";
import { blockBoxOnPage, boxArea, MIN_OVERLAP, overlapShare } from "./pageBoxes.js";

/**
 * How much structure a page's reading kept, read from the formats the prompt asks for alone, never
 * from words, so it holds for every language. The prompt writes a figure's labels one per line, a
 * form's fields as `<field>: <value>`, its case-to-settings mappings as Markdown table rows, and
 * each line joining its labels as a path (`<start> → <next> → <end>`). A reading of a large figure
 * that comes back as many lines in none of those formats lost what the figure says: which case goes
 * with which setting, and where each line leads. It happens by chance, so reading the page again
 * usually brings them back.
 */

/**
 * A figure written in at least this many lines lists more than a picture's callouts. One label per
 * line, an 11-row table of cases and settings read cell by cell comes to 22 lines before the
 * diagram beside it adds any, while a photo's callouts stay under 20.
 */
const MIN_BARE_LIST_LINES = 20;

/**
 * A picture covering at least this share of its page is large enough to carry a table and a
 * diagram in small print, as a workshop poster does; a manual's screenshots and photos sit under it.
 */
const MIN_LARGE_PICTURE_PAGE_SHARE = 0.25;

/** The check's thresholds as a stable string: part of the key a page read twice is stored under. */
export const BARE_LABEL_LIST_RULE = `lines>=${MIN_BARE_LIST_LINES};picture>=${MIN_LARGE_PICTURE_PAGE_SHARE}`;

/** The prompt's path arrow, and the two a model writes in its place. */
const PATH_ARROWS = ["→", "->", "=>"];
/** A Markdown table's separator row: pipes, dashes, colons and spaces only. */
const TABLE_SEPARATOR = /^[\s|:-]*-[\s|:-]*$/;
/**
 * `<field>: <value>`: a label, a colon and a value, with a space after an ASCII colon (so a clock
 * time or an address is not a field) or none after a full-width one.
 */
const FIELD_LINE = /^[^:：]+(?::\s+|：\s*)\S/;

const linesOf = (markdown: string): string[] => markdown.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);

const isStructured = (line: string): boolean =>
  (line.includes("|") && !TABLE_SEPARATOR.test(line)) || PATH_ARROWS.some((arrow) => line.includes(arrow)) || FIELD_LINE.test(line);

/** Table rows (header and body, not the separator), path lines and field lines. */
const structuredLines = (block: PageReadingBlock): number => linesOf(block.markdown).filter(isStructured).length;

const isBareLabelList = (block: PageReadingBlock): boolean =>
  block.kind === "figure" && linesOf(block.markdown).length >= MIN_BARE_LIST_LINES && structuredLines(block) === 0;

type Page = Pick<PdfPageLayout, "width" | "height" | "pictures">;

/** The page's pictures covering at least the large share of it, each clipped to the page. */
const largePictures = (page: Page): PdfPageBox[] =>
  page.pictures
    .map(({ box }) => ({
      left: Math.max(0, box.left),
      top: Math.max(0, box.top),
      right: Math.min(page.width, box.right),
      bottom: Math.min(page.height, box.bottom),
    }))
    .filter((box) => boxArea(box) >= page.width * page.height * MIN_LARGE_PICTURE_PAGE_SHARE);

/** Each bare label list in a reading, with the large picture it sits on (the one it overlaps most). */
const bareFigures = (page: Page, blocks: readonly PageReadingBlock[]): Array<{ block: PageReadingBlock; picture: PdfPageBox }> => {
  const large = largePictures(page);
  return blocks.flatMap((block) => {
    if (large.length === 0 || !isBareLabelList(block)) return [];
    const box = blockBoxOnPage(block, page);
    const [picture] = large
      .map((candidate) => ({ candidate, share: overlapShare(box, candidate) }))
      .filter(({ share }) => share >= MIN_OVERLAP)
      .sort((left, right) => right.share - left.share);
    return picture ? [{ block, picture: picture.candidate }] : [];
  });
};

/**
 * Whether a page's reading wrote a figure sitting on one of the page's large pictures as a bare
 * list of labels: many lines, none of them a table row, a path or a field. A small picture, or a
 * figure with a few labels, is left as read.
 */
export const leavesLargeFigureBare = (page: Page, blocks: readonly PageReadingBlock[]): boolean => bareFigures(page, blocks).length > 0;

/**
 * The first reading of a page with each bare figure replaced by the second reading's figure on the
 * same picture (or over the bare figure's own box), when that figure has more structured lines;
 * every other block of the first reading stays as it was. `improved` says whether any figure was
 * replaced: a second reading with as much structure, however long, leaves the first.
 */
export const withSecondReading = (
  page: Page,
  first: readonly PageReadingBlock[],
  second: readonly PageReadingBlock[],
): { blocks: PageReadingBlock[]; improved: boolean } => {
  const replacements = new Map<PageReadingBlock, PageReadingBlock>();
  const taken = new Set<PageReadingBlock>();
  for (const { block, picture } of bareFigures(page, first)) {
    const bareBox = blockBoxOnPage(block, page);
    const [best] = second
      .filter((candidate) => {
        if (candidate.kind !== "figure" || taken.has(candidate)) return false;
        const box = blockBoxOnPage(candidate, page);
        return overlapShare(box, picture) >= MIN_OVERLAP || overlapShare(box, bareBox) >= MIN_OVERLAP;
      })
      .sort((left, right) => structuredLines(right) - structuredLines(left));
    if (best && structuredLines(best) > structuredLines(block)) {
      replacements.set(block, best);
      taken.add(best);
    }
  }
  return { blocks: first.map((block) => replacements.get(block) ?? block), improved: replacements.size > 0 };
};
