import { CopilotThreadRepository } from "../../../db/repositories/copilotThreadRepository.js";
import { buildContactDeliveryResolver } from "../../composition/contactDelivery.js";
import { buildOnboardingComposition, type OnboardingCompositionInput } from "../../composition/onboarding.js";
import { buildJobDescriptionService, type JobDescriptionCompositionInput } from "../../composition/onboardingBundleApply.js";
import { createCopilotWorkspaceAccountResolver } from "../../composition/copilotToolCatalog.js";
import { buildOnboardingCopilot, createOnboardingThreadMessages, onboardingBundleProposals } from "../../composition/onboardingCopilot.js";
import { buildAgentLiveSurface, buildHandOffDestinationPort, buildJobDescriptionHandOff, buildSetupOutcomesReader } from "../../composition/setupOutcomes.js";
import type { CrawlerPort } from "../../../modules/agentWizard/public.js";
import { AgentSkillRepository } from "../../../modules/agentSkills/repository.js";
import { createOnboardingBundleProposalAdapter } from "../../../modules/operatorCopilot/public.js";
import { assertPublicWebsiteUrl, createRadiosoSiteUrlDiscovery } from "../../../modules/websiteCrawler/public.js";
import { createRewriteTierStructuredInferenceFactory } from "../../../shared/infra/llm/contextualGateways.js";
import type { LlmCapabilityResolver } from "../../../shared/infra/llm/capabilityResolver.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { buildInfrastructure, buildRepositories } from "./infra.js";

/**
 * The onboarding brief's service and the jobs that read its material: the site's key pages
 * through the wizard's reader, the crawl through the crawl service, the draft's answer through
 * Test Chat, and the model calls on the rewrite tier. Beside them, the job description the
 * operator signs, applied through the starter pack and the agent's own writers, and Ray's side of
 * the brief: the thread it runs in, its mode, context, tools' port and cards.
 */
export const buildOnboardingServices = (input: {
  infrastructure: ReturnType<typeof buildInfrastructure>;
  repositories: ReturnType<typeof buildRepositories>;
  documents: { documentIngestionService: OnboardingCompositionInput["documents"]; websiteCrawlJobService: OnboardingCompositionInput["crawls"] };
  queue: OnboardingCompositionInput["queue"] & JobDescriptionCompositionInput["queue"];
  crawlerProvider: CrawlerPort;
  crawlerLimits: OnboardingCompositionInput["crawlerLimits"];
  crawlingEnabled: boolean;
  executions: OnboardingCompositionInput["executions"];
  starterPack: { starterPackDraftService: OnboardingCompositionInput["starterPackDraftService"]; starterPackApplyService: JobDescriptionCompositionInput["starterPack"] };
  routineAuthoring: { authoringServicesOn: JobDescriptionCompositionInput["authoringServicesOn"] };
  agentService: JobDescriptionCompositionInput["agentWrites"];
  resolver: LlmCapabilityResolver;
  logger: AppLogger;
}) => {
  const { infrastructure, repositories } = input;
  const contactDeliveryResolver = buildContactDeliveryResolver(infrastructure.database);
  const setupOutcomes = buildSetupOutcomesReader({
    database: infrastructure.database,
    agentRepository: repositories.agentRepository,
    contactDeliveryResolver,
  });
  const jobDescription = buildJobDescriptionService({
    handOff: buildJobDescriptionHandOff({
      destination: buildHandOffDestinationPort({ resolver: contactDeliveryResolver, skills: new AgentSkillRepository(infrastructure.database.kysely) }),
      outcomes: setupOutcomes,
    }),
    db: infrastructure.database.kysely,
    queue: input.queue,
    agentRepositoryOn: repositories.agentRepositoryOn,
    authoringServicesOn: input.routineAuthoring.authoringServicesOn,
    starterPack: input.starterPack.starterPackApplyService,
    agentWrites: input.agentService,
    telemetry: infrastructure.telemetryService,
    logger: input.logger,
  });
  const accounts = createCopilotWorkspaceAccountResolver({ workspaceRepository: repositories.workspaceRepository });
  const threadMessages = createOnboardingThreadMessages(repositories.copilotRepository, {
    proposals: { proposalRepository: repositories.copilotRepository, auditService: infrastructure.auditService },
    accountOf: (workspaceId) => accounts.resolveAccountId(workspaceId),
  });
  const onboarding = buildOnboardingComposition({
    db: infrastructure.database.kysely,
    queue: input.queue,
    workspaces: repositories.workspaceRepository,
    documents: input.documents.documentIngestionService,
    crawls: input.documents.websiteCrawlJobService,
    keyPages: { crawler: input.crawlerProvider, assertPublicWebsiteUrl },
    discovery: createRadiosoSiteUrlDiscovery({ enabled: () => input.crawlingEnabled }),
    crawlerLimits: input.crawlerLimits,
    crawlingEnabled: input.crawlingEnabled,
    executions: input.executions,
    starterPackDraftService: input.starterPack.starterPackDraftService,
    inference: createRewriteTierStructuredInferenceFactory({ resolver: input.resolver }, infrastructure.usageEventRecorder),
    setupOutcomes,
    metrics: infrastructure.metricsRegistry,
    telemetry: infrastructure.telemetryService,
    logger: input.logger,
    messages: threadMessages.messages,
    jobDescription,
    jobDescriptionProposals: onboardingBundleProposals(repositories.copilotRepository),
    liveSurface: buildAgentLiveSurface({ database: infrastructure.database, agentRepository: repositories.agentRepository }),
    audit: infrastructure.auditService,
  });
  const copilot = buildOnboardingCopilot({
    interview: onboarding.interview,
    launch: onboarding.launch,
    threads: new CopilotThreadRepository(infrastructure.database.kysely),
    queue: input.queue,
    messages: threadMessages,
  });
  // Ray reads and applies the job description's proposal like any first-party one, in any mode.
  const copilotProposals = [createOnboardingBundleProposalAdapter({ bundle: jobDescription })] as const;
  return { service: onboarding.service, jobHandlers: onboarding.jobHandlers, copilot, copilotProposals, jobDescription };
};
