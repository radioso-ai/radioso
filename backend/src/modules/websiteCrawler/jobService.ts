import {
  createNoopWorkspaceInvalidationPublisher,
  type WorkspaceInvalidationPublisher,
} from "@radioso/workspace-invalidation-contract";

import type {
  SourceBoundWebsiteCrawlJobRecord,
  SourceCrawlJobAdmission,
  WebsiteCrawlJobRecord,
  WebsiteCrawlJobRepositoryPort,
  WebsiteCrawlJobStatus,
} from "../../db/repositories/websiteCrawlJobRepository.js";
import { conflict, notFound, usageLimitExceeded } from "../../shared/domain/errors.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import type { WebsiteCrawlJobDispatcherPort } from "./jobDispatcher.js";
import { normalizeBaseUrl } from "./pageUrls.js";
import { capCrawlToAllowance, type CrawlCap, type CrawlDocumentAllowancePort } from "./planCap.js";
import { normalizeSeedUrls } from "./seedUrls.js";
import { assertPublicWebsiteUrl } from "./urlPolicy.js";
import type { WebsiteCrawlerDocumentIngestionPort } from "./service.js";
import type { CrawlTrigger } from "./recrawlSchedule.js";
import {
  DEFAULT_WEBSITE_CRAWL_POLICY,
  emptyWebsiteCrawlCheckpoint,
  normalizeWebsiteCrawlPolicy,
  type WebsiteCrawlPolicy,
} from "./policy.js";

interface CrawlPageFailure {
  sourceUrl: string;
  reason: string;
}

interface WebsiteCrawlJobSummary {
  id: string;
  requestedUrl: string;
  status: WebsiteCrawlJobStatus;
  limit: number;
  sourceId: string | null;
  documentCount: number | null;
  failedPageCount: number | null;
  skippedPageCount: number | null;
  failures: CrawlPageFailure[];
  /** The crawl stopped at a page limit the plan's documents set, with pages of the site left unread. */
  limitedByPlan: boolean;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

const extractDocumentCount = (result: Record<string, unknown> | null): number | null => {
  if (!result) {
    return null;
  }
  const typed = result as { documentCount?: unknown; accepted?: unknown };
  if (typeof typed.documentCount === "number" && Number.isFinite(typed.documentCount)) {
    return typed.documentCount;
  }
  if (typeof typed.accepted === "number" && Number.isFinite(typed.accepted)) {
    return typed.accepted;
  }
  return null;
};

const extractFailedPageCount = (result: Record<string, unknown> | null): number | null => {
  if (!result) {
    return null;
  }
  const typed = result as { failed?: unknown };
  if (typeof typed.failed === "number" && Number.isFinite(typed.failed)) {
    return typed.failed;
  }
  return null;
};

const extractSkippedPageCount = (result: Record<string, unknown> | null): number | null => {
  if (!result) {
    return null;
  }
  const typed = result as { skipped?: unknown };
  if (typeof typed.skipped === "number" && Number.isFinite(typed.skipped)) {
    return typed.skipped;
  }
  return null;
};

const extractFailures = (result: Record<string, unknown> | null): CrawlPageFailure[] => {
  if (!result) {
    return [];
  }
  const typed = result as { failures?: unknown };
  if (!Array.isArray(typed.failures)) {
    return [];
  }
  return typed.failures
    .filter((entry): entry is { sourceUrl: string; reason: string } =>
      typeof entry === "object" && entry !== null &&
      typeof (entry as Record<string, unknown>).sourceUrl === "string" &&
      typeof (entry as Record<string, unknown>).reason === "string",
    )
    .map((entry) => ({ sourceUrl: entry.sourceUrl, reason: entry.reason }));
};

const extractLimitedByPlan = (result: Record<string, unknown> | null): boolean =>
  (result as { limitedByPlan?: unknown } | null)?.limitedByPlan === true;

const toJobSummary = (record: WebsiteCrawlJobRecord): WebsiteCrawlJobSummary => ({
  id: record.id,
  requestedUrl: record.requestedUrl,
  status: record.status,
  limit: record.limit,
  sourceId: record.sourceId,
  documentCount: extractDocumentCount(record.result),
  failedPageCount: extractFailedPageCount(record.result),
  skippedPageCount: extractSkippedPageCount(record.result),
  failures: extractFailures(record.result),
  limitedByPlan: extractLimitedByPlan(record.result),
  lastError: record.lastError,
  createdAt: record.createdAt.toISOString(),
  updatedAt: record.updatedAt.toISOString(),
  completedAt: record.completedAt ? record.completedAt.toISOString() : null,
});

export class WebsiteCrawlJobService {
  private readonly publisher: WorkspaceInvalidationPublisher;

  constructor(private readonly dependencies: {
    repository: WebsiteCrawlJobRepositoryPort;
    dispatcher: WebsiteCrawlJobDispatcherPort;
    documentIngestionService: WebsiteCrawlerDocumentIngestionPort;
    logger?: Pick<AppLogger, "warn">;
    assertCrawlUrlAllowed?: (url: string) => Promise<void>;
    publisher?: WorkspaceInvalidationPublisher;
    /** The plan's documents, which cap every crawl a URL starts. Without one, no crawl is capped. */
    documentAllowance?: CrawlDocumentAllowancePort;
    telemetry?: Pick<TelemetryService, "emit">;
  }) {
    this.publisher = dependencies.publisher ?? createNoopWorkspaceInvalidationPublisher();
  }

  async enqueue(input: {
    accountId?: string | null;
    workspaceId: string;
    url: string;
    limit: number;
    policy?: Partial<WebsiteCrawlPolicy>;
    /**
     * Pages the crawl reads first, in order, before the base URL and the sitemap. Only a crawl this
     * call starts takes them: a source already crawling is never reordered, and the result says so.
     */
    seedUrls?: readonly string[];
  }): Promise<{
    jobId: string;
    sourceId: string | null;
    requestedUrl: string;
    status: "queued";
    /** The crawl was started with at least one seed. False when no seed was valid or the source was already crawling. */
    seeded: boolean;
    /** The plan's remaining documents set the crawl's page limit below what was asked. */
    limitedByPlan: boolean;
  }> {
    const requestedUrl = normalizeBaseUrl(input.url);
    await (this.dependencies.assertCrawlUrlAllowed ?? assertPublicWebsiteUrl)(requestedUrl);
    const policy = normalizeWebsiteCrawlPolicy({
      ...DEFAULT_WEBSITE_CRAWL_POLICY,
      ...(input.policy ?? {}),
    });
    const cap = await this.capToPlan(input);
    const seeds = normalizeSeedUrls(input.seedUrls ?? [], requestedUrl);
    const limitedByPlan = cap.kind === "capped";
    const checkpoint = seeds.urls.length > 0 || limitedByPlan
      ? { ...emptyWebsiteCrawlCheckpoint(), queuedUrls: seeds.urls, limitedByPlan }
      : null;
    const source = await this.dependencies.documentIngestionService.resolveSource?.({
      workspaceId: input.workspaceId,
      source: {
        kind: "website",
        url: requestedUrl,
        config: {
          url: requestedUrl,
          // The operator's own request: a recrawl of the source is not capped by today's allowance.
          limit: input.limit,
          policy,
        },
        metadata: {
          requestedUrl,
        },
      },
    }) ?? null;
    const jobInput = {
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      requestedUrl,
      limit: cap.limit,
      policy,
      trigger: "manual" as const,
      ...(checkpoint ? { checkpoint } : {}),
    };
    let started: { job: WebsiteCrawlJobRecord; created: boolean };
    if (!source) {
      started = { job: await this.dependencies.repository.create({ ...jobInput, sourceId: null }), created: true };
    } else {
      // A URL that names an existing source shares that source's one-crawl-at-a-time rule.
      const admission = await this.dependencies.repository.createForSource({ ...jobInput, sourceId: source.id });
      if (!admission) {
        throw notFound("Source not found");
      }
      started = admission;
    }
    const result = started.created
      ? await this.publishAndDispatch(started.job)
      : await this.admit({ job: started.job as SourceBoundWebsiteCrawlJobRecord, created: false });
    if (started.created) {
      await this.reportStart({
        workspaceId: input.workspaceId,
        jobId: started.job.id,
        seeds,
        cap: cap.kind === "capped" ? { requested: input.limit, effective: cap.limit, remaining: cap.remaining } : null,
      });
    }
    return {
      ...result,
      seeded: started.created && seeds.urls.length > 0,
      limitedByPlan: started.created && limitedByPlan,
    };
  }

  /**
   * The page limit the plan lets this crawl start with. A refusal when nothing is left beyond the
   * documents kept for uploads, so the crawl is never queued only to fail on its first page.
   */
  private async capToPlan(input: {
    accountId?: string | null;
    workspaceId: string;
    limit: number;
  }): Promise<Exclude<CrawlCap, { kind: "exhausted" }>> {
    const allowance = await this.dependencies.documentAllowance?.documentAllowance({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
    }) ?? null;
    const cap = capCrawlToAllowance({ requested: input.limit, allowance });
    if (cap.kind === "exhausted") {
      throw usageLimitExceeded("The plan's document allowance has no room left for a crawl", {
        resource: "stored_documents",
        limit: allowance?.limit ?? null,
        used: allowance?.used ?? null,
      });
    }
    return cap;
  }

  /** Counts only, so an operator can see a crawl was seeded or held back by the plan without any page address. */
  private async reportStart(input: {
    workspaceId: string;
    jobId: string;
    seeds: { urls: string[]; dropped: number };
    cap: { requested: number; effective: number; remaining: number } | null;
  }): Promise<void> {
    const telemetry = this.dependencies.telemetry;
    if (!telemetry) return;
    const correlation = { workspaceId: input.workspaceId, jobId: input.jobId };
    try {
      if (input.seeds.urls.length > 0 || input.seeds.dropped > 0) {
        await telemetry.emit({
          eventType: "website_crawl.seeded",
          correlation,
          metrics: { seedsAccepted: input.seeds.urls.length, seedsDropped: input.seeds.dropped },
        });
      }
      if (input.cap) {
        await telemetry.emit({
          eventType: "website_crawl.limited_by_plan",
          correlation,
          metrics: {
            requestedLimit: input.cap.requested,
            effectiveLimit: input.cap.effective,
            documentsRemaining: input.cap.remaining,
          },
        });
      }
    } catch (error) {
      this.dependencies.logger?.warn(
        { role: "website-crawl-job-service", jobId: input.jobId, workspaceId: input.workspaceId, err: error },
        "Website crawl telemetry could not be recorded",
      );
    }
  }

  async enqueueForSource(input: {
    accountId?: string | null;
    workspaceId: string;
    sourceId: string;
    url: string;
    limit: number;
    policy?: Partial<WebsiteCrawlPolicy>;
    /** `manual` unless the recrawl sweep queues it. */
    trigger?: CrawlTrigger;
  }): Promise<{
    jobId: string;
    sourceId: string;
    requestedUrl: string;
    status: "queued";
  }> {
    const requestedUrl = normalizeBaseUrl(input.url);
    await (this.dependencies.assertCrawlUrlAllowed ?? assertPublicWebsiteUrl)(requestedUrl);
    const policy = normalizeWebsiteCrawlPolicy({
      ...DEFAULT_WEBSITE_CRAWL_POLICY,
      ...(input.policy ?? {}),
    });
    const admission = await this.dependencies.repository.createForSource({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      sourceId: input.sourceId,
      requestedUrl,
      limit: input.limit,
      policy,
      trigger: input.trigger ?? "manual",
    });
    if (!admission) {
      throw notFound("Source not found");
    }
    return this.admit(admission);
  }

  /**
   * A source runs one crawl at a time. When it is already crawling, the request is answered with
   * that crawl: it is already queued or running, so there is nothing to publish or dispatch.
   */
  private async admit(admission: SourceCrawlJobAdmission): Promise<{
    jobId: string;
    sourceId: string;
    requestedUrl: string;
    status: "queued";
  }> {
    if (admission.created) {
      return this.publishAndDispatch(admission.job);
    }
    return {
      jobId: admission.job.id,
      sourceId: admission.job.sourceId,
      requestedUrl: admission.job.requestedUrl,
      status: "queued",
    };
  }

  private async publishAndDispatch<TSourceId extends string | null>(
    job: WebsiteCrawlJobRecord & { sourceId: TSourceId },
  ): Promise<{
    jobId: string;
    sourceId: TSourceId;
    requestedUrl: string;
    status: "queued";
  }> {
    this.publisher.enqueue(job.workspaceId, ["crawl.status_changed"]);
    try {
      await this.dependencies.dispatcher.dispatch({
        jobId: job.id,
        workspaceId: job.workspaceId,
      });
    } catch (error) {
      this.dependencies.logger?.warn(
        {
          role: "website-crawl-job-service",
          jobId: job.id,
          workspaceId: job.workspaceId,
          err: error,
        },
        "Website crawl job dispatch failed; scheduled recovery remains active",
      );
    }

    return {
      jobId: job.id,
      sourceId: job.sourceId,
      requestedUrl: job.requestedUrl,
      status: "queued",
    };
  }

  async deleteJob(input: { workspaceId: string; jobId: string }): Promise<void> {
    const job = await this.dependencies.repository.findByIdAndWorkspaceId(input.jobId, input.workspaceId);
    if (!job) {
      throw notFound("Crawl job not found");
    }
    if (job.status !== "completed" && job.status !== "failed") {
      throw conflict("Crawl job is still in progress and cannot be deleted");
    }
    const deleted = await this.dependencies.repository.deleteById(input.jobId, input.workspaceId);
    if (!deleted) {
      throw notFound("Crawl job not found");
    }
    this.publisher.enqueue(input.workspaceId, ["crawl.status_changed"]);
  }

  async cancelJobsForSource(input: { workspaceId: string; sourceId: string }): Promise<number> {
    const cancelledJobCount = await this.dependencies.repository.cancelBySourceId(input.sourceId, input.workspaceId);
    if (cancelledJobCount > 0) {
      this.publisher.enqueue(input.workspaceId, ["crawl.status_changed"]);
    }
    return cancelledJobCount;
  }

  async pauseJobsForSource(input: { workspaceId: string; sourceId: string }): Promise<{ pausedJobCount: number }> {
    const jobs = await this.dependencies.repository.pauseBySourceId(input.sourceId, input.workspaceId);
    if (jobs.length > 0) {
      this.publisher.enqueue(input.workspaceId, ["crawl.status_changed"]);
    }
    return { pausedJobCount: jobs.length };
  }

  async resumeJobsForSource(input: { workspaceId: string; sourceId: string }): Promise<{
    resumedJobCount: number;
    pendingResumeJobCount: number;
    resumeDispatchFailureCount: number;
  }> {
    const result = await this.dependencies.repository.resumePausedBySourceId(input.sourceId, input.workspaceId);
    if (result.resumedJobs.length + result.pendingResumeJobCount > 0) {
      this.publisher.enqueue(input.workspaceId, ["crawl.status_changed"]);
    }
    let resumedJobCount = 0;
    let resumeDispatchFailureCount = 0;
    for (const job of result.resumedJobs) {
      try {
        await this.dependencies.dispatcher.dispatch({
          jobId: job.id,
          workspaceId: job.workspaceId,
        });
        resumedJobCount += 1;
      } catch (error) {
        resumeDispatchFailureCount += 1;
        this.dependencies.logger?.warn(
          {
            role: "website-crawl-job-service",
            jobId: job.id,
            workspaceId: job.workspaceId,
            err: error,
          },
          "Website crawl job resume dispatch failed; scheduled recovery remains active",
        );
      }
    }
    return {
      resumedJobCount,
      pendingResumeJobCount: result.pendingResumeJobCount,
      resumeDispatchFailureCount,
    };
  }

  async listForWorkspace(
    workspaceId: string,
    options: { status?: WebsiteCrawlJobStatus; sinceMinutes?: number; limit?: number; sourceId?: string } = {},
  ): Promise<WebsiteCrawlJobSummary[]> {
    const sinceMinutes = options.sinceMinutes;
    const since = typeof sinceMinutes === "number"
      ? new Date(Date.now() - sinceMinutes * 60_000)
      : undefined;
    const records = await this.dependencies.repository.listForWorkspace(workspaceId, {
      status: options.status,
      since,
      limit: options.limit,
      sourceId: options.sourceId,
    });
    return records.map(toJobSummary);
  }
}
