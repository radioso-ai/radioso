import type {
  ConversationConsents,
  ConversationErasure,
  DataSubjectAccess,
  PrivacySettingsService,
} from "../../modules/privacy/public.js";
import type { EventSubscriptionService, WorkspaceEventLog } from "../../modules/workspaceEventLog/public.js";
import type {
  AgentStarterPromptReader,
  AssistantChatService,
  AssistantHistoryService,
  ChatBootstrapService,
  ChatHistoryService,
  ChatService,
  OperatorNoticeDestinationsReader,
  PublicConversationEventBus,
  WorkbenchReplayRunner,
} from "../../modules/chat/composition.js";
import type {
  DocumentStoragePort,
  DocumentDeletionService,
  DocumentImportService,
  DocumentIngestionService,
  DocumentProcessingWorker,
  DocumentSearchHistoryService,
  DocumentSearchService,
  DocumentSourceRecrawlService,
  DocumentSourceReprocessService,
  DocumentViewService,
  WorkspaceIngestionReprocessService,
} from "../../modules/documents/composition.js";
import type {
  FacetExtractionWorkspaceDrainService,
  FacetExtractionWorkspaceDrainWorker,
} from "../../modules/facets/composition.js";
import type { RetrievalMetadataFieldSourcePort } from "../../modules/settings/contracts/services.js";
import type { JobConsumerPort } from "../../shared/domain/jobConsumer.js";
import type { BackgroundJobRuntime } from "../../shared/background-jobs/index.js";
import type { IngestionSettingsService } from "../../modules/settings/composition.js";
import type { DocumentTypeCatalogService } from "../../modules/documentTypes/composition.js";
import type { PlatformSettingsService } from "../../modules/settings/composition.js";
import type { TimeZoneSettingsService } from "../../modules/settings/public.js";
import type { RetrievalAnswerService, RetrievalSearchService } from "../../modules/retrieval/composition.js";
import type {
  MetadataRuleFieldReferencePort,
  RetrievalDefaultsProvider,
} from "../../modules/retrieval/public.js";
import type { AuthService } from "../../modules/auth/services/authService.js";
import type { EmailVerificationService } from "../../modules/auth/services/emailVerificationService.js";
import type { AuthFunnelService } from "../../modules/auth/services/authFunnelService.js";
import type { SessionSignOutService } from "../../modules/auth/services/sessionSignOutService.js";
import type { PasswordResetService } from "../../modules/auth/services/passwordResetService.js";
import type { AccountAccessService } from "../../modules/account/services/accountAccessService.js";
import type { AgentPublicationReader, AgentRevisionService } from "../../modules/agents/public.js";
import type { AccessGrantService } from "../../modules/accessGrants/services/accessGrantService.js";
import type { AccountInvitationService } from "../../modules/account/services/accountInvitationService.js";
import type { AuditService } from "../../modules/audit/composition.js";
import type { WorkspaceService } from "../../modules/workspace/services/workspaceService.js";
import type { WorkspaceSummaryService } from "../../modules/workspace/services/workspaceSummaryService.js";
import type { WorkspaceSessionService } from "../../modules/auth/services/workspaceSessionService.js";
import type { McpConnectionService } from "../../modules/externalSkills/services/mcpConnectionService.js";
import type { ExternalSkillDefinitionService } from "../../modules/externalSkills/services/externalSkillDefinitionService.js";
import type { OauthConnectionService } from "../../modules/integrationOauth/public.js";
import type { SlackInstallationService } from "../../modules/slack/public.js";
import type { CustomerEmailConnectionService, CustomerEmailOAuthService, EmailSkillDefinitionService } from "../../modules/customerEmail/public.js";
import type { WebhookSkillDefinitionService } from "../../modules/webhookSkills/public.js";
import type { SlackSkillDefinitionService } from "../../modules/slackSkills/public.js";
import type {
  ChunkRepositoryPort,
  DocumentRepositoryPort,
} from "../../modules/documents/contracts/index.js";
import type { WorkspaceRepositoryPort } from "../../modules/workspace/contracts/workspaceRepository.js";
import type { AccountRepositoryPort } from "../../modules/auth/services/authService.js";
import type { BootstrapGreetingCacheRepositoryPort } from "../../db/repositories/bootstrapGreetingCacheRepository.js";
import type { ConversationRepositoryPort } from "../../db/repositories/conversationRepository.js";
import type { MessageRepositoryPort } from "../../shared/domain/messageRecord.js";
import type { ConnectorIngestionPort } from "@radioso/connector-api";
import type {
  ConnectorManagementPort,
  ConnectorRegistry,
  ConnectorSourceDirectory,
} from "../../modules/connectors/services/public.js";
import type { EmailChannelWorker } from "../../modules/connectors/plugins/index.js";
import type { EmailChannelOperatorServices, EmailChannelOptions, EmailReviewChecks } from "../composition/emailChannel/index.js";
import type { OperatorMcpClientMetadataSnapshot } from "../../modules/operatorMcpAuthorization/public.js";
import type { Database } from "../../shared/infra/database.js";
import type { Env } from "../config/env.js";
import type { VisitorGeoResolver } from "../../shared/domain/visitorGeoResolver.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type {
  VoiceRecordingAvailabilityPort,
  VoiceRecordingPlaybackPort,
  VoiceSessionAvailabilityPort,
  VoiceRuntimeConnectionPort,
  VoiceRuntimeCredentialCheck,
  VoiceSessionStartPort,
  VoiceTurnPort,
  VoiceVendorConversationReportPort,
  VoiceRecordingsLeftAtVendorReader,
} from "../../modules/voiceChannel/public.js";
import type { ChatModelImageReading, VisitorImageAvailability, VisitorImageService } from "../../modules/visitorImages/public.js";
import type { AbuseControlService } from "../../modules/security/services/abuseControlService.js";
import type { WorkspaceProviderCredentialsService } from "../../modules/security/credentials/services/workspaceProviderCredentialsService.js";
import type { WebhookDestinationPublicAdapter } from "../../modules/webhooks/public.js";
import type { ApiConnectionService } from "../../modules/apiRequestSkills/public.js";
import type { WorkspaceLlmCapabilitySettingsService } from "../../modules/settings/composition.js";
import type { ProductAnalyticsPort } from "../../shared/analytics/productAnalyticsService.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import type { ErrorReportingService } from "../../shared/errors/errorReportingService.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import type { CapabilityPolicy } from "../../shared/domain/capabilityPolicy.js";
import type { OrganizationCreationGuard } from "../../shared/domain/organizationCreationGuard.js";
import type { UsageLimitPolicy } from "../../shared/domain/usageLimitPolicy.js";
import type { UsageEventRecorder } from "../../shared/domain/usageEventRecorder.js";
import type {
  ApplicationAccountAdministratorDirectoryPort,
  ApplicationModule,
  ApplicationModuleCoordinator,
  ApplicationNoticeMailPort,
  ApplicationPeriodicTaskHandle,
  ApplicationRouteMount,
} from "../composition/applicationModule.js";
import type {
  ContactHistoryProviderPort,
  ConversationIngestPort,
  PublicChatActionAdvertiserPort,
  ReviewTurnAuditReader,
} from "../../modules/chat/contracts/index.js";
import type { UserRepositoryPort } from "../../db/repositories/userRepository.js";
import type { SkillAuthoringCatalog, SkillCatalogService } from "../../modules/skills/public.js";
import type { AgentSkillsService } from "../../modules/agentSkills/public.js";
import type { AgentBundleExportService, AgentBundleImportCleanupWorker, AgentBundleImportService } from "../../modules/agentBundle/public.js";
import type { SkillCapabilityRegistry } from "../../modules/skills/public.js";
import type { AgentService, AgentSurfaceExtensionRegistry, AuthoredDirectiveService, DirectiveAuthorService } from "../../modules/agents/public.js";
import type { AgentToolCatalogPort, RoutineDefinitionService, RoutineDraftAssistService } from "../../modules/routines/public.js";
import type { AgentPublicProfilePort } from "../../modules/agentDiscovery/public.js";
import type { StarterPackApplyService, StarterPackDraftService } from "../../modules/agentStarterPack/public.js";
import type { ChatReadiness } from "../../shared/infra/llm/chatReadiness.js";
import type { AgentRepositoryPort } from "../../db/repositories/agentRepository.js";
import type {
  ContextVariableResolutionReaderPort,
  ContextVariableService,
  ConversationAttributeEdits,
} from "../../modules/context-variables/public.js";
import type { IdentityNonceRepositoryPort } from "../../db/repositories/identityNonceRepository.js";
import type { EmailSkillActivityRepositoryPort } from "../../db/repositories/emailSkillActivityRepository.js";
import type { DocumentSourceRepositoryPort } from "../../modules/documents/contracts/documentSources.js";
import type { WebsiteCrawlerProvider } from "../../modules/websiteCrawler/provider.js";
import type { WebsiteCrawlJobService } from "../../modules/websiteCrawler/jobService.js";
import type { WebsiteRecrawlComposition } from "../composition/websiteRecrawl.js";
import type { WebsiteCrawlWorker } from "../../modules/websiteCrawler/worker.js";
import type { AgentWizardService } from "../../modules/agentWizard/service.js";
import type { OnboardingService } from "../../modules/onboarding/public.js";
import type { ModelInferencePipeline } from "../../shared/infra/llm/modelInferencePipeline.js";
import type { LlmCapabilityResolver } from "../../shared/infra/llm/capabilityResolver.js";
import type { EmailService } from "../../modules/mail/public.js";
import type {
  NoticeReceipts,
  NoticeTestService,
  NotificationDeliveryReaderPort,
  NotificationRecipientPolicyPort,
  NotificationSuppressionStore,
} from "../../modules/operatorNotifications/public.js";
import type {
  EvalCaseService,
  EvalMessageCaseService,
  EvalRunService,
  EvalSuiteService,
  EvalSnapshotService,
} from "../../modules/eval/composition.js";
import type { ApprovalDecisionService } from "../../modules/approvals/public.js";
import type { ConversationActivityReadService } from "../../modules/conversationActivity/public.js";
import type { DeliveryFailureDecisions } from "../../modules/customerReplyDelivery/public.js";
import type {
  ConversationOperatorDirectory,
  ConversationOwnershipService,
  HeldReplyService,
} from "../../modules/handoff/public.js";
import type { VectorIndexReconciler } from "../../modules/retrieval/composition.js";
import type {
  EmbeddingBindingResolverPort,
  EmbeddingCoverageReadPort,
} from "../../modules/embeddingProfiles/public.js";
import type { CopilotContextContributor, CopilotEmptyStateService, OperatorCopilotService } from "../../modules/operatorCopilot/public.js";
import type { OperatorMcpApplicationService } from "../../modules/operatorCopilot/public.js";
import type { CopilotVersionedProposals, CopilotRepositoryPort } from "../../modules/operatorCopilot/public.js";
import type { CopilotRetentionWorker } from "../../modules/operatorCopilot/public.js";
import type { TtlRetentionWorker } from "../../shared/domain/ttlRetentionWorker.js";
import type { PeriodicTaskRunner } from "../composition/periodicTaskRunner.js";
import type { CopilotProposalTargetTypeSet, CopilotToolDescriptor, CopilotWorkspaceRouteKeyResolver } from "../../modules/operatorCopilot/public.js";
import type { AgenticCapabilityRunner } from "../../shared/agent-runtime/index.js";
import type { QualityTurnsService } from "../../modules/quality/composition.js";
import type { AudiencePulsePort } from "../../modules/audiencePulse/composition.js";
import type { RealtimePublisherComposition } from "../composition/realtimePublisherComposition.js";
import type { WorkspaceInvalidationPublisher } from "@radioso/workspace-invalidation-contract";
import type { RealtimeRolloutPolicy } from "../../modules/realtime/domain/realtimeRolloutPolicy.js";
import type { PeriodicTasksLifecycle } from "../composition/periodicTaskRunner.js";
import type {
  ApiPrincipalAuthenticator,
  CredentialExpiryWarningService,
  PersonalCredentialService,
  ServiceAccountService,
} from "../../modules/machineAccess/public.js";
import type { MachineAccessSecurityObserver } from "../../modules/machineAccess/public.js";
import type { ApiPrincipalRouteInventory } from "../http/apiPrincipalRoutePolicy.js";
import type { RequestSourceDigestPort } from "../http/middleware/requestSource.js";
import type { ReplyImageObjectLookup } from "../http/routes/replyImageAddress.js";
import type { AgentConverseSessionMappingPort } from "../../modules/settings/contracts/agentConverseSession.js";
import type {
  OperatorMcpAuthorizationService,
  OperatorMcpCredentialValidationService,
  OperatorMcpGrantService,
} from "../../modules/operatorMcpAuthorization/public.js";
import type { PersistedOperatorMcpClient } from "../../modules/operatorMcpAuthorization/contracts.js";
import type { TestExecutionService } from "../../modules/test-execution/testExecution.js";
import type { ConversationLinkResolver } from "../../shared/domain/conversationLinkResolver.js";
import type { RevisionEvalRunService } from "../../modules/eval/services/revisionEvalRun.js";

/** How `buildDependencies` is varied by the harnesses and entry points that assemble the app. */
export interface BuildDependenciesOptions {
  modules?: ApplicationModule[];
  realtimePublisherComposition?: RealtimePublisherComposition;
  operatorMcpPreregisteredClients?: ReadonlyMap<string, OperatorMcpClientMetadataSnapshot>;
  /** Test and harness overrides of the email channel's fixed timings, limits and local spool. */
  emailChannel?: EmailChannelOptions;
}

export interface AppDependencies {
  env: Env;
  logger: AppLogger;
  metricsRegistry: MetricsRegistry | null;
  telemetryService: TelemetryService;
  errorReportingService: ErrorReportingService;
  productAnalyticsService: ProductAnalyticsPort;
  capabilityPolicy: CapabilityPolicy;
  /** FR-023/FR-024 (spec 1277): resolves country/region/city for a conversation's request context. */
  visitorGeoResolver: VisitorGeoResolver;
  usageLimitPolicy: UsageLimitPolicy;
  usageEventRecorder: UsageEventRecorder;
  organizationCreationGuard: OrganizationCreationGuard;
  publicChatActionAdvertiser: PublicChatActionAdvertiserPort;
  publicConversationEventBus: PublicConversationEventBus;
  contactHistoryProvider: ContactHistoryProviderPort;
  applicationRouteMounts: ApplicationRouteMount[];
  applicationModules: ApplicationModuleCoordinator;
  workspaceInvalidationPublisher: WorkspaceInvalidationPublisher;
  /** Dashboard permalinks for conversations, for delivery edges that post operator-facing links. */
  conversationLinks: ConversationLinkResolver;
  realtimePublisherLifecycle: Pick<RealtimePublisherComposition, "shutdown">;
  realtimeRolloutPolicy: RealtimeRolloutPolicy;
  vectorIndexReconciler?: Pick<VectorIndexReconciler, "start" | "stop" | "runUntilIdle">;
  authService: AuthService;
  accessGrantService: AccessGrantService;
  passwordResetService: PasswordResetService;
  emailVerificationService: EmailVerificationService;
  authFunnelService: AuthFunnelService;
  sessionSignOutService: SessionSignOutService;
  accountAccessService: AccountAccessService;
  accountInvitationService: AccountInvitationService;
  apiPrincipalAuthenticator: ApiPrincipalAuthenticator;
  apiPrincipalRouteInventory: ApiPrincipalRouteInventory;
  /** Application route mounts key their source budgets through this rather than reading `req.ip`. */
  requestSource: RequestSourceDigestPort;
  machineAccessSecurityObserver?: MachineAccessSecurityObserver;
  /** `runOnce` backs the Cloud Scheduler-driven worker task route
   *  (`/internal/tasks/credential-expiry-warning/sweep`); `start`/`stop` back the self-host
   *  poll worker's interval (`startWorkerRuntime.ts`). Neither runs from the API, which has no
   *  CPU allocation once a request ends and may run at zero instances. */
  credentialExpiryWarningLifecycle: Pick<CredentialExpiryWarningService, "start" | "stop" | "runOnce">;
  /** Every `registerPeriodicTask` registration, aggregated behind one start/stop pair. Started
   *  and stopped only from the worker runtime's poll loop (see `startWorkerRuntime.ts`) — the
   *  API and migration runners never call this, so a task meant to run once per deployment does
   *  not also run once per process. The production push worker instead calls each registered
   *  task directly, by id, through `periodicTaskHandlesById`. */
  periodicTasksLifecycle: PeriodicTasksLifecycle;
  /** The same `registerPeriodicTask` handles `periodicTasksLifecycle` wraps in a timer, keyed
   *  by registration id so the Cloud Scheduler-driven worker task route
   *  (`/internal/tasks/periodic-tasks/:taskId/run`) can run one on demand without its own
   *  timer. Built once per handle in `buildDependencies` so both callers share the same
   *  task-context wiring (notice mail, account administrators) rather than each building it. */
  periodicTaskHandlesById: ReadonlyMap<string, ApplicationPeriodicTaskHandle>;
  personalCredentialService: PersonalCredentialService;
  serviceAccountService: ServiceAccountService;
  workspaceSessionService: WorkspaceSessionService;
  abuseControlService: AbuseControlService;
  workspaceProviderCredentialsService: WorkspaceProviderCredentialsService;
  oauthConnectionService: OauthConnectionService;
  slackInstallationService: SlackInstallationService;
  customerEmailOAuthService: CustomerEmailOAuthService;
  customerEmailConnectionService: CustomerEmailConnectionService;
  emailSkillDefinitionService: EmailSkillDefinitionService;
  webhookSkillDefinitionService: WebhookSkillDefinitionService;
  slackSkillDefinitionService: SlackSkillDefinitionService;
  emailSkillActivityRepository: EmailSkillActivityRepositoryPort;
  mcpConnectionService: McpConnectionService;
  externalSkillDefinitionService: ExternalSkillDefinitionService;
  webhookDestinations: WebhookDestinationPublicAdapter;
  apiConnections: ApiConnectionService;
  workspaceLlmCapabilitySettingsService: WorkspaceLlmCapabilitySettingsService;
  llmCapabilityResolver: LlmCapabilityResolver;
  /** Whether the workspace's chat pipeline resolves; what Ray's availability and `llmConfigured` report. */
  chatReadiness: ChatReadiness;
  auditService: AuditService;
  mailService: EmailService;
  /** Branded-notice sending and the owner+admin directory. Built once in `dependencies.ts` and
   *  handed to every periodic task AND every route mount, so a route (the EE billing webhook)
   *  can send a branded notice too, outside any periodic task. */
  noticeMail: ApplicationNoticeMailPort;
  accountAdministrators: ApplicationAccountAdministratorDirectoryPort;
  workspaceService: WorkspaceService;
  workspaceSummaryService: WorkspaceSummaryService;
  ingestionSettingsService: IngestionSettingsService;
  documentTypeCatalogService: DocumentTypeCatalogService;
  /** Catalog declarations unioned with observed document-metadata keys. */
  metadataFieldSuggestionProvider: RetrievalMetadataFieldSourcePort;
  /** Which field keys agent metadata rules reference, for the catalog editor's delete warning. */
  metadataRuleFieldReferenceProvider: MetadataRuleFieldReferencePort;
  embeddingCoverageReport: EmbeddingCoverageReadPort;
  chunkRepository: ChunkRepositoryPort;
  documentRepository: DocumentRepositoryPort & RetrievalMetadataFieldSourcePort;
  documentIngestionService: DocumentIngestionService;
  documentSourceRepository: DocumentSourceRepositoryPort;
  documentImportService: DocumentImportService;
  documentSearchService: DocumentSearchService;
  documentSearchHistoryService: DocumentSearchHistoryService;
  workspaceIngestionReprocessService: WorkspaceIngestionReprocessService;
  embeddingBindingResolver: EmbeddingBindingResolverPort;
  documentSourceRecrawlService: DocumentSourceRecrawlService;
  documentSourceReprocessService: DocumentSourceReprocessService;
  documentProcessingWorker: DocumentProcessingWorker;
  documentJobConsumer?: JobConsumerPort;
  // The generic job-port runtime draining per-message facet extraction work. Absent until an
  // extraction implementation is registered through application composition.
  facetExtractionBackgroundJobRuntime?: BackgroundJobRuntime;
  // Audience Pulse's workspace-scoped, operator-requested drain. Absent under the same condition.
  facetExtractionWorkspaceDrainWorker?: FacetExtractionWorkspaceDrainWorker;
  facetExtractionWorkspaceDrain?: FacetExtractionWorkspaceDrainService;
  websiteCrawlerProvider?: WebsiteCrawlerProvider;
  websiteCrawlJobService: WebsiteCrawlJobService;
  /** A website source's recrawl cadence and the operator's decision on pages a crawl held. */
  websiteRecrawl: Pick<WebsiteRecrawlComposition, "scheduleService" | "heldPagesService">;
  websiteCrawlWorker: WebsiteCrawlWorker;
  websiteCrawlJobConsumer?: JobConsumerPort;
  documentDeletionService: DocumentDeletionService;
  documentStorage: DocumentStoragePort;
  /** A document's uploaded file and its text as the agent reads it, for the detail's views. */
  documentViewService: DocumentViewService;
  /** Finds the stored copy of a reply block's image for the public image route. */
  replyImageObjectLookup: ReplyImageObjectLookup;
  chatService: ChatService;
  approvalDecisionService: ApprovalDecisionService;
  closeApprovalResumeEffectJournal(): Promise<void>;
  closeAbuseControlRepository?(): Promise<void>;
  /** Cross-instance chat turn coordination; its shutdown stops lease renewal and stops listening for other instances' turns. */
  conversationTurnCoordination: { shutdown(): Promise<void> };
  /** The process's one LISTEN session, shared by turn coordination and the public conversation event bus. */
  notificationListener: { close(): Promise<void> };
  /** Who handles a human-owned conversation: take over, reply, transfer, hand back. */
  conversationOwnershipService: ConversationOwnershipService;
  /** Records a customer message without running a turn; connectors reach it through their chat port. */
  conversationIngestService: ConversationIngestPort;
  /** The teammates a conversation can be handed to in a workspace. */
  conversationOperatorDirectory: ConversationOperatorDirectory;
  /** Operator reads of conversation activity: a conversation's timeline, the Inbox's recently closed items. */
  conversationActivityReads: ConversationActivityReadService;
  /** Replies that may not have reached the customer: the Inbox lists them, and a teammate acknowledges or resolves one. */
  deliveryFailures: DeliveryFailureDecisions;
  /** Replies an agent wrote in review that wait for a teammate: the Inbox lists them, and a teammate releases or discards one. */
  heldReplies: Pick<HeldReplyService, "list" | "current" | "release" | "discard">;
  /** A review turn's audit record, read back as a held reply's reasoning: ids and codes, never text. */
  reviewTurnAudits: Pick<ReviewTurnAuditReader, "find">;
  workbenchReplayRunner: WorkbenchReplayRunner;
  /** Operator-only immutable candidate test executions; never mounted on public chat. */
  testExecutionService: TestExecutionService;
  /**
   * Runs the async conversation-action outbox (spec 070) through the generic background-job
   * runtime (#1509): a poll loop in the worker runtime, `/internal/tasks/actions/drain` and
   * `/recover` in the worker-task runtime. Present in every dependency build; only the worker
   * runtimes start or drain it.
   */
  actionDispatchJobRuntime: BackgroundJobRuntime;
  /** Reports the outbox's pending/in-progress depth on its own interval, not tied to a drain. */
  actionOutboxQueueDepthReporter: PeriodicTaskRunner;
  /**
   * Emits the same outbox depth/oldest-pending-age signal on demand — best-effort, never throws.
   * The poll worker's interval (`actionOutboxQueueDepthReporter`) covers the local/dev runtime;
   * the push worker's task route calls this directly after every pushed drain and sweep, since
   * Cloud Run only runs that process while a request is in flight and never starts an interval.
   */
  reportActionOutboxQueueState: () => Promise<void>;
  /**
   * Runs durable background jobs (`background_jobs`): a poll loop in the worker runtime, the
   * `/internal/tasks/background-jobs/drain` route in the worker-task runtime. Present in every
   * dependency build; only the worker runtimes start or drain it.
   */
  backgroundJobRuntime: BackgroundJobRuntime;
  /** Removes dead-lettered background jobs once their retention window has passed. */
  backgroundJobRetentionWorker: TtlRetentionWorker;
  /**
   * The email channel's inbound drain and sweep: an interval loop in the worker runtime, push and
   * schedule routes in the worker-task runtime. Undefined when no email provider is configured.
   */
  emailChannelWorker?: EmailChannelWorker;
  /** The email channel's operator services; undefined when no email provider is configured. */
  emailChannel?: EmailChannelOperatorServices;
  /**
   * The email review's model checks, the same object its review runner reads on each call; a
   * harness that scripts the review turn scripts these with it. Undefined without an email provider.
   */
  emailReviewChecks?: EmailReviewChecks;
  copilotRetentionWorker: CopilotRetentionWorker;
  /** Purges old private test-execution/revision-eval-run evidence (JSONB transcripts, frozen snapshots). */
  testExecutionRetentionWorker: TtlRetentionWorker;
  approvalResumeEffectJournalRetentionWorker: TtlRetentionWorker;
  revisionEvalRunRetentionWorker: TtlRetentionWorker;
  slackInboundEventRetentionWorker: TtlRetentionWorker;
  chatBootstrapService: ChatBootstrapService;
  agentStarterPromptReader: AgentStarterPromptReader;
  /** Exposed-routine descriptors a calling agent lists and both agent-facing doors validate tool calls against. */
  agentToolCatalog: AgentToolCatalogPort;
  /** Public id to published profile, for the unauthenticated discovery documents. */
  agentPublicProfile: AgentPublicProfilePort;
  chatHistoryService: ChatHistoryService;
  assistantChatService: AssistantChatService;
  /** One spoken caller turn on a voice session; vendor adapters mount over it. */
  voiceTurns: VoiceTurnPort;
  voiceSessionStarts: VoiceSessionStartPort;
  /** Whether a page should offer a caller voice sessions with an agent; the website embed asks. */
  voiceSessionAvailability: VoiceSessionAvailabilityPort;
  /**
   * A call's recording, kept by the vendor: the page reports the vendor's id for the call, the
   * Inbox learns whether a conversation has one, and a teammate plays it.
   */
  voiceRecordings: VoiceVendorConversationReportPort & VoiceRecordingAvailabilityPort & VoiceRecordingPlaybackPort;
  /** The organization's own list of call recordings its deletions left at the vendor for good. */
  voiceRecordingsLeftAtVendor: VoiceRecordingsLeftAtVendorReader;
  /** Photos visitors and API callers attach to a message: upload, the reading, and serving them back. */
  visitorImages: VisitorImageService;
  /** Whether an agent takes photos now: the public session tells the chat, and an upload checks. */
  visitorImageAvailability: VisitorImageAvailability;
  /** Whether an agent's chat model reads images, for the settings read and the public chat's `acceptsImages`. */
  chatModelImageReading: ChatModelImageReading;
  /** The vendor agent Radioso creates and maintains for an agent's voice channel; the Voice card's Connect. */
  voiceRuntimeConnections: VoiceRuntimeConnectionPort;
  /** Whether an agent-api credential is the one Radioso minted for an agent's maintained vendor agent; the voice door's budget. */
  voiceRuntimeCredentials: VoiceRuntimeCredentialCheck;

  assistantHistoryService: AssistantHistoryService;
  /** Permanent erasure of a conversation, or of a visitor and their conversations. */
  conversationErasure: ConversationErasure;
  /** A conversation's routine consent records, and an operator's withdrawal of one on the visitor's request. */
  conversationConsents: ConversationConsents;
  /** A teammate's sets and resets of a conversation's attributes, from the Inbox, Ray and operator MCP. */
  conversationAttributeEdits: ConversationAttributeEdits;
  /** How long the workspace keeps conversations; the retention sweep enforces it. */
  privacySettingsService: PrivacySettingsService;
  /** The zone the workspace reads "today" in when a visitor's client reports none. */
  timeZoneSettingsService: TimeZoneSettingsService;
  /** A data subject request: find a person across channels, export what is held about them, erase it. */
  dataSubjectAccess: DataSubjectAccess;
  retrievalSearchService: RetrievalSearchService;
  retrievalAnswerService: RetrievalAnswerService;
  retrievalDefaultsProvider: RetrievalDefaultsProvider;
  evalSnapshotService: EvalSnapshotService;
  evalMessageCaseService: EvalMessageCaseService;
  evalCaseService: EvalCaseService;
  evalRunService: EvalRunService;
  revisionEvalRunService?: RevisionEvalRunService;
  evalSuiteService: EvalSuiteService;
  platformSettingsService: PlatformSettingsService;
  skillCatalogService: SkillCatalogService;
  skillAuthoringCatalog: SkillAuthoringCatalog;
  skillCapabilityRegistry: SkillCapabilityRegistry;
  agentSkillsService: AgentSkillsService;
  /** Where routine ending notices go; names recipient emails, so it serves workspace sessions only. */
  operatorNoticeDestinations: Pick<OperatorNoticeDestinationsReader, "read">;
  /** What happened to each address of each notice; names recipient emails, so it serves workspace sessions only. */
  notificationDeliveries: NotificationDeliveryReaderPort;
  /** The workspace event log (#1851): business events listed by a commit-safe cursor. */
  workspaceEventLog: Pick<WorkspaceEventLog, "list">;
  /** Event subscriptions (#1852): URLs the log's events are pushed to, created and removed by their clients. */
  workspaceEventSubscriptions: Pick<EventSubscriptionService, "create" | "list" | "get" | "delete">;
  /** Sends a test notice to where the agent's hand-offs go; its answer names addresses, so it serves workspace sessions only. */
  noticeTests: Pick<NoticeTestService, "send">;
  /** Records that a person followed a test copy's link; reached by the public receipt page. */
  noticeReceipts: Pick<NoticeReceipts, "isValid" | "confirm">;
  notificationRecipientPolicy: NotificationRecipientPolicyPort;
  notificationRecipientSuppressions: NotificationSuppressionStore;
  agentService: AgentService;
  agentRevisionService: AgentRevisionService;
  /** Whether an agent has a published release; a public chat session for one that has none is refused. */
  agentPublication: AgentPublicationReader;
  agentBundleExportService: AgentBundleExportService;
  agentBundleImportService: AgentBundleImportService;
  agentBundleImportCleanupWorker: AgentBundleImportCleanupWorker;
  authoredDirectiveService: AuthoredDirectiveService;
  routineDefinitionService: RoutineDefinitionService;
  routineDraftAssistService: RoutineDraftAssistService;
  directiveAuthorService: DirectiveAuthorService;
  starterPackDraftService: StarterPackDraftService;
  starterPackApplyService: StarterPackApplyService;
  agentSurfaceExtensions: AgentSurfaceExtensionRegistry;
  workspaceRepository: WorkspaceRepositoryPort;
  agentRepository: AgentRepositoryPort;
  agentConverseSessionMappingRepository: AgentConverseSessionMappingPort;
  contextVariableService: ContextVariableService;
  contextVariableResolutionReader: ContextVariableResolutionReaderPort;
  identityNonceRepository: IdentityNonceRepositoryPort;
  userRepository: UserRepositoryPort;
  accountRepository: AccountRepositoryPort;
  bootstrapGreetingCacheRepository: BootstrapGreetingCacheRepositoryPort;
  conversationRepository: ConversationRepositoryPort;
  messageRepository: MessageRepositoryPort;
  connectorRegistry: ConnectorRegistry;
  connectorManagementService: ConnectorManagementPort;
  connectorIngestionPort: ConnectorIngestionPort;
  connectorSourceDirectory: ConnectorSourceDirectory;
  connectorDb: Database;
  chatInferencePipeline: ModelInferencePipeline;
  agentWizardService: AgentWizardService;
  onboardingService: OnboardingService;
  operatorCopilotService: OperatorCopilotService;
  /** Published beside the copilot prompt so the eval suite observes the same context a turn is given. */
  copilotContextContributors: ReadonlyArray<CopilotContextContributor>;
  copilotEmptyStateService: CopilotEmptyStateService;
  /**
   * The three pieces the copilot turn is assembled from, published alongside the service so the
   * behavioural eval suite can drive a real turn through the same catalog, prompt, and runner
   * rather than assembling a parallel copilot that nobody talks to.
   */
  copilotToolCatalog: ReadonlyArray<CopilotToolDescriptor>;
  /** The Ray proposal target types this deployment stores, reads, and applies: first-party and contributed. */
  copilotProposalTargetTypes: CopilotProposalTargetTypeSet;
  copilotCapabilityRunner: AgenticCapabilityRunner;
  copilotPrompt: string;
  copilotWorkspaceRouteKeyResolver: CopilotWorkspaceRouteKeyResolver;
  qualitySignalsService: QualityTurnsService;
  audiencePulseService: AudiencePulsePort;
  copilotRepository: CopilotRepositoryPort & CopilotVersionedProposals;
  crawlerProvider: {
    fetchPageWithScreenshot(url: string, options?: {
      signal?: AbortSignal;
      validateNavigationUrl?: (url: string) => Promise<void> | void;
      [key: string]: unknown;
    }): Promise<{
      url: string;
      title: string | null;
      text: string;
      links: string[];
      screenshot: Uint8Array | null;
      faviconUrl: string | null;
    }>;
    crawlSite(params: {
      baseUrl: string;
      pageLimit: number;
      seedPendingUrls?: string[];
      includeBaseUrl?: boolean;
      signal?: AbortSignal;
    }): Promise<Array<{
      url: string;
      title: string | null;
      text: string;
      status: string;
      links?: string[];
      httpStatus?: number | null;
      error?: string | null;
    }>>;
    isBrowserTransportAvailable(): Promise<boolean>;
  };
  assertPublicWebsiteUrl: (url: string) => Promise<void>;
  websiteCrawlerLimits: {
    defaultLimit: number;
    maxLimit: number;
  };
  operatorMcpAuthorizationService?: OperatorMcpAuthorizationService;
  operatorMcpCredentialValidationService?: OperatorMcpCredentialValidationService;
  operatorMcpGrantService: OperatorMcpGrantService;
  operatorMcpReadiness: Promise<boolean>;
  operatorMcpClientResolver: { resolve(clientId: string, redirectUri: string): Promise<PersistedOperatorMcpClient> };
  operatorMcpApplicationService?: OperatorMcpApplicationService;
}
