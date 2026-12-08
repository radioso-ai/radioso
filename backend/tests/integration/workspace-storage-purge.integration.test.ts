import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { createWorkspaceDeletionHooks } from "../../src/app/composition/workspaceDeletion.js";
import { AccountRepository } from "../../src/db/repositories/accountRepository.js";
import { AuditEventRepository } from "../../src/db/repositories/auditEventRepository.js";
import { BackgroundJobRepository } from "../../src/db/repositories/backgroundJobRepository.js";
import { DocumentStorageOwnerRepository } from "../../src/db/repositories/documentStorageOwnerRepository.js";
import { PersonalCredentialLifecycleRepository } from "../../src/db/repositories/personalCredentialLifecycleRepository.js";
import { WorkspaceRepository } from "../../src/db/repositories/workspaceRepository.js";
import { AuditService } from "../../src/modules/audit/composition.js";
import {
  LocalDocumentStorage,
  WORKSPACE_STORAGE_PURGE_JOB,
  workspaceStoragePurgeHandler,
} from "../../src/modules/documents/composition.js";
import {
  parseWorkspaceStorageSweepArgs,
  runWorkspaceStorageSweepCommand,
} from "../../src/app/cli/workspaceStorageSweepCommand.js";
import type { DocumentStorageAdapter } from "../../src/modules/documents/contracts/index.js";
import {
  BackgroundJobRuntime,
  DefaultBackgroundJobQueue,
  NoopBackgroundJobWake,
} from "../../src/shared/background-jobs/index.js";
import { Database } from "../../src/shared/infra/database.js";
import { createLogger } from "../../src/shared/observability/logger.js";
import { runAllTestMigrations } from "../support/databaseMigrations.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const quietLogger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describeIntegration("workspace stored-file deletion (Postgres)", () => {
  // A database of its own: the sweep's ownership check reads every workspace's documents, so rows
  // another file left behind would decide it.
  const testDatabaseName = `workspace_storage_${randomUUID().replaceAll("-", "")}_test`;
  let database: Database;
  let root: string;
  let storage: LocalDocumentStorage;
  /** The store the worker deletes through; a test can make its deletes fail. */
  let failingDeletes = false;
  let worker: BackgroundJobRuntime;
  let lifecycle: PersonalCredentialLifecycleRepository;
  let rollingBack: PersonalCredentialLifecycleRepository;
  let owners: DocumentStorageOwnerRepository;
  const wake = { requestDrain: vi.fn(async () => {}) };

  beforeAll(async () => {
    const admin = new pg.Pool({ connectionString: integrationDatabaseUrl });
    try {
      await admin.query(`CREATE DATABASE "${testDatabaseName}" TEMPLATE template0`);
    } finally {
      await admin.end();
    }
    const url = new URL(integrationDatabaseUrl);
    url.pathname = `/${testDatabaseName}`;
    url.searchParams.delete("options");
    database = new Database(url.toString());
    await runAllTestMigrations(database);

    root = await fs.mkdtemp(path.join(os.tmpdir(), "radioso-workspace-storage-"));
    storage = new LocalDocumentStorage(root);
    const workerStorage: DocumentStorageAdapter = {
      upload: (input) => storage.upload(input),
      locate: (input) => storage.locate(input),
      read: (input) => storage.read(input),
      delete: async (input) => {
        if (failingDeletes) throw new Error("storage unavailable");
        await storage.delete(input);
      },
      listWorkspaceObjects: (input) => storage.listWorkspaceObjects(input),
      listStoredWorkspaces: (input) => storage.listStoredWorkspaces(input),
      summarizeWorkspaceObjects: (input) => storage.summarizeWorkspaceObjects(input),
    };

    const logger = quietLogger();
    const jobs = new BackgroundJobRepository(database.kysely);
    const queue = new DefaultBackgroundJobQueue({ writer: jobs, wake, logger });
    // These workspaces hold no voice recordings; their hand-off is tested in voice-recording-erasure.
    const hooks = createWorkspaceDeletionHooks({
      queue,
      vendorHeld: () => ({ handOff: async () => ({ afterCommit: async () => undefined }) }),
      vendorAgents: async () => async () => undefined,
    });
    lifecycle = new PersonalCredentialLifecycleRepository(database.kysely, hooks.inTransaction);
    rollingBack = new PersonalCredentialLifecycleRepository(database.kysely, async (trx, workspaceIds, deletion) => {
      await hooks.inTransaction(trx, workspaceIds, deletion);
      throw new Error("deletion failed after the hand-off");
    });
    owners = new DocumentStorageOwnerRepository(database.kysely);
    const audit = new AuditService(createLogger("silent"), new AuditEventRepository(database.kysely));
    worker = new BackgroundJobRuntime({
      store: jobs,
      handlers: [
        workspaceStoragePurgeHandler({ storage: workerStorage, owners, queue, audit, logger }),
      ],
      logger,
    });
  }, 60_000);

  afterAll(async () => {
    await database?.close().catch(() => undefined);
    const admin = new pg.Pool({ connectionString: integrationDatabaseUrl });
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${testDatabaseName}" WITH (FORCE)`);
    } finally {
      await admin.end().catch(() => undefined);
    }
    if (root) await fs.rm(root, { recursive: true, force: true });
  }, 30_000);

  const seedAccount = async (workspaceCount: number) => {
    const account = await new AccountRepository(database.kysely).create({
      name: "Storage",
      email: `storage-${randomUUID()}@example.com`,
      passwordHash: "hash",
    });
    const workspaces = new WorkspaceRepository(database.kysely);
    const workspaceIds: string[] = [];
    for (let index = 0; index < workspaceCount; index += 1) {
      workspaceIds.push((await workspaces.create(account.id, `Storage ${index}`)).id);
    }
    return { accountId: account.id, workspaceIds };
  };

  /** Uploads a file the way an import does and records the document row that points at it. */
  const uploadDocument = async (workspaceId: string) => {
    const stored = await storage.upload({
      workspaceId,
      documentId: randomUUID(),
      filename: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("stored file"),
    });
    await database.query(
      `INSERT INTO documents (id, title, source_content, markdown_content, status, workspace_id, source_kind,
         source_storage_bucket, source_storage_object)
       VALUES ($1, 'Notes', '', '', 'ready', $2, 'uploaded_file', $3, $4)`,
      [randomUUID(), workspaceId, stored.bucket, stored.objectPath],
    );
    return stored;
  };

  const storedObjects = (workspaceId: string) => storage.listWorkspaceObjects({ workspaceId, limit: 100 });

  /** The purge a deletion handed off, under its origin-and-workspace key. */
  const purgeJobs = (workspaceId: string) =>
    database.query<{ id: string; status: string; attempts: number; last_error: string | null }>(
      "SELECT id, status, attempts, last_error FROM background_jobs WHERE kind = $1 AND idempotency_key = $2",
      [WORKSPACE_STORAGE_PURGE_JOB.kind, `workspace_deletion:${workspaceId}`],
    );

  const deletionAudits = (workspaceId: string) =>
    database.query<{ account_id: string | null; workspace_id: string | null; metadata_json: Record<string, unknown> }>(
      `SELECT account_id, workspace_id, metadata_json FROM audit_events
       WHERE event_type = 'workspace.stored_files.deleted' AND metadata_json->>'deletedWorkspaceId' = $1`,
      [workspaceId],
    );

  const workspaceDeletedEvent = (accountId: string) => ({
    accountId,
    workspaceId: null,
    eventType: "workspace.deleted",
    eventStatus: "success" as const,
    metadata: {},
  });

  it("commits a workspace's stored-file purge with its deletion, and the worker deletes the files after the commit", async () => {
    const { accountId, workspaceIds: [deleted, kept] } = await seedAccount(2);
    await uploadDocument(deleted);
    await uploadDocument(deleted);
    await uploadDocument(kept);

    wake.requestDrain.mockClear();
    expect(await lifecycle.deleteWorkspace({ accountId, workspaceId: deleted, auditEvent: workspaceDeletedEvent(accountId) }))
      .toBe(true);

    // The deletion handed the files off and woke the worker once it committed; it did not delete them inline.
    expect(await purgeJobs(deleted)).toEqual([expect.objectContaining({ status: "pending" })]);
    expect(wake.requestDrain).toHaveBeenCalledTimes(1);
    expect(await storedObjects(deleted)).toHaveLength(2);

    await worker.drain({ maxJobs: 10 });

    expect(await storedObjects(deleted)).toEqual([]);
    expect(await storedObjects(kept)).toHaveLength(1);
    expect(await purgeJobs(deleted)).toEqual([]);
    expect(await deletionAudits(deleted)).toEqual([
      { account_id: null, workspace_id: null, metadata_json: expect.objectContaining({ deletedObjectCount: 2 }) },
    ]);
  });

  it("deletes the workspace's document image rows with it, released ones included, and leaves another workspace's", async () => {
    const { accountId, workspaceIds: [deleted, kept] } = await seedAccount(2);
    const insertImage = async (workspaceId: string, documentId: string | null, sourceUrl: string) => {
      await database.query(
        `INSERT INTO document_images (workspace_id, document_id, role, position, source_url, alt, caption)
         VALUES ($1, $2, 'primary', 0, $3, 'The cover', 'A caption')`,
        [workspaceId, documentId, sourceUrl],
      );
    };
    const documentOf = async (workspaceId: string) => {
      const id = randomUUID();
      await database.query(
        `INSERT INTO documents (id, title, source_content, markdown_content, status, workspace_id) VALUES ($1, 'Page', '', '', 'ready', $2)`,
        [id, workspaceId],
      );
      return id;
    };
    await insertImage(deleted, await documentOf(deleted), "https://shop.example/cover.jpg");
    await insertImage(deleted, null, "https://shop.example/released.jpg");
    await insertImage(kept, await documentOf(kept), "https://shop.example/kept.jpg");

    expect(await lifecycle.deleteWorkspace({ accountId, workspaceId: deleted, auditEvent: workspaceDeletedEvent(accountId) }))
      .toBe(true);

    const imagesOf = (workspaceId: string) =>
      database.query<{ source_url: string }>("SELECT source_url FROM document_images WHERE workspace_id = $1", [workspaceId]);
    expect(await imagesOf(deleted)).toEqual([]);
    expect(await imagesOf(kept)).toEqual([{ source_url: "https://shop.example/kept.jpg" }]);
  });

  it("hands nothing off when the deletion rolls back, so every file stays with its workspace", async () => {
    const { accountId, workspaceIds: [workspaceId] } = await seedAccount(2);
    await uploadDocument(workspaceId);

    wake.requestDrain.mockClear();
    await expect(rollingBack.deleteWorkspace({ accountId, workspaceId, auditEvent: workspaceDeletedEvent(accountId) }))
      .rejects.toThrow();
    expect(wake.requestDrain).not.toHaveBeenCalled();

    expect(await owners.existingWorkspaceIds([workspaceId])).toEqual(new Set([workspaceId]));
    expect(await purgeJobs(workspaceId)).toEqual([]);
    expect(await storedObjects(workspaceId)).toHaveLength(1);
  });

  it("keeps a purge whose deletes failed queued, and retries it until the files are gone", async () => {
    const { accountId, workspaceIds: [workspaceId] } = await seedAccount(2);
    await uploadDocument(workspaceId);
    await lifecycle.deleteWorkspace({ accountId, workspaceId, auditEvent: workspaceDeletedEvent(accountId) });

    failingDeletes = true;
    try {
      await worker.drain({ maxJobs: 10 });
    } finally {
      failingDeletes = false;
    }

    const [waiting] = await purgeJobs(workspaceId);
    expect(waiting).toMatchObject({ status: "pending", attempts: 1 });
    expect(waiting.last_error).toBeTruthy();
    expect(await storedObjects(workspaceId)).toHaveLength(1);

    await database.query("UPDATE background_jobs SET available_at = now() WHERE id = $1", [waiting.id]);
    await worker.drain({ maxJobs: 10 });

    expect(await storedObjects(workspaceId)).toEqual([]);
    expect(await purgeJobs(workspaceId)).toEqual([]);
  });

  it("hands off a purge for every workspace of a deleted organization", async () => {
    const { accountId, workspaceIds } = await seedAccount(2);
    for (const workspaceId of workspaceIds) await uploadDocument(workspaceId);

    expect(await lifecycle.deleteAccount({
      accountId,
      auditEvent: { accountId, eventType: "account.delete", eventStatus: "success", metadata: {} },
    })).toBe(true);
    await worker.drain({ maxJobs: 10 });

    for (const workspaceId of workspaceIds) {
      expect(await storedObjects(workspaceId)).toEqual([]);
      expect(await deletionAudits(workspaceId)).toEqual([
        expect.objectContaining({ metadata_json: expect.objectContaining({ deletedObjectCount: 1 }) }),
      ]);
    }
  });

  it("the sweep script queues purges for the files of workspaces this database no longer has, and keeps every live one", async () => {
    const { workspaceIds: [live] } = await seedAccount(1);
    await uploadDocument(live);
    const orphaned = randomUUID();
    const left = await storage.upload({ workspaceId: orphaned, documentId: randomUUID(), filename: "a", mimeType: "text/plain", buffer: Buffer.from("a") });
    // Left behind two days ago: the sweep keeps a prefix whose newest object is under a day old.
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1_000);
    await fs.utimes(path.join(root, left.objectPath), twoDaysAgo, twoDaysAgo);

    const auditEvents = new AuditEventRepository(database.kysely);
    const lines: string[] = [];
    const sweep = (argv: string[]) => runWorkspaceStorageSweepCommand(parseWorkspaceStorageSweepArgs(argv), {
      storage,
      owners,
      queue: new DefaultBackgroundJobQueue({
        writer: new BackgroundJobRepository(database.kysely),
        wake: new NoopBackgroundJobWake(),
        logger: quietLogger(),
      }),
      audit: { record: async (event) => { await auditEvents.create(event); } },
      print: (line) => lines.push(line),
    });

    // Every other workspace this file left files for still exists, so the one orphan is the count.
    expect(await sweep([])).toEqual({ exitCode: 0 });
    expect(lines.join("\n")).toMatch(/Orphaned workspaces: 1 \(1 objects\)/);
    expect(await sweep(["--apply", "--expect-orphans", "1"])).toEqual({ exitCode: 0 });
    await worker.drain({ maxJobs: 10 });

    expect(await storedObjects(orphaned)).toEqual([]);
    expect(await database.query(
      "SELECT metadata_json FROM audit_events WHERE event_type = 'workspace.stored_files.sweep_queued'",
    )).toEqual([{ metadata_json: expect.objectContaining({ origin: "cli", queuedPurgeCount: 1 }) }]);
    expect(await storedObjects(live)).toHaveLength(1);
    expect(await deletionAudits(orphaned)).toEqual([
      expect.objectContaining({ metadata_json: expect.objectContaining({ deletedObjectCount: 1 }) }),
    ]);
  });

  it("reads which workspaces still exist and which of them hold uploaded files", async () => {
    const { workspaceIds: [withFile, withoutFile] } = await seedAccount(2);
    await uploadDocument(withFile);
    const gone = randomUUID();

    expect(await owners.existingWorkspaceIds([withFile, withoutFile, gone])).toEqual(new Set([withFile, withoutFile]));
    expect(await owners.existingWorkspaceIds([])).toEqual(new Set());
    const holding = await owners.workspacesWithUploadedFiles(1_000);
    expect(holding).toContain(withFile);
    expect(holding).not.toContain(withoutFile);
    expect(await owners.workspacesWithUploadedFiles(1)).toHaveLength(1);
  });
});
