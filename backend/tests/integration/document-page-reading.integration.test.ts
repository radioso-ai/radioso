import { randomUUID } from "node:crypto";

import sharp from "sharp";
import { afterAll, beforeAll, expect, it } from "vitest";

import { documentEventEraser, workspaceEventRecorder } from "../../src/app/composition/workspaceEventLog.js";
import { DocumentProcessingJobRepository } from "../../src/db/repositories/documentProcessingJobRepository.js";
import { DocumentRepository } from "../../src/db/repositories/documentRepository.js";
import {
  ChunkRepository,
  DocumentImportService,
  DocumentPageReadingRepository,
  DocumentPageReadingStage,
  DocumentProcessingService,
  DocumentProcessingWorker,
  DocumentSourceContentService,
} from "../../src/modules/documents/composition.js";
import { ChunkingStrategyRegistry } from "../../src/modules/retrieval/domain/chunking/chunkingStrategyRegistry.js";
import { FixedWindowChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/fixedWindowChunkingStrategy.js";
import { defaultIngestionSettings } from "../../src/modules/settings/domain/ingestionSettings.js";
import type { DocumentPageReader, PageReadingBlock, PageReadingRequest } from "../../src/shared/domain/documentPageReading.js";
import { Database } from "../../src/shared/infra/database.js";
import { createLogger } from "../../src/shared/observability/logger.js";
import { buildPdf, tableGrid } from "../support/documentFileFixtures.js";
import { createAuditService, InMemoryDocumentStorage } from "../support/fakes.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const EMBEDDING_DIMENSIONS = 1536;
const EXACT_SPACING = "Serial number format:  HL 204   B";

const figure: PageReadingBlock = {
  kind: "figure",
  box: { left: 0.1, top: 0.24, right: 0.65, bottom: 0.5 },
  description: "The controller's settings dialog with the speed row highlighted.",
  markdown: "Speed: 19200 baud",
};
const table: PageReadingBlock = {
  kind: "table",
  box: { left: 0.1, top: 0.15, right: 0.65, bottom: 0.25 },
  description: "",
  markdown: "| Model | Length |\n| --- | --- |\n| HL-1 | 12 m |",
};

/** Reads page 1 as the screenshot and page 3 as the table, failing the pages it is told to. */
class FakePageReader implements DocumentPageReader {
  readonly pagesRead: number[] = [];
  constructor(private readonly options: { profile?: string | null; failing?: number[] } = {}) {}
  async profileFor() {
    return this.options.profile === undefined ? "openai:gpt-5.4-mini:000000000000" : this.options.profile;
  }
  rereadFingerprint() {
    return "000000000000";
  }
  async read(request: PageReadingRequest) {
    const page = Number(/:page:(\d+):/.exec(request.usage.attemptKey)?.[1]);
    this.pagesRead.push(page);
    expect(request.pageImage).toMatchObject({ mediaType: "image/png" });
    expect(request.pageImage.data.subarray(1, 4).toString()).toBe("PNG");
    if (this.options.failing?.includes(page)) throw new Error("provider_timeout");
    return page === 1 ? [figure] : [table];
  }
}

describeIntegration("reading a PDF's figures and tables through the document worker (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const documents = new DocumentRepository(database.kysely, documentEventEraser);
  const jobs = new DocumentProcessingJobRepository(database.kysely, workspaceEventRecorder);
  const chunks = new ChunkRepository(database);
  const readings = new DocumentPageReadingRepository(database.kysely);
  const storage = new InMemoryDocumentStorage();
  const imports = new DocumentImportService(documents, createAuditService(), storage);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const embeddingSpaceId = randomUUID();
  const logger = createLogger("silent");
  let manual: Buffer;

  /** A worker whose processing reads pages with the given stage, chunking at fixed windows over a one-hot embedding. */
  const workerWith = (stage: DocumentPageReadingStage) => {
    const service = new DocumentProcessingService(
      documents,
      chunks,
      {
        async embedDocumentChunks(request) {
          return {
            space: { id: embeddingSpaceId, dimensions: EMBEDDING_DIMENSIONS, distanceMetric: "cosine" },
            vectors: request.texts.map(() => [1, ...new Array<number>(EMBEDDING_DIMENSIONS - 1).fill(0)]),
          };
        },
      },
      createAuditService(),
      { getForWorkspace: async (id: string) => defaultIngestionSettings(id) },
      new ChunkingStrategyRegistry([new FixedWindowChunkingStrategy()]),
      new DocumentSourceContentService(storage),
      logger,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      stage,
    );
    return new DocumentProcessingWorker(documents, jobs, service, createAuditService(), logger);
  };

  const stageWith = (reader: DocumentPageReader, options: { now?: () => number; budget?: { readingMs: number; concurrency: number } } = {}) =>
    new DocumentPageReadingStage({ reader, store: readings, logger, ...options });

  /** Runs this workspace's queued jobs by id; returns how many runs it took. */
  const drain = async (worker: DocumentProcessingWorker): Promise<number> => {
    let runs = 0;
    for (let round = 0; round < 10; round += 1) {
      const queued = await database.query<{ id: string }>(
        "SELECT id FROM document_processing_jobs WHERE workspace_id = $1 AND status = 'queued' ORDER BY created_at",
        [workspaceId],
      );
      if (queued.length === 0) return runs;
      // Claimed a minute ahead: the database's clock, which stamps availability, may run ahead of this process's.
      for (const job of queued) {
        await worker.runJobById(job.id, new Date(Date.now() + 60_000));
        runs += 1;
      }
    }
    return runs;
  };

  const upload = async (filename: string, buffer: Buffer = manual) =>
    (await imports.importDocument({ workspaceId, filename, mimeType: "application/pdf", buffer })).documentId;

  const chunkText = async (documentId: string) =>
    (await database.query<{ content: string }>("SELECT content FROM chunks WHERE document_id = $1 ORDER BY chunk_index", [documentId]))
      .map((row) => row.content)
      .join("\n");

  beforeAll(async () => {
    const screenshot = await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 40, g: 90, b: 160 } } }).jpeg().toBuffer();
    manual = buildPdf([
      {
        text: "Connecting the harbour light controller",
        lines: [{ text: EXACT_SPACING, y: 690 }, { text: "Then close the dialog and restart the controller.", y: 200 }],
        images: [{ width: 640, height: 400, data: screenshot, filter: "DCTDecode", place: [320, 0, 0, 200, 72, 400] }],
      },
      { text: "A page of plain text." },
      {
        text: "Cable lengths",
        lines: [{ text: "Model Length", y: 650 }, { text: "HL-1 12 m", y: 625 }, { text: "Use the longer cable outdoors.", y: 400 }],
        rules: tableGrid({ x: 72, y: 600, width: 320, height: 66, rows: 2, columns: 2 }),
      },
    ]);
    await database.query(`INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)`, [
      accountId, "Harbour Lights Co", `page-reading-${accountId}@example.com`, "hash",
    ]);
    await database.query(`INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)`, [
      workspaceId, accountId, "Harbour Lights", `route-${workspaceId}`,
    ]);
    await database.query(
      `INSERT INTO embedding_spaces (
         id, identity_fingerprint, provider, endpoint_scope_fingerprint, model,
         dimensions, distance_metric, normalization, document_task, query_task, vector_options
       )
       VALUES ($1, $2, 'openai', 'page-reading-test-scope', 'text-embedding-3-small', $3, 'cosine', 'provider_unit', NULL, NULL, '{}'::jsonb)`,
      [embeddingSpaceId, `page-reading-${embeddingSpaceId}`, EMBEDDING_DIMENSIONS],
    );
  });

  afterAll(async () => {
    for (const table of ["chunks", "vector_index_work", "vector_index_checkpoints", "document_processing_jobs", "documents"]) {
      await database.query(`DELETE FROM ${table} WHERE workspace_id = $1`, [workspaceId]).catch(() => undefined);
    }
    await database.query("DELETE FROM workspaces WHERE id = $1", [workspaceId]).catch(() => undefined);
    await database.query("DELETE FROM embedding_spaces WHERE id = $1", [embeddingSpaceId]).catch(() => undefined);
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("chunks what a PDF's figure and table show alongside its verbatim text, keeps each page's reading, and reuses it on reprocess", async () => {
    const reader = new FakePageReader();
    const worker = workerWith(stageWith(reader));
    const documentId = await upload("harbour-light.pdf");

    await drain(worker);

    const document = await documents.findByIdAndWorkspaceId(documentId, workspaceId);
    expect(document?.status).toBe("ready");
    expect(document?.pageReading).toEqual({ outcome: "read", reason: null, pagesSelected: 2, pagesRead: 2, pagesFailed: 0, pagesOverQuota: 0 });
    expect(document?.markdownContent).toContain("<!-- page 3 -->");
    expect(document?.markdownContent).toContain(EXACT_SPACING);
    const text = await chunkText(documentId);
    expect(text).toContain("Speed: 19200 baud");
    expect(text).toContain("| HL-1 | 12 m |");
    expect(text).toContain("> The controller's settings dialog with the speed row highlighted.");
    const stored = await readings.listForDocument({ workspaceId, documentId });
    expect(stored.map((reading) => [reading.pageNumber, reading.outcome]).sort()).toEqual([[1, "read"], [3, "read"]]);
    expect(await readings.listForDocument({ workspaceId: randomUUID(), documentId })).toEqual([]);

    await documents.requeueAndQueue(documentId, workspaceId);
    await drain(worker);

    expect(reader.pagesRead.sort()).toEqual([1, 3]);
    expect((await documents.findByIdAndWorkspaceId(documentId, workspaceId))?.markdownContent).toBe(document?.markdownContent);
  });

  it("continues a run that spent its time on a fresh claim without spending an attempt, and finishes the document", async () => {
    const reader = new FakePageReader();
    let clock = 0;
    // Each page read moves the clock past the reading budget, so a run reads one page and requeues.
    const advancing: DocumentPageReader = {
      profileFor: () => reader.profileFor(),
      rereadFingerprint: () => reader.rereadFingerprint(),
      read: async (request) => {
        clock += 60_000;
        return reader.read(request);
      },
    };
    const worker = workerWith(stageWith(advancing, { now: () => clock, budget: { readingMs: 50_000, concurrency: 1 } }));
    const documentId = await upload("harbour-light-continued.pdf");

    const firstJob = (await database.query<{ id: string }>(
      "SELECT id FROM document_processing_jobs WHERE document_id = $1 AND status = 'queued'",
      [documentId],
    ))[0];
    await worker.runJobById(firstJob.id, new Date(Date.now() + 60_000));
    const afterFirst = (await database.query<{ status: string; attempt_count: number }>(
      "SELECT status, attempt_count FROM document_processing_jobs WHERE id = $1",
      [firstJob.id],
    ))[0];
    expect(afterFirst).toEqual({ status: "queued", attempt_count: 0 });
    expect((await documents.findByIdAndWorkspaceId(documentId, workspaceId))?.status).toBe("processing");

    clock = 0;
    await worker.runJobById(firstJob.id, new Date(Date.now() + 60_000));

    const finished = (await database.query<{ status: string; attempt_count: number }>(
      "SELECT status, attempt_count FROM document_processing_jobs WHERE id = $1",
      [firstJob.id],
    ))[0];
    expect(finished).toEqual({ status: "completed", attempt_count: 1 });
    expect(reader.pagesRead.sort()).toEqual([1, 3]);
    const document = await documents.findByIdAndWorkspaceId(documentId, workspaceId);
    expect(document?.status).toBe("ready");
    expect(document?.pageReading?.outcome).toBe("read");
  });

  it("keeps a page's text when reading it fails twice, and marks the document degraded rather than failing it", async () => {
    const reader = new FakePageReader({ failing: [3] });
    const documentId = await upload("harbour-light-degraded.pdf");

    await drain(workerWith(stageWith(reader)));

    const document = await documents.findByIdAndWorkspaceId(documentId, workspaceId);
    expect(document?.status).toBe("ready");
    expect(document?.pageReading).toMatchObject({ outcome: "degraded", pagesRead: 1, pagesFailed: 1 });
    const text = await chunkText(documentId);
    expect(text).toContain("HL-1 12 m");
    expect(text).not.toContain("| HL-1 | 12 m |");
    expect(text).toContain("Speed: 19200 baud");
    expect(reader.pagesRead.filter((page) => page === 3)).toHaveLength(2);
    const failed = (await readings.listForDocument({ workspaceId, documentId })).find((reading) => reading.pageNumber === 3);
    expect(failed?.outcome).toBe("failed");
  });

  it("reads a page again once when its reading lists a large figure's labels bare, keeps the better reading, and reuses it on reprocess", async () => {
    const board = await sharp({ create: { width: 640, height: 400, channels: 3, background: { r: 200, g: 40, b: 40 } } }).jpeg().toBuffer();
    const poster = buildPdf([{ text: "Beacon profiles", images: [{ width: 640, height: 400, data: board, filter: "DCTDecode", place: [470, 0, 0, 500, 71, 150] }] }]);
    const bare: PageReadingBlock = {
      kind: "figure",
      box: { left: 0.12, top: 0.18, right: 0.88, bottom: 0.81 },
      description: "A poster matching vessel classes to beacon profiles.",
      markdown: Array.from({ length: 30 }, (_, index) => `Class B${index + 1}`).join("\n"),
    };
    const tabled: PageReadingBlock = { ...bare, markdown: "| Vessel class | Profile |\n| --- | --- |\n| B2 Ferry | Harbour (marked) |" };
    const calls: PageReadingRequest[] = [];
    const reader: DocumentPageReader = {
      profileFor: async () => "openai:gpt-5.4-mini:000000000000",
      rereadFingerprint: () => "000000000000",
      read: async (request) => {
        calls.push(request);
        return request.rereadOf ? [tabled] : [bare];
      },
    };
    const worker = workerWith(stageWith(reader));
    const documentId = await upload("beacon-poster.pdf", poster);

    await drain(worker);

    expect(calls.map((call) => call.rereadOf ?? "first")).toEqual(["first", "bare_label_list"]);
    expect(await chunkText(documentId)).toContain("> | B2 Ferry | Harbour (marked) |");
    expect((await readings.listForDocument({ workspaceId, documentId }))[0]?.blocks).toEqual([tabled]);

    await documents.requeueAndQueue(documentId, workspaceId);
    await drain(worker);

    expect(calls).toHaveLength(2);
    expect((await documents.findByIdAndWorkspaceId(documentId, workspaceId))?.pageReading).toMatchObject({ outcome: "read", pagesRead: 1 });
  });

  it("reports the stage skipped when the workspace's model cannot read images, and keeps the parsed text", async () => {
    const reader = new FakePageReader({ profile: null });
    const documentId = await upload("harbour-light-skipped.pdf");

    await drain(workerWith(stageWith(reader)));

    const document = await documents.findByIdAndWorkspaceId(documentId, workspaceId);
    expect(document?.status).toBe("ready");
    expect(document?.pageReading).toEqual({
      outcome: "skipped", reason: "model_cannot_read", pagesSelected: 2, pagesRead: 0, pagesFailed: 0, pagesOverQuota: 0,
    });
    expect(document?.markdownContent).not.toContain("<!-- page");
    expect(reader.pagesRead).toEqual([]);
    expect(await readings.listForDocument({ workspaceId, documentId })).toEqual([]);
  });
});
