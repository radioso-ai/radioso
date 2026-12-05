import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

import { extractDocumentImages, parseDocument, readPdfPages } from "@radioso/document-parser";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import type { DocumentProcessingJobRecord } from "../../../src/db/repositories/documentProcessingJobRepository.js";
import { mergePageReadings } from "../../../src/modules/documents/domain/pageReading/pageReadingMerge.js";
import { encodeDocumentImage } from "../../../src/modules/documents/infra/documentImageCodec.js";
import {
  DocumentImageCaptureService,
  type DocumentImageEncoder,
  type DocumentImageFetcher,
} from "../../../src/modules/documents/services/documentImageCaptureService.js";
import { UploadedFileImages } from "../../../src/modules/documents/services/uploadedFileImages.js";
import { MetricsRegistry } from "../../../src/shared/observability/metrics/metricsRegistry.js";
import { buildDocx, buildPdf, flatRgb, noisyRgb } from "../../support/documentFileFixtures.js";
import { InMemoryDocumentStorage } from "../../support/fakes.js";
import { InMemoryDocumentImageRows } from "../../support/inMemoryDocumentImageRows.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const DOCUMENT_ID = "22222222-2222-4222-8222-222222222222";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const job: DocumentProcessingJobRecord = {
  id: "job-1",
  documentId: DOCUMENT_ID,
  workspaceId: WORKSPACE_ID,
  documentRevision: 3,
  kind: "images",
  status: "processing",
  attemptCount: 1,
  lastError: null,
  availableAt: new Date(),
  claimedAt: new Date(),
  completedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const solid = (width: number, height: number, format: "png" | "jpeg") =>
  sharp({ create: { width, height, channels: 3, background: { r: 90, g: 140, b: 60 } } })[format]().toBuffer();

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

const pngChunk = (type: string, data: Buffer): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])) >>> 0);
  return Buffer.concat([length, Buffer.from(type), data, crc]);
};

/** A well-formed PNG header declaring 20,000 by 20,000 pixels, over a few bytes of data. */
const oversizedPng = (): Buffer => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(20_000, 0);
  header.writeUInt32BE(20_000, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.alloc(64))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
};

let ridge: Buffer;
let ledge: Buffer;
let meadow: Buffer;

beforeAll(async () => {
  ridge = await solid(800, 600, "png");
  ledge = await solid(640, 480, "jpeg");
  meadow = await solid(400, 300, "jpeg");
});

const guide = (media: Record<string, Buffer>, withLedge = true) => buildDocx({
  paragraphs: [
    { text: "The guide walks through every meadow above the tree line, season by season." },
    { image: { media: "media/image1.png", descr: "Gentians on the ridge" } },
    { text: "Figure 1: The ridge above the village", styleId: "Caption" },
    { text: "Edelweiss grows on limestone ledges and opens late in the summer." },
    ...(withLedge ? [{ image: { media: "media/image2.jpeg", title: "Edelweiss on a ledge" } }] : []),
    { text: "An index of every species closes the guide." },
  ],
  media,
  styles: [{ id: "Caption", name: "caption" }],
});

/** An uploaded file in storage, its document as the vectorize job left it, and chunks cut at a passage. */
const setup = async (options: {
  file: Buffer;
  filename: string;
  mimeType: string;
  cutAt?: string;
  /** The stored text, when the vectorize job stored something other than the parsed text (read pages). */
  markdown?: string;
  responses?: Record<string, Buffer>;
  maxHeldBytes?: number;
  readImages?: ConstructorParameters<typeof UploadedFileImages>[0]["readImages"];
  encodeImage?: DocumentImageEncoder;
  now?: () => number;
}) => {
  const rows = new InMemoryDocumentImageRows();
  const storage = new InMemoryDocumentStorage();
  const metrics = new MetricsRegistry();
  const stored = await storage.upload({
    workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, folder: "documents", filename: options.filename, mimeType: options.mimeType, buffer: options.file,
  });
  const parsed = await parseDocument({ buffer: options.file, filename: options.filename, mimeType: options.mimeType });
  const text = options.markdown ?? parsed.markdown;
  const cut = options.cutAt ? text.indexOf(options.cutAt) : text.length;
  const chunks = [{ id: "chunk-a", startOffset: 0, endOffset: cut }, { id: "chunk-b", startOffset: cut, endOffset: text.length }];
  const document = {
    id: DOCUMENT_ID,
    revision: 3,
    metadata: {},
    sourceKind: "uploaded_file" as const,
    sourceFilename: options.filename,
    sourceMimeType: options.mimeType,
    sourceStorageBucket: stored.bucket,
    sourceStorageObject: stored.objectPath,
    sourceStorageGeneration: stored.generation ?? null,
    markdownContent: text,
  };
  const fetched: string[] = [];
  const fetchImage: DocumentImageFetcher = async (url) => {
    fetched.push(url);
    const bytes = options.responses?.[url];
    return bytes ? { kind: "fetched", bytes, contentType: "image/png", url } : { kind: "failed", reason: "unreachable" };
  };
  const service = new DocumentImageCaptureService({
    images: rows,
    documents: { findByIdAndWorkspaceId: async () => document },
    chunks: {
      listSummariesForDocument: async () => chunks.map((chunk, index) => ({
        ...chunk, chunkIndex: index, contentPreview: "", contentLength: chunk.endOffset - chunk.startOffset, dateFrom: null, dateTo: null,
      })),
    },
    storage,
    fetchImage,
    encodeImage: options.encodeImage ?? encodeDocumentImage,
    uploadedFiles: new UploadedFileImages({ storage, images: rows, readImages: options.readImages, maxHeldBytes: options.maxHeldBytes }),
    metrics,
    now: options.now,
  });
  const captured = (outcome: string, source: string) => {
    const rendered = metrics.renderPrometheus();
    return rendered.includes(`document_image_capture_total{outcome="${outcome}",source="${source}"}`)
      || rendered.includes(`document_image_capture_total{source="${source}",outcome="${outcome}"}`);
  };
  const imageObjects = () => [...storage.objects.keys()].filter((path) => path.includes("document-image-"));
  return { service, rows, storage, document, text, captured, imageObjects, fetched };
};

/** A PDF of one meadow per page, each page's picture its own colour (20, 35, 50, … in every channel). */
const meadows = (count: number): Buffer => buildPdf(Array.from({ length: count }, (_value, index) => ({
  text: `Meadow ${index + 1} of the valley, with its flowers in June.`,
  images: [{ width: 400, height: 300, data: flatRgb(400, 300, 20 + index * 15), filter: "FlateDecode" as const }],
})));

/** Re-encodes nothing: every picture comes out 400 by 300, its copies a few bytes, so hundreds capture quickly. */
const quickEncoder = (busy?: Buffer): DocumentImageEncoder => async (bytes) => busy?.equals(bytes)
  ? { kind: "refused", reason: "busy" }
  : {
      kind: "encoded", width: 400, height: 300,
      renditions: [320, 640].map((slotWidth) => ({ slotWidth, width: slotWidth, height: (slotWidth * 3) / 4, webp: Buffer.from("webp") })),
    };

/** The bytes of the `index`th of a file's many pictures, each its own. */
const pictureBytes = (index: number): Buffer => Buffer.from(`picture ${index}`);

/** A read of a file carrying `count` pictures, each its own, all at the start of its text. */
const manyPictures = (count: number): ConstructorParameters<typeof UploadedFileImages>[0]["readImages"] => async () => ({
  fileType: "pdf",
  text: "",
  truncated: false,
  images: Array.from({ length: count }, (_value, index) => {
    const bytes = pictureBytes(index);
    return { kind: "embedded" as const, sha256: sha256(bytes), bytes, alt: "", caption: null, textOffset: 0 };
  }),
});

const times = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);

describe("capturing the pictures an uploaded file carries", () => {
  it("stores the pictures a DOCX embeds as inline images under their content keys, anchored to their chunks", async () => {
    const { service, rows, captured, imageObjects } = await setup({
      file: guide({ "media/image1.png": ridge, "media/image2.jpeg": ledge }),
      filename: "guide.docx", mimeType: DOCX, cutAt: "Edelweiss grows",
    });

    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("completed");

    expect(rows.forDocument(DOCUMENT_ID).map((row) => ({
      sourceUrl: row.sourceUrl, role: row.role, status: row.status, chunkId: row.chunkId, alt: row.alt, caption: row.caption, width: row.width,
    }))).toEqual([
      { sourceUrl: `embedded:${sha256(ridge)}`, role: "inline", status: "stored", chunkId: "chunk-a", alt: "Gentians on the ridge", caption: "Figure 1: The ridge above the village", width: 800 },
      { sourceUrl: `embedded:${sha256(ledge)}`, role: "inline", status: "stored", chunkId: "chunk-b", alt: "Edelweiss on a ledge", caption: null, width: 640 },
    ]);
    // A DOCX has no pages.
    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.pageNumber)).toEqual([null, null]);
    // Only the WebP copies are written: the uploaded file is the one copy of the original bytes.
    expect(imageObjects()).toHaveLength(6);
    expect(captured("stored", "docx")).toBe(true);
  });

  it("reuses a stored picture when the file is processed again, and releases one the file no longer carries", async () => {
    const { service, rows, storage, document, imageObjects } = await setup({
      file: guide({ "media/image1.png": ridge, "media/image2.jpeg": ledge }),
      filename: "guide.docx", mimeType: DOCX, cutAt: "Edelweiss grows",
    });
    await service.capture(job, { lastAttempt: false });
    const [kept] = rows.forDocument(DOCUMENT_ID);
    const before = imageObjects();

    const replaced = await storage.upload({
      workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, folder: "documents", filename: "guide.docx", mimeType: DOCX,
      buffer: guide({ "media/image1.png": ridge }, false),
    });
    document.sourceStorageGeneration = replaced.generation ?? null;
    document.markdownContent = (await parseDocument({ buffer: guide({ "media/image1.png": ridge }, false), filename: "guide.docx", mimeType: DOCX })).markdown;
    await service.capture(job, { lastAttempt: false });

    expect(rows.forDocument(DOCUMENT_ID).map((row) => [row.id, row.status])).toEqual([[kept?.id, "stored"]]);
    expect(rows.byUrl(`embedded:${sha256(ledge)}`)?.documentId).toBeNull();
    expect(imageObjects()).toEqual(before);
  });

  it("adds only the missing width to a stored picture from the file, and leaves a complete one alone", async () => {
    const { service, rows, storage, imageObjects } = await setup({
      file: guide({ "media/image1.png": ridge, "media/image2.jpeg": ledge }),
      filename: "guide.docx", mimeType: DOCX, cutAt: "Edelweiss grows",
    });
    await service.capture(job, { lastAttempt: false });
    const [older, current] = rows.forDocument(DOCUMENT_ID);
    const kept = older?.renditions.filter((rendition) => rendition.width !== 2048) ?? [];
    const complete = current?.renditions.map((rendition) => rendition.objectPath);
    for (const rendition of older?.renditions ?? []) if (rendition.width === 2048) await storage.delete(rendition);
    if (older) older.renditions = kept;

    await service.capture(job, { lastAttempt: false });

    const after = rows.rows.get(older?.id ?? "")?.renditions ?? [];
    expect(after.map((rendition) => rendition.width)).toEqual([320, 640, 2048]);
    expect(after.slice(0, 2)).toEqual(kept);
    expect(rows.rows.get(current?.id ?? "")?.renditions.map((rendition) => rendition.objectPath)).toEqual(complete);
    expect(imageObjects()).toHaveLength(6);
  });

  it("never spends a run's byte budget on an upgrade ahead of a pending picture, and upgrades on a later run", async () => {
    const { service, rows } = await setup({
      file: guide({ "media/image1.png": ridge, "media/image2.jpeg": ledge }),
      filename: "guide.docx", mimeType: DOCX, cutAt: "Edelweiss grows",
      // A budget that holds one picture at a time.
      maxHeldBytes: Math.max(ridge.length, ledge.length) + 1,
    });
    await service.capture(job, { lastAttempt: false });
    await service.capture(job, { lastAttempt: false });
    const [first, second] = rows.forDocument(DOCUMENT_ID);
    if (!first || !second) throw new Error("two pictures expected");
    // The first picture in reading order is stored without its full-size copy; the second is pending.
    first.renditions = first.renditions.filter((rendition) => rendition.width !== 2048);
    Object.assign(second, { status: "pending", renditions: [], sha256: null, width: null, height: null });

    await service.capture(job, { lastAttempt: false });

    expect(rows.rows.get(second.id)?.status).toBe("stored");
    expect(rows.rows.get(first.id)?.renditions.map((rendition) => rendition.width)).toEqual([320, 640]);

    await service.capture(job, { lastAttempt: false });

    expect(rows.rows.get(first.id)?.renditions.map((rendition) => rendition.width)).toEqual([320, 640, 2048]);
  });

  it("does not keep a malformed or oversized picture, and the document still completes", async () => {
    const { service, rows, captured } = await setup({
      file: guide({ "media/image1.png": Buffer.from("not an image at all"), "media/image2.jpeg": oversizedPng() }),
      filename: "guide.docx", mimeType: DOCX,
    });

    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("completed");

    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual(["skipped", "skipped"]);
    expect(captured("unsupported_type", "docx")).toBe(true);
    expect(captured("too_large", "docx")).toBe(true);
  });

  it("anchors a PDF's mid-page picture to the chunk holding the text under it, not its page's first chunk", async () => {
    const file = buildPdf([{
      lines: [
        { text: "Alpine flowers of the high meadows, a field guide", y: 720 },
        { text: "Gentians open in June on the ridge", y: 380 },
      ],
      images: [{ width: 400, height: 300, filter: "DCTDecode", data: meadow, place: [300, 0, 0, 225, 72, 420] }],
    }]);
    const { service, rows, captured } = await setup({ file, filename: "flowers.pdf", mimeType: "application/pdf", cutAt: "Gentians open" });

    await service.capture(job, { lastAttempt: false });

    const [image] = rows.forDocument(DOCUMENT_ID);
    expect(image).toMatchObject({ role: "inline", status: "stored", chunkId: "chunk-b", width: 400, height: 300 });
    expect(image?.sourceUrl).toMatch(/^embedded:[0-9a-f]{64}$/);
    expect(captured("stored", "pdf")).toBe(true);
  });

  it("records the page each of a PDF's pictures is painted on", async () => {
    const photo = { width: 400, height: 300, filter: "DCTDecode" as const, data: meadow, place: [300, 0, 0, 225, 72, 420] as [number, number, number, number, number, number] };
    const file = buildPdf([{ text: "Alpine flowers of the high meadows" }, { text: "Gentians open in June on the ridge", images: [photo] }]);
    const pdf = await setup({ file, filename: "flowers.pdf", mimeType: "application/pdf", cutAt: "Gentians open" });

    await pdf.service.capture(job, { lastAttempt: false });

    expect(pdf.rows.forDocument(DOCUMENT_ID).map((row) => row.pageNumber)).toEqual([2]);
  });

  it("anchors a picture whose page was read at its figure's description, and takes that description as its alt text", async () => {
    const file = buildPdf([{
      lines: [
        { text: "Alpine flowers of the high meadows, a field guide", y: 720 },
        { text: "Gentians open in June on the ridge", y: 380 },
      ],
      images: [{ width: 400, height: 300, filter: "DCTDecode", data: meadow, place: [300, 0, 0, 225, 72, 420] }],
    }]);
    const { pages } = await readPdfPages({ buffer: file, limits: { minShortSidePx: 200 } });
    const [page] = pages;
    const box = page.pictures[0].box;
    const markdown = mergePageReadings({
      pages,
      readings: new Map([[1, [{
        kind: "figure" as const,
        box: { left: box.left / page.width, top: box.top / page.height, right: box.right / page.width, bottom: box.bottom / page.height },
        description: "A meadow of blue gentians below the ridge.",
        markdown: "Flower colour: blue",
      }]]]),
    });
    const { service, rows } = await setup({ file, filename: "flowers.pdf", mimeType: "application/pdf", markdown, cutAt: "> A meadow of blue gentians" });

    await service.capture(job, { lastAttempt: false });

    const [image] = rows.forDocument(DOCUMENT_ID);
    expect(image).toMatchObject({ role: "inline", status: "stored", chunkId: "chunk-b", alt: "A meadow of blue gentians below the ridge." });
  });

  it("fetches the images a markdown upload links, never a data URI", async () => {
    const file = Buffer.from([
      "# Alpine flowers",
      "",
      "![Gentians on the ridge](https://cdn.example/gentians.png)",
      "",
      "![Inline](data:image/png;base64,iVBORw0KGgo=)",
    ].join("\n"));
    const { service, rows, captured, fetched } = await setup({
      file, filename: "flowers.md", mimeType: "text/markdown", responses: { "https://cdn.example/gentians.png": ridge },
    });

    await service.capture(job, { lastAttempt: false });

    expect(fetched).toEqual(["https://cdn.example/gentians.png"]);
    expect(rows.forDocument(DOCUMENT_ID).map((row) => [row.sourceUrl, row.status, row.alt])).toEqual([
      ["https://cdn.example/gentians.png", "stored", "Gentians on the ridge"],
    ]);
    expect(captured("stored", "markdown")).toBe(true);
  });

  it("keeps the pictures it stored when a later read of the file is cut short before them", async () => {
    let cutShort = false;
    const { service, rows } = await setup({
      file: guide({ "media/image1.png": ridge, "media/image2.jpeg": ledge }),
      filename: "guide.docx", mimeType: DOCX,
      readImages: async (input) => {
        const read = await extractDocumentImages(input);
        return cutShort ? { ...read, images: read.images.slice(0, 1), truncated: true } : read;
      },
    });
    await service.capture(job, { lastAttempt: false });
    cutShort = true;

    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("completed");

    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual(["stored", "stored"]);
  });

  it("leaves a picture the read listed without its bytes to wait uncounted, and counts one a read cut short never reached as unreachable", async () => {
    let cutShort = false;
    const { service, rows, captured } = await setup({
      file: guide({ "media/image1.png": ridge, "media/image2.jpeg": ledge }),
      filename: "guide.docx", mimeType: DOCX,
      readImages: async (input) => {
        const read = await extractDocumentImages({ ...input, limits: { ...input.limits, maxTotalBytes: ridge.length } });
        return cutShort ? { ...read, images: read.images.slice(0, 1), truncated: true } : read;
      },
    });

    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("continue");
    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual(["stored", "pending"]);
    expect(captured("unreachable", "docx")).toBe(false);

    cutShort = true;
    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("retry");
    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual(["stored", "pending"]);
    expect(captured("unreachable", "docx")).toBe(true);
  });

  it("keeps a stored picture and asks for another attempt for a new one when the file cannot be read, then skips it on the last", async () => {
    const { service, rows, storage, document, captured } = await setup({
      file: guide({ "media/image1.png": ridge, "media/image2.jpeg": ledge }),
      filename: "guide.docx", mimeType: DOCX,
    });
    await service.capture(job, { lastAttempt: false });
    storage.objects.delete(document.sourceStorageObject);
    const [first] = rows.forDocument(DOCUMENT_ID);
    rows.seed({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sourceUrl: `embedded:${"a".repeat(64)}`, role: "inline", position: 2 });

    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("retry");

    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual(["stored", "stored", "pending"]);
    expect(rows.forDocument(DOCUMENT_ID)[0]?.id).toBe(first?.id);

    await expect(service.capture({ ...job, attemptCount: 3 }, { lastAttempt: true })).resolves.toBe("completed");

    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual(["stored", "stored", "skipped"]);
    expect(captured("out_of_attempts", "docx")).toBe(true);
  });

  it("asks for another attempt while the codec is busy with a picture and nothing else is new, then skips it on the last", async () => {
    let busyCalls = 0;
    const { service, rows, captured } = await setup({
      file: meadows(13),
      filename: "meadows.pdf", mimeType: "application/pdf",
      encodeImage: async (bytes, options) => {
        // The third picture the file carries (in reading order) finds the codec busy every time.
        const { channels } = await sharp(bytes).stats();
        if (Math.round(channels[0]?.mean ?? 0) === 50) {
          busyCalls += 1;
          return { kind: "refused", reason: "busy" };
        }
        return encodeDocumentImage(bytes, options);
      },
    });

    // The run stored the others, so it gives its attempt back; the next stores nothing new, so it spends one.
    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("continue");
    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual([
      "stored", "stored", "pending", ...Array.from({ length: 10 }, () => "stored"),
    ]);
    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("retry");

    await expect(service.capture({ ...job, attemptCount: 3 }, { lastAttempt: true })).resolves.toBe("completed");

    expect(busyCalls).toBe(3);
    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual([
      "stored", "stored", "skipped", ...Array.from({ length: 10 }, () => "stored"),
    ]);
    expect(captured("busy", "pdf")).toBe(true);
    expect(captured("out_of_attempts", "pdf")).toBe(true);
  });

  it("skips on the last attempt the pictures the job's time ran out before, so none stays pending", async () => {
    let clock = 0;
    const { service, rows } = await setup({
      file: guide({ "media/image1.png": ridge, "media/image2.jpeg": ledge }),
      filename: "guide.docx", mimeType: DOCX,
      // Each reading of the clock after the start is past the job's capture budget.
      now: () => {
        clock += 200_000;
        return clock;
      },
    });

    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("retry");
    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual(["pending", "pending"]);

    await expect(service.capture({ ...job, attemptCount: 3 }, { lastAttempt: true })).resolves.toBe("completed");

    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual(["skipped", "skipped"]);
  });

  it("on a last attempt its time ran out in, skips only the pictures the document keeps and leaves the ones past the limit over it", async () => {
    let late = false;
    let clock = 0;
    const { service, rows } = await setup({
      file: meadows(1),
      filename: "meadows.pdf", mimeType: "application/pdf",
      readImages: manyPictures(52),
      encodeImage: quickEncoder(pictureBytes(0)),
      // Once late, each reading of the clock after the start is past the job's capture budget.
      now: () => (late ? (clock += 200_000) : clock),
    });
    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("continue");
    late = true;

    await expect(service.capture({ ...job, attemptCount: 3 }, { lastAttempt: true })).resolves.toBe("completed");

    const listed = await rows.listForDocument({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sharedDocumentCountLimit: 6 });
    expect(listed.map((image) => image.status)).toEqual(["skipped", ...times(50, "stored"), "over_limit"]);
  });

  it("keeps fifty of a file's pictures and lists the ones after them as over the limit", async () => {
    const { service, rows, captured } = await setup({
      file: meadows(1), filename: "meadows.pdf", mimeType: "application/pdf", readImages: manyPictures(53), encodeImage: quickEncoder(),
    });

    await expect(service.capture(job, { lastAttempt: false })).resolves.toBe("completed");

    const listed = await rows.listForDocument({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sharedDocumentCountLimit: 6 });
    expect(listed.map((image) => image.status)).toEqual([...times(50, "stored"), ...times(3, "over_limit")]);
    expect(captured("over_limit", "pdf")).toBe(true);
  });

  it("captures a file whose pictures pass the read's byte budget over runs that each continue, never holding more than the budget, and spends no attempt", async () => {
    const file = meadows(12);
    const whole = await extractDocumentImages({ buffer: file, filename: "meadows.pdf", mimeType: "application/pdf", limits: { minShortSidePx: 200 } });
    const budget = 3 * Math.max(...whole.images.map((image) => (image.kind === "embedded" ? image.bytes?.length ?? 0 : 0)));
    const reads: Array<{ heldBytes: number; known: number }> = [];
    const { service, rows, captured } = await setup({
      file, filename: "meadows.pdf", mimeType: "application/pdf",
      readImages: async (input) => {
        const read = await extractDocumentImages({ ...input, limits: { ...input.limits, maxTotalBytes: budget } });
        const heldBytes = read.images.reduce((sum, image) => sum + (image.kind === "embedded" ? image.bytes?.length ?? 0 : 0), 0);
        reads.push({ heldBytes, known: input.knownImages?.size ?? 0 });
        return read;
      },
    });

    const outcomes: string[] = [];
    while (outcomes.length < 12 && outcomes.at(-1) !== "completed") outcomes.push(await service.capture(job, { lastAttempt: false }));

    expect(outcomes).toEqual([...times(outcomes.length - 1, "continue"), "completed"]);
    expect(outcomes.length).toBeGreaterThanOrEqual(4);
    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual(times(12, "stored"));
    expect(reads.every((read) => read.heldBytes > 0 && read.heldBytes <= budget)).toBe(true);
    // Each read holds no bytes of a picture an earlier run stored, and reuses it as it is.
    expect(reads.map((read) => read.known)).toEqual([...reads.map((read) => read.known)].sort((left, right) => left - right));
    expect(reads.at(-1)?.known).toBeGreaterThan(0);
    expect(captured("reused", "pdf")).toBe(true);
    // A picture past the budget waits for the next run; it is not counted as unreachable.
    expect(captured("unreachable", "pdf")).toBe(false);
  });

  it("captures every photograph of a file that paints two large backgrounds on every page, the backgrounds spending none of the byte budget", async () => {
    const backgrounds = [1, 2].map((seed) => ({ width: 400, height: 300, data: noisyRgb(400, 300, seed), filter: "FlateDecode" as const }));
    const file = buildPdf(Array.from({ length: 6 }, (_value, index) => ({
      text: `Brochure page ${index + 1}, with a photograph of the harbour.`,
      images: [...backgrounds, { width: 400, height: 300, data: flatRgb(400, 300, 20 + index * 15), filter: "FlateDecode" as const }],
    })));
    const { service, rows } = await setup({
      file, filename: "brochure.pdf", mimeType: "application/pdf",
      // Less than one background: a read that held a background's bytes would hold no photograph's.
      readImages: (input) => extractDocumentImages({ ...input, limits: { ...input.limits, maxTotalBytes: 100_000 } }),
      encodeImage: quickEncoder(),
    });

    const outcomes: string[] = [];
    while (outcomes.length < 6 && outcomes.at(-1) !== "completed") outcomes.push(await service.capture(job, { lastAttempt: false }));

    expect(outcomes.at(-1)).toBe("completed");
    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.status)).toEqual(times(6, "stored"));
  });
});
