import { ActionRequestRepository } from "../../../db/repositories/actionRequestRepository.js";
import { EarlierActionResultRepository } from "../../../db/repositories/earlierActionResultRepository.js";
import { createActionOutboxQueueStateReporter } from "./chatActionOutboxTelemetry.js";
import { ContextVariableRepository } from "../../../db/repositories/contextVariableRepository.js";
import { RoutineDefinitionRepository } from "../../../db/repositories/routineDefinitionRepository.js";
import { RoutineStateRepository } from "../../../db/repositories/routineStateRepository.js";
import { DirectiveStateRepository } from "../../../db/repositories/directiveStateRepository.js";
import { ConversationSummaryRepository } from "../../../db/repositories/conversationSummaryRepository.js";
import {
  ConversationSummaryService,
  ModelConversationSummaryGenerator,
  ModelConversationEarlyTitleGenerator,
  conversationSummaryRefreshHandler,
} from "../../../modules/chat/composition.js";
import { BackgroundJobRuntime, type BackgroundJobQueue } from "../../../shared/background-jobs/index.js";
import type { WorkspaceEventDeliveryWake } from "../../../shared/domain/workspaceEventSubscriptions.js";
import { PeriodicTaskRunner } from "../../composition/periodicTaskRunner.js";
import { bindConsentMessageWithholding } from "../../composition/consentWithdrawal.js";
import { PendingDecisionRepository } from "../../../db/repositories/pendingDecisionRepository.js";
import { ApprovalResumeEffectJournalRepository } from "../../../db/repositories/approvalResumeEffectJournalRepository.js";
import { ClarificationStateRepository } from "../../../db/repositories/clarificationStateRepository.js";
import { createConversationEngine } from "@radioso/conversation-engine";
import type { WorkspaceInvalidationPublisher } from "@radioso/workspace-invalidation-contract";
import type { TeammateLabelReaderPort } from "../../../modules/auth/contracts/index.js";
import type {
  ConversationActivityRecorder,
  ConversationActivityTimelineReader,
} from "../../../modules/conversationActivity/contracts/index.js";
import { AuditEventRepository } from "../../../db/repositories/auditEventRepository.js";
import { BootstrapGreetingCacheRepository } from "../../../db/repositories/bootstrapGreetingCacheRepository.js";
import { ConversationRepository } from "../../../db/repositories/conversationRepository.js";
import { AgentRevisionRuntimeRepository } from "../../../db/repositories/agentRevisionRuntimeRepository.js";
import { ConversationOwnershipRepository } from "../../../db/repositories/conversationOwnershipRepository.js";
import { HistoryItemsRepository } from "../../../db/repositories/historyItemsRepository.js";
import { MessageRepository } from "../../../db/repositories/messageRepository.js";
import { AnswerCoverageRepository } from "../../../db/repositories/answerCoverageRepository.js";
import { AnswerCoverageHeadRecorder } from "../../../modules/chat/services/answerCoverageHeadRecorder.js";
import { AnswerCoverageShadowAssessor } from "../../../modules/chat/services/answerCoverageShadowAssessor.js";
import { WorkspaceRepository } from "../../../db/repositories/workspaceRepository.js";
import { LlmResponseLanguageDetector } from "../../../shared/services/responseLanguageDetector.js";
import { LlmHandoffWaitingMessageGenerator } from "../../../shared/services/handoffWaitingMessageGenerator.js";
import { PostgresAssistantTurnPersistence } from "../../../modules/chat/infra/postgresAssistantTurnPersistence.js";
import { ContactRequestRecordingOutbox } from "../../../modules/chat/infra/contactRequestRecordingOutbox.js";
import { workspaceEventRecorder } from "../../composition/workspaceEventLog.js";
import { createRoutineValueSaves } from "../../composition/routineValueSaves.js";
import { conversationAttributeService, conversationReadSources } from "../../composition/conversationReadSources.js";
import { AccountAccessService } from "../../../modules/account/public.js";
import { AgentRevisionRuntimeResolver, AgentService } from "../../../modules/agents/public.js";
import { VisitorRepository, VisitorResolver } from "../../../modules/visitors/composition.js";
import { AuditService } from "../../../modules/audit/composition.js";
import { ApprovalDecisionService } from "../../../modules/approvals/public.js";
import {
  ActionHandlerRegistry,
  createActionDispatchJobHandler,
  DrainTriggeringActionOutbox,
  AssistantChatService,
  ItemSelectionTurns,
  AssistantHistoryService,
  AnswerPresentationService,
  ChatActionSuggestionRegistry,
  ChatActionSuggestionService,
  ChatBootstrapService,
  ChatHistoryService,
  ConversationTestExecutionSeedSource,
  RevisionGreetingStarterPromptReader,
  ChatService,
  ChatTurnAssemblyFactory,
  type PublicConversationEventBus,
  ChainedPublicChatActionAdvertiser,
  buildChatTurnRuntime,
  createRouteScopedDirectiveSteering,
  createSkillOutcomeCapabilityProvider,
  LlmTurnRouter,
  LlmConversationTurnInterpreter,
  ModelTurnInterpretationGateway,
  ModelTurnRouterGateway,
  NoopAnswerFeedbackHistoryProvider,
  NoopPublicChatActionAdvertiser,
  NoopContactHistoryProvider,
  RetrievalTurnController,
  DefaultClarifier,
  SkillRetrievalTurnDispatch,
  WorkbenchReplayRunner,
  TurnPlanCoordinator,
  TurnPlanService,
  CONTACT_SEND_ACTION_TYPE,
  type PreparedSession,
} from "../../../modules/chat/composition.js";
import { type ApplicationComposition } from "../../composition/index.js";
import { createDefaultActionDrainDispatcher } from "../../composition/defaultComposition.js";
import {
  ModelSenseLabelGateway,
  PostgresSenseEmbeddingReader,
  RetrievalAnswerService,
  SenseGroupingService,
  type RetrievalSensePolicy,
  type RetrievalPipelinePort,
} from "../../../modules/retrieval/composition.js";
import type { ClusteringEmbeddingPort } from "../../../modules/embeddingProfiles/contracts/embeddingConsumers.js";
import { loadPromptTemplate } from "../../../shared/infra/prompts/promptLoader.js";
import type { AbuseControlService } from "../../../modules/security/services/abuseControlService.js";
import { CustomerEmailConnectionRepository } from "../../../db/repositories/customerEmailConnectionRepository.js";
import { EmailSkillDefinitionRepository } from "../../../db/repositories/emailSkillDefinitionRepository.js";
import { EmailSkillActivityRepository } from "../../../db/repositories/emailSkillActivityRepository.js";
import { WebhookSkillDefinitionRepository } from "../../../db/repositories/webhookSkillDefinitionRepository.js";
import { OauthConnectionRepository } from "../../../db/repositories/oauthConnectionRepository.js";
import { FetchWebhookHttpClient, type WebhookDestinationRuntimePort } from "../../../modules/webhooks/public.js";
import type { ApiConnectionService } from "../../../modules/apiRequestSkills/public.js";
import { registerApiRequestSkillExecutor } from "./apiRequestSkills.js";
import { fetchPublicUrl } from "../../../shared/infra/http/publicUrlFetch.js";
import type { LlmCapabilityResolver } from "../../../shared/infra/llm/capabilityResolver.js";
import { IngestionSettingsService } from "../../../modules/settings/composition.js";
import { retrievalAnswerSkillDefinition } from "../../../modules/skills/public.js";
import { RETRIEVAL_ANSWER_ADAPTER, RetrievalAnswerSkillExecutor, type AgentRetrievalScopePort, type RetrievalDefaultsProvider, type SkillSettingsResolver, type WorkspaceTimeZoneReader } from "../../../modules/retrieval/public.js";
import {
  EXTERNAL_SKILLS_ADAPTER,
  McpSkillExecutor,
} from "../../../modules/externalSkills/executor/mcpSkillExecutor.js";
import { buildExternalSkillsDeps } from "../../../modules/externalSkills/composition.js";
import {
  CUSTOMER_EMAIL_SKILLS_ADAPTER,
  CustomerEmailDeliveryService,
  EmailSkillExecutor,
  MockCustomerEmailProviderAdapter,
  StaticCustomerEmailProviderRegistry,
  customerEmailOauthProviderIds,
} from "../../../modules/customerEmail/public.js";
import { WEBHOOK_SKILLS_ADAPTER, WebhookSkillExecutor } from "../../../modules/webhookSkills/public.js";
import {
  SLACK_SKILLS_ADAPTER,
  SlackEscalationExecutor,
  SlackSkillDefinitionRepository,
} from "../../../modules/slackSkills/public.js";
import { NotifyExecutor, NOTIFY_SKILLS_ADAPTER } from "../../../modules/notify/notifyExecutor.js";
import { createRoutineConsentTelemetry, createRoutineRunCloseTelemetry, type RoutineTriggerEmbeddingService } from "../../../modules/routines/public.js";
import type { FacetExtractionJobStore } from "../../../modules/facets/contracts.js";
import { ProductAnalyticsService } from "../../../shared/analytics/productAnalyticsService.js";
import type { ErrorReporter } from "../../../shared/errors/errorReporter.js";
import { Database } from "../../../shared/infra/database.js";
import { LlmProviderRegistry } from "../../../shared/infra/llm/providerRegistry.js";
import {
  ContextualDirectiveMatchGatewayFactory,
  ContextualTurnPlanGatewayFactory,
} from "../../../shared/infra/llm/contextualGateways.js";
import { TextGenerationClientCache } from "../../../shared/infra/llm/textClientFactory.js";
import { ModelCallGovernor, turnCallAdmissionLimits } from "../../../shared/infra/llm/modelCallGovernance.js";
import { LLM_DEFAULTS } from "../../../shared/domain/behaviorConfig.js";
import { AgentSkillRepository } from "../../../modules/agentSkills/public.js";
import { ContextVariableResolverService } from "../../../modules/context-variables/public.js";
import { SkillBackedContextResolver } from "../../composition/builtIn/contextResolverModule.js";
import { createAgentSkillTurnSkillProvider } from "../../composition/builtIn/agentSkillTurnSkillProvider.js";
import { type AppLogger } from "../../../shared/observability/logger.js";
import { TelemetryService } from "../../../shared/observability/telemetry/telemetryService.js";
import { composeRoutineTurnProvider } from "../../composition/routineTurnProvider.js";
import { buildConversationScopedSkillLookups, buildConversationSkills } from "../../composition/conversationSkills.js";
import { ExternalSkillDefinitionRepository } from "../../../db/repositories/externalSkillDefinitionRepository.js";
import { ChatAnswerSupport, recordClarificationDecision } from "../../../modules/chat/composition.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";
import { allowsHttpLoopbackWebhooks, connectorEncryptionKeys, type Env } from "../../config/env.js";
import { buildInfrastructure } from "./infra.js";
import { LinkGuardedChatGateway } from "../../../modules/chat/services/linkGuardedChatGateway.js";
import { RoutineChatModelGateway } from "../../../modules/chat/services/routines/routineChatModelGateway.js";
import { DocumentImageRepository } from "../../../modules/documents/composition.js";
import { createReplyBlocksComposition } from "../../composition/replyBlocks.js";
import { composeReplyImageLookup, wireToolImages } from "../../composition/toolImages.js";
import type { DocumentStorageLocator, DocumentStoragePort } from "../../../modules/documents/contracts/storage.js";
import { createConversationTurnCoordination } from "../../composition/conversationTurnCoordination.js";
import type { PostgresNotificationListener } from "../../../shared/infra/postgresNotificationListener.js";

export const buildChatServices = (input: {
  abuseControlService: AbuseControlService;
  accountAccessService: AccountAccessService;
  agentService: AgentService;
  agentSkillRepository: AgentSkillRepository;
  auditEventRepository: AuditEventRepository;
  auditService: AuditService;
  bootstrapGreetingCacheRepository: BootstrapGreetingCacheRepository;
  /** Where a turn hands work to the worker: the conversation summary refresh rides here. */
  backgroundJobs: BackgroundJobQueue;
  /** Wakes event subscription delivery after a turn that recorded events commits. */
  workspaceEventDelivery: WorkspaceEventDeliveryWake;
  composition: ApplicationComposition;
  /** Records the activity of a handoff a turn requests and an approval decided; reads a conversation's timeline. */
  conversationActivity: { recorder: ConversationActivityRecorder; reads: ConversationActivityTimelineReader };
  conversationOwnershipRepository: ConversationOwnershipRepository;
  conversationRepository: ConversationRepository;
  clusteringEmbeddings: ClusteringEmbeddingPort;
  database: Database;
  /** Where the pictures a reply's cards show from a skill's result are copied. */
  documentStorage: DocumentStoragePort & DocumentStorageLocator;
  env: Env;
  historyItemsRepository: HistoryItemsRepository;
  llmRegistry: LlmProviderRegistry;
  llmCapabilityResolver: LlmCapabilityResolver;
  logger: AppLogger;
  messageRepository: MessageRepository;
  /** Optional: when wired, an eligible visitor message enqueues a facet extraction job (spec 956). */
  facetExtractionJobs?: Pick<FacetExtractionJobStore, "enqueue">;
  metricsRegistry?: MetricsRegistry | null;
  /** The process's shared LISTEN session; turn coordination hears other instances' turns on it. */
  notificationListener: Pick<PostgresNotificationListener, "subscribe">;
  telemetryService: TelemetryService;
  webhookDestinations: WebhookDestinationRuntimePort;
  apiConnections: ApiConnectionService;
  productAnalyticsService: ProductAnalyticsService;
  routineDefinitionRepository: RoutineDefinitionRepository;
  customerEmailConnectionRepository: CustomerEmailConnectionRepository;
  emailSkillDefinitionRepository: EmailSkillDefinitionRepository;
  emailSkillActivityRepository: EmailSkillActivityRepository;
  webhookSkillDefinitionRepository: WebhookSkillDefinitionRepository;
  slackSkillDefinitionRepository: SlackSkillDefinitionRepository;
  mailService: ReturnType<typeof buildInfrastructure>["mailService"];
  publicConversationEventBus: PublicConversationEventBus;
  usageEventRecorder: ReturnType<typeof buildInfrastructure>["usageEventRecorder"];
  retrievalPipeline: RetrievalPipelinePort;
  retrievalDefaultsProvider: RetrievalDefaultsProvider;
  skillSettingsResolver?: SkillSettingsResolver;
  agentRetrievalScope?: AgentRetrievalScopePort;
  usageLimitPolicy: ReturnType<typeof buildInfrastructure>["usageLimitPolicy"];
  workspaceRepository: WorkspaceRepository;
  workspaceTimeZones: WorkspaceTimeZoneReader;
  assertPublicWebsiteUrl: (url: string) => Promise<void>;
  errorReporter: ErrorReporter;
  ingestionSettingsService: IngestionSettingsService;
  routineTriggerEmbeddingService: RoutineTriggerEmbeddingService;
  workspaceInvalidationPublisher: WorkspaceInvalidationPublisher;
  teammateLabels: TeammateLabelReaderPort;
  assistantChat?: ConstructorParameters<typeof AssistantChatService>[2];
}) => {
  const chatGateway = new LinkGuardedChatGateway(input.llmRegistry.createChatGateway(input.usageEventRecorder), "visitor_reply", input.metricsRegistry);
  // Retrieval-sense clarification is answer-first: once a candidate set survives
  // floor/suppression/clear-margin/loop-guard/priority checks, a no-clear-winner case
  // soft-picks the strongest sense and offers alternatives instead of blocking. The
  // small askMargin reserves a *blocking* question only for genuine ties — senses whose
  // confidences are within this gap are statistically indistinguishable, so leading
  // with an arbitrary pick (even with an offer) would be worse than asking. Bands:
  // gap >= margin (0.15) -> silent auto-pick; askMargin <= gap < margin -> answer + offer;
  // gap < askMargin -> ask. Kept deliberately tight: near-but-distinguishable senses
  // (e.g. a ~0.02 confidence gap) should answer-first and offer the alternative rather
  // than interrupt with a blocking clarifying question, which reads as a non-answer.
  const retrievalSenseAnswerFirstAskMargin = 0.01;
  const retrievalSensePolicy: RetrievalSensePolicy = {
    minGroupShare: 0.3,
    // Euclidean centroid distance over chunk embeddings; conservatively filters near-duplicate groups.
    separationThreshold: 0.4,
    maxOptions: 4,
    // Cosine similarity to the query; a smaller lead is a near-tie that fusion order can flip.
    closestMatchLead: 0.05,
  };
  const directiveMatchGatewayFactory = input.composition.directiveMatchGatewayFactory ??
    new ContextualDirectiveMatchGatewayFactory(
      {
        resolver: input.llmCapabilityResolver,
        clientCache: new TextGenerationClientCache(),
      },
      input.usageEventRecorder,
    );
  // The quick-reply lane's rollback lever: off, the planner prompt carries no quick-reply
  // wording and every direct turn is composed, as before the lane existed.
  const quickReplyLaneEnabled = input.env.CHAT_QUICK_REPLY_LANE !== "off";
  const turnPlanCoordinator = new TurnPlanCoordinator(
    new TurnPlanService(
      new ContextualTurnPlanGatewayFactory(
        { resolver: input.llmCapabilityResolver, clientCache: new TextGenerationClientCache() },
        input.usageEventRecorder,
        input.metricsRegistry,
      ),
    ),
    input.logger, input.metricsRegistry, { quickReplyLaneEnabled },
  );
  const answerPresentationService = new AnswerPresentationService(input.metricsRegistry);
  const answerPresentation = {
    normalize: answerPresentationService.normalize.bind(answerPresentationService),
    present: answerPresentationService.present.bind(answerPresentationService),
  };
  const abuseControlService = input.abuseControlService;
  // Conversation-action outbox drain push (contact-outbox fix): every current
  // producer of `routine_action_requests` rows requests a drain once its enqueue is
  // durable. Cloud Tasks under WORKER_DISPATCH_DRIVER=cloud-tasks + a configured
  // queue name; otherwise a no-op, so local dev and any not-yet-provisioned prod
  // deploy keep relying on the interval-loop poller / recovery sweep unchanged.
  const actionDrainDispatcher = createDefaultActionDrainDispatcher(input.env, input.logger);
  const publicChatActionAdvertiserContext = {
    database: input.database,
    chatGateway,
    logger: input.logger,
    conversationRepository: input.conversationRepository,
    messageRepository: input.messageRepository,
    workspaceContactInfoRepository: {
      async findById(workspaceId: string) {
        const workspace = await input.workspaceRepository.findById(workspaceId);
        return workspace
          ? {
              id: workspace.id,
              name: workspace.name,
              publicRouteKey: workspace.publicRouteKey,
            }
          : null;
      },
    },
    auditService: input.auditService,
    abuseControlService,
    mailService: input.mailService,
    dashboardBaseUrl: input.env.APP_BASE_URL ?? null,
    assertPublicWebsiteUrl: input.assertPublicWebsiteUrl,
    skillExecutorRegistry: input.composition.skillExecutorRegistry,
    agentService: input.agentService,
  };
  // A conversation's skills are its release's: every executor reads the skill row from the set the
  // invocation carries, falling back to the live row only for a dispatch that carries none.
  const conversationSkills = buildConversationSkills(input.database.kysely, input.metricsRegistry);
  const conversationScopedSkills = buildConversationScopedSkillLookups(conversationSkills, {
    externalSkills: new ExternalSkillDefinitionRepository(input.database.kysely),
    webhookSkills: input.webhookSkillDefinitionRepository,
    emailSkills: input.emailSkillDefinitionRepository,
    slackSkills: input.slackSkillDefinitionRepository,
    agentSkills: new AgentSkillRepository(input.database.kysely),
  });
  // Register the retrieval adapter once; it serves both answer and context
  // retrieval skills. Guarded so repeated dependency builds (tests) do not double-register.
  if (!input.composition.skillExecutorRegistry.resolve({ kind: "internal", adapter: RETRIEVAL_ANSWER_ADAPTER })) {
    input.composition.skillExecutorRegistry.register({
      kind: "internal",
      adapter: RETRIEVAL_ANSWER_ADAPTER,
      executor: new RetrievalAnswerSkillExecutor(input.retrievalPipeline),
    });
  }
  // The pictures a reply's cards show from a skill's result: recorded with the reply, copied by a
  // job or on demand, and served at the reply image route.
  const toolImages = wireToolImages({
    database: input.database,
    storage: input.documentStorage,
    jobs: input.backgroundJobs,
    metrics: input.metricsRegistry,
    logger: input.logger,
  });
  // Register the external-skills (MCP) executor here, where the database + encryption
  // key are available (spec 087). Guarded for repeated dependency builds; skipped when
  // no encryption key is configured, since stored credentials cannot be decrypted then
  // (routine skill steps then degrade to a failed outcome rather than crashing).
  const encryptionKeys = connectorEncryptionKeys(input.env);
  if (
    encryptionKeys &&
    !input.composition.skillExecutorRegistry.resolve({ kind: "internal", adapter: EXTERNAL_SKILLS_ADAPTER })
  ) {
    input.composition.skillExecutorRegistry.register({
      kind: "internal",
      adapter: EXTERNAL_SKILLS_ADAPTER,
      executor: new McpSkillExecutor({
        ...buildExternalSkillsDeps(input.database, encryptionKeys, input.assertPublicWebsiteUrl, {
          fetchImpl: fetchPublicUrl,
          logger: input.logger,
          transportFetchImpl: fetchPublicUrl,
          callTimeoutMs: input.env.EXTERNAL_MCP_TOOL_CALL_TIMEOUT_MS,
        }),
        skills: conversationScopedSkills.externalMcp,
      }),
    });
  }
  if (
    encryptionKeys &&
    !input.composition.skillExecutorRegistry.resolve({ kind: "internal", adapter: CUSTOMER_EMAIL_SKILLS_ADAPTER })
  ) {
    const oauthConnectionRepository = new OauthConnectionRepository(input.database.kysely);
    // No real Gmail/Microsoft Graph adapter is wired yet (spec 089 follow-up): the
    // mock provider accepts every draft/send and returns a placeholder message id, so
    // `drafted`/`sent` outcomes do NOT mean a message was delivered. Warn loudly so
    // operators do not trust activity receipts as proof of delivery.
    input.logger.warn(
      { event: "customer_email", provider: "mock" },
      "Customer email skills are using the MOCK provider; no real email is delivered and drafted/sent outcomes are simulated",
    );
    const customerEmailProviderRegistry = new StaticCustomerEmailProviderRegistry(
      customerEmailOauthProviderIds.map((provider) => new MockCustomerEmailProviderAdapter(provider)),
    );
    input.composition.skillExecutorRegistry.register({
      kind: "internal",
      adapter: CUSTOMER_EMAIL_SKILLS_ADAPTER,
      executor: new EmailSkillExecutor({
        skills: conversationScopedSkills.customerEmail,
        delivery: new CustomerEmailDeliveryService({
          connections: input.customerEmailConnectionRepository,
          oauthCredentials: {
            findCredentialById: (workspaceId, id) => oauthConnectionRepository.findById(workspaceId, id),
          },
          oauthTokenRepository: oauthConnectionRepository,
          providers: customerEmailProviderRegistry,
          encryptionKey: encryptionKeys,
          assertPublicUrl: input.assertPublicWebsiteUrl,
          fetchImpl: fetchPublicUrl,
          logger: input.logger,
        }),
        activity: input.emailSkillActivityRepository,
      }),
    });
  }
  if (!input.composition.skillExecutorRegistry.resolve({ kind: "internal", adapter: WEBHOOK_SKILLS_ADAPTER })) {
    input.composition.skillExecutorRegistry.register({
      kind: "internal",
      adapter: WEBHOOK_SKILLS_ADAPTER,
      executor: new WebhookSkillExecutor({
        skills: conversationScopedSkills.webhook,
        destinations: input.webhookDestinations,
        httpClient: new FetchWebhookHttpClient(input.assertPublicWebsiteUrl, {
          allowHttpLoopback: allowsHttpLoopbackWebhooks(input.env),
          fetchImpl: fetchPublicUrl,
        }),
        logger: input.logger,
      }),
    });
  }
  registerApiRequestSkillExecutor(input.composition.skillExecutorRegistry, conversationScopedSkills.apiRequest, input);
  if (!input.composition.skillExecutorRegistry.resolve({ kind: "internal", adapter: SLACK_SKILLS_ADAPTER })) {
    input.composition.skillExecutorRegistry.register({
      kind: "internal",
      adapter: SLACK_SKILLS_ADAPTER,
      executor: new SlackEscalationExecutor({
        skills: conversationScopedSkills.slack,
        outbox: new DrainTriggeringActionOutbox(
          new ActionRequestRepository(input.database.kysely),
          actionDrainDispatcher,
          input.logger,
        ),
      }),
    });
  }
  if (!input.composition.skillExecutorRegistry.resolve({ kind: "internal", adapter: NOTIFY_SKILLS_ADAPTER })) {
    input.composition.skillExecutorRegistry.register({
      kind: "internal",
      adapter: NOTIFY_SKILLS_ADAPTER,
      executor: new NotifyExecutor({
        skills: conversationScopedSkills.notify,
        outbox: new DrainTriggeringActionOutbox(
          new ContactRequestRecordingOutbox(input.database.kysely, workspaceEventRecorder),
          actionDrainDispatcher,
          input.logger,
        ),
      }),
    });
  }
  const publicChatActionAdvertisers = input.composition.publicChatActionAdvertiserRegistrations.map((registration) =>
    typeof registration === "function" ? registration(publicChatActionAdvertiserContext) : registration,
  );
  const publicChatActionAdvertiser = publicChatActionAdvertisers.length === 0
    ? new NoopPublicChatActionAdvertiser()
    : publicChatActionAdvertisers.length === 1
      ? publicChatActionAdvertisers[0]
      : new ChainedPublicChatActionAdvertiser(publicChatActionAdvertisers);
  const contactHistoryProvider = !input.composition.contactHistoryProviderRegistration
    ? new NoopContactHistoryProvider()
    : typeof input.composition.contactHistoryProviderRegistration === "function"
      ? input.composition.contactHistoryProviderRegistration({
          database: input.database,
          logger: input.logger,
        })
      : input.composition.contactHistoryProviderRegistration;
  const answerFeedbackHistoryProvider = !input.composition.answerFeedbackHistoryProviderRegistration
    ? new NoopAnswerFeedbackHistoryProvider()
    : typeof input.composition.answerFeedbackHistoryProviderRegistration === "function"
      ? input.composition.answerFeedbackHistoryProviderRegistration({
          database: input.database.kysely,
          logger: input.logger,
          workspaceInvalidationPublisher: input.workspaceInvalidationPublisher,
        })
      : input.composition.answerFeedbackHistoryProviderRegistration;
  const resolvedChatActionSuggestionProviders = input.composition.chatActionSuggestionProviders.map(
    (registration) =>
      typeof registration === "function"
        ? registration({
            database: input.database,
            chatGateway,
            logger: input.logger,
            auditService: input.auditService,
          })
        : registration,
  );
  const chatActionSuggestionService = new ChatActionSuggestionService(
    new ChatActionSuggestionRegistry(resolvedChatActionSuggestionProviders),
    {
      onError: (providerName, error) => {
        input.logger.error({ providerName, err: error }, "Chat action suggestion provider failed");
      },
    },
  );
  const fallbackReplyComposer = input.llmRegistry.createFallbackReplyComposer(
    input.usageEventRecorder,
  );
  const documentImages = new DocumentImageRepository(input.database.kysely);
  const replyBlocks = createReplyBlocksComposition({
    env: input.env, evidenceImages: documentImages, metrics: input.metricsRegistry, logger: input.logger,
  });
  // Composition assembles the chat turn runtime once and injects it, so the host does not inline composer wiring.
  const chatTurnRuntime = buildChatTurnRuntime({
    chatGateway,
    fallbackReplyComposer,
    chatActionSuggestionService,
    skillOutcomeCapabilities: createSkillOutcomeCapabilityProvider(input.composition.skillCatalogRegistry),
    metrics: input.metricsRegistry,
    logger: input.logger,
    quickReplyLaneEnabled,
    replyBlocks: replyBlocks.turnFactory,
    skillResultReplyBlocks: replyBlocks.skillResults,
    withholdCheck: input.composition.directiveWithholdCheck,
    earlierActionResults: new EarlierActionResultRepository(input.database.kysely),
  });
  // Behavioral steering comes from application composition. Chat and direct
  // retrieval answer surfaces share this port so extracted answer directives
  // stay consistent across `/assistant/chat`, `/retrieval/answer`, and MCP.
  const directiveSteering = createRouteScopedDirectiveSteering({
    capabilityPolicy: input.composition.capabilityPolicy,
    registrations: input.composition.directiveRegistrations,
    matcher: input.composition.directiveMatcher,
    directiveMatchGatewayFactory,
    logger: input.logger,
  });
  // Async conversation actions (spec 070). A routine action step enqueues an intent to the
  // outbox during the turn (`actionOutbox`); the worker drains it through the generic
  // background-job runtime (#1509), routed to a registered handler by `createActionDispatchJobHandler`.
  // The store and the enqueue share one repository, so the same table backs both.
  const actionOutbox = new ActionRequestRepository(input.database.kysely);
  // The fallback (non-transactional) enqueue path — see `ChatTurnLifecycle`'s
  // `assistantTurnPersistence`-absent branch — also requests a drain once durable.
  const pushingActionOutbox = new DrainTriggeringActionOutbox(actionOutbox, actionDrainDispatcher, input.logger);
  // Commits each turn, and keeps the heard part of a reply cut off mid-stream, transactionally.
  const assistantTurnPersistence = new PostgresAssistantTurnPersistence(
    input.database.kysely,
    input.conversationActivity.recorder,
    workspaceEventRecorder,
    undefined,
    input.conversationOwnershipRepository,
    actionDrainDispatcher,
    input.logger,
    input.backgroundJobs,
    createRoutineConsentTelemetry({ logger: input.logger, metricsRegistry: input.metricsRegistry ?? null }),
    // A turn that raced a consent withdrawal withholds what it wrote, as the withdrawal would have.
    bindConsentMessageWithholding,
    toolImages.rows,
    input.workspaceEventDelivery,
    createRoutineValueSaves({ db: input.database.kysely, delivery: input.workspaceEventDelivery, metrics: input.metricsRegistry ?? null }),
    createRoutineRunCloseTelemetry(input.metricsRegistry ?? null),
  );
  const actionHandlerRegistry = new ActionHandlerRegistry(
    input.composition.actionHandlerRegistrations.map((registration) => ({
      type: registration.type,
      handler:
        typeof registration.handler === "function"
          ? registration.handler({
              database: input.database,
              env: input.env,
              credentialKeys: encryptionKeys,
              logger: input.logger,
              auditService: input.auditService,
              telemetryService: input.telemetryService,
              webhookDestinations: input.webhookDestinations,
              mailService: input.mailService,
              usageLimitPolicy: input.usageLimitPolicy,
              assertPublicWebsiteUrl: input.assertPublicWebsiteUrl,
              errorReporter: input.errorReporter,
              metrics: input.metricsRegistry ?? null,
              publisher: input.workspaceInvalidationPublisher,
              llmRegistry: input.llmRegistry,
              usageEventRecorder: input.usageEventRecorder,
            })
          : registration.handler,
    })),
  );
  const actionDispatchJobRuntime = new BackgroundJobRuntime({
    store: actionOutbox,
    handlers: [
      createActionDispatchJobHandler(actionHandlerRegistry, {
        onPersistedOutcome: ({ request }) => {
          if (request.type === CONTACT_SEND_ACTION_TYPE && request.workspaceId) {
            input.workspaceInvalidationPublisher.enqueue(
              request.workspaceId,
              ["conversation.contact_delivery_changed"],
            );
          }
        },
        logger: input.logger,
      }),
    ],
    wake: actionDrainDispatcher,
    logger: input.logger,
    metrics: input.metricsRegistry,
    errorReporter: input.errorReporter,
  });
  const reportActionOutboxQueueState = createActionOutboxQueueStateReporter(actionOutbox, input.telemetryService, input.logger);
  // Reported on its own interval in the poll worker, not tied to a drain: unlike an
  // edge-triggered log, a permanently stuck backlog never produces another claim to report on,
  // so a stale gauge would hide it.
  const actionOutboxQueueDepthReporter = new PeriodicTaskRunner({
    id: "action-outbox-queue-depth",
    intervalMs: 5_000,
    logger: input.logger,
    run: reportActionOutboxQueueState,
  });
  // Approval resumes hold a main-pool connection for their decision transaction while an
  // external skill is journaled. A separate, bounded pool prevents a max-one main pool (or
  // saturated main pool) from self-deadlocking on that autonomous write.
  const approvalResumeEffectJournalDatabase = new Database(input.env.DATABASE_URL, {
    poolMax: 2,
    idleTimeoutMs: input.env.DB_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMs: input.env.DB_POOL_CONNECTION_TIMEOUT_MS,
    statementTimeoutMs: input.env.DB_STATEMENT_TIMEOUT_MS,
    queryTimeoutMs: input.env.DB_QUERY_TIMEOUT_MS,
    applicationName: `radioso-${input.env.NODE_ENV}-approval-effect-journal`,
    logger: input.logger,
  });
  const approvalResumeEffectJournal = new ApprovalResumeEffectJournalRepository(approvalResumeEffectJournalDatabase.kysely);
  // Routine machinery (spec 070 / #520): the published routine source and the routines module's turn provider.
  const routineProvider = composeRoutineTurnProvider({
    agentSkillRepository: input.agentSkillRepository,
    composition: input.composition,
    db: input.database.kysely,
    clusteringEmbeddings: input.clusteringEmbeddings,
    embeddingModelForWorkspace: async (workspaceId) =>
      (await input.ingestionSettingsService.getForWorkspace(workspaceId)).embeddingModel,
    logger: input.logger,
    metricsRegistry: input.metricsRegistry,
    routineDefinitionRepository: input.routineDefinitionRepository,
    routineTriggerEmbeddingService: input.routineTriggerEmbeddingService,
    approvalResumeEffectJournal,
  });
  const retrievalTurn = new RetrievalTurnController(
    input.retrievalPipeline,
    new SkillRetrievalTurnDispatch(
      input.composition.skillExecutorRegistry,
      retrievalAnswerSkillDefinition,
      input.composition.capabilityPolicy,
    ),
  );
  const conversationEngine = createConversationEngine();
  const clarificationStore = new ClarificationStateRepository(input.database.kysely);
  const retrievalSenseDetector = new SenseGroupingService({
    policy: retrievalSensePolicy,
    embeddingReader: new PostgresSenseEmbeddingReader(input.database.kysely),
    labelGateway: new ModelSenseLabelGateway(
      input.llmRegistry.createChatInferencePipeline(input.usageEventRecorder),
      loadPromptTemplate("chat/clarification-sense-labels.md"),
    ),
  });
  const chatAnswerSupport = new ChatAnswerSupport();
  // The router is a lightweight classifier: run it on the cheap rewrite-tier
  // inference at minimal effort (CHAT_BEHAVIOR.intentRouting), not the heavier
  // chat answer model/effort. Shared by live turns and workbench replay so a
  // replayed turn takes the same route.
  const turnRouter = new LlmTurnRouter(
    new ModelTurnRouterGateway(input.llmRegistry.createRewriteInferencePipeline(input.usageEventRecorder)),
  );
  const turnInterpreter = new LlmConversationTurnInterpreter(
    new ModelTurnInterpretationGateway(input.llmRegistry.createRewriteInferencePipeline(input.usageEventRecorder)),
    input.retrievalDefaultsProvider,
    input.skillSettingsResolver,
  );
  const responseLanguageDetector = new LlmResponseLanguageDetector(
    input.llmRegistry.createRewriteInferencePipeline(input.usageEventRecorder),
  );
  const handoffWaitingMessageGenerator = new LlmHandoffWaitingMessageGenerator(
    input.llmRegistry.createRewriteInferencePipeline(input.usageEventRecorder),
  );
  const routineStateRepository = new RoutineStateRepository(input.database.kysely);
  const directiveStateRepository = new DirectiveStateRepository(input.database.kysely);
  const conversationSummaryRepository = new ConversationSummaryRepository(input.database.kysely);
  // Rolling per-conversation summary (#866): read at prepare, regenerated in the
  // worker by the conversation summary refresh background job each committed turn
  // writes, on the cheap rewrite-tier inference (never on the answer latency
  // budget). The same call also produces a short topic title (#1114), written
  // through the conversation repository — never the expiring summary row (see
  // migration 154). Below the summary threshold, a separate lifetime-once
  // early-title call (#1129) still titles the conversation as soon as it has a
  // reply, on the same rewrite-tier inference and the same job.
  const conversationSummaryService = new ConversationSummaryService(
    conversationSummaryRepository,
    input.messageRepository,
    new ModelConversationSummaryGenerator(
      input.llmRegistry.createRewriteInferencePipeline(input.usageEventRecorder),
    ),
    input.conversationRepository,
    new ModelConversationEarlyTitleGenerator(
      input.llmRegistry.createRewriteInferencePipeline(input.usageEventRecorder),
    ),
    input.logger,
  );
  // The resolver caches a fetch from the host's own API: no change an automation acts on, so no event.
  const contextVariableRepository = new ContextVariableRepository(input.database.kysely, null);
  const contextVariableResolver = new ContextVariableResolverService({
    repository: contextVariableRepository,
    resolver: new SkillBackedContextResolver({
      agentSkills: new AgentSkillRepository(input.database.kysely),
      skillExecutorRegistry: input.composition.skillExecutorRegistry,
      capabilityPolicy: input.composition.capabilityPolicy,
    }),
    logger: input.logger,
    metrics: input.metricsRegistry ?? null,
  });
  // One agent-skill turn runtime for live chat and workbench replay, so a replayed bound turn dispatches like production.
  const agentSkillTurnSkillProvider = createAgentSkillTurnSkillProvider({
    agentSkills: new AgentSkillRepository(input.database.kysely),
    executorRegistry: input.composition.skillExecutorRegistry,
    capabilityPolicy: input.composition.capabilityPolicy,
    skillResultRenderer: chatTurnRuntime.skillResultRenderer,
    metricsRegistry: input.metricsRegistry,
    logger: input.logger,
  });
  const turnClarificationPolicy = {
    floor: 0,
    margin: 0.15,
    askMargin: retrievalSenseAnswerFirstAskMargin,
    maxOptions: retrievalSensePolicy.maxOptions,
  };
  // Live chat and replay phrase and map clarifications the same way.
  const clarifierFactory = ({ session, accountId }: { session: PreparedSession; accountId?: string }) => new DefaultClarifier(
    new RoutineChatModelGateway(chatGateway, {
      workspaceContext: chatAnswerSupport.buildChatWorkspaceContext(session),
      usageContext: {
        ...chatAnswerSupport.buildChatUsageContext(session, accountId, "clarification"),
        operation: "clarification",
      },
    }),
    {
      questionPromptTemplate: loadPromptTemplate("chat/clarification-question.md"),
      replyMapPromptTemplate: loadPromptTemplate("chat/clarification-reply-map.md"),
      offerReplyMapPromptTemplate: loadPromptTemplate("chat/clarification-offer-reply-map.md"),
      steeringPromptTemplate: loadPromptTemplate("chat/steering-clarification.md"),
    },
  );
  const clarificationDecisionRecorder = input.metricsRegistry
    ? (decision: Parameters<typeof recordClarificationDecision>[1]) =>
        recordClarificationDecision(input.metricsRegistry!, decision)
    : undefined;
  const chatTurnAssemblyFactory = new ChatTurnAssemblyFactory({
    chatGateway,
    chatAnswerPresenter: chatTurnRuntime.chatAnswerPresenter,
    conversationEngine,
    turnSkills: chatTurnRuntime.turnSkills,
    presentingSteps: chatTurnRuntime.presentingSteps,
    selectionStrategy: input.composition.selectionStrategy,
    directiveRuntime: directiveSteering,
    turnRouter,
    turnInterpreter,
    routineProvider,
    retrievalSenseDetector,
    retrievalSenseClarificationPolicy: turnClarificationPolicy,
    recordClarificationDecision: clarificationDecisionRecorder,
    agentSkillTurnSkillProvider,
    logger: input.logger,
  });
  const agentRevisionRuntimeResolver = new AgentRevisionRuntimeResolver(
    new AgentRevisionRuntimeRepository(input.database.kysely),
  );
  const visitorRepository = new VisitorRepository(input.database.kysely);
  const visitorResolver = new VisitorResolver(
    visitorRepository,
    input.metricsRegistry,
  );
  const conversationTurnCoordination = createConversationTurnCoordination({
    db: input.database.kysely,
    notifications: input.notificationListener,
    logger: input.logger,
    metricsRegistry: input.metricsRegistry,
  });
  const chatService = new ChatService({
    conversationRepository: input.conversationRepository,
    messageRepository: input.messageRepository,
    facetExtractionJobs: input.facetExtractionJobs,
    // 066 slice 3: chat reaches retrieval only through a narrow turn port —
    // interpret via the controller, execute via the dispatched retrieval.answer
    // skill. ChatService carries no RetrievalPipelineService reference.
    retrievalTurn,
    chatGateway,
    auditService: input.auditService,
    turnRuntime: chatTurnRuntime,
    productAnalyticsService: input.productAnalyticsService,
    workspaceRepository: input.workspaceRepository,
    workspaceTimeZones: input.workspaceTimeZones,
    channelPersonKeys: conversationReadSources(input.database.kysely).personKeys,
    bootstrapGreetingCacheRepository: input.bootstrapGreetingCacheRepository,
    usageLimitPolicy: input.usageLimitPolicy,
    agentService: input.agentService,
    agentRevisionRuntimeResolver,
    visitorResolver,
    contextVariableRepository: contextVariableResolver,
    // 067: behavioral steering. The standing set is supplied by application
    // composition; default answer behavior is registered by a built-in module.
    // Contextual matching is created per turn so the model call carries the
    // current workspace/conversation/message usage context.
    directiveSteering,
    // Turn selection strategy comes from composition (default: retrieval/direct
    // terminal turn). Registerable so a host can swap it.
    selectionStrategy: input.composition.selectionStrategy,
    turnRouter,
    turnInterpreter,
    turnPlanCoordinator,
    turnPlanInterpretationContextSettings: {
      retrievalDefaultsProvider: input.retrievalDefaultsProvider,
      ...(input.skillSettingsResolver ? { skillSettingsResolver: input.skillSettingsResolver } : {}),
    },
    responseLanguageDetector,
    handoffWaitingMessageGenerator,
    // The reusable conversation engine is the chat turn spine in every
    // environment. ChatService keeps an engine-less path for tests, but
    // composition always wires it.
    conversationEngine,
    turnAssemblyFactory: chatTurnAssemblyFactory,
    // Turn-emitted action intents land here, persisted to the outbox and
    // dispatched out of band by the action dispatch job runtime in the worker process. Only
    // exercised by the `assistantTurnPersistence`-absent fallback path (tests /
    // non-DB hosts) — production writes actions through `assistantTurnPersistence`
    // below instead, transactionally with the rest of the turn.
    actionOutbox: pushingActionOutbox,
    assistantTurnPersistence,
    cutReplyStore: assistantTurnPersistence,
    actionCapabilities: input.composition.actionCapabilityMap,
    capabilityPolicy: input.composition.capabilityPolicy,
    logger: input.logger,
    errorReporter: input.errorReporter,
    conversationTurnRegistry: conversationTurnCoordination.registry,
    conversationOwnershipRepository: input.conversationOwnershipRepository,
    // Routine resume/activate per turn — present only when routines are registered.
    routineStore: routineStateRepository,
    suspendedRoutineReader: routineStateRepository,
    // Per-conversation directive firing memory for once/cooldown lifecycle (#865).
    directiveStateStore: directiveStateRepository,
    // Rolling per-conversation summary (#866): read at prepare, refreshed by a background job.
    conversationSummaryStore: conversationSummaryRepository,
    backgroundJobs: input.backgroundJobs,
    conversationOwnershipReader: input.conversationOwnershipRepository,
    routineProvider,
    clarifierFactory,
    clarificationStore,
    retrievalSenseDetector,
    retrievalSenseClarificationPolicy: turnClarificationPolicy,
    agentSkillTurnSkillProvider,
    recordClarificationDecision: clarificationDecisionRecorder,
    workspaceInvalidationPublisher: input.workspaceInvalidationPublisher,
    coverageHeadRecorder: new AnswerCoverageHeadRecorder(
      new AnswerCoverageRepository(input.database.kysely),
    ),
    coverageShadowAssessor: new AnswerCoverageShadowAssessor(
      chatGateway,
      input.env.ANSWER_COVERAGE_SHADOW_ASSESSOR_ENABLED,
      input.metricsRegistry,
    ),
  });
  const chatBootstrapService = new ChatBootstrapService(
    input.workspaceRepository,
    input.bootstrapGreetingCacheRepository,
    chatGateway,
    input.auditService,
    input.usageLimitPolicy,
    input.productAnalyticsService,
    input.agentService,
    agentRevisionRuntimeResolver,
  );
  // Channels that show conversation starters outside a conversation (Slack's agent
  // pane) read the same published greeting chips bootstrap delivers.
  const agentStarterPromptReader = new RevisionGreetingStarterPromptReader(
    input.agentService,
    agentRevisionRuntimeResolver,
  );
  // A conversation's attributes as the operator surfaces read them, and the filter the history lists take.
  const chatHistoryService = new ChatHistoryService(
    input.conversationRepository,
    input.messageRepository,
    input.auditEventRepository,
    input.historyItemsRepository,
    contactHistoryProvider,
    answerFeedbackHistoryProvider,
    input.conversationOwnershipRepository,
    new AnswerCoverageRepository(input.database.kysely),
    visitorRepository,
    input.teammateLabels,
    input.conversationActivity.reads,
    replyBlocks.imageUrls,
    conversationAttributeService(input.database.kysely),
  );
  // "Continue in test chat": a private test execution seeded from a live conversation's
  // thread and its current routine/clarification/directive position. Read-only on the source.
  const testExecutionSeedSource = new ConversationTestExecutionSeedSource({
    conversations: input.conversationRepository,
    messages: input.messageRepository,
    routineStates: routineStateRepository,
    clarifications: clarificationStore,
    directiveStates: directiveStateRepository,
  });
  const retrievalAnswerService = new RetrievalAnswerService({
    retrievalPipeline: input.retrievalPipeline,
    chatGateway,
    usageLimitPolicy: input.usageLimitPolicy,
    auditService: input.auditService,
    directiveSteering,
    agentRetrievalScope: input.agentRetrievalScope,
    metrics: input.metricsRegistry,
  });
  const workbenchReplayRunner = new WorkbenchReplayRunner({
    retrievalTurn,
    auditService: input.auditService,
    turnSkills: chatTurnRuntime.turnSkills,
    directiveSteering,
    selectionStrategy: input.composition.selectionStrategy,
    conversationEngine,
    turnAssemblyFactory: chatTurnAssemblyFactory,
    turnRouter,
    turnInterpreter,
    responseLanguageDetector,
    // Routine ports — let a replayed turn attempt routines before grounding, exactly
    // as the live chat turn does, so routine-driven behavior is faithfully evaluated.
    routineProvider,
    chatGateway,
    chatAnswerPresenter: chatTurnRuntime.chatAnswerPresenter,
    clarifierFactory,
    retrievalSenseDetector,
    retrievalSenseClarificationPolicy: turnClarificationPolicy,
    recordClarificationDecision: clarificationDecisionRecorder,
    agentSkillTurnSkillProvider,
    // Same fused-planning coordinator as live chat, so replay executes the
    // identical planner-or-staged schedule under the same bypass semantics.
    turnPlanCoordinator,
    turnPlanInterpretationContextSettings: {
      retrievalDefaultsProvider: input.retrievalDefaultsProvider,
      ...(input.skillSettingsResolver ? { skillSettingsResolver: input.skillSettingsResolver } : {}),
    },
    // Same post-evidence coverage assessment as live chat, minus the repository: a
    // replayed turn (draft test chat, evals) must let coverage-gated directives and
    // routines fire, but it writes no assessment or reaction rows.
    coverageHeadRecorder: new AnswerCoverageHeadRecorder(),
    logger: input.logger,
    streamMetrics: input.metricsRegistry,
    workspaceTimeZones: input.workspaceTimeZones,
  });
  const approvalDecisionService = new ApprovalDecisionService(
    new PendingDecisionRepository(input.database.kysely),
    chatService.asApprovalResumeRunner(),
    input.conversationActivity.recorder,
    {
      resolveWorkspaceRole: (caller) => input.accountAccessService.resolveWorkspaceRole(caller),
    },
    {
      publishMessageCreated: (event) => input.publicConversationEventBus.publish({
        type: "message.created",
        ...event,
      }),
    },
    input.workspaceInvalidationPublisher,
    approvalResumeEffectJournal,
  );
  return {
    abuseControlService,
    answerPresentation,
    assistantChatService: new AssistantChatService(chatService, chatBootstrapService, {
      ...input.assistantChat,
      itemSelections: new ItemSelectionTurns({
        conversations: input.conversationRepository,
        messages: input.messageRepository,
        analytics: input.productAnalyticsService,
        metrics: input.metricsRegistry,
        logger: input.logger,
      }),
      // One per process: every turn through this service shares the instance's model-call lanes.
      modelCallGovernor: new ModelCallGovernor({
        limits: turnCallAdmissionLimits(input.env.LLM_MAX_CONCURRENT_TURN_CALLS),
        retryPolicy: LLM_DEFAULTS.turnCalls.retry,
        metrics: input.metricsRegistry,
        logger: input.logger,
      }),
    }),
    assistantHistoryService: new AssistantHistoryService(chatHistoryService),
    publicChatActionAdvertiser,
    chatBootstrapService,
    agentStarterPromptReader,
    chatGateway,
    chatHistoryService,
    replyImageObjectLookup: composeReplyImageLookup(documentImages, toolImages.lookup),
    testExecutionSeedSource,
    chatService,
    contextVariableResolutionReader: contextVariableResolver,
    workbenchReplayRunner,
    toolImagePreviews: toolImages.previews,
    contactHistoryProvider,
    retrievalAnswerService,
    actionDispatchJobRuntime,
    actionOutboxQueueDepthReporter,
    reportActionOutboxQueueState,
    // The chat-owned kinds the worker's background job runtime runs.
    backgroundJobHandlers: [
      conversationSummaryRefreshHandler(conversationSummaryService, input.conversationRepository),
      ...toolImages.jobHandlers,
    ],
    // For producers outside the turn that write the outbox in their own transaction (a
    // conversation transfer and its notice) and push a drain once it commits.
    actionDrainDispatcher,
    approvalDecisionService,
    closeApprovalResumeEffectJournal: () => approvalResumeEffectJournalDatabase.close(),
    conversationTurnCoordination,
  };
};
