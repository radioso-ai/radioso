import type { StoredDocumentObject } from "./storage.js";

/** The widths in pixels of the copies a card shows, smallest first; a reply image's `srcSet` lists them. */
export const DOCUMENT_IMAGE_CARD_WIDTHS = [320, 640] as const;

/** The width in pixels of the full-size copy, which a viewer opens: a reply image's `fullSizeSrc`. */
export const DOCUMENT_IMAGE_FULL_SIZE_WIDTH = 2048 as const;

/**
 * The widths in pixels every stored document image is re-encoded at, smallest first: the card
 * widths, then the full-size one. A source narrower than a width keeps its own width in that slot,
 * and the row records the slot's width.
 */
export const DOCUMENT_IMAGE_RENDITION_WIDTHS = [...DOCUMENT_IMAGE_CARD_WIDTHS, DOCUMENT_IMAGE_FULL_SIZE_WIDTH] as const;

/**
 * The copy a client that picks no size shows, and the one a messaging channel sends: a card's
 * `src`. One of the card widths.
 */
export const DOCUMENT_IMAGE_DEFAULT_WIDTH: (typeof DOCUMENT_IMAGE_CARD_WIDTHS)[number] = 640;

/** The rendition widths a stored image's copies do not cover yet, smallest first; an older picture lacks the full-size one. */
export const missingRenditionWidths = (renditions: readonly { readonly width: number }[]): number[] =>
  DOCUMENT_IMAGE_RENDITION_WIDTHS.filter((width) => !renditions.some((rendition) => rendition.width === width));

/**
 * A document keeps at most this many images, stored in the order its content names them; once this
 * many are stored, the images after them wait, pending and unfetched, for a place to free up, and
 * its detail lists them as `over_limit` (`imageLimitPlaces`). High enough for an illustrated
 * manual; a web page names far fewer (`placeDocumentImages`).
 */
export const MAX_STORED_IMAGES_PER_DOCUMENT = 50;

/** Icons, spacers and tracking pixels are smaller than this on their short side; no document keeps one. */
export const MIN_DOCUMENT_IMAGE_SHORT_SIDE_PX = 200;

/**
 * Where an image sits in its document: `primary` is the one the document's metadata names (a
 * page's `og:image`, a featured image); `inline` appears in the text, anchored to a chunk.
 */
export type DocumentImageRole = "primary" | "inline";

/**
 * A stored image as an answer reads it: what it shows and where it sits in the document,
 * never where its bytes live.
 */
export interface StoredDocumentImageRef {
  /** Random; also the capability the public image route serves the image by. */
  id: string;
  documentId: string;
  /** The chunk an inline image is anchored to; null for a primary image or an unanchored one. */
  chunkId: string | null;
  /**
   * For an inline image read for evidence: the cited chunk it was found by. Of the chunk it is
   * anchored to and every cited chunk of its document whose figure keys name it, that is the one
   * that comes first in the order `chunkIds` was given in. Null for a primary image.
   */
  citedChunkId: string | null;
  role: DocumentImageRole;
  /** Order within the document. */
  position: number;
  alt: string;
  caption: string | null;
  width: number;
  height: number;
  sha256: string;
  /**
   * How many documents in the workspace name an image with this content as their
   * own stored image in the same role, this one included, counted no higher than the reader was
   * asked to count.
   */
  sharedDocumentCount: number;
}

/** Reads the stored images an answer's evidence can present. */
export interface DocumentImageEvidenceReader {
  /**
   * The workspace's stored images that belong to the evidence: the primary images of
   * `documentIds` and the inline images of `chunkIds`: those anchored to a cited chunk, and those
   * whose figure's reading a cited chunk of the same document covers. `chunkIds` is in evidence
   * order. An image is returned once, named for one cited chunk. Pending images are never returned.
   */
  listStoredForEvidence(input: {
    workspaceId: string;
    documentIds: readonly string[];
    chunkIds: readonly string[];
    /** Where counting the documents that share a picture stops, so the count costs at most this many index reads. */
    sharedDocumentCountLimit: number;
  }): Promise<StoredDocumentImageRef[]>;
}

/** Finds the stored copy the public image route serves for an image id and width. */
export interface DocumentImageObjectLookup {
  /** The widest rendition of a stored image no wider than `width`, or null when there is none to serve. */
  findServable(input: { imageId: string; width: number }): Promise<StoredDocumentObject | null>;
}

/**
 * An image a document's content names, as a source hands it to ingestion: an address and what the
 * content says about it, never its bytes.
 */
export interface DocumentImageCandidate {
  /**
   * Absolute http(s) address, or, for a picture embedded in an uploaded file, `embedded:` and the
   * SHA-256 of its bytes (only the file's own reader may name one).
   */
  sourceUrl: string;
  role: DocumentImageRole;
  alt?: string;
  caption?: string | null;
  /** Inline only: where the image sits, as an offset into the `content` handed to ingestion. */
  textOffset?: number | null;
  /** A picture an uploaded PDF embeds: the page it is first painted on, from 1. */
  pageNumber?: number | null;
}

/** A candidate as the document keeps it: in document order, and placed in the stored text. */
export interface PlacedDocumentImage {
  sourceUrl: string;
  role: DocumentImageRole;
  alt: string;
  caption: string | null;
  position: number;
  /** Inline only: an offset into the document's stored text, which the chunks' offsets index. */
  textOffset: number | null;
  /** A picture an uploaded PDF embeds: the page it is first painted on; null for any other image. */
  pageNumber: number | null;
}

/** Records the images a document's content names, ahead of capture. */
export interface DocumentImageCandidateWriter {
  /**
   * Makes the document's rows match `images`, by address: a new address becomes a pending row, a
   * kept one takes its new place and text, and an address the content no longer names is released
   * for the sweep. `captureNeeded` is true when a new address or a moved inline image needs the
   * capture job.
   */
  recordCandidates(input: {
    workspaceId: string;
    documentId: string;
    images: readonly PlacedDocumentImage[];
    /**
     * False when `images` are only the ones a read cut short reached: the document's other rows
     * are kept as they are rather than released. Absent means the list is the whole content's.
     */
    complete?: boolean;
  }): Promise<{ captureNeeded: boolean }>;
}

/**
 * A row's status. `skipped` is an image capture will not keep (too small, unreadable, refused, or an
 * uploaded file's picture still pending after the capture job's last attempt); it is never shown and
 * never fetched again.
 */
export type DocumentImageStatus = "pending" | "stored" | "skipped";

/**
 * An image's status as a document's detail lists it: a pending image capture's walk finds over the
 * limit is `over_limit`, so `pending` always means capture will fetch it.
 */
export type ListedDocumentImageStatus = DocumentImageStatus | "over_limit";

/** One stored copy of an image, as the row lists it. */
export interface DocumentImageRendition extends StoredDocumentObject {
  width: number;
  height: number;
  generation: string | null;
}

/** A document's image row, as the capture job reads it. */
export interface CapturableDocumentImage {
  id: string;
  role: DocumentImageRole;
  status: DocumentImageStatus;
  position: number;
  textOffset: number | null;
  chunkId: string | null;
  sourceUrl: string;
  sourceEtag: string | null;
  sha256: string | null;
  renditions: DocumentImageRendition[];
}

/** What the capture job reads and writes about a document's images. */
export interface DocumentImageCaptureStore {
  /** Whether the document names any image at all, so a document without one never queues capture. */
  hasImages(documentId: string): Promise<boolean>;
  listForCapture(input: { workspaceId: string; documentId: string }): Promise<CapturableDocumentImage[]>;
  /** False when the row is gone or its document released it; the caller then deletes the copies it wrote. */
  markStored(input: {
    id: string;
    chunkId: string | null;
    width: number;
    height: number;
    sha256: string;
    sourceEtag: string | null;
    renditions: readonly DocumentImageRendition[];
  }): Promise<boolean>;
  /**
   * Appends copies at widths a stored row lacks, when its bytes are still the ones they were
   * encoded from (`sha256`) and the width is still missing: a copy another run added first, or
   * of bytes that changed since, is not appended. Never rewrites a copy the row lists. Returns
   * the copies not appended, for the caller to delete.
   */
  addMissingRenditions(input: { id: string; sha256: string; renditions: readonly DocumentImageRendition[] }): Promise<DocumentImageRendition[]>;
  /** A stored image whose source did not change keeps its copies; only its anchor moves. A released row is left alone. */
  reanchor(input: { id: string; chunkId: string | null }): Promise<void>;
  /** Never shown or fetched again. Returns the copies a formerly stored image listed, to delete. */
  markSkipped(id: string): Promise<DocumentImageRendition[]>;
  /** Back to pending without copies, as when an image falls beyond the per-document limit. Returns the copies to delete. */
  resetToPending(id: string): Promise<DocumentImageRendition[]>;
  /**
   * Skips these images in one update, only those still pending: a picture a live run stored meanwhile
   * is never touched. Pending rows hold no copies, so none is returned to delete.
   */
  skipPending(input: { workspaceId: string; documentId: string; ids: readonly string[] }): Promise<void>;
  /** Puts the document's skipped images back to pending, for the next capture to judge again. */
  resetSkipped(input: { workspaceId: string; documentId: string }): Promise<void>;
}

/** A published upload the sweep for uploads awaiting capture examines, with what tells its type. */
export interface UploadCaptureCandidate {
  documentId: string;
  workspaceId: string;
  documentRevision: number;
  sourceFilename: string | null;
  sourceMimeType: string | null;
}

/**
 * The cheap first cut of the sweep that queues capture again for uploads: published uploads with a
 * pending image, fewer than `MAX_STORED_IMAGES_PER_DOCUMENT` stored, and no capture job for their
 * revision that is still to run or ended failed, by document id after `afterDocumentId`. The limit
 * walk over each one's rows decides whether capture would fetch anything.
 */
export interface UploadCaptureCandidates {
  listUploadCaptureCandidates(input: { limit: number; afterDocumentId: string | null }): Promise<UploadCaptureCandidate[]>;
}

/**
 * A document's image as its detail lists it: what the content names and whether capture kept it,
 * with the address of its stored copy once it did.
 */
export interface DocumentImageSummary {
  id: string;
  role: DocumentImageRole;
  status: ListedDocumentImageStatus;
  alt: string;
  caption: string | null;
  /** The source's upright size; null until the image is stored. */
  width: number | null;
  height: number | null;
  sourceUrl: string;
  /**
   * A stored picture that so many documents in the workspace carry in the same role that it is the
   * site's (a banner, a logo on every upload): answers never show it as this document's own.
   */
  siteWide: boolean;
  /**
   * The address of the stored copy at the default width, the card widths as a `srcset`, and the
   * full-size copy a viewer opens; present once stored.
   */
  src?: string;
  srcSet?: string;
  fullSizeSrc?: string;
  /** A picture an uploaded PDF embeds: the page it is first painted on. */
  pageNumber?: number;
}

/** A stored picture the document's text shows, and where: what a reading of the text places. */
export interface DocumentTextPicture {
  id: string;
  /** An offset into the stored text; null when its place in the text was not found. */
  textOffset: number | null;
  /** A picture an uploaded PDF embeds: the page it is first painted on. */
  pageNumber: number | null;
}

/** A document's image as it is listed: the summary its detail shows, and its place in the stored text. */
export interface AddressedDocumentImage {
  summary: DocumentImageSummary;
  /** An offset into the stored text; null when its place in the text was not found. */
  textOffset: number | null;
}

/** Lists every image a document's content names, in document order, for its detail and its reading. */
export interface DocumentImageListing {
  listForDocument(input: { workspaceId: string; documentId: string }): Promise<AddressedDocumentImage[]>;
}

/** A document's image row as its detail is built from: its share count in place of the verdicts, and its place. */
export type ListedDocumentImage = Omit<DocumentImageSummary, "siteWide" | "src" | "srcSet" | "fullSizeSrc" | "pageNumber"> & {
  /** As on {@link StoredDocumentImageRef}: zero for an unstored image. */
  sharedDocumentCount: number;
  textOffset: number | null;
  pageNumber: number | null;
};

/** Reads a document's image rows, counting shared pictures no higher than asked. */
export interface DocumentImageRows {
  listForDocument(input: { workspaceId: string; documentId: string; sharedDocumentCountLimit: number }): Promise<ListedDocumentImage[]>;
}

/** The rows a deleted document, or a re-sync, released: their stored copies are deleted, then the rows. */
export interface ReleasedDocumentImageStore {
  /** Oldest first, by when each was released or last tried. */
  listReleased(limit: number): Promise<Array<{ id: string; renditions: DocumentImageRendition[] }>>;
  /** For rows whose copies did not all delete: they go to the back of the queue, to be tried again. */
  touchReleased(ids: readonly string[]): Promise<void>;
  deleteReleased(ids: readonly string[]): Promise<void>;
}
