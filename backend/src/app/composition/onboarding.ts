import { OnboardingBriefRepository } from "../../db/repositories/onboardingBriefRepository.js";
import { FirstConversationRepository } from "../../db/repositories/firstConversationRepository.js";
import { OnboardingMaterialRepository } from "../../db/repositories/onboardingMaterialRepository.js";
import type { StarterPackDraftService } from "../../modules/agentStarterPack/public.js";
import { readKeyPages, type KeyPageReaderDependencies } from "../../modules/agentWizard/public.js";
import {
  LaunchCards,
  OnboardingInterview,
  OnboardingService,
  createAssembleJobHandler,
  createFirstConversationJobHandler,
  createGoLiveJobHandler,
  createFirstAnswerJobHandler,
  createFirstReadJobHandler,
  createIdentityOptionsJobHandler,
  createJobDescriptionOffer,
  createOfferJobDescriptionJobHandler,
  createLanguageDetector,
  createNotesIngestJobHandler,
  createRankPagesJobHandler,
  createStartCrawlJobHandler,
  type AgentLiveSurface,
  type DocumentIntake,
  type DraftAnswer,
  type FirstConversationAudit,
  type DraftAnswerProbe,
  type KeyPageReader,
  type JobDescriptionProposals,
  type OnboardingBundle,
  type OnboardingMessages,
  type OnboardingModelCalls,
  type OnboardingObservability,
  type OnboardingTurnRoom,
  type PackDrafter,
  type SetupOutcomesReader,
  type SiteUrlDiscovery,
  type WebsiteSources,
} from "../../modules/onboarding/public.js";
import { createKeyedTestTurns, type KeyedTestTurns } from "../../modules/test-execution/public.js";
import type { WorkspaceRepositoryPort } from "../../modules/workspace/contracts/workspaceRepository.js";
import type { SiteUrlDiscoveryPort, WebsiteCrawlJobService } from "../../modules/websiteCrawler/public.js";
import type { AuditPort } from "../../modules/audit/contracts/index.js";
import type { BackgroundJobHandlerRegistration, BackgroundJobQueue } from "../../shared/background-jobs/index.js";
import { AppError } from "../../shared/domain/errors.js";
import { USAGE_LIMIT_EXCEEDED_CODE } from "../../shared/domain/usageLimitPolicy.js";
import type { createRewriteTierStructuredInferenceFactory } from "../../shared/infra/llm/contextualGateways.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/** The one ingestion call onboarding makes: pasted text, stored as a document. */
interface OnboardingDocumentIngestion {
  ingest(input: { workspaceId: string; accountId: string | null; title: string; content: string; externalDocumentId?: string | null }): Promise<{ documentId: string }>;
}

type OnboardingCrawls = Pick<WebsiteCrawlJobService, "enqueueOnSavedSettings" | "registerSource">;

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
  crawls: OnboardingCrawls;
  crawlerLimits: { readonly defaultLimit: number; readonly maxLimit: number };
  crawlingEnabled: boolean;
  accountOf: AccountOf;
}): WebsiteSources => {
  const pageLimit = Math.max(1, Math.min(input.crawlerLimits.defaultLimit, input.crawlerLimits.maxLimit));
  return {
    crawlingEnabled: input.crawlingEnabled,
    pageLimit,
    register: async ({ workspaceId, url, reserveDocuments }) => {
      // The source a crawl of this address resolves, so the crawl started later finds it.
      const source = await input.crawls.registerSource({ accountId: await input.accountOf(workspaceId), workspaceId, url, limit: pageLimit, reserveDocuments });
      return { documentSourceId: source.sourceId, url: source.requestedUrl };
    },
    startCrawl: async ({ workspaceId, url, limit, seedUrls, reserveDocuments }) => {
      // On the source's saved limit and patterns, so a site the workspace already crawls keeps them.
      const started = await input.crawls.enqueueOnSavedSettings({ accountId: await input.accountOf(workspaceId), workspaceId, url, limit, seedUrls, reserveDocuments });
      return { jobId: started.jobId, documentSourceId: started.sourceId, seeded: started.seeded, limitedByPlan: started.limitedByPlan };
    },
  };
};

const documentIntake = (documents: OnboardingDocumentIngestion, accountOf: AccountOf): DocumentIntake => ({
  createText: async ({ workspaceId, title, content, key }) => {
    // A key is the document's external id, which the workspace holds once: the same text again is unchanged, new text revises it.
    const { documentId } = await documents.ingest({ workspaceId, accountId: await accountOf(workspaceId), title, content, ...(key ? { externalDocumentId: key } : {}) });
    return { documentId };
  },
});

/** The draft's answer through Test Chat, one keyed turn per question, skill effects suppressed. */
const draftAnswerProbe = (executions: OnboardingCompositionInput["executions"], accountOf: AccountOf): DraftAnswerProbe => {
  const turns: KeyedTestTurns = createKeyedTestTurns(executions);
  return {
    ask: async ({ workspaceId, agentId, question, idempotencyKey, signal }): Promise<DraftAnswer> => {
      // The brief's first answer is part of onboarding, so it is charged as onboarding, not as a test run.
      const turn = await turns.ask({ workspaceId, agentId, accountId: await accountOf(workspaceId), message: question, key: idempotencyKey, skillEffects: "suppressed", answerUsage: "onboarding", signal });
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
    readAnswer: async ({ workspaceId, agentId, testSessionId, turnId }) => {
      try {
        const { execution } = await executions.detail({ workspaceId, agentId, executionId: testSessionId });
        return execution.sides[0]?.history.find((entry) => entry.role === "assistant" && entry.turnId === turnId)?.content ?? null;
      } catch (error) {
        // A test session Test Chat no longer keeps has no answer to read.
        if (error instanceof AppError && error.statusCode === 404) return null;
        throw error;
      }
    },
  };
};

/**
 * The operator's answer about the first conversation as an audit event: the ids, the teammate and
 * which side it was, never the conversation. Recorded only while the conversation exists, so an
 * answer racing its erasure leaves no event naming it.
 */
const firstConversationAudit = (audit: OnboardingCompositionInput["audit"], accountOf: AccountOf): FirstConversationAudit => ({
  record: async ({ workspaceId, briefId, conversationId, operatorUserId, by }) => {
    await audit.recordForLiveConversation({
      accountId: await accountOf(workspaceId),
      workspaceId,
      eventType: "onboarding.first_conversation_marked",
      eventStatus: "success",
      metadata: { briefId, conversationId, actorUserId: operatorUserId, by },
    }, { workspaceId, conversationId });
  },
});

const modelCalls = (factory: ReturnType<typeof createRewriteTierStructuredInferenceFactory>): OnboardingModelCalls => ({
  complete: async ({ workspaceId, agentId, operation, attemptKey, prompt, schemaName, schema, maxOutputTokens, reasoningEffort, signal }) => {
    const modelCallContext = { workspaceId, agentId, surface: ONBOARDING_SURFACE, operation: `onboarding_${operation}`, attemptKey };
    const inference = await factory.create({ workspaceContext: { workspaceId }, modelCallContext });
    const completion = await inference.complete({
      prompt,
      maxOutputTokens,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      responseFormat: { type: "json_schema", name: schemaName, strict: true, schema },
      operation: modelCallContext,
      signal,
    });
    return completion.text;
  },
});

/** A BCP 47 tag as the language label the starter pack's prompts take ("de" becomes "German"); undefined when it names no language. */
const languageLabel = (tag: string): string | undefined => {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? undefined;
  } catch {
    return undefined;
  }
};

/** The starter pack drafted from the operator's procedure, with its routine optional: a job keeps the rules even if no routine could be written. */
const packDrafter = (service: Pick<StarterPackDraftService, "draft">): PackDrafter => ({
  draft: async ({ workspaceId, agentId, purpose, procedure, facts, language, requiresHandOff, signal }) => {
    const outputLanguage = language ? languageLabel(language) : undefined;
    const pack = await service.draft(workspaceId, agentId, purpose, {
      signal,
      brief: {
        facts,
        routineOptional: true,
        requiresHandOff,
        ...(procedure === undefined ? { messageTakingRoutine: true } : { procedure }),
        ...(outputLanguage ? { outputLanguage } : {}),
      },
    });
    const routine = pack.items.find((item) => item.kind === "routine");
    return {
      directives: pack.items.flatMap((item) => (item.kind === "directive" ? [item.directive] : [])),
      routine: routine?.kind === "routine" && pack.routineOrigin
        ? { draft: routine.routine, origin: pack.routineOrigin, validation: routine.validation }
        : null,
    };
  },
});

export interface OnboardingCompositionInput extends OnboardingObservability {
  readonly db: Db;
  readonly queue: Pick<BackgroundJobQueue, "enqueue">;
  readonly workspaces: Pick<WorkspaceRepositoryPort, "findById">;
  readonly documents: OnboardingDocumentIngestion;
  readonly crawls: OnboardingCrawls;
  readonly keyPages: KeyPageReaderDependencies;
  readonly discovery: SiteUrlDiscoveryPort;
  readonly crawlerLimits: { readonly defaultLimit: number; readonly maxLimit: number };
  /** `WEBSITE_CRAWLER_ENABLED`: without it, a brief takes no site. */
  readonly crawlingEnabled: boolean;
  readonly executions: Parameters<typeof createKeyedTestTurns>[0];
  readonly inference: ReturnType<typeof createRewriteTierStructuredInferenceFactory>;
  readonly setupOutcomes: SetupOutcomesReader;
  readonly starterPackDraftService: Pick<StarterPackDraftService, "draft">;
  /** The brief's Ray thread; without it a brief opens none and its jobs post nothing. */
  readonly messages?: OnboardingMessages | null;
  /** The job description Ray's thread proposes, and the proposals of it Ray made. */
  readonly jobDescription: Pick<OnboardingBundle, "draft">;
  readonly jobDescriptionProposals: JobDescriptionProposals;
  /** Whether an agent is published with a public door: what the go-live card checks its click against. */
  readonly liveSurface: AgentLiveSurface;
  /** The onboarding turn cap's room, which the first answer claims a turn from. */
  readonly turnRoom: OnboardingTurnRoom;
  /** The audit log, for the operator's answer about the first conversation. */
  readonly audit: Pick<AuditPort, "recordForLiveConversation">;
}

/**
 * The onboarding brief's service, the interview Ray's thread runs over it, and its jobs, over
 * Postgres and the modules that read material.
 */
export const buildOnboardingComposition = (input: OnboardingCompositionInput): {
  service: OnboardingService;
  interview: OnboardingInterview;
  launch: LaunchCards;
  jobHandlers: BackgroundJobHandlerRegistration[];
} => {
  const observability: OnboardingObservability = { metrics: input.metrics, telemetry: input.telemetry, logger: input.logger };
  const accountOf = accountResolver(input.workspaces);
  const briefs = new OnboardingBriefRepository(input.db);
  const material = new OnboardingMaterialRepository(input.db);
  const websites = websiteSources({ ...input, accountOf });
  const discovery = siteUrlDiscovery(input.discovery);
  const models = modelCalls(input.inference);
  const languages = createLanguageDetector(models, observability);
  const answers = draftAnswerProbe(input.executions, accountOf);
  const documents = documentIntake(input.documents, accountOf);
  const conversations = new FirstConversationRepository(input.db);
  const launch = new LaunchCards({
    briefs,
    live: input.liveSurface,
    conversations,
    audit: firstConversationAudit(input.audit, accountOf),
    telemetry: input.telemetry ?? null,
    logger: input.logger ?? null,
  });
  const service = new OnboardingService({
    briefs,
    progress: material,
    websites,
    documents,
    jobs: input.queue,
    outcomes: input.setupOutcomes,
    messages: input.messages ?? null,
    conversations,
    ...(input.telemetry ? { telemetry: input.telemetry } : {}),
  });
  const interview = new OnboardingInterview({
    briefs,
    progress: material,
    outcomes: input.setupOutcomes,
    service,
    answers,
    websites,
    jobDescription: input.jobDescription,
    live: input.liveSurface,
    proposals: input.jobDescriptionProposals,
    telemetry: input.telemetry ?? null,
  });
  // Offered only into the brief's Ray thread, and only between the interview's cards.
  const offer = input.messages
    ? createJobDescriptionOffer({ ...observability, briefs, messages: input.messages, jobDescription: input.jobDescription, openCard: (ref) => interview.openCard(ref) })
    : null;
  return {
    service,
    interview,
    launch,
    jobHandlers: [
      createFirstReadJobHandler({ ...observability, briefs, progress: material, keyPages: keyPageReader(input.keyPages), excerpts: material, languages, models }),
      createRankPagesJobHandler({ ...observability, briefs, progress: material, discovery, languages, models, jobs: input.queue }),
      createStartCrawlJobHandler({ ...observability, briefs, progress: material, websites, discovery, jobs: input.queue }),
      createFirstAnswerJobHandler({ ...observability, briefs, progress: material, probe: answers, room: input.turnRoom, excerpts: material, jobs: input.queue, messages: input.messages ?? null }),
      createIdentityOptionsJobHandler({ ...observability, briefs, answers, models, offer }),
      createNotesIngestJobHandler({ ...observability, briefs, documents }),
      ...(input.messages ? [createGoLiveJobHandler({ ...observability, briefs, live: input.liveSurface, messages: input.messages })] : []),
      ...(input.messages ? [createFirstConversationJobHandler({ ...observability, briefs, conversations, messages: input.messages })] : []),
      createAssembleJobHandler({ ...observability, briefs, packs: packDrafter(input.starterPackDraftService), models, offer }),
      ...(offer ? [createOfferJobDescriptionJobHandler({ ...observability, offer })] : []),
    ],
  };
};
