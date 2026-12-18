import {
  classifyWebsiteCrawlerFailure,
  WebsiteCrawlerProviderError,
  WebsiteCrawlerStreamCallbackError,
  redactSensitiveText,
  toWebsiteCrawlerProviderError,
} from "./errors.js";
import type {
  WebsiteCrawlCheckpointEvent,
  WebsiteCrawlPage,
  WebsiteCrawlResult,
  WebsiteCrawlerProvider,
} from "./provider.js";
import { assertPublicWebsiteUrl } from "./urlPolicy.js";
import {
  buildWebsiteExternalDocumentId,
  normalizeBaseUrl,
  normalizePageUrl,
  redactWebsiteCrawlerUrl,
  safeFailureSourceUrl,
} from "./pageUrls.js";
import {
  emptyWebsiteCrawlCheckpoint,
  listsEveryCrawlUrl,
  normalizeWebsiteCrawlCheckpoint,
  normalizeWebsiteCrawlPolicy,
  type WebsiteCrawlCheckpoint,
  type WebsiteCrawlPolicy,
} from "./policy.js";
import {
  crawlSawWholeSite,
  pagesSeenByCrawl,
  reconcileMissingPages,
  type MissingPageCounts,
  type WebsiteMissingPageStore,
} from "./missingPages.js";
import type { WebsitePageProbe } from "./missingPageVerification.js";
import type { CrawlTrigger } from "./recrawlSchedule.js";
import { isUsageLimitExceededError, usageLimitResourceOf } from "../../shared/domain/usageLimitPolicy.js";
import { usageLimitExceeded } from "../../shared/domain/errors.js";
import type { AppLogger } from "../../shared/observability/logger.js";

// Pages exceeding this character count are skipped during ingestion to avoid
// embedding auto-generated dumps, log outputs, or other oversized content that
// would degrade retrieval quality and consume disproportionate resources.
const MAX_PAGE_CONTENT_LENGTH = 500_000;
export const WEBSITE_CRAWL_CHECKPOINT_PERSIST_INTERVAL_MS = 1_000;

export interface WebsiteCrawlerDocumentIngestionPort {
  ingest(input: {
    accountId?: string | null;
    workspaceId: string;
    title: string;
    content: string;
    metadata?: Record<string, unknown>;
    externalDocumentId?: string | null;
    source?: { id: string } | { kind: "website"; url: string; config?: Record<string, unknown>; metadata?: Record<string, unknown> };
    images?: WebsiteCrawlPage["images"];
  }): Promise<{ documentId: string; status: string }>;
  resolveSource?(input: {
    workspaceId: string;
    source:
      | { id: string }
      | { kind: "website"; url: string; config?: Record<string, unknown>; metadata?: Record<string, unknown> };
  }): Promise<{ id: string }>;
  findWebsiteSource?(input: { workspaceId: string; url: string }): Promise<{ id: string; config: Record<string, unknown> } | null>;
  updateSourceSyncState?(input: {
    workspaceId: string;
    sourceId: string;
    status: string;
    syncedAt?: Date | null;
  }): Promise<void>;
  /** Removes exactly the given pages of the source, which a complete crawl found gone. */
  reapMissingPages?(input: {
    workspaceId: string;
    sourceId: string;
    documentIds: readonly string[];
  }): Promise<{ deletedCount: number; deletedContentBytes: number }>;
}

export interface WebsiteCrawlerAuditPort {
  record(input: {
    accountId?: string | null;
    workspaceId?: string | null;
    eventType: string;
    eventStatus: "success" | "failure";
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}

interface WebsiteCrawlPublicationResult {
  provider: string;
  runId: string | null;
  status: string | null;
  outcome: "completed" | "yielded";
  requestedUrl: string;
  accepted: number;
  skipped: number;
  failed: number;
  documents: Array<{
    externalDocumentId: string;
    documentId: string;
    status: string;
    sourceUrl: string;
    canonicalUrl: string | null;
  }>;
  failures: Array<{
    sourceUrl: string;
    reason: string;
  }>;
  /** The crawl stopped at a page limit the plan's documents set, with pages of the site left unread. */
  limitedByPlan: boolean;
}

export class WebsiteCrawlerService {
  constructor(private readonly dependencies: {
    provider: WebsiteCrawlerProvider;
    documentIngestionService: WebsiteCrawlerDocumentIngestionPort;
    auditService?: WebsiteCrawlerAuditPort;
    missingPages?: WebsiteMissingPageStore;
    /** Asks the site whether a missing page is gone before it is removed. Without one, none is removed. */
    pageProbe?: WebsitePageProbe;
    logger?: Pick<AppLogger, "info" | "warn">;
    assertCrawlUrlAllowed?: (url: string) => Promise<void>;
  }) {}

  async crawlAndPublish(input: {
    accountId?: string | null;
    workspaceId: string;
    sourceId?: string | null;
    url: string;
    limit: number;
    signal?: AbortSignal;
    maxDurationMs?: number;
    policy?: Partial<WebsiteCrawlPolicy>;
    checkpoint?: WebsiteCrawlCheckpoint | null;
    onCheckpoint?: (checkpoint: WebsiteCrawlCheckpoint) => Promise<void>;
    /** Who started the crawl; `manual` unless the recrawl sweep queued it. */
    trigger?: CrawlTrigger;
    /** When the crawl's job started, for a crawl run in slices; this slice's start when omitted. */
    crawlStartedAt?: Date;
    /** Whether this crawl is still the newest of the source's crawls, asked right before missing pages are removed or held. */
    isNewestCrawlOfSource?: (sourceId: string) => Promise<boolean>;
  }): Promise<WebsiteCrawlPublicationResult> {
    const crawlStartedAt = input.crawlStartedAt ?? new Date();
    const websiteBaseUrl = normalizeBaseUrl(input.url);
    const safeWebsiteBaseUrl = redactWebsiteCrawlerUrl(websiteBaseUrl);
    const policy = normalizeWebsiteCrawlPolicy(input.policy ?? {});
    const checkpoint = normalizeWebsiteCrawlCheckpoint(input.checkpoint ?? emptyWebsiteCrawlCheckpoint());
    const resumedCheckpointListsEveryUrl = listsEveryCrawlUrl(checkpoint);
    const checkpointSets = {
      discovered: new Set(checkpoint.discoveredUrls),
      queued: new Set(checkpoint.queuedUrls),
      processing: new Set(checkpoint.processingUrls),
      processed: new Set(checkpoint.processedCanonicalUrls),
      contentHashes: new Set(checkpoint.processedContentHashes ?? []),
    };
    // Set when ingestion reports a tier-quota rejection mid-crawl. The provider's
    // per-page error handling swallows callback throws, so instead of throwing we
    // capture the error, abort the crawl, and rethrow once the run unwinds — the
    // caller then gets the 429 rather than a frontier full of generic failures.
    let usageLimitError: unknown = null;
    // Set when ingestion is refused for the plan's stored documents. The crawl then stops with the
    // pages it has: the plan's room ran out, which is the crawl's end, not a failure of it.
    let documentLimitReached = false;
    let checkpointDirty = false;
    let checkpointPersistenceTimer: ReturnType<typeof setTimeout> | null = null;
    let checkpointPersistenceWrite: Promise<void> | null = null;
    const writeCheckpoint = async (): Promise<void> => {
      checkpoint.discoveredUrls = [...checkpointSets.discovered];
      checkpoint.queuedUrls = [...checkpointSets.queued];
      checkpoint.processingUrls = [...checkpointSets.processing];
      checkpoint.processedCanonicalUrls = [...checkpointSets.processed];
      checkpoint.processedContentHashes = [...checkpointSets.contentHashes];
      await input.onCheckpoint?.({ ...checkpoint });
    };
    const scheduleCheckpointPersistence = (): void => {
      if (!input.onCheckpoint || !checkpointDirty || checkpointPersistenceTimer || checkpointPersistenceWrite) {
        return;
      }
      checkpointPersistenceTimer = setTimeout(() => {
        checkpointPersistenceTimer = null;
        // A timer has no caller to receive a persistence error. Retain its
        // rejected promise so the crawl's terminal flush surfaces it instead.
        void flushCheckpointIfDirty().catch(() => undefined);
      }, WEBSITE_CRAWL_CHECKPOINT_PERSIST_INTERVAL_MS);
    };
    const flushCheckpointIfDirty = async (): Promise<void> => {
      if (checkpointPersistenceWrite) {
        await checkpointPersistenceWrite;
      }
      if (!checkpointDirty) return;
      checkpointDirty = false;
      checkpointPersistenceWrite = writeCheckpoint().then(() => {
        checkpointPersistenceWrite = null;
        scheduleCheckpointPersistence();
      });
      await checkpointPersistenceWrite;
    };
    const persistCheckpoint = async (): Promise<void> => {
      if (!input.onCheckpoint) return;
      checkpointDirty = true;
      scheduleCheckpointPersistence();
    };
    const flushCheckpointPersistence = async (): Promise<void> => {
      if (!input.onCheckpoint) return;
      if (checkpointPersistenceTimer) {
        clearTimeout(checkpointPersistenceTimer);
        checkpointPersistenceTimer = null;
      }
      if (checkpointPersistenceWrite) {
        await checkpointPersistenceWrite;
      }
      if (checkpointPersistenceTimer) {
        clearTimeout(checkpointPersistenceTimer);
        checkpointPersistenceTimer = null;
      }
      await flushCheckpointIfDirty();
    };
    const recordCheckpointEvent = async (event: WebsiteCrawlCheckpointEvent) => {
      if ((usageLimitError || documentLimitReached) && event.type === "processed") {
        return;
      }
      if (event.type === "dropped" || event.type === "sitemap_unread") {
        if (event.type === "dropped") checkpoint.linksDroppedAtLimit = true;
        else checkpoint.sitemapUnread = true;
        await persistCheckpoint();
        return;
      }
      const canonical = event.canonicalUrl ?? event.url;
      if (event.type === "discovered") {
        checkpointSets.discovered.add(canonical);
        checkpointSets.queued.add(event.url);
      } else if (event.type === "processing") {
        checkpointSets.queued.delete(event.url);
        checkpointSets.processing.add(event.url);
      } else {
        checkpointSets.queued.delete(event.url);
        checkpointSets.processing.delete(event.url);
        checkpointSets.processed.add(canonical);
        checkpoint.lastProcessedAt = new Date().toISOString();
      }
      await persistCheckpoint();
    };
    let documentSource: { id: string } | null = null;
    try {
      await (this.dependencies.assertCrawlUrlAllowed ?? assertPublicWebsiteUrl)(websiteBaseUrl);
      // Call through the service so instance resolvers keep their receiver.
      const ingestionService = this.dependencies.documentIngestionService;
      if (input.sourceId) {
        if (!ingestionService.resolveSource) {
          throw new Error("Unable to resolve selected source");
        }
        documentSource = await ingestionService.resolveSource({
          workspaceId: input.workspaceId,
          source: { id: input.sourceId },
        });
        if (!documentSource || documentSource.id !== input.sourceId) {
          throw new Error("Unable to resolve selected source");
        }
      } else {
        documentSource = await ingestionService.resolveSource?.({
          workspaceId: input.workspaceId,
          source: {
            kind: "website",
            url: safeWebsiteBaseUrl,
            config: {
              url: safeWebsiteBaseUrl,
              limit: input.limit,
              policy,
            },
            metadata: {
              requestedUrl: safeWebsiteBaseUrl,
              provider: redactSensitiveText(this.dependencies.provider.name),
            },
          },
        }) ?? null;
      }
    } catch (error) {
      await this.auditCrawlFailure(input, safeWebsiteBaseUrl, error);
      if (documentSource) {
        await this.safeUpdateSourceSyncState({
          workspaceId: input.workspaceId,
          sourceId: documentSource.id,
          status: "failure",
        });
      }
      throw error;
    }

    const flushCheckpointAfterFailure = async (): Promise<void> => {
      try {
        await flushCheckpointPersistence();
      } catch (error) {
        this.dependencies.logger?.warn(
          {
            role: "website-crawler",
            workspaceId: input.workspaceId,
            sourceId: documentSource?.id ?? null,
            requestedUrl: safeWebsiteBaseUrl,
            err: error,
          },
          "Failed to persist website crawl checkpoint after crawl failure",
        );
      }
    };

    const result: WebsiteCrawlPublicationResult = {
      provider: this.dependencies.provider.name,
      runId: null,
      status: null,
      outcome: "completed",
      requestedUrl: safeWebsiteBaseUrl,
      accepted: checkpoint.accepted,
      skipped: checkpoint.skipped,
      failed: checkpoint.failed,
      documents: [],
      failures: [],
      limitedByPlan: false,
    };

    const assertCrawlUrlAllowed = this.dependencies.assertCrawlUrlAllowed ?? assertPublicWebsiteUrl;
    const seen = new Set<string>();
    let frontierExhausted = false;
    let pagesPastLimit = false;
    const completedPageCount = checkpoint.accepted + checkpoint.skipped + checkpoint.failed;
    const remainingLimit = Math.max(input.limit - completedPageCount, 0);
    let pageCount = 0;

    const crawlAbortController = new AbortController();
    if (input.signal) {
      if (input.signal.aborted) {
        crawlAbortController.abort();
      } else {
        input.signal.addEventListener("abort", () => crawlAbortController.abort(), { once: true });
      }
    }
    const crawlSignal = crawlAbortController.signal;

    const ingestPage = async (page: WebsiteCrawlPage): Promise<void> => {
      if (usageLimitError || documentLimitReached) return;
      if (pageCount >= remainingLimit) {
        pagesPastLimit = true;
        return;
      }
      pageCount += 1;

      this.throwIfAborted(input.signal);
      const providerFailureReason = getProviderFailureReason(page);
      if (providerFailureReason) {
        result.failed += 1;
        checkpoint.failed += 1;
        result.failures.push({
          sourceUrl: safeFailureSourceUrl(page.sourceUrl),
          reason: providerFailureReason,
        });
        await persistCheckpoint();
        return;
      }

      const content = page.content.trim();
      if (!content) {
        result.skipped += 1;
        checkpoint.skipped += 1;
        result.failures.push({
          sourceUrl: safeFailureSourceUrl(page.sourceUrl),
          reason: "Page did not contain crawlable content",
        });
        await persistCheckpoint();
        return;
      }

      if (content.length > MAX_PAGE_CONTENT_LENGTH) {
        result.skipped += 1;
        checkpoint.skipped += 1;
        result.failures.push({
          sourceUrl: safeFailureSourceUrl(page.sourceUrl),
          reason: `Page content exceeds maximum length (${MAX_PAGE_CONTENT_LENGTH.toLocaleString()} characters)`,
        });
        await persistCheckpoint();
        return;
      }

      let canonicalKey: string;
      try {
        const sourceUrl = normalizePageUrl(page.sourceUrl);
        canonicalKey = normalizePageUrl(page.canonicalUrl || sourceUrl);
      } catch {
        result.failed += 1;
        checkpoint.failed += 1;
        result.failures.push({
          sourceUrl: safeFailureSourceUrl(page.sourceUrl),
          reason: "Page URL was invalid",
        });
        await persistCheckpoint();
        return;
      }
      if (seen.has(canonicalKey)) return;
      if (checkpointSets.processed.has(canonicalKey)) return;
      seen.add(canonicalKey);
      const contentHash = typeof page.metadata?.normalizedContentHash === "string"
        ? page.metadata.normalizedContentHash.trim()
        : "";
      if (contentHash && checkpointSets.contentHashes.has(contentHash)) {
        checkpointSets.processed.add(canonicalKey);
        result.skipped += 1;
        checkpoint.skipped += 1;
        result.failures.push({
          sourceUrl: safeFailureSourceUrl(page.sourceUrl),
          reason: "Duplicate normalized content",
        });
        await persistCheckpoint();
        return;
      }
      const providerSkipReason = getProviderSkipReason(page, policy);
      if (providerSkipReason) {
        checkpointSets.processed.add(canonicalKey);
        result.skipped += 1;
        checkpoint.skipped += 1;
        result.failures.push({
          sourceUrl: safeFailureSourceUrl(page.sourceUrl),
          reason: providerSkipReason,
        });
        await persistCheckpoint();
        return;
      }

      try {
        const sourceUrl = normalizePageUrl(page.sourceUrl);
        await assertCrawlUrlAllowed(sourceUrl);
        const canonicalUrl = normalizePageUrl(page.canonicalUrl || sourceUrl);
        await assertCrawlUrlAllowed(canonicalUrl);
        const safeSourceUrl = redactWebsiteCrawlerUrl(sourceUrl);
        const safeCanonicalUrl = redactWebsiteCrawlerUrl(canonicalUrl);
        const externalDocumentId = buildWebsiteExternalDocumentId({
          websiteBaseUrl: safeWebsiteBaseUrl,
          pageUrl: safeCanonicalUrl,
        });
        const document = await this.dependencies.documentIngestionService.ingest({
          accountId: input.accountId,
          workspaceId: input.workspaceId,
          title: page.title?.trim() || safeSourceUrl,
          content,
          externalDocumentId,
          source: documentSource ? { id: documentSource.id } : {
            kind: "website",
            url: safeWebsiteBaseUrl,
            config: {
              url: safeWebsiteBaseUrl,
              limit: input.limit,
              policy,
            },
            metadata: {
              requestedUrl: safeWebsiteBaseUrl,
              provider: this.dependencies.provider.name,
            },
          },
          metadata: buildDocumentMetadata({
            page,
            sourceUrl: safeSourceUrl,
            canonicalUrl: safeCanonicalUrl,
          }),
          // Offsets index `content`, which is the page text trimmed; the crawler's text is already trimmed.
          images: page.images ?? [],
        });
        result.accepted += 1;
        checkpoint.accepted += 1;
        checkpointSets.processed.add(canonicalKey);
        if (contentHash) {
          checkpointSets.contentHashes.add(contentHash);
        }
        result.documents.push({
          externalDocumentId,
          documentId: document.documentId,
          status: document.status,
          sourceUrl: safeSourceUrl,
          canonicalUrl: safeCanonicalUrl,
        });
        await persistCheckpoint();
      } catch (error) {
        // A usage-limit rejection means the account has exhausted its tier quota.
        // Every remaining page would fail the same way, so capture it, abort the
        // crawl (the provider stops fetching the frontier), and rethrow after the
        // run unwinds instead of churning through pages as generic failures.
        if (usageLimitResourceOf(error) === "stored_documents") {
          documentLimitReached = true;
          crawlAbortController.abort();
          return;
        }
        if (isUsageLimitExceededError(error)) {
          usageLimitError = error;
          crawlAbortController.abort();
          return;
        }
        result.failed += 1;
        checkpoint.failed += 1;
        result.failures.push({
          sourceUrl: safeFailureSourceUrl(page.sourceUrl),
          reason: "Failed to publish crawled page",
        });
        await persistCheckpoint();
      }
    };

    try {
      this.throwIfAborted(input.signal);
      if (remainingLimit === 0) {
        result.status = "completed";
      } else if (this.dependencies.provider.crawlStream) {
        const streamResult = await this.crawlProviderStream(
          {
            url: websiteBaseUrl,
            limit: remainingLimit,
            totalLimit: input.limit,
            maxDurationMs: input.maxDurationMs,
            signal: crawlSignal,
            policy,
            checkpoint,
            onCheckpointEvent: recordCheckpointEvent,
          },
          ingestPage,
        );
        result.provider = streamResult.provider;
        result.status = streamResult.status ?? null;
        result.outcome = streamResult.outcome ?? "completed";
        result.runId = streamResult.runId ?? null;
        frontierExhausted = streamResult.frontierExhausted === true;
      } else {
        const providerResult = await this.crawlProvider({
          url: websiteBaseUrl,
          limit: remainingLimit,
          totalLimit: input.limit,
          maxDurationMs: input.maxDurationMs,
          signal: crawlSignal,
          policy,
          checkpoint,
          onCheckpointEvent: recordCheckpointEvent,
        });
        result.provider = providerResult.provider;
        result.status = providerResult.status ?? null;
        result.outcome = providerResult.outcome ?? "completed";
        result.runId = providerResult.runId ?? null;
        frontierExhausted = providerResult.frontierExhausted === true;
        if (providerResult.invalidPages && providerResult.invalidPages > 0) {
          result.failed += providerResult.invalidPages;
          checkpoint.failed += providerResult.invalidPages;
          for (let index = 0; index < providerResult.invalidPages; index += 1) {
            result.failures.push({
              sourceUrl: "invalid-provider-page",
              reason: "Provider returned an invalid page result",
            });
          }
          await persistCheckpoint();
        }
        for (const page of providerResult.pages) {
          await ingestPage(page);
        }
      }
      this.throwIfAborted(input.signal);
    } catch (error) {
      // A captured tier-quota rejection takes precedence over the abort error the
      // provider surfaces once we stop it, so the caller sees the real 429 cause.
      const surfaced = usageLimitError ?? error;
      // The provider surfaces the abort that stopped it; for a plan's document limit that stop is
      // how the crawl ends, so it falls through to the ending below.
      if (!(documentLimitReached && !usageLimitError && !input.signal?.aborted)) {
        await flushCheckpointAfterFailure();
        await this.auditCrawlFailure(input, safeWebsiteBaseUrl, surfaced);
        if (documentSource) {
          await this.safeUpdateSourceSyncState({
            workspaceId: input.workspaceId,
            sourceId: documentSource.id,
            status: "failure",
          });
        }
        throw surfaced;
      }
    }

    // The provider may stop gracefully after we abort rather than throwing; if a
    // tier-quota rejection was captured mid-crawl, surface it as a crawl failure.
    if (usageLimitError) {
      await flushCheckpointAfterFailure();
      await this.auditCrawlFailure(input, safeWebsiteBaseUrl, usageLimitError);
      if (documentSource) {
        await this.safeUpdateSourceSyncState({
          workspaceId: input.workspaceId,
          sourceId: documentSource.id,
          status: "failure",
        });
      }
      // Not expected to be reachable: isUsageLimitExceededError only sets usageLimitError from a
      // caught value, which is always a real AppError-like Error in practice. Fall back to an
      // equivalent structured error so downstream duck-typing (errorHandler.ts) still sees the
      // usage_limit_exceeded code and 429 status if that ever changes.
      throw usageLimitError instanceof Error ? usageLimitError : usageLimitExceeded("Usage limit exceeded", usageLimitError);
    }

    if (documentLimitReached) {
      // Stopped by the plan's room, not out of pages: the pages already stored stay, and the crawl never saw the whole site.
      result.outcome = "completed";
      frontierExhausted = false;
      checkpoint.limitedByPlan = true;
    }
    await flushCheckpointPersistence();

    if (result.outcome === "yielded") {
      return result;
    }
    // A site that ran out of pages before the cap was not held back by it.
    result.limitedByPlan = checkpoint.limitedByPlan === true && !(frontierExhausted && !pagesPastLimit);

    let missingPageCounts: MissingPageCounts | null = null;
    if (documentSource) {
      await this.safeUpdateSourceSyncState({
        workspaceId: input.workspaceId,
        sourceId: documentSource.id,
        status: result.failed > 0 ? "failure" : "success",
        syncedAt: new Date(),
      });

      // The checkpoint carries every page earlier slices (and a run before a pause) processed, so a
      // crawl that finished over several slices sees the whole site too.
      const sawWholeSite = crawlSawWholeSite({
        status: result.status,
        failedPageCount: result.failed,
        frontierExhausted: frontierExhausted && !pagesPastLimit,
        linksDroppedAtLimit: checkpoint.linksDroppedAtLimit === true,
        sitemapUnread: checkpoint.sitemapUnread === true,
        resumedCheckpointListsEveryUrl,
      });
      if (sawWholeSite) {
        const sourceId = documentSource.id;
        const isNewestCrawlOfSource = input.isNewestCrawlOfSource;
        try {
          const reconciliation = await reconcileMissingPages({
            store: this.dependencies.missingPages,
            ingestion: this.dependencies.documentIngestionService,
            audit: this.dependencies.auditService,
            probe: this.dependencies.pageProbe,
          }, {
            accountId: input.accountId,
            workspaceId: input.workspaceId,
            sourceId,
            websiteBaseUrl: safeWebsiteBaseUrl,
            seenExternalDocumentIds: pagesSeenByCrawl({
              websiteBaseUrl: safeWebsiteBaseUrl,
              processedCanonicalUrls: checkpointSets.processed,
              publishedExternalDocumentIds: result.documents.map((document) => document.externalDocumentId),
            }),
            crawlStartedAt,
            signal: input.signal,
            ...(isNewestCrawlOfSource ? { isNewestCrawlOfSource: () => isNewestCrawlOfSource(sourceId) } : {}),
          });
          if (reconciliation.status === "superseded") {
            this.dependencies.logger?.info(
              { role: "website-crawler", workspaceId: input.workspaceId, sourceId },
              "Skipped missing-page removal: a newer crawl of the source exists",
            );
          } else if (reconciliation.status === "reconciled") {
            missingPageCounts = reconciliation.counts;
            this.dependencies.logger?.info(
              { role: "website-crawler", workspaceId: input.workspaceId, sourceId, missingPages: reconciliation.counts },
              "Reconciled missing website pages",
            );
          }
        } catch (error) {
          this.dependencies.logger?.warn(
            {
              role: "website-crawler",
              workspaceId: input.workspaceId,
              sourceId,
              requestedUrl: safeWebsiteBaseUrl,
              err: error,
            },
            "Failed to reap missing website pages after crawl",
          );
          // Reaping is best-effort cleanup; the crawl itself succeeded.
        }
      }
    }
    await this.auditResult(input, result, missingPageCounts);
    return result;
  }

  private async crawlProvider(input: {
    url: string;
    limit: number;
    totalLimit?: number;
    signal?: AbortSignal;
    maxDurationMs?: number;
    policy?: WebsiteCrawlPolicy;
    checkpoint?: WebsiteCrawlCheckpoint;
    onCheckpointEvent?: (event: WebsiteCrawlCheckpointEvent) => Promise<void>;
  }) {
    try {
      return normalizeProviderResult(
        await this.dependencies.provider.crawl(input),
        this.dependencies.provider.name,
        input.limit,
      );
    } catch (error) {
      throw toWebsiteCrawlerProviderError(error, this.dependencies.provider.name);
    }
  }

  private async crawlProviderStream(
    input: {
      url: string;
      limit: number;
      totalLimit?: number;
      signal?: AbortSignal;
      maxDurationMs?: number;
      policy?: WebsiteCrawlPolicy;
      checkpoint?: WebsiteCrawlCheckpoint;
      onCheckpointEvent?: (event: WebsiteCrawlCheckpointEvent) => Promise<void>;
    },
    onPage: (page: WebsiteCrawlPage) => Promise<void>,
  ): Promise<Omit<WebsiteCrawlResult, "pages">> {
    const provider = this.dependencies.provider;
    if (!provider.crawlStream) {
      throw new Error("Website crawler provider does not support streaming");
    }
    try {
      return await provider.crawlStream(
        {
          ...input,
          onCheckpointEvent: input.onCheckpointEvent && (async (event) => {
            try {
              await input.onCheckpointEvent?.(event);
            } catch (error) {
              throw new WebsiteCrawlerStreamCallbackError(error);
            }
          }),
        },
        async (page) => {
          try {
            await onPage(page);
          } catch (error) {
            throw new WebsiteCrawlerStreamCallbackError(error);
          }
        },
      );
    } catch (error) {
      if (error instanceof WebsiteCrawlerStreamCallbackError) {
        throw error.callbackError;
      }
      throw toWebsiteCrawlerProviderError(error, this.dependencies.provider.name);
    }
  }

  private throwIfAborted(signal: AbortSignal | undefined): void {
    if (signal?.aborted) {
      throw new WebsiteCrawlerProviderError("Website crawler request was aborted", {
        provider: this.dependencies.provider.name,
      });
    }
  }

  private async auditCrawlFailure(
    input: { accountId?: string | null; workspaceId: string; trigger?: CrawlTrigger },
    requestedUrl: string,
    error: unknown,
  ): Promise<void> {
    if (!this.dependencies.auditService) {
      return;
    }
    const failure = classifyWebsiteCrawlerFailure(error);
    await this.dependencies.auditService.record({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
        eventType: "document.website_crawler.crawl",
      eventStatus: "failure",
      metadata: {
        provider: redactSensitiveText(this.dependencies.provider.name),
        trigger: input.trigger ?? "manual",
        requestedUrl,
        accepted: 0,
        skipped: 0,
        failed: 0,
        failureCode: failure.code,
        ...(failure.statusCode ? { failureStatusCode: failure.statusCode } : {}),
      },
    });
  }

  private async auditResult(
    input: { accountId?: string | null; workspaceId: string; trigger?: CrawlTrigger },
    result: WebsiteCrawlPublicationResult,
    missingPages: MissingPageCounts | null,
  ): Promise<void> {
    if (!this.dependencies.auditService) {
      return;
    }
    await this.dependencies.auditService.record({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
        eventType: "document.website_crawler.crawl",
      eventStatus: result.failed > 0 ? "failure" : "success",
      metadata: {
        provider: result.provider,
        trigger: input.trigger ?? "manual",
        runId: result.runId,
        requestedUrl: result.requestedUrl,
        accepted: result.accepted,
        skipped: result.skipped,
        failed: result.failed,
        ...(missingPages ? { missingPages } : {}),
      },
    });
  }

  private async safeUpdateSourceSyncState(input: { workspaceId: string; sourceId: string; status: string; syncedAt?: Date | null }): Promise<void> {
    try {
      await this.dependencies.documentIngestionService.updateSourceSyncState?.(input);
    } catch {
      // Best-effort sync metadata updates should not affect crawl success/failure outcomes.
    }
  }
}

// Per-document metadata is intentionally narrow. Run-level and source-level
// fields (websiteBaseUrl, provider, runId) live on document_sources.metadata
// to avoid duplicating run/origin context across every page. Provider-supplied
// fields are pulled by a fixed allow-list AND validated for primitive shape
// and bounded length so an untrusted or buggy provider cannot poison
// user-facing metadata, smuggle secrets, or push hostile nested structures
// (e.g. prototype-pollution payloads) into the JSONB column.
const PROVIDER_METADATA_STRING_MAX_LENGTH = 1024;

type ProviderMetadataKey =
  | "httpStatus"
  | "etag"
  | "lastModified"
  | "pageType"
  | "skipReason"
  | "extractedContainer"
  | "normalizedContentHash"
  | "qualityScore";
type ProviderMetadataValueType = "number" | "string";

const PROVIDER_DOCUMENT_METADATA_ALLOWLIST: ReadonlyArray<{
  key: ProviderMetadataKey;
  type: ProviderMetadataValueType;
}> = [
  { key: "httpStatus", type: "number" },
  { key: "etag", type: "string" },
  { key: "lastModified", type: "string" },
  { key: "pageType", type: "string" },
  { key: "skipReason", type: "string" },
  { key: "extractedContainer", type: "string" },
  { key: "normalizedContentHash", type: "string" },
  { key: "qualityScore", type: "number" },
];

const coerceAllowedValue = (
  value: unknown,
  type: ProviderMetadataValueType,
): number | string | undefined => {
  if (type === "number") {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  }
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > PROVIDER_METADATA_STRING_MAX_LENGTH) {
    return undefined;
  }
  return trimmed;
};

const pickAllowedProviderMetadata = (raw: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const { key, type } of PROVIDER_DOCUMENT_METADATA_ALLOWLIST) {
    const coerced = coerceAllowedValue(raw[key], type);
    if (coerced !== undefined) {
      out[key] = coerced;
    }
  }
  return out;
};

const buildDocumentMetadata = (input: {
  page: WebsiteCrawlPage;
  sourceUrl: string;
  canonicalUrl: string;
}): Record<string, unknown> => ({
  sourceUrl: input.sourceUrl,
  // canonicalUrl is always present so downstream consumers can rely on the key;
  // when the page has no separate canonical it equals sourceUrl by design.
  canonicalUrl: input.canonicalUrl || input.sourceUrl,
  ...pickAllowedProviderMetadata(input.page.metadata ?? {}),
});

const getProviderSkipReason = (
  page: WebsiteCrawlPage,
  _policy: WebsiteCrawlPolicy,
): string | null => {
  const metadata = page.metadata ?? {};
  const skipReason = typeof metadata.skipReason === "string" ? metadata.skipReason.trim() : "";
  if (skipReason) {
    return skipReason;
  }
  const pageType = typeof metadata.pageType === "string" ? metadata.pageType : "";
  if (pageType === "listing" || pageType === "search" || pageType === "feed" || pageType === "asset") {
    return `Skipped ${pageType} page`;
  }
  return null;
};

const getProviderFailureReason = (page: WebsiteCrawlPage): string | null => {
  const metadata = page.metadata ?? {};
  const crawlerStatus = typeof metadata.crawlerStatus === "string" ? metadata.crawlerStatus : "";
  if (crawlerStatus !== "failed") {
    return null;
  }
  const error = typeof metadata.error === "string" ? metadata.error.trim() : "";
  return error ? `Crawler failed: ${redactSensitiveText(error)}` : "Crawler failed to fetch page";
};

const normalizeProviderResult = (
  value: unknown,
  fallbackProviderName: string,
  limit: number,
): WebsiteCrawlResult => {
  if (!value || typeof value !== "object") {
    throw new WebsiteCrawlerProviderError("Website crawler provider returned an invalid result", {
      provider: fallbackProviderName,
    });
  }

  const typed = value as {
    provider?: unknown;
    runId?: unknown;
    status?: unknown;
    outcome?: unknown;
    frontierExhausted?: unknown;
    pages?: unknown;
  };
  if (!Array.isArray(typed.pages)) {
    throw new WebsiteCrawlerProviderError("Website crawler provider returned an invalid result", {
      provider: fallbackProviderName,
    });
  }

  const normalizedPages: WebsiteCrawlPage[] = [];
  let invalidPages = 0;
  for (const page of typed.pages.slice(0, limit)) {
    const normalizedPage = normalizeProviderPage(page);
    if (normalizedPage) {
      normalizedPages.push(normalizedPage);
    } else {
      invalidPages += 1;
    }
  }
  return {
    provider: safeProviderText(typed.provider, fallbackProviderName) ?? "unknown",
    runId: safeProviderText(typed.runId),
    status: safeProviderText(typed.status),
    outcome: typed.outcome === "yielded" ? "yielded" : "completed",
    // Pages past the limit are dropped here, so a provider that returned them left work undone.
    frontierExhausted: typed.frontierExhausted === true && typed.pages.length <= limit,
    pages: normalizedPages,
    ...(invalidPages > 0 ? { invalidPages } : {}),
  };
};

const safeProviderText = (value: unknown, fallback: string | null = null): string | null => {
  const raw = typeof value === "string" && value.trim() ? value.trim() : fallback;
  return raw ? redactSensitiveText(raw) : null;
};

const normalizeProviderPage = (value: unknown): WebsiteCrawlPage | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const typed = value as {
    sourceUrl?: unknown;
    canonicalUrl?: unknown;
    title?: unknown;
    content?: unknown;
    metadata?: unknown;
    images?: unknown;
  };
  if (typeof typed.sourceUrl !== "string" || typeof typed.content !== "string") {
    return null;
  }
  return {
    sourceUrl: typed.sourceUrl,
    canonicalUrl: typeof typed.canonicalUrl === "string" ? typed.canonicalUrl : null,
    title: typeof typed.title === "string" ? typed.title : null,
    content: typed.content,
    metadata: typed.metadata && typeof typed.metadata === "object" && !Array.isArray(typed.metadata)
      ? typed.metadata as Record<string, unknown>
      : {},
    // Ingestion validates every image address and bound; a provider's malformed entry is dropped there.
    images: Array.isArray(typed.images) ? typed.images as WebsiteCrawlPage["images"] : [],
  };
};
