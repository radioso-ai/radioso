import { createHash } from "node:crypto";

import {
  normalizeText,
  openPdfPageRenderer,
  readPdfPages,
  type PdfPageLayout,
  type PdfPageRenderer,
} from "@radioso/document-parser";

import type {
  DocumentPageReader,
  PageReadingBlock,
  PageReadingPicture,
  PageReadingRequest,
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
import { BARE_LABEL_LIST_RULE, leavesLargeFigureBare, withSecondReading } from "../domain/pageReading/pageReadingStructure.js";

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
  /** Pages read at once. */
  concurrency: number;
}

const DEFAULT_BUDGET: PageReadingBudget = { layoutMs: 45_000, readingMs: 120_000, mergeByMs: 150_000, concurrency: 4 };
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
/**
 * A page whose reading left a large figure bare is read once more, and what it keeps is stored
 * under this method's key, so later runs reuse it and never read the page a third time. The key
 * names the second-read note and the check's thresholds, so a change to either reads again only
 * the pages read twice; every other page keeps its first key.
 */
const rereadMethod = (noteFingerprint: string): string =>
  `${READING_METHOD};reread:${createHash("sha256").update(`${noteFingerprint}\u0000${BARE_LABEL_LIST_RULE}`).digest("hex").slice(0, 12)}`;
const ATTEMPTS = 2;

/** How one attempt to read a page ended, as a bounded metric label. */
type PageReadAttemptOutcome = "read" | "timed_out" | "failed";
type PageOutcome = "read" | "failed" | "over_quota" | "unfinished";
/** How a second read ended: its reading kept, the first kept, the read failed, or no time or usage was left for it. */
type RereadOutcome = "improved" | "not_improved" | "failed" | "skipped";
type PageImages = Pick<PageReadingRequest, "pageImage" | "pictures">;
type Reservation = Awaited<ReturnType<UsageLimitPolicy["reserveAnswer"]>> | null;

interface PendingPage {
  pageNumber: number;
  inputKey: string;
  /** The key the page's reading is stored under once the page has been read a second time. */
  rereadKey: string;
  textLayer: string;
  /** The pictures to draw closer, in reading order, at the scale each is drawn. */
  pictures: Array<{ box: PdfPageLayout["pictures"][number]["box"]; scale: number }>;
  layout: Pick<PdfPageLayout, "width" | "height" | "pictures">;
  /** A stored reading that left a large figure bare: the page is only read a second time. */
  firstReading?: PageReadingBlock[];
}

/**
 * What reading one queued page did: its outcome (none for a second read), whether it asked the
 * model a second time, whether the plan's usage ran out, and the page to read a second time, which
 * goes to the back of the queue so every unread page is read first.
 */
interface PageWork {
  outcome: PageOutcome | null;
  reread: boolean;
  quotaSpent: boolean;
  readAgain?: PendingPage;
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
 * document is marked degraded; the stage never fails a document. A reading that writes a large
 * figure as a bare list of labels has the page read once more, and keeps the better reading.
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
      await this.finish(input, report, { durationMs: this.now() - startedAt, read: 0, reread: 0, reused: 0 });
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
    const rereadKeyMethod = rereadMethod(this.deps.reader.rereadFingerprint());
    const stored = new Map((await this.deps.store.listForDocument({ workspaceId: input.job.workspaceId, documentId: input.job.documentId }))
      .map((reading) => [reading.pageNumber, reading]));
    const readings = new Map<number, PageReadingBlock[]>();
    const pending: PendingPage[] = [];
    const rereads: PendingPage[] = [];
    let failed = 0;
    for (const page of layout.pages) {
      if (!selected.has(page.pageNumber)) continue;
      const keyFor = (method: string) => pageReadingInputKey({ fileSha256, pageNumber: page.pageNumber, profile, method });
      const pendingPage: PendingPage = {
        pageNumber: page.pageNumber,
        inputKey: keyFor(READING_METHOD),
        rereadKey: keyFor(rereadKeyMethod),
        textLayer: page.text,
        pictures: picturesToDrawCloser(page),
        layout: page,
      };
      const known = stored.get(page.pageNumber);
      if (known?.outcome === "read" && known.inputKey === pendingPage.rereadKey) readings.set(page.pageNumber, known.blocks);
      else if (known?.outcome === "read" && known.inputKey === pendingPage.inputKey) {
        readings.set(page.pageNumber, known.blocks);
        // Stored without a second read: before re-reads existed, or by a run whose time ran out.
        if (leavesLargeFigureBare(page, known.blocks)) rereads.push({ ...pendingPage, firstReading: known.blocks });
      } else if (known?.inputKey === pendingPage.inputKey && known.documentRevision === input.job.documentRevision) failed += 1;
      else pending.push(pendingPage);
    }
    const reused = readings.size;
    this.count("reused", reused);

    // Pages never read go first; a second read only improves a page that has a reading.
    const outcomes = await this.readPages(input, { buffer, pageCount: layout.pages.length }, [...pending, ...rereads], readings, runStartedAt);
    failed += outcomes.failed;
    const modelReads = outcomes.read + outcomes.reread;
    if (outcomes.unfinished > 0 || (modelReads > 0 && this.now() - runStartedAt > this.budget.mergeByMs)) {
      await this.deps.telemetry?.emit({
        eventType: "document.worker.page_reading_completed",
        severity: "info",
        correlation: { workspaceId: input.job.workspaceId, documentId: input.job.documentId, jobId: input.job.id },
        metrics: {
          pagesSelected: selected.size,
          pagesRead: outcomes.read,
          pagesReread: outcomes.reread,
          pagesReused: reused,
          pagesLeft: outcomes.unfinished,
          durationMs: this.now() - startedAt,
        },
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
    await this.finish(input, report, { durationMs: this.now() - startedAt, read: outcomes.read, reread: outcomes.reread, reused });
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
  ): Promise<{ read: number; reread: number; failed: number; overQuota: number; unfinished: number }> {
    const tally = { read: 0, reread: 0, failed: 0, overQuota: 0, unfinished: 0 };
    if (pending.length === 0) return tally;
    const deadline = runStartedAt + this.budget.readingMs;
    const queue = [...pending];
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
      const unread = pending.filter((page) => !page.firstReading).length;
      tally.failed = unread;
      this.count("failed", unread);
      this.countReread("skipped", pending.length - unread);
      return tally;
    }
    try {
      const reader = async (): Promise<void> => {
        while (queue.length > 0 && !quotaSpent && this.now() < deadline) {
          const page = queue.shift();
          if (!page) return;
          const work = await this.readPage(input, renderer, page, deadline, readings);
          if (work.quotaSpent) quotaSpent = true;
          if (work.reread) tally.reread += 1;
          if (work.readAgain) queue.push(work.readAgain);
          if (work.outcome === "over_quota") tally.overQuota += 1;
          else if (work.outcome) tally[work.outcome] += 1;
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
    // Pages never started: past the plan's usage they keep their text; past the deadline the next
    // run reads them. A page left unread a second time keeps its first key, so a later run reads it
    // a second time.
    const unread = queue.filter((page) => !page.firstReading).length;
    if (quotaSpent) tally.overQuota += unread;
    else tally.unfinished += unread;
    this.countReread("skipped", queue.length - unread);
    this.count("over_quota", tally.overQuota);
    return tally;
  }

  private async readPage(
    input: DocumentPageReadingStageInput,
    renderer: PdfPageRenderer,
    page: PendingPage,
    deadline: number,
    readings: Map<number, PageReadingBlock[]>,
  ): Promise<PageWork> {
    if (page.firstReading) return { outcome: null, ...(await this.readAgain(input, renderer, page, page.firstReading, deadline, readings)) };
    const { job } = input;
    const reservation = await this.reserve(input);
    if (reservation === "over_quota") return { outcome: "over_quota", reread: false, quotaSpent: true };
    const images = await this.draw(input, renderer, page, deadline);
    let blocks: PageReadingBlock[] | null = null;
    for (let attempt = 1; images && !blocks && attempt <= ATTEMPTS; attempt += 1) {
      const request = { ...images, textLayer: page.textLayer, usage: this.usage(input, page, String(attempt)) };
      blocks = await this.attemptRead(input, page, request, "document_page_read_failed", { attempt });
      if (!blocks && attempt < ATTEMPTS && this.now() >= deadline) {
        await reservation?.release();
        return { outcome: "unfinished", reread: false, quotaSpent: false };
      }
    }
    if (blocks) {
      // Stored before the usage is committed: a commit that fails fails the job, and its retry
      // reuses this reading rather than paying for the page again.
      await this.save(input, { pageNumber: page.pageNumber, inputKey: page.inputKey, outcome: "read", documentRevision: job.documentRevision, blocks });
      readings.set(page.pageNumber, blocks);
      await reservation?.commit();
      this.count("read", 1);
      const readAgain = leavesLargeFigureBare(page.layout, blocks) ? { ...page, firstReading: blocks } : undefined;
      return { outcome: "read", reread: false, quotaSpent: false, ...(readAgain ? { readAgain } : {}) };
    }
    await reservation?.release();
    await this.save(input, { pageNumber: page.pageNumber, inputKey: page.inputKey, outcome: "failed", documentRevision: job.documentRevision, blocks: [] });
    this.count("failed", 1);
    return { outcome: "failed", reread: false, quotaSpent: false };
  }

  /**
   * Reads a page whose reading wrote a large figure as a bare list of labels once more, asking for
   * its rows and paths, and puts the second reading's figure in place of the bare one when it has
   * more structure. The second read is a page read like the first: reserved, timed and committed,
   * or released when it fails. A second reading, kept or not, is stored under the page's re-read
   * key, so no later run reads the page a third time. A second read that fails, or would start past
   * the run's reading deadline or the plan's usage, leaves the first reading under its own key for
   * a later run to try again, once per run.
   */
  private async readAgain(
    input: DocumentPageReadingStageInput,
    renderer: PdfPageRenderer,
    page: PendingPage,
    first: PageReadingBlock[],
    deadline: number,
    readings: Map<number, PageReadingBlock[]>,
  ): Promise<Omit<PageWork, "outcome">> {
    const skipped = (quotaSpent: boolean) => {
      this.countReread("skipped");
      return { reread: false, quotaSpent };
    };
    if (this.now() >= deadline) return skipped(false);
    const reservation = await this.reserve(input);
    if (reservation === "over_quota") return skipped(true);
    const images = await this.draw(input, renderer, page, deadline);
    const second = images
      ? await this.attemptRead(input, page, { ...images, textLayer: page.textLayer, rereadOf: "bare_label_list", usage: this.usage(input, page, "reread") }, "document_page_reread_failed")
      : null;
    if (!second) {
      await reservation?.release();
      this.countReread("failed");
      return { reread: images !== null, quotaSpent: false };
    }
    const { blocks, improved } = withSecondReading(page.layout, first, second);
    await this.save(input, { pageNumber: page.pageNumber, inputKey: page.rereadKey, outcome: "read", documentRevision: input.job.documentRevision, blocks });
    readings.set(page.pageNumber, blocks);
    await reservation?.commit();
    this.countReread(improved ? "improved" : "not_improved");
    return { reread: true, quotaSpent: false };
  }

  /** A page read reserved against the plan's usage; `over_quota` when the plan has none left. */
  private async reserve(input: DocumentPageReadingStageInput): Promise<Reservation | "over_quota"> {
    try {
      return (await this.deps.usageLimits?.reserveAnswer({
        workspaceId: input.job.workspaceId,
        surface: PAGE_READING_SURFACE,
        usage: "page_read",
      })) ?? null;
    } catch (error) {
      if (isUsageLimitExceededError(error)) return "over_quota";
      throw error;
    }
  }

  /** The page drawn whole, then its pictures drawn closer; null when the page itself cannot be drawn. */
  private async draw(input: DocumentPageReadingStageInput, renderer: PdfPageRenderer, page: PendingPage, deadline: number): Promise<PageImages | null> {
    let pageImage: PageReadingRequest["pageImage"];
    try {
      const rendered = await renderer.render(page.pageNumber, { scale: RENDER_SCALE });
      pageImage = { data: rendered.image, mediaType: rendered.mediaType };
    } catch (error) {
      this.deps.logger?.warn({ ...this.ids(input), pageNumber: page.pageNumber, errorClass: errorClassOf(error) }, "document_page_render_failed");
      return null;
    }
    return { pageImage, pictures: await this.drawPictures(input, renderer, page, deadline) };
  }

  private usage(input: DocumentPageReadingStageInput, page: PendingPage, attempt: string): PageReadingRequest["usage"] {
    const { job } = input;
    return {
      workspaceId: job.workspaceId,
      documentId: job.documentId,
      documentRevision: job.documentRevision,
      surface: "documents",
      operation: PAGE_READ_OPERATION,
      attemptKey: `document:${job.documentId}:${job.documentRevision}:page:${page.pageNumber}:${page.inputKey.slice(0, 12)}:${job.id}:${attempt}`,
    };
  }

  /** One timed call to the reader; null when it failed, which is logged under `message` with how it ended. */
  private async attemptRead(
    input: DocumentPageReadingStageInput,
    page: PendingPage,
    request: PageReadingRequest,
    message: string,
    fields: Record<string, number> = {},
  ): Promise<PageReadingBlock[] | null> {
    const started = this.now();
    try {
      const blocks = await this.deps.reader.read(request);
      this.observeAttempt("read", started);
      return blocks;
    } catch (error) {
      const outcome: PageReadAttemptOutcome = isModelCallTimeout(error) ? "timed_out" : "failed";
      this.observeAttempt(outcome, started);
      this.deps.logger?.warn({ ...this.ids(input), pageNumber: page.pageNumber, ...fields, outcome, errorClass: errorClassOf(error) }, message);
      return null;
    }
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

  /** Each picture drawn closer; one that cannot be drawn, or any left past the run's deadline, is left to the page image. */
  private async drawPictures(
    input: DocumentPageReadingStageInput,
    renderer: PdfPageRenderer,
    page: PendingPage,
    deadline: number,
  ): Promise<PageReadingPicture[]> {
    const drawn: PageReadingPicture[] = [];
    for (const picture of page.pictures) {
      if (this.now() >= deadline) break;
      try {
        const rendered = await renderer.render(page.pageNumber, { scale: picture.scale, maxPixels: PICTURE_PIXELS, region: picture.box });
        drawn.push({
          image: { data: rendered.image, mediaType: rendered.mediaType },
          box: {
            left: picture.box.left / page.layout.width,
            top: picture.box.top / page.layout.height,
            right: picture.box.right / page.layout.width,
            bottom: picture.box.bottom / page.layout.height,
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
      help: "PDF pages the page-reading stage handled, once each, by outcome: read by the model, reused from an earlier reading (a stored reading then read a second time included), failed twice, or left unread past the plan's usage. Second reads are counted in document_page_reading_rereads_total.",
      labels: { outcome },
      value,
    });
  }

  private countReread(outcome: RereadOutcome, value = 1): void {
    if (value <= 0) return;
    this.deps.metrics?.incrementCounter("document_page_reading_rereads_total", {
      help: "PDF pages read a second time because their reading wrote a large figure as a bare label list, by outcome: improved (the second reading kept), not_improved (the first kept), failed, or skipped (no reading time or plan usage left).",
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
    run: { durationMs: number; read: number; reread: number; reused: number },
  ): Promise<void> {
    this.deps.logger?.info({ ...this.ids(input), ...report, ...run }, "document_page_reading_completed");
    await this.deps.telemetry?.emit({
      eventType: "document.worker.page_reading_completed",
      severity: report.outcome === "read" ? "info" : "warn",
      correlation: { workspaceId: input.job.workspaceId, documentId: input.job.documentId, jobId: input.job.id },
      metrics: {
        pagesSelected: report.pagesSelected,
        pagesRead: run.read,
        pagesReread: run.reread,
        pagesReused: run.reused,
        pagesFailed: report.pagesFailed,
        pagesOverQuota: report.pagesOverQuota,
        durationMs: run.durationMs,
      },
      tags: { outcome: report.outcome, ...(report.reason ? { reason: report.reason } : {}) },
    });
  }
}
