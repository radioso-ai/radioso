import { describe, expect, it, vi } from "vitest";

import { InMemoryDocumentSourceRepository } from "../../support/fakes.js";
import { WebsiteCrawlJobService } from "../../../src/modules/websiteCrawler/jobService.js";

describe("website crawl job service", () => {
  it("enqueues an existing source without re-identifying it from the URL or replacing its config", async () => {
    const sourceId = "33333333-3333-4333-8333-333333333333";
    const createForSource = vi.fn().mockImplementation(async (input) => ({
      job: { id: "11111111-1111-4111-8111-111111111111", ...input },
      created: true,
    }));
    const dispatch = vi.fn().mockResolvedValue(undefined);
    const resolveSource = vi.fn().mockRejectedValue(new Error("URL source resolution would replace config"));
    const service = new WebsiteCrawlJobService({
      repository: { createForSource } as never,
      dispatcher: { dispatch },
      documentIngestionService: { resolveSource } as never,
      assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
    });

    await expect(service.enqueueForSource({
      accountId: "44444444-4444-4444-8444-444444444444",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      sourceId,
      url: "https://example.com/search?apiKey=secret",
      limit: 3,
      trigger: "scheduled",
    })).resolves.toMatchObject({ sourceId, status: "queued" });

    expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "22222222-2222-4222-8222-222222222222",
      sourceId,
      requestedUrl: "https://example.com/search?apiKey=secret",
      trigger: "scheduled",
    }));
    expect(resolveSource).not.toHaveBeenCalled();
  });

  it("does not enqueue when the existing source cannot be resolved in the workspace", async () => {
    const createForSource = vi.fn().mockResolvedValue(null);
    const dispatch = vi.fn();
    const publisher = { enqueue: vi.fn() };
    const service = new WebsiteCrawlJobService({
      repository: { createForSource } as never,
      dispatcher: { dispatch },
      documentIngestionService: {} as never,
      assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
      publisher,
    });

    await expect(service.enqueueForSource({
      workspaceId: "workspace-1",
      sourceId: "source-from-another-workspace",
      url: "https://example.com",
      limit: 3,
    })).rejects.toThrow("Source not found");

    expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: "workspace-1",
      sourceId: "source-from-another-workspace",
    }));
    expect(publisher.enqueue).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("creates a durable job for the URL's source before dispatching a crawl notification", async () => {
    const createForSource = vi.fn().mockResolvedValue({
      job: {
        id: "11111111-1111-4111-8111-111111111111",
        workspaceId: "22222222-2222-4222-8222-222222222222",
        sourceId: "33333333-3333-4333-8333-333333333333",
        requestedUrl: "https://example.com",
      },
      created: true,
    });
    const dispatch = vi.fn().mockResolvedValue(undefined);
    const resolveSource = vi.fn().mockResolvedValue({ id: "33333333-3333-4333-8333-333333333333" });
    const service = new WebsiteCrawlJobService({
      repository: { createForSource } as never,
      dispatcher: { dispatch },
      documentIngestionService: { resolveSource } as never,
      assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
    });

    const result = await service.enqueue({
      accountId: "44444444-4444-4444-8444-444444444444",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      url: "https://example.com/",
      limit: 3,
    });

    expect(createForSource).toHaveBeenCalledWith({
      accountId: "44444444-4444-4444-8444-444444444444",
      workspaceId: "22222222-2222-4222-8222-222222222222",
      sourceId: "33333333-3333-4333-8333-333333333333",
      requestedUrl: "https://example.com",
      limit: 3,
      policy: {
        includeUrlPatterns: [],
        excludeUrlPatterns: [],
        preserveContentLinks: true,
      },
      trigger: "manual",
    });
    expect(dispatch).toHaveBeenCalledWith({
      jobId: "11111111-1111-4111-8111-111111111111",
      workspaceId: "22222222-2222-4222-8222-222222222222",
    });
    expect(result).toEqual({
      jobId: "11111111-1111-4111-8111-111111111111",
      sourceId: "33333333-3333-4333-8333-333333333333",
      requestedUrl: "https://example.com",
      status: "queued",
      seeded: false,
      limitedByPlan: false,
    });
  });

  it("publishes lifecycle changes after each affected repository result", async () => {
    const order: string[] = [];
    const publisher = {
      enqueue: vi.fn((workspaceId: string, changeKinds: readonly string[]) => {
        order.push(`publish:${changeKinds.join(",")}`);
        void workspaceId;
        return { accepted: true as const, coalesced: false };
      }),
    };
    const repository = {
      createForSource: vi.fn().mockImplementation(async () => {
        order.push("create");
        return { job: { id: "job-1", workspaceId: "ws-1", sourceId: "source-1", requestedUrl: "https://example.com" }, created: true };
      }),
      deleteById: vi.fn().mockImplementation(async () => {
        order.push("delete");
        return true;
      }),
      findByIdAndWorkspaceId: vi.fn().mockResolvedValue({ id: "job-1", workspaceId: "ws-1", sourceId: "source-1", status: "completed" }),
      pauseBySourceId: vi.fn().mockResolvedValue([{ id: "job-1", workspaceId: "ws-1", sourceId: "source-1", status: "paused" }]),
      resumePausedBySourceId: vi.fn().mockResolvedValue({
        resumedJobs: [{ id: "job-1", workspaceId: "ws-1", sourceId: "source-1", status: "queued" }],
        pendingResumeJobCount: 0,
      }),
      cancelBySourceId: vi.fn().mockResolvedValue(1),
    };
    const dispatch = vi.fn().mockImplementation(async () => { order.push("dispatch"); });
    const service = new WebsiteCrawlJobService({
      repository: repository as never,
      dispatcher: { dispatch },
      documentIngestionService: { resolveSource: vi.fn().mockResolvedValue({ id: "source-1" }) } as never,
      publisher,
      assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
    });

    await service.enqueue({ workspaceId: "ws-1", url: "https://example.com", limit: 1 });
    await service.pauseJobsForSource({ workspaceId: "ws-1", sourceId: "source-1" });
    await service.resumeJobsForSource({ workspaceId: "ws-1", sourceId: "source-1" });
    await service.cancelJobsForSource({ workspaceId: "ws-1", sourceId: "source-1" });
    await service.deleteJob({ workspaceId: "ws-1", jobId: "job-1" });

    expect(publisher.enqueue).toHaveBeenCalledTimes(5);
    expect(publisher.enqueue).toHaveBeenNthCalledWith(1, "ws-1", ["crawl.status_changed"]);
    expect(publisher.enqueue).toHaveBeenNthCalledWith(2, "ws-1", ["crawl.status_changed"]);
    expect(publisher.enqueue).toHaveBeenNthCalledWith(3, "ws-1", ["crawl.status_changed"]);
    expect(publisher.enqueue).toHaveBeenNthCalledWith(4, "ws-1", ["crawl.status_changed"]);
    expect(publisher.enqueue).toHaveBeenNthCalledWith(5, "ws-1", ["crawl.status_changed"]);
    expect(order.indexOf("publish:crawl.status_changed")).toBeGreaterThan(order.indexOf("create"));
    expect(order.indexOf("publish:crawl.status_changed")).toBeLessThan(order.indexOf("dispatch"));
  });

  it("stays silent for no-op source transitions", async () => {
    const publisher = { enqueue: vi.fn() };
    const service = new WebsiteCrawlJobService({
      repository: {
        pauseBySourceId: vi.fn().mockResolvedValue([]),
        resumePausedBySourceId: vi.fn().mockResolvedValue({ resumedJobs: [], pendingResumeJobCount: 0 }),
        cancelBySourceId: vi.fn().mockResolvedValue(0),
      } as never,
      dispatcher: { dispatch: vi.fn() },
      documentIngestionService: {} as never,
      publisher,
    });

    await service.pauseJobsForSource({ workspaceId: "ws-1", sourceId: "source-1" });
    await service.resumeJobsForSource({ workspaceId: "ws-1", sourceId: "source-1" });
    await service.cancelJobsForSource({ workspaceId: "ws-1", sourceId: "source-1" });

    expect(publisher.enqueue).not.toHaveBeenCalled();
  });

  it("lists workspace jobs as summaries with documentCount derived from result_json", async () => {
    const baseRecord = {
      id: "11111111-1111-4111-8111-111111111111",
      accountId: null,
      workspaceId: "ws-1",
      sourceId: "src-1",
      requestedUrl: "https://example.com",
      limit: 10,
      status: "completed" as const,
      attemptCount: 1,
      lastError: null,
      availableAt: new Date("2026-05-11T10:00:00.000Z"),
      claimedAt: null,
      completedAt: new Date("2026-05-11T10:05:00.000Z"),
      createdAt: new Date("2026-05-11T10:00:00.000Z"),
      updatedAt: new Date("2026-05-11T10:05:00.000Z"),
    };

    const records = [
      { ...baseRecord, id: "j-1", result: { documentCount: 3, accepted: 5 } },
      { ...baseRecord, id: "j-2", result: { accepted: 7 } },
      { ...baseRecord, id: "j-3", status: "failed" as const, lastError: "boom", result: null, completedAt: null },
      { ...baseRecord, id: "j-4", status: "queued" as const, result: null, completedAt: null },
    ];
    const listForWorkspace = vi.fn().mockResolvedValue(records);

    const service = new WebsiteCrawlJobService({
      repository: { listForWorkspace } as never,
      dispatcher: { dispatch: vi.fn() },
      documentIngestionService: {} as never,
    });

    const summaries = await service.listForWorkspace("ws-1", { sinceMinutes: 15, status: "completed", limit: 4 });

    expect(listForWorkspace).toHaveBeenCalledWith("ws-1", expect.objectContaining({
      status: "completed",
      limit: 4,
    }));
    const sinceArg = listForWorkspace.mock.calls[0][1].since as Date;
    expect(sinceArg).toBeInstanceOf(Date);
    expect(Date.now() - sinceArg.getTime()).toBeGreaterThanOrEqual(15 * 60_000 - 5_000);

    expect(summaries.map((job) => ({ id: job.id, documentCount: job.documentCount, status: job.status, lastError: job.lastError }))).toEqual([
      { id: "j-1", documentCount: 3, status: "completed", lastError: null },
      { id: "j-2", documentCount: 7, status: "completed", lastError: null },
      { id: "j-3", documentCount: null, status: "failed", lastError: "boom" },
      { id: "j-4", documentCount: null, status: "queued", lastError: null },
    ]);
    expect(summaries[0].createdAt).toBe("2026-05-11T10:00:00.000Z");
    expect(summaries[2].completedAt).toBeNull();
    expect(summaries[0].skippedPageCount).toBeNull();
  });

  it("pauses and resumes crawl jobs for a source", async () => {
    const pausedJob = {
      id: "job-paused",
      workspaceId: "ws-1",
      sourceId: "source-1",
      status: "paused",
    };
    const resumedJob = {
      id: "job-resumed",
      workspaceId: "ws-1",
      sourceId: "source-1",
      status: "queued",
    };
    const pauseBySourceId = vi.fn().mockResolvedValue([pausedJob]);
    const resumePausedBySourceId = vi.fn().mockResolvedValue({
      resumedJobs: [resumedJob],
      pendingResumeJobCount: 0,
    });
    const dispatch = vi.fn().mockResolvedValue(undefined);
    const service = new WebsiteCrawlJobService({
      repository: { pauseBySourceId, resumePausedBySourceId } as never,
      dispatcher: { dispatch },
      documentIngestionService: {} as never,
    });

    await expect(service.pauseJobsForSource({
      workspaceId: "ws-1",
      sourceId: "source-1",
    })).resolves.toEqual({ pausedJobCount: 1 });
    expect(pauseBySourceId).toHaveBeenCalledWith("source-1", "ws-1");

    await expect(service.resumeJobsForSource({
      workspaceId: "ws-1",
      sourceId: "source-1",
    })).resolves.toEqual({
      resumedJobCount: 1,
      pendingResumeJobCount: 0,
      resumeDispatchFailureCount: 0,
    });
    expect(resumePausedBySourceId).toHaveBeenCalledWith("source-1", "ws-1");
    expect(dispatch).toHaveBeenCalledWith({
      jobId: "job-resumed",
      workspaceId: "ws-1",
    });
  });

  it("only counts resumed source jobs whose dispatch notification succeeds", async () => {
    const warn = vi.fn();
    const resumePausedBySourceId = vi.fn().mockResolvedValue({
      resumedJobs: [
        {
          id: "job-resumed",
          workspaceId: "ws-1",
          sourceId: "source-1",
          status: "queued",
        },
        {
          id: "job-not-dispatched",
          workspaceId: "ws-1",
          sourceId: "source-1",
          status: "queued",
        },
      ],
      pendingResumeJobCount: 1,
    });
    const dispatch = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("queue offline"));
    const service = new WebsiteCrawlJobService({
      repository: { resumePausedBySourceId } as never,
      dispatcher: { dispatch },
      documentIngestionService: {} as never,
      logger: { warn },
    });

    await expect(service.resumeJobsForSource({
      workspaceId: "ws-1",
      sourceId: "source-1",
    })).resolves.toEqual({
      resumedJobCount: 1,
      pendingResumeJobCount: 1,
      resumeDispatchFailureCount: 1,
    });
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("lists without a since filter when sinceMinutes is omitted", async () => {
    const listForWorkspace = vi.fn().mockResolvedValue([]);
    const service = new WebsiteCrawlJobService({
      repository: { listForWorkspace } as never,
      dispatcher: { dispatch: vi.fn() },
      documentIngestionService: {} as never,
    });

    await service.listForWorkspace("ws-1");

    expect(listForWorkspace.mock.calls[0][1]).toEqual({ status: undefined, since: undefined, limit: undefined });
  });

  it("deleteJob removes a terminal job after confirming workspace ownership", async () => {
    const findByIdAndWorkspaceId = vi.fn().mockResolvedValue({
      id: "job-1",
      workspaceId: "ws-1",
      status: "completed",
    });
    const deleteById = vi.fn().mockResolvedValue(true);

    const service = new WebsiteCrawlJobService({
      repository: { findByIdAndWorkspaceId, deleteById } as never,
      dispatcher: { dispatch: vi.fn() },
      documentIngestionService: {} as never,
    });

    await service.deleteJob({ workspaceId: "ws-1", jobId: "job-1" });

    expect(findByIdAndWorkspaceId).toHaveBeenCalledWith("job-1", "ws-1");
    expect(deleteById).toHaveBeenCalledWith("job-1", "ws-1");
  });

  it("deleteJob throws notFound when the job is missing", async () => {
    const findByIdAndWorkspaceId = vi.fn().mockResolvedValue(null);
    const service = new WebsiteCrawlJobService({
      repository: { findByIdAndWorkspaceId, deleteById: vi.fn() } as never,
      dispatcher: { dispatch: vi.fn() },
      documentIngestionService: {} as never,
    });

    await expect(service.deleteJob({ workspaceId: "ws-1", jobId: "missing" })).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("deleteJob throws notFound when the job belongs to another workspace", async () => {
    const findByIdAndWorkspaceId = vi.fn().mockResolvedValue(null);
    const deleteById = vi.fn();
    const service = new WebsiteCrawlJobService({
      repository: { findByIdAndWorkspaceId, deleteById } as never,
      dispatcher: { dispatch: vi.fn() },
      documentIngestionService: {} as never,
    });

    await expect(service.deleteJob({ workspaceId: "ws-1", jobId: "job-1" })).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(findByIdAndWorkspaceId).toHaveBeenCalledWith("job-1", "ws-1");
    expect(deleteById).not.toHaveBeenCalled();
  });

  it("deleteJob throws conflict when the job is still in flight", async () => {
    const findByIdAndWorkspaceId = vi.fn().mockResolvedValue({
      id: "job-1",
      workspaceId: "ws-1",
      status: "processing",
    });
    const deleteById = vi.fn();
    const service = new WebsiteCrawlJobService({
      repository: { findByIdAndWorkspaceId, deleteById } as never,
      dispatcher: { dispatch: vi.fn() },
      documentIngestionService: {} as never,
    });

    await expect(service.deleteJob({ workspaceId: "ws-1", jobId: "job-1" })).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(deleteById).not.toHaveBeenCalled();
  });

  it("still returns the durable job when dispatch notification fails", async () => {
    const warn = vi.fn();
    const service = new WebsiteCrawlJobService({
      repository: {
        create: vi.fn().mockResolvedValue({
          id: "11111111-1111-4111-8111-111111111111",
          workspaceId: "22222222-2222-4222-8222-222222222222",
          sourceId: null,
          requestedUrl: "https://example.com",
        }),
      } as never,
      dispatcher: { dispatch: vi.fn().mockRejectedValue(new Error("queue offline")) },
      documentIngestionService: {} as never,
      logger: { warn },
      assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
    });

    await expect(service.enqueue({
      workspaceId: "22222222-2222-4222-8222-222222222222",
      url: "https://example.com",
      limit: 1,
    })).resolves.toMatchObject({
      jobId: "11111111-1111-4111-8111-111111111111",
      status: "queued",
    });
    expect(warn).toHaveBeenCalledOnce();
  });

  it("answers a crawl request for a source that is already crawling with that crawl, and starts nothing", async () => {
    const createForSource = vi.fn().mockResolvedValue({
      job: { id: "job-active", workspaceId: "ws-1", sourceId: "source-1", requestedUrl: "https://example.com", status: "processing" },
      created: false,
    });
    const dispatch = vi.fn();
    const publisher = { enqueue: vi.fn() };
    const service = new WebsiteCrawlJobService({
      repository: { createForSource } as never,
      dispatcher: { dispatch },
      documentIngestionService: { resolveSource: vi.fn().mockResolvedValue({ id: "source-1" }) } as never,
      publisher,
      assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
    });

    await expect(service.enqueueForSource({ workspaceId: "ws-1", sourceId: "source-1", url: "https://example.com", limit: 5 }))
      .resolves.toEqual({ jobId: "job-active", sourceId: "source-1", requestedUrl: "https://example.com", status: "queued" });
    await expect(service.enqueue({ workspaceId: "ws-1", url: "https://example.com", limit: 5 }))
      .resolves.toMatchObject({ jobId: "job-active", sourceId: "source-1" });

    expect(dispatch).not.toHaveBeenCalled();
    expect(publisher.enqueue).not.toHaveBeenCalled();
  });

  it("creates an unbound job when no source can be resolved for the URL", async () => {
    const create = vi.fn().mockResolvedValue({ id: "job-1", workspaceId: "ws-1", sourceId: null, requestedUrl: "https://example.com" });
    const service = new WebsiteCrawlJobService({
      repository: { create } as never,
      dispatcher: { dispatch: vi.fn().mockResolvedValue(undefined) },
      documentIngestionService: {} as never,
      assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
    });

    await expect(service.enqueue({ workspaceId: "ws-1", url: "https://example.com", limit: 5 }))
      .resolves.toMatchObject({ jobId: "job-1", sourceId: null });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ sourceId: null, trigger: "manual" }));
  });

  describe("seeding a crawl", () => {
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const sourceId = "33333333-3333-4333-8333-333333333333";

    const harness = (options: { created?: boolean; source?: boolean; telemetry?: { emit: ReturnType<typeof vi.fn> } } = {}) => {
      const created = options.created ?? true;
      const createForSource = vi.fn().mockImplementation(async (input) => ({
        job: { id: "job-1", workspaceId, sourceId, requestedUrl: input.requestedUrl, checkpoint: input.checkpoint },
        created,
      }));
      const create = vi.fn().mockImplementation(async (input) => ({
        id: "job-1", workspaceId, sourceId: null, requestedUrl: input.requestedUrl, checkpoint: input.checkpoint,
      }));
      const dispatch = vi.fn().mockResolvedValue(undefined);
      const service = new WebsiteCrawlJobService({
        repository: { createForSource, create } as never,
        dispatcher: { dispatch },
        documentIngestionService: { resolveSource: vi.fn().mockResolvedValue(options.source === false ? null : { id: sourceId }) } as never,
        assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
        ...(options.telemetry ? { telemetry: options.telemetry as never } : {}),
      });
      return { service, createForSource, create, dispatch };
    };

    it("writes the seeds, in order, into the first checkpoint's queued URLs and leaves discovered URLs empty", async () => {
      const { service, createForSource } = harness();

      const result = await service.enqueue({
        workspaceId,
        url: "https://stillwater.example",
        limit: 100,
        seedUrls: ["https://stillwater.example/pricing", "https://stillwater.example/about/"],
      });

      expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({
        checkpoint: expect.objectContaining({
          queuedUrls: ["https://stillwater.example/pricing", "https://stillwater.example/about"],
          discoveredUrls: [],
          accepted: 0,
        }),
      }));
      expect(result).toMatchObject({ seeded: true });
    });

    it("seeds a crawl that has no source yet", async () => {
      const { service, create } = harness({ source: false });

      await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 10, seedUrls: ["https://stillwater.example/pricing"] });

      expect(create).toHaveBeenCalledWith(expect.objectContaining({
        checkpoint: expect.objectContaining({ queuedUrls: ["https://stillwater.example/pricing"] }),
      }));
    });

    it("judges a seed by the crawl's own scope rule when one is wired in", async () => {
      const isInScope = vi.fn().mockImplementation(async (candidate: string) => !candidate.includes("/private"));
      const createForSource = vi.fn().mockImplementation(async (input) => ({ job: { id: "job-1", workspaceId, sourceId, requestedUrl: input.requestedUrl }, created: true }));
      const service = new WebsiteCrawlJobService({
        repository: { createForSource } as never,
        dispatcher: { dispatch: vi.fn().mockResolvedValue(undefined) },
        documentIngestionService: { resolveSource: vi.fn().mockResolvedValue({ id: sourceId }) } as never,
        assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
        crawlScope: { isInScope },
      });

      await service.enqueue({ workspaceId, url: "https://www.stillwater.example", limit: 10, seedUrls: ["https://stillwater.example/pricing", "https://stillwater.example/private"] });

      expect(isInScope).toHaveBeenCalledWith("https://stillwater.example/pricing", "https://www.stillwater.example");
      expect(createForSource.mock.calls[0][0].checkpoint.queuedUrls).toEqual(["https://stillwater.example/pricing"]);
    });

    it("drops a seed on another host instead of queueing it", async () => {
      const { service, createForSource } = harness();

      const result = await service.enqueue({
        workspaceId,
        url: "https://stillwater.example",
        limit: 10,
        seedUrls: ["https://other.example/pricing", "https://stillwater.example/faq"],
      });

      const checkpoint = createForSource.mock.calls[0][0].checkpoint;
      expect(checkpoint.queuedUrls).toEqual(["https://stillwater.example/faq"]);
      expect(result.seeded).toBe(true);
    });

    it("creates no checkpoint, and reports not seeded, when every seed is rejected", async () => {
      const { service, createForSource } = harness();

      const result = await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 10, seedUrls: ["https://other.example/x"] });

      expect(createForSource.mock.calls[0][0]).not.toHaveProperty("checkpoint");
      expect(result.seeded).toBe(false);
    });

    it("drops the seeds and reports not seeded when the source is already crawling, and never reorders that crawl", async () => {
      const { service, dispatch } = harness({ created: false });

      const result = await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 10, seedUrls: ["https://stillwater.example/pricing"] });

      expect(result).toMatchObject({ jobId: "job-1", seeded: false });
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("keeps the crawl dispatch payload to the job and workspace ids", async () => {
      const { service, dispatch } = harness();

      await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 10, seedUrls: ["https://stillwater.example/pricing"] });

      expect(dispatch).toHaveBeenCalledWith({ jobId: "job-1", workspaceId });
    });

    it("emits a content-free telemetry event with counts only", async () => {
      const telemetry = { emit: vi.fn().mockResolvedValue(null) };
      const { service } = harness({ telemetry });

      await service.enqueue({
        workspaceId,
        url: "https://stillwater.example",
        limit: 10,
        seedUrls: ["https://stillwater.example/pricing", "https://other.example/x"],
      });

      expect(telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({
        eventType: "website_crawl.seeded",
        correlation: { workspaceId, jobId: "job-1" },
        metrics: { seedsAccepted: 1, seedsDropped: 1 },
      }));
      expect(JSON.stringify(telemetry.emit.mock.calls)).not.toContain("stillwater.example");
    });
  });

  describe("registering a site as a source without a crawl", () => {
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const sourceId = "33333333-3333-4333-8333-333333333333";

    const harness = (options: { existing?: boolean; allowance?: { limit: number | null; used: number; sourceDocuments: number }; urlAllowed?: boolean } = {}) => {
      const findWebsiteSource = vi.fn().mockResolvedValue(options.existing ? { id: sourceId } : null);
      const resolveSource = vi.fn().mockResolvedValue({ id: sourceId });
      const create = vi.fn();
      const assertCrawlUrlAllowed = vi.fn(async () => { if (options.urlAllowed === false) throw new Error("Not a public website"); });
      const service = new WebsiteCrawlJobService({
        repository: { create, createForSource: create } as never,
        dispatcher: { dispatch: vi.fn() },
        documentIngestionService: { findWebsiteSource, resolveSource } as never,
        assertCrawlUrlAllowed,
        documentAllowance: { documentAllowance: async () => options.allowance ?? { limit: 300, used: 0, sourceDocuments: 0 } },
      });
      return { service, findWebsiteSource, resolveSource, create };
    };

    it("returns the source a site already has, leaving its saved limit and policy as they are", async () => {
      const { service, resolveSource, create } = harness({ existing: true, allowance: { limit: 300, used: 300, sourceDocuments: 0 } });
      await expect(service.registerSource({ workspaceId, url: "https://stillwater.example/", limit: 500, reserveDocuments: 10 }))
        .resolves.toEqual({ sourceId, requestedUrl: "https://stillwater.example", created: false });
      expect(resolveSource).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    it("creates a new site's source with the requested limit and the default policy, and starts no crawl", async () => {
      const { service, resolveSource, create } = harness();
      await expect(service.registerSource({ workspaceId, url: "https://stillwater.example/", limit: 500, reserveDocuments: 10 }))
        .resolves.toEqual({ sourceId, requestedUrl: "https://stillwater.example", created: true });
      expect(resolveSource).toHaveBeenCalledWith({
        workspaceId,
        source: {
          kind: "website",
          url: "https://stillwater.example",
          config: { url: "https://stillwater.example", limit: 500, policy: { includeUrlPatterns: [], excludeUrlPatterns: [], preserveContentLinks: true } },
          metadata: { requestedUrl: "https://stillwater.example" },
        },
      });
      expect(create).not.toHaveBeenCalled();
    });

    it("refuses a new site the plan has no page for once the reserve is held back, and leaves no source behind", async () => {
      const { service, resolveSource } = harness({ allowance: { limit: 300, used: 295, sourceDocuments: 0 } });
      await expect(service.registerSource({ workspaceId, url: "https://stillwater.example", limit: 500, reserveDocuments: 10 }))
        .rejects.toMatchObject({ code: "usage_limit_exceeded" });
      expect(resolveSource).not.toHaveBeenCalled();
    });

    it("checks the address against the public-website policy before it reads any source", async () => {
      const { service, findWebsiteSource, resolveSource } = harness({ urlAllowed: false });
      await expect(service.registerSource({ workspaceId, url: "https://stillwater.example", limit: 500 })).rejects.toThrow("Not a public website");
      expect(findWebsiteSource).not.toHaveBeenCalled();
      expect(resolveSource).not.toHaveBeenCalled();
    });
  });

  describe("starting a crawl on a source's saved settings", () => {
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const sourceId = "33333333-3333-4333-8333-333333333333";
    const saved = {
      url: "https://stillwater.example",
      limit: 40,
      policy: { includeUrlPatterns: ["/rooms/"], excludeUrlPatterns: ["/blog/"], preserveContentLinks: false },
      recrawlCadence: "weekly",
    };

    const harness = (options: { existing?: Record<string, unknown> | null; allowance?: { limit: number | null; used: number; sourceDocuments: number } } = {}) => {
      const resolveSource = vi.fn().mockResolvedValue({ id: sourceId });
      const findWebsiteSource = vi.fn().mockResolvedValue(options.existing ? { id: sourceId, config: options.existing } : null);
      const job = (input: { requestedUrl: string; limit: number; policy: unknown; checkpoint?: unknown }, id: string | null) =>
        ({ id: "job-1", workspaceId, sourceId: id, requestedUrl: input.requestedUrl, limit: input.limit, policy: input.policy, checkpoint: input.checkpoint });
      const create = vi.fn().mockImplementation(async (input) => job(input, null));
      const createForSource = vi.fn().mockImplementation(async (input) => ({ job: job(input, sourceId), created: true }));
      const service = new WebsiteCrawlJobService({
        repository: { create, createForSource } as never,
        dispatcher: { dispatch: vi.fn().mockResolvedValue(undefined) },
        documentIngestionService: { findWebsiteSource, resolveSource } as never,
        assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
        documentAllowance: { documentAllowance: async () => options.allowance ?? { limit: 300, used: 0, sourceDocuments: 0 } },
      });
      return { service, resolveSource, createForSource };
    };

    it("runs an existing source's crawl on its saved patterns and limit, takes the seeds for this run, and writes nothing to the source", async () => {
      const { service, resolveSource, createForSource } = harness({ existing: saved });

      const result = await service.enqueueOnSavedSettings({
        workspaceId, url: "https://stillwater.example/", limit: 1000, seedUrls: ["https://stillwater.example/rooms/lake"], reserveDocuments: 10,
      });

      expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({
        sourceId,
        limit: 40,
        policy: saved.policy,
        checkpoint: expect.objectContaining({ queuedUrls: ["https://stillwater.example/rooms/lake"] }),
      }));
      expect(resolveSource).not.toHaveBeenCalled();
      expect(result).toMatchObject({ sourceId, seeded: true, limitedByPlan: false });
    });

    it("holds the run's reserve back from the saved limit without saving the capped limit", async () => {
      const { service, resolveSource, createForSource } = harness({ existing: saved, allowance: { limit: 300, used: 270, sourceDocuments: 0 } });

      const result = await service.enqueueOnSavedSettings({ workspaceId, url: "https://stillwater.example", limit: 1000, reserveDocuments: 10 });

      expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({ limit: 20, policy: saved.policy }));
      expect(resolveSource).not.toHaveBeenCalled();
      expect(result.limitedByPlan).toBe(true);
    });

    it("falls back to the given limit when the saved one is unusable, still on the saved patterns", async () => {
      const { service, createForSource } = harness({ existing: { ...saved, limit: "forty" }, allowance: { limit: 1000, used: 0, sourceDocuments: 0 } });

      await service.enqueueOnSavedSettings({ workspaceId, url: "https://stillwater.example", limit: 500 });

      expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({ limit: 500, policy: saved.policy }));
    });

    it("gives a site with no source yet one with the given limit and the default policy", async () => {
      const { service, resolveSource } = harness();

      await service.enqueueOnSavedSettings({ workspaceId, url: "https://stillwater.example", limit: 500 });

      expect(resolveSource.mock.calls[0][0].source.config).toEqual({
        url: "https://stillwater.example",
        limit: 500,
        policy: { includeUrlPatterns: [], excludeUrlPatterns: [], preserveContentLinks: true },
      });
    });
  });

  describe("capping a crawl at the plan's documents", () => {
    const workspaceId = "22222222-2222-4222-8222-222222222222";
    const accountId = "44444444-4444-4444-8444-444444444444";
    const sourceId = "33333333-3333-4333-8333-333333333333";
    type Allowance = { limit: number | null; used: number; sourceDocuments: number };

    /** A deployment whose plan reports `allowance`, with or without a source already holding the site. */
    const harness = (
      allowance: Allowance | null | "absent",
      extra: { telemetry?: { emit: ReturnType<typeof vi.fn> }; existingSource?: boolean; created?: boolean } = {},
    ) => {
      const create = vi.fn().mockImplementation(async (input) => ({
        id: "job-1", workspaceId, sourceId: null, requestedUrl: input.requestedUrl, limit: input.limit, checkpoint: input.checkpoint,
      }));
      const createForSource = vi.fn().mockImplementation(async (input) => ({
        job: { id: "job-1", workspaceId, sourceId, requestedUrl: input.requestedUrl, limit: input.limit, checkpoint: input.checkpoint },
        created: extra.created ?? true,
      }));
      const documentAllowance = vi.fn().mockResolvedValue(allowance === "absent" ? null : allowance);
      const service = new WebsiteCrawlJobService({
        repository: { create, createForSource } as never,
        dispatcher: { dispatch: vi.fn().mockResolvedValue(undefined) },
        documentIngestionService: {
          resolveSource: vi.fn().mockResolvedValue(extra.existingSource ? { id: sourceId } : null),
          findWebsiteSource: vi.fn().mockResolvedValue(extra.existingSource ? { id: sourceId } : null),
        } as never,
        assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
        ...(allowance === "absent" ? {} : { documentAllowance: { documentAllowance } }),
        ...(extra.telemetry ? { telemetry: extra.telemetry as never } : {}),
      });
      return { service, create, createForSource, documentAllowance };
    };

    it("starts a crawl of a new site that asks for more than remains at everything that remains, marked limited by plan", async () => {
      const { service, create, documentAllowance } = harness({ limit: 300, used: 20, sourceDocuments: 0 });

      const result = await service.enqueue({ accountId, workspaceId, url: "https://stillwater.example", limit: 1000 });

      expect(documentAllowance).toHaveBeenCalledWith({ accountId, workspaceId, sourceId: null });
      expect(create).toHaveBeenCalledWith(expect.objectContaining({
        limit: 280,
        checkpoint: expect.objectContaining({ limitedByPlan: true }),
      }));
      expect(result).toMatchObject({ limitedByPlan: true });
    });

    it("reads the allowance for the source a posted URL already names, and lets it hold the pages it stores plus what remains", async () => {
      // Re-posting a stored site's URL near the limit: 290 of 300 stored, 250 of them this site's.
      const { service, createForSource, documentAllowance } = harness({ limit: 300, used: 290, sourceDocuments: 250 }, { existingSource: true });

      await service.enqueue({ accountId, workspaceId, url: "https://stillwater.example", limit: 1000 });

      expect(documentAllowance).toHaveBeenCalledWith({ accountId, workspaceId, sourceId });
      expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({ limit: 260, sourceId }));
    });

    it("keeps the operator's requested limit on the source, and caps only the job", async () => {
      const resolveSource = vi.fn().mockResolvedValue({ id: sourceId });
      const createForSource = vi.fn().mockResolvedValue({ job: { id: "job-1", workspaceId, sourceId, requestedUrl: "https://stillwater.example" }, created: true });
      const service = new WebsiteCrawlJobService({
        repository: { createForSource } as never,
        dispatcher: { dispatch: vi.fn().mockResolvedValue(undefined) },
        documentIngestionService: { resolveSource, findWebsiteSource: vi.fn().mockResolvedValue({ id: sourceId }) } as never,
        assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
        documentAllowance: { documentAllowance: async () => ({ limit: 300, used: 300, sourceDocuments: 250 }) },
      });

      await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 1000 });

      expect(resolveSource.mock.calls[0][0].source.config.limit).toBe(1000);
      expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({ limit: 250 }));
    });

    it("holds back the documents a start reserves: caps the job, marks it limited by plan, and saves the requested limit", async () => {
      const resolveSource = vi.fn().mockResolvedValue({ id: sourceId });
      const createForSource = vi.fn().mockImplementation(async (input) => ({ job: { id: "job-1", workspaceId, sourceId, requestedUrl: input.requestedUrl, limit: input.limit, checkpoint: input.checkpoint }, created: true }));
      const service = new WebsiteCrawlJobService({
        repository: { createForSource } as never,
        dispatcher: { dispatch: vi.fn().mockResolvedValue(undefined) },
        documentIngestionService: { resolveSource, findWebsiteSource: vi.fn().mockResolvedValue(null) } as never,
        assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
        documentAllowance: { documentAllowance: async () => ({ limit: 300, used: 0, sourceDocuments: 0 }) },
      });

      const result = await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 500, reserveDocuments: 10 });

      expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({ limit: 290, checkpoint: expect.objectContaining({ limitedByPlan: true }) }));
      expect(resolveSource.mock.calls[0][0].source.config.limit).toBe(500);
      expect(result.limitedByPlan).toBe(true);
    });

    it("refuses a start its reserve leaves no page for, and registers no source", async () => {
      const { service, create, createForSource } = harness({ limit: 300, used: 295, sourceDocuments: 0 });
      await expect(service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 100, reserveDocuments: 10 })).rejects.toMatchObject({ code: "usage_limit_exceeded" });
      expect(create).not.toHaveBeenCalled();
      expect(createForSource).not.toHaveBeenCalled();
    });

    it("caps a recrawl of a source at the pages it stores plus what remains, so one after a capped crawl still runs", async () => {
      // The first crawl stopped at 280 of the plan's 300; the saved request is still 1,000.
      const { service, createForSource, documentAllowance } = harness({ limit: 300, used: 300, sourceDocuments: 280 });

      await service.enqueueForSource({ accountId, workspaceId, sourceId, url: "https://stillwater.example", limit: 1000, trigger: "scheduled" });

      expect(documentAllowance).toHaveBeenCalledWith({ accountId, workspaceId, sourceId });
      expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({
        limit: 280,
        trigger: "scheduled",
        checkpoint: expect.objectContaining({ limitedByPlan: true }),
      }));
    });

    it("leaves a recrawl that fits untouched", async () => {
      const { service, createForSource } = harness({ limit: 300, used: 100, sourceDocuments: 80 });

      await service.enqueueForSource({ workspaceId, sourceId, url: "https://stillwater.example", limit: 150 });

      expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({ limit: 150 }));
      expect(createForSource.mock.calls[0][0]).not.toHaveProperty("checkpoint");
    });

    it("lets two starts share the room: the second sees what the first stored and is capped to the rest", async () => {
      let stored = 0;
      const create = vi.fn().mockImplementation(async (input) => ({ id: "job", workspaceId, sourceId: null, requestedUrl: input.requestedUrl, limit: input.limit, checkpoint: input.checkpoint }));
      const service = new WebsiteCrawlJobService({
        repository: { create } as never,
        dispatcher: { dispatch: vi.fn().mockResolvedValue(undefined) },
        documentIngestionService: { resolveSource: vi.fn().mockResolvedValue(null) } as never,
        assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
        documentAllowance: { documentAllowance: async () => ({ limit: 300, used: stored, sourceDocuments: 0 }) },
      });

      await service.enqueue({ workspaceId, url: "https://first.example", limit: 200 });
      stored = 200; // the first crawl has stored its pages by the time the second starts
      const second = await service.enqueue({ workspaceId, url: "https://second.example", limit: 200 });

      expect(create.mock.calls.map((call) => call[0].limit)).toEqual([200, 100]);
      expect(second.limitedByPlan).toBe(true);
    });

    it("registers no source for a new site whose start the plan refuses", async () => {
      const sources = new InMemoryDocumentSourceRepository();
      const create = vi.fn();
      const service = new WebsiteCrawlJobService({
        repository: { create, createForSource: vi.fn() } as never,
        dispatcher: { dispatch: vi.fn() },
        documentIngestionService: {
          findWebsiteSource: async ({ workspaceId, url }: { workspaceId: string; url: string }) =>
            sources.findByExternalId({ workspaceId, kind: "website", externalId: url }),
          resolveSource: async ({ workspaceId, source }: { workspaceId: string; source: { url: string } }) =>
            sources.upsertByExternalId({ workspaceId, kind: "website", name: source.url, externalId: source.url }),
        } as never,
        assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
        documentAllowance: { documentAllowance: async () => ({ limit: 300, used: 300, sourceDocuments: 0 }) },
      });

      await expect(service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 1000 })).rejects.toMatchObject({ code: "usage_limit_exceeded" });

      expect(await sources.listByWorkspaceIdWithDocumentCounts(workspaceId)).toEqual([]);
      expect(create).not.toHaveBeenCalled();
    });

    it("credits an existing source's pages without registering it again, found by URL before anything is written", async () => {
      const sources = new InMemoryDocumentSourceRepository();
      const stored = await sources.upsertByExternalId({ workspaceId, kind: "website", name: "Stillwater", externalId: "https://stillwater.example" });
      const documentAllowance = vi.fn().mockResolvedValue({ limit: 300, used: 300, sourceDocuments: 120 });
      const createForSource = vi.fn().mockResolvedValue({ job: { id: "job-1", workspaceId, sourceId: stored.id, requestedUrl: "https://stillwater.example" }, created: true });
      const service = new WebsiteCrawlJobService({
        repository: { createForSource } as never,
        dispatcher: { dispatch: vi.fn() },
        documentIngestionService: {
          findWebsiteSource: async ({ workspaceId: ws, url }: { workspaceId: string; url: string }) =>
            sources.findByExternalId({ workspaceId: ws, kind: "website", externalId: url }),
          resolveSource: async () => stored,
        } as never,
        assertCrawlUrlAllowed: vi.fn().mockResolvedValue(undefined),
        documentAllowance: { documentAllowance },
      });

      await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 1000 });

      expect(documentAllowance).toHaveBeenCalledWith(expect.objectContaining({ sourceId: stored.id }));
      expect(createForSource).toHaveBeenCalledWith(expect.objectContaining({ limit: 120 }));
    });

    it("keeps no uploads reserve: a start with 15 left crawls 15", async () => {
      const { service, create } = harness({ limit: 300, used: 285, sourceDocuments: 0 });

      await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 1000 });

      expect(create).toHaveBeenCalledWith(expect.objectContaining({ limit: 15 }));
    });

    it("refuses a start with a usage-limit error that says what is full, and creates no job", async () => {
      const { service, create } = harness({ limit: 300, used: 300, sourceDocuments: 0 });

      const refusal = await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 1000 }).catch((error: unknown) => error);

      expect(refusal).toMatchObject({
        statusCode: 429,
        code: "usage_limit_exceeded",
        details: { resource: "stored_documents", limit: 300, used: 300 },
      });
      expect((refusal as Error).message).toContain("300 of 300 documents");
      expect(create).not.toHaveBeenCalled();
    });

    it("leaves a crawl that fits untouched and not limited by plan", async () => {
      const { service, create } = harness({ limit: 300, used: 20, sourceDocuments: 0 });

      const result = await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 50 });

      expect(create).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 }));
      expect(create.mock.calls[0][0]).not.toHaveProperty("checkpoint");
      expect(result.limitedByPlan).toBe(false);
    });

    it("applies no cap without an allowance port or when the plan sets no limit", async () => {
      const without = harness("absent");
      await without.service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 1000 });
      expect(without.create).toHaveBeenCalledWith(expect.objectContaining({ limit: 1000 }));

      const unlimited = harness(null);
      await unlimited.service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 1000 });
      expect(unlimited.create).toHaveBeenCalledWith(expect.objectContaining({ limit: 1000 }));
    });

    it("keeps seeds and the plan flag in one checkpoint", async () => {
      const { service, create } = harness({ limit: 300, used: 100, sourceDocuments: 0 });

      await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 1000, seedUrls: ["https://stillwater.example/pricing"] });

      expect(create.mock.calls[0][0].checkpoint).toMatchObject({
        queuedUrls: ["https://stillwater.example/pricing"],
        limitedByPlan: true,
      });
    });

    it("emits a counts-only event when the plan caps a crawl", async () => {
      const telemetry = { emit: vi.fn().mockResolvedValue(null) };
      const { service } = harness({ limit: 300, used: 20, sourceDocuments: 0 }, { telemetry });

      await service.enqueue({ workspaceId, url: "https://stillwater.example", limit: 1000 });

      expect(telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({
        eventType: "website_crawl.limited_by_plan",
        correlation: { workspaceId, jobId: "job-1" },
        metrics: { requestedLimit: 1000, effectiveLimit: 280, documentsRemaining: 280 },
      }));
    });
  });

  it("reports limitedByPlan from a finished job's result", async () => {
    const record = (result: Record<string, unknown> | null) => ({
      id: "job-1", requestedUrl: "https://stillwater.example", status: "completed", limit: 270, sourceId: null,
      result, lastError: null, createdAt: new Date(0), updatedAt: new Date(0), completedAt: new Date(0),
    });
    const service = new WebsiteCrawlJobService({
      repository: { listForWorkspace: vi.fn().mockResolvedValue([record({ accepted: 270, limitedByPlan: true }), record({ accepted: 3 }), record(null)]) } as never,
      dispatcher: { dispatch: vi.fn() },
      documentIngestionService: {} as never,
    });

    const jobs = await service.listForWorkspace("22222222-2222-4222-8222-222222222222");

    expect(jobs.map((job) => job.limitedByPlan)).toEqual([true, false, false]);
  });
});
