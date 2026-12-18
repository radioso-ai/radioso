import { backgroundJobHandler, type BackgroundJobHandlerRegistration } from "../../shared/background-jobs/index.js";
import { AppError } from "../../shared/domain/errors.js";
import { USAGE_LIMIT_EXCEEDED_CODE } from "../../shared/domain/usageLimitPolicy.js";
import { slotOf } from "./briefFacts.js";
import type { BriefStore } from "./contracts/briefs.js";
import type { SiteUrlDiscovery, SourceProgress, WebsiteSources } from "./contracts/reading.js";
import { startCrawlJob, type CrawlStartTrigger } from "./jobs.js";
import { completed, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";

/**
 * Documents the plan keeps free during setup: a crawl stops this far short of the plan's room, so
 * the operator can still upload files and notes while the site is read.
 */
export const UPLOAD_RESERVE = 10;

/** The crawler takes at most this many seeds. */
const MAX_SEEDS = 50;

export interface StartCrawlJobDependencies extends OnboardingObservability {
  readonly briefs: BriefStore;
  readonly progress: SourceProgress;
  readonly websites: Pick<WebsiteSources, "room" | "pageLimit" | "startCrawl">;
  readonly discovery: SiteUrlDiscovery;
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
  const room = await deps.websites.room({ workspaceId: brief.workspaceId, documentSourceId: source.documentSourceId });
  const limit = room === null ? deps.websites.pageLimit : Math.min(deps.websites.pageLimit, room - UPLOAD_RESERVE);
  if (limit < 1) return refuse();

  const ranked = (slotOf(await deps.briefs.listSlots(brief.id), "ranked_pages")?.value?.sources ?? [])
    .find((entry) => entry.sourceId === source.id)?.urls ?? [];
  const seedUrls = await seedOrder(deps, site.url, ranked, signal);
  let started: Awaited<ReturnType<WebsiteSources["startCrawl"]>>;
  try {
    started = await deps.websites.startCrawl({ workspaceId: brief.workspaceId, url: site.url, limit, seedUrls });
  } catch (error) {
    // Another crawl or an upload took the room between the read above and the start.
    if (error instanceof AppError && error.code === USAGE_LIMIT_EXCEEDED_CODE) return refuse();
    throw error;
  }
  await deps.briefs.attachCrawl({ briefId: brief.id, sourceId: source.id, crawlJobId: started.jobId, documentSourceId: started.documentSourceId });
  return completed;
};

/** `onboarding.start_crawl`: starts a site's crawl once, capped below the plan's room and seeded with the ranked pages. */
export const createStartCrawlJobHandler = (deps: StartCrawlJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(startCrawlJob, (payload, context) =>
    runOnboardingJob(deps, { kind: startCrawlJob.kind, ...payload }, context, () => startCrawl(deps, payload, context.signal)));
