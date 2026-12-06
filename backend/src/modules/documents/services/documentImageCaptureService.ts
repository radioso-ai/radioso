import { createHash, randomBytes } from "node:crypto";

import type { DocumentProcessingJobRecord } from "../../../db/repositories/documentProcessingJobRepository.js";
import type { PublicBytesFetchResult } from "../../../shared/infra/http/publicBytesFetch.js";
import { errorSummaryOf } from "../../../shared/errors/errorReportShape.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";
import { traceOperation } from "../../../shared/observability/tracing/operations.js";
import type { ChunkRepositoryPort, ChunkSummary } from "../contracts/documentContracts.js";
import {
  MIN_DOCUMENT_IMAGE_SHORT_SIDE_PX,
  missingRenditionWidths,
  type CapturableDocumentImage,
  type DocumentImageCaptureStore,
  type DocumentImageRendition,
  type DocumentImageStatus,
  type ReleasedDocumentImageStore,
} from "../contracts/documentImages.js";
import type { DocumentStoragePort } from "../contracts/storage.js";
import { imageLimitWalk, isEmbeddedImageSource, unfinishedKeptImages } from "../domain/documentImageCandidates.js";
import { uploadedImageSource, type UploadedDocumentFile, type UploadedFileImages, type UploadedFilePictures } from "./uploadedFileImages.js";

/** One job's share of the worker's lease: images not reached by then wait for the next capture. */
const CAPTURE_BUDGET_MS = 150_000;
/** Released rows the worker clears after each job. */
const SWEEP_BATCH = 50;

/** Fetches one image a document names; `ifNoneMatch` asks whether a stored one changed. */
export type DocumentImageFetcher = (url: string, options: { ifNoneMatch: string | null }) => Promise<PublicBytesFetchResult>;

export type EncodedDocumentImage =
  | {
      kind: "encoded";
      /** The upright size of the source. */
      width: number;
      height: number;
      /** One WebP per rendition width, in that order; `slotWidth` is the width asked for, `width` what was produced. */
      renditions: Array<{ slotWidth: number; width: number; height: number; webp: Buffer }>;
    }
  | { kind: "refused"; reason: "too_small" | "unsupported_type" | "too_large" | "decode_error" | "busy" };

/** Decodes under the codec's guard and re-encodes to the stored widths, refusing an image under the floor. */
export type DocumentImageEncoder = (
  bytes: Buffer,
  /** `widths`: only these slots are encoded, in this order; absent, every rendition width. */
  options: { minShortSidePx: number; widths?: readonly number[] },
) => Promise<EncodedDocumentImage>;

/**
 * What became of one image. `timeout`, `unreachable` and `busy` leave it pending for the next
 * capture; `deferred` is an uploaded file's picture past the read's byte budget, left pending for
 * the next run and not counted; `over_limit` is one met once the document's places are all held,
 * left unfetched; `out_of_attempts` is a picture skipped because its capture job ended, on its
 * last attempt or by failing, with the picture still pending.
 */
type CaptureOutcome =
  | "stored"
  | "deferred"
  | "reused"
  | "too_small"
  | "unsupported_type"
  | "too_large"
  | "blocked_address"
  | "timeout"
  | "decode_error"
  | "unreachable"
  | "busy"
  | "over_limit"
  | "out_of_attempts";

/** What one image's capture did, and the row's status after it. */
interface CaptureResult {
  outcome: CaptureOutcome;
  status: DocumentImageStatus;
}

const RETRIED_OUTCOMES = new Set<CaptureOutcome>(["timeout", "unreachable", "busy"]);

const FETCH_FAILURE_OUTCOMES: Readonly<Record<Extract<PublicBytesFetchResult, { kind: "failed" }>["reason"], CaptureOutcome>> = {
  blocked: "blocked_address",
  timeout: "timeout",
  too_large: "too_large",
  content_type: "unsupported_type",
  http_status: "unreachable",
  too_many_redirects: "unreachable",
  unreachable: "unreachable",
};

/** A document as capture reads it: its revision, its metadata and, for an upload, its stored file. */
type CapturedDocument = UploadedDocumentFile & { revision: number; metadata?: Record<string, unknown> | null };

interface CaptureDependencies {
  images: DocumentImageCaptureStore & ReleasedDocumentImageStore;
  documents: {
    findByIdAndWorkspaceId(documentId: string, workspaceId: string): Promise<CapturedDocument | null>;
  };
  chunks: Pick<ChunkRepositoryPort, "listSummariesForDocument">;
  storage: DocumentStoragePort;
  fetchImage: DocumentImageFetcher;
  encodeImage: DocumentImageEncoder;
  metrics?: Pick<MetricsRegistry, "incrementCounter" | "observeHistogram"> | null;
  logger?: Pick<AppLogger, "warn" | "info">;
  now?: () => number;
  /** Reads and records the pictures an uploaded file carries; absent, only images with an address are captured. */
  uploadedFiles?: Pick<UploadedFileImages, "record">;
}

/**
 * Where an image came from, as a bounded metric label: the type of the uploaded file that carries
 * it, else the WordPress connector (which marks its documents' metadata with `source: "wordpress"`),
 * else a crawl.
 */
const captureSourceLabel = (
  metadata: Record<string, unknown> | null | undefined,
  image: CapturableDocumentImage,
  upload: Pick<UploadedFilePictures, "source"> | null,
): string => {
  if (upload) return upload.source;
  if (metadata?.source === "wordpress") return image.role === "primary" ? "wordpress_featured" : "wordpress_inline";
  return image.role === "primary" ? "crawler_metadata" : "crawler_inline";
};

/** The chunk whose text holds the offset; past the last chunk's end, the last chunk that starts before it. */
const anchorChunk = (chunks: readonly ChunkSummary[], image: CapturableDocumentImage): string | null => {
  if (image.role !== "inline" || image.textOffset === null) return null;
  const offset = image.textOffset;
  const containing = chunks.find((chunk) => chunk.startOffset <= offset && offset < chunk.endOffset);
  if (containing) return containing.id;
  return chunks.filter((chunk) => chunk.startOffset <= offset).at(-1)?.id ?? null;
};

const objectLeaf = (imageId: string, slotWidth: number): string => `document-image-${imageId}-w${slotWidth}`;

/** The job's answer: `continue` and `retry` put it back in the queue, at once and keeping its attempt, or after a delay. */
type CaptureJobOutcome = "completed" | "continue" | "retry" | "stale" | "deleted";

/** How far one run got with an upload's pending pictures: the ones it stored or skipped, and the ones its read held no bytes for. */
interface UploadRun {
  settled: number;
  deferred: number;
}

/**
 * The document worker's `images` job: fetches each image a document's content names (for an
 * uploaded file, first recording the pictures the file carries and taking an embedded one's bytes
 * from the file), re-encodes it, stores the copies and fills its row, anchored to the published
 * chunks. A stored image whose
 * source has not changed is reused. A failed image never fails the job: an image capture will not
 * keep is marked skipped, one that may work next time stays pending. A page's pending picture waits
 * for the next sync; an uploaded file has none, so its job runs again (`continue` after a run that
 * settled a picture, else `retry`), and on its last attempt skips what is still pending. It also
 * sweeps the images that deleted documents and re-syncs released.
 */
export class DocumentImageCaptureService {
  constructor(private readonly deps: CaptureDependencies) {}

  async capture(job: DocumentProcessingJobRecord, attempt: { lastAttempt: boolean }): Promise<CaptureJobOutcome> {
    return traceOperation({
      name: "document.images.capture",
      attributes: { "radioso.workspace_id": job.workspaceId, "radioso.document_id": job.documentId, "document.revision": job.documentRevision },
      run: () => this.captureDocument(job, attempt),
      resultAttributes: (outcome) => ({ "document.images.outcome": outcome }),
    });
  }

  /** Deletes the stored copies of a batch of released images, then their rows. Never throws. */
  async sweepReleased(): Promise<void> {
    try {
      const released = await this.deps.images.listReleased(SWEEP_BATCH);
      if (released.length === 0) return;
      const swept: string[] = [];
      const kept: string[] = [];
      for (const image of released) {
        // A row goes only with every copy it lists, so no copy is ever left without a row naming it.
        (await this.deleteCopies(image.renditions) ? swept : kept).push(image.id);
      }
      await this.deps.images.deleteReleased(swept);
      if (kept.length > 0) await this.deps.images.touchReleased(kept);
    } catch (error) {
      this.deps.logger?.warn({ error: errorSummaryOf(error) }, "Released document images could not be swept; the next job retries");
    }
  }

  private async captureDocument(job: DocumentProcessingJobRecord, attempt: { lastAttempt: boolean }): Promise<CaptureJobOutcome> {
    const now = this.deps.now ?? Date.now;
    const startedAt = now();
    const document = await this.deps.documents.findByIdAndWorkspaceId(job.documentId, job.workspaceId);
    if (!document) return "deleted";
    if (document.revision !== job.documentRevision) return "stale";
    const upload = await this.deps.uploadedFiles?.record({ workspaceId: job.workspaceId, documentId: job.documentId, document }) ?? null;
    const images = await this.deps.images.listForCapture({ workspaceId: job.workspaceId, documentId: job.documentId });
    const chunks = images.some((image) => image.role === "inline")
      ? await this.deps.chunks.listSummariesForDocument({ documentId: job.documentId, workspaceId: job.workspaceId })
      : [];
    const count = (image: CapturableDocumentImage, outcome: CaptureOutcome): void => this.countOutcome(document, image, upload, outcome);
    const settled = images.map((image) => ({ ...image })).sort((left, right) => left.position - right.position);
    const run: UploadRun = { settled: 0, deferred: 0 };
    // Each image is judged on what this run has settled before it, by the walk a document's detail lists them with.
    const limit = imageLimitWalk();
    for (const image of settled) {
      const place = limit.place(image.status);
      if (place === "skipped") continue;
      if (place === "over_limit") {
        if (image.status === "stored") await this.deleteCopies(await this.deps.images.resetToPending(image.id));
        image.status = "pending";
        count(image, "over_limit");
        continue;
      }
      if (now() - startedAt > CAPTURE_BUDGET_MS) break;
      const result = await this.captureImage(job, image, anchorChunk(chunks, image), upload);
      if (image.status === "pending" && result.status !== "pending") run.settled += 1;
      image.status = result.status;
      limit.settle(image.status);
      if (result.outcome === "deferred") run.deferred += 1;
      else count(image, result.outcome);
    }
    this.deps.metrics?.observeHistogram("document_image_capture_duration_seconds", {
      help: "Time one document's image capture took, fetches and re-encoding included",
      value: (now() - startedAt) / 1000,
      buckets: [0.5, 1, 2.5, 5, 10, 30, 60, 150],
    });
    return upload ? this.settleUpload(job, attempt, settled, run, count) : "completed";
  }

  /**
   * A capture job that fails for good never reaches its own settling step. An uploaded file has no
   * next sync, so its pictures still pending are skipped, and processing the file again tries them
   * again; a page's wait for its next sync. One conditional update skips only rows still pending,
   * since the run that lost its claim may be alive and storing a picture. Never throws.
   */
  async settleAfterFailure(job: DocumentProcessingJobRecord): Promise<void> {
    try {
      const document = await this.deps.documents.findByIdAndWorkspaceId(job.documentId, job.workspaceId);
      if (!document || document.revision !== job.documentRevision) return;
      const source = uploadedImageSource(document);
      if (!source) return;
      const images = await this.deps.images.listForCapture({ workspaceId: job.workspaceId, documentId: job.documentId });
      const unfinished = unfinishedKeptImages(images);
      if (unfinished.length === 0) return;
      await this.deps.images.skipPending({ workspaceId: job.workspaceId, documentId: job.documentId, ids: unfinished.map((image) => image.id) });
      for (const image of unfinished) this.countOutcome(document, image, { source }, "out_of_attempts");
      this.deps.logger?.warn(
        { workspaceId: job.workspaceId, documentId: job.documentId, jobId: job.id, skippedImageCount: unfinished.length },
        "An uploaded file's picture capture job failed with pictures still pending; they are skipped",
      );
    } catch (error) {
      this.deps.logger?.warn(
        { error: errorSummaryOf(error), workspaceId: job.workspaceId, documentId: job.documentId, jobId: job.id },
        "A failed picture capture job's pending pictures could not be skipped",
      );
    }
  }

  private countOutcome(
    document: Pick<CapturedDocument, "metadata">,
    image: CapturableDocumentImage,
    upload: Pick<UploadedFilePictures, "source"> | null,
    outcome: CaptureOutcome,
  ): void {
    this.deps.metrics?.incrementCounter("document_image_capture_total", {
      help: "Images named by documents' content that capture fetched, by where they came from and what became of them",
      labels: { source: captureSourceLabel(document.metadata, image, upload), outcome },
    });
  }

  /**
   * An upload's pictures are captured once per published revision, so no later sync comes for one
   * this run left pending among those the document keeps. A run that stored or skipped any of them
   * gives its attempt back and the job continues at once: a file of many large pictures is captured
   * a byte budget's worth per run without spending its attempts, and every continued run settles
   * at least one pending picture, so the runs end. A run that settled none asks for another attempt,
   * and on the last one skips what is still pending, which also frees its place for a picture past
   * the limit next time.
   */
  private async settleUpload(
    job: DocumentProcessingJobRecord,
    attempt: { lastAttempt: boolean },
    images: readonly CapturableDocumentImage[],
    run: UploadRun,
    count: (image: CapturableDocumentImage, outcome: CaptureOutcome) => void,
  ): Promise<"completed" | "continue" | "retry"> {
    const unfinished = unfinishedKeptImages(images);
    if (unfinished.length === 0) return "completed";
    if (run.settled > 0) {
      this.deps.logger?.info(
        {
          workspaceId: job.workspaceId,
          documentId: job.documentId,
          jobId: job.id,
          settledImageCount: run.settled,
          deferredImageCount: run.deferred,
          unfinishedImageCount: unfinished.length,
          storedImageCount: images.filter((image) => image.status === "stored").length,
        },
        "An uploaded file's picture capture continues in another run: this run settled some of its pictures and others are still pending",
      );
      return "continue";
    }
    if (!attempt.lastAttempt) return "retry";
    for (const image of unfinished) {
      await this.deleteCopies(await this.deps.images.markSkipped(image.id));
      count(image, "out_of_attempts");
    }
    this.deps.logger?.warn(
      { workspaceId: job.workspaceId, documentId: job.documentId, jobId: job.id, attemptCount: job.attemptCount, skippedImageCount: unfinished.length },
      "An uploaded file's pictures were still pending after the capture job's last attempt; they are skipped",
    );
    return "completed";
  }

  private async captureImage(
    job: DocumentProcessingJobRecord,
    image: CapturableDocumentImage,
    chunkId: string | null,
    upload: UploadedFilePictures | null,
  ): Promise<CaptureResult> {
    const keepStored = async (outcome: CaptureOutcome): Promise<CaptureResult> => {
      await this.deps.images.reanchor({ id: image.id, chunkId });
      return { outcome, status: "stored" };
    };
    // A picture stored before the full-size copy existed gets that copy from its source, whatever the source says about having changed.
    const missingWidths = image.status === "stored" ? missingRenditionWidths(image.renditions) : [];
    const staleCopies = missingWidths.length > 0;
    let fetched: PublicBytesFetchResult;
    if (isEmbeddedImageSource(image.sourceUrl)) {
      const bytes = upload?.embedded.get(image.sourceUrl);
      // The key is the hash of the picture's bytes: a stored one under it is the same picture, whatever this run read.
      if (image.status === "stored" && !(staleCopies && bytes)) return keepStored("reused");
      // One the read listed without its bytes is past the byte budget: it waits, uncounted, for the next run.
      // One the read never reached, the file unreadable or the read cut short, is left as it is.
      if (!bytes) return upload?.listed.has(image.sourceUrl) ? { outcome: "deferred", status: image.status } : this.refuse(image, "unreachable");
      fetched = { kind: "fetched", bytes, contentType: null, url: image.sourceUrl };
    } else {
      fetched = await this.deps.fetchImage(image.sourceUrl, { ifNoneMatch: image.status === "stored" && !staleCopies ? image.sourceEtag : null });
    }
    if (fetched.kind === "not_modified") return keepStored("reused");
    if (fetched.kind === "failed") {
      const outcome = FETCH_FAILURE_OUTCOMES[fetched.reason];
      // A stored copy stays while the content names the image; only new bytes can replace it.
      if (image.status === "stored") return keepStored(outcome);
      return this.refuse(image, outcome);
    }
    const sha256 = createHash("sha256").update(fetched.bytes).digest("hex");
    if (image.status === "stored" && image.sha256 === sha256) {
      return staleCopies ? this.addMissingCopies(job, image, { bytes: fetched.bytes, sha256, widths: missingWidths }, keepStored) : keepStored("reused");
    }
    const encoded = await this.deps.encodeImage(fetched.bytes, { minShortSidePx: MIN_DOCUMENT_IMAGE_SHORT_SIDE_PX });
    if (encoded.kind === "refused") {
      if (image.status === "stored" && encoded.reason === "busy") return keepStored("busy");
      return this.refuse(image, encoded.reason);
    }
    const renditions: DocumentImageRendition[] = [];
    for (const rendition of encoded.renditions) {
      const stored = await this.deps.storage.upload({
        workspaceId: job.workspaceId,
        documentId: objectLeaf(image.id, rendition.slotWidth),
        folder: "documents",
        filename: "image.webp",
        mimeType: "image/webp",
        buffer: rendition.webp,
      });
      renditions.push({ ...stored, generation: stored.generation ?? null, width: rendition.slotWidth, height: rendition.height });
    }
    const marked = await this.deps.images.markStored({
      id: image.id,
      chunkId,
      width: encoded.width,
      height: encoded.height,
      sha256,
      sourceEtag: fetched.etag ?? null,
      renditions,
    });
    if (!marked) await this.deleteCopies(renditions);
    // A copy an earlier run added under a name of its own is not overwritten by these, so it goes once the row lists them.
    else await this.deleteCopies(image.renditions.filter((old) => !renditions.some((copy) => copy.objectPath === old.objectPath)));
    return { outcome: "stored", status: "stored" };
  }

  /**
   * Encodes only the widths a stored picture lacks and appends them to its row, under names of their
   * own: the copies it lists are never rewritten, so a visitor is served throughout. A copy the row
   * did not take, because another run appended that width first, is deleted.
   */
  private async addMissingCopies(
    job: DocumentProcessingJobRecord,
    image: CapturableDocumentImage,
    source: { bytes: Buffer; sha256: string; widths: readonly number[] },
    keepStored: (outcome: CaptureOutcome) => Promise<CaptureResult>,
  ): Promise<CaptureResult> {
    const encoded = await this.deps.encodeImage(source.bytes, { minShortSidePx: MIN_DOCUMENT_IMAGE_SHORT_SIDE_PX, widths: source.widths });
    // The copies it lists stay valid whatever this run could not make of the bytes.
    if (encoded.kind === "refused") return keepStored(encoded.reason);
    const tag = randomBytes(6).toString("hex");
    const added: DocumentImageRendition[] = [];
    for (const rendition of encoded.renditions) {
      const stored = await this.deps.storage.upload({
        workspaceId: job.workspaceId,
        documentId: `${objectLeaf(image.id, rendition.slotWidth)}-${tag}`,
        folder: "documents",
        filename: "image.webp",
        mimeType: "image/webp",
        buffer: rendition.webp,
      });
      added.push({ ...stored, generation: stored.generation ?? null, width: rendition.slotWidth, height: rendition.height });
    }
    await this.deleteCopies(await this.deps.images.addMissingRenditions({ id: image.id, sha256: source.sha256, renditions: added }));
    return keepStored("stored");
  }

  /** A refusal that may pass next time leaves the image as it is; any other marks it skipped and drops its copies. */
  private async refuse(image: CapturableDocumentImage, outcome: CaptureOutcome): Promise<CaptureResult> {
    if (RETRIED_OUTCOMES.has(outcome)) return { outcome, status: image.status };
    await this.deleteCopies(await this.deps.images.markSkipped(image.id));
    return { outcome, status: "skipped" };
  }

  /** True when every copy is gone. Elsewhere best effort: a copy left behind is swept with its workspace. */
  private async deleteCopies(renditions: readonly DocumentImageRendition[]): Promise<boolean> {
    const deletions = await Promise.allSettled(renditions.map((rendition) => this.deps.storage.delete({
      bucket: rendition.bucket,
      objectPath: rendition.objectPath,
      generation: rendition.generation,
    })));
    return deletions.every((deletion) => deletion.status === "fulfilled");
  }
}
