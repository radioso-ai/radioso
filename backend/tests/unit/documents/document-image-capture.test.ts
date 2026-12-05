import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";

import type { DocumentProcessingJobRecord } from "../../../src/db/repositories/documentProcessingJobRepository.js";
import { encodeDocumentImage } from "../../../src/modules/documents/infra/documentImageCodec.js";
import {
  DocumentImageCaptureService,
  type DocumentImageEncoder,
  type DocumentImageFetcher,
} from "../../../src/modules/documents/services/documentImageCaptureService.js";
import type { PublicBytesFetchResult } from "../../../src/shared/infra/http/publicBytesFetch.js";
import { MetricsRegistry } from "../../../src/shared/observability/metrics/metricsRegistry.js";
import { InMemoryDocumentStorage } from "../../support/fakes.js";
import { InMemoryDocumentImageRows } from "../../support/inMemoryDocumentImageRows.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const DOCUMENT_ID = "22222222-2222-4222-8222-222222222222";

const job = (overrides: Partial<DocumentProcessingJobRecord> = {}): DocumentProcessingJobRecord => ({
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
  ...overrides,
});

const solid = (width: number, height: number, format: "png" | "jpeg" = "png") =>
  sharp({ create: { width, height, channels: 3, background: { r: 120, g: 160, b: 90 } } })[format]().toBuffer();

let cover: Buffer;
let pixel: Buffer;
let ridge: Buffer;

beforeAll(async () => {
  cover = await solid(1200, 900, "jpeg");
  pixel = await solid(1, 1);
  ridge = await solid(800, 600);
});

/** Answers each address with what the test set for it; an address it was not given is unreachable. */
const fetcherServing = (responses: Record<string, PublicBytesFetchResult>) => {
  const asked: Array<{ url: string; ifNoneMatch: string | null }> = [];
  const fetchImage: DocumentImageFetcher = async (url, options) => {
    asked.push({ url, ifNoneMatch: options.ifNoneMatch });
    return responses[url] ?? { kind: "failed", reason: "unreachable" };
  };
  return { fetchImage, asked };
};

const fetched = (bytes: Buffer, etag?: string): PublicBytesFetchResult =>
  ({ kind: "fetched", bytes, contentType: "image/png", url: "https://cdn.shop.example/x", ...(etag ? { etag } : {}) });

const setup = (options: {
  responses: Record<string, PublicBytesFetchResult>;
  document?: { revision: number; metadata?: Record<string, unknown>; sourceKind?: string; sourceFilename?: string; sourceMimeType?: string } | null;
  chunks?: Array<{ id: string; startOffset: number; endOffset: number }>;
  encodeImage?: DocumentImageEncoder;
}) => {
  const rows = new InMemoryDocumentImageRows();
  const storage = new InMemoryDocumentStorage();
  const metrics = new MetricsRegistry();
  const { fetchImage, asked } = fetcherServing(options.responses);
  const document = options.document === undefined ? { revision: 3, metadata: { sourceUrl: "https://shop.example/books/alpine" } } : options.document;
  const service = new DocumentImageCaptureService({
    images: rows,
    documents: { findByIdAndWorkspaceId: async () => (document ? { id: DOCUMENT_ID, ...document } : null) },
    chunks: {
      listSummariesForDocument: async () => (options.chunks ?? []).map((chunk, index) => ({
        ...chunk, chunkIndex: index, contentPreview: "", contentLength: chunk.endOffset - chunk.startOffset, dateFrom: null, dateTo: null,
      })),
    },
    storage,
    fetchImage,
    encodeImage: options.encodeImage ?? encodeDocumentImage,
    metrics,
  });
  const seed = (sourceUrl: string, role: "primary" | "inline", extra: Partial<Parameters<InMemoryDocumentImageRows["seed"]>[0]> = {}) =>
    rows.seed({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sourceUrl, role, ...extra });
  const captured = (outcome: string, source = "crawler_metadata") =>
    metrics.renderPrometheus().includes(`document_image_capture_total{outcome="${outcome}",source="${source}"}`)
      || metrics.renderPrometheus().includes(`document_image_capture_total{source="${source}",outcome="${outcome}"}`);
  return { service, rows, storage, metrics, asked, seed, captured };
};

/** Re-encodes nothing: every image comes out 800 by 600, its copies a few bytes, so hundreds capture quickly. */
const quickEncoder: DocumentImageEncoder = async () => ({
  kind: "encoded", width: 800, height: 600,
  renditions: [320, 640, 2048].map((slotWidth) => ({ slotWidth, width: slotWidth, height: (slotWidth * 3) / 4, webp: Buffer.from("webp") })),
});

/** The copies of a picture stored at every current width, as capture keeps them. */
const completeRenditions = (objectPath = "p") =>
  [320, 640, 2048].map((width) => ({ width, height: Math.round(width * 0.75), bucket: "b", objectPath: `${objectPath}-${width}`, generation: "1", sizeBytes: 10 }));

const times = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);

describe("DocumentImageCaptureService", () => {
  it("stores each named image as WebP at every rendition width and anchors an inline image to its chunk", async () => {
    const { service, rows, storage, seed, captured } = setup({
      responses: {
        "https://cdn.shop.example/cover.jpg": fetched(cover, '"cover-v1"'),
        "https://cdn.shop.example/ridge.png": fetched(ridge),
      },
      chunks: [{ id: "chunk-a", startOffset: 0, endOffset: 120 }, { id: "chunk-b", startOffset: 120, endOffset: 400 }],
    });
    const primary = seed("https://cdn.shop.example/cover.jpg", "primary", { position: 0 });
    const inline = seed("https://cdn.shop.example/ridge.png", "inline", { position: 1, textOffset: 180 });

    await expect(service.capture(job(), { lastAttempt: false })).resolves.toBe("completed");

    expect(rows.rows.get(primary.id)).toMatchObject({ status: "stored", width: 1200, height: 900, sourceEtag: '"cover-v1"', chunkId: null });
    expect(rows.rows.get(primary.id)?.renditions.map((rendition) => [rendition.width, rendition.height])).toEqual([[320, 240], [640, 480], [2048, 900]]);
    expect(rows.rows.get(inline.id)).toMatchObject({ status: "stored", chunkId: "chunk-b", width: 800, height: 600 });
    expect([...storage.objects.keys()].sort()).toEqual([
      `workspaces/${WORKSPACE_ID}/documents/document-image-${primary.id}-w320`,
      `workspaces/${WORKSPACE_ID}/documents/document-image-${primary.id}-w640`,
      `workspaces/${WORKSPACE_ID}/documents/document-image-${primary.id}-w2048`,
      `workspaces/${WORKSPACE_ID}/documents/document-image-${inline.id}-w320`,
      `workspaces/${WORKSPACE_ID}/documents/document-image-${inline.id}-w640`,
      `workspaces/${WORKSPACE_ID}/documents/document-image-${inline.id}-w2048`,
    ].sort());
    const stored = storage.objects.get(`workspaces/${WORKSPACE_ID}/documents/document-image-${primary.id}-w640`);
    expect((await sharp(stored?.buffer).metadata()).format).toBe("webp");
    expect(captured("stored")).toBe(true);
    expect(captured("stored", "crawler_inline")).toBe(true);
  });

  it("skips what it will not keep, leaves what may work next time pending, and never fails the job", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"></svg>');
    const truncatedPng = Buffer.concat([ridge.subarray(0, 64), Buffer.alloc(64)]);
    const { service, rows, storage, seed, captured } = setup({
      responses: {
        "https://cdn.shop.example/pixel.png": fetched(pixel),
        "https://cdn.shop.example/logo.svg-as-png": fetched(svg),
        "https://cdn.shop.example/broken.png": fetched(truncatedPng),
        "https://cdn.shop.example/huge.jpg": { kind: "failed", reason: "too_large" },
        "https://intranet.shop.example/a.jpg": { kind: "failed", reason: "blocked" },
        "https://cdn.shop.example/slow.jpg": { kind: "failed", reason: "timeout" },
      },
    });
    const ids = Object.fromEntries([
      "https://cdn.shop.example/pixel.png",
      "https://cdn.shop.example/logo.svg-as-png",
      "https://cdn.shop.example/broken.png",
      "https://cdn.shop.example/huge.jpg",
      "https://intranet.shop.example/a.jpg",
      "https://cdn.shop.example/slow.jpg",
    ].map((url, position) => [url, seed(url, "primary", { position }).id]));

    await expect(service.capture(job(), { lastAttempt: false })).resolves.toBe("completed");

    const statusOf = (url: string) => rows.rows.get(ids[url] ?? "")?.status;
    expect(statusOf("https://cdn.shop.example/pixel.png")).toBe("skipped");
    expect(statusOf("https://cdn.shop.example/logo.svg-as-png")).toBe("skipped");
    expect(statusOf("https://cdn.shop.example/broken.png")).toBe("skipped");
    expect(statusOf("https://cdn.shop.example/huge.jpg")).toBe("skipped");
    expect(statusOf("https://intranet.shop.example/a.jpg")).toBe("skipped");
    expect(statusOf("https://cdn.shop.example/slow.jpg")).toBe("pending");
    expect(storage.objects.size).toBe(0);
    for (const outcome of ["too_small", "unsupported_type", "decode_error", "too_large", "blocked_address", "timeout"]) {
      expect(captured(outcome), outcome).toBe(true);
    }
  });

  it("reuses a stored image whose source answers that it has not changed, moving only its anchor", async () => {
    const { service, rows, storage, asked, seed, captured } = setup({
      responses: { "https://cdn.shop.example/ridge.png": { kind: "not_modified", url: "https://cdn.shop.example/ridge.png" } },
      chunks: [{ id: "chunk-new", startOffset: 0, endOffset: 500 }],
    });
    const stored = seed("https://cdn.shop.example/ridge.png", "inline", {
      status: "stored", sourceEtag: '"r1"', sha256: "sha-ridge", textOffset: 40, chunkId: "chunk-old", width: 800, height: 600,
      renditions: completeRenditions(),
    });

    await service.capture(job(), { lastAttempt: false });

    expect(asked).toEqual([{ url: "https://cdn.shop.example/ridge.png", ifNoneMatch: '"r1"' }]);
    expect(rows.rows.get(stored.id)).toMatchObject({ status: "stored", chunkId: "chunk-new", sha256: "sha-ridge" });
    expect(storage.objects.size).toBe(0);
    expect(captured("reused", "crawler_inline")).toBe(true);
  });

  it("reuses a stored image whose bytes are the same when the source sends no entity tag", async () => {
    const { createHash } = await import("node:crypto");
    const { service, storage, seed, captured } = setup({ responses: { "https://cdn.shop.example/cover.jpg": fetched(cover) } });
    seed("https://cdn.shop.example/cover.jpg", "primary", {
      status: "stored", sha256: createHash("sha256").update(cover).digest("hex"), width: 1200, height: 900,
      renditions: completeRenditions(),
    });

    await service.capture(job(), { lastAttempt: false });

    expect(storage.objects.size).toBe(0);
    expect(captured("reused")).toBe(true);
  });

  describe("a picture stored before the full-size width existed", () => {
    const narrow = [{ width: 320, height: 240, bucket: "b", objectPath: "old-320", generation: "1", sizeBytes: 10 }, { width: 640, height: 480, bucket: "b", objectPath: "old-640", generation: "1", sizeBytes: 10 }];
    const shaOf = async (bytes: Buffer) => (await import("node:crypto")).createHash("sha256").update(bytes).digest("hex");

    it("gets only its missing width, fetched without the conditional header, and its copies are never rewritten", async () => {
      const encoded: number[][] = [];
      const { service, rows, storage, asked, seed, captured } = setup({
        responses: { "https://cdn.shop.example/cover.jpg": fetched(cover, '"c1"') },
        encodeImage: async (bytes, options) => {
          encoded.push([...(options.widths ?? [])]);
          return encodeDocumentImage(bytes, options);
        },
      });
      const stored = seed("https://cdn.shop.example/cover.jpg", "primary", {
        status: "stored", sourceEtag: '"c1"', sha256: await shaOf(cover), width: 1200, height: 900, renditions: narrow,
      });

      await service.capture(job(), { lastAttempt: false });

      expect(asked).toEqual([{ url: "https://cdn.shop.example/cover.jpg", ifNoneMatch: null }]);
      expect(encoded).toEqual([[2048]]);
      const after = rows.rows.get(stored.id)?.renditions ?? [];
      expect(after.map((rendition) => rendition.width)).toEqual([320, 640, 2048]);
      expect(after.slice(0, 2)).toEqual(narrow);
      expect([...storage.objects.keys()]).toHaveLength(1);
      expect([...storage.objects.keys()][0]).toContain(`document-image-${stored.id}-w2048`);
      expect(captured("stored")).toBe(true);
    });

    it("is encoded in full when its bytes changed", async () => {
      const { service, rows, storage, seed } = setup({ responses: { "https://cdn.shop.example/cover.jpg": fetched(cover) } });
      const stored = seed("https://cdn.shop.example/cover.jpg", "primary", { status: "stored", sha256: "other", width: 1200, height: 900, renditions: narrow });

      await service.capture(job(), { lastAttempt: false });

      expect(rows.rows.get(stored.id)?.renditions.map((rendition) => rendition.width)).toEqual([320, 640, 2048]);
      expect(storage.objects.size).toBe(3);
    });

    it("deletes a full-size copy stored under its own name once a changed picture is encoded in full", async () => {
      const { service, rows, storage, seed } = setup({ responses: { "https://cdn.shop.example/cover.jpg": fetched(cover) } });
      const tagged = { width: 2048, height: 900, bucket: "test-document-imports", objectPath: "tagged-2048", generation: "9", sizeBytes: 10 };
      storage.objects.set(tagged.objectPath, { buffer: Buffer.from("old"), generation: tagged.generation, sizeBytes: 10 });
      const stored = seed("https://cdn.shop.example/cover.jpg", "primary", { status: "stored", sha256: "other", width: 1200, height: 900, renditions: [...narrow, tagged] });

      await service.capture(job(), { lastAttempt: false });

      expect(rows.rows.get(stored.id)?.renditions.map((rendition) => rendition.objectPath)).not.toContain(tagged.objectPath);
      expect(storage.objects.has(tagged.objectPath)).toBe(false);
      expect(storage.objects.size).toBe(3);
    });

    it("keeps its copies when its source cannot be read this run", async () => {
      const { service, rows, seed, captured } = setup({ responses: {} });
      const stored = seed("https://cdn.shop.example/cover.jpg", "primary", { status: "stored", sha256: "x", width: 1200, height: 900, renditions: narrow });

      await service.capture(job(), { lastAttempt: false });

      expect(rows.rows.get(stored.id)).toMatchObject({ status: "stored", renditions: narrow });
      expect(captured("unreachable")).toBe(true);
    });

    it("deletes the copy it wrote when another run added that width first, and keeps the other's", async () => {
      const holder: { rows: InMemoryDocumentImageRows | null; imageId: string } = { rows: null, imageId: "" };
      const other = { width: 2048, height: 900, bucket: "b", objectPath: "other-run-2048", generation: "7", sizeBytes: 10 };
      const { service, rows, storage, seed } = setup({
        responses: { "https://cdn.shop.example/cover.jpg": fetched(cover) },
        encodeImage: async (bytes, options) => {
          const result = await encodeDocumentImage(bytes, options);
          // The other run lands its copy while this one is still encoding.
          const row = holder.rows?.rows.get(holder.imageId);
          if (row) row.renditions = [...row.renditions, other];
          return result;
        },
      });
      holder.rows = rows;
      const stored = seed("https://cdn.shop.example/cover.jpg", "primary", { status: "stored", sha256: await shaOf(cover), width: 1200, height: 900, renditions: narrow });
      holder.imageId = stored.id;

      await service.capture(job(), { lastAttempt: false });

      expect(rows.rows.get(stored.id)?.renditions.map((rendition) => rendition.objectPath)).toEqual(["old-320", "old-640", "other-run-2048"]);
      expect(storage.objects.size).toBe(0);
    });

    it("is kept as it is when an uploaded file's read holds no bytes for it", async () => {
      const rows = new InMemoryDocumentImageRows();
      const storage = new InMemoryDocumentStorage();
      const service = new DocumentImageCaptureService({
        images: rows,
        documents: { findByIdAndWorkspaceId: async () => ({ id: DOCUMENT_ID, revision: 3, sourceKind: "uploaded_file", sourceFilename: "field-guide.pdf", sourceMimeType: "application/pdf" }) },
        chunks: { listSummariesForDocument: async () => [] },
        storage,
        fetchImage: async () => ({ kind: "failed", reason: "unreachable" }),
        encodeImage: encodeDocumentImage,
        uploadedFiles: { record: async () => ({ source: "pdf", embedded: new Map(), listed: new Set(["embedded:abc"]) }) },
      });
      const stored = rows.seed({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sourceUrl: "embedded:abc", role: "inline", status: "stored", sha256: "x", width: 800, height: 600, renditions: narrow });

      await service.capture(job(), { lastAttempt: false });

      expect(rows.rows.get(stored.id)?.renditions).toEqual(narrow);
    });
  });

  it("keeps at most fifty images per document, in document order, without fetching the rest, and lists those as over the limit", async () => {
    const urls = Array.from({ length: 52 }, (_value, index) => `https://cdn.shop.example/g${index}.png`);
    const { service, rows, asked, seed, captured } = setup({
      responses: Object.fromEntries(urls.map((url) => [url, fetched(ridge)])), encodeImage: quickEncoder,
    });
    urls.forEach((url, position) => seed(url, "inline", { position, textOffset: 0 }));

    await expect(service.capture(job(), { lastAttempt: false })).resolves.toBe("completed");

    expect(rows.forDocument(DOCUMENT_ID).filter((row) => row.status === "stored")).toHaveLength(50);
    expect(rows.byUrl(urls[50] ?? "")?.status).toBe("pending");
    expect(asked.map((entry) => entry.url)).toEqual(urls.slice(0, 50));
    const listed = await rows.listForDocument({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sharedDocumentCountLimit: 6 });
    expect(listed.map((image) => image.status)).toEqual([...times(50, "stored"), "over_limit", "over_limit"]);
    expect(captured("over_limit", "crawler_inline")).toBe(true);
  });

  it("lists as pending, and fetches, the pictures past the fiftieth while the ones before them still wait", async () => {
    const urls = Array.from({ length: 52 }, (_value, index) => `https://cdn.shop.example/m${index + 1}.png`);
    const responses: Record<string, PublicBytesFetchResult> = Object.fromEntries(urls.map((url, index) => [url,
      index < 2 ? { kind: "failed", reason: "timeout" } : index < 7 ? { kind: "not_modified", url } : fetched(ridge)]));
    const { service, rows, seed } = setup({ responses, encodeImage: quickEncoder });
    urls.forEach((url, position) => seed(url, "inline", position >= 2 && position < 7
      ? { position, status: "stored", sourceEtag: '"m"', sha256: `sha-${position}`, width: 800, height: 600, renditions: completeRenditions(`p${position}`) }
      : { position }));
    const listed = async () => (await rows.listForDocument({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sharedDocumentCountLimit: 6 }))
      .map((image) => image.status);

    expect(await listed()).not.toContain("over_limit");

    await service.capture(job(), { lastAttempt: false });

    expect(await listed()).toEqual(["pending", "pending", ...times(50, "stored")]);
  });

  it("leaves a page's picture that timed out pending for the next sync, even on the job's last attempt", async () => {
    const { service, rows, seed } = setup({ responses: { "https://cdn.shop.example/slow.jpg": { kind: "failed", reason: "timeout" } } });
    const slow = seed("https://cdn.shop.example/slow.jpg", "primary");

    await expect(service.capture(job(), { lastAttempt: false })).resolves.toBe("completed");
    await expect(service.capture(job({ attemptCount: 3 }), { lastAttempt: true })).resolves.toBe("completed");

    expect(rows.rows.get(slow.id)?.status).toBe("pending");
  });

  it("fetches a page's picture that timed out again on the page's next sync", async () => {
    const url = "https://cdn.shop.example/slow.jpg";
    const responses: Record<string, PublicBytesFetchResult> = { [url]: { kind: "failed", reason: "timeout" } };
    const { service, rows, seed, asked } = setup({ responses });
    const slow = seed(url, "primary");

    await service.capture(job(), { lastAttempt: false });
    expect(rows.rows.get(slow.id)?.status).toBe("pending");

    await rows.recordCandidates({
      workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID,
      images: [{ sourceUrl: url, role: "primary", alt: "", caption: null, position: 0, textOffset: null, pageNumber: null }],
    });
    responses[url] = fetched(ridge);
    await service.capture(job(), { lastAttempt: false });
    expect(asked).toHaveLength(2);
    expect(rows.rows.get(slow.id)?.status).toBe("stored");
  });

  describe("settling a failed capture job", () => {
    const upload = { revision: 3, sourceKind: "uploaded_file", sourceFilename: "field-guide.pdf", sourceMimeType: "application/pdf" };

    it("skips an upload's pending pictures, counted out of attempts, leaving stored and skipped ones and a newer revision alone", async () => {
      const { service, rows, seed, captured } = setup({ responses: {}, document: upload });
      const pending = seed("embedded:a", "inline", { position: 0 });
      const stored = seed("embedded:b", "inline", { position: 1, status: "stored", width: 800, height: 600, sha256: "x", renditions: [{ bucket: "b", objectPath: "p", generation: null, width: 320, height: 240, sizeBytes: 10 }] });
      const refused = seed("embedded:c", "inline", { position: 2, status: "skipped" });

      await service.settleAfterFailure(job({ documentRevision: 9 }));
      expect(rows.rows.get(pending.id)?.status).toBe("pending");
      await service.settleAfterFailure(job({ attemptCount: 3 }));

      expect(rows.rows.get(pending.id)?.status).toBe("skipped");
      expect(rows.rows.get(stored.id)?.status).toBe("stored");
      expect(rows.rows.get(refused.id)?.status).toBe("skipped");
      expect(captured("out_of_attempts", "pdf")).toBe(true);
    });

    it("leaves a page's pending pictures pending for its next sync", async () => {
      const { service, rows, seed } = setup({ responses: {} });
      const pending = seed("https://cdn.shop.example/a.jpg", "primary");

      await service.settleAfterFailure(job({ attemptCount: 3 }));

      expect(rows.rows.get(pending.id)?.status).toBe("pending");
    });

    it("never touches a picture the live run stored between the read and the settle, nor deletes its copies", async () => {
      const { service, rows, storage, seed } = setup({ responses: {}, document: upload });
      const racing = seed("embedded:a", "inline", { position: 0 });
      const copy = await storage.upload({ workspaceId: WORKSPACE_ID, documentId: "copy", folder: "documents", filename: "image.webp", mimeType: "image/webp", buffer: Buffer.from("webp") });
      const read = rows.listForCapture.bind(rows);
      rows.listForCapture = async (input) => {
        const listed = await read(input);
        await rows.markStored({ id: racing.id, chunkId: null, width: 800, height: 600, sha256: "s", sourceEtag: null, renditions: [{ ...copy, generation: copy.generation ?? null, width: 320, height: 240 }] });
        return listed;
      };

      await service.settleAfterFailure(job({ attemptCount: 3 }));

      expect(rows.rows.get(racing.id)).toMatchObject({ status: "stored" });
      expect(rows.rows.get(racing.id)?.renditions).toHaveLength(1);
      expect(storage.objects.size).toBe(1);
    });
  });

  it("does nothing for a document that is gone or has moved to a newer revision", async () => {
    const gone = setup({ responses: {}, document: null });
    gone.seed("https://cdn.shop.example/cover.jpg", "primary");
    const moved = setup({ responses: {}, document: { revision: 4 } });
    moved.seed("https://cdn.shop.example/cover.jpg", "primary");

    await expect(gone.service.capture(job(), { lastAttempt: false })).resolves.toBe("deleted");
    await expect(moved.service.capture(job(), { lastAttempt: false })).resolves.toBe("stale");
    expect(gone.asked).toEqual([]);
    expect(moved.asked).toEqual([]);
  });

  it("labels a WordPress document's metadata picture as its featured image", async () => {
    const { service, seed, captured } = setup({
      responses: { "https://cdn.shop.example/cover.jpg": fetched(cover) },
      document: { revision: 3, metadata: { source: "wordpress", sourceUrl: "https://shop.example/?p=7" } },
    });
    seed("https://cdn.shop.example/cover.jpg", "primary");

    await service.capture(job(), { lastAttempt: false });

    expect(captured("stored", "wordpress_featured")).toBe(true);
  });

  it("deletes the copies it wrote when the row went away while it worked", async () => {
    const { service, rows, storage, seed } = setup({ responses: { "https://cdn.shop.example/cover.jpg": fetched(cover) } });
    const row = seed("https://cdn.shop.example/cover.jpg", "primary");
    const markStored = rows.markStored.bind(rows);
    rows.markStored = async (input) => {
      rows.rows.delete(row.id);
      return markStored(input);
    };

    await service.capture(job(), { lastAttempt: false });

    expect(storage.objects.size).toBe(0);
  });

  it("sweeps released images: their copies first, then their rows", async () => {
    const { service, rows, storage } = setup({ responses: {} });
    const copy = await storage.upload({ workspaceId: WORKSPACE_ID, documentId: "document-image-gone-w640", filename: "image.webp", mimeType: "image/webp", buffer: Buffer.from("x") });
    const released = rows.seed({
      workspaceId: WORKSPACE_ID, documentId: null, sourceUrl: "https://cdn.shop.example/gone.jpg", role: "primary", status: "stored",
      renditions: [{ width: 640, height: 480, bucket: copy.bucket, objectPath: copy.objectPath, generation: copy.generation ?? null, sizeBytes: 1 }],
    });
    const live = rows.seed({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sourceUrl: "https://cdn.shop.example/live.jpg", role: "primary" });

    await service.sweepReleased();

    expect(storage.objects.has(copy.objectPath)).toBe(false);
    expect(rows.rows.has(released.id)).toBe(false);
    expect(rows.rows.has(live.id)).toBe(true);
  });

  it("keeps a released image whose copies did not all go, at the back of the queue, so the next sweep tries again", async () => {
    const { service, rows, storage } = setup({ responses: {} });
    const releasedWith = async (name: string) => {
      const copy = await storage.upload({ workspaceId: WORKSPACE_ID, documentId: `document-image-${name}-w640`, filename: "image.webp", mimeType: "image/webp", buffer: Buffer.from("x") });
      const row = rows.seed({
        workspaceId: WORKSPACE_ID, documentId: null, sourceUrl: `https://cdn.shop.example/${name}.jpg`, role: "primary", status: "stored",
        renditions: [{ width: 640, height: 480, bucket: copy.bucket, objectPath: copy.objectPath, generation: copy.generation ?? null, sizeBytes: 1 }],
      });
      return { row, copy };
    };
    const stuck = await releasedWith("stuck");
    const gone = await releasedWith("gone");
    storage.deleteFailures.add(stuck.copy.objectPath);

    await service.sweepReleased();

    expect(rows.rows.has(gone.row.id)).toBe(false);
    expect(rows.rows.get(stuck.row.id)?.renditions.map((rendition) => rendition.objectPath)).toEqual([stuck.copy.objectPath]);
    expect((await rows.listReleased(10)).map((image) => image.id)).toEqual([stuck.row.id]);

    storage.deleteFailures.clear();
    await service.sweepReleased();

    expect(rows.rows.has(stuck.row.id)).toBe(false);
    expect(storage.objects.has(stuck.copy.objectPath)).toBe(false);
  });

  it("deletes the copies it wrote when the document released the image while it worked", async () => {
    const { service, rows, storage, seed } = setup({ responses: { "https://cdn.shop.example/cover.jpg": fetched(cover) } });
    const row = seed("https://cdn.shop.example/cover.jpg", "primary");
    const markStored = rows.markStored.bind(rows);
    rows.markStored = async (input) => {
      row.documentId = null;
      return markStored(input);
    };

    await service.capture(job(), { lastAttempt: false });

    expect(storage.objects.size).toBe(0);
    expect(rows.rows.get(row.id)).toMatchObject({ status: "pending", renditions: [], documentId: null });
  });
});
