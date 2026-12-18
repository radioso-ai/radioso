import { backgroundJobHandler, type BackgroundJobHandlerRegistration, type BackgroundJobQueue } from "../../shared/background-jobs/index.js";
import { AppError } from "../../shared/domain/errors.js";
import { USAGE_LIMIT_EXCEEDED_CODE } from "../../shared/domain/usageLimitPolicy.js";
import { questionStateOf, slotOf } from "./briefFacts.js";
import type { BriefStore } from "./contracts/briefs.js";
import type { SiteUrlDiscovery, SourceProgress, WebsiteSources } from "./contracts/reading.js";
import { onboardingJobRequests, startCrawlJob, UPLOAD_RESERVE, type CrawlStartTrigger } from "./jobs.js";
import { completed, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";

/** The crawler takes at most this many seeds. */
const MAX_SEEDS = 50;

interface StartCrawlJobDependencies extends OnboardingObservability {
  readonly briefs: BriefStore;
  readonly progress: SourceProgress;
  readonly websites: Pick<WebsiteSources, "pageLimit" | "startCrawl">;
  readonly discovery: SiteUrlDiscovery;
  readonly jobs: Pick<BackgroundJobQueue, "enqueue">;
}

/** The ranked pages first, then the site's other pages shallowest first. */
const seedOrder = async (deps: StartCrawlJobDependencies, url: string, ranked: readonly string[], signal: AbortSignal): Promise<string[]> => {
  const discovered = await deps.discovery.discover({ url, max: MAX_SEEDS * 3, signal }).catch(() => []);
  const byDepth = discovered
    .map((page, index) => ({ ...page, index }))
    .sort((left, right) => left.depth - right.depth || left.index - right.index)
    .map((page) => page.url);
  return [...new Set([...ranked, ...byDepth])].slice(0, MAX_SEEDS);
};

const startCrawl = async (
  deps: StartCrawlJobDependencies,
  payload: { workspaceId: string; briefId: string; sourceId: string; trigger: CrawlStartTrigger },
  signal: AbortSignal,
): Promise<OnboardingJobResult> => {
  const brief = await deps.briefs.find(payload);
  if (!brief) return skipped("brief_gone");
  const source = (await deps.briefs.listSources(brief.id)).find((row) => row.id === payload.sourceId && row.kind === "website");
  if (!source?.documentSourceId) return skipped("source_gone");
  if (source.crawlJobId !== null) return skipped("already_done");
  if ((brief.observed.crawlRefusedSourceIds ?? []).includes(source.id)) return skipped("limited_by_plan");
  const site = await deps.progress.website({ workspaceId: brief.workspaceId, documentSourceId: source.documentSourceId, crawlJobId: null, rankedUrls: [] });
  if (!site.url) return skipped("source_gone");

  const refuse = async () => {
    await deps.briefs.recordCrawlRefused({ briefId: brief.id, sourceId: source.id });
    return skipped("limited_by_plan");
  };
  const slots = await deps.briefs.listSlots(brief.id);
  const ranking = (slotOf(slots, "ranked_pages")?.value?.sources ?? []).find((entry) => entry.sourceId === source.id);
  // The timer stands in for a question that never comes; once one is recorded, its ranking starts the
  // crawl. A question recorded while the site was being added can have asked for no ranking of it, so
  // the timer asks (the request is keyed, so a ranking already queued is not asked twice).
  if (payload.trigger === "timer" && ranking === undefined && questionStateOf(slots).kind === "recorded") {
    await deps.jobs.enqueue(onboardingJobRequests.rankPages({ workspaceId: brief.workspaceId, briefId: brief.id, sourceId: source.id }));
    return skipped("not_ready");
  }
  const seedUrls = await seedOrder(deps, site.url, ranking?.urls ?? [], signal);
  let started: Awaited<ReturnType<WebsiteSources["startCrawl"]>>;
  try {
    started = await deps.websites.startCrawl({ workspaceId: brief.workspaceId, url: site.url, limit: deps.websites.pageLimit, seedUrls, reserveDocuments: UPLOAD_RESERVE });
  } catch (error) {
    // The plan has no page left once the uploads' reserve is held back.
    if (error instanceof AppError && error.code === USAGE_LIMIT_EXCEEDED_CODE) return refuse();
    throw error;
  }
  await deps.briefs.attachCrawl({ briefId: brief.id, sourceId: source.id, crawlJobId: started.jobId, documentSourceId: started.documentSourceId });
  return completed;
};

/**
 * `onboarding.start_crawl`: starts a site's crawl once, seeded with the ranked pages; the crawler
 * caps it below the plan's room. A start that gives up says so on the brief, so the site reads
 * failed instead of waiting to start.
 */
export const createStartCrawlJobHandler = (deps: StartCrawlJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(
    startCrawlJob,
    (payload, context) => runOnboardingJob(deps, { kind: startCrawlJob.kind, ...payload }, context, () => startCrawl(deps, payload, context.signal)),
    {
      onDeadLetter: async (payload, { transaction }) => {
        if (payload) await deps.briefs.recordCrawlStartFailed({ briefId: payload.briefId, sourceId: payload.sourceId }, transaction);
      },
    },
  );
