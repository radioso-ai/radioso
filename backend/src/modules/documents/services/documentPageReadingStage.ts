import { createHash } from "node:crypto";

import {
  normalizeText,
  openPdfPageRenderer,
  readPdfPages,
  type OpenPdfPage,
  type PdfPageLayout,
  type PdfPageRenderer,
} from "@radioso/document-parser";

import type {
  DocumentPageReader,
  PageReadingBlock,
  PageReadingImage,
  PageReadingPicture,
} from "../../../shared/domain/documentPageReading.js";
import { isUsageLimitExceededError, type UsageLimitPolicy } from "../../../shared/domain/usageLimitPolicy.js";
import { errorClassOf } from "../../../shared/observability/errorClass.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";
import type { TelemetryService } from "../../../shared/observability/telemetry/telemetryService.js";
import { isModelCallTimeout } from "../../../shared/infra/llm/modelCallTimeout.js";
import { MIN_DOCUMENT_IMAGE_SHORT_SIDE_PX } from "../contracts/documentImages.js";
import { mergePageReadings } from "../domain/pageReading/pageReadingMerge.js";
import { pageReadingInputKey, selectPagesToRead } from "../domain/pageReading/pageReadingPlan.js";
import type { DocumentPageReadingReport } from "../domain/pageReading/pageReadingReport.js";
import type { PageReadingStore } from "../domain/pageReading/pageReadingStore.js";
import { PageImagesInFlight } from "./pageImagesInFlight.js";

/**
 * What the stage did to a document's text: left it as parsed (with what to report, if anything),
 * merged in its pages' tables and figures, or ran out of this run's time with pages left, so the
 * job runs again and picks up where it stopped.
 */
export type DocumentPageReadingStageResult =
  | { kind: "unchanged"; report: DocumentPageReadingReport | null }
  | { kind: "merged"; markdownContent: string; report: DocumentPageReadingReport }
  | { kind: "continue" };

export interface DocumentPageReadingStageInput {
  job: { id: string; workspaceId: string; documentId: string; documentRevision: number };
  /** The uploaded file the text was parsed from; null for a document with no file. */
  file: { buffer: Buffer; fileType: string } | null;
  /** The text parsing stored for the file, which every merged page keeps verbatim. */
  textLayer: string;
  /** The workspace's `pdfPageReadingEnabled`. */
  enabled: boolean;
  /** When the job's run began (ms): the run's budget counts from it, not from the stage. */
  runStartedAt?: number;
}

export interface DocumentPageReadingStagePort {
  run(input: DocumentPageReadingStageInput): Promise<DocumentPageReadingStageResult>;
}

/** How one run of the stage spends the job's time (a run lives inside one 300 s worker request). */
interface PageReadingBudget {
  /** Reading the file's layout; past it the stage reads no page. */
  layoutMs: number;
  /** No page starts after this much of the run, and a failed page is not tried again after it. */
  readingMs: number;
  /** A run that read pages and is past this leaves chunking and embedding to a fresh run. */
  mergeByMs: number;
  /** Pages the model reads at once. The renderer draws one page at a time whatever this is. */
  concurrency: number;
  /** The bytes of images the reads in flight may hold before the next page waits to be drawn. */
  imageBytesInFlight: number;
}

/**
 * Up to four pages are read at once, and a page waits to be drawn while the reads in flight hold
 * 8 MiB of images or more: a page of text with a screenshot draws to 1 to 3 MiB, so four such
 * pages are read together, while pages with posters and pictures drawn closer, about 4 to 16 MiB
 * each, go two or one at a time. Each read holds its images about five times over until its call
 * ends (as they are, as base64, and in the request's JSON and its bytes), so this keeps the
 * requests in flight to a few tens of MiB.
 */
const DEFAULT_BUDGET: PageReadingBudget = {
  layoutMs: 45_000,
  readingMs: 120_000,
  mergeByMs: 150_000,
  concurrency: 4,
  imageBytesInFlight: 8 * 1024 * 1024,
};
const PAGE_READING_SURFACE = "document_page_reading";
const PAGE_READ_OPERATION = "document_page_read";
/** ~216 dpi: small print in a screenshot stays legible (the provider's own PDF input does not reach it). */
const RENDER_SCALE = 3;
/**
 * Each of a page's pictures is also drawn on its own at about this many pixels, roughly what a
 * vision model takes in from one image before scaling it down, since it scales the whole page down
 * further than a poster's small print survives. The largest pictures go, up to the cap per page.
 */
const PICTURE_PIXELS = 1_600_000;
const MAX_PICTURE_SCALE = 8;
const MAX_PICTURES_PER_PAGE = 4;
/**
 * A picture covering more of the page than this is left to the page image: the model sees the
 * page at about `PICTURE_PIXELS` too, so drawing it alone would show it hardly closer.
 */
const MAX_PICTURE_PAGE_SHARE = 0.6;
/** How pages are drawn for reading: part of every reading's key, so a change reads pages again. */
const READING_METHOD = `page@${RENDER_SCALE}x;pictures:${MAX_PICTURES_PER_PAGE}@${PICTURE_PIXELS}px<=${MAX_PICTURE_PAGE_SHARE}`;
const ATTEMPTS = 2;

/** How one attempt to read a page ended, as a bounded metric label. */
type PageReadAttemptOutcome = "read" | "timed_out" | "failed";
type PageOutcome = "read" | "failed" | "over_quota" | "unfinished";

interface PendingPage {
  pageNumber: number;
  inputKey: string;
  textLayer: string;
  /** The pictures to draw closer, in reading order, at the scale each is drawn. */
  pictures: Array<{ box: PdfPageLayout["pictures"][number]["box"]; scale: number }>;
  size: { width: number; height: number };
}

/** A page drawn for its read, with `release` letting its images go once the read ends; no page image when it could not be drawn. */
interface DrawnPage {
  pageImage: PageReadingImage | null;
  pictures: PageReadingPicture[];
  release: () => void;
}

const sha256 = (buffer: Buffer): string => createHash("sha256").update(buffer).digest("hex");

/**
 * The page's largest pictures, up to the cap, in reading order, each clipped to the page and with
 * the scale that draws it at about `PICTURE_PIXELS`. A picture covering most of the page is left to
 * the page image.
 */
const picturesToDrawCloser = (page: Pick<PdfPageLayout, "pictures" | "width" | "height">): PendingPage["pictures"] => {
  type Box = PdfPageLayout["pictures"][number]["box"];
  const area = (box: Box) => (box.right - box.left) * (box.bottom - box.top);
  const onPage = (box: Box): Box => ({
    left: Math.max(0, box.left),
    top: Math.max(0, box.top),
    right: Math.min(page.width, box.right),
    bottom: Math.min(page.height, box.bottom),
  });
  const pageArea = page.width * page.height;
  return page.pictures
    .map((picture) => onPage(picture.box))
    .filter((box) => box.right > box.left && box.bottom > box.top && area(box) <= pageArea * MAX_PICTURE_PAGE_SHARE)
    .sort((larger, smaller) => area(smaller) - area(larger))
    .slice(0, MAX_PICTURES_PER_PAGE)
    .map((box) => ({ box, scale: Math.min(MAX_PICTURE_SCALE, Math.sqrt(PICTURE_PIXELS / area(box))) }))
    .sort((upper, lower) => upper.box.top - lower.box.top || upper.box.left - lower.box.left);
};

/**
 * Reads the tables and figures in a PDF's pages with the workspace's chat model, between parsing
 * and chunking. Only pages carrying a picture of their own content or a ruled table are read; each
 * page keeps its text layer verbatim, and the stage adds what the page shows. A reading is stored
 * by what it was read from, so a run cut short by the worker's time budget resumes where it
 * stopped and a reprocess of an unchanged file pays for no page twice. Each page read is reserved
 * against the plan's usage first. A page is tried twice, then keeps only its text and the
 * document is marked degraded; the stage never fails a document.
 */
export class DocumentPageReadingStage implements DocumentPageReadingStagePort {
  private readonly budget: PageReadingBudget;
  private readonly now: () => number;

  constructor(private readonly deps: {
    reader: DocumentPageReader;
    store: PageReadingStore;
    usageLimits?: Pick<UsageLimitPolicy, "reserveAnswer">;
    readPages?: typeof readPdfPages;
    openRenderer?: typeof openPdfPageRenderer;
    metrics?: Pick<MetricsRegistry, "incrementCounter" | "observeHistogram">;
    telemetry?: Pick<TelemetryService, "emit">;
    logger?: Pick<AppLogger, "info" | "warn">;
    now?: () => number;
    budget?: Partial<PageReadingBudget>;
  }) {
    this.budget = { ...DEFAULT_BUDGET, ...deps.budget };
    this.now = deps.now ?? Date.now;
  }

  async run(input: DocumentPageReadingStageInput): Promise<DocumentPageReadingStageResult> {
    if (!input.enabled || input.file?.fileType !== "pdf") return { kind: "unchanged", report: null };
    const startedAt = this.now();
    // Parsing the file came first and chunking and embedding follow, inside the same request.
    const runStartedAt = Math.min(input.runStartedAt ?? startedAt, startedAt);
    const { buffer } = input.file;
    const layout = await (this.deps.readPages ?? readPdfPages)({
      buffer,
      limits: { minShortSidePx: MIN_DOCUMENT_IMAGE_SHORT_SIDE_PX, timeBudgetMs: this.budget.layoutMs },
    });
    const selected = new Set(selectPagesToRead(layout.pages));
    const skipped = async (reason: NonNullable<DocumentPageReadingReport["reason"]>): Promise<DocumentPageReadingStageResult> => {
      const report = { outcome: "skipped" as const, reason, pagesSelected: selected.size, pagesRead: 0, pagesFailed: 0, pagesOverQuota: 0 };
      await this.finish(input, report, { durationMs: this.now() - startedAt, read: 0, reused: 0 });
      return { kind: "unchanged", report };
    };
    if (layout.truncated) return skipped("layout_unreadable");
    if (selected.size === 0) return { kind: "unchanged", report: null };
    // The merge keeps each page's text as the layout read it, which must be the text parsing stored.
    const layoutText = normalizeText(layout.pages.map((page) => `\n\n${page.text}`).join(""));
    if (layoutText !== input.textLayer) return skipped("layout_unreadable");
    const profile = await this.deps.reader.profileFor(input.job.workspaceId);
    if (!profile) return skipped("model_cannot_read");

    const fileSha256 = sha256(buffer);
    const stored = new Map((await this.deps.store.listForDocument({ workspaceId: input.job.workspaceId, documentId: input.job.documentId }))
      .map((reading) => [reading.pageNumber, reading]));
    const readings = new Map<number, PageReadingBlock[]>();
    const pending: PendingPage[] = [];
    let failed = 0;
    for (const page of layout.pages) {
      if (!selected.has(page.pageNumber)) continue;
      const inputKey = pageReadingInputKey({ fileSha256, pageNumber: page.pageNumber, profile, method: READING_METHOD });
      const known = stored.get(page.pageNumber);
      if (known?.inputKey === inputKey && known.outcome === "read") readings.set(page.pageNumber, known.blocks);
      else if (known?.inputKey === inputKey && known.documentRevision === input.job.documentRevision) failed += 1;
      else {
        pending.push({
          pageNumber: page.pageNumber,
          inputKey,
          textLayer: page.text,
          pictures: picturesToDrawCloser(page),
          size: { width: page.width, height: page.height },
        });
      }
    }
    const reused = readings.size;
    this.count("reused", reused);

    const outcomes = await this.readPages(input, { buffer, pageCount: layout.pages.length }, pending, readings, runStartedAt);
    failed += outcomes.failed;
    if (outcomes.unfinished > 0 || (outcomes.read > 0 && this.now() - runStartedAt > this.budget.mergeByMs)) {
      await this.deps.telemetry?.emit({
        eventType: "document.worker.page_reading_completed",
        severity: "info",
        correlation: { workspaceId: input.job.workspaceId, documentId: input.job.documentId, jobId: input.job.id },
        metrics: { pagesSelected: selected.size, pagesRead: outcomes.read, pagesReused: reused, pagesLeft: outcomes.unfinished, durationMs: this.now() - startedAt },
        tags: { outcome: "continued" },
      });
      return { kind: "continue" };
    }

    const report: DocumentPageReadingReport = {
      outcome: failed + outcomes.overQuota > 0 ? "degraded" : "read",
      reason: null,
      pagesSelected: selected.size,
      pagesRead: readings.size,
      pagesFailed: failed,
      pagesOverQuota: outcomes.overQuota,
    };
    await this.finish(input, report, { durationMs: this.now() - startedAt, read: outcomes.read, reused });
    // Readings that found nothing past the text layer leave the text as parsing stored it.
    if ([...readings.values()].every((blocks) => blocks.length === 0)) return { kind: "unchanged", report };
    return { kind: "merged", markdownContent: mergePageReadings({ pages: layout.pages, readings }), report };
  }

  private async readPages(
    input: DocumentPageReadingStageInput,
    file: { buffer: Buffer; pageCount: number },
    pending: PendingPage[],
    readings: Map<number, PageReadingBlock[]>,
    runStartedAt: number,
  ): Promise<{ read: number; failed: number; overQuota: number; unfinished: number }> {
    const tally = { read: 0, failed: 0, overQuota: 0, unfinished: 0 };
    if (pending.length === 0) return tally;
    const deadline = runStartedAt + this.budget.readingMs;
    const queue = [...pending];
    const imagesInFlight = new PageImagesInFlight(this.budget.imageBytesInFlight);
    let quotaSpent = false;
    const renderer = await (this.deps.openRenderer ?? openPdfPageRenderer)({ buffer: file.buffer }).catch((error: unknown) => {
      this.deps.logger?.warn({ ...this.ids(input), errorClass: errorClassOf(error) }, "document_page_renderer_unavailable");
      return null;
    });
    // A file the renderer cannot open, or reads as other pages than the layout did (a damaged page
    // tree each recovers its own way), keeps every page's text, as a page that failed to draw does.
    if (!renderer || renderer.pageCount !== file.pageCount) {
      if (renderer) this.deps.logger?.warn({ ...this.ids(input), layoutPages: file.pageCount, rendererPages: renderer.pageCount }, "document_page_count_mismatch");
      await renderer?.close();
      tally.failed = pending.length;
      this.count("failed", pending.length);
      return tally;
    }
    let started = 0;
    try {
      const reader = async (): Promise<void> => {
        while (queue.length > 0 && !quotaSpent && this.now() < deadline) {
          const page = queue.shift();
          if (!page) return;
          // The run's first page is drawn whole and read whatever the time, so each run reads at
          // least one page, even one whose drawing alone outlasts the run's reading time.
          const drawBy = started === 0 ? Number.POSITIVE_INFINITY : deadline;
          started += 1;
          const outcome = await this.readPage(input, { renderer, imagesInFlight }, page, { deadline, drawBy }, readings);
          if (outcome === "over_quota") {
            quotaSpent = true;
            tally.overQuota += 1;
          } else if (outcome === "unfinished") {
            tally.unfinished += 1;
          } else {
            tally[outcome] += 1;
          }
        }
      };
      // Every page in flight settles before the renderer closes; the first error is raised after.
      const settled = await Promise.allSettled(Array.from({ length: Math.min(this.budget.concurrency, queue.length) }, () => reader().catch((error: unknown) => {
        queue.length = 0;
        throw error;
      })));
      const rejected = settled.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (rejected) throw rejected.reason;
    } finally {
      await renderer.close();
    }
    // Pages never started: past the plan's usage they keep their text; past the deadline the next run reads them.
    if (quotaSpent) tally.overQuota += queue.length;
    else tally.unfinished += queue.length;
    this.count("over_quota", tally.overQuota);
    return tally;
  }

  private async readPage(
    input: DocumentPageReadingStageInput,
    drawing: { renderer: PdfPageRenderer; imagesInFlight: PageImagesInFlight },
    page: PendingPage,
    { deadline, drawBy }: { deadline: number; drawBy: number },
    readings: Map<number, PageReadingBlock[]>,
  ): Promise<PageOutcome> {
    const { job } = input;
    let reservation: Awaited<ReturnType<UsageLimitPolicy["reserveAnswer"]>> | null = null;
    try {
      reservation = (await this.deps.usageLimits?.reserveAnswer({
        workspaceId: job.workspaceId,
        surface: PAGE_READING_SURFACE,
        usage: "page_read",
      })) ?? null;
    } catch (error) {
      if (isUsageLimitExceededError(error)) return "over_quota";
      throw error;
    }
    const drawn = await this.draw(input, drawing, page, drawBy);
    if (drawn === "unfinished") {
      await reservation?.release();
      return "unfinished";
    }
    const { pageImage, pictures, release } = drawn;
    let blocks: PageReadingBlock[] | null = null;
    try {
      for (let attempt = 1; pageImage && !blocks && attempt <= ATTEMPTS; attempt += 1) {
        const started = this.now();
        try {
          blocks = await this.deps.reader.read({
            pageImage,
            pictures,
            textLayer: page.textLayer,
            usage: {
              workspaceId: job.workspaceId,
              documentId: job.documentId,
              documentRevision: job.documentRevision,
              surface: "documents",
              operation: PAGE_READ_OPERATION,
              attemptKey: `document:${job.documentId}:${job.documentRevision}:page:${page.pageNumber}:${page.inputKey.slice(0, 12)}:${job.id}:${attempt}`,
            },
          });
          this.observeAttempt("read", started);
        } catch (error) {
          const outcome: PageReadAttemptOutcome = isModelCallTimeout(error) ? "timed_out" : "failed";
          this.observeAttempt(outcome, started);
          this.deps.logger?.warn(
            { ...this.ids(input), pageNumber: page.pageNumber, attempt, outcome, errorClass: errorClassOf(error) },
            "document_page_read_failed",
          );
          if (attempt < ATTEMPTS && this.now() >= deadline) {
            await reservation?.release();
            return "unfinished";
          }
        }
      }
    } finally {
      release();
    }
    if (blocks) {
      // Stored before the usage is committed: a commit that fails fails the job, and its retry
      // reuses this reading rather than paying for the page again.
      await this.save(input, { pageNumber: page.pageNumber, inputKey: page.inputKey, outcome: "read", documentRevision: job.documentRevision, blocks });
      readings.set(page.pageNumber, blocks);
      await reservation?.commit();
      this.count("read", 1);
      return "read";
    }
    await reservation?.release();
    await this.save(input, { pageNumber: page.pageNumber, inputKey: page.inputKey, outcome: "failed", documentRevision: job.documentRevision, blocks: [] });
    this.count("failed", 1);
    return "failed";
  }

  /** One attempt's duration, by how it ended, so how close reads come to the timeout, and how often they hit it, shows. */
  private observeAttempt(outcome: PageReadAttemptOutcome, startedAt: number): void {
    this.deps.metrics?.observeHistogram("document_page_reading_page_duration_seconds", {
      help: "Time a model took on one attempt to read a PDF page's tables and figures, by how the attempt ended: read, timed_out, or failed.",
      labels: { outcome },
      value: (this.now() - startedAt) / 1000,
      buckets: [2, 5, 10, 15, 20, 30, 45, 60, 90],
    });
  }

  /**
   * The page drawn whole, then its pictures drawn closer, while the renderer holds the page open
   * once: pdf.js decodes the page's pictures once for all of them. The page waits for its turn among
   * the images reads in flight hold, so the pages after it wait too, and its own images count from
   * the moment they are drawn until `release`. The page is let go before the model reads the
   * images, so a model call never holds what drawing it took. A page whose turn comes, or whose
   * drawing ends, past `drawBy` is left to the next run: drawn then, it is read with every picture
   * it is drawn with, never without the ones time ran out for. No page image when the page could
   * not be drawn.
   */
  private async draw(
    input: DocumentPageReadingStageInput,
    { renderer, imagesInFlight }: { renderer: PdfPageRenderer; imagesInFlight: PageImagesInFlight },
    page: PendingPage,
    drawBy: number,
  ): Promise<DrawnPage | "unfinished"> {
    const turn = await imagesInFlight.turn();
    try {
      if (this.now() >= drawBy) return "unfinished";
      const { pageImage, pictures } = await renderer.withPage(page.pageNumber, async (open) => {
        const rendered = await open.render({ scale: RENDER_SCALE });
        return { pageImage: { data: rendered.image, mediaType: rendered.mediaType }, pictures: await this.drawPictures(input, open, page, drawBy) };
      });
      if (this.now() >= drawBy) return "unfinished";
      const bytes = pictures.reduce((total, picture) => total + picture.image.data.length, pageImage.data.length);
      return { pageImage, pictures, release: turn.hold(bytes) };
    } catch (error) {
      this.deps.logger?.warn({ ...this.ids(input), pageNumber: page.pageNumber, errorClass: errorClassOf(error) }, "document_page_render_failed");
      return { pageImage: null, pictures: [], release: () => undefined };
    } finally {
      turn.end();
    }
  }

  /** Each picture drawn closer, until `drawBy`; one that cannot be drawn is left to the page image. */
  private async drawPictures(
    input: DocumentPageReadingStageInput,
    open: OpenPdfPage,
    page: PendingPage,
    drawBy: number,
  ): Promise<PageReadingPicture[]> {
    const drawn: PageReadingPicture[] = [];
    for (const picture of page.pictures) {
      if (this.now() >= drawBy) break;
      try {
        const rendered = await open.render({ scale: picture.scale, maxPixels: PICTURE_PIXELS, region: picture.box });
        drawn.push({
          image: { data: rendered.image, mediaType: rendered.mediaType },
          box: {
            left: picture.box.left / page.size.width,
            top: picture.box.top / page.size.height,
            right: picture.box.right / page.size.width,
            bottom: picture.box.bottom / page.size.height,
          },
        });
      } catch (error) {
        this.deps.logger?.warn({ ...this.ids(input), pageNumber: page.pageNumber, errorClass: errorClassOf(error) }, "document_page_picture_render_failed");
      }
    }
    return drawn;
  }

  /** A reading that could not be stored is still used by this run; only a later run reads the page again. */
  private async save(input: DocumentPageReadingStageInput, reading: Parameters<PageReadingStore["save"]>[0]["reading"]): Promise<void> {
    await this.deps.store.save({ workspaceId: input.job.workspaceId, documentId: input.job.documentId, reading }).catch((error: unknown) => {
      this.deps.logger?.warn({ ...this.ids(input), pageNumber: reading.pageNumber, errorClass: errorClassOf(error) }, "document_page_reading_not_stored");
    });
  }

  private count(outcome: "read" | "reused" | "failed" | "over_quota", value: number): void {
    if (value <= 0) return;
    this.deps.metrics?.incrementCounter("document_page_reading_pages_total", {
      help: "PDF pages the page-reading stage handled, by outcome: read by the model, reused from an earlier reading, failed twice, or left unread past the plan's usage.",
      labels: { outcome },
      value,
    });
  }

  private ids(input: DocumentPageReadingStageInput) {
    return { workspaceId: input.job.workspaceId, documentId: input.job.documentId, jobId: input.job.id };
  }

  private async finish(
    input: DocumentPageReadingStageInput,
    report: DocumentPageReadingReport,
    run: { durationMs: number; read: number; reused: number },
  ): Promise<void> {
    this.deps.logger?.info({ ...this.ids(input), ...report, ...run }, "document_page_reading_completed");
    await this.deps.telemetry?.emit({
      eventType: "document.worker.page_reading_completed",
      severity: report.outcome === "read" ? "info" : "warn",
      correlation: { workspaceId: input.job.workspaceId, documentId: input.job.documentId, jobId: input.job.id },
      metrics: {
        pagesSelected: report.pagesSelected,
        pagesRead: run.read,
        pagesReused: run.reused,
        pagesFailed: report.pagesFailed,
        pagesOverQuota: report.pagesOverQuota,
        durationMs: run.durationMs,
      },
      tags: { outcome: report.outcome, ...(report.reason ? { reason: report.reason } : {}) },
    });
  }
}
