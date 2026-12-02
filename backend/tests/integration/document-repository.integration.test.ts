import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

import { documentEventEraser } from "../../src/app/composition/workspaceEventLog.js";
import { DocumentRepository } from "../../src/db/repositories/documentRepository.js";
import type {
  DocumentCreateInput,
  DocumentRecord,
  DocumentRetrievalSettingsResult,
} from "../../src/modules/documents/contracts/index.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

// Real-Postgres characterization of DocumentRepository. The unit/service tests use fakes,
// so this is the only coverage that exercises the actual SQL (now Kysely). Behaviour here —
// ON CONFLICT targets, COALESCE-merge updates, NOW() clock writes, jsonb round-trips,
// cursor/offset pagination, conflict error mapping, and transaction atomicity — is the spec
// the Kysely migration must preserve byte-for-byte.

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

/** Unwraps the settled document, failing the test if the write was refused. */
const settledDocument = async (
  write: Promise<DocumentRetrievalSettingsResult>,
): Promise<DocumentRecord> => {
  const result = await write;
  if (result.outcome !== "updated") throw new Error(`Expected an applied write, got ${result.outcome}`);
  return result.document;
};

describeIntegration("DocumentRepository (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const repository = new DocumentRepository(database.kysely, documentEventEraser);

  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const sourceId = randomUUID();

  beforeAll(async () => {
    await database.query(
      `INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)`,
      [accountId, "Document Repo Test Co", `doc-${accountId}@example.com`, "hash"],
    );
    await database.query(
      `INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)`,
      [workspaceId, accountId, "Document Repo Workspace", `doc-route-${workspaceId}`],
    );
    await database.query(
      `INSERT INTO document_sources (id, workspace_id, kind, name, external_id, config, metadata)
       VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, '{}'::jsonb)`,
      [sourceId, workspaceId, "website", "Docs Site", "site-ext-1"],
    );
  });

  afterEach(async () => {
    // documents → document_processing_jobs cascade on delete.
    await database.query("DELETE FROM documents WHERE workspace_id = $1", [workspaceId]);
  });

  afterAll(async () => {
    // ON DELETE CASCADE on accounts removes workspace, sources, documents, jobs.
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  const baseCreateInput = (overrides: Partial<DocumentCreateInput> = {}): DocumentCreateInput => ({
    workspaceId,
    title: "Title",
    sourceContent: "source body",
    markdownContent: "# markdown",
    metadata: { tag: "alpha" },
    ...overrides,
  });

  const countProcessingJobs = async (documentId: string): Promise<number> => {
    const [row] = await database.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM document_processing_jobs WHERE document_id = $1`,
      [documentId],
    );
    return Number(row?.count ?? "0");
  };

  it("createAndQueue inserts a queued document, enqueues a processing job, and round-trips jsonb metadata", async () => {
    const document = await repository.createAndQueue(
      baseCreateInput({ metadata: { tag: "alpha", nested: { count: 2 } } }),
    );

    expect(document.id).toMatch(/[0-9a-f-]{36}/);
    expect(document.workspaceId).toBe(workspaceId);
    expect(document.status).toBe("queued");
    expect(document.revision).toBe(1);
    expect(document.sourceKind).toBe("inline_text");
    expect(document.metadata).toEqual({ tag: "alpha", nested: { count: 2 } });
    expect(document.createdAt).toBeInstanceOf(Date);
    expect(document.updatedAt).toBeInstanceOf(Date);
    expect(await countProcessingJobs(document.id)).toBe(1);
  });

  it("round-trips enrichment provenance in document records and summaries", async () => {
    const created = await repository.create({
      ...baseCreateInput({
        metadata: {
          sourceUrl: "https://events.example/summer-workshop",
        },
      }),
      status: "ready",
    });
    // Provenance lives in its own column; document metadata stays a flat
    // user-owned contract.
    const document = await repository.updateMetadataForRevision({
      documentId: created.id,
      workspaceId,
      revision: created.revision,
      metadata: { sourceUrl: "https://events.example/summer-workshop" },
      enrichment: {
        status: "applied",
        shape: "event",
        model: "gpt-5.2",
        enrichedAt: "2026-07-02T12:00:00.000Z",
        anchorDate: "2026-07-02",
        anchorSource: "source_last_sync",
        factCount: 1,
        appliedChunkCount: 2,
        failureReason: null,
      },
    });
    expect(document).not.toBeNull();
    expect(document?.metadata).toEqual({ sourceUrl: "https://events.example/summer-workshop" });

    const byId = await repository.findByIdAndWorkspaceId(created.id, workspaceId);
    const [summary] = await repository.listSummariesByIdsAndWorkspaceId(workspaceId, [created.id]);
    const page = await repository.listSummaryPageByWorkspaceId(workspaceId, { limit: 10 });

    expect(byId?.enrichment).toEqual({
      status: "applied",
      shape: "event",
      model: "gpt-5.2",
      enrichedAt: "2026-07-02T12:00:00.000Z",
      anchorDate: "2026-07-02",
      anchorSource: "source_last_sync",
      factCount: 1,
      appliedChunkCount: 2,
      failureReason: null,
    });
    expect(summary?.enrichment).toEqual(byId?.enrichment);
    expect(page.documents.find((entry) => entry.id === created.id)?.enrichment).toEqual(byId?.enrichment);
  });

  it("round-trips recorded date ownership with the generated keys", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "ready" });
    await repository.updateMetadataForRevision({
      documentId: created.id,
      workspaceId,
      revision: created.revision,
      metadata: { dateFrom: "2026-03-02", dateTo: "2026-03-06" },
      enrichment: {
        status: "applied",
        shape: "event",
        matchedTypeKey: "event",
        generatedKeys: ["dateFrom", "dateTo"],
        dateOwnershipRecorded: true,
      },
    });

    const byId = await repository.findByIdAndWorkspaceId(created.id, workspaceId);

    expect(byId?.enrichment).toMatchObject({
      generatedKeys: ["dateFrom", "dateTo"],
      dateOwnershipRecorded: true,
    });
  });

  it("round-trips the count of dates a run dropped", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "ready" });
    await repository.updateMetadataForRevision({
      documentId: created.id,
      workspaceId,
      revision: created.revision,
      metadata: {},
      enrichment: { status: "applied", shape: "event", factCount: 6, droppedFactCount: 2 },
    });

    const byId = await repository.findByIdAndWorkspaceId(created.id, workspaceId);

    expect(byId?.enrichment).toMatchObject({ factCount: 6, droppedFactCount: 2 });
  });

  it("createAndQueue defaults metadata to {} and source kind to inline_text", async () => {
    const document = await repository.createAndQueue({
      workspaceId,
      title: "No metadata",
      sourceContent: "x",
      markdownContent: "x",
    });

    expect(document.metadata).toEqual({});
    expect(document.sourceKind).toBe("inline_text");
  });

  it("createAndQueue upserts on (workspace_id, external_document_id) for manual documents and bumps revision", async () => {
    const first = await repository.createAndQueue(
      baseCreateInput({ externalDocumentId: "ext-manual-1", title: "First", metadata: { v: 1 } }),
    );
    expect(first.revision).toBe(1);

    const second = await repository.createAndQueue(
      baseCreateInput({ externalDocumentId: "ext-manual-1", title: "Second", metadata: { v: 2 } }),
    );

    expect(second.id).toBe(first.id);
    expect(second.revision).toBe(2);
    expect(second.title).toBe("Second");
    expect(second.metadata).toEqual({ v: 2 });
    // Both the insert and the upsert enqueue a job.
    expect(await countProcessingJobs(first.id)).toBe(2);
  });

  it("createAndQueue upserts on (workspace_id, source_id, external_document_id) for sourced documents", async () => {
    const first = await repository.createAndQueue(
      baseCreateInput({ sourceId, externalDocumentId: "ext-sourced-1", title: "Page v1" }),
    );
    const second = await repository.createAndQueue(
      baseCreateInput({ sourceId, externalDocumentId: "ext-sourced-1", title: "Page v2" }),
    );

    expect(second.id).toBe(first.id);
    expect(second.revision).toBe(2);
    expect(second.title).toBe("Page v2");
    expect(second.source?.id).toBe(sourceId);
    expect(second.source?.externalId).toBe("site-ext-1");
  });

  it("createAndQueue clears stale enrichment provenance when upserting a sourced document", async () => {
    const first = await repository.createAndQueue(
      baseCreateInput({
        sourceId,
        externalDocumentId: "ext-sourced-enrichment",
        metadata: { price: 10 },
      }),
    );
    await repository.updateMetadataForRevision({
      documentId: first.id,
      workspaceId,
      revision: first.revision,
      metadata: { price: 10 },
      enrichment: {
        status: "applied",
        matchedTypeKey: "product",
        catalogRevision: "3",
        generatedKeys: ["price"],
      },
    });

    const second = await repository.createAndQueue(
      baseCreateInput({
        sourceId,
        externalDocumentId: "ext-sourced-enrichment",
        title: "Page v2",
        metadata: { price: 12 },
      }),
    );

    expect(second.id).toBe(first.id);
    expect(second.revision).toBe(2);
    expect(second.metadata).toEqual({ price: 12 });
    expect(second.enrichment).toBeNull();
  });

  it("createAndQueue throws conflict when the upsert WHERE guard (matching source_kind) excludes the row", async () => {
    await repository.createAndQueue(
      baseCreateInput({ externalDocumentId: "ext-kind-1", sourceKind: "inline_text" }),
    );

    // A differing source_kind makes the DO UPDATE ... WHERE predicate false, so RETURNING is
    // empty and the repository maps that to a conflict.
    await expect(
      repository.createAndQueue(
        baseCreateInput({ externalDocumentId: "ext-kind-1", sourceKind: "uploaded_file" }),
      ),
    ).rejects.toMatchObject({ message: "Imported documents cannot be updated through the inline document API" });
  });

  it("create inserts with the provided status and does not enqueue a job", async () => {
    const document = await repository.create({ ...baseCreateInput(), status: "ready" });

    expect(document.status).toBe("ready");
    expect(document.revision).toBe(1);
    expect(await countProcessingJobs(document.id)).toBe(0);
  });

  it("defaults new documents to retrievable and settles eligibility alone without bumping revision", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "ready" });
    expect(created.retrievalEnabled).toBe(true);
    expect(created.retrievalExpiresAt).toBeNull();

    const expiresAt = new Date("2027-01-01T00:00:00.000Z");
    const updated = await repository.updateRetrievalSettings({
      documentId: created.id,
      workspaceId,
      retrievalEnabled: false,
      retrievalExpiresAt: expiresAt,
    });

    expect(updated.outcome).toBe("updated");
    const settled = updated.outcome === "updated" ? updated.document : null;
    expect(settled?.retrievalEnabled).toBe(false);
    expect(settled?.retrievalExpiresAt).toEqual(expiresAt);
    expect(settled?.revision).toBe(created.revision);

    const reloaded = await repository.findByIdAndWorkspaceId(created.id, workspaceId);
    expect(reloaded?.retrievalEnabled).toBe(false);
    expect(reloaded?.retrievalExpiresAt).toEqual(expiresAt);

    expect(
      await repository.updateRetrievalSettings({
        documentId: randomUUID(),
        workspaceId,
        retrievalEnabled: false,
        retrievalExpiresAt: null,
      }),
    ).toEqual({ outcome: "missing" });
  });

  it("findByIdAndWorkspaceId and findByExternalDocumentId resolve documents and the source summary", async () => {
    const created = await repository.createAndQueue(
      baseCreateInput({ sourceId, externalDocumentId: "ext-find-1" }),
    );

    const byId = await repository.findByIdAndWorkspaceId(created.id, workspaceId);
    expect(byId?.id).toBe(created.id);
    expect(byId?.source).toEqual({ id: sourceId, kind: "website", name: "Docs Site", externalId: "site-ext-1" });

    const byExternal = await repository.findByExternalDocumentId(workspaceId, "ext-find-1");
    expect(byExternal?.id).toBe(created.id);

    expect(await repository.findByIdAndWorkspaceId(randomUUID(), workspaceId)).toBeNull();
    expect(await repository.findByExternalDocumentId(workspaceId, "missing")).toBeNull();
  });

  it("findBySourceAndExternalDocumentId distinguishes matching ids from different sources", async () => {
    const secondSourceId = randomUUID();
    await database.query(
      `INSERT INTO document_sources (id, workspace_id, kind, name, external_id, config, metadata)
       VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, '{}'::jsonb)`,
      [secondSourceId, workspaceId, "connector", "Second Site", "wordpress:https://second.example"],
    );
    const first = await repository.createAndQueue(
      baseCreateInput({ sourceId, externalDocumentId: "wp_post_42", title: "First site" }),
    );
    const second = await repository.createAndQueue(
      baseCreateInput({
        sourceId: secondSourceId,
        externalDocumentId: "wp_post_42",
        title: "Second site",
      }),
    );

    await expect(
      repository.findBySourceAndExternalDocumentId(workspaceId, sourceId, "wp_post_42"),
    ).resolves.toMatchObject({ id: first.id, title: "First site" });
    await expect(
      repository.findBySourceAndExternalDocumentId(workspaceId, secondSourceId, "wp_post_42"),
    ).resolves.toMatchObject({ id: second.id, title: "Second site" });
  });

  it("summarizeWorkspace counts statuses and aggregates sample document slugs", async () => {
    await repository.create({ ...baseCreateInput(), status: "ready" });
    await repository.create({ ...baseCreateInput(), status: "queued" });
    await repository.create({ ...baseCreateInput(), status: "processing" });
    await repository.create({ ...baseCreateInput(), status: "failed" });
    await repository.create({
      ...baseCreateInput({ metadata: { sampleDocument: "true", sampleSlug: "welcome" } }),
      status: "ready",
    });

    const summary = await repository.summarizeWorkspace(workspaceId);

    expect(summary.documentCount).toBe(5);
    expect(summary.readyDocumentCount).toBe(2);
    expect(summary.pendingDocumentCount).toBe(2);
    expect(summary.failedDocumentCount).toBe(1);
    expect(summary.sampleDocumentCount).toBe(1);
    expect(summary.sampleDocumentSlugs).toEqual(["welcome"]);
  });

  it("summarizeWorkspace returns zeros and an empty slug array for an empty workspace", async () => {
    const summary = await repository.summarizeWorkspace(workspaceId);
    expect(summary).toEqual({
      documentCount: 0,
      readyDocumentCount: 0,
      pendingDocumentCount: 0,
      failedDocumentCount: 0,
      sampleDocumentCount: 0,
      sampleDocumentSlugs: [],
    });
  });

  it("listSummariesByStatus returns only the requested statuses, newest first, capped by limit", async () => {
    await repository.create({ ...baseCreateInput({ title: "Ready" }), status: "ready" });
    const failed = await repository.create({ ...baseCreateInput({ title: "Failed" }), status: "failed" });
    const queued = await repository.create({ ...baseCreateInput({ title: "Queued" }), status: "queued" });
    // updated_at is written by the database clock, so order the rows explicitly.
    await database.query("UPDATE documents SET updated_at = $2 WHERE id = $1", [failed.id, new Date("2026-08-01T00:00:00Z")]);
    await database.query("UPDATE documents SET updated_at = $2 WHERE id = $1", [queued.id, new Date("2026-08-02T00:00:00Z")]);

    const attention = await repository.listSummariesByStatus(workspaceId, ["failed", "queued", "processing"], { limit: 25 });

    expect(attention.map((document) => document.title)).toEqual(["Queued", "Failed"]);
    expect(await repository.listSummariesByStatus(workspaceId, ["failed", "queued"], { limit: 1 })).toHaveLength(1);
    expect(await repository.listSummariesByStatus(workspaceId, [], { limit: 25 })).toEqual([]);
  });

  it("listByWorkspaceId returns documents ordered by created_at descending", async () => {
    const first = await repository.create({ ...baseCreateInput({ title: "A" }), status: "ready" });
    const second = await repository.create({ ...baseCreateInput({ title: "B" }), status: "ready" });
    const third = await repository.create({ ...baseCreateInput({ title: "C" }), status: "ready" });

    const all = await repository.listByWorkspaceId(workspaceId);
    const ids = all.map((d) => d.id);

    // created_at DESC — most recent first.
    expect(ids.indexOf(third.id)).toBeLessThan(ids.indexOf(second.id));
    expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
  });

  it("listSummariesByIdsAndWorkspaceId filters by id set and short-circuits on empty input", async () => {
    const a = await repository.create({ ...baseCreateInput(), status: "ready" });
    const b = await repository.create({ ...baseCreateInput(), status: "ready" });
    await repository.create({ ...baseCreateInput(), status: "ready" });

    const summaries = await repository.listSummariesByIdsAndWorkspaceId(workspaceId, [a.id, b.id]);
    expect(summaries.map((s) => s.id).sort()).toEqual([a.id, b.id].sort());

    expect(await repository.listSummariesByIdsAndWorkspaceId(workspaceId, [])).toEqual([]);
  });

  it("listSummaryPageByWorkspaceId paginates by offset and exposes total/hasMore", async () => {
    const documents: Array<{ id: string }> = [];
    for (let index = 0; index < 3; index += 1) {
      documents.push(await repository.create({ ...baseCreateInput({ title: `Doc ${index}` }), status: "ready" }));
    }
    await database.query(
      "UPDATE documents SET created_at = '2026-01-01T00:00:00.123456Z'::timestamptz WHERE id = ANY($1::uuid[])",
      [documents.map((document) => document.id)],
    );

    const firstPage = await repository.listSummaryPageByWorkspaceId(workspaceId, { limit: 2 });
    expect(firstPage.total).toBe(3);
    expect(firstPage.documents).toHaveLength(2);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).not.toBeNull();

    const cursorPage = await repository.listSummaryPageByWorkspaceId(workspaceId, {
      limit: 2,
      cursor: firstPage.nextCursor as string,
    });
    expect(cursorPage.documents).toHaveLength(1);
    expect(cursorPage.hasMore).toBe(false);
    expect(cursorPage.nextCursor).toBeNull();

    const offsetPage = await repository.listSummaryPageByWorkspaceId(workspaceId, { limit: 2, offset: 2 });
    expect(offsetPage.documents).toHaveLength(1);
  });

  it("summary content_size falls back to OCTET_LENGTH(source_content) when no byte counts are set", async () => {
    const created = await repository.create({
      ...baseCreateInput({ sourceContent: "hello" }),
      status: "ready",
    });

    const [summary] = await repository.listSummariesByIdsAndWorkspaceId(workspaceId, [created.id]);
    expect(summary.contentSize).toBe("hello".length);
  });

  it("update merges fields with COALESCE, bumps revision, clears failure, and updates the clock", async () => {
    const created = await repository.create({
      ...baseCreateInput({ metadata: { keep: "me", externalDocumentId: undefined } }),
      status: "failed",
    });
    const before = await repository.findByIdAndWorkspaceId(created.id, workspaceId);

    const updated = await repository.update({
      documentId: created.id,
      workspaceId,
      title: "Updated title",
      sourceContent: "new source",
      markdownContent: "new markdown",
      status: "ready",
      // metadata omitted -> preserved via COALESCE
    });

    expect(updated.title).toBe("Updated title");
    expect(updated.status).toBe("ready");
    expect(updated.revision).toBe(created.revision + 1);
    expect(updated.failureReason).toBeNull();
    expect(updated.metadata).toEqual({ keep: "me" });
    expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(before!.updatedAt.getTime());
  });

  it("update replaces metadata when provided", async () => {
    const created = await repository.create({ ...baseCreateInput({ metadata: { a: 1 } }), status: "ready" });

    const updated = await repository.update({
      documentId: created.id,
      workspaceId,
      title: created.title,
      sourceContent: created.sourceContent,
      markdownContent: created.markdownContent,
      status: "ready",
      metadata: { b: 2 },
    });

    expect(updated.metadata).toEqual({ b: 2 });
  });

  it("update maps the unique-violation on external_document_id to a conflict", async () => {
    await repository.createAndQueue(baseCreateInput({ externalDocumentId: "taken-1" }));
    const other = await repository.create({ ...baseCreateInput({ externalDocumentId: null }), status: "ready" });

    await expect(
      repository.update({
        documentId: other.id,
        workspaceId,
        title: other.title,
        sourceContent: other.sourceContent,
        markdownContent: other.markdownContent,
        status: "ready",
        externalDocumentId: "taken-1",
      }),
    ).rejects.toMatchObject({
      message: "externalDocumentId is already used by another document in this workspace",
    });
  });

  it("updateAndQueue updates, enqueues a job, returns notFound for a missing document", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "failed" });

    const updated = await repository.updateAndQueue({
      documentId: created.id,
      workspaceId,
      title: "Requeued",
      sourceContent: "s",
      markdownContent: "m",
    });

    expect(updated.status).toBe("queued");
    expect(updated.revision).toBe(created.revision + 1);
    expect(updated.failureReason).toBeNull();
    expect(await countProcessingJobs(created.id)).toBe(1);

    await expect(
      repository.updateAndQueue({
        documentId: randomUUID(),
        workspaceId,
        title: "x",
        sourceContent: "x",
        markdownContent: "x",
      }),
    ).rejects.toMatchObject({ message: "Document not found" });
  });

  it("updateAndQueue stores an enrichment override on the queued job", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "ready" });

    const updated = await repository.updateAndQueue(
      {
        documentId: created.id,
        workspaceId,
        title: "Requeued with override",
        sourceContent: "s",
        markdownContent: "m",
      },
      { documentEnrichmentOverride: "on" },
    );

    const [job] = await database.query<{ options: Record<string, unknown> | null }>(
      `SELECT options
       FROM document_processing_jobs
       WHERE document_id = $1 AND document_revision = $2`,
      [updated.id, updated.revision],
    );
    expect(job?.options).toEqual({ documentEnrichmentOverride: "on" });
  });

  it("updateRetrievalSettings replaces the jsonb map, requeues, enqueues a job, and clears failure", async () => {
    const created = await repository.create({
      ...baseCreateInput({ metadata: { tag: "alpha", stale: "drop" } }),
      status: "failed",
    });

    const updated = await settledDocument(repository.updateRetrievalSettings({
      documentId: created.id,
      workspaceId,
      metadata: { audience: "operators", revision: 2, published: true, retiredAt: null },
    }));

    // Full replace, not a merge: the previous keys are gone.
    expect(updated.metadata).toEqual({
      audience: "operators",
      revision: 2,
      published: true,
      retiredAt: null,
    });
    expect(updated.status).toBe("queued");
    expect(updated.revision).toBe(created.revision + 1);
    expect(updated.failureReason).toBeNull();
    expect(await countProcessingJobs(created.id)).toBe(1);

    const cleared = await settledDocument(repository.updateRetrievalSettings({
      documentId: created.id,
      workspaceId,
      metadata: {},
    }));
    expect(cleared.metadata).toEqual({});
    expect(cleared.revision).toBe(created.revision + 2);
  });

  // The metadata replace and the eligibility switch reach the row in one statement, so a card that
  // proposed both can no longer land one of them and report that nothing happened.
  it("updateRetrievalSettings settles metadata and eligibility in one statement", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "ready" });
    const expiresAt = new Date("2027-06-01T00:00:00.000Z");

    const updated = await settledDocument(repository.updateRetrievalSettings({
      documentId: created.id,
      workspaceId,
      metadata: { audience: "operators" },
      retrievalEnabled: false,
      retrievalExpiresAt: expiresAt,
    }));

    expect(updated.metadata).toEqual({ audience: "operators" });
    expect(updated.retrievalEnabled).toBe(false);
    expect(updated.retrievalExpiresAt).toEqual(expiresAt);
    expect(updated.revision).toBe(created.revision + 1);
    expect(await countProcessingJobs(created.id)).toBe(1);
  });

  // The version the caller read is the write's own predicate, not something compared beforehand:
  // an edit that lands in between is refused rather than overwritten from the older snapshot.
  it("updateRetrievalSettings refuses a write whose expected version the row no longer holds", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "ready" });
    // The token is an `updated_at` compared at millisecond precision, so the write standing in for
    // the other writer has to land in a later millisecond than the create it supersedes.
    await new Promise((resolve) => setTimeout(resolve, 2));
    const settled = await settledDocument(repository.updateRetrievalSettings({
      documentId: created.id,
      workspaceId,
      retrievalEnabled: false,
    }));

    expect(
      await repository.updateRetrievalSettings({
        documentId: created.id,
        workspaceId,
        metadata: { audience: "operators" },
        expectedUpdatedAt: created.updatedAt,
      }),
    ).toEqual({ outcome: "conflict" });
    const untouched = await repository.findByIdAndWorkspaceId(created.id, workspaceId);
    expect(untouched?.metadata).toEqual({ tag: "alpha" });
    expect(untouched?.revision).toBe(created.revision);

    // The version it does hold still writes.
    expect(
      (await repository.updateRetrievalSettings({
        documentId: created.id,
        workspaceId,
        metadata: { audience: "operators" },
        expectedUpdatedAt: settled.updatedAt,
      })).outcome,
    ).toBe("updated");
  });

  it("updateRetrievalSettings reports a missing document and scopes by workspace", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "ready" });

    expect(
      await repository.updateRetrievalSettings({
        documentId: randomUUID(),
        workspaceId,
        metadata: {},
      }),
    ).toEqual({ outcome: "missing" });

    expect(
      await repository.updateRetrievalSettings({
        documentId: created.id,
        workspaceId: randomUUID(),
        metadata: {},
      }),
    ).toEqual({ outcome: "missing" });

    // The failed cross-workspace write leaves the document untouched.
    const untouched = await repository.findByIdAndWorkspaceId(created.id, workspaceId);
    expect(untouched?.metadata).toEqual({ tag: "alpha" });
    expect(untouched?.revision).toBe(created.revision);
  });

  it("updateDerivedContentForRevision only updates when the revision matches", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "ready" });

    const matched = await repository.updateDerivedContentForRevision({
      documentId: created.id,
      workspaceId,
      revision: created.revision,
      sourceContent: "derived source",
      markdownContent: "derived markdown",
      pageReading: null,
    });
    expect(matched?.sourceContent).toBe("derived source");
    expect(matched?.markdownContent).toBe("derived markdown");
    // Does not bump revision or change status.
    expect(matched?.revision).toBe(created.revision);
    expect(matched?.status).toBe("ready");

    const mismatch = await repository.updateDerivedContentForRevision({
      documentId: created.id,
      workspaceId,
      revision: created.revision + 99,
      sourceContent: "ignored",
      markdownContent: "ignored",
      pageReading: null,
    });
    expect(mismatch).toBeNull();
  });

  it("requeue resets to queued and bumps revision", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "failed" });

    const requeued = await repository.requeue(created.id, workspaceId);

    expect(requeued.status).toBe("queued");
    expect(requeued.revision).toBe(created.revision + 1);
    expect(requeued.failureReason).toBeNull();
    // requeue (no Queue) does not enqueue a job.
    expect(await countProcessingJobs(created.id)).toBe(0);
  });

  it("requeueAndQueue resets, enqueues a job, and returns notFound for a missing document", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "failed" });

    const requeued = await repository.requeueAndQueue(created.id, workspaceId);
    expect(requeued.status).toBe("queued");
    expect(await countProcessingJobs(created.id)).toBe(1);

    await expect(repository.requeueAndQueue(randomUUID(), workspaceId)).rejects.toMatchObject({
      message: "Document not found",
    });
  });

  it("requeueEligibleAndQueue atomically skips queued and processing documents", async () => {
    const queued = await repository.create({ ...baseCreateInput(), status: "queued" });
    const processing = await repository.create({ ...baseCreateInput(), status: "processing" });

    await expect(repository.requeueEligibleAndQueue(queued.id, workspaceId)).resolves.toMatchObject({
      queued: false,
      document: { id: queued.id, revision: queued.revision, status: "queued" },
    });
    await expect(repository.requeueEligibleAndQueue(processing.id, workspaceId)).resolves.toMatchObject({
      queued: false,
      document: { id: processing.id, revision: processing.revision, status: "processing" },
    });

    expect(await countProcessingJobs(queued.id)).toBe(0);
    expect(await countProcessingJobs(processing.id)).toBe(0);
  });

  it("requeueAllEligibleAndQueue requeues only non-queued/non-processing documents and reports skipped counts", async () => {
    const ready = await repository.create({ ...baseCreateInput(), status: "ready" });
    const failed = await repository.create({ ...baseCreateInput(), status: "failed" });
    await repository.create({ ...baseCreateInput(), status: "queued" });
    await repository.create({ ...baseCreateInput(), status: "processing" });

    const result = await repository.requeueAllEligibleAndQueue(workspaceId);

    expect(result.queuedDocumentCount).toBe(2);
    expect(result.skippedDocumentCount).toBe(2);
    expect(result.queuedDocuments.map((d) => d.documentId).sort()).toEqual([ready.id, failed.id].sort());
    for (const queued of result.queuedDocuments) {
      expect(queued.revision).toBe(2);
      expect(await countProcessingJobs(queued.documentId)).toBe(1);
    }
  });

  it("requeueAllEligibleAndQueue stores enrichment override options on queued jobs", async () => {
    const ready = await repository.create({ ...baseCreateInput(), status: "ready" });
    await repository.create({ ...baseCreateInput(), status: "processing" });

    const result = await repository.requeueAllEligibleAndQueue(workspaceId, {
      documentEnrichmentOverride: "off",
    });

    expect(result.queuedDocumentCount).toBe(1);
    expect(result.queuedDocuments).toEqual([{ documentId: ready.id, revision: ready.revision + 1 }]);

    const [job] = await database.query<{ options: Record<string, unknown> | null }>(
      `SELECT options
       FROM document_processing_jobs
       WHERE document_id = $1 AND document_revision = $2`,
      [ready.id, ready.revision + 1],
    );
    expect(job?.options).toEqual({ documentEnrichmentOverride: "off" });
  });

  it("setStatus sets failed_at and failure_reason only for the failed status", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "queued" });

    const failed = await repository.setStatus({
      documentId: created.id,
      workspaceId,
      status: "failed",
      failureReason: "boom",
    });
    expect(failed.status).toBe("failed");
    expect(failed.failureReason).toBe("boom");

    const ready = await repository.setStatus({
      documentId: created.id,
      workspaceId,
      status: "ready",
      failureReason: "ignored",
    });
    expect(ready.status).toBe("ready");
    expect(ready.failureReason).toBeNull();
  });

  it("setStatusIfRevisionMatches only updates on a matching revision", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "queued" });

    const matched = await repository.setStatusIfRevisionMatches({
      documentId: created.id,
      workspaceId,
      revision: created.revision,
      status: "ready",
    });
    expect(matched?.status).toBe("ready");

    const mismatch = await repository.setStatusIfRevisionMatches({
      documentId: created.id,
      workspaceId,
      revision: created.revision + 99,
      status: "failed",
      failureReason: "no",
    });
    expect(mismatch).toBeNull();
  });

  it("deleteByIdAndWorkspaceId returns true when a row is removed and false otherwise", async () => {
    const created = await repository.create({ ...baseCreateInput(), status: "ready" });

    expect(await repository.deleteByIdAndWorkspaceId(created.id, workspaceId)).toBe(true);
    expect(await repository.deleteByIdAndWorkspaceId(created.id, workspaceId)).toBe(false);
  });

  it("listSummaryPageBySourceId scopes by source and by the manual (null source) bucket", async () => {
    const sourced = await repository.createAndQueue(
      baseCreateInput({ sourceId, externalDocumentId: "scoped-1" }),
    );
    const manual = await repository.create({ ...baseCreateInput({ sourceId: null }), status: "ready" });

    const bySource = await repository.listSummaryPageBySourceId(workspaceId, sourceId, { limit: 10 });
    expect(bySource.documents.map((d) => d.id)).toContain(sourced.id);
    expect(bySource.documents.map((d) => d.id)).not.toContain(manual.id);

    const byNull = await repository.listSummaryPageBySourceId(workspaceId, null, { limit: 10 });
    expect(byNull.documents.map((d) => d.id)).toContain(manual.id);
    expect(byNull.documents.map((d) => d.id)).not.toContain(sourced.id);
  });

  it("listSummaryPageBySourceId paginates with a cursor", async () => {
    for (let index = 0; index < 3; index += 1) {
      await repository.createAndQueue(baseCreateInput({ sourceId, externalDocumentId: `page-${index}` }));
    }

    const firstPage = await repository.listSummaryPageBySourceId(workspaceId, sourceId, { limit: 2 });
    expect(firstPage.total).toBe(3);
    expect(firstPage.hasMore).toBe(true);

    const nextPage = await repository.listSummaryPageBySourceId(workspaceId, sourceId, {
      limit: 2,
      cursor: firstPage.nextCursor as string,
    });
    expect(nextPage.documents).toHaveLength(1);
    expect(nextPage.hasMore).toBe(false);
  });

  it("deleteBySourceIdAndWorkspaceId deletes by source and returns storage refs for uploaded files only", async () => {
    await repository.create({
      ...baseCreateInput({
        sourceId,
        externalDocumentId: "del-1",
        sourceKind: "uploaded_file",
        sourceStorageBucket: "bucket-a",
        sourceStorageObject: "path/a.pdf",
        sourceStorageGeneration: "gen-1",
      }),
      status: "ready",
    });
    await repository.create({
      ...baseCreateInput({ sourceId, externalDocumentId: "del-2", sourceKind: "inline_text" }),
      status: "ready",
    });

    const result = await repository.deleteBySourceIdAndWorkspaceId(sourceId, workspaceId);

    expect(result.count).toBe(2);
    expect(result.storageRefs).toEqual([
      { bucket: "bucket-a", objectPath: "path/a.pdf", generation: "gen-1" },
    ]);
  });

  it("requeueSourceEligibleAndQueue queues only that source and stores enrichment override options", async () => {
    const otherSourceId = randomUUID();
    await database.query(
      `INSERT INTO document_sources (id, workspace_id, kind, name, external_id, config, metadata)
       VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, '{}'::jsonb)`,
      [otherSourceId, workspaceId, "website", "Other Docs Site", "site-ext-2"],
    );

    const ready = await repository.create({
      ...baseCreateInput({ sourceId, externalDocumentId: "source-requeue-ready" }),
      status: "ready",
    });
    const failed = await repository.create({
      ...baseCreateInput({ sourceId, externalDocumentId: "source-requeue-failed" }),
      status: "failed",
    });
    await repository.create({
      ...baseCreateInput({ sourceId, externalDocumentId: "source-requeue-processing" }),
      status: "processing",
    });
    const otherSource = await repository.create({
      ...baseCreateInput({ sourceId: otherSourceId, externalDocumentId: "source-requeue-other" }),
      status: "ready",
    });

    const result = await repository.requeueSourceEligibleAndQueue({
      workspaceId,
      sourceId,
      options: { documentEnrichmentOverride: "on" },
    });

    expect(result.queuedDocumentCount).toBe(2);
    expect(result.skippedDocumentCount).toBe(1);
    expect(result.queuedDocuments.map((entry) => entry.documentId).sort()).toEqual([failed.id, ready.id].sort());

    const jobRows = await database.query<{ document_id: string; options: Record<string, unknown> | null }>(
      `SELECT document_id, options
       FROM document_processing_jobs
       WHERE document_id = ANY($1::uuid[])
       ORDER BY document_id ASC`,
      [[ready.id, failed.id, otherSource.id]],
    );
    expect(jobRows).toHaveLength(2);
    expect(jobRows.map((row) => row.options)).toEqual([
      { documentEnrichmentOverride: "on" },
      { documentEnrichmentOverride: "on" },
    ]);
  });

  it("requeueSourceEligibleAndQueue with a null source queues only the manually added documents", async () => {
    const manualReady = await repository.create({
      ...baseCreateInput({ sourceId: null, externalDocumentId: "manual-requeue-ready" }),
      status: "ready",
    });
    const manualFailed = await repository.create({
      ...baseCreateInput({ sourceId: null, externalDocumentId: "manual-requeue-failed" }),
      status: "failed",
    });
    await repository.create({
      ...baseCreateInput({ sourceId: null, externalDocumentId: "manual-requeue-processing" }),
      status: "processing",
    });
    const sourced = await repository.create({
      ...baseCreateInput({ sourceId, externalDocumentId: "manual-requeue-sourced" }),
      status: "ready",
    });

    const result = await repository.requeueSourceEligibleAndQueue({
      workspaceId,
      sourceId: null,
      options: { documentEnrichmentOverride: "on" },
    });

    expect(result.queuedDocumentCount).toBe(2);
    expect(result.skippedDocumentCount).toBe(1);
    expect(result.queuedDocuments.map((entry) => entry.documentId).sort()).toEqual(
      [manualFailed.id, manualReady.id].sort(),
    );

    const sourcedRow = await repository.findByIdAndWorkspaceId(sourced.id, workspaceId);
    expect(sourcedRow?.status).toBe("ready");
  });

  it("findActivePageState returns the active page state and ignores failed documents", async () => {
    const created = await repository.create({
      ...baseCreateInput({
        sourceId,
        externalDocumentId: "active-1",
        contentSizeBytes: 4096,
        contentHash: "hash-abc",
      }),
      status: "ready",
    });

    const state = await repository.findActivePageState({
      workspaceId,
      sourceId,
      externalDocumentId: "active-1",
    });
    expect(state).toEqual({
      documentId: created.id,
      revision: created.revision,
      contentSizeBytes: 4096,
      contentHash: "hash-abc",
      title: created.title,
    });

    await repository.setStatus({ documentId: created.id, workspaceId, status: "failed", failureReason: "x" });
    expect(
      await repository.findActivePageState({ workspaceId, sourceId, externalDocumentId: "active-1" }),
    ).toBeNull();
  });

  it("findActivePageState scopes the manual bucket with source_id IS NULL", async () => {
    const created = await repository.create({
      ...baseCreateInput({ sourceId: null, externalDocumentId: "manual-active-1" }),
      status: "ready",
    });

    const state = await repository.findActivePageState({
      workspaceId,
      sourceId: null,
      externalDocumentId: "manual-active-1",
    });
    expect(state?.documentId).toBe(created.id);
  });

  it("deleteMissingSourcePages deletes exactly the given pages of the source, never a kept one, and sums freed bytes", async () => {
    const page = (externalDocumentId: string, contentSizeBytes: number, pageSourceId = sourceId) =>
      repository.create({ ...baseCreateInput({ sourceId: pageSourceId, externalDocumentId, contentSizeBytes }), status: "ready" });
    const gone = await page("gone-1", 200);
    const alsoGone = await page("gone-2", 300);
    const notListed = await page("live-1", 100);
    const kept = await page("kept-1", 50);
    await database.query(
      "INSERT INTO website_source_missing_pages (document_id, workspace_id, source_id, decision) VALUES ($1, $2, $3, 'kept')",
      [kept.id, workspaceId, sourceId],
    );
    const otherSourceId = randomUUID();
    await database.query(
      `INSERT INTO document_sources (id, workspace_id, kind, name, external_id, config, metadata)
       VALUES ($1, $2, 'website', 'Other Site', 'site-ext-other', '{}'::jsonb, '{}'::jsonb)`,
      [otherSourceId, workspaceId],
    );
    const otherSource = await page("other-1", 400, otherSourceId);

    const result = await repository.deleteMissingSourcePages({
      workspaceId,
      sourceId,
      documentIds: [gone.id, alsoGone.id, kept.id, otherSource.id],
    });

    expect(result).toEqual({ deletedCount: 2, deletedContentBytes: 500 });
    for (const deleted of [gone, alsoGone]) {
      expect(await repository.findByIdAndWorkspaceId(deleted.id, workspaceId)).toBeNull();
    }
    for (const remaining of [notListed, kept, otherSource]) {
      expect(await repository.findByIdAndWorkspaceId(remaining.id, workspaceId)).not.toBeNull();
    }
    await expect(repository.deleteMissingSourcePages({ workspaceId, sourceId, documentIds: [] }))
      .resolves.toEqual({ deletedCount: 0, deletedContentBytes: 0 });
  });

  it("deleteHeldSourcePages deletes only the source's pages still held for review and sums freed bytes", async () => {
    const page = (externalDocumentId: string, contentSizeBytes: number) =>
      repository.create({ ...baseCreateInput({ sourceId, externalDocumentId, contentSizeBytes }), status: "ready" });
    const held = await page("held-1", 40);
    const kept = await page("kept-1", 50);
    const back = await page("back-1", 60);
    const live = await page("live-1", 70);
    const hold = (documentId: string, decision: "pending" | "kept") => database.query(
      "INSERT INTO website_source_missing_pages (document_id, workspace_id, source_id, decision) VALUES ($1, $2, $3, $4)",
      [documentId, workspaceId, sourceId, decision],
    );
    await hold(held.id, "pending");
    await hold(kept.id, "kept");
    // Held, then seen again by a crawl, which clears its hold before the operator removes the rest.
    await hold(back.id, "pending");
    await database.query("DELETE FROM website_source_missing_pages WHERE document_id = $1", [back.id]);

    const result = await repository.deleteHeldSourcePages({ workspaceId, sourceId });

    expect(result).toEqual({ deletedCount: 1, deletedContentBytes: 40 });
    expect(await repository.findByIdAndWorkspaceId(held.id, workspaceId)).toBeNull();
    for (const remaining of [kept, back, live]) {
      expect(await repository.findByIdAndWorkspaceId(remaining.id, workspaceId)).not.toBeNull();
    }
    await expect(repository.deleteHeldSourcePages({ workspaceId, sourceId })).resolves.toEqual({ deletedCount: 0, deletedContentBytes: 0 });
  });

  it("lists a filtered, cursor-paginated document inventory without reading document content", async () => {
    const matching = await repository.create({
      ...baseCreateInput({
        sourceId,
        title: "Operator handbook",
        externalDocumentId: "handbook-1",
        metadata: { locale: "en", revision: 2 },
      }),
      status: "ready",
    });
    await repository.create({
      ...baseCreateInput({
        sourceId,
        title: "Operator handbook draft",
        externalDocumentId: "handbook-2",
        metadata: { locale: "en", revision: 2 },
      }),
      status: "processing",
    });
    await repository.create({
      ...baseCreateInput({
        title: "Billing handbook",
        externalDocumentId: "billing-1",
        metadata: { locale: "et", revision: 2 },
      }),
      status: "ready",
    });
    await settledDocument(repository.updateRetrievalSettings({
      documentId: matching.id,
      workspaceId,
      retrievalEnabled: false,
    }));

    const page = await repository.listInventoryPageByWorkspaceId(workspaceId, {
      sourceId,
      status: "ready",
      externalDocumentIds: ["handbook-1", "handbook-2"],
      titleContains: "HANDBOOK",
      metadata: { locale: "en", revision: 2 },
      retrievalEnabled: false,
      limit: 1,
    });

    expect(page.total).toBe(1);
    expect(page.nextCursor).toBeNull();
    expect(page.documents).toHaveLength(1);
    expect(page.documents[0]).toMatchObject({
      id: matching.id,
      title: "Operator handbook",
      externalDocumentId: "handbook-1",
      source: { name: "Docs Site" },
      contentSize: expect.any(Number),
    });
  });

  it("keeps the cursor page and total aligned with the active inventory filter", async () => {
    const failedOlder = await repository.create({ ...baseCreateInput({ title: "failed older" }), status: "failed" });
    const failedNewer = await repository.create({ ...baseCreateInput({ title: "failed newer" }), status: "failed" });
    const readyOldest = await repository.create({ ...baseCreateInput({ title: "ready oldest" }), status: "ready" });
    const readyMiddle = await repository.create({ ...baseCreateInput({ title: "ready middle" }), status: "ready" });
    const readyNewest = await repository.create({ ...baseCreateInput({ title: "ready newest" }), status: "ready" });
    const ordered = [failedOlder, failedNewer, readyOldest, readyMiddle, readyNewest];
    await Promise.all(ordered.map((document, index) => database.query(
      "UPDATE documents SET created_at = $1, updated_at = $1 WHERE id = $2",
      [`2026-09-01T00:00:0${index}.000Z`, document.id],
    )));

    const firstReadyPage = await repository.listInventoryPageByWorkspaceId(workspaceId, {
      status: "ready",
      limit: 1,
    });
    const secondReadyPage = await repository.listInventoryPageByWorkspaceId(workspaceId, {
      status: "ready",
      limit: 1,
      cursor: firstReadyPage.nextCursor!,
    });
    const switchedFilterPage = await repository.listInventoryPageByWorkspaceId(workspaceId, {
      status: "failed",
      limit: 1,
      cursor: firstReadyPage.nextCursor!,
    });

    expect(firstReadyPage).toMatchObject({ total: 3, hasMore: true, documents: [{ id: readyNewest.id }] });
    expect(secondReadyPage).toMatchObject({ total: 3, hasMore: true, documents: [{ id: readyMiddle.id }] });
    // The cursor never carries a total across a changed filter; this result is the failed filter's total.
    expect(switchedFilterPage).toMatchObject({ total: 2, hasMore: true, documents: [{ status: "failed" }] });
  });
});
