import { normalizeText, type SupportedDocumentType } from "@radioso/document-parser";

import type { DocumentRecord } from "../contracts/documentContracts.js";
import type { AddressedDocumentImage, DocumentTextPicture } from "../contracts/documentImages.js";
import type { DocumentReadingPage, DocumentReadingSection } from "../contracts/documentReading.js";
import { readFigureContent, readFigureSpans, readPageMarkers } from "./pageReading/figureMarkers.js";
import { uploadedFileTypeOf } from "./storedDocumentFile.js";

/** How a document's stored text reads, by what wrote it. */
export interface StoredTextProfile {
  /** `text`: text extracted from a file, read as plain text; `markdown`: Markdown its author or Radioso wrote. */
  format: "text" | "markdown";
  /** The text may carry the page and figure markers reading a PDF's pages writes into it. */
  pageReadingMarkers: boolean;
  /** Its stored pictures are placed in it; false where the text shows its own pictures in its Markdown. */
  placesPictures: boolean;
}

const EXTRACTED: StoredTextProfile = { format: "text", pageReadingMarkers: false, placesPictures: true };
const AUTHORED: StoredTextProfile = { format: "markdown", pageReadingMarkers: false, placesPictures: true };

const UPLOAD_PROFILES: Record<SupportedDocumentType, StoredTextProfile> = {
  pdf: { ...EXTRACTED, pageReadingMarkers: true },
  docx: EXTRACTED,
  txt: EXTRACTED,
  md: { ...AUTHORED, placesPictures: false },
  // The parser writes a spreadsheet's sheets as Markdown tables.
  xlsx: AUTHORED,
};

/**
 * How a document's stored text reads, by its stored type: a file's extracted text is plain text,
 * and a Markdown file, a page, a connector's document or typed text is Markdown.
 */
export const storedTextProfileOf = (document: Pick<DocumentRecord, "sourceKind" | "sourceFilename" | "sourceMimeType">): StoredTextProfile => {
  if (document.sourceKind !== "uploaded_file") return AUTHORED;
  const fileType = uploadedFileTypeOf(document);
  return fileType ? UPLOAD_PROFILES[fileType] : EXTRACTED;
};

interface Span {
  start: number;
  end: number;
}

interface PageSpan extends Span {
  pageNumber: number | null;
}

/** A figure or a table read from a page image: a section of its own inside the text. */
interface Block extends Span {
  section: DocumentReadingSection;
}

type Pages = [PageSpan, ...PageSpan[]];

/** What a page's walk meets, by place: a picture, or a block read from the page image. */
type PageItem = { at: number; rank: number; index: number } & ({ kind: "picture"; id: string } | { kind: "block"; block: Block });

/** The pages the markers mark: the first page unmarked, each later one after its marker line. None marked, one unpaged span. */
const pagesOf = (text: string, readMarkers: boolean): Pages => {
  const markers = readMarkers ? readPageMarkers(text) : [];
  const [first] = markers;
  if (!first) return [{ pageNumber: null, start: 0, end: text.length }];
  return [
    { pageNumber: 1, start: 0, end: first.start },
    ...markers.map((marker, index) => ({ pageNumber: marker.pageNumber, start: marker.contentStart, end: markers[index + 1]?.start ?? text.length })),
  ];
};

const overlaps = (left: Span, right: Span): boolean => left.start < right.end && right.start < left.end;

const lastWhere = <T>(items: readonly T[], matches: (item: T) => boolean): T | undefined => {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item !== undefined && matches(item)) return item;
  }
  return undefined;
};

/**
 * The tables read on a page, found where the merge wrote them: whole lines of the page's text, outside
 * every figure, the first free place for each. A table the text no longer holds is left as text.
 */
const tableBlocks = (text: string, page: PageSpan, tables: readonly string[], figures: readonly Block[]): Block[] => {
  const pageText = text.slice(page.start, page.end);
  const blocks: Block[] = [];
  for (const table of tables) {
    const markdown = normalizeText(table);
    if (!markdown) continue;
    for (let at = pageText.indexOf(markdown); at >= 0; at = pageText.indexOf(markdown, at + 1)) {
      const end = at + markdown.length;
      const wholeLines = (at === 0 || pageText[at - 1] === "\n") && (end === pageText.length || pageText[end] === "\n");
      const block = { start: page.start + at, end: page.start + end };
      if (!wholeLines || [...figures, ...blocks].some((other) => overlaps(other, block))) continue;
      blocks.push({ ...block, section: { kind: "table", description: "", markdown } });
      break;
    }
  }
  return blocks;
};

const figureBlocks = (text: string): Block[] => readFigureSpans(text).map((span) => ({
  start: span.start,
  end: span.end,
  section: { kind: "figure", ...readFigureContent(text, span) },
}));

const clampedOffset = (offset: number | null, text: string): number | null =>
  offset === null ? null : Math.min(Math.max(offset, 0), text.length);

/**
 * Each picture's page and place. A picture whose offset falls in a figure or a table sits with that
 * block, on the block's page: the reading that described it may be of a later page than the first
 * one the PDF paints it on. Otherwise, on the page a PDF paints it on when the text is paged, at its
 * offset when that falls on the page, else at the page's end; with no page, on the page its offset
 * falls in. A picture with neither goes at the end of the text.
 */
const placePictures = (
  text: string,
  pages: Pages,
  blocks: readonly Block[],
  pictures: readonly DocumentTextPicture[],
): Map<PageSpan, Array<{ id: string; at: number }>> => {
  const placed = new Map<PageSpan, Array<{ id: string; at: number }>>(pages.map((page) => [page, []]));
  const paged = pages[0].pageNumber !== null;
  for (const picture of pictures) {
    const offset = clampedOffset(picture.textOffset, text);
    const inBlock = offset !== null && blocks.some((block) => block.start <= offset && offset < block.end);
    const page = (paged && !inBlock && picture.pageNumber !== null ? pages.find((candidate) => candidate.pageNumber === picture.pageNumber) : undefined)
      ?? (offset === null ? undefined : lastWhere(pages, (candidate) => candidate.start <= offset))
      ?? pages.at(-1)
      ?? pages[0];
    const at = offset !== null && offset >= page.start && offset <= page.end ? offset : page.end;
    placed.get(page)?.push({ id: picture.id, at });
  }
  return placed;
};

/**
 * Where a picture placed at `at` sits between the blocks around it (`gap`): where it is when it
 * starts a line of plain text or a paragraph of Markdown, else at the start of the next one, so it
 * never splits a line, a list or a table.
 */
const settle = (text: string, at: number, gap: Span, format: StoredTextProfile["format"]): number => {
  const boundary = format === "text" ? "\n" : "\n\n";
  if (at === gap.start || text.slice(Math.max(gap.start, at - boundary.length), at) === boundary) return at;
  const from = Math.max(gap.start, at - boundary.length + 1);
  const next = text.slice(from, gap.end).indexOf(boundary);
  return next < 0 ? gap.end : from + next + boundary.length;
};

/** The text without the blank lines around it; its lines, indentation included, as they are. */
const withoutBlankEdges = (value: string): string => {
  const lines = value.split("\n");
  const first = lines.findIndex((line) => line.trim().length > 0);
  if (first < 0) return "";
  let last = lines.length - 1;
  while ((lines[last] ?? "").trim().length === 0) last -= 1;
  return lines.slice(first, last + 1).join("\n");
};

const pageSections = (
  text: string,
  page: PageSpan,
  blocks: readonly Block[],
  pictures: ReadonlyArray<{ id: string; at: number }>,
  format: StoredTextProfile["format"],
): DocumentReadingSection[] => {
  const ordered = [...blocks].sort((left, right) => left.start - right.start);
  const placed = pictures.map((picture, index) => {
    const inside = ordered.find((block) => block.start <= picture.at && picture.at < block.end);
    if (inside) return { ...picture, at: inside.start, index };
    const gap = {
      start: lastWhere(ordered, (block) => block.end <= picture.at)?.end ?? page.start,
      end: ordered.find((block) => block.start >= picture.at)?.start ?? page.end,
    };
    return { ...picture, at: settle(text, picture.at, gap, format), index };
  });
  // A picture comes before a block at the same place, and pictures keep their document order.
  const items: PageItem[] = [
    ...placed.map((picture): PageItem => ({ kind: "picture", at: picture.at, rank: 0, index: picture.index, id: picture.id })),
    ...ordered.map((block, index): PageItem => ({ kind: "block", at: block.start, rank: 1, index, block })),
  ].sort((left, right) => left.at - right.at || left.rank - right.rank || left.index - right.index);
  const sections: DocumentReadingSection[] = [];
  const addText = (from: number, to: number) => {
    const value = withoutBlankEdges(text.slice(from, to));
    if (value) sections.push(format === "text" ? { kind: "text", text: value } : { kind: "markdown", markdown: value });
  };
  let cursor = page.start;
  for (const item of items) {
    addText(cursor, item.at);
    if (item.kind === "block") {
      sections.push(item.block.section);
      cursor = item.block.end;
    } else {
      sections.push({ kind: "picture", imageId: item.id });
      cursor = Math.max(cursor, item.at);
    }
  }
  addText(cursor, page.end);
  return sections;
};

/**
 * A document's stored text as the agent reads it, in sections. A PDF whose pages were read comes
 * page by page, each figure block and each table its reading added a section of its own; the rest
 * is the text as it is stored, plain text or Markdown by what wrote it. Each picture the text shows
 * sits where it is placed; only Radioso's own markers are read, never the words around them.
 */
export const buildDocumentReading = (input: {
  storedText: string;
  profile: StoredTextProfile;
  /** The stored pictures the text shows, in document order. */
  pictures: readonly DocumentTextPicture[];
  /** The tables each read page added to the text, by page number. */
  readTables: ReadonlyMap<number, readonly string[]>;
}): DocumentReadingPage[] => {
  const { storedText: text, profile } = input;
  const pages = pagesOf(text, profile.pageReadingMarkers);
  const figures = profile.pageReadingMarkers ? figureBlocks(text) : [];
  const blocksByPage = new Map(pages.map((page): [PageSpan, Block[]] => {
    const onPage = figures.filter((figure) => figure.start >= page.start && figure.start < page.end);
    const tables = page.pageNumber === null ? [...input.readTables.values()].flat() : input.readTables.get(page.pageNumber) ?? [];
    return [page, [...onPage, ...tableBlocks(text, page, tables, onPage)]];
  }));
  const blocks = [...blocksByPage.values()].flat();
  const pictures = placePictures(text, pages, blocks, profile.placesPictures ? input.pictures : []);
  return pages.map((page) => ({
    pageNumber: page.pageNumber,
    sections: pageSections(text, page, blocksByPage.get(page) ?? [], pictures.get(page) ?? [], profile.format),
  }));
};

/**
 * The pictures a document's text shows, each with its place: its stored inline pictures, less the
 * ones so many documents carry that an answer never shows them as this one's own. The main picture
 * stands for the whole document, so it has no place in the text.
 */
export const textPicturesOf = (images: readonly AddressedDocumentImage[]): DocumentTextPicture[] =>
  images
    .filter(({ summary }) => summary.role === "inline" && summary.status === "stored" && !summary.siteWide)
    .map(({ summary, textOffset }) => ({ id: summary.id, textOffset, pageNumber: summary.pageNumber ?? null }));
