import { describe, expect, it, vi } from "vitest";

import { MAX_STORED_IMAGES_PER_DOCUMENT, type UploadCaptureCandidate } from "../../../src/modules/documents/contracts/index.js";
import { DocumentImageCaptureQueue } from "../../../src/modules/documents/services/documentImageCaptureQueue.js";
import { InMemoryDocumentProcessingJobRepository, InMemoryDocumentRepository } from "../../support/fakes.js";
import { InMemoryDocumentImageRows } from "../../support/inMemoryDocumentImageRows.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const DOCUMENT_ID = "22222222-2222-4222-8222-222222222222";

const placed = (sourceUrl: string, position: number, role: "primary" | "inline" = "primary", textOffset: number | null = null) =>
  ({ sourceUrl, role, alt: "", caption: null, position, textOffset });

const setup = (candidates: UploadCaptureCandidate[] | Error = []) => {
  const rows = new InMemoryDocumentImageRows();
  const jobs = new InMemoryDocumentProcessingJobRepository(new InMemoryDocumentRepository());
  const dispatcher = { dispatch: vi.fn().mockResolvedValue(undefined), dispatchMany: vi.fn().mockResolvedValue(undefined) };
  const logger = { warn: vi.fn(), info: vi.fn() };
  const uploads = {
    listUploadCaptureCandidates: vi.fn(async (_input: { limit: number; afterDocumentId: string | null }) => {
      if (candidates instanceof Error) throw candidates;
      return candidates;
    }),
  };
  const queue = new DocumentImageCaptureQueue({ images: rows, jobs, dispatcher, logger, uploads });
  const captureJobs = () => [...jobs.items.values()].filter((job) => job.kind === "images");
  return { queue, rows, jobs, dispatcher, logger, uploads, captureJobs };
};

const OTHER_ID = "33333333-3333-4333-8333-333333333333";
const pdfUpload = (documentId: string, documentRevision = 2): UploadCaptureCandidate =>
  ({ documentId, workspaceId: WORKSPACE_ID, documentRevision, sourceFilename: "field-guide.pdf", sourceMimeType: "application/pdf" });
const fileKey = (index: number) => `embedded:${index.toString(16).padStart(64, "0")}`;
const times = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);

/** Gives a document rows of these statuses, in this order, under the addresses `sourceUrl` names. */
const seedRows = (rows: InMemoryDocumentImageRows, documentId: string, statuses: Array<"pending" | "stored" | "skipped">, sourceUrl = fileKey) => {
  for (const [position, status] of statuses.entries()) {
    rows.seed({ workspaceId: WORKSPACE_ID, documentId, sourceUrl: sourceUrl(position), role: "inline", position, status });
  }
};

describe("DocumentImageCaptureQueue: queueing capture again for uploads", () => {
  it("queues capture again for uploads with a picture capture would fetch, resetting a completed job's attempts", async () => {
    const { queue, rows, jobs, dispatcher, uploads, logger, captureJobs } = setup([pdfUpload(DOCUMENT_ID), pdfUpload(OTHER_ID, 1)]);
    seedRows(rows, DOCUMENT_ID, ["stored", "stored", "pending"]);
    seedRows(rows, OTHER_ID, ["pending"]);
    const finished = await jobs.ensureFollowUpJob({ kind: "images", documentId: DOCUMENT_ID, workspaceId: WORKSPACE_ID, documentRevision: 2 });
    finished.status = "completed";
    finished.attemptCount = 3;

    await expect(queue.requeueAwaitingUploads()).resolves.toBe(2);

    expect(uploads.listUploadCaptureCandidates).toHaveBeenCalledWith({ limit: 20, afterDocumentId: null });
    expect(captureJobs().map((job) => [job.documentId, job.documentRevision, job.status, job.attemptCount])).toEqual([
      [DOCUMENT_ID, 2, "queued", 0],
      [OTHER_ID, 1, "queued", 0],
    ]);
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith({ requeuedDocumentIds: [DOCUMENT_ID, OTHER_ID], requeuedCount: 2 }, expect.any(String));
  });

  it("never queues an upload whose pending pictures are past the limit, behind skipped ones and the five hundred stored", async () => {
    const { queue, rows, dispatcher, captureJobs } = setup([pdfUpload(DOCUMENT_ID)]);
    seedRows(rows, DOCUMENT_ID, ["skipped", "skipped", ...times(MAX_STORED_IMAGES_PER_DOCUMENT, "stored" as const), "pending", "pending"]);

    await expect(queue.requeueAwaitingUploads()).resolves.toBe(0);
    await expect(queue.requeueAwaitingUploads()).resolves.toBe(0);

    expect(captureJobs()).toEqual([]);
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
  });

  it("queues an upload once, and not again after its capture settles its pictures", async () => {
    const { queue, rows, dispatcher, captureJobs } = setup([pdfUpload(DOCUMENT_ID)]);
    seedRows(rows, DOCUMENT_ID, ["stored", "pending", "pending"]);

    await expect(queue.requeueAwaitingUploads()).resolves.toBe(1);
    // The capture it queued stores one picture and, on its last attempt, skips the other.
    const [row1, row2] = rows.forDocument(DOCUMENT_ID).slice(1);
    row1.status = "stored";
    row2.status = "skipped";
    captureJobs()[0].status = "completed";

    await expect(queue.requeueAwaitingUploads()).resolves.toBe(0);
    await expect(queue.requeueAwaitingUploads()).resolves.toBe(0);

    expect(dispatcher.dispatch).toHaveBeenCalledTimes(1);
    expect(captureJobs().map((job) => job.status)).toEqual(["completed"]);
  });

  it("queues a Markdown upload whose linked picture within the twenty-four it keeps is pending, and none past them", async () => {
    const linked = (position: number) => `https://cdn.shop.example/meadow-${position}.jpg`;
    const markdown = (documentId: string): UploadCaptureCandidate =>
      ({ documentId, workspaceId: WORKSPACE_ID, documentRevision: 2, sourceFilename: "guide.md", sourceMimeType: "text/markdown" });
    const { queue, rows, captureJobs } = setup([markdown(DOCUMENT_ID), markdown(OTHER_ID)]);
    seedRows(rows, DOCUMENT_ID, ["stored", "pending"], linked);
    seedRows(rows, OTHER_ID, [...times(24, "stored" as const), "pending"], linked);

    await expect(queue.requeueAwaitingUploads()).resolves.toBe(1);

    expect(captureJobs().map((job) => job.documentId)).toEqual([DOCUMENT_ID]);
  });

  it("never queues an upload of a type whose pictures capture does not read from the file", async () => {
    const { queue, rows, captureJobs } = setup([{ ...pdfUpload(DOCUMENT_ID), sourceFilename: "notes.txt", sourceMimeType: "text/plain" }]);
    seedRows(rows, DOCUMENT_ID, ["pending"], (position) => `https://cdn.shop.example/meadow-${position}.jpg`);

    await expect(queue.requeueAwaitingUploads()).resolves.toBe(0);

    expect(captureJobs()).toEqual([]);
  });

  it("goes on after the candidates one sweep examined, and starts over once a sweep reaches the end", async () => {
    const many = Array.from({ length: 20 }, (_value, index) => pdfUpload(`44444444-4444-4444-8444-${index.toString().padStart(12, "0")}`));
    const { queue, uploads } = setup(many);

    await queue.requeueAwaitingUploads();
    uploads.listUploadCaptureCandidates.mockResolvedValueOnce(many.slice(0, 3));
    await queue.requeueAwaitingUploads();
    await queue.requeueAwaitingUploads();

    expect(uploads.listUploadCaptureCandidates.mock.calls.map(([input]) => input.afterDocumentId)).toEqual([null, many[19].documentId, null]);
  });

  it("queues nothing and never throws when finding the uploads fails", async () => {
    const { queue, logger, captureJobs } = setup(new Error("database unavailable"));

    await expect(queue.requeueAwaitingUploads()).resolves.toBe(0);

    expect(captureJobs()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe("DocumentImageCaptureQueue", () => {
  it("records a new revision's images and leaves capture to the vectorize job that publishes it", async () => {
    const { queue, rows, captureJobs } = setup();

    await queue.recordCandidates({
      workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 2, published: false,
      images: [placed("https://cdn.shop.example/cover.jpg", 0), placed("https://cdn.shop.example/ridge.jpg", 1, "inline", 40)],
    });

    expect(rows.forDocument(DOCUMENT_ID).map((row) => [row.sourceUrl, row.status])).toEqual([
      ["https://cdn.shop.example/cover.jpg", "pending"],
      ["https://cdn.shop.example/ridge.jpg", "pending"],
    ]);
    expect(captureJobs()).toEqual([]);
  });

  it("queues capture at once when an unchanged page names a new image, and not once its image is kept", async () => {
    const { queue, rows, dispatcher, captureJobs } = setup();
    const images = [placed("https://cdn.shop.example/cover.jpg", 0)];

    await queue.recordCandidates({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 2, published: true, images });
    const [first] = captureJobs();
    first.status = "completed";
    rows.byUrl("https://cdn.shop.example/cover.jpg")!.status = "stored";
    await queue.recordCandidates({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 2, published: true, images });

    expect(captureJobs()).toHaveLength(1);
    expect(captureJobs()[0]).toMatchObject({ documentRevision: 2, status: "completed" });
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(1);
  });

  it("queues capture again on an unchanged page while an image it keeps is still pending", async () => {
    const { queue, dispatcher, captureJobs } = setup();
    const images = [placed("https://cdn.shop.example/cover.jpg", 0)];

    // Recorded, then left pending: a timeout, a busy codec, the job's budget, or rows written after the job ran.
    await queue.recordCandidates({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 2, published: false, images });
    await queue.recordCandidates({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 2, published: true, images });

    expect(captureJobs()).toHaveLength(1);
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(1);
  });

  it("leaves pending an image past the per-document limit, and a skipped one, without queueing capture for them", async () => {
    const { queue, rows, captureJobs } = setup();
    const images = Array.from({ length: MAX_STORED_IMAGES_PER_DOCUMENT + 2 }, (_value, index) => placed(`https://cdn.shop.example/g${index}.jpg`, index));
    await queue.recordCandidates({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 2, published: false, images });
    for (const row of rows.forDocument(DOCUMENT_ID).slice(0, MAX_STORED_IMAGES_PER_DOCUMENT)) row.status = "stored";
    rows.byUrl(`https://cdn.shop.example/g${MAX_STORED_IMAGES_PER_DOCUMENT}.jpg`)!.status = "skipped";

    await queue.recordCandidates({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 2, published: true, images });

    expect(captureJobs()).toEqual([]);
  });

  it("releases an image the content no longer names", async () => {
    const { queue, rows } = setup();
    await queue.recordCandidates({
      workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 1, published: false,
      images: [placed("https://cdn.shop.example/cover.jpg", 0), placed("https://cdn.shop.example/old.jpg", 1, "inline", 10)],
    });

    await queue.recordCandidates({
      workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 2, published: false,
      images: [placed("https://cdn.shop.example/cover.jpg", 0)],
    });

    expect(rows.forDocument(DOCUMENT_ID).map((row) => row.sourceUrl)).toEqual(["https://cdn.shop.example/cover.jpg"]);
    expect(rows.byUrl("https://cdn.shop.example/old.jpg")?.documentId).toBeNull();
  });

  it("queues capture after a revision is published when the document names any image, and queues a finished one again", async () => {
    const { queue, rows, jobs, dispatcher, captureJobs } = setup();
    rows.seed({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sourceUrl: "https://cdn.shop.example/cover.jpg", role: "primary" });
    // The vectorize job that published the revision, as the worker hands it over.
    const revision = await jobs.enqueue({ documentId: DOCUMENT_ID, workspaceId: WORKSPACE_ID, documentRevision: 4 });
    revision.status = "completed";

    await queue.afterRevisionPublished(revision);
    captureJobs()[0].status = "completed";
    await queue.afterRevisionPublished(revision);
    await queue.afterRevisionPublished({ ...revision, documentId: "33333333-3333-4333-8333-333333333333" });

    expect(captureJobs()).toHaveLength(1);
    expect(captureJobs()[0]).toMatchObject({ kind: "images", documentRevision: 4, status: "queued" });
    expect(dispatcher.dispatch).toHaveBeenCalledTimes(2);
  });

  it("queues capture after an upload whose type carries pictures is published, before any image is recorded", async () => {
    const uploads: Record<string, { sourceKind: string; sourceFilename: string; sourceMimeType: string | null }> = {
      "33333333-3333-4333-8333-333333333331": { sourceKind: "uploaded_file", sourceFilename: "guide.docx", sourceMimeType: null },
      "33333333-3333-4333-8333-333333333332": { sourceKind: "uploaded_file", sourceFilename: "flowers.pdf", sourceMimeType: "application/pdf" },
      "33333333-3333-4333-8333-333333333333": { sourceKind: "uploaded_file", sourceFilename: "notes.md", sourceMimeType: "text/markdown" },
      "33333333-3333-4333-8333-333333333334": { sourceKind: "uploaded_file", sourceFilename: "notes.txt", sourceMimeType: "text/plain" },
      "33333333-3333-4333-8333-333333333335": { sourceKind: "inline_text", sourceFilename: "page.md", sourceMimeType: null },
    };
    const rows = new InMemoryDocumentImageRows();
    const jobs = new InMemoryDocumentProcessingJobRepository(new InMemoryDocumentRepository());
    const dispatcher = { dispatch: vi.fn().mockResolvedValue(undefined), dispatchMany: vi.fn().mockResolvedValue(undefined) };
    const queue = new DocumentImageCaptureQueue({
      images: rows, jobs, dispatcher,
      documents: { listSummariesByIdsAndWorkspaceId: async (_workspaceId, documentIds) => documentIds.flatMap((id) => uploads[id] ?? []) },
    });

    for (const documentId of Object.keys(uploads)) {
      await queue.afterRevisionPublished({ documentId, workspaceId: WORKSPACE_ID, documentRevision: 1 });
    }

    expect([...jobs.items.values()].filter((job) => job.kind === "images").map((job) => uploads[job.documentId]?.sourceFilename).sort())
      .toEqual(["flowers.pdf", "guide.docx", "notes.md"]);
  });

  it("gives an upload's skipped pictures a fresh chance with each new revision, and tries a page's skipped ones again only when the page syncs", async () => {
    const uploadId = "33333333-3333-4333-8333-333333333336";
    const summaries: Record<string, { sourceKind: string; sourceFilename: string; sourceMimeType: string | null }> = {
      [uploadId]: { sourceKind: "uploaded_file", sourceFilename: "meadows.pdf", sourceMimeType: "application/pdf" },
      [DOCUMENT_ID]: { sourceKind: "website", sourceFilename: "alpine.html", sourceMimeType: "text/html" },
    };
    const rows = new InMemoryDocumentImageRows();
    const jobs = new InMemoryDocumentProcessingJobRepository(new InMemoryDocumentRepository());
    const dispatcher = { dispatch: vi.fn().mockResolvedValue(undefined), dispatchMany: vi.fn().mockResolvedValue(undefined) };
    const queue = new DocumentImageCaptureQueue({
      images: rows, jobs, dispatcher,
      documents: { listSummariesByIdsAndWorkspaceId: async (_workspaceId, documentIds) => documentIds.flatMap((id) => summaries[id] ?? []) },
    });
    const uploaded = rows.seed({ workspaceId: WORKSPACE_ID, documentId: uploadId, sourceUrl: `embedded:${"b".repeat(64)}`, role: "inline", status: "skipped" });
    const kept = rows.seed({ workspaceId: WORKSPACE_ID, documentId: uploadId, sourceUrl: `embedded:${"c".repeat(64)}`, role: "inline", status: "stored" });
    const crawled = rows.seed({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sourceUrl: "https://cdn.shop.example/pixel.gif", role: "inline", status: "skipped" });

    await queue.afterRevisionPublished({ documentId: uploadId, workspaceId: WORKSPACE_ID, documentRevision: 2 });
    await queue.afterRevisionPublished({ documentId: DOCUMENT_ID, workspaceId: WORKSPACE_ID, documentRevision: 2 });

    expect(rows.rows.get(uploaded.id)?.status).toBe("pending");
    expect(rows.rows.get(kept.id)?.status).toBe("stored");
    expect(rows.rows.get(crawled.id)?.status).toBe("skipped");
    expect([...jobs.items.values()].filter((job) => job.kind === "images")).toHaveLength(2);

    await queue.recordCandidates({
      workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 2, published: true,
      images: [placed("https://cdn.shop.example/pixel.gif", 0, "inline", 3)],
    });
    expect(rows.rows.get(crawled.id)?.status).toBe("pending");
  });

  it("never fails the caller when recording or queueing does", async () => {
    const { queue, rows, dispatcher, logger } = setup();
    rows.recordCandidates = () => Promise.reject(new Error("database unavailable"));
    dispatcher.dispatch.mockRejectedValue(new Error("queue unavailable"));
    rows.seed({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, sourceUrl: "https://cdn.shop.example/cover.jpg", role: "primary" });

    await expect(queue.recordCandidates({ workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, revision: 1, published: true, images: [] })).resolves.toBeUndefined();
    await expect(queue.afterRevisionPublished({ documentId: DOCUMENT_ID, workspaceId: WORKSPACE_ID, documentRevision: 1 })).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});
