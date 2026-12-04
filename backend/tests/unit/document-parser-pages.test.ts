import { createHash } from "node:crypto";

import {
  extractDocumentImages,
  openPdfPageRenderer,
  parseDocument,
  readPdfPages,
  type EmbeddedDocumentImage,
} from "@radioso/document-parser";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import { buildPdf, flatRgb, tableGrid, type PdfPage } from "../support/documentFileFixtures.js";

const PDF = "application/pdf";

let screenshot: Buffer;
let logo: Buffer;

beforeAll(async () => {
  screenshot = await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 40, g: 90, b: 160 } } }).jpeg().toBuffer();
  logo = await sharp({ create: { width: 300, height: 300, channels: 3, background: { r: 200, g: 40, b: 40 } } }).jpeg().toBuffer();
});

const settingsPage = (): PdfPage => ({
  text: "Connecting the harbour light controller",
  lines: [
    { text: "Open the settings dialog and choose the speed shown below.", y: 690 },
    { text: "Serial number format:  HL 204   B", y: 660 },
    { text: "Then close the dialog and restart the controller.", y: 200 },
  ],
  images: [{ width: 640, height: 400, data: screenshot, filter: "DCTDecode", place: [320, 0, 0, 200, 72, 400] }],
});

const tablePage = (): PdfPage => ({
  text: "Cable lengths",
  lines: [
    { text: "Model", x: 80, y: 650 },
    { text: "Length", x: 240, y: 650 },
    { text: "HL-1", x: 80, y: 625 },
    { text: "12 m", x: 240, y: 625 },
    { text: "HL-2", x: 80, y: 600 },
    { text: "20 m", x: 240, y: 600 },
  ],
  rules: tableGrid({ x: 72, y: 590, width: 320, height: 75, rows: 3, columns: 2 }),
});

describe("readPdfPages", () => {
  it("returns each page's text layer exactly as parseDocument joins it", async () => {
    const buffer = buildPdf([settingsPage(), { text: "Plain page without pictures." }, tablePage()]);
    const parsed = await parseDocument({ buffer, filename: "manual.pdf", mimeType: PDF });

    const { pages, truncated } = await readPdfPages({ buffer });

    expect(truncated).toBe(false);
    expect(pages.map((page) => page.pageNumber)).toEqual([1, 2, 3]);
    expect(pages.map((page) => `\n\n${page.text}`).join("").trim()).toBe(parsed.text);
    // Significant spaces survive in the text layer.
    expect(pages[0]?.text).toContain("Serial number format:  HL 204   B");
    expect(pages[0]).toMatchObject({ width: 612, height: 792 });
  });

  it("lists a page's pictures by the key the picture reader stores them under, with the box they cover and where they sit in the text", async () => {
    const buffer = buildPdf([settingsPage()]);
    const { pages } = await readPdfPages({ buffer });
    const images = await extractDocumentImages({ buffer, filename: "manual.pdf", mimeType: PDF });
    const stored = images.images[0] as EmbeddedDocumentImage;

    const [picture] = pages[0]?.pictures ?? [];
    expect(pages[0]?.pictures).toHaveLength(1);
    expect(picture?.key).toBe(stored.sha256);
    expect(stored.sha256).toBe(createHash("sha256").update(stored.bytes ?? "").digest("hex"));
    // Painted at x 72..392, y 400..600 in PDF space: device y grows down the page.
    expect(picture?.box).toEqual({ left: 72, right: 392, top: 192, bottom: 392 });
    const text = pages[0]?.text ?? "";
    expect(text.slice(0, picture?.textOffset).trimEnd().endsWith("HL 204   B")).toBe(true);
    expect(text.slice(picture?.textOffset).startsWith("Then close the dialog")).toBe(true);
  });

  it("leaves out a picture painted on three or more pages, and one under the size floor", async () => {
    const letterhead = { width: 300, height: 300, data: logo, filter: "DCTDecode" as const, place: [60, 0, 0, 60, 500, 720] as [number, number, number, number, number, number] };
    const icon = { width: 40, height: 40, data: flatRgb(40, 40), filter: "FlateDecode" as const, place: [20, 0, 0, 20, 72, 100] as [number, number, number, number, number, number] };
    const buffer = buildPdf([
      { text: "One", images: [letterhead, icon] },
      { text: "Two", images: [letterhead] },
      { text: "Three", images: [letterhead] },
    ]);

    const { pages } = await readPdfPages({ buffer, limits: { minShortSidePx: 200 } });

    expect(pages.flatMap((page) => page.pictures)).toEqual([]);
  });

  it("finds each ruled table a page draws, with the box its grid covers, and none in lone rules or shading", async () => {
    const wordBorders = tableGrid({ x: 72, y: 300, width: 300, height: 90, rows: 3, columns: 3 }).map((rule) => (
      rule.y1 === rule.y2
        ? { x: rule.x1, y: rule.y1 - 0.25, width: rule.x2 - rule.x1, height: 0.5, paint: "fill" as const }
        : { x: rule.x1 - 0.25, y: rule.y1, width: 0.5, height: rule.y2 - rule.y1, paint: "fill" as const }
    ));
    const buffer = buildPdf([
      tablePage(),
      { text: "Bordered by thin boxes", boxes: wordBorders },
      { text: "Underlined heading", rules: [{ x1: 72, y1: 700, x2: 400, y2: 700 }, { x1: 72, y1: 100, x2: 540, y2: 100 }] },
      { text: "Shaded panel", boxes: [{ x: 72, y: 300, width: 300, height: 200, paint: "fill" }] },
      {
        text: "Two tables",
        rules: [
          ...tableGrid({ x: 72, y: 560, width: 200, height: 100, rows: 2, columns: 2 }),
          ...tableGrid({ x: 72, y: 200, width: 400, height: 120, rows: 3, columns: 4 }),
        ],
      },
    ]);

    const { pages } = await readPdfPages({ buffer });

    const rounded = pages.map((page) => page.tables.map((table) => [table.left, table.top, table.right, table.bottom].map(Math.round)));
    expect(rounded).toEqual([
      [[72, 127, 392, 202]],
      [[72, 402, 372, 492]],
      [],
      [],
      [[72, 132, 272, 232], [72, 472, 472, 592]],
    ]);
  });

  it("stops at its time budget and says so", async () => {
    const buffer = buildPdf([settingsPage(), tablePage()]);
    let tick = 0;

    const result = await readPdfPages({ buffer, limits: { timeBudgetMs: 1, now: () => (tick += 5) } });

    expect(result.truncated).toBe(true);
  });
});

describe("openPdfPageRenderer", () => {
  it("renders a page to a PNG at the asked scale, within the pixel cap", async () => {
    const renderer = await openPdfPageRenderer({ buffer: buildPdf([settingsPage(), tablePage()]) });
    try {
      expect(renderer.pageCount).toBe(2);

      const page = await renderer.render(1, { scale: 3 });
      const metadata = await sharp(page.image).metadata();
      expect(metadata).toMatchObject({ format: "png", width: 1836, height: 2376 });
      expect(page).toMatchObject({ mediaType: "image/png", width: 1836, height: 2376 });

      const capped = await renderer.render(2, { scale: 3, maxPixels: 1_000_000 });
      expect(capped.width * capped.height).toBeLessThanOrEqual(1_000_000);
      expect(capped.width / capped.height).toBeCloseTo(612 / 792, 2);

      // A page whose PNG runs past the byte budget (a full-page photo) is sent as a JPEG instead.
      const photo = await renderer.render(1, { scale: 3, maxBytes: page.image.length - 1 });
      expect(photo.mediaType).toBe("image/jpeg");
      expect((await sharp(photo.image).metadata()).format).toBe("jpeg");
      expect(photo.image.length).toBeLessThan(page.image.length);
    } finally {
      await renderer.close();
    }
  });

  it("draws a region of a page closer: only what lies in the box, at the asked scale, within the pixel cap", async () => {
    const renderer = await openPdfPageRenderer({ buffer: buildPdf([settingsPage()]) });
    try {
      // The screenshot covers x 72..392 and y 192..392 of the page's device space.
      const region = { left: 72, top: 192, right: 392, bottom: 392 };

      const closer = await renderer.render(1, { scale: 6, region });
      expect(closer).toMatchObject({ mediaType: "image/png", width: 1920, height: 1200 });
      const { data, info } = await sharp(closer.image).raw().toBuffer({ resolveWithObject: true });
      const pixel = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
      // Every corner is the screenshot's own colour: nothing of the page around it is drawn.
      const SCREENSHOT_RGB = [40, 90, 160];
      for (const [x, y] of [[4, 4], [info.width - 5, 4], [4, info.height - 5], [info.width - 5, info.height - 5]] as const) {
        expect(Math.max(...pixel(x, y).map((value, index) => Math.abs(value - (SCREENSHOT_RGB[index] ?? 0))))).toBeLessThan(12);
      }

      const capped = await renderer.render(1, { scale: 6, region, maxPixels: 500_000 });
      expect(capped.width * capped.height).toBeLessThanOrEqual(500_000);
      expect(capped.width / capped.height).toBeCloseTo(320 / 200, 1);
    } finally {
      await renderer.close();
    }
  });

  it("holds one page open at a time: a page asked for while another is drawn waits until that one is let go", async () => {
    const renderer = await openPdfPageRenderer({ buffer: buildPdf([settingsPage(), tablePage()]) });
    const region = { left: 72, top: 192, right: 392, bottom: 392 };
    try {
      const events: string[] = [];
      const draw = (pageNumber: number) => renderer.withPage(pageNumber, async (page) => {
        events.push(`open ${pageNumber}`);
        const whole = await page.render({ scale: 1 });
        const closer = await page.render({ scale: 2, region });
        events.push(`let go ${pageNumber}`);
        return { whole, closer };
      });

      const [first] = await Promise.all([draw(1), draw(2)]);

      expect(events).toEqual(["open 1", "let go 1", "open 2", "let go 2"]);
      // Drawing a page several times while it is open draws what drawing it alone does.
      expect(first.whole.image.equals((await renderer.render(1, { scale: 1 })).image)).toBe(true);
      expect(first.closer.image.equals((await renderer.render(1, { scale: 2, region })).image)).toBe(true);
    } finally {
      await renderer.close();
    }
  });

  it("lets go of a page whose drawing failed, so the next page is drawn", async () => {
    const renderer = await openPdfPageRenderer({ buffer: buildPdf([settingsPage(), tablePage()]) });
    try {
      const failed = renderer.withPage(1, async (page) => page.render({ region: { left: 10, top: 10, right: 10, bottom: 20 } }));
      const next = renderer.withPage(2, async (page) => page.render({ scale: 1 }));

      await expect(failed).rejects.toThrow("The region to draw is empty");
      expect((await next).mediaType).toBe("image/png");
    } finally {
      await renderer.close();
    }
  });
});
