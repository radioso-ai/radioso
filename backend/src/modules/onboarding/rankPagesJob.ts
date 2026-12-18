import { z } from "zod";

import { backgroundJobHandler, type BackgroundJobHandlerRegistration, type BackgroundJobQueue } from "../../shared/background-jobs/index.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import { questionStateOf, slotOf } from "./briefFacts.js";
import type { BriefStore, RankedPagesEntry } from "./contracts/briefs.js";
import type { DiscoveredPage, LanguageDetector, OnboardingModelCalls, SiteUrlDiscovery, SourceProgress } from "./contracts/reading.js";
import { SLOT_URL_MAX_LENGTH } from "./contracts/slots.js";
import { onboardingJobRequests, rankPagesJob } from "./jobs.js";
import { completed, countDroppedUrls, logModelFailure, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";
import { serializeForPrompt } from "./promptData.js";

const RANK_PAGES_PROMPT_PATH = "onboarding/rank-pages.md";

/** Ranking reads paths, not pages, so a long candidate list costs little; it stops here. */
const MAX_CANDIDATES = 150;
const MAX_PICKS = 3;

interface RankPagesJobDependencies extends OnboardingObservability {
  readonly briefs: BriefStore;
  readonly progress: SourceProgress;
  readonly discovery: SiteUrlDiscovery;
  readonly languages: LanguageDetector;
  readonly models: OnboardingModelCalls;
  readonly jobs: Pick<BackgroundJobQueue, "enqueue">;
}

const RANK_RESPONSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["picks", "none"],
  properties: { picks: { type: "array", items: { type: "integer" } }, none: { type: "boolean" } },
};

const rankOutputSchema = z.object({ picks: z.array(z.number().int()), none: z.boolean() });

/** The picks as candidate URLs, best first; null when a pick is not on the list. */
const pickedUrls = (raw: string, candidates: readonly DiscoveredPage[]): string[] | null => {
  let parsed: z.infer<typeof rankOutputSchema>;
  try {
    const result = rankOutputSchema.safeParse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")));
    if (!result.success) return null;
    parsed = result.data;
  } catch {
    return null;
  }
  if (parsed.none) return [];
  const picks = [...new Set(parsed.picks)].slice(0, MAX_PICKS);
  if (picks.some((pick) => pick < 1 || pick > candidates.length)) return null;
  return picks.map((pick) => candidates[pick - 1]?.url).filter((url): url is string => url !== undefined);
};

/** A candidate as the model reads it: its path and query, in the site's own words. */
const candidatePath = (url: string): string => {
  try {
    const parsed = new URL(url);
    return decodeURIComponent(`${parsed.pathname}${parsed.search}`).slice(0, 200);
  } catch {
    return url.slice(0, 200);
  }
};

const rank = async (
  deps: RankPagesJobDependencies,
  payload: { workspaceId: string; briefId: string; sourceId: string },
  signal: AbortSignal,
): Promise<OnboardingJobResult> => {
  const brief = await deps.briefs.find(payload);
  if (!brief) return skipped("brief_gone");
  const source = (await deps.briefs.listSources(brief.id)).find((row) => row.id === payload.sourceId && row.kind === "website");
  if (!source?.documentSourceId) return skipped("source_gone");
  const slots = await deps.briefs.listSlots(brief.id);
  const question = questionStateOf(slots);
  if (question.kind !== "recorded") return skipped("not_ready");
  if ((slotOf(slots, "ranked_pages")?.value?.sources ?? []).some((entry) => entry.sourceId === source.id)) return skipped("already_done");

  const site = await deps.progress.website({ workspaceId: brief.workspaceId, documentSourceId: source.documentSourceId, crawlJobId: source.crawlJobId, rankedUrls: [] });
  if (!site.url) return skipped("source_gone");
  const discovered = (await deps.discovery.discover({ url: site.url, max: MAX_CANDIDATES, signal }).catch(() => [])).slice(0, MAX_CANDIDATES);
  // Only a page the ranking slot can store is offered, so a pick never fails the write.
  const candidates = discovered.filter((page) => page.url.length <= SLOT_URL_MAX_LENGTH);
  countDroppedUrls(deps, { job: rankPagesJob.kind, count: discovered.length - candidates.length });

  const record = async (entry: Omit<RankedPagesEntry, "sourceId">) => {
    await deps.briefs.recordRankedPages({ briefId: brief.id, entry: { sourceId: source.id, ...entry } });
    // The ranking is stored first, so a crawl started now, or by the 60-second timer, reads it.
    await deps.jobs.enqueue(onboardingJobRequests.startCrawl({ workspaceId: brief.workspaceId, briefId: brief.id, sourceId: source.id, trigger: "ranked" }));
    return completed;
  };
  if (candidates.length === 0) return record({ urls: [], outcome: "no_candidates" });

  const questionLanguage = await deps.languages.detect({ workspaceId: brief.workspaceId, agentId: brief.agentId, text: question.text, signal }).catch(() => null);
  const prompt = renderPromptTemplate(RANK_PAGES_PROMPT_PATH, {
    question: serializeForPrompt(question.text),
    question_language: questionLanguage ?? "unknown",
    site_language: brief.agentLanguage ?? "unknown",
    candidates: serializeForPrompt(candidates.map((candidate, index) => ({ number: index + 1, path: candidatePath(candidate.url) }))),
  });
  let raw: string;
  try {
    raw = await deps.models.complete({
      workspaceId: brief.workspaceId,
      agentId: brief.agentId,
      operation: "rank_pages",
      attemptKey: `onboarding.rank_pages:${brief.id}:${source.id}`,
      prompt,
      schemaName: "onboarding_rank_pages",
      schema: RANK_RESPONSE_SCHEMA,
      maxOutputTokens: 200,
      signal,
    });
  } catch (error) {
    // The crawl waits for no ranking: it runs shallowest first and the first answer waits for it.
    logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: rankPagesJob.kind, failure: "model_failed", error });
    return record({ urls: [], outcome: "model_failed" });
  }
  const urls = pickedUrls(raw, candidates);
  if (urls === null) logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: rankPagesJob.kind, failure: "invalid_output" });
  return record(urls && urls.length > 0 ? { urls, outcome: "ranked" } : { urls: [], outcome: "no_picks" });
};

/**
 * `onboarding.rank_pages`: picks the pages that answer the first question, so the crawl reads them
 * first. A ranking that gives up still starts the crawl, unranked, which the timer no longer does
 * once the question is recorded.
 */
export const createRankPagesJobHandler = (deps: RankPagesJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(
    rankPagesJob,
    (payload, context) => runOnboardingJob(deps, { kind: rankPagesJob.kind, ...payload }, context, () => rank(deps, payload, context.signal)),
    {
      onDeadLetter: async (payload) => {
        if (payload) await deps.jobs.enqueue(onboardingJobRequests.startCrawl({ ...payload, trigger: "ranked" }));
      },
    },
  );
