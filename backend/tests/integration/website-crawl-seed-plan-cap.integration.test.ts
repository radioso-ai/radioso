import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { WebsiteCrawlJobRepository } from "../../src/db/repositories/websiteCrawlJobRepository.js";
import { WebsiteCrawlJobService } from "../../src/modules/websiteCrawler/jobService.js";
import type { WebsiteCrawlRequest, WebsiteCrawlerProvider } from "../../src/modules/websiteCrawler/provider.js";
import { WebsiteCrawlerService } from "../../src/modules/websiteCrawler/service.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("seeded, plan-capped website crawl (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const repository = new WebsiteCrawlJobRepository(database.kysely);
  const accountId = randomUUID();
  const workspaceId = randomUUID();

  const jobService = (allowance: { limit: number | null; used: number } | null) => new WebsiteCrawlJobService({
    repository,
    dispatcher: { dispatch: vi.fn().mockResolvedValue(undefined) },
    documentIngestionService: { resolveSource: vi.fn().mockResolvedValue(null) } as never,
    assertCrawlUrlAllowed: async () => undefined,
    documentAllowance: { documentAllowance: async () => allowance },
  });

  beforeAll(async () => {
    await database.query(
      `INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)`,
      [accountId, "Seed Cap Test Co", `seed-cap-${accountId}@example.com`, "hash"],
    );
    await database.query(
      `INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)`,
      [workspaceId, accountId, "Seed Cap Workspace", `seed-cap-route-${workspaceId}`],
    );
  });

  beforeEach(async () => {
    await database.query("DELETE FROM website_crawl_jobs WHERE workspace_id = $1", [workspaceId]);
  });

  afterAll(async () => {
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("stores the seeds and the plan's cap on the job, hands them to the crawl, and ends the capped crawl cleanly", async () => {
    const started = await jobService({ limit: 300, used: 20 }).enqueue({
      accountId,
      workspaceId,
      url: "https://stillwater.example",
      limit: 1000,
      seedUrls: ["https://stillwater.example/pricing", "https://other.example/x", "https://stillwater.example/about"],
    });
    expect(started).toMatchObject({ seeded: true, limitedByPlan: true });

    const stored = await repository.findById(started.jobId);
    expect(stored?.limit).toBe(270);
    expect(stored?.checkpoint).toMatchObject({
      queuedUrls: ["https://stillwater.example/pricing", "https://stillwater.example/about"],
      discoveredUrls: [],
      limitedByPlan: true,
    });

    // The worker claims the stored job and runs the crawl from its stored checkpoint and limit.
    await database.query("UPDATE website_crawl_jobs SET available_at = now() - interval '1 minute' WHERE id = $1", [started.jobId]);
    const claimed = await repository.claimById(started.jobId);
    expect(claimed).not.toBeNull();
    const seenByProvider: WebsiteCrawlRequest[] = [];
    const provider: WebsiteCrawlerProvider = {
      name: "fake",
      async crawl(request) {
        seenByProvider.push(request);
        return { provider: "fake", status: "completed", frontierExhausted: false, pages: [] };
      },
    };
    const crawler = new WebsiteCrawlerService({
      provider,
      documentIngestionService: { ingest: vi.fn(), resolveSource: vi.fn().mockResolvedValue({ id: randomUUID() }), updateSourceSyncState: vi.fn() },
      assertCrawlUrlAllowed: async () => undefined,
    });
    const result = await crawler.crawlAndPublish({
      accountId,
      workspaceId,
      url: claimed!.requestedUrl,
      limit: claimed!.limit,
      checkpoint: claimed!.checkpoint,
      onCheckpoint: async (checkpoint) => { await repository.updateCheckpoint(claimed!.id, claimed!.attemptCount, checkpoint); },
    });

    expect(seenByProvider[0].limit).toBe(270);
    expect(seenByProvider[0].checkpoint?.queuedUrls).toEqual([
      "https://stillwater.example/pricing",
      "https://stillwater.example/about",
    ]);
    expect(result).toMatchObject({ outcome: "completed", limitedByPlan: true });

    expect(await repository.markCompleted(claimed!.id, claimed!.attemptCount, result as unknown as Record<string, unknown>)).toBe(true);
    const [summary] = await jobService(null).listForWorkspace(workspaceId);
    expect(summary).toMatchObject({ status: "completed", limit: 270, limitedByPlan: true, failedPageCount: 0 });
  });

  it("refuses a start with nothing left beyond the uploads reserve and queues no job", async () => {
    await expect(jobService({ limit: 300, used: 295 }).enqueue({
      accountId,
      workspaceId,
      url: "https://stillwater.example",
      limit: 1000,
    })).rejects.toMatchObject({ code: "usage_limit_exceeded" });

    await expect(repository.listForWorkspace(workspaceId)).resolves.toEqual([]);
  });

  it("starts an uncapped, unseeded crawl exactly as before when there is no plan", async () => {
    const started = await jobService(null).enqueue({ accountId, workspaceId, url: "https://stillwater.example", limit: 1000 });

    expect(started).toMatchObject({ seeded: false, limitedByPlan: false });
    const stored = await repository.findById(started.jobId);
    expect(stored?.limit).toBe(1000);
    expect(stored?.checkpoint).toMatchObject({ queuedUrls: [], limitedByPlan: false });
  });
});
