import { createHash } from "node:crypto";

import { parseDocument, type PdfPageRenderer } from "@radioso/document-parser";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import { pageReadingInputKey } from "../../../src/modules/documents/domain/pageReading/pageReadingPlan.js";
import type { StoredPageReading } from "../../../src/modules/documents/domain/pageReading/pageReadingStore.js";
import { DocumentPageReadingStage, type DocumentPageReadingStageInput } from "../../../src/modules/documents/services/documentPageReadingStage.js";
import type { DocumentPageReader, PageReadingBlock, PageReadingRequest } from "../../../src/shared/domain/documentPageReading.js";
import { USAGE_LIMIT_EXCEEDED_CODE } from "../../../src/shared/domain/usageLimitPolicy.js";
import { ProviderRequestTimeoutError } from "../../../src/shared/infra/llm/providerTimeouts.js";
import { MetricsRegistry } from "../../../src/shared/observability/metrics/metricsRegistry.js";
import { buildPdf, tableGrid, type PdfPage } from "../../support/documentFileFixtures.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const DOCUMENT_ID = "22222222-2222-4222-8222-222222222222";

let screenshot: Buffer;
let manual: Buffer;
let textLayer: string;

const screenshotPage = (): PdfPage => ({
  text: "Connecting the harbour light controller",
  lines: [
    { text: "Serial number format:  HL 204   B", y: 690 },
    { text: "Then close the dialog and restart the controller.", y: 200 },
  ],
  images: [{ width: 640, height: 400, data: screenshot, filter: "DCTDecode", place: [320, 0, 0, 200, 72, 400] }],
});

const tablePage = (): PdfPage => ({
  text: "Cable lengths",
  lines: [{ text: "Model Length", y: 650 }, { text: "HL-1 12 m", y: 625 }, { text: "Use the longer cable outdoors.", y: 400 }],
  rules: tableGrid({ x: 72, y: 600, width: 320, height: 66, rows: 2, columns: 2 }),
});

beforeAll(async () => {
  screenshot = await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 40, g: 90, b: 160 } } }).jpeg().toBuffer();
  manual = buildPdf([screenshotPage(), { text: "A page of plain text." }, tablePage()]);
  textLayer = (await parseDocument({ buffer: manual, filename: "manual.pdf", mimeType: "application/pdf" })).text;
});

const figure: PageReadingBlock = {
  kind: "figure",
  box: { left: 0.1, top: 0.24, right: 0.65, bottom: 0.5 },
  description: "The settings dialog with the speed row highlighted.",
  markdown: "Speed: 19200 baud",
};
const table: PageReadingBlock = {
  kind: "table",
  box: { left: 0.1, top: 0.15, right: 0.65, bottom: 0.25 },
  description: "",
  markdown: "| Model | Length |\n| --- | --- |\n| HL-1 | 12 m |",
};

class InMemoryPageReadings {
  readonly rows = new Map<number, StoredPageReading>();
  async listForDocument() {
    return [...this.rows.values()];
  }
  async save(input: { reading: StoredPageReading }) {
    this.rows.set(input.reading.pageNumber, input.reading);
  }
}

class FakeReader implements DocumentPageReader {
  readonly calls: PageReadingRequest[] = [];
  failing = new Set<number>();
  profile: string | null = "openai:gpt-5.4-mini:abc";
  constructor(private readonly onRead?: () => void) {}
  async profileFor() {
    return this.profile;
  }
  rereadFingerprint() {
    return "note-1";
  }
  async read(request: PageReadingRequest) {
    this.calls.push(request);
    this.onRead?.();
    const page = Number(/page:(\d+)/.exec(request.usage.attemptKey)?.[1]);
    if (this.failing.has(page)) throw new Error("provider_timeout");
    return page === 1 ? [figure] : [table];
  }
}

type RenderOptions = Parameters<PdfPageRenderer["render"]>[1];

const fakeRenderer = async (): Promise<PdfPageRenderer> => ({
  pageCount: 3,
  render: async (pageNumber, options?: RenderOptions) => ({
    image: Buffer.from(options?.region ? `picture-${pageNumber}` : `page-${pageNumber}`),
    mediaType: "image/png",
    width: 10,
    height: 10,
  }),
  close: async () => undefined,
});

/** A renderer that records what it was asked to draw, and fails to draw any region when told to. */
const recordingRenderer = (options: { regionsFail?: boolean; onRender?: () => void } = {}) => {
  const renders: Array<{ pageNumber: number; options: RenderOptions }> = [];
  const open = async (): Promise<PdfPageRenderer> => ({
    ...(await fakeRenderer()),
    render: async (pageNumber, renderOptions?: RenderOptions) => {
      renders.push({ pageNumber, options: renderOptions });
      options.onRender?.();
      if (renderOptions?.region && options.regionsFail) throw new Error("Rendering the page took too long");
      return (await fakeRenderer()).render(pageNumber, renderOptions);
    },
  });
  return { renders, open };
};

const usageLimits = (allowed = Number.POSITIVE_INFINITY) => {
  const ledger = { reserved: 0, committed: 0, released: 0 };
  return {
    ledger,
    reserveAnswer: async () => {
      if (ledger.reserved >= allowed) throw Object.assign(new Error("Usage limit reached"), { code: USAGE_LIMIT_EXCEEDED_CODE });
      ledger.reserved += 1;
      return { commit: async () => { ledger.committed += 1; }, release: async () => { ledger.released += 1; } };
    },
  };
};

const input = (overrides: Partial<DocumentPageReadingStageInput> = {}): DocumentPageReadingStageInput => ({
  job: { id: "job-1", workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, documentRevision: 3 },
  file: { buffer: manual, fileType: "pdf" },
  textLayer,
  enabled: true,
  ...overrides,
});

const setup = (options: {
  reader?: FakeReader;
  allowed?: number;
  now?: () => number;
  store?: InMemoryPageReadings;
  openRenderer?: typeof fakeRenderer;
} = {}) => {
  const reader = options.reader ?? new FakeReader();
  const store = options.store ?? new InMemoryPageReadings();
  const limits = usageLimits(options.allowed);
  const metrics = new MetricsRegistry();
  const stage = new DocumentPageReadingStage({
    reader, store, usageLimits: limits, openRenderer: options.openRenderer ?? fakeRenderer, metrics, ...(options.now ? { now: options.now } : {}),
  });
  return { stage, reader, store, ledger: limits.ledger, metrics };
};

describe("DocumentPageReadingStage", () => {
  it("leaves the text alone when the workspace turned it off, or the file is not a PDF", async () => {
    const { stage, reader } = setup();

    expect(await stage.run(input({ enabled: false }))).toEqual({ kind: "unchanged", report: null });
    expect(await stage.run(input({ file: { buffer: Buffer.from("# Notes"), fileType: "md" } }))).toEqual({ kind: "unchanged", report: null });
    expect(reader.calls).toHaveLength(0);
  });

  it("leaves a PDF with no picture or ruled table alone, without asking the model", async () => {
    const { stage, reader } = setup();
    const plain = buildPdf([{ text: "Only words here." }]);
    const plainText = (await parseDocument({ buffer: plain, filename: "plain.pdf", mimeType: "application/pdf" })).text;

    expect(await stage.run(input({ file: { buffer: plain, fileType: "pdf" }, textLayer: plainText }))).toEqual({ kind: "unchanged", report: null });
    expect(reader.calls).toHaveLength(0);
  });

  it("reads only the pages with a picture or a ruled table, and merges what they show into the verbatim text", async () => {
    const { stage, reader, store, ledger } = setup();

    const result = await stage.run(input());

    expect(reader.calls.map((call) => /page:(\d+)/.exec(call.usage.attemptKey)?.[1])).toEqual(expect.arrayContaining(["1", "3"]));
    expect(reader.calls).toHaveLength(2);
    expect(reader.calls[0]?.usage).toMatchObject({ surface: "documents", operation: "document_page_read", documentId: DOCUMENT_ID, documentRevision: 3 });
    expect(result).toMatchObject({
      kind: "merged",
      report: { outcome: "read", reason: null, pagesSelected: 2, pagesRead: 2, pagesFailed: 0, pagesOverQuota: 0 },
    });
    const merged = result.kind === "merged" ? result.markdownContent : "";
    expect(merged).toContain("Serial number format:  HL 204   B");
    expect(merged).toMatch(/<!-- figure [0-9a-f]{16} -->\n> The settings dialog with the speed row highlighted\.\n>\n> Speed: 19200 baud/);
    expect(merged).toContain("| HL-1 | 12 m |");
    expect(merged).toContain("<!-- page 2 -->\nA page of plain text.");
    expect(ledger).toEqual({ reserved: 2, committed: 2, released: 0 });
    expect([...store.rows.values()].map((row) => row.outcome)).toEqual(["read", "read"]);
  });

  it("sends each picture on a page drawn closer after the page, named by its box on the page", async () => {
    const renderer = recordingRenderer();
    const { stage, reader } = setup({ openRenderer: renderer.open });

    await stage.run(input());

    const pageOne = reader.calls.find((call) => call.usage.attemptKey.includes("page:1:"));
    const pageThree = reader.calls.find((call) => call.usage.attemptKey.includes("page:3:"));
    expect(pageOne?.pageImage.data.toString()).toBe("page-1");
    expect(pageOne?.pictures.map((picture) => picture.image.data.toString())).toEqual(["picture-1"]);
    // The screenshot covers x 72..392 and y 192..392 of the 612 x 792 page.
    const box = pageOne?.pictures[0]?.box;
    expect(box?.left).toBeCloseTo(72 / 612, 3);
    expect(box?.top).toBeCloseTo(192 / 792, 3);
    expect(box?.right).toBeCloseTo(392 / 612, 3);
    expect(box?.bottom).toBeCloseTo(392 / 792, 3);
    const drawn = renderer.renders.find((render) => render.options?.region);
    expect(drawn?.pageNumber).toBe(1);
    expect(drawn?.options?.region).toEqual({ left: 72, top: 192, right: 392, bottom: 392 });
    expect(drawn?.options?.scale).toBeGreaterThan(3);
    // A page read for its ruled table alone has no picture to send.
    expect(pageThree?.pictures).toEqual([]);
  });

  it("draws a half-page poster closer, leaves a picture covering most of its page to the page image, and clips one running off the page", async () => {
    // Three different pictures: one painted on three pages would be decoration.
    const [poster, photo, bleed] = await Promise.all([[200, 40, 40], [40, 160, 60], [90, 90, 90]].map(([r, g, b]) =>
      sharp({ create: { width: 640, height: 400, channels: 3, background: { r: r ?? 0, g: g ?? 0, b: b ?? 0 } } }).jpeg().toBuffer()));
    const picture = (data: Buffer | undefined, place: [number, number, number, number, number, number]) =>
      ({ width: 640, height: 400, data: data ?? screenshot, filter: "DCTDecode" as const, place });
    const posters = buildPdf([
      { text: "Workshop poster", images: [picture(poster, [470, 0, 0, 500, 71, 150])] },
      { text: "Full-page photo", images: [picture(photo, [612, 0, 0, 792, 0, 0])] },
      { text: "Bleeding photo", images: [picture(bleed, [400, 0, 0, 300, -20, -20])] },
    ]);
    const postersText = (await parseDocument({ buffer: posters, filename: "posters.pdf", mimeType: "application/pdf" })).text;
    const renderer = recordingRenderer();
    const { stage, reader } = setup({ openRenderer: renderer.open });

    await stage.run(input({ file: { buffer: posters, fileType: "pdf" }, textLayer: postersText }));

    const picturesOf = (page: number) => reader.calls.find((call) => call.usage.attemptKey.includes(`page:${page}:`))?.pictures ?? [];
    expect(picturesOf(1)).toHaveLength(1);
    expect(picturesOf(2)).toEqual([]);
    expect(picturesOf(3)).toHaveLength(1);
    expect(renderer.renders.find((render) => render.pageNumber === 3 && render.options?.region)?.options?.region).toEqual({ left: 0, top: 512, right: 380, bottom: 792 });
    const bleeding = picturesOf(3)[0]?.box;
    expect(bleeding?.left).toBe(0);
    expect(bleeding?.bottom).toBe(1);
  });

  it("sends the page without its pictures once the run's reading time is spent", async () => {
    let clock = 0;
    const renderer = recordingRenderer({ onRender: () => { clock += 200_000; } });
    const reader = new FakeReader();
    const stage = new DocumentPageReadingStage({
      reader, store: new InMemoryPageReadings(), openRenderer: renderer.open, now: () => clock, budget: { concurrency: 1 },
    });

    await stage.run(input());

    expect(reader.calls[0]?.pictures).toEqual([]);
    expect(renderer.renders.some((render) => render.options?.region)).toBe(false);
  });

  it("reads a page without a picture that could not be drawn", async () => {
    const renderer = recordingRenderer({ regionsFail: true });
    const { stage, reader } = setup({ openRenderer: renderer.open });

    const result = await stage.run(input());

    expect(result.kind).toBe("merged");
    expect(reader.calls.find((call) => call.usage.attemptKey.includes("page:1:"))?.pictures).toEqual([]);
  });

  it("reads a page again when its stored reading was drawn another way", async () => {
    const store = new InMemoryPageReadings();
    const fileSha256 = createHash("sha256").update(manual).digest("hex");
    for (const pageNumber of [1, 3]) {
      store.rows.set(pageNumber, {
        pageNumber,
        inputKey: pageReadingInputKey({ fileSha256, pageNumber, profile: "openai:gpt-5.4-mini:abc", method: "page@3x" }),
        outcome: "read",
        documentRevision: 3,
        blocks: [figure],
      });
    }
    const { stage, reader } = setup({ store });

    await stage.run(input());

    expect(reader.calls).toHaveLength(2);
  });

  it("reuses the pages it read for an unchanged file, at no new cost", async () => {
    const store = new InMemoryPageReadings();
    const first = await setup({ store }).stage.run(input());
    const again = setup({ store });

    const second = await again.stage.run(input({ job: { id: "job-2", workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, documentRevision: 4 } }));

    expect(again.reader.calls).toHaveLength(0);
    expect(again.ledger.reserved).toBe(0);
    expect(second).toEqual(first);
  });

  it("tries a failing page twice, then keeps its text, marks the document degraded and gives the reservation back", async () => {
    const reader = new FakeReader();
    reader.failing.add(1);
    const { stage, store, ledger } = setup({ reader });

    const result = await stage.run(input());

    expect(reader.calls.filter((call) => call.usage.attemptKey.includes("page:1:"))).toHaveLength(2);
    expect(result).toMatchObject({ kind: "merged", report: { outcome: "degraded", pagesRead: 1, pagesFailed: 1 } });
    expect(result.kind === "merged" && result.markdownContent.includes("<!-- figure")).toBe(false);
    expect(store.rows.get(1)).toMatchObject({ outcome: "failed", documentRevision: 3 });
    expect(ledger).toEqual({ reserved: 2, committed: 1, released: 1 });
  });

  describe("page read duration by outcome", () => {
    const durationSeries = (metrics: MetricsRegistry) =>
      metrics.renderPrometheus().split("\n").filter((line) => line.startsWith("radioso_document_page_reading_page_duration_seconds_count"));

    const runWith = async (failure: (() => Error) | null, advanceMs: number) => {
      let clock = 1_000_000;
      const warnings: Array<Record<string, unknown>> = [];
      const reader = new FakeReader(() => { clock += advanceMs; });
      const read = reader.read.bind(reader);
      reader.read = async (request) => {
        if (failure && /page:1:/.test(request.usage.attemptKey)) {
          reader.calls.push(request);
          clock += advanceMs;
          throw failure();
        }
        return read(request);
      };
      const store = new InMemoryPageReadings();
      const metrics = new MetricsRegistry();
      const stage = new DocumentPageReadingStage({
        reader, store, openRenderer: fakeRenderer, metrics, now: () => clock,
        logger: { info: () => undefined, warn: ((fields: Record<string, unknown>, message: string) => { if (message === "document_page_read_failed") warnings.push(fields); }) as never },
      });
      await stage.run(input());
      return { metrics, warnings };
    };

    it("records a read page's duration as read", async () => {
      const { metrics, warnings } = await runWith(null, 3_000);
      const series = durationSeries(metrics);
      expect(series).toHaveLength(1);
      expect(series[0]).toContain('outcome="read"');
      expect(series[0]).toMatch(/ 2$/); // the two pages worth reading, one attempt each
      expect(warnings).toHaveLength(0);
    });

    it("records every attempt of a page that timed out as timed_out, and names the outcome in the log", async () => {
      const { metrics, warnings } = await runWith(() => new DOMException("The operation was aborted due to timeout", "TimeoutError"), 20_000);
      const series = durationSeries(metrics);
      expect(series.find((line) => line.includes('outcome="timed_out"'))).toMatch(/ 2$/);
      expect(series.find((line) => line.includes('outcome="read"'))).toMatch(/ 1$/);
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toMatchObject({ errorClass: "TimeoutError", outcome: "timed_out" });
    });

    it("records a timeout a wrapper carries as timed_out", async () => {
      const { metrics } = await runWith(() => new Error("wrapped", { cause: new ProviderRequestTimeoutError("page read", 60_000) }), 5_000);
      expect(durationSeries(metrics).find((line) => line.includes('outcome="timed_out"'))).toMatch(/ 2$/);
    });

    it("records an abort that is not a timeout as failed", async () => {
      const { metrics } = await runWith(() => new DOMException("aborted", "AbortError"), 5_000);
      const series = durationSeries(metrics);
      expect(series.find((line) => line.includes('outcome="failed"'))).toMatch(/ 2$/);
      expect(series.some((line) => line.includes('outcome="timed_out"'))).toBe(false);
    });

    it("records every attempt of a page whose reader threw as failed", async () => {
      const { metrics, warnings } = await runWith(() => new Error("provider_unavailable"), 4_000);
      const series = durationSeries(metrics);
      expect(series.find((line) => line.includes('outcome="failed"'))).toMatch(/ 2$/);
      expect(series.some((line) => line.includes('outcome="timed_out"'))).toBe(false);
      expect(warnings[0]).toMatchObject({ outcome: "failed" });
    });
  });

  it("does not try a failed page again within its revision, and does on the next", async () => {
    const reader = new FakeReader();
    reader.failing.add(1);
    const store = new InMemoryPageReadings();
    await setup({ reader, store }).stage.run(input());
    const sameRevision = setup({ store });
    const nextRevision = setup({ store });

    await sameRevision.stage.run(input({ job: { id: "job-2", workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, documentRevision: 3 } }));
    const retried = await nextRevision.stage.run(input({ job: { id: "job-3", workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, documentRevision: 4 } }));

    expect(sameRevision.reader.calls).toHaveLength(0);
    expect(nextRevision.reader.calls).toHaveLength(1);
    expect(retried).toMatchObject({ kind: "merged", report: { outcome: "read", pagesRead: 2 } });
  });

  it("stops reading when the plan's usage runs out, and keeps the rest of the pages' text", async () => {
    const { stage, reader } = setup({ allowed: 1 });

    const result = await stage.run(input());

    expect(reader.calls).toHaveLength(1);
    expect(result).toMatchObject({ kind: "merged", report: { outcome: "degraded", pagesRead: 1, pagesFailed: 0, pagesOverQuota: 1 } });
  });

  it("hands the rest of the pages to the next run when this run's time is spent, and that run finishes them", async () => {
    let clock = 0;
    const store = new InMemoryPageReadings();
    // Every page read takes a minute: the second cannot start inside a 90-second budget.
    const reader = new FakeReader(() => { clock += 60_000; });
    const stage = new DocumentPageReadingStage({
      reader, store, usageLimits: usageLimits(), openRenderer: fakeRenderer, now: () => clock,
      budget: { readingMs: 50_000, mergeByMs: 200_000, concurrency: 1 },
    });

    expect(await stage.run(input())).toEqual({ kind: "continue" });
    expect(store.rows.size).toBe(1);

    clock = 0;
    const finished = await stage.run(input());

    expect(reader.calls).toHaveLength(2);
    expect(finished).toMatchObject({ kind: "merged", report: { outcome: "read", pagesRead: 2 } });
  });

  it("leaves chunking to a fresh run when reading took most of this one", async () => {
    let clock = 0;
    const reader = new FakeReader(() => { clock += 80_000; });
    const stage = new DocumentPageReadingStage({
      reader, store: new InMemoryPageReadings(), openRenderer: fakeRenderer, now: () => clock,
      budget: { readingMs: 200_000, mergeByMs: 150_000, concurrency: 1 },
    });

    expect(await stage.run(input())).toEqual({ kind: "continue" });
    expect((await stage.run(input())).kind).toBe("merged");
  });

  it("leaves the text alone when no page it read added anything, and still reports the run", async () => {
    const reader = new FakeReader();
    reader.read = async (request) => {
      reader.calls.push(request);
      return [];
    };
    const { stage } = setup({ reader });

    const result = await stage.run(input());

    expect(result).toEqual({
      kind: "unchanged",
      report: { outcome: "read", reason: null, pagesSelected: 2, pagesRead: 2, pagesFailed: 0, pagesOverQuota: 0 },
    });
  });

  it("reports a layout it ran out of time reading, even before it found a page worth reading", async () => {
    const { reader } = setup();
    const readPages = async () => ({ pages: [], truncated: true });

    const result = await new DocumentPageReadingStage({ reader, store: new InMemoryPageReadings(), readPages, openRenderer: fakeRenderer }).run(input());

    expect(result).toEqual({
      kind: "unchanged",
      report: { outcome: "skipped", reason: "layout_unreadable", pagesSelected: 0, pagesRead: 0, pagesFailed: 0, pagesOverQuota: 0 },
    });
  });

  it("keeps every page's text, and the document, when the file cannot be drawn", async () => {
    const { stage, reader, ledger } = setup({ openRenderer: async () => { throw new Error("Invalid PDF structure"); } });

    const result = await stage.run(input());

    expect(reader.calls).toHaveLength(0);
    expect(ledger.reserved).toBe(0);
    expect(result).toMatchObject({ kind: "unchanged", report: { outcome: "degraded", pagesRead: 0, pagesFailed: 2 } });
  });

  it("keeps every page's text when the renderer reads the file as other pages than the layout did", async () => {
    const { stage, reader } = setup({ openRenderer: async () => ({ ...(await fakeRenderer()), pageCount: 4 }) });

    const result = await stage.run(input());

    expect(reader.calls).toHaveLength(0);
    expect(result).toMatchObject({ kind: "unchanged", report: { outcome: "degraded", pagesFailed: 2 } });
  });

  it("lets every page in flight settle before failing the run on a usage ledger error", async () => {
    const reader = new FakeReader();
    let reservations = 0;
    const settledReads: number[] = [];
    reader.read = async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      settledReads.push(Number(/:page:(\d+):/.exec(request.usage.attemptKey)?.[1]));
      return [figure];
    };
    let closed = false;
    const stage = new DocumentPageReadingStage({
      reader,
      store: new InMemoryPageReadings(),
      openRenderer: async () => ({ ...(await fakeRenderer()), close: async () => { closed = true; } }),
      usageLimits: {
        reserveAnswer: async () => {
          reservations += 1;
          if (reservations === 2) throw new Error("connection reset");
          return { commit: async () => { expect(closed).toBe(false); }, release: async () => undefined };
        },
      },
    });

    await expect(stage.run(input())).rejects.toThrow("connection reset");
    expect(settledReads).toHaveLength(1);
    expect(closed).toBe(true);
  });

  it("does not read a page again when committing its usage fails", async () => {
    const reader = new FakeReader();
    const store = new InMemoryPageReadings();
    const stage = new DocumentPageReadingStage({
      reader,
      store,
      openRenderer: fakeRenderer,
      budget: { concurrency: 1 },
      usageLimits: { reserveAnswer: async () => ({ commit: async () => { throw new Error("ledger down"); }, release: async () => undefined }) },
    });

    await expect(stage.run(input())).rejects.toThrow("ledger down");
    expect(reader.calls).toHaveLength(1);
    expect([...store.rows.values()].map((row) => row.outcome)).toEqual(["read"]);
  });

  it("reports why it read nothing when the workspace's model cannot read images", async () => {
    const reader = new FakeReader();
    reader.profile = null;
    const { stage } = setup({ reader });

    expect(await stage.run(input())).toEqual({
      kind: "unchanged",
      report: { outcome: "skipped", reason: "model_cannot_read", pagesSelected: 2, pagesRead: 0, pagesFailed: 0, pagesOverQuota: 0 },
    });
    expect(reader.calls).toHaveLength(0);
  });

  describe("a large figure read back as a bare label list", () => {
    let posterPdf: Buffer;
    let posterText: string;
    let posterAndTablePdf: Buffer;
    let posterAndTableText: string;

    beforeAll(async () => {
      const board = await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 200, g: 40, b: 40 } } }).jpeg().toBuffer();
      // A poster covering about half of a letter page: x 71..541, y 142..642.
      const posterPage: PdfPage = { text: "Beacon profiles", images: [{ width: 640, height: 400, data: board, filter: "DCTDecode", place: [470, 0, 0, 500, 71, 150] }] };
      posterPdf = buildPdf([posterPage]);
      posterText = (await parseDocument({ buffer: posterPdf, filename: "poster.pdf", mimeType: "application/pdf" })).text;
      posterAndTablePdf = buildPdf([posterPage, tablePage()]);
      posterAndTableText = (await parseDocument({ buffer: posterAndTablePdf, filename: "poster-and-table.pdf", mimeType: "application/pdf" })).text;
    });

    const onPoster = { left: 0.12, top: 0.18, right: 0.88, bottom: 0.81 };
    const labels = (count: number) => Array.from({ length: count }, (_, index) => `Class B${index + 1}`).join("\n");
    const bare: PageReadingBlock = { kind: "figure", box: onPoster, description: "A poster matching vessel classes to beacon profiles.", markdown: labels(30) };
    const tabled: PageReadingBlock = { ...bare, markdown: "| Vessel class | Profile |\n| --- | --- |\n| B2 Ferry | Harbour (marked) |\n| B2 Tug | Coastal |" };
    const pageOf = (request: PageReadingRequest) => Number(/page:(\d+)/.exec(request.usage.attemptKey)?.[1]);

    /** Answers each read with the next reply in line (the last one repeats), or by what the request asks. */
    class ScriptedReader implements DocumentPageReader {
      readonly calls: PageReadingRequest[] = [];
      constructor(
        private readonly replies: Array<PageReadingBlock[] | Error> | ((request: PageReadingRequest) => PageReadingBlock[]),
        private readonly options: { onRead?: () => void; note?: string } = {},
      ) {}
      async profileFor() {
        return "openai:gpt-5.4-mini:abc";
      }
      rereadFingerprint() {
        return this.options.note ?? "note-1";
      }
      async read(request: PageReadingRequest) {
        this.calls.push(request);
        this.options.onRead?.();
        if (typeof this.replies === "function") return this.replies(request);
        const reply = this.replies[Math.min(this.calls.length, this.replies.length) - 1];
        if (reply instanceof Error) throw reply;
        return reply ?? [];
      }
    }

    const posterRun = (options: {
      reader: ScriptedReader;
      store?: InMemoryPageReadings;
      allowed?: number;
      now?: () => number;
      revision?: number;
      withTablePage?: boolean;
      concurrency?: number;
    }) => {
      const store = options.store ?? new InMemoryPageReadings();
      const limits = usageLimits(options.allowed);
      const metrics = new MetricsRegistry();
      const pageCount = options.withTablePage ? 2 : 1;
      const stage = new DocumentPageReadingStage({
        reader: options.reader,
        store,
        usageLimits: limits,
        metrics,
        openRenderer: async () => ({ ...(await fakeRenderer()), pageCount }),
        budget: { mergeByMs: 1_000_000, ...(options.concurrency ? { concurrency: options.concurrency } : {}) },
        ...(options.now ? { now: options.now } : {}),
      });
      const revision = options.revision ?? 3;
      const run = () => stage.run(input({
        job: { id: `job-${revision}`, workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, documentRevision: revision },
        file: { buffer: options.withTablePage ? posterAndTablePdf : posterPdf, fileType: "pdf" },
        textLayer: options.withTablePage ? posterAndTableText : posterText,
      }));
      return { run, store, ledger: limits.ledger, metrics };
    };

    const counted = (metrics: MetricsRegistry, name: string, outcome: string): number => {
      const line = metrics.renderPrometheus().split("\n").find((entry) => entry.startsWith(`radioso_${name}{`) && entry.includes(`outcome="${outcome}"`));
      return line ? Number(line.split(" ").at(-1)) : 0;
    };
    const merged = (result: Awaited<ReturnType<DocumentPageReadingStage["run"]>>) => (result.kind === "merged" ? result.markdownContent : "");

    it("reads the page once more, asking for its rows and paths, and keeps the better second reading", async () => {
      const reader = new ScriptedReader([[bare], [tabled]]);
      const { run, store, ledger, metrics } = posterRun({ reader });

      const result = await run();

      expect(reader.calls).toHaveLength(2);
      expect(reader.calls[0]?.rereadOf).toBeUndefined();
      expect(reader.calls[1]?.rereadOf).toBe("bare_label_list");
      expect(reader.calls[1]?.pictures).toHaveLength(1);
      expect(reader.calls[1]?.usage.attemptKey).not.toBe(reader.calls[0]?.usage.attemptKey);
      expect(result).toMatchObject({ kind: "merged", report: { outcome: "read", pagesSelected: 1, pagesRead: 1, pagesFailed: 0 } });
      expect(merged(result)).toContain("> | B2 Ferry | Harbour (marked) |");
      expect(merged(result)).not.toContain("Class B30");
      expect(store.rows.get(1)?.blocks).toEqual([tabled]);
      // The second read is a page read like any other: reserved, committed and timed.
      expect(ledger).toEqual({ reserved: 2, committed: 2, released: 0 });
      expect(counted(metrics, "document_page_reading_page_duration_seconds_count", "read")).toBe(2);
      expect(counted(metrics, "document_page_reading_rereads_total", "improved")).toBe(1);
      expect(counted(metrics, "document_page_reading_pages_total", "read")).toBe(1);
    });

    it("swaps only the bare figure, keeping a table the second reading leaves out", async () => {
      const lengths: PageReadingBlock = { kind: "table", box: { left: 0.12, top: 0.82, right: 0.88, bottom: 0.9 }, description: "", markdown: "| Model | Length |\n| --- | --- |\n| HL-1 | 12 m |" };
      const paths: PageReadingBlock = { ...bare, markdown: "B2 Ferry → Adapter harness → Update 4.2\nB2 Tug → Lamp driver" };
      const reader = new ScriptedReader([[lengths, bare], [paths]]);
      const { run, store } = posterRun({ reader });

      const result = await run();

      expect(store.rows.get(1)?.blocks).toEqual([lengths, paths]);
      expect(merged(result)).toContain("| HL-1 | 12 m |");
      expect(merged(result)).toContain("> B2 Ferry → Adapter harness → Update 4.2");
    });

    it("keeps the first reading when the second has no more structure, however long, and still meters the second read", async () => {
      const reader = new ScriptedReader([[bare], [{ ...bare, markdown: labels(45) }]]);
      const { run, store, ledger, metrics } = posterRun({ reader });

      const result = await run();

      expect(reader.calls).toHaveLength(2);
      expect(merged(result)).toContain("> Class B30");
      expect(merged(result)).not.toContain("Class B45");
      expect(store.rows.get(1)?.blocks).toEqual([bare]);
      expect(ledger).toEqual({ reserved: 2, committed: 2, released: 0 });
      expect(counted(metrics, "document_page_reading_rereads_total", "not_improved")).toBe(1);
    });

    it("leaves the first reading for a later run when the second read fails, and tries once per run", async () => {
      const store = new InMemoryPageReadings();
      const reader = new ScriptedReader([[bare], new Error("provider_unavailable")]);
      const first = posterRun({ reader, store });

      const result = await first.run();

      expect(reader.calls).toHaveLength(2);
      expect(result).toMatchObject({ kind: "merged", report: { outcome: "read", pagesRead: 1, pagesFailed: 0 } });
      expect(merged(result)).toContain("> Class B30");
      expect(first.ledger).toEqual({ reserved: 2, committed: 1, released: 1 });
      expect(counted(first.metrics, "document_page_reading_page_duration_seconds_count", "failed")).toBe(1);
      expect(counted(first.metrics, "document_page_reading_rereads_total", "failed")).toBe(1);

      const later = new ScriptedReader([new Error("provider_unavailable")]);
      await posterRun({ reader: later, store, revision: 4 }).run();
      expect(later.calls.map((call) => call.rereadOf)).toEqual(["bare_label_list"]);

      const recovered = new ScriptedReader([[tabled]]);
      expect(merged(await posterRun({ reader: recovered, store, revision: 5 }).run())).toContain("> | B2 Ferry | Harbour (marked) |");
      expect(recovered.calls).toHaveLength(1);
    });

    it("reads no page a second time once the run's reading time is spent, and keeps the first reading", async () => {
      let clock = 0;
      const reader = new ScriptedReader([[bare], [tabled]], { onRead: () => { clock += 200_000; } });
      const { run, store, ledger, metrics } = posterRun({ reader, now: () => clock });

      const result = await run();

      expect(reader.calls).toHaveLength(1);
      expect(result).toMatchObject({ kind: "merged", report: { outcome: "read", pagesRead: 1 } });
      expect(merged(result)).toContain("> Class B30");
      expect(store.rows.get(1)?.blocks).toEqual([bare]);
      expect(ledger).toEqual({ reserved: 1, committed: 1, released: 0 });
      expect(counted(metrics, "document_page_reading_rereads_total", "skipped")).toBe(1);
    });

    it("reads no page a second time once the plan's usage is spent, and reports the page read", async () => {
      const reader = new ScriptedReader([[bare], [tabled]]);
      const { run, metrics } = posterRun({ reader, allowed: 1 });

      const result = await run();

      expect(reader.calls).toHaveLength(1);
      expect(result).toMatchObject({ kind: "merged", report: { outcome: "read", pagesRead: 1, pagesOverQuota: 0 } });
      expect(counted(metrics, "document_page_reading_rereads_total", "skipped")).toBe(1);
    });

    it("reads every unread page before any page a second time, so a second read never takes an unread page's usage", async () => {
      const reader = new ScriptedReader((request) => (request.rereadOf ? [tabled] : pageOf(request) === 1 ? [bare] : [table]));
      const { run, metrics } = posterRun({ reader, allowed: 2, withTablePage: true, concurrency: 1 });

      const result = await run();

      expect(reader.calls.map((call) => [pageOf(call), call.rereadOf ?? "first"])).toEqual([[1, "first"], [2, "first"]]);
      expect(result).toMatchObject({ kind: "merged", report: { outcome: "read", pagesRead: 2, pagesOverQuota: 0 } });
      expect(counted(metrics, "document_page_reading_rereads_total", "skipped")).toBe(1);
    });

    it("reads a page a second time at most once: a reprocess reuses whatever a second reading left", async () => {
      for (const second of [[tabled], [{ ...bare, markdown: labels(45) }]]) {
        const store = new InMemoryPageReadings();
        const first = await posterRun({ reader: new ScriptedReader([[bare], second]), store }).run();
        const reader = new ScriptedReader([[bare], [tabled]]);
        const again = posterRun({ reader, store, revision: 4 });

        const result = await again.run();

        expect(reader.calls).toHaveLength(0);
        expect(again.ledger.reserved).toBe(0);
        expect(result).toEqual(first);
      }
    });

    it("reads a stored bare reading again exactly once on reprocess", async () => {
      // A reading stored with no second read, as every reading made before re-reads existed was.
      let clock = 0;
      const store = new InMemoryPageReadings();
      await posterRun({ reader: new ScriptedReader([[bare]], { onRead: () => { clock += 200_000; } }), store, now: () => clock }).run();
      expect(store.rows.get(1)?.blocks).toEqual([bare]);

      const reader = new ScriptedReader([[tabled]]);
      const reprocess = posterRun({ reader, store, revision: 4 });
      const result = await reprocess.run();

      expect(reader.calls).toHaveLength(1);
      expect(reader.calls[0]?.rereadOf).toBe("bare_label_list");
      expect(reader.calls[0]?.pictures).toHaveLength(1);
      expect(result).toMatchObject({ kind: "merged", report: { outcome: "read", pagesRead: 1 } });
      expect(merged(result)).toContain("> | B2 Ferry | Harbour (marked) |");
      expect(reprocess.ledger).toEqual({ reserved: 1, committed: 1, released: 0 });
      // The page's reading came from the store; the second read is counted on its own.
      expect(counted(reprocess.metrics, "document_page_reading_pages_total", "reused")).toBe(1);
      expect(counted(reprocess.metrics, "document_page_reading_rereads_total", "improved")).toBe(1);

      const later = new ScriptedReader([[tabled]]);
      expect(await posterRun({ reader: later, store, revision: 5 }).run()).toEqual(result);
      expect(later.calls).toHaveLength(0);
    });

    it("reads again only the pages read twice when the second-read note changes", async () => {
      const store = new InMemoryPageReadings();
      const reply = (request: PageReadingRequest) => (request.rereadOf ? [tabled] : pageOf(request) === 1 ? [bare] : [table]);
      await posterRun({ reader: new ScriptedReader(reply), store, withTablePage: true }).run();

      const edited = new ScriptedReader(reply, { note: "note-2" });
      await posterRun({ reader: edited, store, withTablePage: true, revision: 4 }).run();

      expect(edited.calls.length).toBeGreaterThan(0);
      expect(edited.calls.every((call) => pageOf(call) === 1)).toBe(true);
    });
  });

  it("reads nothing when the file's layout does not give back the text parsing stored", async () => {
    const { stage, reader } = setup();

    const result = await stage.run(input({ textLayer: `${textLayer}\nA line parsing never saw.` }));

    expect(result).toMatchObject({ kind: "unchanged", report: { outcome: "skipped", reason: "layout_unreadable" } });
    expect(reader.calls).toHaveLength(0);
  });
});
