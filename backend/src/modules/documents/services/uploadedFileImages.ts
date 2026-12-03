import {
  detectDocumentType,
  extractDocumentImages,
  type ExtractDocumentImagesInput,
  type ExtractedDocumentImages,
  type SupportedDocumentType,
} from "@radioso/document-parser";

import { errorSummaryOf } from "../../../shared/errors/errorReportShape.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import {
  MIN_DOCUMENT_IMAGE_SHORT_SIDE_PX,
  missingRenditionWidths,
  type DocumentImageCandidate,
  type DocumentImageCandidateWriter,
  type DocumentImageCaptureStore,
} from "../contracts/documentImages.js";
import type { DocumentStoragePort } from "../contracts/storage.js";
import {
  embeddedImageDigest,
  embeddedImageSource,
  MAX_FILE_IMAGES,
  placeDocumentImages,
} from "../domain/documentImageCandidates.js";

/** What the capture job reads about a document to find the pictures its uploaded file carries. */
export interface UploadedDocumentFile {
  sourceKind?: string | null;
  sourceFilename?: string | null;
  sourceMimeType?: string | null;
  sourceStorageBucket?: string | null;
  sourceStorageObject?: string | null;
  sourceStorageGeneration?: string | null;
  /** The stored text the chunks are cut from. */
  markdownContent?: string;
}

/** Where an upload's pictures come from, as a bounded metric label. */
export type UploadedImageSource = "docx" | "pdf" | "markdown";

const IMAGE_SOURCES: Partial<Record<SupportedDocumentType, UploadedImageSource>> = { docx: "docx", pdf: "pdf", md: "markdown" };

/** Reads the pictures a file carries; the document parser's reader in production. */
type DocumentFileImageReader = (input: ExtractDocumentImagesInput) => Promise<ExtractedDocumentImages>;

type ReadLimits = NonNullable<ExtractDocumentImagesInput["limits"]>;

/**
 * Bounds on reading one file's pictures: the pictures a file's document records; the decodes a PDF
 * may spend on them; the embedded bytes one capture run holds at once before re-encoding them (the
 * pictures past them are listed by key and wait for the next run), small enough that a 10 MiB PDF
 * of 50 photographs is captured within a 512 MiB worker; and a PDF's share of the run's 150
 * seconds, enough to list the at most 200 pictures it decodes on one vCPU.
 */
const READ_LIMITS = {
  maxImages: MAX_FILE_IMAGES,
  minShortSidePx: MIN_DOCUMENT_IMAGE_SHORT_SIDE_PX,
  maxImagesExamined: MAX_FILE_IMAGES * 2,
  maxTotalBytes: 32 * 1024 * 1024,
  timeBudgetMs: 45_000,
} as const;

/** The kind of upload a document is, when its type carries pictures: null for any other document. */
export const uploadedImageSource = (
  document: Pick<UploadedDocumentFile, "sourceKind" | "sourceFilename" | "sourceMimeType">,
): UploadedImageSource | null => {
  if (document.sourceKind !== "uploaded_file") return null;
  try {
    return IMAGE_SOURCES[detectDocumentType({ filename: document.sourceFilename, mimeType: document.sourceMimeType })] ?? null;
  } catch {
    return null;
  }
};

/** An upload's pictures as capture uses them: what the file is, the embedded pictures its read listed, and the bytes this run holds. */
export interface UploadedFilePictures {
  source: UploadedImageSource;
  /**
   * The keys of the embedded pictures this run's read listed, with or without their bytes: none when
   * the file could not be read, and none past the place a budget cut the read short.
   */
  listed: ReadonlySet<string>;
  /**
   * The bytes of the listed pictures this run holds, by key: none of a picture already stored with
   * every current copy, or skipped, and none past the read's byte budget, which waits for the next run.
   */
  embedded: ReadonlyMap<string, Buffer>;
}

const toCandidate = (image: ExtractedDocumentImages["images"][number], pictures: { listed: Set<string>; embedded: Map<string, Buffer> }): DocumentImageCandidate => {
  const placement = { role: "inline" as const, alt: image.alt, caption: image.caption, textOffset: image.textOffset };
  if (image.kind === "linked") return { sourceUrl: image.url, ...placement };
  const sourceUrl = embeddedImageSource(image.sha256);
  pictures.listed.add(sourceUrl);
  if (image.bytes) pictures.embedded.set(sourceUrl, image.bytes);
  return { sourceUrl, ...placement };
};

/**
 * The pictures of an uploaded DOCX, PDF or markdown file, read by the capture job from the stored
 * file itself: the original bytes stay where the upload put them, and only the re-encoded copies
 * are ever written. Every capture records the file's pictures as the document's images, so a
 * re-processed file keeps the pictures it still carries (by the hash of their bytes, or the address
 * a markdown file links) and releases the rest, as a re-crawled page does. A read that a budget cut
 * short releases none: the pictures past the cut keep what an earlier capture stored. A read holds
 * the bytes only of the pictures capture has not settled yet, within its byte budget, so a file of
 * many large pictures is captured over several runs, each holding a bounded share.
 */
export class UploadedFileImages {
  constructor(private readonly deps: {
    storage: Pick<DocumentStoragePort, "read">;
    images: DocumentImageCandidateWriter & Pick<DocumentImageCaptureStore, "listForCapture">;
    readImages?: DocumentFileImageReader;
    /** What one read holds of embedded bytes at most; absent, the production budget. */
    maxHeldBytes?: number;
    logger?: Pick<AppLogger, "warn">;
  }) {}

  /** Null when the document is not an upload whose type carries pictures. Never throws. */
  async record(input: { workspaceId: string; documentId: string; document: UploadedDocumentFile }): Promise<UploadedFilePictures | null> {
    const source = uploadedImageSource(input.document);
    if (!source) return null;
    const { document } = input;
    try {
      if (!document.sourceStorageBucket || !document.sourceStorageObject) throw new Error("The uploaded file has no stored object");
      const buffer = await this.deps.storage.read({
        bucket: document.sourceStorageBucket,
        objectPath: document.sourceStorageObject,
        generation: document.sourceStorageGeneration ?? null,
      });
      const readImages = this.deps.readImages ?? extractDocumentImages;
      const known = await this.knownPictures(input);
      const readFile = (limits: ReadLimits, knownImages: ReadonlySet<string>) => readImages({
        buffer,
        filename: document.sourceFilename,
        mimeType: document.sourceMimeType,
        limits,
        knownImages,
      });
      // Pictures that lack a current copy are left out of the first read, so its byte budget goes to pending ones.
      const budget = this.deps.maxHeldBytes ?? READ_LIMITS.maxTotalBytes;
      const read = await readFile({ ...READ_LIMITS, maxTotalBytes: budget }, new Set([...known.settled, ...known.upgrading]));
      const pictures = { listed: new Set<string>(), embedded: new Map<string, Buffer>() };
      const candidates = read.images.map((image) => toCandidate(image, pictures));
      await this.holdUpgradeBytes({ read, known, pictures, readFile, budget });
      await this.deps.images.recordCandidates({
        workspaceId: input.workspaceId,
        documentId: input.documentId,
        images: placeDocumentImages({ candidates, content: read.text, storedText: document.markdownContent ?? "", embedded: true }),
        // A read a budget cut short never saw the pictures past the cut, so it releases none of them.
        complete: !read.truncated,
      });
      return { source, ...pictures };
    } catch (error) {
      this.deps.logger?.warn(
        { error: errorSummaryOf(error), workspaceId: input.workspaceId, documentId: input.documentId },
        "An uploaded file's pictures could not be read; its images wait for the next capture",
      );
      return { source, listed: new Set(), embedded: new Map() };
    }
  }

  /**
   * What capture already has of the document's embedded pictures, by key: `settled` ones are stored
   * with every current copy, or skipped, and their bytes are not needed; `upgrading` ones are stored
   * but lack a current copy, and their bytes are read again to encode it.
   */
  private async knownPictures(input: { workspaceId: string; documentId: string }): Promise<{ settled: Set<string>; upgrading: Set<string> }> {
    const rows = await this.deps.images.listForCapture({ workspaceId: input.workspaceId, documentId: input.documentId });
    const known = { settled: new Set<string>(), upgrading: new Set<string>() };
    for (const row of rows) {
      const digest = row.status === "pending" ? null : embeddedImageDigest(row.sourceUrl);
      if (!digest) continue;
      (row.status === "stored" && missingRenditionWidths(row.renditions).length > 0 ? known.upgrading : known.settled).add(digest);
    }
    return known;
  }

  /**
   * Holds the bytes of the pictures that lack a current copy with what the first read left of its
   * byte budget, and only when every pending picture has its bytes: an upgrade never takes the
   * place of a picture capture has not stored yet. Reads the file a second time, so a file with
   * nothing to upgrade is read once.
   */
  private async holdUpgradeBytes(input: {
    read: ExtractedDocumentImages;
    known: { settled: ReadonlySet<string>; upgrading: ReadonlySet<string> };
    pictures: { embedded: Map<string, Buffer> };
    budget: number;
    readFile: (limits: ReadLimits, knownImages: ReadonlySet<string>) => Promise<ExtractedDocumentImages>;
  }): Promise<void> {
    const upgrading = input.read.images.flatMap((image) => (image.kind === "embedded" && input.known.upgrading.has(image.sha256) ? [image.sha256] : []));
    if (upgrading.length === 0 || input.read.truncated) return;
    const awaitingBytes = input.read.images.some((image) => image.kind === "embedded"
      && !image.bytes && !input.known.settled.has(image.sha256) && !input.known.upgrading.has(image.sha256));
    if (awaitingBytes) return;
    const spent = [...input.pictures.embedded.values()].reduce((total, bytes) => total + bytes.length, 0);
    const left = input.budget - spent;
    if (left <= 0) return;
    const wanted = new Set(upgrading);
    const unwanted = new Set(input.read.images.flatMap((image) => (image.kind === "embedded" && !wanted.has(image.sha256) ? [image.sha256] : [])));
    const second = await input.readFile({ ...READ_LIMITS, maxTotalBytes: left }, unwanted);
    // A read holds its first wanted picture whatever its size; an upgrade is held only within what is left.
    let held = 0;
    for (const image of second.images) {
      if (image.kind !== "embedded" || !image.bytes || !wanted.has(image.sha256)) continue;
      held += image.bytes.length;
      if (held > left) break;
      input.pictures.embedded.set(embeddedImageSource(image.sha256), image.bytes);
    }
  }
}
