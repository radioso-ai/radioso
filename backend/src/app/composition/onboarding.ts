import { randomUUID } from "node:crypto";

import { OnboardingBriefRepository } from "../../db/repositories/onboardingBriefRepository.js";
import { OnboardingMaterialRepository } from "../../db/repositories/onboardingMaterialRepository.js";
import { readKeyPages, type KeyPageReaderDependencies } from "../../modules/agentWizard/public.js";
import type { DocumentSourceRepositoryPort } from "../../modules/documents/contracts/documentSources.js";
import {
  OnboardingService,
  createFirstAnswerJobHandler,
  createFirstReadJobHandler,
  createRankPagesJobHandler,
  createStartCrawlJobHandler,
  type DocumentIntake,
  type DraftAnswer,
  type DraftAnswerProbe,
  type KeyPageReader,
  type LanguageDetector,
  type OnboardingModelCalls,
  type OnboardingObservability,
  type SetupOutcomesReader,
  type SiteUrlDiscovery,
  type WebsiteSources,
} from "../../modules/onboarding/public.js";
import { createKeyedTestTurns, type KeyedTestTurns } from "../../modules/test-execution/public.js";
import type { WorkspaceRepositoryPort } from "../../modules/workspace/contracts/workspaceRepository.js";
import type { WebsiteCrawlJobService } from "../../modules/websiteCrawler/jobService.js";
import { DEFAULT_WEBSITE_CRAWL_POLICY } from "../../modules/websiteCrawler/policy.js";
import { assertPublicWebsiteUrl, normalizeBaseUrl, type SiteUrlDiscoveryPort } from "../../modules/websiteCrawler/public.js";
import type { BackgroundJobHandlerRegistration, BackgroundJobQueue } from "../../shared/background-jobs/index.js";
import { USAGE_LIMIT_EXCEEDED_CODE, type DocumentCapacityReadPort } from "../../shared/domain/usageLimitPolicy.js";
import type { createRewriteTierStructuredInferenceFactory } from "../../shared/infra/llm/contextualGateways.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import type { ResponseLanguageDetector } from "../../shared/services/responseLanguageDetector.js";
import { crawlAllowanceFromCapacity } from "./websiteCrawlAllowance.js";

/** The two ingestion calls onboarding makes: pasted text as a document, and a site as a source. */
interface OnboardingDocumentIngestion {
  ingest(input: { workspaceId: string; accountId: string | null; title: string; content: string }): Promise<{ documentId: string }>;
  resolveSource(input: { workspaceId: string; source: { kind: "website"; url: string; config: Record<string, unknown>; metadata: Record<string, unknown> } }): Promise<{ id: string }>;
}

/** The usage surface every onboarding model call is recorded under. */
const ONBOARDING_SURFACE = "onboarding";

type AccountOf = (workspaceId: string) => Promise<string | null>;

const accountResolver = (workspaces: Pick<WorkspaceRepositoryPort, "findById">): AccountOf =>
  async (workspaceId) => (await workspaces.findById(workspaceId))?.accountId ?? null;

const keyPageReader = (dependencies: KeyPageReaderDependencies): KeyPageReader => ({
  read: async ({ url, signal }) => (await readKeyPages(dependencies, { url, signal })).pages.map((page) => ({ url: page.url, title: page.title, text: page.text })),
});

const siteUrlDiscovery = (discovery: SiteUrlDiscoveryPort): SiteUrlDiscovery => ({
  discover: ({ url, max, signal }) => discovery.discoverSiteUrls(url, max, { signal }),
});

const websiteSources = (input: {
  documents: Pick<OnboardingDocumentIngestion, "resolveSource">;
  crawls: Pick<WebsiteCrawlJobService, "enqueue">;
  capacity: Pick<DocumentCapacityReadPort, "getDocumentCapacityUsage">;
  sources: Pick<DocumentSourceRepositoryPort, "countDocumentsBySource">;
  crawlerLimits: { readonly defaultLimit: number; readonly maxLimit: number };
  accountOf: AccountOf;
}): WebsiteSources => {
  const pageLimit = Math.max(1, Math.min(input.crawlerLimits.defaultLimit, input.crawlerLimits.maxLimit));
  const allowance = crawlAllowanceFromCapacity({ capacity: input.capacity, sources: input.sources });
  return {
    pageLimit,
    register: async ({ workspaceId, url }) => {
      const requestedUrl = normalizeBaseUrl(url);
      await assertPublicWebsiteUrl(requestedUrl);
      // The same source a crawl of this address resolves, so the crawl started later finds it.
      const source = await input.documents.resolveSource({
        workspaceId,
        source: { kind: "website", url: requestedUrl, config: { url: requestedUrl, limit: pageLimit, policy: DEFAULT_WEBSITE_CRAWL_POLICY }, metadata: { requestedUrl } },
      });
      return { documentSourceId: source.id, url: requestedUrl };
    },
    room: async ({ workspaceId, documentSourceId }) => {
      const plan = await allowance.documentAllowance({ accountId: await input.accountOf(workspaceId), workspaceId, sourceId: documentSourceId });
      return plan === null || plan.limit === null ? null : Math.max(0, plan.limit - plan.used + plan.sourceDocuments);
    },
    startCrawl: async ({ workspaceId, url, limit, seedUrls }) => {
      const started = await input.crawls.enqueue({ accountId: await input.accountOf(workspaceId), workspaceId, url, limit, seedUrls });
      return { jobId: started.jobId, documentSourceId: started.sourceId, seeded: started.seeded, limitedByPlan: started.limitedByPlan };
    },
  };
};

const documentIntake = (documents: Pick<OnboardingDocumentIngestion, "ingest">, accountOf: AccountOf): DocumentIntake => ({
  createText: async ({ workspaceId, title, content }) => {
    const { documentId } = await documents.ingest({ workspaceId, accountId: await accountOf(workspaceId), title, content });
    return { documentId };
  },
});

/** The draft's answer through Test Chat, one keyed turn per question, skill effects suppressed. */
const draftAnswerProbe = (turns: KeyedTestTurns, accountOf: AccountOf): DraftAnswerProbe => ({
  ask: async ({ workspaceId, agentId, question, idempotencyKey, signal }): Promise<DraftAnswer> => {
    const turn = await turns.ask({ workspaceId, agentId, accountId: await accountOf(workspaceId), message: question, key: idempotencyKey, skillEffects: "suppressed", signal });
    if (turn.state === "in_progress") return { outcome: "in_progress" };
    if (turn.state === "failed") return turn.failureCode === USAGE_LIMIT_EXCEEDED_CODE ? { outcome: "usage_limit" } : { outcome: "failed", failureCode: turn.failureCode };
    return {
      outcome: "answered",
      testSessionId: turn.executionId,
      turnId: turn.turnId,
      attemptId: turn.attemptId,
      citations: turn.citations.map((citation) => ({ documentId: citation.documentId, chunkId: citation.chunkId, title: citation.title, sourceUrl: citation.sourceUrl ?? null })),
    };
  },
});

const modelCalls = (factory: ReturnType<typeof createRewriteTierStructuredInferenceFactory>): OnboardingModelCalls => ({
  complete: async ({ workspaceId, agentId, operation, attemptKey, prompt, schemaName, schema, maxOutputTokens, signal }) => {
    const modelCallContext = { workspaceId, agentId, surface: ONBOARDING_SURFACE, operation: `onboarding_${operation}`, attemptKey };
    const inference = await factory.create({ workspaceContext: { workspaceId }, modelCallContext });
    const completion = await inference.complete({
      prompt,
      maxOutputTokens,
      responseFormat: { type: "json_schema", name: schemaName, strict: true, schema },
      operation: modelCallContext,
      signal,
    });
    return completion.text;
  },
});

const languageDetector = (detector: ResponseLanguageDetector): LanguageDetector => ({
  detect: async ({ workspaceId, text, signal }) => {
    const detection = await detector.detect({
      query: text,
      history: [],
      workspaceContext: { workspaceId },
      usageContext: { workspaceId, requestId: randomUUID(), surface: ONBOARDING_SURFACE, operation: "onboarding_language", attemptKey: `onboarding.language:${randomUUID()}` },
      signal,
    });
    return detection.responseLanguage ?? null;
  },
});

export interface OnboardingCompositionInput extends OnboardingObservability {
  readonly db: Db;
  readonly queue: Pick<BackgroundJobQueue, "enqueue">;
  readonly workspaces: Pick<WorkspaceRepositoryPort, "findById">;
  readonly documents: OnboardingDocumentIngestion;
  readonly crawls: Pick<WebsiteCrawlJobService, "enqueue">;
  readonly capacity: Pick<DocumentCapacityReadPort, "getDocumentCapacityUsage">;
  readonly sources: Pick<DocumentSourceRepositoryPort, "countDocumentsBySource">;
  readonly keyPages: KeyPageReaderDependencies;
  readonly discovery: SiteUrlDiscoveryPort;
  readonly crawlerLimits: { readonly defaultLimit: number; readonly maxLimit: number };
  readonly executions: Parameters<typeof createKeyedTestTurns>[0];
  readonly inference: ReturnType<typeof createRewriteTierStructuredInferenceFactory>;
  readonly languageDetector: ResponseLanguageDetector;
  readonly setupOutcomes: SetupOutcomesReader;
}

/** The onboarding brief's service and its four jobs, over Postgres and the modules that read material. */
export const buildOnboardingComposition = (input: OnboardingCompositionInput): { service: OnboardingService; jobHandlers: BackgroundJobHandlerRegistration[] } => {
  const observability: OnboardingObservability = { metrics: input.metrics, telemetry: input.telemetry, logger: input.logger };
  const accountOf = accountResolver(input.workspaces);
  const briefs = new OnboardingBriefRepository(input.db);
  const material = new OnboardingMaterialRepository(input.db);
  const websites = websiteSources({ ...input, accountOf });
  const discovery = siteUrlDiscovery(input.discovery);
  const models = modelCalls(input.inference);
  const languages = languageDetector(input.languageDetector);
  const service = new OnboardingService({
    briefs,
    progress: material,
    websites,
    documents: documentIntake(input.documents, accountOf),
    jobs: input.queue,
    outcomes: input.setupOutcomes,
    ...(input.telemetry ? { telemetry: input.telemetry } : {}),
  });
  return {
    service,
    jobHandlers: [
      createFirstReadJobHandler({ ...observability, briefs, progress: material, keyPages: keyPageReader(input.keyPages), excerpts: material, languages, models }),
      createRankPagesJobHandler({ ...observability, briefs, progress: material, discovery, languages, models, jobs: input.queue }),
      createStartCrawlJobHandler({ ...observability, briefs, progress: material, websites, discovery }),
      createFirstAnswerJobHandler({ ...observability, briefs, progress: material, probe: draftAnswerProbe(createKeyedTestTurns(input.executions), accountOf), excerpts: material }),
    ],
  };
};
