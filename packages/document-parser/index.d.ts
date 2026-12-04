export type SupportedDocumentType = "pdf" | "txt" | "md" | "docx" | "xlsx";

export interface DetectDocumentTypeInput {
  filename?: string | null;
  mimeType?: string | null;
}

export interface ParseDocumentInput extends DetectDocumentTypeInput {
  buffer: Buffer;
}

export interface ParsedDocument {
  fileType: SupportedDocumentType;
  text: string;
  markdown: string;
  sourceHints: Record<string, unknown>;
}

export class DocumentParserError extends Error {
  readonly code: string;
  constructor(code: string, message: string);
}

export declare const SUPPORTED_DOCUMENT_TYPES: SupportedDocumentType[];

export declare function detectDocumentType(input: DetectDocumentTypeInput): SupportedDocumentType;

export declare function parseDocument(input: ParseDocumentInput): Promise<ParsedDocument>;

/** The text every parser's output is stored as: line feeds, no NUL, at most one blank line in a row, trimmed. */
export declare function normalizeText(value: string): string;

/** How far reading a file's pictures goes. */
export interface DocumentImageExtractionLimits {
  /** Pictures returned, the first in document order. */
  maxImages: number;
  /** PDF: a decoded image narrower or shorter than this is left out. */
  minShortSidePx: number;
  /** PDF: images decoded, kept or not, before reading stops. */
  maxImagesExamined: number;
  /**
   * Embedded bytes held at once. Once a picture would pass it, that picture and every later one are
   * listed by their key alone, without their bytes, and reading goes on. The first picture still
   * wanted is held whatever its size. A PDF picture painted on many pages, which the read leaves
   * out, never spends it.
   */
  maxTotalBytes: number;
  /** PDF: reading stops once this much time has passed. */
  timeBudgetMs: number;
  /** The clock the time budget is read from. */
  now?: () => number;
}

interface ExtractedImagePlacement {
  alt: string;
  caption: string | null;
  /** Where the picture sits, as an offset into the extraction's `text`. */
  textOffset: number;
}

/** A picture the file holds: a DOCX's image file as it is, a PDF's image decoded and wrapped as a PNG. */
export interface EmbeddedDocumentImage extends ExtractedImagePlacement {
  kind: "embedded";
  /** The SHA-256 of the picture's bytes, hex: its key, whether or not this read holds them. */
  sha256: string;
  /** Null when the caller named the picture in `knownImages`, or when holding it would pass `maxTotalBytes`, or a PDF read's time ran out before it was held. */
  bytes: Buffer | null;
  /** A PDF's picture: the page it is first painted on, from 1. Absent for a picture of any other file. */
  pageNumber?: number;
}

/** A picture the file names by an absolute http(s) address. */
export interface LinkedDocumentImage extends ExtractedImagePlacement {
  kind: "linked";
  url: string;
}

export type ExtractedDocumentImage = EmbeddedDocumentImage | LinkedDocumentImage;

export interface ExtractedDocumentImages {
  fileType: SupportedDocumentType;
  /** The text the offsets index: what `parseDocument` returns for the file, or its start when `truncated`. */
  text: string;
  images: ExtractedDocumentImage[];
  /** A limit stopped the reading before the end of the file. */
  truncated: boolean;
}

export interface ExtractDocumentImagesInput extends ParseDocumentInput {
  limits?: Partial<DocumentImageExtractionLimits>;
  /** The SHA-256 keys of pictures the caller already has: listed, their bytes neither held nor counted. */
  knownImages?: ReadonlySet<string>;
}

export declare function extractDocumentImages(input: ExtractDocumentImagesInput): Promise<ExtractedDocumentImages>;

/** A box on a PDF page in its device space at scale 1: points, y growing down the page. */
export interface PdfPageBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A run of a page's text: its `[start, end)` in the page text, the y of its baseline and its x span. */
export interface PdfTextRun {
  start: number;
  end: number;
  baseline: number;
  left: number;
  right: number;
}

/** A picture that is a page's own content. */
export interface PdfPagePicture {
  /** The SHA-256 of the picture as a PNG: the key `extractDocumentImages` stores it under. */
  key: string;
  box: PdfPageBox;
  /** Where the picture sits in the page's text. */
  textOffset: number;
}

export interface PdfPageLayout {
  pageNumber: number;
  /** The page's text layer exactly as `parseDocument` reads it: the pages joined by a blank line are the document's text. */
  text: string;
  width: number;
  height: number;
  runs: PdfTextRun[];
  /** Pictures of the page's content: no letterhead repeated on three or more pages, no scan under OCR text, none under the size floor. */
  pictures: PdfPagePicture[];
  /** Each grid of ruled lines the page draws, by the box it covers. */
  tables: PdfPageBox[];
}

export interface ReadPdfPagesInput {
  buffer: Buffer;
  limits?: Partial<{ minShortSidePx: number; timeBudgetMs: number; now: () => number }>;
}

export interface ReadPdfPages {
  pages: PdfPageLayout[];
  /** The time budget ran out before the last page. */
  truncated: boolean;
}

export declare function readPdfPages(input: ReadPdfPagesInput): Promise<ReadPdfPages>;

export interface RenderedPdfPage {
  image: Buffer;
  /** A PNG, or a JPEG when the PNG runs past the byte budget. */
  mediaType: "image/png" | "image/jpeg";
  width: number;
  height: number;
}

export interface PdfPageRenderOptions {
  /** 1 is 72 dpi; 3 by default. */
  scale?: number;
  maxPixels?: number;
  /** 3.5 MB by default. */
  maxBytes?: number;
  /** A box in the page's device space at scale 1. */
  region?: PdfPageBox;
}

/** A page held open for drawing. */
export interface OpenPdfPage {
  /**
   * The page, or only its `region`, drawn at `scale`, scaled down to fit `maxPixels`, as a PNG
   * within `maxBytes` or else a JPEG.
   */
  render(options?: PdfPageRenderOptions): Promise<RenderedPdfPage>;
}

export interface PdfPageRenderer {
  pageCount: number;
  /** The page drawn once: `withPage` with a single `render`. */
  render(pageNumber: number, options?: PdfPageRenderOptions): Promise<RenderedPdfPage>;
  /**
   * Holds the page open for `draw`, which may draw it as many times as it needs, and lets it go
   * when `draw` settles. One page is held at a time: a page asked for while another is held waits
   * until that one is let go. `draw` should only draw, so no wait of its own holds the page.
   */
  withPage<T>(pageNumber: number, draw: (page: OpenPdfPage) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export declare function openPdfPageRenderer(input: { buffer: Buffer }): Promise<PdfPageRenderer>;
