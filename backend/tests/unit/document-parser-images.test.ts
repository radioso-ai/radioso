import { createHash } from "node:crypto";
import { crc32, deflateSync, inflateSync } from "node:zlib";

import { extractDocumentImages, parseDocument, readPdfPages, type EmbeddedDocumentImage } from "@radioso/document-parser";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import { buildDocx, buildPdf, buildStoredZip, flatRgb, noisyRgb, type PdfImage, type PdfPage } from "../support/documentFileFixtures.js";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const solid = (width: number, height: number, format: "png" | "jpeg") =>
  sharp({ create: { width, height, channels: 3, background: { r: 60, g: 130, b: 90 } } })[format]().toBuffer();

let ridge: Buffer;
let ledge: Buffer;
let meadow: Buffer;

beforeAll(async () => {
  ridge = await solid(800, 600, "png");
  ledge = await solid(640, 480, "jpeg");
  meadow = await solid(400, 300, "jpeg");
});

/** An embedded picture whose bytes the read holds, keyed by their SHA-256. */
const embedded = (image: unknown): EmbeddedDocumentImage & { bytes: Buffer } => {
  expect(image).toMatchObject({ kind: "embedded", bytes: expect.any(Buffer) });
  const held = image as EmbeddedDocumentImage & { bytes: Buffer };
  expect(held.sha256).toBe(sha256(held.bytes));
  return held;
};

/** An embedded picture the read lists by its key alone. */
const listedOnly = (image: unknown): EmbeddedDocumentImage => {
  expect(image).toMatchObject({ kind: "embedded", bytes: null, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  return image as EmbeddedDocumentImage;
};

describe("extractDocumentImages: DOCX", () => {
  const twoPictures = () => buildDocx({
    paragraphs: [
      { text: "The guide walks through every meadow above the tree line." },
      { image: { media: "media/image1.png", descr: "Gentians on the ridge", title: "Ridge" } },
      { text: "Figure 1: The ridge above the village in June", styleId: "Caption" },
      { text: "Edelweiss grows on limestone ledges and opens late in the summer." },
      { image: { media: "media/image2.jpeg", title: "Edelweiss on a ledge" } },
      { text: "An index of every species closes the guide." },
    ],
    media: { "media/image1.png": ridge, "media/image2.jpeg": ledge },
    styles: [{ id: "Caption", name: "caption" }],
  });

  it("reads each picture's bytes, alt text and caption, in document order, placed in the text parseDocument returns", async () => {
    const buffer = twoPictures();
    const parsed = await parseDocument({ buffer, filename: "guide.docx", mimeType: DOCX });

    const result = await extractDocumentImages({ buffer, filename: "guide.docx", mimeType: DOCX });

    expect(result.fileType).toBe("docx");
    expect(result.truncated).toBe(false);
    expect(result.text).toBe(parsed.markdown);
    expect(result.images).toHaveLength(2);
    const [first, second] = result.images.map(embedded);
    expect(first?.bytes.equals(ridge)).toBe(true);
    expect(first).toMatchObject({ alt: "Gentians on the ridge", caption: "Figure 1: The ridge above the village in June" });
    expect(second?.bytes.equals(ledge)).toBe(true);
    expect(second).toMatchObject({ alt: "Edelweiss on a ledge", caption: null });
    // A DOCX has no pages.
    expect(first).not.toHaveProperty("pageNumber");
    // Each sits after the paragraph before it and before the one after it.
    expect(result.text.slice(0, first?.textOffset).trimEnd().endsWith("above the tree line.")).toBe(true);
    expect(result.text.slice(first?.textOffset).trimStart().startsWith("Figure 1")).toBe(true);
    expect(result.text.slice(0, second?.textOffset).trimEnd().endsWith("late in the summer.")).toBe(true);
  });

  it("knows a caption by Word's caption style, whatever its id, and never by the words in the paragraph", async () => {
    const buffer = buildDocx({
      paragraphs: [
        { image: { media: "media/image1.png", descr: "Ridge" } },
        { text: "Abbildung 1: Der Grat", styleId: "Beschriftung" },
        { image: { media: "media/image2.jpeg", descr: "Ledge" } },
        { text: "Caption: this paragraph only says so" },
      ],
      media: { "media/image1.png": ridge, "media/image2.jpeg": ledge },
      styles: [{ id: "Beschriftung", name: "caption" }],
    });

    const result = await extractDocumentImages({ buffer, filename: "guide.docx", mimeType: DOCX });

    expect(result.images.map((image) => image.caption)).toEqual(["Abbildung 1: Der Grat", null]);
  });

  it("returns a picture used twice once, and stops at the limit it is given", async () => {
    const buffer = buildDocx({
      paragraphs: [
        { image: { media: "media/image1.png" } },
        { image: { media: "media/image1.png" } },
        { image: { media: "media/image2.jpeg" } },
        { image: { media: "media/image3.jpeg" } },
      ],
      media: { "media/image1.png": ridge, "media/image2.jpeg": ledge, "media/image3.jpeg": meadow },
    });

    const result = await extractDocumentImages({ buffer, filename: "guide.docx", mimeType: DOCX, limits: { maxImages: 2 } });

    expect(result.images.map((image) => embedded(image).bytes.length)).toEqual([ridge.length, ledge.length]);
    expect(result.truncated).toBe(true);
  });

  it("holds a picture's bytes while the byte budget lasts, lists every later one by its key alone, and holds none the caller already has", async () => {
    const buffer = twoPictures();

    const first = await extractDocumentImages({ buffer, filename: "guide.docx", mimeType: DOCX, limits: { maxTotalBytes: ridge.length } });

    expect(first.truncated).toBe(false);
    expect(embedded(first.images[0]).bytes.equals(ridge)).toBe(true);
    expect(listedOnly(first.images[1]).sha256).toBe(sha256(ledge));
    expect(first.images[1]).toMatchObject({ alt: "Edelweiss on a ledge" });

    const next = await extractDocumentImages({
      buffer, filename: "guide.docx", mimeType: DOCX, limits: { maxTotalBytes: ridge.length }, knownImages: new Set([sha256(ridge)]),
    });

    expect(listedOnly(next.images[0]).sha256).toBe(sha256(ridge));
    expect(embedded(next.images[1]).bytes.equals(ledge)).toBe(true);
  });

  it("refuses an archive past the office limits before reading a picture", async () => {
    const bomb = buildStoredZip({ "word/document.xml": "<w:document/>" });
    // The central directory claims 26 MB for an entry stored in a few bytes.
    const directory = bomb.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bomb.writeUInt32LE(26 * 1024 * 1024, directory + 24);

    await expect(extractDocumentImages({ buffer: bomb, filename: "bomb.docx", mimeType: DOCX }))
      .rejects.toMatchObject({ code: "archive_too_large", name: "DocumentParserError" });
  });
});

describe("extractDocumentImages: PDF", () => {
  it("decodes a page's image to a PNG anchored after the text above it, and leaves a tiny one out", async () => {
    const buffer = buildPdf([
      { text: "Alpine flowers of the high meadows" },
      { text: "Gentians open in June", images: [{ width: 400, height: 300, filter: "DCTDecode", data: meadow }, { width: 12, height: 12, filter: "FlateDecode", data: flatRgb(12, 12) }] },
    ]);
    const parsed = await parseDocument({ buffer, filename: "flowers.pdf", mimeType: "application/pdf" });

    const result = await extractDocumentImages({ buffer, filename: "flowers.pdf", mimeType: "application/pdf", limits: { minShortSidePx: 200 } });

    expect(result.fileType).toBe("pdf");
    expect(result.text).toBe(parsed.markdown);
    expect(result.images).toHaveLength(1);
    const [image] = result.images.map(embedded);
    expect(await sharp(image?.bytes).metadata()).toMatchObject({ format: "png", width: 400, height: 300 });
    expect(image?.textOffset).toBe(result.text.indexOf("Gentians open in June") + "Gentians open in June".length);
    expect(image).toMatchObject({ alt: "", caption: null });
  });

  it("keys a picture by its pixels' PNG byte for byte, unfiltered rows deflated at level 1, so a picture keeps its key from read to read", async () => {
    const [width, height] = [700, 410];
    const stored = noisyRgb(width, height, 7);
    const pixels = inflateSync(stored);
    const pngChunk = (type: string, data: Buffer) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])) >>> 0);
      return Buffer.concat([length, Buffer.from(type), data, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header.set([8, 2], 8);
    const rows = Buffer.concat(Array.from({ length: height }, (_unused, row) => [Buffer.from([0]), pixels.subarray(row * width * 3, (row + 1) * width * 3)]).flat());
    const expected = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk("IHDR", header),
      pngChunk("IDAT", deflateSync(rows, { level: 1 })),
      pngChunk("IEND", Buffer.alloc(0)),
    ]);
    const buffer = buildPdf([{ text: "A photograph", images: [{ width, height, filter: "FlateDecode", data: stored }] }]);

    const [image] = (await extractDocumentImages({ buffer, filename: "photo.pdf", mimeType: "application/pdf" })).images.map(embedded);
    const { pages } = await readPdfPages({ buffer });

    expect(image?.bytes.equals(expected)).toBe(true);
    expect(image?.sha256).toBe(sha256(expected));
    expect(pages[0]?.pictures[0]?.key).toBe(sha256(expected));
  });

  it("never decodes an image past the pixel cap, and leaves out stencil masks and malformed streams", async () => {
    const buffer = buildPdf([{
      text: "A page of refused images",
      images: [
        // 400 megapixels declared over a few bytes: a decompression bomb.
        { width: 20_000, height: 20_000, filter: "FlateDecode", data: flatRgb(4, 4) },
        { width: 300, height: 300, imageMask: true, data: Buffer.alloc(Math.ceil(300 / 8) * 300, 0xff) },
        { width: 300, height: 300, filter: "DCTDecode", data: Buffer.from("not a jpeg at all") },
        { width: 300, height: 300, filter: "FlateDecode", data: flatRgb(300, 300) },
      ],
    }]);

    const startedAt = Date.now();
    const result = await extractDocumentImages({ buffer, filename: "refused.pdf", mimeType: "application/pdf", limits: { minShortSidePx: 200 } });

    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(result.images).toHaveLength(1);
    expect(await sharp(embedded(result.images[0]).bytes).metadata()).toMatchObject({ width: 300, height: 300 });
  });

  it("leaves out the scan under an OCR text layer and a logo painted on every page", async () => {
    const logo = { width: 240, height: 240, filter: "FlateDecode" as const, data: flatRgb(240, 240, 30), place: [60, 0, 0, 60, 500, 700] as [number, number, number, number, number, number] };
    const buffer = buildPdf([
      { text: "Scanned contract page", invisibleText: true, images: [{ width: 850, height: 1100, filter: "FlateDecode", data: flatRgb(850, 1100, 240), place: [612, 0, 0, 792, 0, 0] }, logo] },
      { text: "Second page", images: [logo, { width: 400, height: 300, filter: "DCTDecode", data: meadow }] },
      { text: "Third page", images: [logo] },
    ]);

    const result = await extractDocumentImages({ buffer, filename: "scan.pdf", mimeType: "application/pdf", limits: { minShortSidePx: 200 } });

    expect(result.images).toHaveLength(1);
    expect(await sharp(embedded(result.images[0]).bytes).metadata()).toMatchObject({ width: 400, height: 300 });
  });

  it("stops examining images at the count budget", async () => {
    const pages = Array.from({ length: 8 }, (_, index) => ({
      text: `Page ${index + 1}`,
      images: [{ width: 220 + index, height: 220, filter: "FlateDecode" as const, data: flatRgb(220 + index, 220, 10 + index) }],
    }));

    const result = await extractDocumentImages({
      buffer: buildPdf(pages), filename: "heavy.pdf", mimeType: "application/pdf",
      limits: { minShortSidePx: 200, maxImagesExamined: 3 },
    });

    expect(result.images).toHaveLength(3);
    expect(result.truncated).toBe(true);
  });

  it("counts neither an icon nor a picture it already read against the count budget", async () => {
    const logo = { width: 240, height: 240, filter: "FlateDecode" as const, data: flatRgb(240, 240, 30), place: [60, 0, 0, 60, 500, 700] as [number, number, number, number, number, number] };
    const icon = { width: 16, height: 16, filter: "FlateDecode" as const, data: flatRgb(16, 16, 200), place: [16, 0, 0, 16, 40, 700] as [number, number, number, number, number, number] };
    const pages: PdfPage[] = Array.from({ length: 5 }, (_, index) => ({ text: `Report page ${index + 1}`, images: [logo, icon] }));
    pages.push({ text: "Report page 6", images: [logo, icon, { width: 400, height: 300, filter: "DCTDecode" as const, data: meadow, place: [400, 0, 0, 300, 72, 300] as [number, number, number, number, number, number] }] });

    const result = await extractDocumentImages({
      buffer: buildPdf(pages), filename: "report.pdf", mimeType: "application/pdf",
      limits: { minShortSidePx: 200, maxImagesExamined: 3 },
    });

    expect(result.images).toHaveLength(1);
    expect(await sharp(embedded(result.images[0]).bytes).metadata()).toMatchObject({ width: 400, height: 300 });
    expect(result.truncated).toBe(false);
  });

  it("holds bytes until the byte budget is spent, then lists every later picture by its key alone and reads on", async () => {
    const noise = await sharp(Buffer.from(Array.from({ length: 400 * 300 * 3 }, (_, index) => (index * 7919) % 251)), { raw: { width: 400, height: 300, channels: 3 } }).jpeg().toBuffer();
    const pages = [
      { text: "First page", images: [{ width: 220, height: 220, filter: "FlateDecode" as const, data: flatRgb(220, 220, 40) }] },
      { text: "Second page", images: [{ width: 400, height: 300, filter: "DCTDecode" as const, data: noise }] },
      { text: "Third page", images: [{ width: 230, height: 220, filter: "FlateDecode" as const, data: flatRgb(230, 220, 80) }] },
    ];

    const result = await extractDocumentImages({
      buffer: buildPdf(pages), filename: "heavy.pdf", mimeType: "application/pdf",
      limits: { minShortSidePx: 200, maxTotalBytes: 20_000 },
    });

    expect(result.truncated).toBe(false);
    expect(result.images.map((image) => image.textOffset)).toEqual(["First page", "Second page", "Third page"].map((text) => result.text.indexOf(text) + text.length));
    embedded(result.images[0]);
    // The third would still fit, but a picture past one the budget turned away waits with it, so pictures are held in reading order.
    expect(new Set([listedOnly(result.images[1]).sha256, listedOnly(result.images[2]).sha256, embedded(result.images[0]).sha256]).size).toBe(3);
  });

  it("holds no bytes for a picture the caller already has, and gives its share of the byte budget to the next", async () => {
    const pages = [
      { text: "First page", images: [{ width: 220, height: 220, filter: "FlateDecode" as const, data: flatRgb(220, 220, 40) }] },
      { text: "Second page", images: [{ width: 230, height: 220, filter: "FlateDecode" as const, data: flatRgb(230, 220, 80) }] },
    ];
    const buffer = buildPdf(pages);
    const whole = await extractDocumentImages({ buffer, filename: "meadows.pdf", mimeType: "application/pdf", limits: { minShortSidePx: 200 } });
    const [first, second] = whole.images.map(embedded);
    const limits = { minShortSidePx: 200, maxTotalBytes: Math.max(first?.bytes.length ?? 0, second?.bytes.length ?? 0) };

    const read = await extractDocumentImages({ buffer, filename: "meadows.pdf", mimeType: "application/pdf", limits });
    const next = await extractDocumentImages({ buffer, filename: "meadows.pdf", mimeType: "application/pdf", limits, knownImages: new Set([first?.sha256 ?? ""]) });

    expect(embedded(read.images[0]).sha256).toBe(first?.sha256);
    expect(listedOnly(read.images[1]).sha256).toBe(second?.sha256);
    expect(listedOnly(next.images[0]).sha256).toBe(first?.sha256);
    expect(embedded(next.images[1]).bytes.equals(second?.bytes ?? Buffer.alloc(0))).toBe(true);
  });

  it("holds the first picture still wanted even past the byte budget, so one large picture never stops the ones after it", async () => {
    const pages = [
      { text: "First page", images: [{ width: 400, height: 300, filter: "FlateDecode" as const, data: noisyRgb(400, 300, 1) }] },
      { text: "Second page", images: [{ width: 230, height: 220, filter: "FlateDecode" as const, data: flatRgb(230, 220, 80) }] },
    ];
    const buffer = buildPdf(pages);
    const limits = { minShortSidePx: 200, maxTotalBytes: 20_000 };

    const read = await extractDocumentImages({ buffer, filename: "large.pdf", mimeType: "application/pdf", limits });
    const large = embedded(read.images[0]);
    expect(large.bytes.length).toBeGreaterThan(20_000);
    listedOnly(read.images[1]);

    const next = await extractDocumentImages({ buffer, filename: "large.pdf", mimeType: "application/pdf", limits, knownImages: new Set([large.sha256]) });
    expect(listedOnly(next.images[0]).sha256).toBe(large.sha256);
    embedded(next.images[1]);
  });

  it("spends none of the byte budget on a picture painted on many pages, so large backgrounds leave it to the photos", async () => {
    const backgrounds = [1, 2].map((seed) => ({ width: 400, height: 300, filter: "FlateDecode" as const, data: noisyRgb(400, 300, seed) }));
    const pages = Array.from({ length: 4 }, (_value, index) => ({
      text: `Brochure page ${index + 1}`,
      images: [...backgrounds, { width: 220 + index, height: 220, filter: "FlateDecode" as const, data: flatRgb(220 + index, 220, 40 + index * 30) }],
    }));

    const result = await extractDocumentImages({
      buffer: buildPdf(pages), filename: "brochure.pdf", mimeType: "application/pdf", limits: { minShortSidePx: 200, maxTotalBytes: 20_000 },
    });

    expect(result.images).toHaveLength(4);
    const photos = result.images.map(embedded);
    expect(await Promise.all(photos.map(async (photo) => (await sharp(photo.bytes).metadata()).height))).toEqual([220, 220, 220, 220]);
  });

  it("stops reading when the time budget is spent, keeping what it read", async () => {
    const pages = Array.from({ length: 8 }, (_, index) => ({
      text: `Page ${index + 1}`,
      images: [{ width: 220 + index, height: 220, filter: "FlateDecode" as const, data: flatRgb(220 + index, 220, 10 + index) }],
    }));
    let clock = 0;
    // Every reading of the clock moves it a second on: the budget runs out a few pages in.
    const now = () => (clock += 1_000);

    const result = await extractDocumentImages({
      buffer: buildPdf(pages), filename: "slow.pdf", mimeType: "application/pdf",
      limits: { minShortSidePx: 200, timeBudgetMs: 12_000, now },
    });

    expect(result.truncated).toBe(true);
    expect(result.images.length).toBeGreaterThan(0);
    expect(result.images.length).toBeLessThan(8);
    const full = await parseDocument({ buffer: buildPdf(pages), filename: "slow.pdf", mimeType: "application/pdf" });
    expect(full.markdown.startsWith(result.text)).toBe(true);
  });
});

describe("extractDocumentImages: where a PDF picture sits in the text", () => {
  /** A picture painted over the rectangle `place` gives, in PDF points from the page's bottom-left corner. */
  const picture = (place: NonNullable<PdfImage["place"]>): PdfImage => ({ width: 400, height: 300, filter: "DCTDecode", data: meadow, place });
  const read = (pages: PdfPage[]) =>
    extractDocumentImages({ buffer: buildPdf(pages), filename: "trail.pdf", mimeType: "application/pdf", limits: { minShortSidePx: 200 } });

  it("anchors a mid-page picture between the text above it and the text below it", async () => {
    const result = await read([
      { text: "Trail notes from the northern ridge" },
      {
        lines: [
          { text: "The path climbs through larch forest", y: 720 },
          { text: "and opens onto a high plateau", y: 700 },
          { text: "Gentians cover the upper meadow in June", y: 380 },
          { text: "Edelweiss grows on limestone ledges", y: 360 },
        ],
        images: [picture([300, 0, 0, 225, 72, 420])],
      },
    ]);

    const offset = embedded(result.images[0]).textOffset;
    expect(offset).toBeGreaterThan(result.text.indexOf("and opens onto a high plateau"));
    expect(offset).toBe(result.text.indexOf("Gentians cover the upper meadow in June"));
  });

  it("anchors a picture in one column before the text under it in that column, not the other column's", async () => {
    const result = await read([{
      lines: [
        { text: "Left column opens the guide", x: 72, y: 720 },
        { text: "Left column keeps going down", x: 72, y: 480 },
        { text: "Left column ends the page", x: 72, y: 300 },
        { text: "Right column names the hut", x: 330, y: 720 },
        { text: "The hut sleeps twelve walkers", x: 330, y: 380 },
      ],
      images: [picture([220, 0, 0, 165, 330, 420])],
    }]);

    expect(embedded(result.images[0]).textOffset).toBe(result.text.indexOf("The hut sleeps twelve walkers"));
  });

  it("anchors a picture on a page without text where that page starts", async () => {
    const result = await read([
      { text: "Trail notes from the northern ridge" },
      { images: [picture([300, 0, 0, 225, 72, 420])] },
      { text: "The third page closes the notes" },
    ]);

    expect(embedded(result.images[0]).textOffset).toBe(result.text.indexOf("The third page closes the notes"));
  });

  it("names the page each picture is first painted on", async () => {
    const ridgePhoto: PdfImage = { width: 800, height: 600, filter: "FlateDecode", data: flatRgb(800, 600, 40), place: [300, 0, 0, 225, 72, 420] };
    const result = await read([
      { text: "Trail notes from the northern ridge" },
      { text: "The plateau", images: [picture([300, 0, 0, 225, 72, 420])] },
      { text: "The ridge", images: [ridgePhoto, picture([300, 0, 0, 225, 72, 100])] },
    ]);

    expect(result.images.map((image) => (image.kind === "embedded" ? image.pageNumber : undefined))).toEqual([2, 3]);
  });
});

describe("extractDocumentImages: markdown and other types", () => {
  it("returns each linked image with its alt text, title and place, and refuses data URIs, relative paths and code", async () => {
    const content = [
      "# Alpine flowers",
      "",
      "Gentians open in June.",
      "",
      '![Gentians on the ridge](https://cdn.example/gentians.jpg "The ridge above the village")',
      "",
      "![Inline](data:image/png;base64,iVBORw0KGgo=) and ![Relative](images/local.png)",
      "",
      "```",
      "![In a fence](https://cdn.example/fenced.jpg)",
      "```",
      "",
      "Use `![In code](https://cdn.example/code.jpg)` to show one, like ![Edelweiss](<https://cdn.example/edelweiss.png>).",
    ].join("\r\n");
    const buffer = Buffer.from(`\uFEFF${content}`);
    const parsed = await parseDocument({ buffer, filename: "flowers.md", mimeType: "text/markdown" });

    const result = await extractDocumentImages({ buffer, filename: "flowers.md", mimeType: "text/markdown" });

    expect(result.text).toBe(parsed.markdown);
    expect(result.images).toEqual([
      { kind: "linked", url: "https://cdn.example/gentians.jpg", alt: "Gentians on the ridge", caption: "The ridge above the village", textOffset: result.text.indexOf("![Gentians") },
      { kind: "linked", url: "https://cdn.example/edelweiss.png", alt: "Edelweiss", caption: null, textOffset: result.text.indexOf("![Edelweiss") },
    ]);
  });

  it("reads a line of unclosed image syntax or backtick runs in linear time", async () => {
    const unclosed = `![${"![\\".repeat(60_000)}`;
    const backticks = Array.from({ length: 3_000 }, (_, index) => "`".repeat(index % 40 + 1)).join(" x ");
    const buffer = Buffer.from(`${unclosed}\n${backticks} ![Ridge](https://cdn.example/ridge.png)`);

    const startedAt = Date.now();
    const result = await extractDocumentImages({ buffer, filename: "hostile.md", mimeType: "text/markdown" });

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(result.images.map((image) => image.kind === "linked" ? image.url : null)).toEqual(["https://cdn.example/ridge.png"]);
  });

  it("stores text normalised exactly as the line-ending, NUL, blank-line and trim rules always have", async () => {
    const previousNormalization = (value: string) =>
      value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\u0000/g, "").replace(/\n{3,}/g, "\n\n").trim();
    const samples = [
      " \u00a0\r\n\r\nTitle\r\r\n\u0000\n\n\nBody\u0000 text\r\n\n\n\n\nEnd\t \u3000",
      "a\r\u0000\nb\n\u0000\n\n\nc\u2028",
      "Grüße 🌼\n\n\n\n😀 \uFEFF",
    ];

    for (const sample of samples) {
      const parsed = await parseDocument({ buffer: Buffer.from(sample), filename: "sample.txt", mimeType: "text/plain" });
      expect(parsed.text).toBe(previousNormalization(sample));
    }
  });

  it("finds no pictures in a type that carries none", async () => {
    const result = await extractDocumentImages({ buffer: Buffer.from("Plain text with ![x](https://cdn.example/x.png)"), filename: "notes.txt", mimeType: "text/plain" });

    expect(result).toEqual({ fileType: "txt", text: "", images: [], truncated: false });
  });
});
