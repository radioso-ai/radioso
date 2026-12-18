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
import { WebsiteCrawlerUnavailableError } from "./errors.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import type { WebsiteCrawlJobDispatcherPort } from "./jobDispatcher.js";
import { normalizeBaseUrl } from "./pageUrls.js";
import { capCrawlToAllowance, type CrawlCap, type CrawlDocumentAllowancePort } from "./planCap.js";
import { normalizeSeedUrls, type CrawlScopePort } from "./seedUrls.js";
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

interface CrawlStartInput {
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
  /**
   * Documents of the plan this start leaves free for other uploads: the job's limit stops this
   * many short of what the plan has left. The source keeps its limit, so later crawls hold none back.
   */
  reserveDocuments?: number;
}

interface CrawlStartResult {
  jobId: string;
  sourceId: string | null;
  requestedUrl: string;
  status: "queued";
  /** The crawl was started with at least one seed. False when no seed was valid or the source was already crawling. */
  seeded: boolean;
  /** The plan's remaining documents set the crawl's page limit below what was asked. */
  limitedByPlan: boolean;
}

/** The limit and policy a website source saved, with `fallbackLimit` for a saved limit that is not a positive integer. */
const savedCrawlSettings = (config: unknown, fallbackLimit: number): { limit: number; policy: WebsiteCrawlPolicy } => {
  const record = config && typeof config === "object" && !Array.isArray(config) ? config as Record<string, unknown> : {};
  const limit = typeof record.limit === "number" && Number.isInteger(record.limit) && record.limit > 0 ? record.limit : fallbackLimit;
  return { limit, policy: normalizeWebsiteCrawlPolicy(record.policy) };
};

export class WebsiteCrawlJobService {
  private readonly publisher: WorkspaceInvalidationPublisher;

  constructor(private readonly dependencies: {
    repository: WebsiteCrawlJobRepositoryPort;
    dispatcher: WebsiteCrawlJobDispatcherPort;
    documentIngestionService: WebsiteCrawlerDocumentIngestionPort;
    logger?: Pick<AppLogger, "warn">;
    assertCrawlUrlAllowed?: (url: string) => Promise<void>;
    publisher?: WorkspaceInvalidationPublisher;
    /** The plan's documents, which cap every crawl this service starts. Without one, no crawl is capped. */
    documentAllowance?: CrawlDocumentAllowancePort;
    /** The crawl's own scope rule, which decides which seeds are pages of the site. Without it a seed must share the base URL's host. */
    crawlScope?: CrawlScopePort;
    telemetry?: Pick<TelemetryService, "emit">;
  }) {
    this.publisher = dependencies.publisher ?? createNoopWorkspaceInvalidationPublisher();
  }

  /**
   * Starts a crawl of a URL with the limit and policy the caller asks for, and saves them on the
   * site's source, registering it when the site has none.
   */
  async enqueue(input: CrawlStartInput): Promise<CrawlStartResult> {
    return this.start(input, "requested");
  }

  /**
   * Starts a crawl of a site on the limit and policy its source saved, and writes nothing to the
   * source: `seedUrls` and `reserveDocuments` shape this run only. A site with no source yet gets
   * one with `limit` and the default policy, as {@link registerSource} would register it.
   */
  async enqueueOnSavedSettings(input: Omit<CrawlStartInput, "policy">): Promise<CrawlStartResult> {
    return this.start(input, "saved");
  }

  private async start(input: CrawlStartInput, settings: "requested" | "saved"): Promise<CrawlStartResult> {
    const requestedUrl = normalizeBaseUrl(input.url);
    await (this.dependencies.assertCrawlUrlAllowed ?? assertPublicWebsiteUrl)(requestedUrl);
    const seeds = await normalizeSeedUrls(
      input.seedUrls ?? [],
      requestedUrl,
      (candidate, base) => this.seedInScope(candidate, base),
    );
    // Read-only, so a start the plan refuses leaves no source behind.
    const existing = await this.dependencies.documentIngestionService.findWebsiteSource?.({
      workspaceId: input.workspaceId,
      url: requestedUrl,
    }) ?? null;
    const saved = settings === "saved" && existing ? savedCrawlSettings(existing.config, input.limit) : null;
    const limit = saved?.limit ?? input.limit;
    const policy = saved?.policy ?? normalizeWebsiteCrawlPolicy({
      ...DEFAULT_WEBSITE_CRAWL_POLICY,
      ...(input.policy ?? {}),
    });
    const cap = await this.capToPlan({ ...input, limit, sourceId: existing?.id ?? null, reserve: input.reserveDocuments ?? 0 });
    const limitedByPlan = cap.kind === "capped";
    const checkpoint = seeds.urls.length > 0 || limitedByPlan
      ? { ...emptyWebsiteCrawlCheckpoint(), queuedUrls: seeds.urls, limitedByPlan }
      : null;
    const source = saved ? existing : await this.dependencies.documentIngestionService.resolveSource?.({
      workspaceId: input.workspaceId,
      source: {
        kind: "website",
        url: requestedUrl,
        config: {
          url: requestedUrl,
          // The operator's own request. The plan caps each job, never the saved setting, so a
          // later recrawl is capped by what the plan holds then.
          limit,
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
        cap: cap.kind === "capped" ? { requested: limit, effective: cap.limit, remaining: cap.remaining } : null,
      });
    }
    return {
      ...result,
      seeded: started.created && seeds.urls.length > 0,
      limitedByPlan: started.created && limitedByPlan,
    };
  }

  /**
   * Registers a site as a document source and starts no crawl, in the order a start takes: the
   * address is checked, a source the site already has is returned untouched (its saved limit and
   * policy stay), and a new one is created only once the plan has a page for it after
   * `reserveDocuments`, so a refusal leaves no empty source behind.
   */
  async registerSource(input: {
    accountId?: string | null;
    workspaceId: string;
    url: string;
    limit: number;
    reserveDocuments?: number;
  }): Promise<{ sourceId: string; requestedUrl: string; created: boolean }> {
    const requestedUrl = normalizeBaseUrl(input.url);
    await (this.dependencies.assertCrawlUrlAllowed ?? assertPublicWebsiteUrl)(requestedUrl);
    const ingestion = this.dependencies.documentIngestionService;
    const existing = await ingestion.findWebsiteSource?.({ workspaceId: input.workspaceId, url: requestedUrl }) ?? null;
    if (existing) return { sourceId: existing.id, requestedUrl, created: false };
    await this.capToPlan({ ...input, sourceId: null, reserve: input.reserveDocuments ?? 0 });
    const source = await ingestion.resolveSource?.({
      workspaceId: input.workspaceId,
      source: {
        kind: "website",
        url: requestedUrl,
        config: { url: requestedUrl, limit: input.limit, policy: normalizeWebsiteCrawlPolicy(DEFAULT_WEBSITE_CRAWL_POLICY) },
        metadata: { requestedUrl },
      },
    });
    if (!source) throw new WebsiteCrawlerUnavailableError("Document sources are not configured");
    return { sourceId: source.id, requestedUrl, created: true };
  }

  /**
   * The page limit the plan lets this crawl start with. A refusal when the plan has no room for a
   * single page, so the crawl is never queued only to be stopped at its first one.
   */
  private async capToPlan(input: {
    accountId?: string | null;
    workspaceId: string;
    sourceId: string | null;
    limit: number;
    reserve?: number;
  }): Promise<Exclude<CrawlCap, { kind: "exhausted" }>> {
    const allowance = await this.dependencies.documentAllowance?.documentAllowance({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      sourceId: input.sourceId,
    }) ?? null;
    const cap = capCrawlToAllowance({ requested: input.limit, allowance, reserve: input.reserve ?? 0 });
    if (cap.kind === "exhausted") {
      const held = input.reserve ? `, and this crawl keeps ${input.reserve} of them free for other uploads` : "";
      throw usageLimitExceeded(
        `The plan's document limit is reached: ${cap.used} of ${cap.limit} documents are stored${held}, so there is no room to add pages. Remove documents or choose a plan with a higher limit.`,
        { resource: "stored_documents", limit: cap.limit, used: cap.used },
      );
    }
    return cap;
  }

  private async seedInScope(candidate: string, base: string): Promise<boolean> {
    if (this.dependencies.crawlScope) return this.dependencies.crawlScope.isInScope(candidate, base);
    return new URL(candidate).host === new URL(base).host;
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
    // The source's own pages count toward what it may hold, since a recrawl replaces them.
    const cap = await this.capToPlan(input);
    const limitedByPlan = cap.kind === "capped";
    const admission = await this.dependencies.repository.createForSource({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      sourceId: input.sourceId,
      requestedUrl,
      limit: cap.limit,
      policy,
      trigger: input.trigger ?? "manual",
      ...(limitedByPlan ? { checkpoint: { ...emptyWebsiteCrawlCheckpoint(), limitedByPlan } } : {}),
    });
    if (!admission) {
      throw notFound("Source not found");
    }
    const result = await this.admit(admission);
    if (admission.created) {
      await this.reportStart({
        workspaceId: input.workspaceId,
        jobId: admission.job.id,
        seeds: { urls: [], dropped: 0 },
        cap: cap.kind === "capped" ? { requested: input.limit, effective: cap.limit, remaining: cap.remaining } : null,
      });
    }
    return result;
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
