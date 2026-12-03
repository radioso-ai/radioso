import { randomUUID } from "node:crypto";

import { extractDocumentImages } from "@radioso/document-parser";
import { createNoopWorkspaceInvalidationPublisher } from "@radioso/workspace-invalidation-contract";
import sharp from "sharp";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { createReplyBlocksComposition } from "../../src/app/composition/replyBlocks.js";
import { documentEventEraser, workspaceEventRecorder } from "../../src/app/composition/workspaceEventLog.js";
import { DocumentProcessingJobRepository, type DocumentProcessingJobRecord } from "../../src/db/repositories/documentProcessingJobRepository.js";
import { DocumentRepository } from "../../src/db/repositories/documentRepository.js";
import type { PreparedSession } from "../../src/modules/chat/services/chatSessionPreparer.js";
import {
  ChunkRepository,
  DocumentImageCaptureQueue,
  DocumentImageCaptureService,
  DocumentImageRepository,
  DocumentImportService,
  DocumentProcessingWorker,
  DocumentSourceContentService,
  encodeDocumentImage,
  NoopDocumentJobDispatcher,
  UploadedFileImages,
  type DocumentProcessingService,
} from "../../src/modules/documents/composition.js";
import { Database } from "../../src/shared/infra/database.js";
import { createLogger } from "../../src/shared/observability/logger.js";
import { buildDocx, buildPdf, flatRgb } from "../support/documentFileFixtures.js";
import { createAuditService, InMemoryDocumentStorage } from "../support/fakes.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const SECOND_PASSAGE = "Edelweiss grows on limestone ledges";

const solid = (width: number, height: number, format: "png" | "jpeg") =>
  sharp({ create: { width, height, channels: 3, background: { r: 90, g: 140, b: 200 } } })[format]().toBuffer();

describeIntegration("pictures embedded in an uploaded file, from the upload to an answer's offer (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const documents = new DocumentRepository(database.kysely, documentEventEraser);
  const jobs = new DocumentProcessingJobRepository(database.kysely, workspaceEventRecorder);
  const images = new DocumentImageRepository(database.kysely);
  const chunks = new ChunkRepository(database);
  const storage = new InMemoryDocumentStorage();
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const logger = createLogger("silent");
  const sourceContent = new DocumentSourceContentService(storage);

  /** Stands in for chunking and embedding: parses the uploaded file as the vectorize job does, then cuts its text at a passage. */
  const processingService = {
    process: vi.fn(async (job: DocumentProcessingJobRecord) => {
      const document = await documents.findByIdAndWorkspaceId(job.documentId, job.workspaceId);
      if (!document) return "deleted";
      const materialized = await sourceContent.materialize(document);
      await documents.updateDerivedContentForRevision({
        documentId: document.id, workspaceId: job.workspaceId, revision: job.documentRevision, ...materialized, pageReading: null,
      });
      const text = materialized.markdownContent;
      const cut = text.indexOf(SECOND_PASSAGE);
      await database.query("DELETE FROM chunks WHERE document_id = $1", [document.id]);
      for (const [index, [start, end]] of ([[0, cut], [cut, text.length]] as const).entries()) {
        await database.query(
          `INSERT INTO chunks (id, document_id, workspace_id, chunk_index, content, search_text, start_offset, end_offset)
           VALUES ($1, $2, $3, $4, $5, $5, $6, $7)`,
          [randomUUID(), document.id, job.workspaceId, index, text.slice(start, end), start, end],
        );
      }
      await documents.setStatusIfRevisionMatches({ documentId: document.id, workspaceId: job.workspaceId, revision: job.documentRevision, status: "ready", failureReason: null });
      return "completed";
    }),
  } as unknown as DocumentProcessingService;

  /** The width of the picture the codec is busy for in every attempt, when a test sets one. */
  let busyForWidth: number | null = null;
  /** The embedded bytes a read of the file holds at once, when a test sets a budget smaller than the job's. */
  let byteBudget: number | null = null;
  /** The bytes each read of a file held, in the order the reads ran. */
  const heldBytes: number[] = [];
  const dispatcher = new NoopDocumentJobDispatcher();
  const imports = new DocumentImportService(documents, createAuditService(), storage);
  const queue = new DocumentImageCaptureQueue({ images, jobs, dispatcher, documents, uploads: images, logger });
  const capture = new DocumentImageCaptureService({
    images,
    documents,
    chunks,
    storage,
    // An uploaded DOCX names no address: nothing is fetched.
    fetchImage: async () => ({ kind: "failed", reason: "blocked" }),
    encodeImage: async (bytes, options) => busyForWidth !== null && (await sharp(bytes).metadata()).width === busyForWidth
      ? { kind: "refused", reason: "busy" }
      : encodeDocumentImage(bytes, options),
    uploadedFiles: new UploadedFileImages({
      storage,
      images,
      logger,
      readImages: async (input) => {
        const read = await extractDocumentImages(byteBudget === null ? input : { ...input, limits: { ...input.limits, maxTotalBytes: byteBudget } });
        heldBytes.push(read.images.reduce((sum, image) => sum + (image.kind === "embedded" ? image.bytes?.length ?? 0 : 0), 0));
        return read;
      },
    }),
    logger,
  });
  const worker = new DocumentProcessingWorker(
    documents, jobs, processingService, createAuditService(), logger, 1_000, dispatcher, 300_000,
    undefined, undefined, undefined, undefined, undefined, undefined, createNoopWorkspaceInvalidationPublisher(),
    {
      capture: (job, attempt) => capture.capture(job, attempt),
      afterRevisionPublished: (job) => queue.afterRevisionPublished(job),
      sweepReleased: () => capture.sweepReleased(),
      requeueAwaitingUploads: () => queue.requeueAwaitingUploads(),
      settleAfterFailure: (failed) => capture.settleAfterFailure(failed),
    },
  );
  let guide: Buffer;

  beforeAll(async () => {
    guide = buildDocx({
      paragraphs: [
        { text: "The guide walks through every meadow above the tree line, season by season, with notes on where each flower grows." },
        { image: { media: "media/image1.png", descr: "Gentians on the ridge above the village" } },
        { text: "Figure 1: Gentians in June", styleId: "Caption" },
        { text: `${SECOND_PASSAGE} and opens late in the summer, long after the gentians.` },
        { image: { media: "media/image2.jpeg", descr: "Edelweiss on a ledge" } },
        { text: "An index of every species closes the guide, with the valley each one is found in." },
      ],
      media: { "media/image1.png": await solid(800, 600, "png"), "media/image2.jpeg": await solid(640, 960, "jpeg") },
      styles: [{ id: "Caption", name: "caption" }],
    });
    await database.query(`INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)`, [
      accountId, "Upload Images Co", `upload-images-${accountId}@example.com`, "hash",
    ]);
    await database.query(`INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)`, [
      workspaceId, accountId, "Upload Images WS", `route-${workspaceId}`,
    ]);
  });

  afterAll(async () => {
    await database.query("DELETE FROM document_processing_jobs WHERE workspace_id = $1", [workspaceId]).catch(() => undefined);
    await database.query("DELETE FROM documents WHERE workspace_id = $1", [workspaceId]).catch(() => undefined);
    await database.query("DELETE FROM document_images WHERE workspace_id = $1", [workspaceId]).catch(() => undefined);
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  /** Runs this workspace's queued jobs by id, as the task server would: the vectorize job, then the capture it queues. */
  const drainJobs = async (): Promise<void> => {
    for (let round = 0; round < 30; round += 1) {
      const queued = await database.query<{ id: string }>(
        "SELECT id FROM document_processing_jobs WHERE workspace_id = $1 AND status = 'queued' ORDER BY created_at",
        [workspaceId],
      );
      if (queued.length === 0) return;
      // Claimed a minute ahead: the database's clock, which stamps availability, may run ahead of this process's.
      for (const job of queued) await worker.runJobById(job.id, new Date(Date.now() + 60_000));
    }
  };

  it("stores a DOCX's pictures as inline images anchored to their chunks, and offers them to a grounded answer", async () => {
    const { documentId } = await imports.importDocument({ workspaceId, filename: "alpine-guide.docx", mimeType: DOCX, buffer: guide });
    await drainJobs();

    const rows = await images.listForCapture({ workspaceId, documentId });
    expect(rows.map((row) => [row.role, row.status])).toEqual([["inline", "stored"], ["inline", "stored"]]);
    expect(rows.every((row) => /^embedded:[0-9a-f]{64}$/.test(row.sourceUrl))).toBe(true);
    const chunkRows = await chunks.listSummariesForDocument({ documentId, workspaceId });
    expect(rows.map((row) => row.chunkId)).toEqual(chunkRows.map((chunk) => chunk.id));
    const listed = await images.listForDocument({ workspaceId, documentId, sharedDocumentCountLimit: 6 });
    expect(listed.map((image) => [image.alt, image.caption])).toEqual([
      ["Gentians on the ridge above the village", "Figure 1: Gentians in June"],
      ["Edelweiss on a ledge", null],
    ]);
    // The upload itself plus two WebP copies of each picture.
    expect(storage.objects.size).toBe(5);

    const { turnFactory } = createReplyBlocksComposition({
      env: { APP_BASE_URL: "https://agents.shop.example", CONNECTOR_PUBLIC_BASE_URL: undefined, PORT: 8080 },
      evidenceImages: images,
    });
    const offer = await turnFactory.forTurn({
      agent: { workspaceId, replyCardsEnabled: true },
      conversation: { id: randomUUID(), sourceChannel: "web" },
      replyBlocks: { item_list: { layouts: ["carousel", "grid"] } },
      retrieval: {
        contexts: chunkRows.map((chunk) => ({ documentId, chunkId: chunk.id, title: "Alpine Guide" })),
      },
    } as unknown as PreparedSession);

    expect(offer).not.toBeNull();
    expect(offer?.promptSection).toContain("[m1]");
    expect(offer?.promptSection).toContain("Figure 1: Gentians in June");
    expect(offer?.promptSection).toContain("Edelweiss on a ledge");
    expect(JSON.stringify(offer?.schemaExtension)).toContain("present");
  });

  /**
   * A field guide of one page per picture, each picture its own (a colour per page, a wider picture
   * every 64 pages once the colours come round again); the passage the chunks are cut at sits halfway.
   */
  const fieldGuide = (pictures: number, widthOf: (index: number) => number = (index) => 400 + Math.floor(index / 64)): Buffer => buildPdf(
    Array.from({ length: pictures }, (_unused, index) => ({
      text: index === Math.floor(pictures / 2) ? `${SECOND_PASSAGE} on page ${index + 1}.` : `Meadow ${index + 1} above the tree line, in flower by June.`,
      images: [{ width: widthOf(index), height: 300, data: flatRgb(widthOf(index), 300, 20 + index * 12), filter: "FlateDecode" as const }],
    })),
  );

  const jobOf = (documentId: string) => database.query<{ status: string; attempt_count: number }>(
    "SELECT status, attempt_count FROM document_processing_jobs WHERE document_id = $1 AND kind = 'images'",
    [documentId],
  );

  const times = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);

  it("keeps five hundred of a PDF's 502 pictures and lists the other two as over the limit, not pending", async () => {
    const { documentId } = await imports.importDocument({ workspaceId, filename: "field-guide.pdf", mimeType: "application/pdf", buffer: fieldGuide(502) });
    await drainJobs();

    const listed = await images.listForDocument({ workspaceId, documentId, sharedDocumentCountLimit: 6 });
    expect(listed.map((image) => image.status)).toEqual([...times(500, "stored"), "over_limit", "over_limit"]);
    expect(listed.every((image) => /^embedded:[0-9a-f]{64}$/.test(image.sourceUrl))).toBe(true);
    expect(await jobOf(documentId)).toEqual([{ status: "completed", attempt_count: 1 }]);
  }, 60_000);

  it("captures a PDF whose pictures pass the read's byte budget over runs that continue, holding at most the budget, without spending an attempt", async () => {
    const file = fieldGuide(10);
    const whole = await extractDocumentImages({ buffer: file, filename: "field-guide.pdf", mimeType: "application/pdf", limits: { minShortSidePx: 200 } });
    byteBudget = 3 * Math.max(...whole.images.map((image) => (image.kind === "embedded" ? image.bytes?.length ?? 0 : 0)));
    heldBytes.length = 0;
    try {
      const { documentId } = await imports.importDocument({ workspaceId, filename: "held-field-guide.pdf", mimeType: "application/pdf", buffer: file });
      await drainJobs();

      const listed = await images.listForDocument({ workspaceId, documentId, sharedDocumentCountLimit: 6 });
      expect(listed.map((image) => image.status)).toEqual(times(10, "stored"));
      expect(heldBytes.length).toBeGreaterThanOrEqual(4);
      expect(heldBytes.every((held) => held > 0 && held <= (byteBudget ?? 0))).toBe(true);
      expect(await jobOf(documentId)).toEqual([{ status: "completed", attempt_count: 1 }]);
    } finally {
      byteBudget = null;
    }
  });

  it("captures the pictures an upload captured under an earlier, lower limit left pending once a sweep finds it, and queues it no more once they are stored", async () => {
    const { documentId } = await imports.importDocument({ workspaceId, filename: "field-guide.pdf", mimeType: "application/pdf", buffer: fieldGuide(4) });
    await drainJobs();
    // As a capture under a limit of two left it: two pictures stored, the rest pending, its job completed.
    await database.query(
      `UPDATE document_images SET status = 'pending', width = NULL, height = NULL, sha256 = NULL, renditions = '[]'::jsonb, chunk_id = NULL
       WHERE document_id = $1 AND position >= 2`,
      [documentId],
    );
    const captureJob = async () => (await database.query<{ status: string; updated_at: Date }>(
      "SELECT status, updated_at FROM document_processing_jobs WHERE document_id = $1 AND kind = 'images'",
      [documentId],
    ))[0];
    // Each sweep examines the next few candidates the whole database holds: enough sweeps reach this one.
    const sweep = async (count: number) => {
      for (let round = 0; round < count && (await captureJob())?.status !== "queued"; round += 1) await queue.requeueAwaitingUploads();
    };

    await sweep(50);
    expect((await captureJob())?.status).toBe("queued");
    await drainJobs();

    expect((await images.listForCapture({ workspaceId, documentId })).map((row) => row.status)).toEqual(times(4, "stored"));
    const settled = await captureJob();
    expect(settled?.status).toBe("completed");
    await sweep(50);
    expect(await captureJob()).toEqual(settled);
  });

  it("tries an upload's picture the codec is busy for again, skips it on the last attempt, and captures it when the file is processed again", async () => {
    busyForWidth = 500;
    let documentId = "";
    try {
      ({ documentId } = await imports.importDocument({
        workspaceId, filename: "busy-field-guide.pdf", mimeType: "application/pdf", buffer: fieldGuide(14, (index) => (index === 2 ? 500 : 400)),
      }));
      await drainJobs();

      const listed = await images.listForDocument({ workspaceId, documentId, sharedDocumentCountLimit: 6 });
      expect(listed.map((image) => image.status)).toEqual(["stored", "stored", "skipped", ...times(11, "stored")]);
      expect(listed.some((image) => image.status === "pending")).toBe(false);
      expect(await jobOf(documentId)).toEqual([{ status: "completed", attempt_count: 3 }]);
    } finally {
      busyForWidth = null;
    }
    const skipped = (await images.listForDocument({ workspaceId, documentId, sharedDocumentCountLimit: 6 }))[2];

    // A reprocess publishes a new revision of the same file: the picture it skipped is tried again.
    await documents.requeueAndQueue(documentId, workspaceId);
    await drainJobs();

    const reprocessed = await images.listForDocument({ workspaceId, documentId, sharedDocumentCountLimit: 6 });
    expect(reprocessed[2]).toMatchObject({ id: skipped?.id, status: "stored", width: 500 });
    expect(reprocessed.map((image) => image.status)).toEqual(times(14, "stored"));
  });
});
