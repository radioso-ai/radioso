import { connectorEncryptionKeys, parseEmailChannelConfig, type Env } from "../config/env.js";
import { ContextVariableValueEraser } from "../../db/repositories/contextVariableRepository.js";
import { registerBuiltInConnectors } from "../../modules/connectors/plugins/index.js";
import { workspaceEventRecorder } from "./workspaceEventLog.js";
import { ConnectorRegistry } from "../../modules/connectors/services/public.js";
import type { ConnectorPlugin } from "@radioso/connector-api";
import {
  AmqpDocumentJobConsumer,
  AmqpDocumentJobDispatcher,
  CloudTasksDocumentJobDispatcher,
  GcsDocumentStorage,
  LocalDocumentStorage,
  NoopDocumentJobDispatcher,
  type DocumentJobDispatcherPort,
  type DocumentProcessingWorker,
  type DocumentStorageAdapter,
} from "../../modules/documents/composition.js";
import {
  ChonkieChunkingProvider,
  ChunkingStrategyRegistry,
  FixedWindowChunkingStrategy,
  RecursiveTextChunkingStrategy,
  StructuredSemanticChunkingStrategy,
  type TextChunkingProviderPort,
} from "../../modules/retrieval/composition.js";
import type { ClusteringEmbeddingPort } from "../../modules/embeddingProfiles/contracts/embeddingConsumers.js";
import { buildAnalyticsSinks } from "../../shared/analytics/buildAnalyticsSinks.js";
import type { ProductAnalyticsSink } from "../../shared/analytics/productAnalyticsSink.js";
import { buildErrorSinks } from "../../shared/errors/buildErrorSinks.js";
import type { ErrorSink } from "../../shared/errors/errorSink.js";
import type { AuditService } from "../../modules/audit/contracts/index.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import { buildTelemetrySinks, type TelemetrySinkBundle } from "../../shared/observability/telemetry/buildTelemetrySinks.js";
import type { CapabilityPolicy } from "../../shared/domain/capabilityPolicy.js";
import type { JobConsumerPort } from "../../shared/domain/jobConsumer.js";
import {
  NoopBackgroundJobWake,
  type BackgroundJobQueue,
  type BackgroundJobWakePort,
} from "../../shared/background-jobs/index.js";
import { CloudTasksBackgroundJobWake } from "../../shared/infra/cloudTasksBackgroundJobWake.js";
import { DefaultAllowCapabilityPolicy } from "../../shared/domain/capabilityPolicy.js";
import { StaticActionCapabilityMap, type ActionCapabilityMap } from "../../shared/domain/actionCapabilities.js";
import {
  DefaultTurnSelectionStrategy,
  type TurnSelectionStrategy,
} from "../../modules/chat/composition.js";
import { CloudTasksActionDrainDispatcher } from "../../modules/chat/infra/cloudTasksActionDrainDispatcher.js";
import {
  CloudTasksEmailChannelDrainDispatcher,
  NoopEmailChannelDrainDispatcher,
  type EmailChannelDrainDispatcherPort,
} from "../../modules/emailChannel/public.js";
import {
  CloudTasksFacetExtractionDrainDispatcher,
  NoopFacetExtractionDrainDispatcher,
  type FacetExtractionDrainDispatcher,
} from "../../modules/facets/composition.js";
import { createWithholdCommitmentCheck, type DirectiveMatcherPort } from "../../modules/directives/public.js";
import type { DirectiveWithholdChecking } from "../../shared/domain/directiveWithholdReview.js";
import type { DirectiveMatchGatewayFactory } from "../../shared/infra/llm/contextualGateways.js";
import {
  ApplicationModuleCoordinator,
  chatTurnQueueableActionHandlers,
  createApplicationExtensionRegistry,
  routineAuthorableActionHandlers,
  type ApplicationDirectiveRegistration,
  type ApplicationModule,
} from "./applicationModule.js";
import { createAnswerFeedbackApplicationModule } from "./builtIn/answerFeedbackModule.js";
import { createWebsiteEmbedApplicationModule } from "./builtIn/websiteEmbedModule.js";
import { createAgentWizardApplicationModule } from "./builtIn/agentWizardModule.js";
import { createMcpConverseApplicationModule } from "./builtIn/mcpConverseModule.js";
import { createA2aApplicationModule } from "./builtIn/a2aModule.js";
import { createQualityApplicationModule } from "./builtIn/qualityModule.js";
import { createAudiencePulseApplicationModule } from "./builtIn/audiencePulseModule.js";
import { createUsageReportingApplicationModule } from "./builtIn/usageReportingModule.js";
import { createAnswerDirectivesApplicationModule } from "./builtIn/answerDirectivesModule.js";
import { createContactRoutineApplicationModule } from "./builtIn/contactRoutineModule.js";
import { createWebhookSendApplicationModule } from "./builtIn/webhookSendModule.js";
import { createConversationTransferNoticeApplicationModule } from "./builtIn/conversationTransferNoticeModule.js";
import { createEmailChannelApplicationModule, type EmailChannelOptions } from "./emailChannel/index.js";
import { voicePlatformOffer } from "./voiceChannel.js";
import { createCustomerEmailApplicationModule } from "../../modules/customerEmail/composition.js";
import { createSlackApplicationModule } from "../../modules/slack/composition.js";
import { createOssOrganizationCreationApplicationModule } from "../../modules/auth/composition.js";
import {
  createDefaultSkillCatalogRegistry,
  SkillExecutorRegistry,
  type SkillCatalogEntryDefinition,
  type SkillCatalogRegistry,
} from "../../modules/skills/composition.js";
import {
  AmqpWebsiteCrawlJobConsumer,
  AmqpWebsiteCrawlJobDispatcher,
  CloudTasksWebsiteCrawlJobDispatcher,
} from "../../modules/websiteCrawler/jobQueue.js";
import {
  NoopWebsiteCrawlJobDispatcher,
  type WebsiteCrawlJobDispatcherPort,
} from "../../modules/websiteCrawler/jobDispatcher.js";

export interface ApplicationComposition {
  capabilityPolicy: CapabilityPolicy;
  /** What a chat turn may queue — an author's action step or a host-queued notice. */
  actionCapabilityMap: ActionCapabilityMap;
  /** The actions an author may write as a routine action step; validation and publishing admit these. */
  routineActionCapabilityMap: ActionCapabilityMap;
  connectors: ReturnType<typeof createApplicationExtensionRegistry>["connectors"];
  telemetrySinks: ReturnType<typeof createApplicationExtensionRegistry>["telemetrySinks"];
  productAnalyticsSinks: ReturnType<typeof createApplicationExtensionRegistry>["productAnalyticsSinks"];
  errorSinks: ReturnType<typeof createApplicationExtensionRegistry>["errorSinks"];
  routeMounts: ReturnType<typeof createApplicationExtensionRegistry>["routeMounts"];
  accountCreatedHooks: ReturnType<typeof createApplicationExtensionRegistry>["accountCreatedHooks"];
  documentStorage?: ReturnType<typeof createApplicationExtensionRegistry>["documentStorage"];
  documentJobDispatcher?: ReturnType<typeof createApplicationExtensionRegistry>["documentJobDispatcher"];
  documentJobConsumer?: ReturnType<typeof createApplicationExtensionRegistry>["documentJobConsumer"];
  websiteCrawlerProvider?: ReturnType<typeof createApplicationExtensionRegistry>["websiteCrawlerProvider"];
  chunkingProvider?: ReturnType<typeof createApplicationExtensionRegistry>["chunkingProvider"];
  websiteEmbedIntegration?: ReturnType<typeof createApplicationExtensionRegistry>["websiteEmbedIntegration"];
  facetExtraction?: ReturnType<typeof createApplicationExtensionRegistry>["facetExtraction"];
  usageLimitPolicyRegistration?: ReturnType<typeof createApplicationExtensionRegistry>["usageLimitPolicyRegistration"];
  documentCapacityReaderRegistration?: ReturnType<typeof createApplicationExtensionRegistry>["documentCapacityReaderRegistration"];
  managedModelPolicyRegistration?: ReturnType<typeof createApplicationExtensionRegistry>["managedModelPolicyRegistration"];
  voicePlatformPolicyRegistration?: ReturnType<typeof createApplicationExtensionRegistry>["voicePlatformPolicyRegistration"];
  organizationCreationGuardRegistration?: ReturnType<typeof createApplicationExtensionRegistry>["organizationCreationGuardRegistration"];
  usageEventRecorderRegistration?: ReturnType<typeof createApplicationExtensionRegistry>["usageEventRecorderRegistration"];
  publicChatActionAdvertiserRegistrations: ReturnType<typeof createApplicationExtensionRegistry>["publicChatActionAdvertiserRegistrations"];
  routineRegistrations: ReturnType<typeof createApplicationExtensionRegistry>["routineRegistrations"];
  publishedRoutineRegistrationSource: ReturnType<typeof createApplicationExtensionRegistry>["publishedRoutineRegistrationSource"];
  /** Every registered handler; the worker dispatches all of them. */
  actionHandlerRegistrations: ReturnType<typeof createApplicationExtensionRegistry>["actionHandlerRegistrations"];
  /** The handlers routine authoring offers. */
  routineActionHandlerRegistrations: ReturnType<typeof createApplicationExtensionRegistry>["actionHandlerRegistrations"];
  contactHistoryProviderRegistration?: ReturnType<typeof createApplicationExtensionRegistry>["contactHistoryProviderRegistration"];
  answerFeedbackHistoryProviderRegistration?: ReturnType<typeof createApplicationExtensionRegistry>["answerFeedbackHistoryProviderRegistration"];
  agentSurfaceExtensions: ReturnType<typeof createApplicationExtensionRegistry>["agentSurfaceExtensions"];
  directiveRegistrations: ApplicationDirectiveRegistration[];
  selectionStrategy: TurnSelectionStrategy;
  directiveMatcher?: DirectiveMatcherPort;
  directiveMatchGatewayFactory?: DirectiveMatchGatewayFactory;
  /**
   * Checks a grounded answer against what its plan withholds before it ships (#1959), for the
   * agent's own directives only: the directives registered here shape how every answer reads.
   */
  directiveWithholdCheck: DirectiveWithholdChecking;
  skillCatalogRegistry: SkillCatalogRegistry<SkillCatalogEntryDefinition>;
  skillExecutorRegistry: SkillExecutorRegistry;
  chatActionSuggestionProviders: ReturnType<typeof createApplicationExtensionRegistry>["chatActionSuggestionProviders"];
  oauthProviders: ReturnType<typeof createApplicationExtensionRegistry>["oauthProviders"];
  copilotToolRegistrations: ReturnType<typeof createApplicationExtensionRegistry>["copilotToolRegistrations"];
  copilotProposalAdapterRegistrations: ReturnType<typeof createApplicationExtensionRegistry>["copilotProposalAdapterRegistrations"];
  periodicTaskRegistrations: ReturnType<typeof createApplicationExtensionRegistry>["periodicTaskRegistrations"];
  lifecycle: ApplicationModuleCoordinator;
  modules: ApplicationModule[];
}

export const createDefaultApplicationComposition = (options: {
  logger: Pick<AppLogger, "error">;
  env?: Partial<Pick<
    Env,
    | "GOOGLE_MAIL_OAUTH_CLIENT_ID"
    | "GOOGLE_MAIL_OAUTH_CLIENT_SECRET"
    | "MICROSOFT_GRAPH_MAIL_OAUTH_CLIENT_ID"
    | "MICROSOFT_GRAPH_MAIL_OAUTH_CLIENT_SECRET"
    | "SLACK_OAUTH_CLIENT_ID"
    | "SLACK_OAUTH_CLIENT_SECRET"
    | "SLACK_SIGNING_SECRET"
  >> & Parameters<typeof parseEmailChannelConfig>[0];
  /** Test and harness overrides of the email channel's fixed timings, limits and local spool. */
  emailChannel?: EmailChannelOptions;
  modules?: ApplicationModule[];
  widgetOrigin?: string;
}): ApplicationComposition => {
  const registry = createApplicationExtensionRegistry();
  const coordinator = new ApplicationModuleCoordinator({
    logger: options.logger,
    registry,
    voicePlatform: voicePlatformOffer,
  });
  // Built-in OSS modules first; user-supplied modules can override their
  // registrations (e.g. a custom website-embed integration provider).
  coordinator.apply([
    createAnswerDirectivesApplicationModule(),
    createAnswerFeedbackApplicationModule(),
    createWebsiteEmbedApplicationModule({ widgetOrigin: options.widgetOrigin }),
    createAgentWizardApplicationModule(),
    createMcpConverseApplicationModule(),
    createA2aApplicationModule(),
    createUsageReportingApplicationModule(),
    createQualityApplicationModule(),
    createAudiencePulseApplicationModule(),
    createContactRoutineApplicationModule(),
    createWebhookSendApplicationModule(),
    createConversationTransferNoticeApplicationModule(),
    createOssOrganizationCreationApplicationModule(),
    createCustomerEmailApplicationModule(options.env),
    createSlackApplicationModule(options.env),
    createEmailChannelApplicationModule({
      config: parseEmailChannelConfig(options.env ?? {}),
      options: options.emailChannel,
      drainDispatcherFor: createDefaultEmailChannelDrainDispatcher,
    }),
    ...(options.modules ?? []),
  ]);

  const routineActionHandlerRegistrations = routineAuthorableActionHandlers(registry.actionHandlerRegistrations);
  const chatTurnActionHandlerRegistrations = chatTurnQueueableActionHandlers(registry.actionHandlerRegistrations);

  return {
    capabilityPolicy: registry.capabilityPolicy ?? new DefaultAllowCapabilityPolicy(),
    actionCapabilityMap: new StaticActionCapabilityMap(chatTurnActionHandlerRegistrations),
    routineActionCapabilityMap: new StaticActionCapabilityMap(routineActionHandlerRegistrations),
    connectors: registry.connectors,
    telemetrySinks: registry.telemetrySinks,
    productAnalyticsSinks: registry.productAnalyticsSinks,
    errorSinks: registry.errorSinks,
    routeMounts: registry.routeMounts,
    documentStorage: registry.documentStorage,
    accountCreatedHooks: registry.accountCreatedHooks,
    documentJobDispatcher: registry.documentJobDispatcher,
    documentJobConsumer: registry.documentJobConsumer,
    websiteCrawlerProvider: registry.websiteCrawlerProvider,
    chunkingProvider: registry.chunkingProvider,
    websiteEmbedIntegration: registry.websiteEmbedIntegration,
    facetExtraction: registry.facetExtraction,
    usageLimitPolicyRegistration: registry.usageLimitPolicyRegistration,
    documentCapacityReaderRegistration: registry.documentCapacityReaderRegistration,
    managedModelPolicyRegistration: registry.managedModelPolicyRegistration,
    voicePlatformPolicyRegistration: registry.voicePlatformPolicyRegistration,
    organizationCreationGuardRegistration: registry.organizationCreationGuardRegistration,
    usageEventRecorderRegistration: registry.usageEventRecorderRegistration,
    publicChatActionAdvertiserRegistrations: registry.publicChatActionAdvertiserRegistrations,
    routineRegistrations: registry.routineRegistrations,
    publishedRoutineRegistrationSource: registry.publishedRoutineRegistrationSource,
    actionHandlerRegistrations: registry.actionHandlerRegistrations,
    routineActionHandlerRegistrations,
    contactHistoryProviderRegistration: registry.contactHistoryProviderRegistration,
    answerFeedbackHistoryProviderRegistration: registry.answerFeedbackHistoryProviderRegistration,
    agentSurfaceExtensions: registry.agentSurfaceExtensions,
    directiveRegistrations: registry.directiveRegistrations,
    selectionStrategy: registry.selectionStrategy ?? new DefaultTurnSelectionStrategy(),
    directiveMatcher: registry.directiveMatcher,
    directiveMatchGatewayFactory: registry.directiveMatchGatewayFactory,
    directiveWithholdCheck: {
      check: createWithholdCommitmentCheck(),
      applicationDirectiveNames: registry.directiveRegistrations.map(({ directive }) => directive.name),
    },
    skillCatalogRegistry: createDefaultSkillCatalogRegistry([
      ...registry.skillCatalogEntries,
      ...registry.skillDefinitions,
    ]),
    skillExecutorRegistry: new SkillExecutorRegistry(registry.skillExecutors),
    chatActionSuggestionProviders: registry.chatActionSuggestionProviders,
    oauthProviders: registry.oauthProviders,
    copilotToolRegistrations: registry.copilotToolRegistrations,
    copilotProposalAdapterRegistrations: registry.copilotProposalAdapterRegistrations,
    periodicTaskRegistrations: registry.periodicTaskRegistrations,
    lifecycle: coordinator,
    modules: coordinator.registeredModules,
  };
};

export const createDefaultConnectorRegistry = (
  connectors: ApplicationComposition["connectors"] = [],
  env?: Partial<Pick<
    Env,
    | "SLACK_OAUTH_CLIENT_ID"
    | "SLACK_OAUTH_CLIENT_SECRET"
    | "SLACK_SIGNING_SECRET"
    | "CONNECTOR_ENCRYPTION_KEY"
    | "CONNECTOR_ENCRYPTION_PREVIOUS_KEYS"
  >>,
  builtIn: {
    email?: ConnectorPlugin | null;
    /** The Slack webhook's enqueue port; absent only in tests that never call `initializeAll`. */
    slackBackgroundJobs?: Pick<BackgroundJobQueue, "enqueueInTransaction" | "wake">;
  } = {},
): ConnectorRegistry => {
  const registry = new ConnectorRegistry();
  registerBuiltInConnectors(registry, {
    slack: {
      SLACK_OAUTH_CLIENT_ID: env?.SLACK_OAUTH_CLIENT_ID,
      SLACK_OAUTH_CLIENT_SECRET: env?.SLACK_OAUTH_CLIENT_SECRET,
      SLACK_SIGNING_SECRET: env?.SLACK_SIGNING_SECRET,
      encryptionKey: env ? connectorEncryptionKeys(env) : undefined,
      backgroundJobs: builtIn.slackBackgroundJobs,
      workspaceEvents: workspaceEventRecorder,
    },
    email: builtIn.email,
    whatsapp: { personValues: (db) => new ContextVariableValueEraser(db) },
  });
  for (const connector of connectors) {
    registry.register(connector);
  }
  return registry;
};

export const createDefaultTelemetrySinks = (env: Pick<Env, "METRICS_ENABLED">): TelemetrySinkBundle =>
  buildTelemetrySinks(env);

export const createDefaultAnalyticsSinks = (input: {
  auditService: AuditService;
  env: Pick<Env, "PRODUCT_ANALYTICS_SINKS">;
  metricsRegistry: MetricsRegistry | null;
  opsEventSink?: ProductAnalyticsSink | null;
}): ProductAnalyticsSink[] => buildAnalyticsSinks(input);

export const createDefaultErrorSinks = (input: {
  auditService: AuditService;
  env: Pick<Env, "ERROR_SINKS">;
  metricsRegistry: MetricsRegistry | null;
  opsEventSink?: ErrorSink | null;
}): ErrorSink[] => buildErrorSinks(input);

export const createDefaultDocumentStorage = (env: Pick<Env,
  "DOCUMENT_STORAGE_DRIVER" | "DOCUMENT_STORAGE_BUCKET" | "DOCUMENT_STORAGE_LOCAL_PATH"
>): DocumentStorageAdapter =>
  env.DOCUMENT_STORAGE_DRIVER === "gcs"
    ? new GcsDocumentStorage(env.DOCUMENT_STORAGE_BUCKET!)
    : new LocalDocumentStorage(env.DOCUMENT_STORAGE_LOCAL_PATH);

export const createDefaultDocumentJobDispatcher = (
  env: Pick<Env,
    | "WORKER_DISPATCH_DRIVER"
    | "GOOGLE_CLOUD_PROJECT"
    | "WORKER_TASKS_QUEUE_LOCATION"
    | "WORKER_TASKS_QUEUE_NAME"
    | "WORKER_TASKS_SERVICE_URL"
    | "WORKER_TASKS_INVOKER_SERVICE_ACCOUNT"
    | "WORKER_TASK_AUTH_TOKEN"
    | "WORKER_AMQP_URL"
    | "WORKER_AMQP_QUEUE_NAME"
    | "WORKER_AMQP_DLQ_NAME"
    | "WORKER_AMQP_PREFETCH"
  >,
  logger: AppLogger,
): DocumentJobDispatcherPort =>
  env.WORKER_DISPATCH_DRIVER === "cloud-tasks"
    ? new CloudTasksDocumentJobDispatcher({
        projectId: env.GOOGLE_CLOUD_PROJECT!,
        location: env.WORKER_TASKS_QUEUE_LOCATION!,
        queueName: env.WORKER_TASKS_QUEUE_NAME!,
        workerServiceUrl: env.WORKER_TASKS_SERVICE_URL!,
        invokerServiceAccountEmail: env.WORKER_TASKS_INVOKER_SERVICE_ACCOUNT!,
        workerTaskAuthToken: env.WORKER_TASK_AUTH_TOKEN!,
        logger,
      })
    : env.WORKER_DISPATCH_DRIVER === "amqp"
      ? new AmqpDocumentJobDispatcher({
          amqpUrl: env.WORKER_AMQP_URL!,
          queueName: env.WORKER_AMQP_QUEUE_NAME!,
          deadLetterQueueName: env.WORKER_AMQP_DLQ_NAME,
          logger,
        })
    : new NoopDocumentJobDispatcher();

/**
 * Selects how a turn that just emitted a conversation action (spec 070's outbox)
 * pushes a drain hint, through the generic job substrate's wake port (#1509) rather
 * than a bespoke lookalike. Mirrors `createDefaultBackgroundJobWake`'s cloud-tasks
 * gate, but targets the action outbox's own `conversation_actions` queue and
 * `/internal/tasks/actions/drain` route instead of the shared background-jobs
 * queue, so that queue's provider-facing rate limits (`queue.tf`) only ever bound
 * action deliveries. No AMQP branch (not needed: the interval-loop poller already
 * drains locally) and no requiredness coupling to `WORKER_DISPATCH_DRIVER` in
 * `env.ts` — `ACTION_DISPATCH_TASK_QUEUE_NAME` unset degrades to the no-op wake
 * rather than failing startup, so a backend deploy is never blocked on the
 * Terraform queue/scheduler that provisions the push path landing first.
 */
export const createDefaultActionDrainDispatcher = (
  env: Pick<Env,
    | "WORKER_DISPATCH_DRIVER"
    | "GOOGLE_CLOUD_PROJECT"
    | "WORKER_TASKS_QUEUE_LOCATION"
    | "WORKER_TASKS_SERVICE_URL"
    | "WORKER_TASKS_INVOKER_SERVICE_ACCOUNT"
    | "WORKER_TASK_AUTH_TOKEN"
    | "ACTION_DISPATCH_TASK_QUEUE_NAME"
  >,
  logger: AppLogger,
): BackgroundJobWakePort =>
  env.WORKER_DISPATCH_DRIVER === "cloud-tasks" && env.ACTION_DISPATCH_TASK_QUEUE_NAME
    ? new CloudTasksActionDrainDispatcher({
        projectId: env.GOOGLE_CLOUD_PROJECT!,
        location: env.WORKER_TASKS_QUEUE_LOCATION!,
        queueName: env.ACTION_DISPATCH_TASK_QUEUE_NAME,
        workerServiceUrl: env.WORKER_TASKS_SERVICE_URL!,
        invokerServiceAccountEmail: env.WORKER_TASKS_INVOKER_SERVICE_ACCOUNT!,
        workerTaskAuthToken: env.WORKER_TASK_AUTH_TOKEN!,
        logger,
      })
    : new NoopBackgroundJobWake();

/**
 * Selects how a background job wakes the worker task server: a Cloud Task on the background job
 * queue when the worker is dispatched by Cloud Tasks and `BACKGROUND_JOB_TASK_QUEUE_NAME` is set.
 * Otherwise nothing is pushed, and the worker's poll loop (local) or the scheduled sweep (Cloud
 * Run) finds the job; like the action queue, an unprovisioned queue never blocks startup.
 */
export const createDefaultBackgroundJobWake = (
  env: Pick<Env,
    | "WORKER_DISPATCH_DRIVER"
    | "GOOGLE_CLOUD_PROJECT"
    | "WORKER_TASKS_QUEUE_LOCATION"
    | "WORKER_TASKS_SERVICE_URL"
    | "WORKER_TASKS_INVOKER_SERVICE_ACCOUNT"
    | "WORKER_TASK_AUTH_TOKEN"
    | "BACKGROUND_JOB_TASK_QUEUE_NAME"
  >,
): BackgroundJobWakePort =>
  env.WORKER_DISPATCH_DRIVER === "cloud-tasks" && env.BACKGROUND_JOB_TASK_QUEUE_NAME
    ? new CloudTasksBackgroundJobWake({
        projectId: env.GOOGLE_CLOUD_PROJECT!,
        location: env.WORKER_TASKS_QUEUE_LOCATION!,
        queueName: env.BACKGROUND_JOB_TASK_QUEUE_NAME,
        workerServiceUrl: env.WORKER_TASKS_SERVICE_URL!,
        invokerServiceAccountEmail: env.WORKER_TASKS_INVOKER_SERVICE_ACCOUNT!,
        workerTaskAuthToken: env.WORKER_TASK_AUTH_TOKEN!,
      })
    : new NoopBackgroundJobWake();

/**
 * Selects how the email channel pushes drains (research B7): through its own Cloud Tasks queue,
 * at once or scheduled for a retry or review due time, when the worker is dispatched by Cloud
 * Tasks and `EMAIL_CHANNEL_TASK_QUEUE_NAME` is set. Otherwise a no-op, and the worker's interval
 * loop and the sweep find due work; like the action queue, an unprovisioned queue never blocks
 * startup.
 */
export const createDefaultEmailChannelDrainDispatcher = (
  env: Pick<Env,
    | "WORKER_DISPATCH_DRIVER"
    | "GOOGLE_CLOUD_PROJECT"
    | "WORKER_TASKS_QUEUE_LOCATION"
    | "WORKER_TASKS_SERVICE_URL"
    | "WORKER_TASKS_INVOKER_SERVICE_ACCOUNT"
    | "WORKER_TASK_AUTH_TOKEN"
  >,
  emailChannel: { taskQueueName?: string } | undefined,
): EmailChannelDrainDispatcherPort =>
  env.WORKER_DISPATCH_DRIVER === "cloud-tasks" && emailChannel?.taskQueueName
    ? new CloudTasksEmailChannelDrainDispatcher({
        projectId: env.GOOGLE_CLOUD_PROJECT!,
        location: env.WORKER_TASKS_QUEUE_LOCATION!,
        queueName: emailChannel.taskQueueName,
        workerServiceUrl: env.WORKER_TASKS_SERVICE_URL!,
        invokerServiceAccountEmail: env.WORKER_TASKS_INVOKER_SERVICE_ACCOUNT!,
        workerTaskAuthToken: env.WORKER_TASK_AUTH_TOKEN!,
      })
    : new NoopEmailChannelDrainDispatcher();

/**
 * Facet jobs share the configured Cloud Tasks worker queue with document work. The
 * queue is already rate/concurrency limited in Terraform, while the durable facet
 * job table provides idempotency and lease fencing.
 */
export const createDefaultFacetExtractionDrainDispatcher = (
  env: Pick<Env,
    | "WORKER_DISPATCH_DRIVER"
    | "GOOGLE_CLOUD_PROJECT"
    | "WORKER_TASKS_QUEUE_LOCATION"
    | "WORKER_TASKS_QUEUE_NAME"
    | "WORKER_TASKS_SERVICE_URL"
    | "WORKER_TASKS_INVOKER_SERVICE_ACCOUNT"
    | "WORKER_TASK_AUTH_TOKEN"
  >,
  logger: AppLogger,
): FacetExtractionDrainDispatcher =>
  env.WORKER_DISPATCH_DRIVER === "cloud-tasks"
    ? new CloudTasksFacetExtractionDrainDispatcher({
        projectId: env.GOOGLE_CLOUD_PROJECT!,
        location: env.WORKER_TASKS_QUEUE_LOCATION!,
        queueName: env.WORKER_TASKS_QUEUE_NAME!,
        workerServiceUrl: env.WORKER_TASKS_SERVICE_URL!,
        invokerServiceAccountEmail: env.WORKER_TASKS_INVOKER_SERVICE_ACCOUNT!,
        workerTaskAuthToken: env.WORKER_TASK_AUTH_TOKEN!,
        logger,
      })
    : new NoopFacetExtractionDrainDispatcher();

export const createDefaultDocumentJobConsumer = (
  env: Pick<Env,
    | "WORKER_DISPATCH_DRIVER"
    | "WORKER_AMQP_URL"
    | "WORKER_AMQP_QUEUE_NAME"
    | "WORKER_AMQP_DLQ_NAME"
    | "WORKER_AMQP_PREFETCH"
  >,
  logger: AppLogger,
  worker: Pick<DocumentProcessingWorker, "runJobById">,
): JobConsumerPort | undefined =>
  env.WORKER_DISPATCH_DRIVER === "amqp"
    ? new AmqpDocumentJobConsumer({
        amqpUrl: env.WORKER_AMQP_URL!,
        queueName: env.WORKER_AMQP_QUEUE_NAME!,
        deadLetterQueueName: env.WORKER_AMQP_DLQ_NAME,
        prefetch: env.WORKER_AMQP_PREFETCH,
        logger,
        worker,
      })
    : undefined;

export const createDefaultWebsiteCrawlJobDispatcher = (
  env: Pick<Env,
    | "WORKER_DISPATCH_DRIVER"
    | "GOOGLE_CLOUD_PROJECT"
    | "WORKER_TASKS_QUEUE_LOCATION"
    | "WORKER_TASKS_QUEUE_NAME"
    | "WORKER_TASKS_CRAWL_QUEUE_NAME"
    | "WORKER_TASKS_CRAWL_SERVICE_URL"
    | "WORKER_TASKS_INVOKER_SERVICE_ACCOUNT"
    | "WORKER_TASK_AUTH_TOKEN"
    | "WORKER_AMQP_URL"
    | "WORKER_AMQP_QUEUE_NAME"
    | "WORKER_AMQP_CRAWL_QUEUE_NAME"
    | "WORKER_AMQP_DLQ_NAME"
    | "WORKER_AMQP_CRAWL_DLQ_NAME"
  >,
  logger: AppLogger,
): WebsiteCrawlJobDispatcherPort =>
  env.WORKER_DISPATCH_DRIVER === "cloud-tasks"
    ? new CloudTasksWebsiteCrawlJobDispatcher({
        projectId: env.GOOGLE_CLOUD_PROJECT!,
        location: env.WORKER_TASKS_QUEUE_LOCATION!,
        queueName: env.WORKER_TASKS_CRAWL_QUEUE_NAME ?? env.WORKER_TASKS_QUEUE_NAME!,
        workerServiceUrl: env.WORKER_TASKS_CRAWL_SERVICE_URL!,
        invokerServiceAccountEmail: env.WORKER_TASKS_INVOKER_SERVICE_ACCOUNT!,
        workerTaskAuthToken: env.WORKER_TASK_AUTH_TOKEN!,
        logger,
      })
    : env.WORKER_DISPATCH_DRIVER === "amqp"
      ? new AmqpWebsiteCrawlJobDispatcher({
          amqpUrl: env.WORKER_AMQP_URL!,
          queueName: env.WORKER_AMQP_CRAWL_QUEUE_NAME ?? env.WORKER_AMQP_QUEUE_NAME!,
          deadLetterQueueName: env.WORKER_AMQP_CRAWL_DLQ_NAME ?? env.WORKER_AMQP_DLQ_NAME,
          logger,
        })
      : new NoopWebsiteCrawlJobDispatcher();

export const createDefaultWebsiteCrawlJobConsumer = (
  env: Pick<Env,
    | "WORKER_DISPATCH_DRIVER"
    | "WORKER_AMQP_URL"
    | "WORKER_AMQP_CRAWL_QUEUE_NAME"
    | "WORKER_AMQP_QUEUE_NAME"
    | "WORKER_AMQP_CRAWL_DLQ_NAME"
    | "WORKER_AMQP_DLQ_NAME"
  >,
  logger: AppLogger,
  worker: { runJobById(jobId: string): Promise<"processed" | "noop" | "busy"> },
): JobConsumerPort | undefined =>
  env.WORKER_DISPATCH_DRIVER === "amqp"
    ? new AmqpWebsiteCrawlJobConsumer({
        amqpUrl: env.WORKER_AMQP_URL!,
        queueName: env.WORKER_AMQP_CRAWL_QUEUE_NAME ?? env.WORKER_AMQP_QUEUE_NAME!,
        deadLetterQueueName: env.WORKER_AMQP_CRAWL_DLQ_NAME ?? env.WORKER_AMQP_DLQ_NAME,
        logger,
        worker,
      })
    : undefined;

export const createDefaultChunkingStrategyRegistry = (
  clusteringEmbeddings: ClusteringEmbeddingPort,
  chunkingProvider: TextChunkingProviderPort = new ChonkieChunkingProvider(clusteringEmbeddings),
): ChunkingStrategyRegistry =>
  new ChunkingStrategyRegistry([
    new FixedWindowChunkingStrategy(),
    new StructuredSemanticChunkingStrategy(chunkingProvider),
    new RecursiveTextChunkingStrategy(chunkingProvider),
  ]);
