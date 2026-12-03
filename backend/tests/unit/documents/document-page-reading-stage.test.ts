import { createHash } from "node:crypto";

import { parseDocument, type PdfPageRenderer } from "@radioso/document-parser";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import { readFigureSpans } from "../../../src/modules/documents/domain/pageReading/figureMarkers.js";
import { pageReadingInputKey } from "../../../src/modules/documents/domain/pageReading/pageReadingPlan.js";
import type { StoredPageReading } from "../../../src/modules/documents/domain/pageReading/pageReadingStore.js";
import { DocumentPageReadingStage, type DocumentPageReadingStageInput } from "../../../src/modules/documents/services/documentPageReadingStage.js";
import type { DocumentPageReader, PageReadingBlock, PageReadingRequest } from "../../../src/shared/domain/documentPageReading.js";
import { USAGE_LIMIT_EXCEEDED_CODE } from "../../../src/shared/domain/usageLimitPolicy.js";
import { ProviderRequestTimeoutError } from "../../../src/shared/infra/llm/providerTimeouts.js";
import { MetricsRegistry } from "../../../src/shared/observability/metrics/metricsRegistry.js";
import { buildPdf, flatRgb, tableGrid, type PdfImage, type PdfPage } from "../../support/documentFileFixtures.js";

type PdfPlacement = NonNullable<PdfImage["place"]>;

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
  firstPage: PageReadingBlock[] = [figure];
  constructor(private readonly onRead?: () => void) {}
  async profileFor() {
    return this.profile;
  }
  async read(request: PageReadingRequest) {
    this.calls.push(request);
    this.onRead?.();
    const page = Number(/page:(\d+)/.exec(request.usage.attemptKey)?.[1]);
    if (this.failing.has(page)) throw new Error("provider_timeout");
    return page === 1 ? this.firstPage : [table];
  }
}

type RenderOptions = Parameters<PdfPageRenderer["render"]>[1];

/** A renderer over `render` that holds one page open at a time, as the parser's does, and tells when it opens and lets go of one. */
const rendererOver = (
  render: PdfPageRenderer["render"],
  session: { onOpen?: (pageNumber: number) => void; onLetGo?: (pageNumber: number) => void } = {},
): PdfPageRenderer => {
  let previous: Promise<unknown> = Promise.resolve();
  return {
    pageCount: 3,
    render,
    withPage: (pageNumber, draw) => {
      const turn = previous.then(async () => {
        session.onOpen?.(pageNumber);
        try {
          return await draw({ render: (options) => render(pageNumber, options) });
        } finally {
          session.onLetGo?.(pageNumber);
        }
      });
      previous = turn.catch(() => undefined);
      return turn;
    },
    close: async () => undefined,
  };
};

const fakeRenderer = async (): Promise<PdfPageRenderer> => rendererOver(async (pageNumber, options?: RenderOptions) => ({
  image: Buffer.from(options?.region ? `picture-${pageNumber}` : `page-${pageNumber}`),
  mediaType: "image/png",
  width: 10,
  height: 10,
}));

/** A renderer that records what it was asked to draw, and when it held each page open, and fails to draw any region when told to. */
const recordingRenderer = (options: { regionsFail?: boolean; onRender?: () => void; events?: string[] } = {}) => {
  const renders: Array<{ pageNumber: number; options: RenderOptions }> = [];
  const events = options.events ?? [];
  const open = async (): Promise<PdfPageRenderer> => rendererOver(async (pageNumber, renderOptions?: RenderOptions) => {
    renders.push({ pageNumber, options: renderOptions });
    events.push(`draw ${renderOptions?.region ? "picture" : "page"} ${pageNumber}`);
    options.onRender?.();
    if (renderOptions?.region && options.regionsFail) throw new Error("Rendering the page took too long");
    return (await fakeRenderer()).render(pageNumber, renderOptions);
  }, {
    onOpen: (pageNumber) => events.push(`open ${pageNumber}`),
    onLetGo: (pageNumber) => events.push(`let go ${pageNumber}`),
  });
  return { renders, events, open };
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

  it("draws a page and its pictures while it holds the page open once, and lets the page go before the model reads it", async () => {
    const events: string[] = [];
    const renderer = recordingRenderer({ events });
    const reader = new FakeReader();
    const read = reader.read.bind(reader);
    reader.read = async (request) => {
      events.push(`read ${/page:(\d+)/.exec(request.usage.attemptKey)?.[1]}`);
      return read(request);
    };
    const stage = new DocumentPageReadingStage({
      reader, store: new InMemoryPageReadings(), openRenderer: renderer.open, budget: { concurrency: 1 },
    });

    await stage.run(input());

    expect(events).toEqual([
      "open 1", "draw page 1", "draw picture 1", "let go 1", "read 1",
      "open 3", "draw page 3", "let go 3", "read 3",
    ]);
  });

  it("draws no further page while the reads in flight hold the budget's bytes of images, and draws on once one ends", async () => {
    const events: string[] = [];
    const renderer = recordingRenderer({ events });
    const reader = new FakeReader();
    const read = reader.read.bind(reader);
    reader.read = async (request) => {
      const page = /page:(\d+)/.exec(request.usage.attemptKey)?.[1];
      events.push(`read ${page}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      events.push(`read ${page} done`);
      return read(request);
    };
    // Page 1's images ("page-1" and "picture-1") are 15 bytes: past this budget on their own.
    const stage = new DocumentPageReadingStage({
      reader, store: new InMemoryPageReadings(), openRenderer: renderer.open, budget: { concurrency: 4, imageBytesInFlight: 10 },
    });

    await stage.run(input());

    expect(events.indexOf("draw page 3")).toBeGreaterThan(events.indexOf("read 1 done"));
    expect(reader.calls).toHaveLength(2);
  });

  it("draws a page while another is read when the reads in flight hold less than the budget's bytes of images", async () => {
    const events: string[] = [];
    const renderer = recordingRenderer({ events });
    const reader = new FakeReader();
    const read = reader.read.bind(reader);
    reader.read = async (request) => {
      const page = /page:(\d+)/.exec(request.usage.attemptKey)?.[1];
      events.push(`read ${page}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      events.push(`read ${page} done`);
      return read(request);
    };
    const stage = new DocumentPageReadingStage({
      reader, store: new InMemoryPageReadings(), openRenderer: renderer.open, budget: { concurrency: 4, imageBytesInFlight: 1024 },
    });

    await stage.run(input());

    expect(events.indexOf("draw page 3")).toBeLessThan(events.indexOf("read 1 done"));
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

  it("draws the run's first page whole whatever the time, and leaves the pages after the run's reading time to the next run", async () => {
    let clock = 0;
    const renderer = recordingRenderer({ onRender: () => { clock += 200_000; } });
    const reader = new FakeReader();
    const stage = new DocumentPageReadingStage({
      reader, store: new InMemoryPageReadings(), openRenderer: renderer.open, now: () => clock, budget: { concurrency: 1 },
    });

    expect(await stage.run(input())).toEqual({ kind: "continue" });

    expect(reader.calls).toHaveLength(1);
    expect(reader.calls[0]?.pictures).toHaveLength(1);
    expect(renderer.renders.map((render) => render.pageNumber)).toEqual([1, 1]);
  });

  it("leaves a page that waited for room past the run's reading time to the next run, undrawn, and gives its reservation back", async () => {
    let clock = 0;
    const events: string[] = [];
    const renderer = recordingRenderer({ events });
    const reader = new FakeReader();
    const read = reader.read.bind(reader);
    // Page 1's read outlasts the run's reading time while page 3 waits for room among its images.
    reader.read = async (request) => {
      clock += 200_000;
      return read(request);
    };
    const store = new InMemoryPageReadings();
    const limits = usageLimits();
    const stage = new DocumentPageReadingStage({
      reader, store, usageLimits: limits, openRenderer: renderer.open, now: () => clock, budget: { concurrency: 2, imageBytesInFlight: 10 },
    });

    expect(await stage.run(input())).toEqual({ kind: "continue" });

    expect(events).not.toContain("open 3");
    expect(reader.calls).toHaveLength(1);
    expect([...store.rows.keys()]).toEqual([1]);
    expect(limits.ledger).toEqual({ reserved: 2, committed: 1, released: 1 });

    clock = 0;
    reader.read = read;
    expect(await stage.run(input())).toMatchObject({ kind: "merged", report: { outcome: "read", pagesRead: 2 } });
    expect(reader.calls).toHaveLength(2);
  });

  it("leaves a page drawn past the run's reading time to the next run rather than reading it, and gives its reservation back", async () => {
    let clock = 0;
    const events: string[] = [];
    const renderer = recordingRenderer({
      events,
      onRender: () => {
        if (events.at(-1) === "draw page 3") clock += 200_000;
      },
    });
    const reader = new FakeReader();
    const store = new InMemoryPageReadings();
    const limits = usageLimits();
    const stage = new DocumentPageReadingStage({
      reader, store, usageLimits: limits, openRenderer: renderer.open, now: () => clock, budget: { concurrency: 2, imageBytesInFlight: 1024 },
    });

    expect(await stage.run(input())).toEqual({ kind: "continue" });

    expect(events).toContain("draw page 3");
    expect(reader.calls.map((call) => /page:(\d+)/.exec(call.usage.attemptKey)?.[1])).toEqual(["1"]);
    expect([...store.rows.keys()]).toEqual([1]);
    expect(limits.ledger).toEqual({ reserved: 2, committed: 1, released: 1 });
  });

  it("draws and reads the pages after one whose page could not be let go, with nothing left counted for it", async () => {
    const reader = new FakeReader();
    const openRenderer = async (): Promise<PdfPageRenderer> => rendererOver((await fakeRenderer()).render, {
      onLetGo: (pageNumber) => {
        if (pageNumber === 1) throw new Error("Cleaning up the page failed");
      },
    });
    // Page 1's images alone are past this budget: counted and never let go, they would keep page 3 waiting.
    const stage = new DocumentPageReadingStage({
      reader, store: new InMemoryPageReadings(), openRenderer, budget: { concurrency: 2, imageBytesInFlight: 10 },
    });

    const result = await stage.run(input());

    expect(reader.calls.map((call) => /page:(\d+)/.exec(call.usage.attemptKey)?.[1])).toEqual(["3"]);
    expect(result).toMatchObject({ kind: "merged", report: { outcome: "degraded" } });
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

  it("merges a reprocessed file again from the readings it stored, so the merge's rules reach it at no new cost", async () => {
    const store = new InMemoryPageReadings();
    const legend: PageReadingBlock = {
      kind: "table",
      box: { left: 0.15, top: 0.35, right: 0.6, bottom: 0.48 },
      description: "",
      markdown: "| Row | Speed |\n| --- | --- |\n| 1 | 9600 baud |",
    };
    const first = setup({ store });
    first.reader.firstPage = [legend, figure];
    await first.stage.run(input());
    const again = setup({ store });

    const second = await again.stage.run(input({ job: { id: "job-2", workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, documentRevision: 4 } }));

    expect(again.reader.calls).toHaveLength(0);
    expect(again.ledger.reserved).toBe(0);
    const merged = second.kind === "merged" ? second.markdownContent : "";
    const [span] = readFigureSpans(merged);
    expect(merged.slice(span?.start, span?.end)).toContain("> The settings dialog with the speed row highlighted.\n>\n> Speed: 19200 baud\n>\n> | Row | Speed |");
    expect(merged).not.toMatch(/^\| 1 \| 9600 baud \|/m);
  });

  it("leaves a background painted on every page out of the figures, so a figure describing it holds no table", async () => {
    // The same picture behind three pages is the brochure's backdrop, not a picture of the page's content.
    const backdrop = { width: 600, height: 780, data: flatRgb(600, 780, 200), filter: "FlateDecode" as const, place: [612, 0, 0, 792, 0, 0] as PdfPlacement };
    const brochure = buildPdf([
      // A ruled grid of its own gets the first page read.
      { text: "Harbour cruises", lines: [{ text: "Prices per person", y: 600 }], images: [backdrop], rules: tableGrid({ x: 72, y: 100, width: 320, height: 66, rows: 2, columns: 2 }) },
      { text: "Timetable", images: [backdrop] },
      { text: "Contact", images: [backdrop] },
    ]);
    const brochureText = (await parseDocument({ buffer: brochure, filename: "brochure.pdf", mimeType: "application/pdf" })).text;
    const { stage, reader } = setup();
    reader.firstPage = [
      { kind: "figure", box: { left: 0, top: 0, right: 1, bottom: 1 }, description: "The harbour at dusk, behind the page.", markdown: "" },
      { kind: "table", box: { left: 0.1, top: 0.25, right: 0.7, bottom: 0.45 }, description: "", markdown: "| Cruise | Price |\n| --- | --- |\n| Sunset | 30 |" },
    ];

    const result = await stage.run(input({ file: { buffer: brochure, fileType: "pdf" }, textLayer: brochureText }));

    const merged = result.kind === "merged" ? result.markdownContent : "";
    expect(merged).toContain("<!-- figure -->\n> The harbour at dusk, behind the page.");
    expect(merged).toMatch(/^\| Sunset \| 30 \|$/m);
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

  it("reads nothing when the file's layout does not give back the text parsing stored", async () => {
    const { stage, reader } = setup();

    const result = await stage.run(input({ textLayer: `${textLayer}\nA line parsing never saw.` }));

    expect(result).toMatchObject({ kind: "unchanged", report: { outcome: "skipped", reason: "layout_unreadable" } });
    expect(reader.calls).toHaveLength(0);
  });
});
