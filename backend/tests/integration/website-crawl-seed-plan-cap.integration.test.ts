import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { crawlAllowanceFromCapacity } from "../../src/app/composition/websiteCrawlAllowance.js";
import { DocumentSourceRepository } from "../../src/db/repositories/documentSourceRepository.js";
import { WebsiteCrawlJobRepository } from "../../src/db/repositories/websiteCrawlJobRepository.js";
import { WebsiteCrawlJobService } from "../../src/modules/websiteCrawler/jobService.js";
import type { WebsiteCrawlPage, WebsiteCrawlRequest, WebsiteCrawlerProvider } from "../../src/modules/websiteCrawler/provider.js";
import { WebsiteCrawlerService } from "../../src/modules/websiteCrawler/service.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

// The plan holds PLAN_LIMIT documents for the account; every document the crawl or an upload stores
// is a real row, and ingestion refuses the way the plan does once the rows reach the limit.
describeIntegration("seeded, plan-capped website crawl (Postgres)", () => {
  const PLAN_LIMIT = 20;
  const site = "https://stillwater.example";
  const database = new Database(integrationDatabaseUrl);
  const repository = new WebsiteCrawlJobRepository(database.kysely);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const sourceId = randomUUID();
  const pagesOnTheSite = 40;
  const page = (n: number): WebsiteCrawlPage => ({
    sourceUrl: `${site}/p${n}`,
    canonicalUrl: `${site}/p${n}`,
    title: `p${n}`,
    content: `The p${n} page.`,
    metadata: {},
  });

  const storedDocuments = async (where = ""): Promise<number> => {
    const [row] = await database.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM documents WHERE workspace_id = $1 ${where}`,
      [workspaceId],
    );
    return Number(row.count);
  };
  const upload = async (): Promise<void> => {
    await database.query(
      `INSERT INTO documents (id, workspace_id, title, source_content, markdown_content, status) VALUES ($1, $2, 'upload', 'x', 'x', 'ready')`,
      [randomUUID(), workspaceId],
    );
  };

  const sources = new DocumentSourceRepository(database.kysely);
  const ingestion = {
    findWebsiteSource: async ({ url }: { url: string }) =>
      sources.findByExternalId({ workspaceId, kind: "website", externalId: url }),
    resolveSource: async (input: { source: { id: string } | { url: string } }) =>
      "id" in input.source
        ? { id: input.source.id }
        : sources.upsertByExternalId({ workspaceId, kind: "website", name: input.source.url, externalId: input.source.url }),
    updateSourceSyncState: vi.fn().mockResolvedValue(undefined),
    reapMissingPages: vi.fn(),
    ingest: async (input: { externalDocumentId: string }) => {
      const [existing] = await database.query<{ id: string }>(
        "SELECT id FROM documents WHERE workspace_id = $1 AND source_id = $2 AND external_document_id = $3",
        [workspaceId, sourceId, input.externalDocumentId],
      );
      if (existing) return { documentId: existing.id, status: "ready" };
      if (await storedDocuments() >= PLAN_LIMIT) {
        throw Object.assign(new Error("Usage limit exceeded"), {
          code: "usage_limit_exceeded",
          statusCode: 429,
          details: { resource: "stored_documents", limit: PLAN_LIMIT, used: PLAN_LIMIT },
        });
      }
      const id = randomUUID();
      await database.query(
        `INSERT INTO documents (id, workspace_id, source_id, external_document_id, title, source_content, markdown_content, status)
         VALUES ($1, $2, $3, $4, $4, 'x', 'x', 'queued')`,
        [id, workspaceId, sourceId, input.externalDocumentId],
      );
      return { documentId: id, status: "queued" };
    },
  };

  const jobs = new WebsiteCrawlJobService({
    repository,
    dispatcher: { dispatch: vi.fn().mockResolvedValue(undefined) },
    documentIngestionService: ingestion as never,
    assertCrawlUrlAllowed: async () => undefined,
    documentAllowance: crawlAllowanceFromCapacity({
      capacity: {
        getDocumentCapacityUsage: async () => ({
          storedDocuments: { used: await storedDocuments(), limit: PLAN_LIMIT },
          storedIndexedBytes: { used: 0, limit: null },
          monthlyIndexedBytes: { used: 0, limit: null },
        }),
      },
      sources,
    }),
  });

  const seenByProvider: WebsiteCrawlRequest[] = [];
  // A site of `pagesOnTheSite` pages whose provider hands over every page it is allowed to.
  const provider: WebsiteCrawlerProvider = {
    name: "fake",
    async crawl(request) {
      seenByProvider.push(request);
      const pages = Array.from({ length: pagesOnTheSite }, (_, n) => page(n));
      return { provider: "fake", status: "completed", frontierExhausted: false, pages };
    },
  };

  /** What the crawl worker does with a queued job: claim it, run it from its stored limit and checkpoint, store the result. */
  const runJob = async (jobId: string) => {
    await database.query("UPDATE website_crawl_jobs SET available_at = now() - interval '1 minute' WHERE id = $1", [jobId]);
    const claimed = (await repository.claimById(jobId))!;
    const crawler = new WebsiteCrawlerService({ provider, documentIngestionService: ingestion as never, assertCrawlUrlAllowed: async () => undefined });
    const result = await crawler.crawlAndPublish({
      accountId,
      workspaceId,
      sourceId,
      url: claimed.requestedUrl,
      limit: claimed.limit,
      checkpoint: claimed.checkpoint,
      onCheckpoint: async (checkpoint) => { await repository.updateCheckpoint(claimed.id, claimed.attemptCount, checkpoint); },
    });
    await repository.markCompleted(claimed.id, claimed.attemptCount, result as unknown as Record<string, unknown>);
    return { claimed, result };
  };
  const summaryOf = async (jobId: string) => (await jobs.listForWorkspace(workspaceId)).find((job) => job.id === jobId)!;

  beforeAll(async () => {
    await database.query(
      `INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)`,
      [accountId, "Seed Cap Test Co", `seed-cap-${accountId}@example.com`, "hash"],
    );
    await database.query(
      `INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)`,
      [workspaceId, accountId, "Seed Cap Workspace", `seed-cap-route-${workspaceId}`],
    );
    await database.query(
      `INSERT INTO document_sources (id, workspace_id, kind, name, external_id, config, metadata) VALUES ($1, $2, 'website', 'Stillwater', $3, '{}'::jsonb, '{}'::jsonb)`,
      [sourceId, workspaceId, site],
    );
  });

  beforeEach(async () => {
    seenByProvider.length = 0;
    await database.query("DELETE FROM website_crawl_jobs WHERE workspace_id = $1", [workspaceId]);
    await database.query("DELETE FROM documents WHERE workspace_id = $1", [workspaceId]);
  });

  afterAll(async () => {
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("stores the seeds and the cap on the job, reads the seeds first, and ends a capped crawl cleanly at the plan's room", async () => {
    for (let n = 0; n < 12; n += 1) await upload();

    const started = await jobs.enqueue({
      accountId,
      workspaceId,
      url: site,
      limit: 1000,
      seedUrls: [`${site}/p3`, "https://other.example/x", `${site}/p1`],
    });
    expect(started).toMatchObject({ seeded: true, limitedByPlan: true });
    expect((await repository.findById(started.jobId))?.checkpoint).toMatchObject({
      queuedUrls: [`${site}/p3`, `${site}/p1`],
      discoveredUrls: [],
      limitedByPlan: true,
    });

    const { claimed, result } = await runJob(started.jobId);

    expect(claimed.limit).toBe(PLAN_LIMIT - 12);
    expect(seenByProvider[0].checkpoint?.queuedUrls).toEqual([`${site}/p3`, `${site}/p1`]);
    expect(result).toMatchObject({ outcome: "completed", accepted: 8, failed: 0, limitedByPlan: true });
    expect(await storedDocuments("AND source_id IS NOT NULL")).toBe(8);
    expect(await summaryOf(started.jobId)).toMatchObject({ status: "completed", limit: 8, limitedByPlan: true, failedPageCount: 0 });
  });

  it("ends cleanly, limited by plan, when uploads take the room mid-crawl, keeping the pages it stored", async () => {
    const started = await jobs.enqueue({ accountId, workspaceId, url: site, limit: 1000 });
    expect((await repository.findById(started.jobId))?.limit).toBe(PLAN_LIMIT);
    // Room for the whole plan when the job was queued; ten uploads land before the worker runs it.
    for (let n = 0; n < 10; n += 1) await upload();

    const { result } = await runJob(started.jobId);

    expect(result).toMatchObject({ outcome: "completed", accepted: 10, failed: 0, limitedByPlan: true });
    expect(await storedDocuments()).toBe(PLAN_LIMIT);
    expect(ingestion.updateSourceSyncState).not.toHaveBeenCalledWith(expect.objectContaining({ status: "failure" }));
    expect(await summaryOf(started.jobId)).toMatchObject({ status: "completed", limitedByPlan: true, lastError: null });
  });

  it("runs a recrawl of the source after a capped crawl, and a re-posted URL, at the pages the source stores plus what remains", async () => {
    for (let n = 0; n < 12; n += 1) await upload();
    const first = await jobs.enqueue({ accountId, workspaceId, url: site, limit: 1000 });
    await runJob(first.jobId);
    expect(await storedDocuments()).toBe(PLAN_LIMIT); // the plan is now full: 12 uploads and 8 pages

    const recrawl = await jobs.enqueueForSource({ accountId, workspaceId, sourceId, url: site, limit: 1000, trigger: "scheduled" });
    expect((await repository.findById(recrawl.jobId))?.limit).toBe(8);
    await runJob(recrawl.jobId);

    const reposted = await jobs.enqueue({ accountId, workspaceId, url: site, limit: 1000 });
    expect((await repository.findById(reposted.jobId))?.limit).toBe(8);
    expect(await storedDocuments("AND source_id IS NOT NULL")).toBe(8);
  });

  it("holds back a start's reserve: the job stops that far short of the plan's room, limited by plan", async () => {
    const started = await jobs.enqueue({ accountId, workspaceId, url: site, limit: 1000, reserveDocuments: 5 });
    expect(started.limitedByPlan).toBe(true);
    expect((await repository.findById(started.jobId))?.limit).toBe(PLAN_LIMIT - 5);

    const { result } = await runJob(started.jobId);

    expect(result).toMatchObject({ outcome: "completed", accepted: PLAN_LIMIT - 5, limitedByPlan: true });
    expect(await summaryOf(started.jobId)).toMatchObject({ status: "completed", limitedByPlan: true });
    // The documents the reserve held back are still free for uploads.
    expect(await storedDocuments()).toBe(PLAN_LIMIT - 5);
  });

  it("runs an onboarding start on the source's saved patterns and limit, and leaves the saved settings as they were", async () => {
    const saved = { url: site, limit: 6, policy: { includeUrlPatterns: ["/p"], excludeUrlPatterns: ["/p9"], preserveContentLinks: false } };
    await database.query("UPDATE document_sources SET config = $2::jsonb WHERE id = $1", [sourceId, JSON.stringify(saved)]);
    const resolveSource = vi.spyOn(ingestion, "resolveSource");

    const started = await jobs.enqueueOnSavedSettings({ accountId, workspaceId, url: site, limit: 1000, seedUrls: [`${site}/p3`], reserveDocuments: 5 });

    const job = await repository.findById(started.jobId);
    expect(job).toMatchObject({ limit: 6, policy: saved.policy });
    expect(job?.checkpoint?.queuedUrls).toEqual([`${site}/p3`]);
    expect(resolveSource).not.toHaveBeenCalled();
    const [{ config }] = await database.query<{ config: unknown }>("SELECT config FROM document_sources WHERE id = $1", [sourceId]);
    expect(config).toEqual(saved);
    resolveSource.mockRestore();
    await database.query("UPDATE document_sources SET config = '{}'::jsonb WHERE id = $1", [sourceId]);
  });

  it("refuses a start for a new site when the plan is full, and leaves no source row behind", async () => {
    for (let n = 0; n < PLAN_LIMIT; n += 1) await upload();
    const [{ count: before }] = await database.query<{ count: string }>("SELECT count(*)::text AS count FROM document_sources WHERE workspace_id = $1", [workspaceId]);

    await expect(jobs.enqueue({ accountId, workspaceId, url: "https://other.example", limit: 1000 }))
      .rejects.toMatchObject({ code: "usage_limit_exceeded", details: { resource: "stored_documents" } });

    const [{ count: after }] = await database.query<{ count: string }>("SELECT count(*)::text AS count FROM document_sources WHERE workspace_id = $1", [workspaceId]);
    expect(after).toBe(before);
    await expect(repository.listForWorkspace(workspaceId)).resolves.toEqual([]);
  });
});
