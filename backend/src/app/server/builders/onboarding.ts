import { buildContactDeliveryResolver } from "../../composition/contactDelivery.js";
import { buildOnboardingComposition, type OnboardingCompositionInput } from "../../composition/onboarding.js";
import { buildSetupOutcomesReader } from "../../composition/setupOutcomes.js";
import type { CrawlerPort } from "../../../modules/agentWizard/public.js";
import { assertPublicWebsiteUrl, createRadiosoSiteUrlDiscovery } from "../../../modules/websiteCrawler/public.js";
import { createRewriteTierStructuredInferenceFactory } from "../../../shared/infra/llm/contextualGateways.js";
import type { LlmCapabilityResolver } from "../../../shared/infra/llm/capabilityResolver.js";
import type { LlmProviderRegistry } from "../../../shared/infra/llm/providerRegistry.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import { LlmResponseLanguageDetector } from "../../../shared/services/responseLanguageDetector.js";
import type { buildInfrastructure, buildRepositories } from "./infra.js";

/**
 * The onboarding brief's service and the four jobs that read its material: the site's key pages
 * through the wizard's reader, the crawl through the crawl service, the draft's answer through
 * Test Chat, and the model calls on the rewrite tier.
 */
export const buildOnboardingServices = (input: {
  infrastructure: ReturnType<typeof buildInfrastructure>;
  repositories: ReturnType<typeof buildRepositories>;
  documents: { documentIngestionService: OnboardingCompositionInput["documents"]; websiteCrawlJobService: OnboardingCompositionInput["crawls"] };
  queue: OnboardingCompositionInput["queue"];
  crawlerProvider: CrawlerPort;
  crawlerLimits: OnboardingCompositionInput["crawlerLimits"];
  crawlingEnabled: boolean;
  executions: OnboardingCompositionInput["executions"];
  starterPackDraftService: OnboardingCompositionInput["starterPackDraftService"];
  resolver: LlmCapabilityResolver;
  llmRegistry: Pick<LlmProviderRegistry, "createRewriteInferencePipeline">;
  logger: AppLogger;
}) => {
  const { infrastructure, repositories } = input;
  return buildOnboardingComposition({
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
    starterPackDraftService: input.starterPackDraftService,
    inference: createRewriteTierStructuredInferenceFactory({ resolver: input.resolver }, infrastructure.usageEventRecorder),
    languageDetector: new LlmResponseLanguageDetector(input.llmRegistry.createRewriteInferencePipeline(infrastructure.usageEventRecorder)),
    setupOutcomes: buildSetupOutcomesReader({
      database: infrastructure.database,
      agentRepository: repositories.agentRepository,
      contactDeliveryResolver: buildContactDeliveryResolver(infrastructure.database),
    }),
    metrics: infrastructure.metricsRegistry,
    telemetry: infrastructure.telemetryService,
    logger: input.logger,
  });
};
