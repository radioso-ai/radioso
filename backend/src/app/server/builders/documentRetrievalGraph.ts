import type { WorkspaceInvalidationPublisher } from "@radioso/workspace-invalidation-contract";

import { WorkspaceTimeZoneSettingsRepository } from "../../../db/repositories/workspaceTimeZoneSettingsRepository.js";
import { createChatReadiness } from "../../../shared/infra/llm/chatReadiness.js";
import {
  createAgentRetrievalScopeResolver,
  createDefaultDocumentJobDispatcher,
  createRetrievalSkillSettingsResolver,
  createSystemRetrievalDefaultsProvider,
  EmbeddingModelTransitionAdapter,
  EmbeddingProfileJobFailureAdapter,
  PgVectorTransitionIndexPreparation,
  PgVectorTransitionMaintenance,
  RegistryFixedInputEmbeddingValidation,
  WorkspaceEmbeddingBindingResolver,
  type ApplicationComposition,
} from "../../composition/index.js";
import {
  EmbeddingCoverageReconciler,
  EmbeddingTransitionCoordinator,
  ProfileBoundEmbeddingPorts,
} from "../../../modules/embeddingProfiles/public.js";
import { resolveLlmConfig } from "../../../shared/infra/llm/providerConfig.js";
import { buildContactDeliveryResolver } from "../../composition/contactDelivery.js";
import { buildSetupOutcomesReader } from "../../composition/setupOutcomes.js";
import { createDocumentPageReading } from "../../composition/documentPageReading.js";
import { PlatformAwareWorkspaceModelAvailability } from "../../composition/workspaceModelAvailability.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import { PgVectorAdapter, PostgresChunkCandidateHydrator, VectorIndexReconciler } from "../../../modules/retrieval/composition.js";
import { buildInfrastructure, buildRepositories } from "./infra.js";
import {
  buildDocumentServices,
  buildRetrievalServices,
  buildSettingsServices,
  buildWorkspaceIngestionReprocessService,
  listSupportedEmbeddingModels,
} from "./documentsRetrieval.js";
import {
  buildLlmCapabilityResolver,
  buildLlmRegistry,
  buildWorkspaceLlmCapabilitySettingsService,
} from "./integrations.js";
import { buildWorkspaceServices } from "./accessAuth.js";
import type { WorkspaceProviderCredentialsService } from "../../../modules/security/credentials/services/workspaceProviderCredentialsService.js";
import type { Env } from "../../config/env.js";
import type { WorkspacePersonalCredentialTerminationPort } from "../../../modules/workspace/services/workspaceService.js";
import type { PersonalCredentialLifecyclePort } from "../../../modules/machineAccess/public.js";
import type { WorkspaceEventDeliveryWake } from "../../../shared/domain/workspaceEventSubscriptions.js";

/** Composes the embedding transition, document, and retrieval graph in dependency order. */
export const buildDocumentRetrievalGraph = (input: {
  composition: ApplicationComposition;
  env: Env;
  infrastructure: ReturnType<typeof buildInfrastructure>;
  logger: AppLogger;
  repositories: ReturnType<typeof buildRepositories>;
  /** Wakes event subscription delivery after the document worker records an event. */
  workspaceEventDelivery: WorkspaceEventDeliveryWake;
  workspaceProviderCredentialsService: WorkspaceProviderCredentialsService;
  workspaceInvalidationPublisher: WorkspaceInvalidationPublisher;
  personalCredentialTermination?: WorkspacePersonalCredentialTerminationPort;
  personalCredentialLifecycle?: PersonalCredentialLifecyclePort;
}) => {
  const { composition, env, infrastructure, logger, repositories } = input;
  const llmRegistry = buildLlmRegistry(env, logger, { metricsRegistry: infrastructure.metricsRegistry });
  const documentJobDispatcher = composition.documentJobDispatcher ?? createDefaultDocumentJobDispatcher(env, logger);
  const workspaceIngestionReprocessService = buildWorkspaceIngestionReprocessService({
    auditService: infrastructure.auditService,
    documentJobDispatcher,
    repositories,
    workspaceInvalidationPublisher: input.workspaceInvalidationPublisher,
  });
  const embeddingCoverage = new EmbeddingCoverageReconciler(
    repositories.documentProcessingJobRepository,
    documentJobDispatcher,
  );
  const pgVectorAdapter = new PgVectorAdapter(infrastructure.database);
  const embeddingTransitionCoordinator = new EmbeddingTransitionCoordinator(
    repositories.embeddingProfileRepository,
    new RegistryFixedInputEmbeddingValidation(repositories.embeddingProfileRepository, llmRegistry),
    embeddingCoverage,
    {
      backendKey: "pgvector",
      onTransitionBlocked: (transition) => {
        logger.warn(
          {
            event: "embedding.transition.blocked",
            backend: transition.backendKey,
            workspaceId: transition.workspaceId,
            embeddingTransitionId: transition.transitionId,
            embeddingSpaceId: transition.targetEmbeddingSpaceId,
            failureReason: transition.failureReason,
          },
          "Embedding transition blocked after vector index retry exhaustion",
        );
      },
    },
  );
  const embeddingTransitions = new EmbeddingModelTransitionAdapter(
    repositories.embeddingProfileRepository,
    (model) => llmRegistry.resolveEmbeddingModelBinding(model),
    embeddingTransitionCoordinator,
    new PgVectorTransitionIndexPreparation(pgVectorAdapter, repositories.vectorIndexWorkRepository),
  );
  const embeddingProfileJobFailures = new EmbeddingProfileJobFailureAdapter(
    repositories.embeddingProfileRepository,
    embeddingTransitionCoordinator,
  );
  // One store for the workspace time zone: the setting's reads and writes, and the reader chat and
  // retrieval resolve a turn's "today" from.
  const workspaceTimeZones = new WorkspaceTimeZoneSettingsRepository(infrastructure.database.kysely);
  const settings = buildSettingsServices({
    auditService: infrastructure.auditService,
    ingestionSettingsRepository: repositories.ingestionSettingsRepository,
    documentTypeCatalogRepository: repositories.documentTypeCatalogRepository,
    supportedEmbeddingModels: listSupportedEmbeddingModels(llmRegistry),
    embeddingTransitions,
    timeZoneSettingsStore: workspaceTimeZones,
  });
  // forward-declared: VectorIndexReconciler's onIdle closure captures this binding before
  // PgVectorTransitionMaintenance (which itself takes the reconciler as a constructor argument)
  // is assigned a few lines down. onIdle only fires on a later async tick, after the assignment
  // below has run, so this is not a use-before-init.
  // eslint-disable-next-line prefer-const -- assigned once below, but must be declared before the reconciler that captures it in a closure
  let vectorTransitionMaintenance: PgVectorTransitionMaintenance;
  const vectorIndexReconciler = new VectorIndexReconciler({
    adapter: pgVectorAdapter,
    backendKey: "pgvector",
    repository: repositories.vectorIndexWorkRepository,
    spaces: repositories.embeddingProfileRepository,
    batchSize: 100,
    leaseMs: 60_000,
    maxAttempts: 5,
    retryDelayMs: 5_000,
    pollIntervalMs: 1_000,
    resolveCaughtUpReadiness: async () => "exact_fallback",
    onCheckpointAdvanced: async ({ workspaceId }) => {
      await settings.ingestionSettingsService.promotePendingEmbeddingModelIfReady?.(workspaceId);
    },
    onIdle: () => vectorTransitionMaintenance.reconcileBuildingTransitions(),
    onLoopError: (error) => {
      logger.error(
        { backend: "pgvector", err: error },
        "Vector index reconciliation tick failed",
      );
      void infrastructure.errorReportingService.report({
        errorType: "vector.index.reconciliation_tick_failed",
        error,
        severity: "error",
      }).catch((reportError) => {
        logger.error(
          { err: reportError },
          "Vector index reconciliation error report failed",
        );
      });
    },
  });
  vectorTransitionMaintenance = new PgVectorTransitionMaintenance(
    vectorIndexReconciler,
    repositories.embeddingProfileRepository,
    {
      reconcileBackfills: (transition) => embeddingTransitionCoordinator.reconcileBackfills(transition),
      promotePendingEmbeddingModelIfReady: (workspaceId) =>
        settings.ingestionSettingsService.promotePendingEmbeddingModelIfReady(workspaceId),
    },
    (outcome) => {
      logger.warn(
        {
          role: "worker",
          embeddingTransitionsDiscovered: outcome.discovered,
          embeddingTransitionBackfillHandoffsFailed: outcome.failed,
        },
        "Embedding transition backfill reconciliation incomplete",
      );
    },
  );
  const embeddingBindingResolver = new WorkspaceEmbeddingBindingResolver({
    profiles: repositories.embeddingProfileRepository,
    settings: settings.ingestionSettingsService,
    identifyModel: (model) => llmRegistry.resolveEmbeddingModelBinding(model),
  });
  const embeddingPorts = new ProfileBoundEmbeddingPorts(
    llmRegistry.createEmbeddingGateway(infrastructure.usageEventRecorder),
    embeddingBindingResolver,
  );
  const chunkHydrator = new PostgresChunkCandidateHydrator(infrastructure.database.kysely);
  const vectorSearch = pgVectorAdapter.search;
  const llmDefaults = resolveLlmConfig(env);
  // One instance for what a call runs (the resolver) and what a write accepts (settings, agents).
  const workspaceModelAvailability = new PlatformAwareWorkspaceModelAvailability({
    defaults: llmDefaults,
    credentials: input.workspaceProviderCredentialsService,
  });
  const workspaceLlmCapabilitySettingsService = buildWorkspaceLlmCapabilitySettingsService({
    auditService: infrastructure.auditService,
    capabilityRepository: repositories.retrievalSettingsRepository,
    logger,
    modelAvailability: workspaceModelAvailability,
  });
  const llmCapabilityResolver = buildLlmCapabilityResolver({
    env,
    defaults: llmDefaults,
    settings: workspaceLlmCapabilitySettingsService,
    credentials: input.workspaceProviderCredentialsService,
    managedModelPolicy: infrastructure.managedModelPolicy,
    modelAvailability: workspaceModelAvailability,
    logger,
  });
  llmRegistry.setResolver(llmCapabilityResolver);
  // Asks what the chat pipeline asks, so `llmConfigured`, Ray's availability, and the starter pack
  // draft all agree with what a chat model call would resolve.
  const chatReadiness = createChatReadiness(llmRegistry);
  const documents = buildDocumentServices({
    auditEventRepository: infrastructure.auditEventRepository,
    auditService: infrastructure.auditService,
    composition,
    documentJobDispatcher,
    documentSourceRepository: repositories.documentSourceRepository,
    documentEmbeddings: embeddingPorts,
    pinnedDocumentEmbeddings: embeddingPorts,
    clusteringEmbeddings: embeddingPorts,
    env,
    logger,
    productAnalyticsService: infrastructure.productAnalyticsService,
    postJobMaintenance: vectorTransitionMaintenance,
    repositories,
    settings,
    telemetryService: infrastructure.telemetryService,
    usageLimitPolicy: infrastructure.usageLimitPolicy,
    documentCapacityReader: infrastructure.documentCapacityReader,
    usageEventRecorder: infrastructure.usageEventRecorder,
    llmRegistry,
    workspaceIngestionReprocessService,
    embeddingCoverage,
    errorReporter: infrastructure.errorReportingService,
    embeddingProfileTerminalFailures: embeddingProfileJobFailures,
    embeddingProfileProjectionCleanup: {
      resetWorkspaceSpace: ({ workspaceId, embeddingSpaceId }) =>
        pgVectorAdapter.admin.resetSpace({ workspaceId, spaceId: embeddingSpaceId }),
      dropUnusedIndexes: () => pgVectorAdapter.admin.dropUnusedIndexes(),
    },
    workspaceInvalidationPublisher: input.workspaceInvalidationPublisher,
    workspaceTimeZones,
    metricsRegistry: infrastructure.metricsRegistry,
    workspaceEventDelivery: input.workspaceEventDelivery,
    pageReadingStage: createDocumentPageReading({
      db: infrastructure.database.kysely,
      resolver: llmCapabilityResolver,
      usageEventRecorder: infrastructure.usageEventRecorder,
      usageLimitPolicy: infrastructure.usageLimitPolicy,
      metrics: infrastructure.metricsRegistry,
      telemetry: infrastructure.telemetryService,
      logger,
    }),
  });
  const retrievalDefaultsProvider = createSystemRetrievalDefaultsProvider();
  const skillSettingsResolver = createRetrievalSkillSettingsResolver();
  const agentRetrievalScope = createAgentRetrievalScopeResolver({
    agentRepository: repositories.agentRepository,
  });
  const retrieval = buildRetrievalServices({
    auditService: infrastructure.auditService,
    database: infrastructure.database,
    documentRepository: repositories.documentRepository,
    queryEmbeddings: embeddingPorts,
    vectorSearch,
    chunkHydrator,
    llmRegistry,
    logger,
    retrievalDefaultsProvider,
    skillSettingsResolver,
    agentRetrievalScope,
    workspaceTimeZones,
    telemetryService: infrastructure.telemetryService,
    usageEventRecorder: infrastructure.usageEventRecorder,
    workspaceInvalidationPublisher: input.workspaceInvalidationPublisher,
  });
  const workspace = buildWorkspaceServices({
    accountMembershipRepository: repositories.accountMembershipRepository,
    auditService: infrastructure.auditService,
    conversationRepository: repositories.conversationRepository,
    documentRepository: repositories.documentRepository,
    env,
    workspaceRepository: repositories.workspaceRepository,
    workspaceSetupStateRepository: repositories.workspaceSetupStateRepository,
    personalCredentialTermination: input.personalCredentialTermination,
    personalCredentialLifecycle: input.personalCredentialLifecycle,
    chatReadiness,
    setupOutcomes: buildSetupOutcomesReader({
      database: infrastructure.database,
      agentRepository: repositories.agentRepository,
      contactDeliveryResolver: buildContactDeliveryResolver(infrastructure.database),
    }),
  });
  return {
    agentRetrievalScope,
    chatReadiness,
    documentJobDispatcher,
    documents,
    embeddingBindingResolver,
    embeddingPorts,
    llmCapabilityResolver,
    llmRegistry,
    retrieval,
    retrievalDefaultsProvider,
    settings,
    skillSettingsResolver,
    vectorIndexReconciler,
    workspace,
    workspaceIngestionReprocessService,
    workspaceLlmCapabilitySettingsService,
    workspaceModelAvailability,
    workspaceTimeZones,
  };
};
