// First: Zod 4 gives `.openapi()` only to schemas built after this runs; other packages load this harness too.
import "../../src/app/http/openapi/zodOpenApiExtension.js";
import { createAgentBundleServices } from "../../src/app/composition/agentBundleComposition.js";
import { createWebsiteRecrawlComposition } from "../../src/app/composition/websiteRecrawl.js";
import { createCopilotContext } from "../../src/app/composition/copilotContext.js";
import { conversationAttributeEditAudit } from "../../src/app/composition/conversationAttributeEdits.js";
import { createDefaultApplicationComposition } from "../../src/app/composition/defaultComposition.js";
import { chatTurnQueuedActionTypes } from "../../src/app/composition/applicationModule.js";
import { createAgentPublicProfileComposition } from "../../src/app/composition/agentDiscovery.js";
import {
  createVoiceChannelComposition,
  createVoiceRecordingComposition,
  createVoiceRuntimeConnectionComposition,
  createVoiceRuntimeProvisioners,
  createVoiceSessionStartComposition,
  keepVoiceRuntimesInStepWithAgents,
  refreshEmbedConfigsOnVoiceReadinessChange,
} from "../../src/app/composition/voiceChannel.js";
import { createDefaultVisitorGeoResolver } from "../../src/app/composition/visitorGeoResolver.js";
import { buildStarterPackDraftService } from "../../src/app/composition/agentStarterPackComposition.js";
import { StarterPackApplyService } from "../../src/modules/agentStarterPack/public.js";
import { createInMemoryStarterPackApply } from "./inMemoryStarterPackApplyUnitOfWork.js";
import { LlmResponseLanguageDetector } from "../../src/shared/services/responseLanguageDetector.js";
import { createChatReadiness, type ChatPipelineProbe } from "../../src/shared/infra/llm/chatReadiness.js";
import { ProviderConfigurationError } from "../../src/shared/infra/llm/providerTypes.js";
import { InMemoryAgentBundleImportRepository } from "./inMemoryAgentBundleImports.js";
import { setTimeout as delay } from "node:timers/promises";

import request from "supertest";
import { createApp } from "../../src/app/server/createApp.js";
import { connectorEncryptionKeys, type Env } from "../../src/app/config/env.js";
import { createMailAccountInvitationNotifier } from "../../src/app/composition/accountInvitationNotifier.js";
import { createConversationOperatorDirectory } from "../../src/app/composition/conversationOperatorDirectory.js";
import { createTeammateLabelReader } from "../../src/app/composition/teammateLabelReader.js";
import { createConversationActivityComposition } from "../../src/app/composition/conversationActivity.js";
import { EventSubscriptionService, WorkspaceEventLog } from "../../src/modules/workspaceEventLog/public.js";
import { InMemoryWorkspaceEventLogStore } from "./inMemoryWorkspaceEventLog.js";
import { InMemoryWorkspaceEventSubscriptionStore, taggingSealer } from "./inMemoryWorkspaceEventSubscriptions.js";
import { createMailService } from "../../src/modules/mail/public.js";
import { randomUUID } from "node:crypto";
import type { ConversationRoutineStore, RoutineState } from "@radioso/conversation-contract";
import type { DirectiveFiringState, DirectiveStateStore } from "../../src/modules/directives/public.js";

import { AccountAccessService } from "../../src/modules/account/services/accountAccessService.js";
import { AccessGrantService, DefaultOriginMatcher } from "../../src/modules/accessGrants/public.js";
import { AccountInvitationService } from "../../src/modules/account/services/accountInvitationService.js";
import { ApprovalDecisionService } from "../../src/modules/approvals/public.js";
import { AuthService } from "../../src/modules/auth/services/authService.js";
import { EmailVerificationService } from "../../src/modules/auth/services/emailVerificationService.js";
import { AuthFunnelService } from "../../src/modules/auth/services/authFunnelService.js";
import { SessionSignOutService } from "../../src/modules/auth/services/sessionSignOutService.js";
import { PasswordResetService } from "../../src/modules/auth/services/passwordResetService.js";
import { ChatBootstrapService } from "../../src/modules/chat/services/chatBootstrapService.js";
import { ReviewTurnAuditReader } from "../../src/modules/chat/contracts/index.js";
import { RevisionGreetingStarterPromptReader } from "../../src/modules/chat/services/agentStarterPromptReader.js";
import {
  createRouteScopedDirectiveSteering,
  InMemoryConversationTurnRegistry,
  LoggingConversationTurnInterruptionObserver,
  RoutineNextStepSelector,
  RoutineRegistry,
  RoutineStepRenderer,
  type RoutineRegistration,
  type WorkbenchReplayRunner,
} from "../../src/modules/chat/composition.js";
import { ChatService, type ChatGateway, type ChatRoutineProvider, type ChatServiceOptions } from "../../src/modules/chat/services/chatService.js";
import type { TurnRouter } from "../../src/modules/chat/services/turnRouter.js";
import { BackgroundJobRuntime } from "../../src/shared/background-jobs/index.js";
import { PeriodicTaskRunner } from "../../src/app/composition/periodicTaskRunner.js";
import { createConversationEngine, DefaultRoutineRunner } from "@radioso/conversation-engine";
import { scopeTag } from "@radioso/conversation-defaults";
import { buildChatTurnRuntime } from "../../src/modules/chat/services/chatTurnRuntime.js";
import { createReplyBlocksComposition } from "../../src/app/composition/replyBlocks.js";
import { composeReplyImageLookup } from "../../src/app/composition/toolImages.js";
import type { ToolImageLookup } from "../../src/modules/toolImages/composition.js";
import { InMemoryDocumentImages } from "./inMemoryDocumentImages.js";
import { InMemoryDocumentImageRows } from "./inMemoryDocumentImageRows.js";
import { addressedDocumentImageListing } from "../../src/app/composition/documentImageCapture.js";
import { publicApiBaseUrl } from "../../src/app/composition/publicApiBase.js";
import { createReplyImageUrls } from "../../src/app/http/routes/replyImageAddress.js";
import { createSkillOutcomeCapabilityProvider } from "../../src/modules/chat/services/chatAnswerPresenter.js";
import { RetrievalTurnController } from "../../src/modules/chat/services/retrievalTurnDispatch.js";
import { AssistantChatService } from "../../src/modules/chat/services/assistantChatService.js";
import { ItemSelectionTurns } from "../../src/modules/chat/services/replyBlocks/itemSelectionTurn.js";
import { VisitorImageService } from "../../src/modules/visitorImages/composition.js";
import type { VisitorImageReader } from "../../src/modules/visitorImages/domain.js";
import { createChatModelImageReading, createVisitorImageAvailability, visitorImageAudit, visitorImageObjectStore } from "../../src/app/composition/visitorImages.js";
import { InMemoryVisitorImageStore } from "./inMemoryVisitorImages.js";
import {
  type VoiceRecordingStore,
  type VoiceRecordingsLeftAtVendorReader,
  type VoiceRuntimeConnection,
  type VoiceRuntimeConnectionStore,
  type VoiceSessionRef,
  type VoiceSessionStartLookup,
  type VoiceSessionStartRegistry,
  type VoiceSessionStore,
  type VoiceSessionVendorAgent,
  type VoiceSessionVisitor,
  type VoiceTestChatBindingLookup,
  type VoiceTestChatSubject,
  runtimeCredentialCheckOver,
} from "../../src/modules/voiceChannel/public.js";
import { AssistantHistoryService } from "../../src/modules/chat/services/assistantHistoryService.js";
import {
  AgentRevisionRuntimeResolver,
  AgentRevisionService,
  AgentService,
  AgentSurfaceExtensionRegistry,
  AuthoredDirectiveService,
  createRoutineScopedReferenceGuard,
  DirectiveAuthorService,
  serializeAuthoredDirectivesWithIds,
  type AgentPublicationReader,
  type AgentRecord,
  type AgentRevision,
  type AgentRevisionRuntimeReaderPort,
} from "../../src/modules/agents/public.js";
import type { TestExecutionService } from "../../src/modules/test-execution/testExecution.js";
import type { RevisionEvalRunService } from "../../src/modules/eval/services/revisionEvalRun.js";
import { createAgentToolCatalog, createDirectInvocationTurnPorts, createRoutineTurnReporter, ProbeRoutineReader, RoutineDefinitionService, RoutineDraftAssistService, selectCanonicalRoutineDefinitions, type AgentToolCatalogPort } from "../../src/modules/routines/public.js";
import { InMemoryAgentRevisionRepository } from "./agentRevisionFakes.js";
import { toDefaultRetrieveSkillConfig, type AgentRepositoryPort } from "../../src/db/repositories/agentRepository.js";
import {
  type ComposedDecline,
  type FallbackReplyComposer,
} from "../../src/modules/chat/services/fallbackReplyComposer.js";
import { ChatHistoryService } from "../../src/modules/chat/services/chatHistoryService.js";
import { DocumentDeletionService } from "../../src/modules/documents/services/documentDeletionService.js";
import { DocumentIngestionService } from "../../src/modules/documents/services/documentIngestionService.js";
import { DocumentViewService } from "../../src/modules/documents/services/documentViewService.js";
import type { PageReadingStore } from "../../src/modules/documents/domain/pageReading/pageReadingStore.js";
import { DocumentReviewedOperationService } from "../../src/modules/documents/services/documentReviewedOperationService.js";
import { DocumentImportService } from "../../src/modules/documents/services/documentImportService.js";
import { DocumentSearchHistoryService } from "../../src/modules/documents/services/documentSearchHistoryService.js";
import { DocumentSearchService } from "../../src/modules/documents/services/documentSearchService.js";
import { DocumentProcessingService } from "../../src/modules/documents/services/documentProcessingService.js";
import { DocumentProcessingWorker } from "../../src/modules/documents/services/documentProcessingWorker.js";
import { DocumentSourceContentService } from "../../src/modules/documents/services/documentSourceContentService.js";
import { DocumentSourceRecrawlService } from "../../src/modules/documents/services/documentSourceRecrawlService.js";
import { DocumentSourceReprocessService } from "../../src/modules/documents/services/documentSourceReprocessService.js";
import { WorkspaceIngestionReprocessService } from "../../src/modules/documents/services/workspaceIngestionReprocessService.js";
import { ChunkingStrategyRegistry } from "../../src/modules/retrieval/domain/chunking/chunkingStrategyRegistry.js";
import { FixedWindowChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/fixedWindowChunkingStrategy.js";
import { RecursiveTextChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/recursiveTextChunkingStrategy.js";
import { StructuredSemanticChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/structuredSemanticChunkingStrategy.js";
import { ChonkieChunkingProvider } from "../../src/modules/retrieval/infra/chonkieChunkingProvider.js";
import type { LexicalSearchPort } from "../../src/modules/retrieval/infra/lexicalSearch.js";
import { lexicalSearchStub } from "./lexicalSearchStub.js";
import { CandidatePreparationService } from "../../src/modules/retrieval/services/candidatePreparationService.js";
import { ConversationContextService } from "../../src/modules/retrieval/services/conversationContextService.js";
import { PromptBuilder } from "../../src/modules/retrieval/services/promptBuilder.js";
import { PromptContextSelectorService } from "../../src/modules/retrieval/services/promptContextSelectorService.js";
import {
  QueryRewriteService,
  type QueryRewriteGateway,
  type TriggerAnalysisGateway,
} from "../../src/modules/retrieval/services/queryRewriteService.js";
import { RerankService, type RerankGateway } from "../../src/modules/retrieval/services/rerankService.js";
import { RetrievalPipelineService } from "../../src/modules/retrieval/services/retrievalPipelineService.js";
import { RetrievalExecutionTelemetryService } from "../../src/modules/retrieval/services/retrievalExecutionTelemetryService.js";
import { createAgentRetrievalScopeResolver } from "../../src/app/composition/agentRetrievalScope.js";
import { RetrievalAnswerService } from "../../src/modules/retrieval/services/retrievalAnswerService.js";
import { RetrievalSearchService } from "../../src/modules/retrieval/services/retrievalSearchService.js";
import {
  EmbeddingGenerationService,
  type EmbeddingGenerationGateway,
} from "../../src/modules/embeddingProfiles/public.js";
import { streamResult, textResult } from "./llmStubs.js";
import { IngestionSettingsService } from "../../src/modules/settings/services/ingestionSettingsService.js";
import { DocumentTypeCatalogService } from "../../src/modules/documentTypes/composition.js";
import { MetadataFieldSuggestionService } from "../../src/modules/settings/services/metadataFieldSuggestionService.js";
import { MetadataRuleFieldReferenceService } from "../../src/modules/retrieval/services/metadataRuleFieldReferenceService.js";
import type {
  EmbeddingModelTransitionPort,
  EmbeddingModelTransitionState,
} from "../../src/modules/settings/contracts/services.js";
import { PlatformSettingsService } from "../../src/modules/settings/services/platformSettingsService.js";
import { ProductDocsService } from "../../src/modules/productDocs/public.js";
import type { RetrievedChunk, VectorSearchPort } from "../../src/modules/retrieval/public.js";
import type { QueryEmbeddingPort } from "../../src/modules/embeddingProfiles/contracts/embeddingConsumers.js";
import type { VectorCandidateSearchPort } from "../../src/modules/retrieval/domain/vectorAdapter.js";
import type { ChunkCandidateHydratorPort } from "../../src/modules/retrieval/infra/chunkCandidateHydrator.js";
import { WorkspaceService } from "../../src/modules/workspace/services/workspaceService.js";
import { WorkspaceSummaryService } from "../../src/modules/workspace/services/workspaceSummaryService.js";
import { fixedSetupOutcomes } from "./setupSignals.js";
import { inMemoryOnboardingService } from "./inMemoryOnboarding.js";
import type { OnboardingService } from "../../src/modules/onboarding/public.js";
import { InMemoryWorkspaceSetupStateRepository } from "./inMemoryWorkspaceSetupState.js";
import { WorkspaceSessionService } from "../../src/modules/auth/services/workspaceSessionService.js";
import {
  ApiPrincipalAuthenticator,
  CredentialExpiryWarningService,
  PersonalCredentialService,
  ServiceAccountService,
} from "../../src/modules/machineAccess/public.js";
import { ConnectorRegistry } from "../../src/modules/connectors/services/connectorRegistry.js";
import { ConnectorManagementService } from "../../src/modules/connectors/services/connectorManagementService.js";
import { createConnectorChatPort } from "../../src/modules/connectors/services/connectorChatPort.js";
import { AbuseControlService } from "../../src/modules/security/services/abuseControlService.js";
import { WorkspaceProviderCredentialsService } from "../../src/modules/security/credentials/services/workspaceProviderCredentialsService.js";
import { McpConnectionService } from "../../src/modules/externalSkills/services/mcpConnectionService.js";
import { ExternalSkillDefinitionService } from "../../src/modules/externalSkills/services/externalSkillDefinitionService.js";
import { OauthConnectionService, StaticOauthProviderRegistry } from "../../src/modules/integrationOauth/public.js";
import {
  CustomerEmailConnectionService,
  CustomerEmailOAuthService,
  EmailSkillDefinitionService,
  MockCustomerEmailProviderAdapter,
  StaticCustomerEmailProviderRegistry,
} from "../../src/modules/customerEmail/public.js";
import { WebhookSkillDefinitionService } from "../../src/modules/webhookSkills/public.js";
import {
  SlackInstallationService,
  buildSlackOauthProviderDefinition,
  slackBotScopes,
  type SlackOauthMetadata,
} from "../../src/modules/slack/public.js";
import {
  InMemoryMcpConnectionRepository,
  InMemoryExternalSkillDefinitionRepository,
  createMockToolServiceFactory,
} from "./inMemoryExternalSkills.js";
import { InMemoryOauthConnectionRepository } from "./inMemoryOauthConnections.js";
import { InMemoryCustomerEmailConnectionRepository } from "./inMemoryCustomerEmailConnections.js";
import { InMemoryIntegrationConnectionRepository } from "./inMemoryIntegrationConnections.js";
import {
  InMemorySlackBindingRepository,
  InMemorySlackInstallationRepository,
} from "./inMemorySlack.js";
import { InMemoryEmailSkillDefinitionRepository } from "./inMemoryEmailSkillDefinitions.js";
import { InMemoryEmailSkillActivityRepository } from "./inMemoryEmailSkillActivity.js";
import { InMemoryWebhookSkillDefinitionRepository } from "./inMemoryWebhookSkillDefinitions.js";
import { InMemorySlackSkillDefinitionRepository } from "./inMemorySlackSkillDefinitions.js";
import { InMemoryAgentSkillRepository } from "./inMemoryAgentSkills.js";
import { SlackSkillDefinitionService } from "../../src/modules/slackSkills/public.js";
import type { WorkspaceInvalidationPublisher } from "@radioso/workspace-invalidation-contract";
import {
  ConversationOwnershipService,
  OperatorIdentityResolver,
  OperatorReplyService,
} from "../../src/modules/handoff/public.js";
import { AgentRetrievalAuthoringService, AgentSkillsService } from "../../src/modules/agentSkills/public.js";
import { createDefaultSkillCapabilityRegistry } from "../../src/modules/skills/capabilityRegistry.js";
import { MANUALLY_ADDED_DOCUMENTS_SOURCE_ID } from "../../src/modules/documents/contracts/index.js";
import {
  DefaultWebhookDestinationAdapter,
  WebhookDestinationService,
} from "../../src/modules/webhooks/public.js";
import { WorkspaceLlmCapabilitySettingsService } from "../../src/modules/settings/services/workspaceLlmCapabilitySettingsService.js";
import { buildAnalyticsSinks } from "../../src/shared/analytics/buildAnalyticsSinks.js";
import { ProductAnalyticsService } from "../../src/shared/analytics/productAnalyticsService.js";
import { buildErrorSinks } from "../../src/shared/errors/buildErrorSinks.js";
import { ErrorReportingService } from "../../src/shared/errors/errorReportingService.js";
import { createLogger } from "../../src/shared/observability/logger.js";
import { DeliveryFailureDecisions } from "../../src/modules/customerReplyDelivery/public.js";
import { createInMemoryDeliveryFailures } from "./inMemoryDeliveryFailures.js";
import { TtlRetentionWorker } from "../../src/shared/domain/ttlRetentionWorker.js";
import { loadPromptTemplate } from "../../src/shared/infra/prompts/promptLoader.js";
import {
  AgentTurnProbeService,
  EvalCaseCaptureService,
  EvalCaseReplayService,
  CopilotRetentionWorker,
  EvalSuiteProbeService,
  firstPartyCopilotProposalTargetTypes,
  OperatorCopilotService,
  RetrievalProbeService,
  TestChatService,
  type CopilotReplayEvidenceRecord,
  type CopilotReplayEvidenceRepositoryPort,
} from "../../src/modules/operatorCopilot/public.js";
import {
  AgenticCapabilityRunner,
  DefaultAgentRuntime,
  TextRoutedToolCallingGateway,
} from "../../src/shared/agent-runtime/index.js";
import { createCopilotToolCatalog, createCopilotWorkspaceRouteKeyResolver } from "../../src/app/composition/copilotToolCatalog.js";
import { createAgentGreetingCopilotProposalAdapter, createAgentSettingCopilotProposalAdapter, createAgentSkillCopilotProposalAdapter, createContextVariableCopilotProposalAdapter, createDirectiveCopilotProposalAdapter, createRoutineCopilotProposalAdapter } from "../../src/modules/operatorCopilot/proposalAdapters.js";
import {
  NoticeReceiptTokenSigner,
  NoticeReceipts,
  NoticeTestService,
  noticeTestRefusalError,
  NotificationDeliveryReader,
  TestNoticeAdmission,
} from "../../src/modules/operatorNotifications/public.js";
import { createAgentPublicationProposalAdapter } from "../../src/modules/operatorCopilot/agentPublicationProposalAdapter.js";
import { createDocumentCopilotProposalAdapter } from "../../src/modules/operatorCopilot/documentProposalAdapter.js";
import { createIngestionSettingsCopilotProposalAdapter } from "../../src/modules/operatorCopilot/ingestionSettingsProposalAdapter.js";
import { createWorkspaceSettingCopilotProposalAdapter } from "../../src/modules/operatorCopilot/workspaceSettingProposalAdapter.js";
import { createPrivacySettingCopilotProposalAdapter } from "../../src/modules/operatorCopilot/privacySettingProposalAdapter.js";
import { createTimeZoneSettingCopilotProposalAdapter } from "../../src/modules/operatorCopilot/timeZoneSettingProposalAdapter.js";
import { PrivacySettingsService, type PrivacySettings } from "../../src/modules/privacy/public.js";
import { TimeZoneSettingsService } from "../../src/modules/settings/public.js";
import { createWebsiteCrawlCopilotProposalAdapter } from "../../src/modules/operatorCopilot/websiteCrawlProposalAdapter.js";
import type { CopilotHeldReplyQueuePort } from "../../src/modules/operatorCopilot/tools/escalationSources.js";
import { assertPublicWebsiteUrl, normalizeBaseUrl } from "../../src/modules/websiteCrawler/public.js";
import { createAgentCopilotProposalAdapter } from "../../src/modules/operatorCopilot/agentProposalAdapter.js";
import { WebsiteAnalysisProbeService } from "../../src/modules/operatorCopilot/services/websiteAnalysisProbeService.js";
import { AgentWizardService } from "../../src/modules/agentWizard/service.js";
import { createCopilotDocumentAuthoringPort, createCopilotWorkspaceAccountResolver, createCopilotWorkspaceSettingPort } from "../../src/app/composition/copilotToolCatalog.js";
import { createPublishedRoutineRegistrationSource } from "../../src/app/composition/routineDefinitionSource.js";
import { buildTelemetrySinks } from "../../src/shared/observability/telemetry/buildTelemetrySinks.js";
import { TelemetryService } from "../../src/shared/observability/telemetry/telemetryService.js";
import type { AppDependencies } from "../../src/app/server/types.js";
import type { RealtimeRolloutPolicy } from "../../src/modules/realtime/domain/realtimeRolloutPolicy.js";
import { badRequest, conflict, notFound } from "../../src/shared/domain/errors.js";
import { DATA_SUBJECT_EXPORT_FORMAT, DATA_SUBJECT_EXPORT_FORMAT_VERSION } from "../../src/modules/privacy/public.js";
import { apiPrincipalRouteInventory } from "../../src/app/http/apiPrincipalRoutePolicy.js";
import { requestSourceDigestPort } from "../../src/app/http/middleware/requestSource.js";
import type {
  AgentContextVariableEnablement,
  ContextValueWriter,
  ContextValueWriterKind,
  ContextVariable,
  ContextVariableScope,
  ContextVariableValue,
  ResolvedVariableInput,
  AgentContextVariableEnablementRecord,
  ApplyContextVariableProposalInput,
  ApplyContextVariableProposalResult,
  ContextVariableCreateRecord,
  ContextVariableRepositoryPort,
  ContextVariableUpdateRecord,
} from "../../src/modules/context-variables/public.js";
import { ContextVariableService, ConversationAttributeEditService, ConversationAttributeService, mayOverwrite } from "../../src/modules/context-variables/public.js";
import type {
  ConversationAttributeEditReads,
  ConversationAttributeReadPort,
  ConversationScope,
  EditedConversation,
  StoredConversationAttributeValue,
} from "../../src/modules/context-variables/public.js";
import {
  EvalCaseService,
  EvalMessageCaseService,
  EvalRunService,
  EvalSuiteService,
  EvalSnapshotService,
  type EvalRunOverrides,
} from "../../src/modules/eval/composition.js";
import { createInMemoryEvalRepository } from "./inMemoryEvalRepository.js";
import { ApplicationModuleCoordinator, createApplicationExtensionRegistry } from "../../src/app/composition/applicationModule.js";
import {
  createDefaultAgentSkillSettingsRegistry,
  createRetrievalSkillSettingsResolver,
  createSystemRetrievalDefaultsProvider,
} from "../../src/app/composition/index.js";
import { DefaultAllowCapabilityPolicy, registeredCapabilityNames } from "../../src/shared/domain/capabilityPolicy.js";
import { NoopDocumentCapacityReadPort, NoopUsageLimitPolicy, type UsageLimitPolicy } from "../../src/shared/domain/usageLimitPolicy.js";
import { NoopManagedModelPolicy, type ManagedModelPolicy } from "../../src/shared/domain/managedModelPolicy.js";
import { WorkspaceLlmCapabilityResolver } from "../../src/app/composition/workspaceLlmCapabilityResolver.js";
import { PlatformAwareWorkspaceModelAvailability } from "../../src/app/composition/workspaceModelAvailability.js";
import { resolveLlmConfig } from "../../src/shared/infra/llm/providerConfig.js";
import { resolveWorkspaceManagedLlmModels } from "../../src/shared/infra/llm/workspaceManagedModels.js";
import { NoopUsageEventRecorder } from "../../src/shared/domain/usageEventRecorder.js";
import {
  noopOrganizationCreationGuard,
  type OrganizationCreationGuard,
} from "../../src/shared/domain/organizationCreationGuard.js";
import {
  ChainedPublicChatActionAdvertiser,
  NoopPublicChatActionAdvertiser,
  type PublicChatActionAdvertiserPort,
} from "../../src/modules/chat/services/publicChatActionAdvertiser.js";
import {
  ConfiguredContactDeliveryResolver,
  ConversationIngestService,
  InMemoryPublicConversationEventBus,
  type PublicConversationEventBus,
  OperatorNoticeDestinationsReader,
  ProbeConversationReader,
  WorkspaceOwnerContactRecipientResolver,
} from "../../src/modules/chat/composition.js";
import { NoopContactHistoryProvider, type ContactHistoryProviderPort } from "../../src/modules/chat/services/contactHistoryProvider.js";
import type { AnswerFeedbackHistoryProviderPort } from "../../src/modules/chat/services/answerFeedbackHistoryProvider.js";
import {
  createDefaultSkillCatalogRegistry,
  SkillAuthoringCatalogService,
  SkillCatalogService,
  SkillExecutorRegistry,
} from "../../src/modules/skills/public.js";
import type { AgentSkillTurnSkillProvider } from "../../src/modules/chat/services/agentSkillTurnSkillProvider.js";
import { createAgentSkillTurnSkillProvider } from "../../src/app/composition/builtIn/agentSkillTurnSkillProvider.js";
import type { ApplicationRouteMount } from "../../src/app/composition/applicationModule.js";
import type { AbuseControlRepositoryPort } from "../../src/modules/security/contracts/abuseControl.js";
import {
  createAuditService,
  InMemoryAuditEventRepository,
  InMemoryDocumentTypeCatalogRepository,
  InMemoryBootstrapGreetingCacheRepository,
  InMemoryAccountRepository,
  InMemoryAccountInvitationRepository,
  InMemoryAccountMembershipRepository,
  InMemoryUserRepository,
  InMemoryWorkspaceGrantRepository,
  InMemoryChunkRepository,
  InMemoryConversationRepository,
  InMemoryCutReplyStore,
  InMemoryVisitorProfileRepository,
  InMemoryDocumentRepository,
  InMemoryDocumentSourceRepository,
  InMemoryWebsiteMissingPageStore,
  InMemoryWebsiteRecrawlRepository,
  InMemoryDocumentStorage,
  InMemoryDocumentProcessingJobRepository,
  InMemoryIngestionSettingsRepository,
  InMemoryHistoryItemsRepository,
  type ConversationValueMatcher,
  InMemoryMessageRepository,
  InMemoryActionOutbox,
  InMemoryConversationActivityStore,
  InMemoryConversationOwnershipRepository,
  InMemoryRetrievalSettingsRepository,
  InMemoryFederatedIdentityRepository,
  InMemorySessionRepository,
  InMemoryEmailVerificationTokenRepository,
  InMemoryAuthFunnelRepository,
  InMemoryPasswordResetTokenRepository,
  InMemoryWorkspaceRepository,
  InMemoryAgentRepository,
  InMemoryConnectorDatabase,
  InMemoryAbuseControlRepository,
  InMemoryAccessGrantRepository,
  InMemoryAgentConverseSessionMappingRepository,
  InMemoryAccessGrantLifecycleUnitOfWork,
  InMemoryWorkspaceProviderCredentialsRepository,
  InMemoryWebhookDestinationRepository,
  InMemoryRoutineDefinitionRepository,
} from "./fakes.js";
import { InMemoryApiConnectionRepository } from "./inMemoryApiConnections.js";
import { InMemorySkillTargetUses } from "./skillTargetUses.js";
import { ApiConnectionService, type ApiRequestSender } from "../../src/modules/apiRequestSkills/public.js";
import { InMemoryCopilotRepository } from "./inMemoryCopilotRepository.js";
import { InMemoryMachineAccessRepository } from "./inMemoryMachineAccess.js";
import { InMemoryOrganizationProvisioner } from "./organizationProvisioner.js";
import {
  bindClusteringEmbeddingPort,
  bindDocumentEmbeddingPort,
} from "./embeddingPorts.js";
import { noContributedCopilotProposals } from "../../src/modules/operatorCopilot/proposalContribution.js";

export const createTestEnv = (): Env => ({
  NODE_ENV: "test",
  PORT: 8080,
  RADIOSO_RELEASE: "development",
  RADIOSO_COMMIT: "unknown",
  OBSERVABILITY_ENABLED: true,
  OBSERVABILITY_SERVICE_NAME: "radioso-api",
  OBSERVABILITY_ENVIRONMENT: "test",
  OBSERVABILITY_VERSION: "test",
  METRICS_ENABLED: false,
  METRICS_PATH: "/metrics",
  METRICS_AUTH_TOKEN: undefined,
  SLACK_INBOUND_EVENT_RETENTION_DAYS: 7,
  EXTERNAL_MCP_TOOL_CALL_TIMEOUT_MS: 30_000,
  LLM_MAX_CONCURRENT_TURN_CALLS: 64,
  ANSWER_COVERAGE_SHADOW_ASSESSOR_ENABLED: true,
  OTEL_ENABLED: false,
  OTEL_EXPORTER_OTLP_ENDPOINT: undefined,
  OTEL_LOGS_ENABLED: false,
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: undefined,
  OTEL_EXPORTER_OTLP_LOGS_AUTH_BEARER: undefined,
  OTEL_LOGS_MIN_LEVEL: undefined,
  PRODUCT_ANALYTICS_SINKS: "audit",
  ERROR_SINKS: "audit",
  OPS_EVENT_WEBHOOK_URL: undefined,
  OPS_EVENT_WEBHOOK_SECRET: undefined,
  OPS_EVENT_WEBHOOK_EVENTS: undefined,
  OPS_EVENT_WEBHOOK_MIN_ERROR_SEVERITY: "error",
  OPS_EVENT_WEBHOOK_QUEUE_LIMIT: 500,
  NOTIFICATION_RECIPIENT_CONFIRMATION_ENABLED: true,
  GOOGLE_CLOUD_PROJECT: "radioso-test",
  DATABASE_URL: "postgres://test:test@localhost:5432/test",
  DB_POOL_MAX: 10,
  DB_POOL_IDLE_TIMEOUT_MS: 30_000,
  DB_POOL_CONNECTION_TIMEOUT_MS: 5_000,
  DB_STATEMENT_TIMEOUT_MS: 15_000,
  DB_QUERY_TIMEOUT_MS: 20_000,
  DB_MIGRATION_LOCK_TIMEOUT_MS: 10_000,
  DB_MIGRATION_STATEMENT_TIMEOUT_MS: 25_000,
  OPENAI_API_KEY: "test-key",
  OPENAI_CHAT_MODEL: "gpt-5-mini",
  OPENAI_DATA_RESIDENCY: "global",
  OPENAI_VECTOR_MODEL: "text-embedding-3-small",
  LLM_PROVIDER: "openai",
  SESSION_COOKIE_NAME: "radioso_session",
  SESSION_COOKIE_SECRET: "0123456789abcdef0123456789abcdef",
  WORKSPACE_TOKEN_SECRET: "fedcba9876543210fedcba9876543210",
  PUBLIC_CHAT_SESSION_SECRET: "00112233445566778899aabbccddeeff",
  SESSION_TTL_HOURS: 168,
  AUTH_AUTO_VERIFY_EMAIL: false,
  AUTH_EXPOSE_EMAIL_VERIFICATION_LINK: false,
  AUTH_PENDING_REGISTRATION_TTL_MINUTES: 15,
  AUTH_RATE_LIMIT_WINDOW_MS: 60_000,
  AUTH_RATE_LIMIT_MAX_ATTEMPTS: 10,
  PASSWORD_RESET_TOKEN_TTL_MINUTES: 30,
  EMAIL_VERIFICATION_TOKEN_TTL_MINUTES: 30,
  UPLOAD_RATE_LIMIT_MAX_ATTEMPTS: 20,
  WORKSPACE_RATE_LIMIT_MAX_ATTEMPTS: 30,
  EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS: 60_000,
  EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS: 60,
  COPILOT_PROBE_BUDGET_PER_TURN: 3,
  COPILOT_CONVERSATION_RETENTION_DAYS: 90,
  AGENT_TEST_EXECUTION_RETENTION_DAYS: 0,
  AGENT_REVISION_EVAL_RUN_RETENTION_DAYS: 0,
  AGENT_BUNDLE_IMPORT_ORPHAN_AGE_MS: 15 * 60 * 1_000,
  PUBLIC_CHAT_RATE_LIMIT_WINDOW_MS: 60_000,
  PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 10,
  PUBLIC_CHAT_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: 120,
  PUBLIC_CHAT_SESSION_READ_RATE_LIMIT_MAX_ATTEMPTS: 120,
  PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 600,
  PUBLIC_VOICE_SESSION_START_RATE_LIMIT_MAX_ATTEMPTS: 3,
  PUBLIC_VOICE_SESSION_START_RATE_LIMIT_WINDOW_MS: 600_000,
  PUBLIC_VOICE_SESSION_START_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: 3,
  PUBLIC_VOICE_SESSION_START_WORKSPACE_RATE_LIMIT_MAX_ATTEMPTS: 30,
  PUBLIC_VOICE_SESSION_START_WORKSPACE_RATE_LIMIT_WINDOW_MS: 60_000,
  AGENT_CHANNEL_CHAT_RATE_LIMIT_WINDOW_MS: 60_000,
  AGENT_CHANNEL_CHAT_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: 300,
  AGENT_CHANNEL_CHAT_GRANT_RATE_LIMIT_MAX_ATTEMPTS: 30,
  AGENT_CHANNEL_CHAT_WORKSPACE_RATE_LIMIT_MAX_ATTEMPTS: 300,
  MCP_CONVERSE_SESSION_RATE_LIMIT_WINDOW_MS: 60_000,
  MCP_CONVERSE_SESSION_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: 60,
  MCP_CONVERSE_SESSION_TOKEN_RATE_LIMIT_MAX_ATTEMPTS: 10,
  RADIOSO_TRUSTED_PROXY_HOPS: 0,
  CONNECTOR_ENCRYPTION_KEY: Buffer.from("0123456789abcdef0123456789abcdef").toString("base64"),
  WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK: false,
  DOCUMENT_STORAGE_DRIVER: "local",
  DOCUMENT_STORAGE_LOCAL_PATH: "../.context/test-document-storage",
  DOCUMENT_STORAGE_BUCKET: "test-document-imports",
  DOCUMENT_UPLOAD_MAX_BYTES: 10 * 1024 * 1024,
  WORKER_DISPATCH_DRIVER: "noop",
  WORKER_TASKS_QUEUE_LOCATION: undefined,
  WORKER_TASKS_QUEUE_NAME: undefined,
  WORKER_TASKS_CRAWL_QUEUE_NAME: undefined,
  ACTION_DISPATCH_TASK_QUEUE_NAME: undefined,
  BACKGROUND_JOB_TASK_QUEUE_NAME: undefined,
  WORKER_TASKS_SERVICE_URL: undefined,
  WORKER_TASKS_CRAWL_SERVICE_URL: undefined,
  WORKER_TASKS_INVOKER_SERVICE_ACCOUNT: undefined,
  WORKER_TASK_AUTH_TOKEN: undefined,
  WORKER_AMQP_URL: undefined,
  WORKER_AMQP_QUEUE_NAME: undefined,
  WORKER_AMQP_CRAWL_QUEUE_NAME: undefined,
  WORKER_AMQP_PREFETCH: 1,
  DOCUMENT_PROCESSING_JOB_LEASE_MS: 300_000,
  WEBSITE_CRAWL_JOB_LEASE_MS: 900_000,
  WEBSITE_CRAWL_WORKER_POLL_INTERVAL_MS: 5_000,
  FACET_EXTRACTION_WORKER_POLL_INTERVAL_MS: 5_000,
  FACET_EXTRACTION_WORKER_BATCH_SIZE: 10,
  FACET_EXTRACTION_JOB_LEASE_MS: 300_000,
  WEBSITE_CRAWLER_ENABLED: true,
  APP_BASE_URL: undefined,
  SLACK_OAUTH_CLIENT_ID: undefined,
  SLACK_OAUTH_CLIENT_SECRET: undefined,
  SLACK_SIGNING_SECRET: undefined,
  PUBLIC_CHAT_BASE_URL: "http://localhost:3000/chat",
  PUBLIC_MCP_CONVERSE_URL: "https://mcp.radioso.test/mcp",
  RADIOSO_EDITION: "oss",
  RADIOSO_APPLICATION_MODULES: undefined,
  CHAT_QUICK_REPLY_LANE: "on",
});

interface TestRepositories {
  auditEventRepository: InMemoryAuditEventRepository;
  accessGrantRepository: InMemoryAccessGrantRepository;
  userRepository: InMemoryUserRepository;
  ingestionSettingsRepository: InMemoryIngestionSettingsRepository;
  retrievalSettingsRepository: InMemoryRetrievalSettingsRepository;
  documentRepository: InMemoryDocumentRepository;
  documentSourceRepository: InMemoryDocumentSourceRepository;
  websiteMissingPageStore: InMemoryWebsiteMissingPageStore;
  chunkRepository: InMemoryChunkRepository;
  documentProcessingJobRepository: InMemoryDocumentProcessingJobRepository;
  conversationRepository: InMemoryConversationRepository;
  visitorRepository: InMemoryVisitorProfileRepository;
  workspaceProviderCredentialsRepository: InMemoryWorkspaceProviderCredentialsRepository;
  conversationOwnershipRepository: InMemoryConversationOwnershipRepository;
  conversationActivity: InMemoryConversationActivityStore;
  actionOutbox: InMemoryActionOutbox;
  messageRepository: InMemoryMessageRepository;
  agentRepository: InMemoryAgentRepository;
  agentRevisionRepository: InMemoryAgentRevisionRepository;
  agentSkillRepository: InMemoryAgentSkillRepository;
  routineDefinitionRepository: InMemoryRoutineDefinitionRepository;
  machineAccessRepository: InMemoryMachineAccessRepository;
  workspaceRepository: InMemoryWorkspaceRepository;
}

const unreachableOnboarding = async (): Promise<never> => {
  throw new Error("The test app runs no onboarding thread");
};

const appDependencyMap = new WeakMap<object, AppDependencies>();
const appRepositoryMap = new WeakMap<object, TestRepositories>();
const appRevisionFixtures = new WeakMap<object, PublishedTestAgentRevisionReader>();

/**
 * Contract-test-only immutable release storage. Test agents stay unpublished until
 * a fixture explicitly records a baseline; this mirrors the production resolver's
 * selected-release reads without making chat fall back to mutable authoring rows.
 */
class PublishedTestAgentRevisionReader implements AgentRevisionRuntimeReaderPort, AgentPublicationReader {
  /** The current release per agent; every earlier release stays readable by id, as in Postgres. */
  private readonly current = new Map<string, AgentRevision>();
  private readonly revisionsById = new Map<string, { agentKey: string; revision: AgentRevision }>();

  constructor(
    private readonly contextVariables?: Pick<ContextVariableRepositoryPort, "listByAgent">,
  ) {}

  async publish(agent: AgentRecord, snapshot: { routines?: AgentRevision["snapshot"]["routines"] } = {}): Promise<AgentRevision> {
    const agentKey = this.key(agent.workspaceId, agent.id);
    const previous = this.current.get(agentKey) ?? null;
    const revision: AgentRevision = {
      id: randomUUID(),
      snapshot: {
        customInstruction: agent.customInstruction,
        directives: agent.authoredDirectives ?? [],
        routines: snapshot.routines ?? [],
        contextVariableEnablements: this.contextVariables
          ? await this.contextVariables.listByAgent(agent.workspaceId, agent.id)
          : [],
        // Publishing freezes the agent's photo switch, the draft's value, as a candidate does.
        visitorImagesEnabled: agent.visitorImagesEnabled ?? false,
      },
      sourceDraftGeneration: (previous?.sourceDraftGeneration ?? 0) + 1,
      sourceBasePublishedRevisionId: previous?.id ?? null,
      createdAt: new Date(),
      publishedAt: new Date(),
      publishedVersion: (previous?.publishedVersion ?? 0) + 1,
    };
    this.current.set(agentKey, revision);
    this.revisionsById.set(revision.id, { agentKey, revision });
    return revision;
  }

  async findCurrentPublished(input: { workspaceId: string; agentId: string }): Promise<AgentRevision | null> {
    return this.current.get(this.key(input.workspaceId, input.agentId)) ?? null;
  }

  async isPublished(input: { workspaceId: string; agentId: string }): Promise<boolean> {
    return this.current.has(this.key(input.workspaceId, input.agentId));
  }

  async findRevision(input: { workspaceId: string; agentId: string; revisionId: string }): Promise<AgentRevision | null> {
    const stored = this.revisionsById.get(input.revisionId);
    return stored?.agentKey === this.key(input.workspaceId, input.agentId) ? stored.revision : null;
  }

  private key(workspaceId: string, agentId: string): string {
    return `${workspaceId}:${agentId}`;
  }
}

class TestFallbackReplyComposer implements FallbackReplyComposer {
  async composeNoContext(): Promise<ComposedDecline> {
    return {
      text: "I couldn't find supporting material for that in your workspace documents. If you'd like, try asking about a topic that's covered there.",
      declineReason: "content_gap",
    };
  }
}

class InMemoryRoutineStateStore implements ConversationRoutineStore {
  readonly states = new Map<string, RoutineState>();

  // Mirrors the Postgres store (routineStateRepository.ts): an active lookup never
  // returns a suspended instance, which only the suspended reader sees.
  async loadActive({ sessionId }: { sessionId: string }): Promise<RoutineState | null> {
    const state = this.states.get(sessionId);
    return state?.status === "active" ? state : null;
  }

  async loadSuspended({ sessionId }: { sessionId: string }): Promise<RoutineState | null> {
    const state = this.states.get(sessionId);
    return state?.status === "suspended" ? state : null;
  }

  // Mirrors the Postgres store: a completed instance is what reentry and the
  // activator's suppression list see on the next turn (one row per session).
  async loadCompleted({ sessionId }: { sessionId: string }): Promise<RoutineState[]> {
    const state = this.states.get(sessionId);
    return state?.status === "completed" ? [state] : [];
  }

  async save(state: RoutineState): Promise<void> {
    this.states.set(state.sessionId, state);
  }

  async clear({ sessionId }: { sessionId: string }): Promise<void> {
    this.states.delete(sessionId);
  }
}

class InMemoryDirectiveStateStore implements DirectiveStateStore {
  readonly states = new Map<string, DirectiveFiringState>();

  async load({ sessionId }: { sessionId: string }): Promise<DirectiveFiringState | null> {
    const state = this.states.get(sessionId);
    return state ? { turnSeq: state.turnSeq, firings: { ...state.firings } } : null;
  }

  async save({ sessionId, state }: { sessionId: string; state: DirectiveFiringState }): Promise<void> {
    this.states.set(sessionId, { turnSeq: state.turnSeq, firings: { ...state.firings } });
  }
}

/** A conversation's attributes from the in-memory context-variable store: each variable's most specific value on the rungs. */
class InMemoryConversationAttributeReads implements ConversationAttributeReadPort, ConversationAttributeEditReads {
  constructor(
    private readonly variables: Pick<InMemoryContextVariableRepository, "variables" | "values" | "enablements">,
    private readonly conversations: Pick<InMemoryConversationRepository, "findByIdAndWorkspaceId">,
  ) {}

  async readConversation(workspaceId: string, conversationId: string): Promise<EditedConversation | null> {
    const conversation = await this.conversations.findByIdAndWorkspaceId(conversationId, workspaceId);
    return conversation
      ? {
        keys: { conversationId: conversation.id, chatSessionId: conversation.anonymousSessionId ?? null, verifiedCustomerId: conversation.verifiedCustomerId ?? null },
        classifiedVariableIds: await this.readClassifiedVariableIds(workspaceId, conversationId),
      }
      : null;
  }

  /** The in-memory app runs no WhatsApp channel, so no conversation is with a channel person. */
  async readChannelPersonKey(): Promise<null> {
    return null;
  }

  /** The in-memory app pins no release snapshot of enablements, so the agent's draft stands in for it. */
  async readClassifiedVariableIds(workspaceId: string, conversationId: string): Promise<ReadonlySet<string>> {
    const conversation = await this.conversations.findByIdAndWorkspaceId(conversationId, workspaceId);
    return new Set([...this.variables.enablements.values()]
      .filter((enablement) => enablement.agentId === conversation?.agentId && enablement.source === "classified" && enablement.enabled)
      .map((enablement) => enablement.variableId));
  }

  async readMostSpecificValues(workspaceId: string, scopes: readonly ConversationScope[]): Promise<StoredConversationAttributeValue[]> {
    const rungOf = (value: ContextVariableValue) => scopes.findIndex((scope) => scope.type === value.scope.type && scope.id === value.scope.id);
    const mostSpecific = new Map<string, ContextVariableValue>();
    for (const value of this.variables.values.values()) {
      const held = mostSpecific.get(value.variableId);
      if (value.workspaceId === workspaceId && rungOf(value) >= 0 && (!held || rungOf(value) < rungOf(held))) mostSpecific.set(value.variableId, value);
    }
    return [...mostSpecific.values()].flatMap((value) => {
      const variable = this.variables.variables.get(value.variableId);
      return variable ? [{ variable, value }] : [];
    });
  }

  async findByName(workspaceId: string, name: string): Promise<ContextVariable | null> {
    return [...this.variables.variables.values()].find((variable) => variable.workspaceId === workspaceId && variable.name === name) ?? null;
  }

  /** The history lists' attribute filter: whether the conversation's own value is the filter's key, or, for Not set, whether it has none. */
  readonly holdsValue: ConversationValueMatcher = (filter, conversationId) => {
    const own = [...this.variables.values.values()].find((value) =>
      value.variableId === filter.variableId && value.scope.type === "conversation" && value.scope.id === conversationId);
    return filter.key === null ? own === undefined : own?.data === filter.key;
  };
}

class InMemoryContextVariableRepository implements ContextVariableRepositoryPort {
  readonly variables = new Map<string, ContextVariable>();
  readonly enablements = new Map<string, AgentContextVariableEnablement>();
  readonly values = new Map<string, ContextVariableValue>();

  constructor(
    private readonly agentSkills: Pick<InMemoryAgentSkillRepository, "findById"> | null = null,
  ) {}

  async create(input: ContextVariableCreateRecord): Promise<ContextVariable> {
    const now = new Date();
    const variable: ContextVariable = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      name: input.name,
      description: input.description ?? null,
      valueType: input.valueType,
      options: input.options ?? null,
      trustTier: input.trustTier,
      sensitivity: input.sensitivity,
      defaultSurfacing: input.defaultSurfacing,
      createdAt: now,
      updatedAt: now,
    };
    this.variables.set(variable.id, variable);
    return variable;
  }

  async update(workspaceId: string, id: string, input: ContextVariableUpdateRecord): Promise<ContextVariable | null> {
    const current = await this.get(workspaceId, id);
    if (!current) {
      return null;
    }
    const updated: ContextVariable = {
      ...current,
      ...input,
      description: "description" in input ? input.description ?? null : current.description,
      updatedAt: new Date(),
    };
    this.variables.set(id, updated);
    return updated;
  }

  async delete(workspaceId: string, id: string): Promise<boolean> {
    const current = await this.get(workspaceId, id);
    if (!current) {
      return false;
    }
    this.variables.delete(id);
    for (const key of this.enablements.keys()) {
      if (key.endsWith(`:${id}`)) {
        this.enablements.delete(key);
      }
    }
    for (const key of this.values.keys()) {
      if (key.startsWith(`${id}:`)) {
        this.values.delete(key);
      }
    }
    return true;
  }

  async listByWorkspace(workspaceId: string): Promise<ContextVariable[]> {
    return [...this.variables.values()]
      .filter((variable) => variable.workspaceId === workspaceId)
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  async get(workspaceId: string, id: string): Promise<ContextVariable | null> {
    const variable = this.variables.get(id);
    return variable && variable.workspaceId === workspaceId ? variable : null;
  }

  async upsertEnablement(input: AgentContextVariableEnablementRecord): Promise<AgentContextVariableEnablement> {
    if (input.source === "resolver" && input.resolverSkillId) {
      const variable = this.variables.get(input.variableId);
      const skill = variable && this.agentSkills
        ? await this.agentSkills.findById(variable.workspaceId, input.agentId, input.resolverSkillId)
        : null;
      if (!skill) {
        throw badRequest(`resolverSkillId "${input.resolverSkillId}" does not name an enabled skill on this agent`);
      }
      if (!skill.enabled) {
        throw badRequest(`resolverSkillId "${input.resolverSkillId}" names a skill that is disabled on this agent`);
      }
    }

    const key = this.enablementKey(input.agentId, input.variableId);
    const existing = this.enablements.get(key);
    const now = new Date();
    const enablement: AgentContextVariableEnablement = {
      id: existing?.id ?? randomUUID(),
      agentId: input.agentId,
      variableId: input.variableId,
      source: input.source,
      resolverSkillId: input.resolverSkillId ?? null,
      maxAgeSeconds: input.maxAgeSeconds ?? null,
      resolverTimeoutMs: input.resolverTimeoutMs ?? null,
      surfacing: input.surfacing,
      enabled: input.enabled ?? true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.enablements.set(key, enablement);
    return enablement;
  }

  async deleteEnablement(agentId: string, variableId: string): Promise<boolean> {
    return this.enablements.delete(this.enablementKey(agentId, variableId));
  }

  async listByAgent(workspaceId: string, agentId: string): Promise<AgentContextVariableEnablement[]> {
    return [...this.enablements.values()]
      .filter((enablement) => enablement.agentId === agentId)
      .map((enablement) => ({
        ...enablement,
        variable: this.variables.get(enablement.variableId),
      }))
      .filter((enablement) => enablement.variable?.workspaceId === workspaceId)
      .sort((left, right) => (left.variable?.name ?? "").localeCompare(right.variable?.name ?? ""));
  }

  async upsertValue(variableId: string, scope: ContextVariableScope, data: unknown, writtenBy: ContextValueWriter): Promise<ContextVariableValue | null> {
    const variable = this.variables.get(variableId);
    if (!variable) {
      throw new Error(`Context variable ${variableId} not found`);
    }
    const key = this.valueKey(variableId, scope);
    const existing = this.values.get(key);
    if (!mayOverwrite(existing?.writtenBy ?? null, writtenBy.kind)) {
      return null;
    }
    const value: ContextVariableValue = {
      id: existing?.id ?? randomUUID(),
      workspaceId: variable.workspaceId,
      variableId,
      scope,
      data,
      lastModified: new Date(),
      writtenBy,
    };
    this.values.set(key, value);
    return value;
  }

  async readValue(variableId: string, scope: ContextVariableScope): Promise<ContextVariableValue | null> {
    return this.values.get(this.valueKey(variableId, scope)) ?? null;
  }

  async deleteValue(variableId: string, scope: ContextVariableScope, _deletedBy: ContextValueWriter): Promise<boolean> {
    return this.values.delete(this.valueKey(variableId, scope));
  }

  async deleteValueWrittenBy(
    variableId: string,
    scope: ContextVariableScope,
    writerKinds: readonly ContextValueWriterKind[],
    _deletedBy: ContextValueWriter,
  ): Promise<boolean> {
    const stored = this.values.get(this.valueKey(variableId, scope));
    return stored && writerKinds.includes(stored.writtenBy.kind) ? this.values.delete(this.valueKey(variableId, scope)) : false;
  }

  async hasValues(variableId: string): Promise<boolean> {
    return [...this.values.values()].some((value) => value.variableId === variableId);
  }

  async classifiedEnablementAgentIds(variableId: string): Promise<string[]> {
    return [...this.enablements.values()]
      .filter((enablement) => enablement.variableId === variableId && enablement.source === "classified" && enablement.enabled)
      .map((enablement) => enablement.agentId);
  }

  async resolveForAgent(): Promise<ResolvedVariableInput[]> {
    return [];
  }

  async resolveForEnablements(): Promise<ResolvedVariableInput[]> {
    return [];
  }

  // In-memory analogue of the real repository's transaction: both version guards are checked
  // before either write is applied, so a failing guard never leaves a partial write behind.
  async applyProposal(input: ApplyContextVariableProposalInput): Promise<ApplyContextVariableProposalResult> {
    let variableId = input.variableId;

    if (input.definition && variableId) {
      const current = this.variables.get(variableId);
      if (!current || current.workspaceId !== input.workspaceId) {
        throw conflict("Context variable was updated by another writer; reload before saving again");
      }
      if (input.expectedVariableUpdatedAt && current.updatedAt.getTime() !== input.expectedVariableUpdatedAt.getTime()) {
        throw conflict("Context variable was updated by another writer; reload before saving again");
      }
    }

    if (input.enablement) {
      const enablementVariableId = variableId;
      if (enablementVariableId) {
        const existing = this.enablements.get(this.enablementKey(input.agentId, enablementVariableId));
        if (input.expectedEnablementUpdatedAt === null) {
          if (existing) {
            throw conflict("Context variable enablement was updated by another writer; reload before saving again");
          }
        } else if (!existing || existing.updatedAt.getTime() !== input.expectedEnablementUpdatedAt.getTime()) {
          throw conflict("Context variable enablement was updated by another writer; reload before saving again");
        }
      }
    }

    if (input.definition) {
      if (variableId) {
        const current = this.variables.get(variableId)!;
        this.variables.set(variableId, {
          ...current,
          name: input.definition.name,
          description: input.definition.description,
          valueType: input.definition.valueType,
          options: input.definition.options,
          trustTier: input.definition.trustTier,
          sensitivity: input.definition.sensitivity,
          defaultSurfacing: input.definition.defaultSurfacing,
          updatedAt: new Date(),
        });
      } else {
        const created = await this.create({ workspaceId: input.workspaceId, ...input.definition });
        variableId = created.id;
      }
    }

    if (input.enablement) {
      if (!variableId) {
        throw badRequest("Cannot enable a context variable with no resolved id");
      }
      await this.upsertEnablement({ agentId: input.agentId, variableId, ...input.enablement });
    }

    if (!variableId) {
      throw badRequest("A context variable proposal must include a definition or target an existing variable");
    }
    return { variableId };
  }

  private enablementKey(agentId: string, variableId: string): string {
    return `${agentId}:${variableId}`;
  }

  private valueKey(variableId: string, scope: ContextVariableScope): string {
    return `${variableId}:${scope.type}:${scope.id}`;
  }
}

interface InMemoryVoiceStart {
  session: VoiceSessionRef;
  /** A website visitor's start; a Test Chat start has none. */
  visitor: VoiceSessionVisitor | null;
  test: VoiceTestChatSubject | null;
  expiresAt: Date;
  vendorAgent: VoiceSessionVendorAgent;
  vendorConversationId?: string;
}

/**
 * `voice_sessions` in memory: session bindings, started sessions waiting for their first turn, and
 * the vendor conversation their page reported, which names the call's recording.
 */
const createInMemoryVoiceSessions = (): VoiceSessionStore & VoiceSessionStartRegistry & VoiceSessionStartLookup & VoiceTestChatBindingLookup & VoiceRecordingStore & {
  readonly started: ReadonlyMap<string, InMemoryVoiceStart>;
} => {
  const bound = new Map<string, string>();
  const started = new Map<string, InMemoryVoiceStart>();
  const keyOf = (session: { workspaceId: string; agentId: string; vendor: string; sessionKey: string }) =>
    JSON.stringify([session.workspaceId, session.agentId, session.vendor, session.sessionKey]);
  const recordings = (): Array<{
    recording: { workspaceId: string; conversationId: string | null; vendor: "elevenlabs"; region: VoiceSessionVendorAgent["region"]; vendorConversationId: string };
    visitorKey: string | null;
  }> =>
    [...started.entries()].flatMap(([key, start]) => start.vendorConversationId
      ? [{
        recording: {
          workspaceId: start.session.workspaceId,
          conversationId: bound.get(key) ?? null,
          vendor: "elevenlabs" as const,
          region: start.vendorAgent.region,
          vendorConversationId: start.vendorConversationId,
        },
        visitorKey: start.visitor?.visitorKey ?? null,
      }]
      : []);
  const reportable = (report: { workspaceId: string; agentId: string; sessionKey: string; publicSessionId: string }) =>
    [...started.values()].find((candidate) =>
      candidate.session.workspaceId === report.workspaceId
      && candidate.session.agentId === report.agentId
      && candidate.session.sessionKey === report.sessionKey
      && candidate.visitor?.publicSessionId === report.publicSessionId
      && candidate.expiresAt.getTime() > Date.now()
      && !candidate.vendorConversationId);
  return {
    started,
    findConversationId: async (session) => bound.get(keyOf(session)) ?? null,
    bind: async (session, conversationId) => {
      // As the `voice_sessions_test_chat_session` CHECK refuses it in Postgres.
      if (started.get(keyOf(session))?.test) throw new Error("A Test Chat voice session never binds a conversation");
      if (!bound.has(keyOf(session))) bound.set(keyOf(session), conversationId);
      return bound.get(keyOf(session)) ?? conversationId;
    },
    register: async (start) => {
      const { session, expiresAt, vendorAgent } = start;
      const startedFor = "test" in start ? { visitor: null, test: start.test } : { visitor: start.visitor, test: null };
      if (!started.has(keyOf(session))) started.set(keyOf(session), { session, ...startedFor, expiresAt, vendorAgent });
    },
    findTestChatBinding: async (session) => {
      const start = started.get(keyOf(session));
      return start?.test ? { ...start.test, expiresAt: start.expiresAt } : null;
    },
    findReportableSession: async (report) => {
      const start = reportable(report);
      return start ? { vendor: "elevenlabs" as const, vendorAgent: start.vendorAgent } : null;
    },
    recordVendorConversation: async (report) => {
      const start = reportable(report);
      const taken = [...started.values()].some((candidate) => candidate.vendorConversationId === report.vendorConversationId);
      if (!start || taken) return false;
      start.vendorConversationId = report.vendorConversationId;
      return true;
    },
    findRecording: async ({ workspaceId, conversationId }) => {
      const recording = recordings()
        .map((candidate) => candidate.recording)
        .find((candidate) => candidate.workspaceId === workspaceId && candidate.conversationId === conversationId);
      return recording ? { conversationId, vendor: recording.vendor, region: recording.region, vendorConversationId: recording.vendorConversationId } : null;
    },
    lockRecordedVendors: async (scope) => [...new Set(
      recordings()
        .filter(({ recording, visitorKey }) => recording.workspaceId === scope.workspaceId
          && (scope.kind === "workspace"
            || (scope.kind === "conversations" && recording.conversationId !== null && scope.conversationIds.includes(recording.conversationId))
            || (scope.kind === "visitor_key" && visitorKey === scope.visitorKey)))
        .map(({ recording }) => recording.vendor),
    )],
    findStartedVisitor: async (session) => {
      const start = started.get(keyOf(session));
      if (!start?.visitor || bound.has(keyOf(session)) || start.expiresAt.getTime() <= Date.now()) return null;
      return start.visitor;
    },
  };
};

export const createTestDependencies = (overrides: {
  chatGateway?: ChatGateway;
  lexicalSearch?: LexicalSearchPort;
  queryRewriteGateway?: QueryRewriteGateway;
  turnRouter?: TurnRouter;
  triggerAnalysisGateway?: TriggerAnalysisGateway;
  rerankGateway?: RerankGateway;
  envOverrides?: Partial<Env>;
  abuseControlRepository?: AbuseControlRepositoryPort;
  fallbackReplyComposer?: FallbackReplyComposer;
  usageLimitPolicy?: UsageLimitPolicy;
  managedModelPolicy?: ManagedModelPolicy;
  organizationCreationGuard?: OrganizationCreationGuard;
  answerFeedbackHistoryProvider?: AnswerFeedbackHistoryProviderPort;
  contactHistoryProvider?: ContactHistoryProviderPort;
  publicChatActionAdvertiser?: PublicChatActionAdvertiserPort;
  applicationRouteMounts?: ApplicationRouteMount[];
  workbenchReplayRunner?: Pick<WorkbenchReplayRunner, "run">;
  chatInferencePipelineComplete?: AppDependencies["chatInferencePipeline"]["complete"];
  /** Replaces the default resolver, whose `resolve` and `assertResolvable` fail for every workspace. */
  llmCapabilityResolver?: AppDependencies["llmCapabilityResolver"];
  /**
   * Replaces the default chat pipeline probe, which reports every workspace as having no chat
   * model. Feeds the workspace summary's `llmConfigured` and Ray's availability.
   */
  chatPipelineProbe?: ChatPipelineProbe;
  logger?: AppDependencies["logger"];
  skillExecutorRegistry?: SkillExecutorRegistry;
  agentSkillTurnSkillProvider?: AgentSkillTurnSkillProvider;
  realtimeRolloutPolicy?: RealtimeRolloutPolicy;
  testExecutionService?: TestExecutionService;
  /** The email channel's operator services; omitted means the deployment has no email provider. */
  emailChannel?: AppDependencies["emailChannel"];
  /** Delivery failures and the decisions on them; omitted means an empty in-memory store no channel resolves. */
  deliveryFailures?: AppDependencies["deliveryFailures"];
  /** What happened to each address of each notice; omitted means a workspace that has sent none. */
  notificationDeliveries?: AppDependencies["notificationDeliveries"];
  /** Sends a test notice; omitted means a real service over the app's own resolver with a mailer that records nothing. */
  noticeTests?: AppDependencies["noticeTests"];
  /** Records a test copy's receipt; omitted means a real service whose store has no row for any copy. */
  noticeReceipts?: AppDependencies["noticeReceipts"];
  /** The workspace event log; omitted means an empty in-memory log. */
  workspaceEventLog?: AppDependencies["workspaceEventLog"];
  /** Sends an API request skill's or test request's HTTP request; omitted means every request fails unreachable. */
  apiRequestSender?: ApiRequestSender;
  /** Event subscriptions; omitted means an in-memory store behind the real service, every URL public. */
  workspaceEventSubscriptions?: AppDependencies["workspaceEventSubscriptions"];
  /** Conversation and visitor erasure; omitted means every erasure is refused as not found. */
  conversationErasure?: AppDependencies["conversationErasure"];
  /** Consent records and their withdrawal; omitted means a conversation with none. */
  conversationConsents?: AppDependencies["conversationConsents"];
  /** Data subject lookup, export and erasure; omitted means a workspace where a lookup finds nobody. */
  dataSubjectAccess?: AppDependencies["dataSubjectAccess"];
  /** Held replies and the decisions on them; omitted means a workspace with none. */
  heldReplies?: AppDependencies["heldReplies"] & CopilotHeldReplyQueuePort;
  /** The `fetch` voice vendor session starters call; omitted means every vendor call fails as unreachable. */
  voiceVendorFetch?: typeof globalThis.fetch;
  /** The organization's list of recordings left at the vendor; the in-memory app keeps none by default. */
  voiceRecordingsLeftAtVendor?: VoiceRecordingsLeftAtVendorReader;
  /** Reads an uploaded photo; omitted means every photo reads as one fixed description. */
  visitorImageReader?: VisitorImageReader;
  /** Writes chat's line for a turn a person owns before a teammate has replied; omitted means no line. */
  handoffWaitingMessageGenerator?: ChatServiceOptions["handoffWaitingMessageGenerator"];
  /** Keeps the heard part of a reply cut off mid-stream; omitted means the in-memory store over the test repositories. */
  cutReplyStore?: ChatServiceOptions["cutReplyStore"];
  /** Plans each fresh turn in one model call; omitted means turns run the staged path without a planner. */
  turnPlanCoordinator?: ChatServiceOptions["turnPlanCoordinator"];
  /** The voice turn policy's bridge and limit timing; omitted means production's `VOICE_BEHAVIOR`. */
  voiceTurnTiming?: Parameters<typeof createVoiceChannelComposition>[0]["timing"];
  /** Observes the embed-config CDN invalidations; omitted means the deployment has no CDN to invalidate. */
  embedConfigCacheInvalidator?: { invalidateForToken(token: string): Promise<void> };
  /** The documents' stored images answers present as reply blocks; omitted means a workspace with none. */
  documentImages?: InMemoryDocumentImages;
  /** The image rows a document's detail lists; omitted means document details carry no images. */
  documentImageRows?: InMemoryDocumentImageRows;
  /** The page readings a document's reading view finds its read tables in; omitted means none. */
  documentPageReadings?: Pick<PageReadingStore, "listForDocument">;
  /** The pictures cards from a skill's result show, found after the documents' images; omitted means none. */
  toolImages?: Pick<ToolImageLookup, "find">;
  /** The bus visitor event streams and parked converse callers hear; omitted means an in-process bus. */
  publicConversationEventBus?: PublicConversationEventBus;
  /** Composes the agent tool catalog over the test app's agent row and published-revision readers. */
  agentToolCatalog?: (readers: {
    agentRepository: Pick<AgentRepositoryPort, "findByIdAndWorkspaceId">;
    agentRevisionReader: AgentRevisionRuntimeReaderPort;
  }) => AgentToolCatalogPort;
  /** The onboarding brief's service; omitted means one over in-memory stores that knows no agent. */
  onboardingService?: OnboardingService;
} = {}): { dependencies: AppDependencies; repositories: TestRepositories; routineStateStore: InMemoryRoutineStateStore; directiveStateStore: InMemoryDirectiveStateStore; publishedAgentRevisions: PublishedTestAgentRevisionReader } => {
  const env = {
    ...createTestEnv(),
    ...overrides.envOverrides,
  } satisfies Env;
  const logger = overrides.logger ?? createLogger("silent");
  const { metricsRegistry, sinks: telemetrySinks } = buildTelemetrySinks(env);
  const telemetryService = new TelemetryService({
    enabled: env.OBSERVABILITY_ENABLED,
    environment: env.OBSERVABILITY_ENVIRONMENT,
    logger,
    service: env.OBSERVABILITY_SERVICE_NAME,
    sinks: telemetrySinks,
    version: env.OBSERVABILITY_VERSION,
  });
  const auditEventRepository = new InMemoryAuditEventRepository();
  const accessGrantRepository = new InMemoryAccessGrantRepository();
  const agentConverseSessionMappingRepository = new InMemoryAgentConverseSessionMappingRepository();
  const auditService = createAuditService(auditEventRepository);
  const productAnalyticsService = new ProductAnalyticsService({
    enabled: env.OBSERVABILITY_ENABLED,
    logger,
    sinks: buildAnalyticsSinks({
      auditService,
      env,
      metricsRegistry,
    }),
  });
  const usageLimitPolicy = overrides.usageLimitPolicy ?? new NoopUsageLimitPolicy();
  const usageEventRecorder = new NoopUsageEventRecorder();
  const organizationCreationGuard = overrides.organizationCreationGuard ?? noopOrganizationCreationGuard;
  const persistentErrorReportingService = new ErrorReportingService({
    enabled: env.OBSERVABILITY_ENABLED,
    environment: env.OBSERVABILITY_ENVIRONMENT,
    logger,
    service: env.OBSERVABILITY_SERVICE_NAME,
    version: env.OBSERVABILITY_VERSION,
    sinks: buildErrorSinks({
      auditService,
      env,
      metricsRegistry,
    }),
  });
  const accountRepository = new InMemoryAccountRepository();
  const userRepository = new InMemoryUserRepository();
  const accountMembershipRepository = new InMemoryAccountMembershipRepository();
  accountMembershipRepository.setUserRepository(userRepository);
  const workspaceRepository = new InMemoryWorkspaceRepository();
  const workspaceGrantRepository = new InMemoryWorkspaceGrantRepository();
  // The in-memory app keeps privacy settings beside its workspaces; the Postgres store and the
  // sweep it feeds are covered by tests/integration/conversation-retention.integration.test.ts.
  const privacySettingsByWorkspace = new Map<string, PrivacySettings>();
  const privacySettingsService = new PrivacySettingsService({
    store: {
      async read(workspaceId) {
        const workspace = await workspaceRepository.findById(workspaceId);
        return workspace
          ? { accountId: workspace.accountId, settings: privacySettingsByWorkspace.get(workspaceId) ?? { conversationRetentionDays: null } }
          : null;
      },
      async write({ workspaceId, settings, expected }) {
        const workspace = await workspaceRepository.findById(workspaceId);
        if (!workspace) return { status: "not_found" };
        const previous = privacySettingsByWorkspace.get(workspaceId) ?? { conversationRetentionDays: null };
        if (expected && expected.conversationRetentionDays !== previous.conversationRetentionDays) return { status: "changed" };
        privacySettingsByWorkspace.set(workspaceId, { ...settings });
        return { status: "written", accountId: workspace.accountId, previous };
      },
    },
    audit: auditService,
  });
  // The time zone lives on the in-memory workspace record, where chat and retrieval read it; the
  // Postgres store is covered by tests/integration/workspace-time-zone.integration.test.ts.
  const timeZoneSettingsService = new TimeZoneSettingsService({
    store: {
      async read(workspaceId) {
        const workspace = await workspaceRepository.findById(workspaceId);
        return workspace ? { accountId: workspace.accountId, settings: { timeZone: workspace.timeZone } } : null;
      },
      async write({ workspaceId, settings, expected }) {
        const workspace = await workspaceRepository.findById(workspaceId);
        if (!workspace) return { status: "not_found" };
        const previous = { timeZone: workspace.timeZone };
        if (expected && expected.timeZone !== previous.timeZone) return { status: "changed" };
        workspaceRepository.setTimeZone(workspaceId, settings.timeZone);
        return { status: "written", accountId: workspace.accountId, previous };
      },
    },
    audit: auditService,
  });
  const accountAccessService = new AccountAccessService(
    accountMembershipRepository,
    auditService,
    workspaceGrantRepository,
    workspaceRepository,
  );
  const accountInvitationService = new AccountInvitationService(
    new InMemoryAccountInvitationRepository(),
    userRepository,
    accountAccessService,
    auditService,
    createMailAccountInvitationNotifier({
      env: {},
      mailService: createMailService({ MAIL_DRIVER: "noop" }),
    }),
  );
  const sessionRepository = new InMemorySessionRepository();
  const emailVerificationTokenRepository = new InMemoryEmailVerificationTokenRepository();
  const passwordResetTokenRepository = new InMemoryPasswordResetTokenRepository();
  const federatedIdentityRepository = new InMemoryFederatedIdentityRepository();
  userRepository.setFederatedIdentityRepository(federatedIdentityRepository);
  sessionRepository.setUserRepository(userRepository);
  const authFunnelRepository = new InMemoryAuthFunnelRepository({
    emailVerificationTokens: emailVerificationTokenRepository,
    users: userRepository,
    sessions: sessionRepository,
    listMemberships: (userId) => accountAccessService.listUserMemberships(userId),
    passwordResetTokens: passwordResetTokenRepository,
    federatedIdentities: federatedIdentityRepository,
  });
  const machineAccessRepository = new InMemoryMachineAccessRepository();
  const ingestionSettingsRepository = new InMemoryIngestionSettingsRepository();
  const retrievalSettingsRepository = new InMemoryRetrievalSettingsRepository();
  const documentRepository = new InMemoryDocumentRepository();
  const documentSourceRepository = new InMemoryDocumentSourceRepository();
  documentSourceRepository.setDocumentRepository(documentRepository);
  const documentProcessingJobRepository = new InMemoryDocumentProcessingJobRepository(documentRepository);
  documentRepository.setJobRepository(documentProcessingJobRepository);
  const chunkRepository = new InMemoryChunkRepository(documentRepository);
  const documentStorage = new InMemoryDocumentStorage();
  const conversationRepository = new InMemoryConversationRepository();
  const conversationOwnershipRepository = new InMemoryConversationOwnershipRepository();
  const conversationActivity = new InMemoryConversationActivityStore(
    async (conversationId) => conversationRepository.items.get(conversationId)?.title ?? null,
  );
  conversationRepository.setOwnershipReader(conversationOwnershipRepository);
  const actionOutbox = new InMemoryActionOutbox();
  const operatorIdentityResolver = new OperatorIdentityResolver({
    users: userRepository,
    accounts: accountRepository,
  });
  const conversationOperatorDirectory = createConversationOperatorDirectory({ accountAccess: accountAccessService });
  // Visitor resolution itself is exercised against real Postgres in
  // tests/integration/visitor-resolver.integration.test.ts; this fake only lets a contract
  // test seed a visitor row directly so it can assert the operator-facing read surface
  // (spec 1277, FR-040/041).
  const visitorRepository = new InMemoryVisitorProfileRepository();
  const messageRepository = new InMemoryMessageRepository();
  conversationRepository.setMessageRepository(messageRepository);
  const bootstrapGreetingCacheRepository = new InMemoryBootstrapGreetingCacheRepository();
  const embeddingGateway: EmbeddingGenerationGateway = {
    async embedTexts(texts: string[]): Promise<number[][]> {
      return texts.map((text) => [text.length, text.split(" ").length, 1]);
    },
  };
  const vectorSearch: VectorSearchPort = {
    async search(input): Promise<RetrievedChunk[]> {
      const queryTerms = new Set(
        input.queryEmbedding.length > 0
          ? []
          : [],
      );
      void queryTerms;
      const rows: RetrievedChunk[] = [];
      for (const [documentId, chunks] of chunkRepository.items.entries()) {
        const document = documentRepository.items.get(documentId);
        if (!document || document.workspaceId !== input.workspaceId || document.status !== "ready") {
          continue;
        }
        if (input.sourceFilter?.constrained && (!document.sourceId || !input.sourceFilter.sourceIds.includes(document.sourceId))) {
          continue;
        }
        for (const chunk of chunks) {
          const score = keywordScore(`${document.title} ${chunk.content}`, currentQueryText);
          if (score >= input.similarityThreshold) {
            rows.push({
              chunkId: chunk.id,
              documentId,
              title: document.title,
              content: chunk.content,
              similarity: score,
              chunkIndex: chunk.chunkIndex,
              startOffset: chunk.startOffset,
              endOffset: chunk.endOffset,
              metadata: chunk.metadata ?? document.metadata,
            });
          }
        }
      }
      return rows.sort((a, b) => b.similarity - a.similarity).slice(0, input.topK);
    },
  };
  const defaultLexicalSearch: LexicalSearchPort = lexicalSearchStub({
    async search(input): Promise<RetrievedChunk[]> {
      const rows: RetrievedChunk[] = [];
      for (const [documentId, chunks] of chunkRepository.items.entries()) {
        const document = documentRepository.items.get(documentId);
        if (!document || document.workspaceId !== input.workspaceId || document.status !== "ready") {
          continue;
        }
        if (input.sourceFilter?.constrained && (!document.sourceId || !input.sourceFilter.sourceIds.includes(document.sourceId))) {
          continue;
        }
        for (const chunk of chunks) {
          const haystack = `${document.title} ${chunk.searchText ?? chunk.content}`;
          if (!keywordAllTermsMatch(haystack, input.query)) {
            continue;
          }
          const score = keywordScore(haystack, input.query);
          if (score > 0) {
            rows.push({
              chunkId: chunk.id,
              documentId,
              title: document.title,
              content: chunk.content,
              similarity: score,
              chunkIndex: chunk.chunkIndex,
              startOffset: chunk.startOffset,
              endOffset: chunk.endOffset,
              metadata: chunk.metadata ?? document.metadata,
            });
          }
        }
      }
      return rows.sort((a, b) => b.similarity - a.similarity).slice(0, input.topK);
    },
  });
  const lexicalSearch = overrides.lexicalSearch ?? defaultLexicalSearch;
  let currentQueryText = "";
  const embeddingService = new EmbeddingGenerationService({
    async embedTexts(texts: string[]): Promise<number[][]> {
      currentQueryText = texts[0] ?? "";
      return embeddingGateway.embedTexts(texts);
    },
  });
  const queryEmbeddings: QueryEmbeddingPort = {
    async embedQueries(request) {
      const vectors = await embeddingService.embedTexts([...request.texts], {
        usageContext: request.usageContext,
      });
      return {
        space: {
          id: "test-space",
          dimensions: vectors[0]?.length ?? 0,
          distanceMetric: "cosine",
        },
        vectors,
      };
    },
  };
  let hydratedVectorRows = new Map<string, RetrievedChunk>();
  const vectorCandidates: VectorCandidateSearchPort = {
    async search(input) {
      const rows = await vectorSearch.search({
        workspaceId: input.workspaceId,
        queryEmbedding: input.queryVector,
        topK: input.topK,
        similarityThreshold: input.minimumScore,
        metadataFilter: input.filter.metadataContains,
        sourceFilter: input.filter.source,
      });
      hydratedVectorRows = new Map(rows.map((row) => [row.chunkId, row]));
      return rows.map((row) => ({
        chunkId: row.chunkId,
        documentId: row.documentId,
        embeddingSpaceId: input.space.id,
        version: "0",
        score: row.similarity,
      }));
    },
  };
  const chunkHydrator: ChunkCandidateHydratorPort = {
    async hydrate({ candidates }) {
      return candidates.flatMap((candidate) => {
        const row = hydratedVectorRows.get(candidate.chunkId);
        return row ? [row] : [];
      });
    },
  };
  const chunkingProvider = new ChonkieChunkingProvider(
    bindClusteringEmbeddingPort(embeddingService),
  );
  const chunkingStrategyRegistry = new ChunkingStrategyRegistry([
    new FixedWindowChunkingStrategy(),
    new StructuredSemanticChunkingStrategy(chunkingProvider),
    new RecursiveTextChunkingStrategy(chunkingProvider),
  ]);
  const defaultQueryRewriteGateway: QueryRewriteGateway = {
    async rewrite(input) {
      const lastUserContext =
        [...input.contextMessages].reverse().find((message) => message.role === "user")?.content ?? "";
      const normalizedContext = normalizeRewriteContext(lastUserContext);

      if (/used for/i.test(input.query) && normalizedContext.length > 0) {
        return {
          rewrittenQuery: `${normalizedContext} used for`.trim(),
          turnKind: "referential_followup",
          proposedActiveSubject: normalizedContext,
          relatedEntities: [],
          unresolved: false,
          confidence: 0.95,
        };
      }

      if (/who is it for/i.test(input.query) && normalizedContext.length > 0) {
        return {
          rewrittenQuery: `${normalizedContext} audience`.trim(),
          turnKind: "referential_followup",
          proposedActiveSubject: normalizedContext,
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        };
      }

      if (/work with/i.test(input.query) && normalizedContext.length > 0) {
        return {
          rewrittenQuery: input.query.trim(),
          turnKind: "referential_relation",
          proposedActiveSubject: normalizedContext,
          relatedEntities: ["Tomas"],
          unresolved: true,
          confidence: 0.75,
        };
      }

      return {
        rewrittenQuery: `${lastUserContext} ${input.query}`.trim(),
        turnKind: "referential_followup",
        proposedActiveSubject: normalizedContext || undefined,
        relatedEntities: [],
        unresolved: false,
        confidence: 0.9,
      };
    },
  };
  const queryRewriteGateway = overrides.queryRewriteGateway ?? defaultQueryRewriteGateway;
  const triggerAnalysisGateway = overrides.triggerAnalysisGateway;
  const defaultRerankGateway: RerankGateway = {
    async rerank(input) {
      return input.contexts.map((context) => ({
        chunkId: context.chunkId,
        relevanceScore: keywordScore(`${context.title} ${context.content}`, input.query),
      }));
    },
  };
  const rerankGateway = overrides.rerankGateway ?? defaultRerankGateway;
  const workspaceIngestionReprocessService = new WorkspaceIngestionReprocessService(documentRepository, auditService);
  const websiteCrawlJobService = {
    enqueue: async () => ({
      jobId: "11111111-1111-4111-8111-111111111111",
      sourceId: null,
      requestedUrl: "https://example.com",
      status: "queued" as const,
    }),
    enqueueForSource: async (input: { sourceId: string; url: string }) => ({
      jobId: "11111111-1111-4111-8111-111111111111",
      sourceId: input.sourceId,
      requestedUrl: input.url,
      status: "queued" as const,
    }),
    cancelJobsForSource: async () => 0,
  } as any;
  const documentSourceRecrawlService = new DocumentSourceRecrawlService({
    sourceRepository: documentSourceRepository,
    crawlJobs: websiteCrawlJobService,
    crawlerConfig: { defaultLimit: 1000, maxLimit: 1000 },
  });
  const documentSourceReprocessService = new DocumentSourceReprocessService(
    documentRepository,
    documentSourceRepository,
    auditService,
  );
  const embeddingTransitionStates = new Map<
    string,
    EmbeddingModelTransitionState
  >();
  const embeddingTransitions: EmbeddingModelTransitionPort = {
    async getState(workspaceId) {
      return embeddingTransitionStates.get(workspaceId) ?? null;
    },
    async start({ workspaceId, activeModel, targetModel }) {
      const { documentCount } = await documentRepository.summarizeWorkspace(
        workspaceId,
      );
      const transition: EmbeddingModelTransitionState = documentCount > 0
        ? {
            activeModel,
            pendingModel: targetModel,
            status: "building",
            readiness: "building",
            failureReason: null,
          }
        : {
            activeModel: targetModel,
            pendingModel: null,
            status: "promoted",
            readiness: "ready",
            failureReason: null,
          };
      embeddingTransitionStates.set(workspaceId, transition);
      return transition;
    },
    async cancel(workspaceId) {
      const settings = await ingestionSettingsRepository.findByWorkspaceId(
        workspaceId,
      );
      const transition: EmbeddingModelTransitionState = {
        activeModel:
          settings?.embeddingModel ?? "text-embedding-3-small",
        pendingModel: null,
        status: "cancelled",
        readiness: null,
        failureReason: null,
      };
      embeddingTransitionStates.set(workspaceId, transition);
      return transition;
    },
    async reconcile(workspaceId) {
      return embeddingTransitionStates.get(workspaceId) ?? null;
    },
  };
  const ingestionSettingsService = new IngestionSettingsService(
    ingestionSettingsRepository,
    auditService,
    undefined,
    embeddingTransitions,
  );
  const documentTypeCatalogService = new DocumentTypeCatalogService(
    new InMemoryDocumentTypeCatalogRepository(),
    auditService,
  );
  const documentSourceContentService = new DocumentSourceContentService(documentStorage);
  const documentProcessingService = new DocumentProcessingService(
    documentRepository,
    chunkRepository,
    bindDocumentEmbeddingPort(embeddingService),
    auditService,
    ingestionSettingsService,
    chunkingStrategyRegistry,
    documentSourceContentService,
  );
  const documentProcessingWorker = new DocumentProcessingWorker(
    documentRepository,
    documentProcessingJobRepository,
    documentProcessingService,
    auditService,
    createLogger("silent"),
    undefined,
    undefined,
    undefined,
    telemetryService,
  );
  const documentImageListing = overrides.documentImageRows
    ? addressedDocumentImageListing(overrides.documentImageRows, createReplyImageUrls(publicApiBaseUrl(env)))
    : undefined;
  const documentIngestionService = new DocumentIngestionService(
    documentRepository,
    auditService,
    () => documentProcessingJobRepository.getQueueSnapshot(),
    undefined,
    undefined,
    productAnalyticsService,
    usageLimitPolicy,
    documentSourceRepository,
    undefined,
    undefined,
    undefined,
    documentImageListing,
  );
  const documentViewService = new DocumentViewService({
    documents: documentRepository,
    storage: documentStorage,
    pageReadings: overrides.documentPageReadings ?? { listForDocument: async () => [] },
    ...(documentImageListing ? { images: documentImageListing } : {}),
  });
  const websiteMissingPageStore = new InMemoryWebsiteMissingPageStore();
  documentRepository.setHeldPages(websiteMissingPageStore);
  const websiteRecrawl = createWebsiteRecrawlComposition({
    schedule: new InMemoryWebsiteRecrawlRepository(documentSourceRepository),
    missingPages: websiteMissingPageStore,
    sources: documentSourceRepository,
    usageLimits: usageLimitPolicy,
    recrawls: { recrawlSource: async () => undefined },
    pages: { removeHeldPages: (removal) => documentIngestionService.removeHeldSourcePages(removal) },
    audit: auditService,
    logger,
  });
  const documentImportService = new DocumentImportService(
    documentRepository,
    auditService,
    documentStorage,
    () => documentProcessingJobRepository.getQueueSnapshot(),
    undefined,
    undefined,
    usageLimitPolicy,
    documentSourceRepository,
  );
  const documentDeletionService = new DocumentDeletionService(
    documentRepository,
    documentStorage,
    auditService,
  );
  const drainDocumentProcessingQueue = async () => {
    for (let iteration = 0; iteration < 20; iteration += 1) {
      const processed = await documentProcessingWorker.runOnce();
      if (!processed) {
        break;
      }
    }
  };
  const originalIngest = documentIngestionService.ingest.bind(documentIngestionService);
  documentIngestionService.ingest = async (input) => {
    const result = await originalIngest(input);
    await drainDocumentProcessingQueue();
    return result;
  };
  const originalUpdate = documentIngestionService.update.bind(documentIngestionService);
  documentIngestionService.update = async (input) => {
    const result = await originalUpdate(input);
    await drainDocumentProcessingQueue();
    return result;
  };
  const workbenchReplayRunner = overrides.workbenchReplayRunner ?? {
    async run() {
      return {
        answer: "",
        citations: [],
        answerSegments: [],
        turnTrace: {
          version: 1,
          spine: {
            traceId: "test-workbench-replay",
            startedAt: new Date(0).toISOString(),
            stages: [],
          },
        },
        resolvedConfig: {
          composedInstructions: "",
          modelProvider: "test",
          modelId: "test",
          retrievedChunks: [],
        },
      };
    },
  };
  const originalReprocess = documentIngestionService.reprocess.bind(documentIngestionService);
  documentIngestionService.reprocess = async (input) => {
    const result = await originalReprocess(input);
    await drainDocumentProcessingQueue();
    return result;
  };
  const originalWorkspaceReprocess = workspaceIngestionReprocessService.reprocessWorkspace.bind(workspaceIngestionReprocessService);
  workspaceIngestionReprocessService.reprocessWorkspace = async (workspaceId) => {
    const result = await originalWorkspaceReprocess(workspaceId);
    await drainDocumentProcessingQueue();
    return result;
  };
  // Chat and retrieval read the workspace's zone off its in-memory record, as composition reads
  // the Postgres column through `WorkspaceTimeZoneSettingsRepository`.
  const workspaceTimeZones = {
    readWorkspaceTimeZone: async (workspaceId: string) => (await workspaceRepository.findById(workspaceId))?.timeZone ?? null,
  };
  const retrievalPipeline = new RetrievalPipelineService(
    createSystemRetrievalDefaultsProvider(),
    queryEmbeddings,
    vectorCandidates,
    lexicalSearch,
    new ConversationContextService(),
    new QueryRewriteService(queryRewriteGateway, triggerAnalysisGateway),
    new CandidatePreparationService(),
    new RerankService(rerankGateway),
    new PromptContextSelectorService(),
    new PromptBuilder(),
    new RetrievalExecutionTelemetryService(telemetryService),
    createRetrievalSkillSettingsResolver(),
    chunkHydrator,
    undefined,
    workspaceTimeZones,
  );
  const documentSearchService = new DocumentSearchService(
    documentRepository,
    retrievalPipeline,
    auditService,
  );
  const documentSearchHistoryService = new DocumentSearchHistoryService(
    auditEventRepository,
    documentRepository,
  );
  const defaultChatGateway: ChatGateway = {
    async answer(input): Promise<string> {
      const firstContext = input.prompt
        .match(/Result 1 \([^)]+\): ([\s\S]*?)(?:\n\n|$)/)?.[1]
        ?.trim();

      if (firstContext) {
        return `${firstContext}[[1]]`.trim();
      }

      return `history:${input.history.length} ${input.query}`.trim();
    },
    async *streamAnswer(input) {
      const content = await this.answer(input);
      const midpoint = Math.max(1, Math.ceil(content.length / 2));
      yield content.slice(0, midpoint);
      await delay(5);
      yield content.slice(midpoint);
    },
  };
  const chatGateway = overrides.chatGateway ?? defaultChatGateway;
  const turnRouter = overrides.turnRouter ?? {
    async classify(input) {
      const normalized = input.query.toLowerCase().trim();
      const identity = normalized.includes("who are you") || normalized.includes("your name");
      const direct = identity || ["thanks", "thank you", "ok", "okay", "got it", "hello", "hi"].includes(normalized);
      return {
        route: direct ? "direct" as const : "retrieval" as const,
        framing: {
          isIdentityQuestion: identity,
        },
      };
    },
  } satisfies TurnRouter;
  const llmCapabilityResolver: AppDependencies["llmCapabilityResolver"] = overrides.llmCapabilityResolver ?? {
    async resolve() {
      throw new Error("Workspace LLM capability resolution is not configured in the in-memory test app");
    },
    async assertResolvable() {
      throw new Error("Workspace LLM capability resolution is not configured in the in-memory test app");
    },
    // Selection needs no keys, so the real decision runs against the in-memory
    // preference and credential stores; `resolve` stays unconfigured because a
    // credentialed config would let tests reach a live provider.
    resolveSelection: (capability, input) => llmSelectionResolver.resolveSelection(capability, input),
  };
  const chatReadiness = createChatReadiness(overrides.chatPipelineProbe ?? {
    async assertChatPipelineResolvable() {
      throw new ProviderConfigurationError("No chat model is configured in the in-memory test app", { kind: "missing_api_key", capability: "chat" });
    },
  });
  const workspaceSummaryService = new WorkspaceSummaryService(documentRepository, conversationRepository, new InMemoryWorkspaceSetupStateRepository(), {
    websiteCrawlerEnabled: env.WEBSITE_CRAWLER_ENABLED,
    chatReadiness,
    setupOutcomes: fixedSetupOutcomes(),
  });
  const abuseControlService = new AbuseControlService(
    overrides.abuseControlRepository ?? new InMemoryAbuseControlRepository(),
  );
  const voiceSessions = createInMemoryVoiceSessions();
  const workspaceProviderCredentialsRepository = new InMemoryWorkspaceProviderCredentialsRepository();
  const workspaceProviderCredentialsService = new WorkspaceProviderCredentialsService(
    workspaceProviderCredentialsRepository,
    auditService,
    { key: connectorEncryptionKeys(env) },
  );
  const voiceVendorFetch: typeof globalThis.fetch = overrides.voiceVendorFetch ?? (async () => {
    throw new TypeError("Voice vendor calls are disabled in tests");
  });
  // The in-memory app has no transactions and runs no background jobs, so no deletion in it hands
  // recordings to the erasure backlog: the backlog and the job queue refuse to be used.
  const noErasureBacklog = async (): Promise<never> => {
    throw new Error("The in-memory app keeps no voice recording erasure backlog");
  };
  const erasureBacklog = {
    hold: noErasureBacklog,
    claim: noErasureBacklog,
    remove: noErasureBacklog,
    keep: noErasureBacklog,
    fail: noErasureBacklog,
    release: noErasureBacklog,
    failExhausted: noErasureBacklog,
    postpone: noErasureBacklog,
    overdueErasures: noErasureBacklog,
  };
  const voiceRecordings = createVoiceRecordingComposition({
    recordings: voiceSessions,
    // The in-memory app has no transactions: every handle reads the same store.
    recordingsIn: () => voiceSessions,
    erasures: erasureBacklog,
    erasuresIn: () => erasureBacklog,
    credentials: workspaceProviderCredentialsService,
    fetch: voiceVendorFetch,
    auditService,
    queue: { enqueue: noErasureBacklog, enqueueInTransaction: noErasureBacklog, wake: async () => undefined },
    errorReporter: null,
    metricsRegistry,
    logger,
  });
  const workspaceService = new WorkspaceService(
    workspaceRepository,
    auditService,
    accountMembershipRepository,
  );
  const workspaceSessionService = new WorkspaceSessionService(workspaceService);
  const oauthConnectionRepository = new InMemoryOauthConnectionRepository();
  const integrationConnectionRepository = new InMemoryIntegrationConnectionRepository();
  const slackInstallationRepository = new InMemorySlackInstallationRepository();
  const slackBindingRepository = new InMemorySlackBindingRepository();
  const slackInstallationService = new SlackInstallationService({
    oauthConnections: oauthConnectionRepository,
    integrationConnections: integrationConnectionRepository,
    installations: slackInstallationRepository,
    bindings: slackBindingRepository,
    workspaceAccounts: {
      getAccountId: async (workspaceId) => (await workspaceRepository.findById(workspaceId))?.accountId ?? null,
    },
    encryptionKey: connectorEncryptionKeys(env),
    // The reader spans skill stores built further down; nothing disconnects before they exist.
    skillTargetUses: { listSkillTargetUses: (target) => skillTargetUses.listSkillTargetUses(target) },
  });
  const slackProvider = buildSlackOauthProviderDefinition({
    clientId: "test-slack-client",
    clientSecret: "test-slack-secret",
  });
  const oauthConnectionService = new OauthConnectionService({
    repository: oauthConnectionRepository,
    providers: new StaticOauthProviderRegistry([
      {
        id: "google_mail",
        authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenEndpoint: "https://oauth2.googleapis.com/token",
        clientId: "test-google-client",
        clientSecret: "test-google-secret",
        defaultScopes: [
          "https://www.googleapis.com/auth/gmail.compose",
          "https://www.googleapis.com/auth/gmail.send",
        ],
        allowedScopes: [
          "https://www.googleapis.com/auth/gmail.compose",
          "https://www.googleapis.com/auth/gmail.send",
        ],
      },
      {
        id: "microsoft_graph_mail",
        authorizationEndpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
        tokenEndpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
        clientId: "test-microsoft-client",
        clientSecret: "test-microsoft-secret",
        defaultScopes: ["Mail.ReadWrite", "Mail.Send"],
        allowedScopes: ["Mail.ReadWrite", "Mail.Send"],
      },
      {
        id: "test_mail",
        authorizationEndpoint: "https://oauth.test.example.com/authorize",
        tokenEndpoint: "https://oauth.test.example.com/token",
        clientId: "test-client-id",
        clientSecret: "test-client-secret",
        defaultScopes: ["mail.send"],
        allowedScopes: ["mail.send", "mail.read"],
      },
      ...(slackProvider ? [slackProvider] : []),
    ]),
    encryptionKey: connectorEncryptionKeys(env),
    appBaseUrl: env.APP_BASE_URL,
    apiBaseUrl: env.CONNECTOR_PUBLIC_BASE_URL ?? env.APP_BASE_URL,
    assertPublicUrl: () => undefined,
    fetchImpl: async (url) => ({
      ok: true,
      status: 200,
      json: async () => url.includes("slack.com")
        ? {
            ok: true,
            access_token: "xoxb-test-slack-token",
            token_type: "bot",
            scope: slackBotScopes.join(","),
            team: { id: "TTEST", name: "Test Slack" },
            bot_user_id: "UTESTBOT",
            authed_user: { id: "UINSTALLER" },
          }
        : { access_token: "test-access-token", refresh_token: "test-refresh", expires_in: 3600 },
    }),
    logger,
    onAuthorized: async ({ connection, tokens, metadata }) => {
      if (connection.provider !== "slack") {
        return;
      }
      const slackMetadata = metadata as Partial<SlackOauthMetadata>;
      if (!slackMetadata.teamId || !slackMetadata.botUserId) {
        throw new Error("Slack OAuth metadata was missing team or bot identity");
      }
      await slackInstallationService.saveInstallation({
        workspaceId: connection.workspaceId,
        oauthConnectionId: connection.id,
        teamId: slackMetadata.teamId,
        teamName: slackMetadata.teamName ?? null,
        botUserId: slackMetadata.botUserId,
        botAccessToken: tokens.accessToken,
        grantedScopes: connection.grantedScopes,
      });
    },
  });
  const customerEmailOAuthService = new CustomerEmailOAuthService(oauthConnectionService);
  const customerEmailConnectionRepository = new InMemoryCustomerEmailConnectionRepository();
  const emailSkillDefinitionRepository = new InMemoryEmailSkillDefinitionRepository();
  const emailSkillActivityRepository = new InMemoryEmailSkillActivityRepository();
  const webhookSkillDefinitionRepository = new InMemoryWebhookSkillDefinitionRepository();
  const slackSkillDefinitionRepository = new InMemorySlackSkillDefinitionRepository();
  const agentSkillRepository = new InMemoryAgentSkillRepository();
  // The per-kind skill routes keep their skills in their own stores here, so the uses span them.
  const skillTargetUses = new InMemorySkillTargetUses({
    skills: agentSkillRepository,
    perKind: {
      customer_email_connection: ({ workspaceId, targetId }) => emailSkillDefinitionRepository.skillsOnConnection(workspaceId, targetId),
      mcp_connection: ({ workspaceId, targetId }) => externalSkillDefinitionRepository.skillsOnConnection(workspaceId, targetId),
      webhook_destination: ({ workspaceId, targetId }) => webhookSkillDefinitionRepository.skillsOnDestination(workspaceId, targetId),
      slack_installation: ({ workspaceId, targetId }) => slackSkillDefinitionRepository.skillsOnInstallation(workspaceId, targetId),
    },
    agentName: async (workspaceId, agentId) => (await agentRepository.findByIdAndWorkspaceId(agentId, workspaceId))?.name ?? "",
  });
  const customerEmailConnectionService = new CustomerEmailConnectionService({
    repository: customerEmailConnectionRepository,
    oauthConnections: oauthConnectionService,
    providers: new StaticCustomerEmailProviderRegistry([
      new MockCustomerEmailProviderAdapter("google_mail"),
      new MockCustomerEmailProviderAdapter("microsoft_graph_mail"),
      new MockCustomerEmailProviderAdapter("test_mail"),
    ]),
    skillTargetUses,
  });
  const mcpConnectionRepository = new InMemoryMcpConnectionRepository();
  const externalSkillDefinitionRepository = new InMemoryExternalSkillDefinitionRepository();
  // Model the ON DELETE RESTRICT FK so the route DELETE 409 is exercised.
  mcpConnectionRepository.setReferenceChecker((connectionId) =>
    externalSkillDefinitionRepository.hasConnectionReference(connectionId),
  );
  mcpConnectionRepository.setAgentUsageLookup((workspaceId) => externalSkillDefinitionRepository.connectionUsage(workspaceId));
  const mcpConnectionService = new McpConnectionService({
    repository: mcpConnectionRepository,
    toolServiceFactory: createMockToolServiceFactory(),
    encryptionKey: connectorEncryptionKeys(env),
    // No-op in tests (avoids real DNS); SSRF enforcement is unit-tested directly.
    assertPublicUrl: () => undefined,
    // Deterministic OAuth wiring for route tests (no real authorization server).
    oauthRedirectUri: "https://app.test.example.com/oauth/mcp-callback",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "test-access-token", refresh_token: "test-refresh", expires_in: 3600 }),
    }),
    skillTargetUses,
  });
  const externalSkillDefinitionService = new ExternalSkillDefinitionService(
    externalSkillDefinitionRepository,
    mcpConnectionService,
  );
  const emailSkillDefinitionService = new EmailSkillDefinitionService({
    repository: emailSkillDefinitionRepository,
    connections: customerEmailConnectionRepository,
  });
  const llmDefaults = resolveLlmConfig(env);
  const workspaceModelAvailability = new PlatformAwareWorkspaceModelAvailability({
    defaults: llmDefaults,
    credentials: workspaceProviderCredentialsService,
  });
  const workspaceLlmCapabilitySettingsService = new WorkspaceLlmCapabilitySettingsService(
    retrievalSettingsRepository,
    auditService,
    undefined,
    workspaceModelAvailability,
  );
  const llmSelectionResolver = new WorkspaceLlmCapabilityResolver({
    defaults: llmDefaults,
    settings: workspaceLlmCapabilitySettingsService,
    credentials: workspaceProviderCredentialsService,
    envKeys: { resolveEnvApiKey: () => undefined },
    managedModelPolicy: overrides.managedModelPolicy ?? new NoopManagedModelPolicy(),
    modelAvailability: workspaceModelAvailability,
  });
  const connectorRegistry = new ConnectorRegistry();
  connectorRegistry.setEncryptionKey(connectorEncryptionKeys(env)!);
  const connectorDb = new InMemoryConnectorDatabase();
  const agentRevisionRepository = new InMemoryAgentRevisionRepository();
  const agentRepository = new InMemoryAgentRepository(
    createDefaultAgentSkillSettingsRegistry(),
    async (agent) => {
      await agentRevisionRepository.initializeDraft(agent.workspaceId, agent.id, agent.customInstruction);
      // Mirrors AgentRepository.create()'s self-healing insert (backend/src/db/repositories/
      // agentRepository.ts): every agent gets a default-answer retrieve skill row, so a fresh
      // agent's Skills UI has a retrieve card the way a real-Postgres-backed one would.
      await agentSkillRepository.create({
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        skillName: "answer",
        kind: "retrieve",
        targetType: "source_scope",
        targetId: null,
        config: toDefaultRetrieveSkillConfig(agent),
        invocationMode: "default_answer",
        enabled: agent.retrievalEnabled,
      });
    },
    async (workspaceId, agentId, input, options) => {
      const draft = await agentRevisionRepository.readDraft(workspaceId, agentId);
      if (!draft) throw notFound("Agent draft not found");
      if (options.expectedDraftGeneration !== undefined && draft.generation !== options.expectedDraftGeneration) {
        throw conflict("Agent draft changed before the greeting proposal was applied; reload before saving again");
      }
      await agentRevisionRepository.mutateDraft(workspaceId, agentId, (snapshot) => ({ ...snapshot, greeting: input }));
      return input;
    },
  );
  const contextVariableRepository = new InMemoryContextVariableRepository(agentSkillRepository);
  const identityNonces = new Map<string, Date>();
  const identityNonceRepository = {
    async isUsed(nonce: string) {
      const expiresAt = identityNonces.get(nonce);
      return Boolean(expiresAt && expiresAt.getTime() > Date.now());
    },
    async markUsed(nonce: string, _workspaceId: string, expiresAt: Date) {
      if (identityNonces.has(nonce)) {
        throw new Error("Identity nonce has already been used");
      }
      identityNonces.set(nonce, expiresAt);
    },
    async deleteExpired(now: Date) {
      let deleted = 0;
      for (const [nonce, expiresAt] of identityNonces) {
        if (expiresAt.getTime() <= now.getTime()) {
          identityNonces.delete(nonce);
          deleted += 1;
        }
      }
      return deleted;
    },
  };
  const routineDefinitionRepository = new InMemoryRoutineDefinitionRepository(async (workspaceId, agentId) => {
    const canonicalRoutines = selectCanonicalRoutineDefinitions(
      [...routineDefinitionRepository.items.values()].filter((definition) => definition.agentId === agentId),
    );
    await agentRevisionRepository.mutateDraft(workspaceId, agentId, (snapshot) => ({ ...snapshot, routines: canonicalRoutines }));
  });
  const webhookDestinationRepository = new InMemoryWebhookDestinationRepository();
  const webhookDestinations = new DefaultWebhookDestinationAdapter(new WebhookDestinationService({
    repository: webhookDestinationRepository,
    auditService,
    encryption: { key: connectorEncryptionKeys(env) },
    assertPublicUrl: async () => undefined,
    routineReferences: routineDefinitionRepository,
    skillTargetUses,
  }));
  const webhookSkillDefinitionService = new WebhookSkillDefinitionService({
    repository: webhookSkillDefinitionRepository,
    destinations: webhookDestinations,
  });
  const apiConnections = new ApiConnectionService({
    repository: new InMemoryApiConnectionRepository(skillTargetUses),
    auditService,
    encryption: { key: connectorEncryptionKeys(env) },
    assertPublicUrl: async () => undefined,
    send: overrides.apiRequestSender ?? (async () => ({ kind: "failed", reason: "unreachable", durationMs: 0 })),
    skillTargetUses,
  });
  const slackSkillDefinitionService = new SlackSkillDefinitionService({
    repository: slackSkillDefinitionRepository,
    installations: slackInstallationRepository,
  });
  const skillCapabilityRegistry = createDefaultSkillCapabilityRegistry({
    mcp_tool: async ({ workspaceId }) =>
      (await mcpConnectionRepository.listByWorkspace(workspaceId)).map((connection) => ({
        id: connection.id,
        label: connection.displayName,
        status: connection.status,
      })),
    email: async ({ workspaceId }) =>
      (await customerEmailConnectionService.list(workspaceId)).map((connection) => ({
        id: connection.id,
        label: connection.displayName,
        status: connection.status,
      })),
    slack_post: async ({ workspaceId }) => {
      const status = await slackInstallationService.getStatus(workspaceId);
      return status.installationId
        ? [{ id: status.installationId, label: status.teamName ?? "Slack", status: status.status }]
        : [];
    },
    webhook_call: async ({ workspaceId }) =>
      (await webhookDestinations.list(workspaceId)).map((destination) => ({
        id: destination.id,
        label: destination.name,
        status: destination.lastDeliveryStatus ?? undefined,
      })),
    api_request: async ({ workspaceId }) =>
      (await apiConnections.list(workspaceId)).map((connection) => ({ id: connection.id, label: connection.name })),
    retrieve: async ({ workspaceId }) => {
      const [sources, manualDocumentCount] = await Promise.all([
        documentSourceRepository.listByWorkspaceIdWithDocumentCounts(workspaceId),
        documentSourceRepository.countDocumentsWithoutSource(workspaceId),
      ]);
      return [
        ...sources.map((source) => ({
          id: source.id,
          label: source.name,
          status: source.lastSyncStatus ?? undefined,
        })),
        ...(manualDocumentCount > 0
          ? [{
              id: MANUALLY_ADDED_DOCUMENTS_SOURCE_ID,
              label: "Manually added documents",
              status: "available",
            }]
          : []),
      ];
    },
  });
  const agentSkillsService = new AgentSkillsService({
    repository: agentSkillRepository,
    capabilities: skillCapabilityRegistry,
    logger,
  });
  const notificationRecipientPolicy = {
    describe: async (_workspaceId: string, emails: readonly string[]) => emails.map((email) => ({
      email: email.trim().toLowerCase(),
      state: "confirmation_not_required" as const,
    })),
    prepareDelivery: async (input: { emails: readonly string[] }) => ({
      eligibleEmails: [...input.emails],
      eligibleRecipients: input.emails.map((email) => ({ email, listUnsubscribeUrl: "" })),
      skippedRecipients: [],
    }),
    unsubscribeUrl: async () => "",
    resendConfirmation: async () => false,
    requestConfirmations: async () => undefined,
    confirm: async () => true,
    revoke: async () => true,
    resume: async () => true,
  };
  const notificationRecipientSuppressions = {
    suppress: async (_input: {
      email: string;
      reason: "hard_bounce" | "complaint";
      provider: string;
      providerEventId: string;
    }) => undefined,
  };
  const notificationDeliveries = new NotificationDeliveryReader({ list: async () => [] });
  const workspaceEventSubscriptions = overrides.workspaceEventSubscriptions ?? new EventSubscriptionService({
    store: new InMemoryWorkspaceEventSubscriptionStore(),
    sealer: taggingSealer,
    audit: auditService,
    assertPublicUrl: async () => undefined,
    allowHttpLoopback: false,
  });
  const contactDeliveryResolver = new ConfiguredContactDeliveryResolver(
    conversationRepository,
    agentRepository,
    new WorkspaceOwnerContactRecipientResolver(workspaceRepository, accountMembershipRepository),
    agentSkillRepository,
  );
  const operatorNoticeDestinations = new OperatorNoticeDestinationsReader({
    skills: agentSkillRepository,
    resolver: contactDeliveryResolver,
    recipientPolicy: notificationRecipientPolicy,
  });
  const noticeTests: AppDependencies["noticeTests"] = overrides.noticeTests ?? new NoticeTestService({
    destinations: contactDeliveryResolver,
    labels: {
      read: async ({ workspaceId, agentId }) => {
        const [agent, workspace] = await Promise.all([agentRepository.findByIdAndWorkspaceId(agentId, workspaceId), workspaceRepository.findById(workspaceId)]);
        return agent && workspace ? { agentName: agent.name, workspaceName: workspace.name } : null;
      },
    },
    recipientPolicy: notificationRecipientPolicy,
    admission: new TestNoticeAdmission({ countSince: async () => 0 }),
    lock: { withLock: async (_workspaceId, run) => ({ acquired: true as const, value: await run() }) },
    recorder: { record: async () => undefined },
    mailer: { send: async () => ({ dispatched: true }) },
    webhooks: { post: async () => undefined },
    receiptUrl: (deliveryId) => `http://localhost/api/v1/notice-receipts?token=${deliveryId}`,
  });
  const noticeReceipts: AppDependencies["noticeReceipts"] = overrides.noticeReceipts ?? new NoticeReceipts({
    signer: new NoticeReceiptTokenSigner(env.SESSION_COOKIE_SECRET),
    store: { recordReceipt: async () => ({ status: "missing" }) },
  });
  const accessGrantService = new AccessGrantService({
    repository: accessGrantRepository,
    lifecycleUnitOfWork: new InMemoryAccessGrantLifecycleUnitOfWork(accessGrantRepository),
    originMatcher: new DefaultOriginMatcher(),
    workspaceTokenSecret: env.WORKSPACE_TOKEN_SECRET,
    auditService,
  });
  const agentService = new AgentService(
    agentRepository,
    workspaceRepository,
    documentSourceRepository,
    overrides.embedConfigCacheInvalidator,
    accessGrantService,
    undefined,
    undefined,
    undefined,
    workspaceModelAvailability,
  );
  const publishedAgentRevisions = new PublishedTestAgentRevisionReader(contextVariableRepository);
  const testExecutionService = overrides.testExecutionService ?? {
    async start() { throw new Error("Test execution is not configured in this test app"); },
    async *streamMessage() { throw new Error("Test execution is not configured in this test app"); },
    async *streamRetry() { throw new Error("Test execution is not configured in this test app"); },
  } as unknown as TestExecutionService;
  // Mounted so the route-policy inventory sees the candidate eval routes; route tests that
  // exercise them build their own app around a real service.
  const revisionEvalRunService = {
    async start() { throw new Error("Revision eval runs are not configured in this test app"); },
    async get() { throw new Error("Revision eval runs are not configured in this test app"); },
    async retry() { throw new Error("Revision eval runs are not configured in this test app"); },
  } as unknown as RevisionEvalRunService;
  const contextVariableService = new ContextVariableService({
    repository: contextVariableRepository,
    agentReader: { get: agentService.get.bind(agentService) },
    agentSkillsReader: { list: agentSkillsService.list.bind(agentSkillsService) },
  });
  const authoredDirectiveService = new AuthoredDirectiveService({
    repository: agentRepository,
    coherenceChecker: {
      async check() {
        return {
          coherent: true,
          conflicts: [],
          rationale: "The candidate can be followed with the existing directives.",
        };
      },
    },
    registeredCapabilityNames,
    agentSkills: agentSkillRepository,
  });
  const skillCatalogRegistry = createDefaultSkillCatalogRegistry();
  const skillExecutorRegistry = overrides.skillExecutorRegistry ?? new SkillExecutorRegistry();
  const capabilityPolicy = new DefaultAllowCapabilityPolicy();
  const skillCatalogService = new SkillCatalogService({
    capabilityPolicy,
    registry: skillCatalogRegistry,
  });
  const skillAuthoringCatalog = new SkillAuthoringCatalogService({
    skillCatalog: skillCatalogService,
    externalSkills: externalSkillDefinitionService,
    agentSkills: agentSkillRepository,
    capabilities: skillCapabilityRegistry,
  });
  const actionComposition = createDefaultApplicationComposition({ logger });
  const routineDefinitionService = new RoutineDefinitionService({
    agentRepository,
    repository: routineDefinitionRepository,
    actionCapabilities: actionComposition.routineActionCapabilityMap,
    hostQueuedActionTypes: chatTurnQueuedActionTypes(actionComposition.actionHandlerRegistrations),
    skillAuthoringCatalog,
    contextVariableReader: contextVariableService,
    webhookDestinations: {
      existsByIdAndWorkspace: async (inputWorkspaceId, destinationId) =>
        webhookDestinations.existsByIdAndWorkspace(inputWorkspaceId, destinationId),
    },
    auditService,
  });
  // Real routine-servability wiring (matches src/app/server/dependencies.ts): a candidate or
  // publish call rejects an enabled routine whose skill, capability, webhook, or action reference
  // cannot serve, on top of the repository's own structural (directive-scope) gate.
  const agentRevisionService = new AgentRevisionService(agentRevisionRepository, randomUUID, {
    validateForServing: routineDefinitionService.validateForServing.bind(routineDefinitionService),
  }, logger);
  refreshEmbedConfigsOnVoiceReadinessChange({ credentials: workspaceProviderCredentialsService, publications: agentRevisionService, embedConfigs: agentService });
  const chatInferencePipeline: AppDependencies["chatInferencePipeline"] = {
    metadata: { capability: "chat" as const, provider: "openai" as const, model: "test" },
    complete: overrides.chatInferencePipelineComplete ?? (async () => textResult("")),
    stream() { return streamResult([""]); },
  };
  const directiveAuthorService = new DirectiveAuthorService({
    repository: agentRepository,
    textGenerationClient: {
      complete: async ({ signal: _signal, ...input }) =>
        (await chatInferencePipeline.complete(input)).text,
    },
    logger,
    telemetryService,
    buildStepScopeTag: scopeTag.step,
  });
  const routineDraftAssistService = new RoutineDraftAssistService({
    repository: agentRepository,
    textGenerationClient: {
      complete: async ({ signal: _signal, ...input }) =>
        (await chatInferencePipeline.complete(input)).text,
    },
    actionCatalog: [{ type: "contact.send", kind: "action" }],
    logger,
    telemetryService,
  });
  const starterPackDraftService = buildStarterPackDraftService({
    agentRepository,
    authoredDirectiveService,
    routineDefinitionService,
    routineDraftAssistService,
    chatInferencePipeline,
    languageDetector: new LlmResponseLanguageDetector(chatInferencePipeline),
    // The in-memory app answers every model call through its fake chat pipeline, so its
    // workspaces always count as having a chat model.
    chatReadiness: { assertChatConfigured: async () => undefined },
    logger,
    telemetryService,
  });
  const inMemoryStarterPackApply = createInMemoryStarterPackApply({ authoredDirectiveService, routineDefinitionService });
  const starterPackApplyService = new StarterPackApplyService({
    unitOfWork: inMemoryStarterPackApply.unitOfWork,
    findCompletedApply: inMemoryStarterPackApply.findCompletedApply,
    readNames: inMemoryStarterPackApply.readNames,
    assessCoherence: (inputWorkspaceId, agentId, candidates) =>
      authoredDirectiveService.assessCoherence(inputWorkspaceId, agentId, candidates),
    afterRoutineCommitted: (inputWorkspaceId, agentId, routine) =>
      routineDefinitionService.completeExternalDraftMutation(inputWorkspaceId, agentId, routine, "create"),
    audit: auditService,
    logger,
  });
  const agentSurfaceExtensions = new AgentSurfaceExtensionRegistry();
  // Mimic an EE deployment for OSS contract/unit tests so the runtime gate on
  // embed-only routes (settingsRoutes, agentRoutes, publicChatRoutes) doesn't
  // 404 them. A pass-through normalize keeps existing fixtures intact.
  agentSurfaceExtensions.register({
    key: "websiteEmbed",
    defaults: () => ({}),
    normalize: (value: unknown) => value,
    serialize: (value: unknown) => value,
    parse: (value: unknown) => value,
  });

  const teammateLabels = createTeammateLabelReader({ users: userRepository });
  const conversationActivityReads = createConversationActivityComposition({
    repositories: { conversationActivityRepository: conversationActivity, messageRepository },
    teammateLabels,
  }).reads;
  const documentImages = overrides.documentImages ?? new InMemoryDocumentImages();
  const replyBlocks = createReplyBlocksComposition({ env, evidenceImages: documentImages, metrics: metricsRegistry, logger });
  const conversationAttributeReads = new InMemoryConversationAttributeReads(contextVariableRepository, conversationRepository);
  conversationRepository.setAttributeValueMatcher(conversationAttributeReads.holdsValue);
  // The in-memory app runs no classification job; a reset reports it queued, and the Postgres
  // enqueue is covered by tests/integration/conversation-attribute-edits.integration.test.ts.
  const conversationAttributeEdits = new ConversationAttributeEditService({
    reads: conversationAttributeReads,
    values: contextVariableRepository,
    reclassification: { request: async () => undefined },
    audit: conversationAttributeEditAudit(auditService),
  });
  const chatHistoryService = new ChatHistoryService(
    conversationRepository,
    messageRepository,
    auditEventRepository,
    new InMemoryHistoryItemsRepository(conversationRepository, auditEventRepository, conversationAttributeReads.holdsValue),
    overrides.contactHistoryProvider ?? new NoopContactHistoryProvider(),
    overrides.answerFeedbackHistoryProvider,
    conversationOwnershipRepository,
    undefined,
    visitorRepository,
    teammateLabels,
    conversationActivityReads,
    replyBlocks.imageUrls,
    new ConversationAttributeService(conversationAttributeReads),
  );
  const routineStateStore = new InMemoryRoutineStateStore();
  const directiveStateStore = new InMemoryDirectiveStateStore();
  const publicChatActionAdvertisers = [
    ...(overrides.publicChatActionAdvertiser ? [overrides.publicChatActionAdvertiser] : []),
  ];
  const publicChatActionAdvertiser = publicChatActionAdvertisers.length === 0
    ? new NoopPublicChatActionAdvertiser()
    : publicChatActionAdvertisers.length === 1
      ? publicChatActionAdvertisers[0]
      : new ChainedPublicChatActionAdvertiser(publicChatActionAdvertisers);
  const fallbackReplyComposer = overrides.fallbackReplyComposer ?? new TestFallbackReplyComposer();
  const publishedRoutineSource = createPublishedRoutineRegistrationSource(routineDefinitionRepository, {
    onDefinitionError: ({ agentId, definitionId, error }) => {
      logger.warn(
        {
          agentId,
          definitionId,
          err: error instanceof Error ? error.message : String(error),
        },
        "Published routine definition failed to compile; skipping",
      );
    },
    onPinnedDefinitionError: ({ agentId, routineId, definitionId, error }) => {
      logger.warn(
        {
          agentId,
          routineId,
          definitionId,
          err: error instanceof Error ? error.message : String(error),
        },
        "Pinned routine definition failed to load or compile; skipping resume-only registration",
      );
    },
  });
  const staticRoutineRegistrations: RoutineRegistration[] = [];
  const loadTurnRoutineRegistrations = async (agentId: string, pinnedRoutineIds: string[]) => {
    let publishedRegistrations: RoutineRegistration[];
    try {
      publishedRegistrations = await publishedRoutineSource.load({ agentId });
    } catch (error) {
      logger.warn(
        {
          agentId,
          err: error instanceof Error ? error.message : String(error),
        },
        "Published routine definitions failed to load; continuing without DB-backed routines",
      );
      publishedRegistrations = [];
    }
    let pinnedRegistrations: RoutineRegistration[];
    try {
      pinnedRegistrations = await publishedRoutineSource.loadPinned({ agentId, routineIds: pinnedRoutineIds });
    } catch (error) {
      logger.warn(
        {
          agentId,
          routineIds: pinnedRoutineIds,
          err: error instanceof Error ? error.message : String(error),
        },
        "Pinned routine definitions failed to load; continuing without resume-only DB-backed routines",
      );
      pinnedRegistrations = [];
    }
    return { publishedRegistrations, pinnedRegistrations };
  };
  const routineProvider: ChatRoutineProvider = {
    describeStartable: async () => [],
    async reporterFor({ agentId, pinnedRoutineIds = [], routineInvocation }) {
      const { publishedRegistrations, pinnedRegistrations } = await loadTurnRoutineRegistrations(agentId, pinnedRoutineIds);
      const routinesById = new Map([...staticRoutineRegistrations, ...publishedRegistrations, ...pinnedRegistrations]
        .map((registration) => [registration.routine.id, registration.routine]));
      if (routinesById.size === 0) {
        return null;
      }
      // Mirrors the production provider: a bypassed turn's activator never runs, so a tool call started nothing.
      return createRoutineTurnReporter([...routinesById.values()], routineInvocation
        ? { invocation: { toolName: routineInvocation.toolName, outcome: () => null } }
        : {});
    },
    async forTurn({ modelGateway, agentId, pinnedRoutineIds = [], routineInvocation, responseLanguage, groundedAnswerRenderer }) {
      const { publishedRegistrations, pinnedRegistrations } = await loadTurnRoutineRegistrations(agentId, pinnedRoutineIds);
      const routineRegistry = new RoutineRegistry([
        ...staticRoutineRegistrations,
        ...publishedRegistrations,
      ]);
      const routinesById = new Map(routineRegistry.routines.map((routine) => [routine.id, routine]));
      for (const registration of pinnedRegistrations) {
        routinesById.set(registration.routine.id, registration.routine);
      }
      const routines = [...routinesById.values()];
      if (routineRegistry.isEmpty && routines.length === 0) {
        return null;
      }
      // Same port pairing production uses (routines/exposure/directInvocationTurn.ts).
      const direct = routineInvocation
        ? createDirectInvocationTurnPorts({
          registrations: [...staticRoutineRegistrations, ...publishedRegistrations, ...pinnedRegistrations],
          routines,
          invocation: routineInvocation,
        })
        : null;
      const runner = new DefaultRoutineRunner(
        routines,
        new RoutineNextStepSelector(modelGateway, {
          promptTemplate: loadPromptTemplate("chat/routine-next-step.md"),
        }),
        new RoutineStepRenderer(modelGateway, {
          promptTemplate: loadPromptTemplate("chat/routine-step-reply.md"),
          responseLanguage,
          groundedAnswerRenderer,
        }),
        undefined,
        { ...direct?.runnerOptions },
      );
      if (direct) {
        return {
          reporter: direct.reporter,
          activator: direct.activator,
          reentryGate: direct.reentryGate,
          slotCorrection: direct.slotCorrection,
          runner,
        };
      }
      return {
        reporter: createRoutineTurnReporter(routines),
        activator: routineRegistry.isEmpty
          ? { activate: async () => null }
          : routineRegistry.activator(modelGateway),
        runner,
      };
    },
  };
  const chatTurnRuntime = buildChatTurnRuntime({
    chatGateway,
    fallbackReplyComposer,
    skillOutcomeCapabilities: createSkillOutcomeCapabilityProvider(skillCatalogRegistry),
    metrics: metricsRegistry,
    logger,
    replyBlocks: replyBlocks.turnFactory,
    skillResultReplyBlocks: replyBlocks.skillResults,
  });
  const chatService = new ChatService({
    conversationRepository,
    messageRepository,
    retrievalTurn: new RetrievalTurnController(retrievalPipeline),
    chatGateway,
    auditService,
    turnRuntime: chatTurnRuntime,
    productAnalyticsService,
    workspaceRepository,
    workspaceTimeZones,
    bootstrapGreetingCacheRepository,
    usageLimitPolicy,
    agentService,
    agentRevisionRuntimeResolver: new AgentRevisionRuntimeResolver(publishedAgentRevisions),
    contextVariableRepository,
    turnRouter,
    conversationEngine: createConversationEngine(),
    routineStore: routineStateStore,
    // Mirror production wiring: a suspended routine bypasses the routine attempt.
    suspendedRoutineReader: routineStateStore,
    routineProvider,
    // Mirror production wiring (dependencyBuilders): a real route-scoped directive
    // runtime so authored directives are matchable in integration tests. Built-in
    // registrations stay empty to keep existing test prompts unchanged; the default
    // deterministic matcher covers `always` directives without an LLM gateway.
    directiveSteering: createRouteScopedDirectiveSteering({
      capabilityPolicy,
      registrations: [],
    }),
    // Per-conversation directive firing memory (#865) so lifecycle suppression is
    // exercised end-to-end; exposed on the returned harness for assertions.
    directiveStateStore,
    handoffWaitingMessageGenerator: overrides.handoffWaitingMessageGenerator,
    agentSkillTurnSkillProvider: overrides.agentSkillTurnSkillProvider ?? createAgentSkillTurnSkillProvider({
      agentSkills: agentSkillRepository,
      executorRegistry: skillExecutorRegistry,
      capabilityPolicy,
      skillResultRenderer: chatTurnRuntime.skillResultRenderer,
    }),
    conversationTurnRegistry: new InMemoryConversationTurnRegistry(
      new LoggingConversationTurnInterruptionObserver(logger, metricsRegistry),
    ),
    // Mirror production wiring: a human-owned conversation suppresses the agent's turn.
    conversationOwnershipReader: conversationOwnershipRepository,
    // Mirror production wiring: a reply cut off mid-stream keeps the part its listener heard.
    cutReplyStore: overrides.cutReplyStore ?? new InMemoryCutReplyStore(messageRepository, conversationRepository, auditEventRepository),
    ...(overrides.turnPlanCoordinator ? { turnPlanCoordinator: overrides.turnPlanCoordinator } : {}),
    logger,
  });
  const chatBootstrapService = new ChatBootstrapService(
    workspaceRepository,
    bootstrapGreetingCacheRepository,
    chatGateway,
    auditService,
    usageLimitPolicy,
    productAnalyticsService,
    agentService,
  );
  const agentStarterPromptReader = new RevisionGreetingStarterPromptReader(
    agentService,
    new AgentRevisionRuntimeResolver(publishedAgentRevisions),
  );
  const chatModelImageReading = createChatModelImageReading({
    resolver: { resolveSelection: (capability, input) => llmSelectionResolver.resolveSelection(capability, input) },
    logger,
  });
  const visitorImageAvailability = createVisitorImageAvailability({ agents: agentRepository, publishedRevisions: publishedAgentRevisions, modelReading: chatModelImageReading });
  const visitorImages = new VisitorImageService({
    store: new InMemoryVisitorImageStore(),
    objects: visitorImageObjectStore(documentStorage),
    reader: overrides.visitorImageReader ?? { read: async () => ({ kind: "read", description: "A photo the test uploaded." }) },
    audit: visitorImageAudit(auditService),
    availability: visitorImageAvailability,
    usage: usageLimitPolicy,
    metrics: metricsRegistry,
    logger,
  });
  const assistantChatService = new AssistantChatService(chatService, chatBootstrapService, {
    visitorImages,
    itemSelections: new ItemSelectionTurns({
      conversations: conversationRepository,
      messages: messageRepository,
      analytics: productAnalyticsService,
      metrics: metricsRegistry,
      logger,
    }),
  });
  const agentTurnProbeService = new AgentTurnProbeService({
    conversationReader: new ProbeConversationReader(conversationRepository),
    agentReader: {
      findAgentForProbe: (agentId, workspaceId) => agentService.resolve(workspaceId, agentId),
    },
    routineReader: new ProbeRoutineReader(routineDefinitionService),
    abuseControl: abuseControlService,
    audit: auditService,
    abusePolicy: {
      limit: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS,
      windowMs: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS,
    },
    turnRunner: {
      run: async (input) => {
        const receipt = await chatService.answerWithReceipt({
          ...input,
          stream: false,
          executionMode: "safe_test",
        });
        return {
          conversationId: receipt.response.conversationId,
          userMessageId: receipt.userMessageId,
          assistantMessageId: receipt.response.assistantMessageId,
          agentId: receipt.response.agentId ?? input.agentId,
          answer: receipt.response.answer,
          citations: receipt.response.citations ?? [],
          skillOutcome: receipt.response.skillOutcome,
          answerOutcome: receipt.response.answerOutcome,
          activitySummary: receipt.response.activitySummary,
          activityTrace: receipt.response.activityTrace,
          turnTrace: receipt.response.turnTrace,
        };
      },
    },
  });
  // The action outbox drain never runs in tests; a runtime with no handlers claims nothing.
  const actionDispatchJobRuntime = new BackgroundJobRuntime({
    store: {
      claimNext: async () => null,
      renewLease: async () => false,
      complete: async () => "superseded",
      retry: async () => null,
      deadLetter: async () => false,
    },
    handlers: [],
    logger,
  });
  const actionOutboxQueueDepthReporter = new PeriodicTaskRunner({
    id: "action-outbox-queue-depth-stub",
    intervalMs: 999_999_999,
    run: async () => undefined,
    logger,
  });
  const assistantHistoryService = new AssistantHistoryService(chatHistoryService);
  const publicConversationEventBus = overrides.publicConversationEventBus ?? new InMemoryPublicConversationEventBus();
  const operatorReplyService = new OperatorReplyService({
    auditService,
    publicConversationEventBus,
    customerReplyDelivery: { route: async () => null },
    logger,
  });
  const workspaceInvalidationPublisher: WorkspaceInvalidationPublisher = {
    enqueue: () => ({ accepted: false, reason: "disabled" }),
  };
  // No review runs against the in-memory app, so it holds no drafts for a claim, reply or ingest to supersede.
  const noHeldReplies = {
    supersedePendingForConversation: async () => 0,
    clearDiscardedAttention: async () => 0,
  };
  // Without row locks, "locking" a conversation is finding it in its workspace.
  const lockableConversations = {
    lockForUpdate: async (conversationId: string, workspaceId: string) =>
      (await conversationRepository.findByIdAndWorkspaceId(conversationId, workspaceId)) !== null,
  };
  const conversationOwnershipService = new ConversationOwnershipService({
    conversations: conversationRepository,
    ownership: conversationOwnershipRepository,
    // The in-memory stores have no transactions; atomicity is covered against Postgres.
    changes: {
      run: (work) => work({
        conversations: lockableConversations,
        ownership: conversationOwnershipRepository,
        outbox: actionOutbox,
        activity: conversationActivity.writer(),
        heldReplies: noHeldReplies,
      }),
    },
    replyWrites: {
      run: (work) => work({
        conversations: lockableConversations,
        ownership: conversationOwnershipRepository,
        reply: { messages: messageRepository, conversations: conversationRepository, outbox: actionOutbox },
        activity: conversationActivity.writer(),
        heldReplies: noHeldReplies,
      }),
    },
    operators: conversationOperatorDirectory,
    operatorIdentities: operatorIdentityResolver,
    replies: operatorReplyService,
    audit: auditService,
    publisher: workspaceInvalidationPublisher,
    logger,
  });
  const conversationIngestService = new ConversationIngestService({
    // The in-memory stores have no transactions; atomicity is covered against Postgres.
    unitOfWork: {
      run: (work) => work({
        conversations: {
          createIfAbsent: (input) => conversationRepository.createIfAbsent(input),
          lockForUpdate: async (conversationId, workspaceId) =>
            (await conversationRepository.findByIdAndWorkspaceId(conversationId, workspaceId)) !== null,
          touch: (conversationId, workspaceId) => conversationRepository.touch(conversationId, workspaceId),
        },
        messages: messageRepository,
        ownership: conversationOwnershipRepository,
        activity: conversationActivity.writer(),
        heldReplies: noHeldReplies,
      }),
    },
    ownership: conversationOwnershipService,
    publisher: workspaceInvalidationPublisher,
  });
  const agentRetrievalScope = createAgentRetrievalScopeResolver({ agentRepository });
  const retrievalSearchService = new RetrievalSearchService(retrievalPipeline, agentRetrievalScope);
  const retrievalAnswerService = new RetrievalAnswerService({
    retrievalPipeline,
    chatGateway,
    usageLimitPolicy,
    auditService,
    agentRetrievalScope,
  });
  const retrievalProbeService = new RetrievalProbeService({
    retrievalSearch: retrievalSearchService,
    abuseControl: abuseControlService,
    audit: auditService,
    abusePolicy: {
      limit: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS,
      windowMs: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS,
    },
  });
  const testChatService = new TestChatService({
    executions: testExecutionService,
    createId: randomUUID,
    abuseControl: abuseControlService,
    audit: auditService,
    abusePolicy: {
      limit: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS,
      windowMs: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS,
    },
  });
  const platformSettingsService = new PlatformSettingsService({
    workspaceRepository,
    auditService,
    agentService,
    accessGrantService,
    publicChatBaseUrl: env.PUBLIC_CHAT_BASE_URL,
  });
  const retrievalDefaultsProvider = createSystemRetrievalDefaultsProvider();
  const approvalDecisionService = new ApprovalDecisionService(
    {
      listPending: async () => [],
      loadByHandle: async () => null,
      claimInTransaction: async () => null,
    },
    {
      resume: async () => {
        throw new Error("approval_resume_not_configured");
      },
    },
    conversationActivity,
    {
      resolveWorkspaceRole: (caller) => accountAccessService.resolveWorkspaceRole(caller),
    },
  );
  const evalRepository = createInMemoryEvalRepository();
  const evalSnapshotService = new EvalSnapshotService(
    conversationRepository,
    messageRepository,
    agentRepository,
    retrievalDefaultsProvider,
    createRetrievalSkillSettingsResolver(),
    evalRepository,
  );
  const evalMessageCaseService = new EvalMessageCaseService(
    evalRepository,
    evalSnapshotService,
    logger,
  );
  const evalRunService = new EvalRunService(
    evalRepository,
    {
      async retrieve(_input: { history: unknown[] }) { return { chunks: [] }; },
      async answer(_input: { history: unknown[]; runId: string }) {
        return { chunks: [], answer: "" };
      },
    },
    {
      async judge({ assertion }) {
        return { assertion, status: "error" as const, reason: "Judge is not configured in test app." };
      },
    },
    workbenchReplayRunner,
    logger,
  );
  const evalCaseService = new EvalCaseService(evalRepository);
  const evalSuiteService = new EvalSuiteService(evalRepository, evalRunService, logger);
  const qualitySignalsService = {
    getQualityStats: async () => ({ backlog: {}, voice: null }),
    listLowQualityTurns: async () => ({ items: [], total: 0 }),
  };
  const qualityTriageService = {
    triageStates: ["open", "acknowledged", "resolved", "dismissed"] as [string, ...string[]],
    resolutionReasons: ["knowledge_gap", "retrieval_issue", "agent_behavior", "platform_bug", "expected_behavior", "out_of_scope", "invalid_feedback", "other"] as [string, ...string[]],
    setTriageState: async () => ({ kind: "not_found" as const }),
  };
  const audiencePulseService = {
    read: async () => ({ kind: "not_generated" }),
    refresh: async () => ({ kind: "not_generated" }),
    readEvidenceAnchor: async () => null,
  } as unknown as AppDependencies["audiencePulseService"];
  const copilotRepository = new InMemoryCopilotRepository();
  const copilotReplayEvidenceRepository = new InMemoryCopilotReplayEvidenceRepository();
  const copilotAgentVersion = { get: (workspaceId: string, agentId: string) => agentService.get(workspaceId, agentId) };
  const copilotEvalCaseReader = {
    findCase: (workspaceId: string, caseId: string) => evalCaseService.findCaseWithSourceAgent(workspaceId, caseId),
  };
  const copilotAgentSkillConfig = {
    getDefaultAnswerSkill: async (workspaceId: string, agentId: string) => {
      const skill = await agentSkillRepository.findDefaultAnswer(workspaceId, agentId);
      return skill ? { enabled: skill.enabled, config: skill.config ?? {} } : null;
    },
  };
  const crawlerProvider = {
    async fetchPageWithScreenshot() { return { url: "", title: null, text: "", links: [], screenshot: null, faviconUrl: null }; },
    async crawlSite() { return []; },
    async isBrowserTransportAvailable() { return false; },
  };
  const websiteCrawlerLimits = { defaultLimit: 100, maxLimit: 1000 };
  const agentWizardService = new AgentWizardService({
    textGenerationClient: {
      complete: async ({ signal: _signal, ...input }) => (await chatInferencePipeline.complete(input)).text,
    },
    agentService,
    documentStorage,
    websiteCrawlJobService,
    crawlerProvider,
    assertPublicWebsiteUrl: async () => {},
    crawlerLimits: websiteCrawlerLimits,
    auditService,
  });
  const copilotProposalAdapters = [
    createDirectiveCopilotProposalAdapter({ authoredDirectiveService, directiveAuthorService, agentService }),
    createAgentSettingCopilotProposalAdapter({ agentService }),
    createAgentGreetingCopilotProposalAdapter({ agentService, agentRevisions: agentRevisionService }),
    createAgentPublicationProposalAdapter({ revisions: agentRevisionService, agents: agentService }),
    createRoutineCopilotProposalAdapter({ agentService, routineDraftAssistService, routineDefinitionService }),
    createAgentSkillCopilotProposalAdapter({ agentService, agentSkillsService, skillCapabilityRegistry }),
    createContextVariableCopilotProposalAdapter({ contextVariables: contextVariableService }),
    createDocumentCopilotProposalAdapter({
      documentAuthoring: createCopilotDocumentAuthoringPort(documentIngestionService),
      documentDeletion: documentDeletionService,
      workspaceAccount: createCopilotWorkspaceAccountResolver({ workspaceRepository }),
    }),
    createIngestionSettingsCopilotProposalAdapter({ ingestionSettings: ingestionSettingsService }),
    createWorkspaceSettingCopilotProposalAdapter({ workspaceSetting: createCopilotWorkspaceSettingPort(platformSettingsService) }),
    createPrivacySettingCopilotProposalAdapter({ privacySettings: privacySettingsService }),
    createTimeZoneSettingCopilotProposalAdapter({ timeZoneSettings: timeZoneSettingsService }),
    createAgentCopilotProposalAdapter({
      agentCreation: { createFromWizard: (input) => agentWizardService.createAgentFromWizard(input) },
      workspaceAccount: createCopilotWorkspaceAccountResolver({ workspaceRepository }),
    }),
    createWebsiteCrawlCopilotProposalAdapter({
      websiteCrawl: { assertCrawlUrlAllowed: assertPublicWebsiteUrl, normalizeCrawlUrl: normalizeBaseUrl, enqueue: websiteCrawlJobService.enqueue.bind(websiteCrawlJobService) },
      workspaceAccount: createCopilotWorkspaceAccountResolver({ workspaceRepository }),
      crawlPolicy: () => ({ enabled: true, defaultLimit: 1000, maxLimit: 1000 }),
    }),
  ] as const;
  const websiteAnalysisProbeService = new WebsiteAnalysisProbeService({
    agentWizardAnalysis: {
      analyzeWebsite: async ({ url, workspaceId, accountId }) => {
        const { screenshotBase64: _screenshot, screenshotUnavailableReason: _reason, ...analysis } =
          await agentWizardService.analyzeWebsite({ url, workspaceId, accountId });
        return analysis;
      },
    },
    abuseControl: abuseControlService,
    audit: auditService,
    abusePolicy: {
      limit: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS,
      windowMs: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS,
    },
  });
  const copilotWorkspaceRouteKeyResolver = createCopilotWorkspaceRouteKeyResolver({ workspaceRepository });
  const copilotCapabilityRunner = new AgenticCapabilityRunner({
    runtime: new DefaultAgentRuntime({ gateway: new TextRoutedToolCallingGateway(chatInferencePipeline) }),
  });
  const copilotPrompt = loadPromptTemplate("copilot/system.md");
  const scopedRoutineReferences = createRoutineScopedReferenceGuard({
    listDirectiveTags: async ({ workspaceId, agentId }) =>
      (await authoredDirectiveService.list(workspaceId, agentId)).map((directive) => directive.tags),
    buildStepScopeTag: scopeTag.step,
  });
  const retrievalAuthoring = new AgentRetrievalAuthoringService({
    agentSkills: agentSkillsService,
    defaults: retrievalDefaultsProvider,
    documentSources: documentSourceRepository,
  });
  const deliveryFailureRecords = createInMemoryDeliveryFailures().failures;
  const heldReplies: AppDependencies["heldReplies"] & CopilotHeldReplyQueuePort = overrides.heldReplies ?? {
    list: async () => ({ items: [], nextCursor: null }),
    current: async () => ({ heldReply: null }),
    longestWaiting: async () => ({ total: 0, items: [] }),
    release: async () => { throw notFound("Held reply not found"); },
    discard: async () => { throw notFound("Held reply not found"); },
  };
  const copilotToolCatalog = createCopilotToolCatalog({
    // No turn here runs in the onboarding mode, so no model is handed the onboarding tools.
    mode: { tools: { onboarding: { addSource: unreachableOnboarding, recordAnswer: unreachableOnboarding, cardFor: unreachableOnboarding, jobDescription: unreachableOnboarding }, onboardingCards: copilotRepository } },
    emailChannel: null,
    deliveryFailures: deliveryFailureRecords,
    heldReplies,
    agentService: {
      get: agentService.get.bind(agentService),
      listExisting: agentService.listExisting.bind(agentService),
      resolve: agentService.resolve.bind(agentService),
    },
    routineDefinitionService: {
      get: routineDefinitionService.get.bind(routineDefinitionService),
      list: routineDefinitionService.list.bind(routineDefinitionService),
      validate: routineDefinitionService.validate.bind(routineDefinitionService),
      advisoryCatalog: routineDefinitionService.advisoryCatalog.bind(routineDefinitionService),
    },
    chatHistoryService,
    voiceRecordings: voiceRecordings.recordings,
    agentTurnProbe: agentTurnProbeService,
    retrievalProbe: retrievalProbeService,
    testChat: testChatService,
    websiteAnalysisProbe: websiteAnalysisProbeService,
    documentSearchService,
    documentInventory: {
      listInventoryForWorkspace: documentIngestionService.listInventoryForWorkspace.bind(documentIngestionService),
    },
    documentChunks: chunkRepository,
    documentMaintenance: {
      reprocessDocument: documentIngestionService.reprocessEligible.bind(documentIngestionService),
      reprocessSource: (input) => documentSourceReprocessService.reprocessSource(input),
      recrawlSource: documentSourceRecrawlService.recrawlSource.bind(documentSourceRecrawlService),
      setRecrawlCadence: (input) => websiteRecrawl.scheduleService.setRecrawlCadence(input),
    },
    evalResultsService: evalCaseService,
    evalCaseCapture: new EvalCaseCaptureService({
      messageCases: evalMessageCaseService,
      audit: auditService,
    }),
    evalSuiteProbe: new EvalSuiteProbeService({
      suite: evalSuiteService,
      abuseControl: abuseControlService,
      audit: auditService,
      abusePolicy: {
        limit: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS,
        windowMs: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS,
      },
    }),
    evalCaseReplay: new EvalCaseReplayService({
      cases: copilotEvalCaseReader,
      evidence: copilotReplayEvidenceRepository,
      agentDirectives: {
        listDirectives: async (workspaceId, agentId) => {
          const agent = await agentService.resolve(workspaceId, agentId);
          return serializeAuthoredDirectivesWithIds(agent).map((directive) => ({
            id: directive.id,
            config: directive.config as unknown as Record<string, unknown>,
          }));
        },
      },
      runs: {
        execute: (input) => evalRunService.execute({
          ...input,
          overrides: input.overrides as EvalRunOverrides | undefined,
        }),
      },
      abuseControl: abuseControlService,
      audit: auditService,
      abusePolicy: {
        limit: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS,
        windowMs: env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS,
      },
    }),
    proposalEvidence: {
      evidence: copilotReplayEvidenceRepository,
      agentVersion: copilotAgentVersion,
      agentSkillConfig: copilotAgentSkillConfig,
      cases: copilotEvalCaseReader,
    },
    pendingApprovals: approvalDecisionService,
    replyDraft: { draft: async () => { throw new Error("reply draft is not wired in the test app"); } },
    qualitySignalsService,
    qualityTriageService,
    audiencePulseService,
    documentStatusService: documentIngestionService,
    documentSourceStatusService: documentIngestionService,
    agentSkillsService,
    skillCapabilityRegistry,
    operatorNoticeDestinations,
    noticeTests: {
      send: async (input) => {
        const result = await noticeTests.send(input);
        if ("refused" in result) throw noticeTestRefusalError(result);
        return result;
      },
    },
    notificationDeliveries,
    eventSubscriptions: workspaceEventSubscriptions,
    contextVariables: contextVariableService,
    conversationAttributeEdits,
    contextVariableUsers: {
      listContextVariableUsers: async () => {
        throw new Error("contextVariableUsers reads agent snapshots in Postgres; the test app does not wire it");
      },
    },
    workspaceSettings: {
      async getRetrievalDefaults(workspaceId) {
        return retrievalDefaultsProvider.getDefaults(workspaceId);
      },
      async getIngestionSettings(workspaceId) {
        return ingestionSettingsService.getForWorkspace(workspaceId);
      },
      async getEmbeddingCoverage(workspaceId) {
        return documentProcessingJobRepository
          .getWorkspaceCanonicalEmbeddingCoverage(workspaceId);
      },
      async listLlmModels(workspaceId) {
        return workspaceLlmCapabilitySettingsService.listForWorkspace(workspaceId);
      },
      async getManagedLlmModels(workspaceId) {
        return resolveWorkspaceManagedLlmModels(llmSelectionResolver, workspaceId);
      },
      async getProviderCredentialHealth(workspaceId) {
        return {
          encryptionConfigured: workspaceProviderCredentialsService.isEncryptionConfigured(),
          credentials: await workspaceProviderCredentialsService.listConfigured(workspaceId),
          envProviderAvailability: {
            openai: Boolean(env.OPENAI_API_KEY),
            "openai-compatible": Boolean(env.OPENAI_COMPATIBLE_API_KEY ?? env.OPENAI_API_KEY),
            gemini: Boolean(env.GEMINI_API_KEY),
            claude: Boolean(env.ANTHROPIC_API_KEY),
          },
        };
      },
      getPrivacySettings: (workspaceId) => privacySettingsService.get(workspaceId),
      getTimeZoneSettings: (workspaceId) => timeZoneSettingsService.get(workspaceId),
      async getGeneralSettings(workspaceId) {
        const { settings, agentId } = await platformSettingsService.getVersionedForWorkspace(workspaceId);
        return { ...settings, agentId };
      },
    },
    proposalRepository: copilotRepository,
    proposalRecovery: { recoverOperatorMcpProposal: async () => ({ status: "conflict" }) },
    proposalAdapters: copilotProposalAdapters,
    auditService,
    productDocs: new ProductDocsService(),
    workspaceRouteKeyResolver: copilotWorkspaceRouteKeyResolver,
    revisions: agentRevisionService,
    routines: {
      findCreateConflict: routineDefinitionService.findCreateConflict.bind(routineDefinitionService),
      get: routineDefinitionService.get.bind(routineDefinitionService),
      validateForDraftMutation: routineDefinitionService.validateForDraftMutation.bind(routineDefinitionService),
      advisoryCatalog: routineDefinitionService.advisoryCatalog.bind(routineDefinitionService),
    },
    scopedReferences: scopedRoutineReferences,
    reviewedProposalExecution: {
      executeMcpReviewedProposal: async (input) => {
        if (!operatorCopilotService) throw new Error("Operator Copilot execution service is not initialized");
        return operatorCopilotService.executeMcpReviewedProposal(input);
      },
    },
    reviewedProposalOutcome: {
      getMcpReviewedProposal: async (input) => {
        if (!operatorCopilotService) throw new Error("Operator Copilot execution service is not initialized");
        return operatorCopilotService.getMcpReviewedProposal(input);
      },
    },
    cancelReviewedProposal: {
      cancelMcpReviewedProposal: async (input) => {
        if (!operatorCopilotService) throw new Error("Operator Copilot execution service is not initialized");
        return operatorCopilotService.cancelMcpReviewedProposal(input);
      },
    },
    proposalDetail: {
      getProposalDetail: async (input) => {
        if (!operatorCopilotService) throw new Error("Operator Copilot proposal service is not initialized");
        return operatorCopilotService.getProposalDetail(input);
      },
    },
    retrievalAuthoring,
    agentSettings: agentService,
    ingestionSettings: ingestionSettingsService,
    directiveAuthor: directiveAuthorService,
    directives: authoredDirectiveService,
    workspaceSetupState: workspaceSummaryService,
    documents: new DocumentReviewedOperationService(
      documentRepository,
      documentIngestionService,
      documentDeletionService,
      new NoopDocumentCapacityReadPort(),
      documentSourceReprocessService,
      workspaceIngestionReprocessService,
    ),
  });
  // `copilotToolCatalog` and `operatorCopilotService` are mutually dependent (its reviewed-proposal
  // tools call back into this service; the service runs the tools), so the closures above reference
  // this `const` ahead of its declaration, mirroring production wiring in `app/server/dependencies.ts`.
  const copilotContext = createCopilotContext({ workspaceSetupState: workspaceSummaryService, capabilityRunner: copilotCapabilityRunner, usageLimitPolicy, prompt: copilotPrompt, workspaceRouteKeyResolver: copilotWorkspaceRouteKeyResolver, logger });
  const operatorCopilotService: OperatorCopilotService = new OperatorCopilotService({ contributedProposals: noContributedCopilotProposals,
    contextContributors: copilotContext.contributors,
    repository: copilotRepository,
    threads: copilotRepository,
    capabilityRunner: copilotCapabilityRunner,
    usageLimitPolicy,
    auditService,
    proposalAdapters: copilotProposalAdapters,
    prompt: copilotPrompt,
    workspaceRouteKeyResolver: copilotWorkspaceRouteKeyResolver,
    tools: copilotToolCatalog,
    currentAuthorization: {
      hasAllPermissions: ({ workspaceId, accountId, operatorUserId, requiredPermissions }) =>
        accountAccessService.hasAllWorkspacePermissions({
          accountId,
          userId: operatorUserId,
          principal: { type: "session_user", userId: operatorUserId },
          workspaceId,
          permissions: requiredPermissions,
        }),
    },
  });
  const apiPrincipalAuthenticator = new ApiPrincipalAuthenticator({
    repository: machineAccessRepository,
    accountAccess: accountAccessService,
  });
  const personalCredentialService = new PersonalCredentialService({
    repository: machineAccessRepository,
    accountAccess: accountAccessService,
    audit: auditService,
  });
  const serviceAccountService = new ServiceAccountService({
    repository: machineAccessRepository,
    accountAccess: accountAccessService,
    audit: auditService,
  });
  const credentialExpiryWarningLifecycle = new CredentialExpiryWarningService({
    repository: machineAccessRepository,
    audit: auditService,
    logger,
  });
  const authService = new AuthService({
    env,
    auditService,
    accountRepository,
    userRepository,
    sessionRepository,
    federatedIdentityRepository,
    authFunnelRepository,
    workspaceService,
    accountAccessService,
    accountInvitationService,
    apiPrincipalAuthenticator,
    organizationCreationGuard,
    organizationProvisioner: new InMemoryOrganizationProvisioner(
      accountRepository,
      userRepository,
      accountAccessService,
      workspaceService,
    ),
  });
  const agentBundleImportRepository = new InMemoryAgentBundleImportRepository();
  const agentBundleServices = createAgentBundleServices({
    auditService,
    imports: agentBundleImportRepository,
    importOrphanAgeMs: 15 * 60 * 1_000,
    metrics: metricsRegistry,
    agentService,
    authoredDirectiveService,
    agentSkillsService,
    contextVariableService,
    routineDefinitionService,
    capabilityRegistry: skillCapabilityRegistry,
    agentRepository,
    mcpConnectionRepository,
    externalSkillDefinitionRepository,
    modelAvailability: workspaceModelAvailability,
  });
  // By default the same live definitions the test routine provider activates from, so
  // the catalog a calling agent reads matches what a tool call can admit; a test may
  // compose the production reader over the published-revision fixture instead.
  const agentToolCatalog = overrides.agentToolCatalog?.({ agentRepository, agentRevisionReader: publishedAgentRevisions })
    ?? createAgentToolCatalog({
      agents: {
        find: async ({ workspaceId, agentId }) => {
          const agent = await agentRepository.findByIdAndWorkspaceId(agentId, workspaceId);
          return agent ? { name: agent.name, description: null } : null;
        },
      },
      publishedRoutines: {
        listPublished: ({ agentId }) => routineDefinitionRepository.listActiveByAgent(agentId),
      },
    });
  // `agent_voice_runtime_connections` in memory, keyed by agent, and its per-agent lock.
  const voiceRuntimeConnectionRows = new Map<string, VoiceRuntimeConnection>();
  const lockedVoiceRuntimeAgents = new Set<string>();
  const voiceRuntimeConnectionStore: VoiceRuntimeConnectionStore = {
    find: async ({ workspaceId, agentId }) => {
      const row = voiceRuntimeConnectionRows.get(agentId);
      return row?.workspaceId === workspaceId ? row : null;
    },
    save: async (connection) => {
      voiceRuntimeConnectionRows.set(connection.agentId, connection);
    },
    remove: async ({ workspaceId, agentId }) => {
      if (voiceRuntimeConnectionRows.get(agentId)?.workspaceId === workspaceId) voiceRuntimeConnectionRows.delete(agentId);
    },
  };
  const voiceRuntimeProvisioners = createVoiceRuntimeProvisioners(voiceVendorFetch);
  const voiceSessionStarts = createVoiceSessionStartComposition({
    agentRepository,
    publication: publishedAgentRevisions,
    starts: voiceSessions,
    connections: voiceRuntimeConnectionStore,
    greetings: chatBootstrapService,
    sessionLanguages: voiceRuntimeProvisioners,
    credentials: workspaceProviderCredentialsService,
    fetch: voiceVendorFetch,
    metricsRegistry,
    logger,
  });
  const voiceRuntimeConnections = createVoiceRuntimeConnectionComposition({
    connections: voiceRuntimeConnectionStore,
    lock: {
      run: async (agent, work) => {
        if (lockedVoiceRuntimeAgents.has(agent.agentId)) return { ran: false };
        lockedVoiceRuntimeAgents.add(agent.agentId);
        try {
          return { ran: true, value: await work() };
        } finally {
          lockedVoiceRuntimeAgents.delete(agent.agentId);
        }
      },
    },
    agentRepository,
    agentService,
    accessGrants: accessGrantService,
    credentials: workspaceProviderCredentialsService,
    provisioners: voiceRuntimeProvisioners,
    appBaseUrl: env.APP_BASE_URL,
    auditService,
    metricsRegistry,
    logger,
  });
  keepVoiceRuntimesInStepWithAgents({ agents: agentService, connections: voiceRuntimeConnections });
  const dependencies: AppDependencies = {
    env,
    noticeMail: { send: async () => ({ dispatched: false }) },
    accountAdministrators: { list: async () => [] },
    agentBundleExportService: agentBundleServices.exportService,
    agentBundleImportService: agentBundleServices.importService,
    agentBundleImportCleanupWorker: agentBundleServices.cleanupWorker,
    workspaceInvalidationPublisher,
    conversationLinks: { resolve: async () => null },
    realtimePublisherLifecycle: { shutdown: async () => undefined },
    credentialExpiryWarningLifecycle,
    periodicTasksLifecycle: { start: async () => undefined, stop: async () => undefined },
    periodicTaskHandlesById: new Map(),
    realtimeRolloutPolicy: overrides.realtimeRolloutPolicy ?? { allows: () => false },
    logger,
    operatorCopilotService,
    copilotContextContributors: copilotContext.contributors,
    copilotEmptyStateService: copilotContext.emptyState,
    operatorMcpGrantService: { list: async () => ({ grants: [], canViewWorkspace: false }), get: async () => null, revoke: async () => null } as never,
    operatorMcpReadiness: Promise.resolve(false),
    operatorMcpClientResolver: { resolve: async () => { throw new Error("Operator MCP is disabled in the test app"); } },
    copilotToolCatalog,
    copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
    copilotCapabilityRunner,
    copilotPrompt,
    copilotWorkspaceRouteKeyResolver,
    qualitySignalsService: qualitySignalsService as any,
    audiencePulseService,
    copilotRepository,
    metricsRegistry,
    telemetryService,
    errorReportingService: persistentErrorReportingService,
    productAnalyticsService,
    capabilityPolicy,
    usageLimitPolicy,
    usageEventRecorder,
    organizationCreationGuard,
    publicChatActionAdvertiser,
    publicConversationEventBus,
    contactHistoryProvider: overrides.contactHistoryProvider ?? new NoopContactHistoryProvider(),
    applicationRouteMounts: overrides.applicationRouteMounts ?? [],
    emailChannel: overrides.emailChannel,
    applicationModules: new ApplicationModuleCoordinator({
      logger,
      registry: createApplicationExtensionRegistry(),
    }),
    auditService,
    mailService: createMailService({ MAIL_DRIVER: "noop" }),
    accountAccessService,
    accountInvitationService,
    workspaceSessionService,
    abuseControlService,
    workspaceProviderCredentialsService,
    oauthConnectionService,
    slackInstallationService,
    customerEmailOAuthService,
    customerEmailConnectionService,
    emailSkillDefinitionService,
    webhookSkillDefinitionService,
    slackSkillDefinitionService,
    skillCapabilityRegistry,
    agentSkillsService,
    operatorNoticeDestinations,
    notificationDeliveries: overrides.notificationDeliveries ?? notificationDeliveries,
    noticeTests,
    noticeReceipts,
    workspaceEventLog: overrides.workspaceEventLog ?? new WorkspaceEventLog({ store: new InMemoryWorkspaceEventLogStore() }),
    workspaceEventSubscriptions,
    notificationRecipientPolicy,
    notificationRecipientSuppressions,
    emailSkillActivityRepository,
    mcpConnectionService,
    externalSkillDefinitionService,
    webhookDestinations,
    apiConnections,
    workspaceLlmCapabilitySettingsService,
    llmCapabilityResolver,
    chatReadiness,
    authService,
    apiPrincipalAuthenticator,
    apiPrincipalRouteInventory,
    requestSource: requestSourceDigestPort,
    personalCredentialService,
    serviceAccountService,
    accessGrantService,
    passwordResetService: new PasswordResetService({
      env,
      auditService,
      accountRepository,
      userRepository,
      authFunnelRepository,
      accountAccessService,
      workspaceService,
      passwordResetTokenRepository,
      mailService: createMailService({ MAIL_DRIVER: "noop" }),
    }),
    emailVerificationService: new EmailVerificationService({
      env,
      auditService,
      userRepository,
      emailVerificationTokenRepository,
      mailService: createMailService({ MAIL_DRIVER: "noop" }),
    }),
    authFunnelService: new AuthFunnelService({
      env,
      repository: authFunnelRepository,
      auditService,
    }),
    sessionSignOutService: new SessionSignOutService({ sessionRepository, auditService }),
    workspaceService,
    workspaceSummaryService,
    ingestionSettingsService,
    documentTypeCatalogService,
    metadataFieldSuggestionProvider: new MetadataFieldSuggestionService(
      documentTypeCatalogService,
      documentRepository,
    ),
    metadataRuleFieldReferenceProvider: new MetadataRuleFieldReferenceService(agentSkillRepository),
    embeddingCoverageReport: documentProcessingJobRepository,
    chunkRepository,
    documentRepository,
    documentIngestionService,
    documentSourceRepository,
    documentImportService,
    documentSearchService,
    documentSearchHistoryService,
    workspaceIngestionReprocessService,
    embeddingBindingResolver: {
      async resolveBinding() {
        throw new Error("Embedding binding resolution is not configured in the in-memory test app");
      },
      async resolveBindingForSpace() {
        throw new Error("Embedding binding resolution is not configured in the in-memory test app");
      },
    },
    documentSourceRecrawlService,
    documentSourceReprocessService,
    documentProcessingWorker,
    websiteCrawlJobService,
    websiteRecrawl,
    websiteCrawlWorker: {
      start: async () => undefined,
      stop: async () => undefined,
      runJobById: async () => "noop" as const,
      runOnce: async () => false,
    } as any,
    documentDeletionService,
    documentStorage,
    documentViewService,
    replyImageObjectLookup: composeReplyImageLookup(documentImages, overrides.toolImages ?? { find: async () => ({ kind: "miss", reason: "not_found", retryable: false }) }),
    chatService,
    approvalDecisionService,
    closeApprovalResumeEffectJournal: async () => undefined,
    conversationTurnCoordination: { shutdown: async () => undefined },
    notificationListener: { close: async () => undefined },
    conversationOwnershipService,
    conversationIngestService,
    conversationOperatorDirectory,
    conversationActivityReads,
    deliveryFailures: overrides.deliveryFailures ?? new DeliveryFailureDecisions({
      failures: deliveryFailureRecords,
      resolver: null,
      audit: auditService,
      logger,
    }),
    heldReplies,
    reviewTurnAudits: new ReviewTurnAuditReader(auditEventRepository),
    workbenchReplayRunner: workbenchReplayRunner as any,
    testExecutionService,
    revisionEvalRunService,
    actionDispatchJobRuntime,
    actionOutboxQueueDepthReporter,
    reportActionOutboxQueueState: async () => undefined,
    // Background jobs never run in tests; a runtime with no handlers claims nothing.
    backgroundJobRuntime: new BackgroundJobRuntime({
      store: {
        claimNext: async () => null,
        renewLease: async () => false,
        complete: async () => "superseded",
        retry: async () => null,
        deadLetter: async () => false,
      },
      handlers: [],
      logger,
    }),
    backgroundJobRetentionWorker: new TtlRetentionWorker({
      subject: "background_job_dead_letter",
      sweep: { deleteBefore: async () => 0 },
      audit: auditService,
      logger,
      retentionDays: 14,
    }),
    copilotRetentionWorker: new CopilotRetentionWorker({
      retention: copilotRepository,
      audit: auditService,
      logger,
      retentionDays: env.COPILOT_CONVERSATION_RETENTION_DAYS,
    }),
    testExecutionRetentionWorker: new TtlRetentionWorker({
      subject: "agent_test_execution",
      sweep: { deleteBefore: async () => 0 },
      audit: auditService,
      logger,
      retentionDays: env.AGENT_TEST_EXECUTION_RETENTION_DAYS,
    }),
    approvalResumeEffectJournalRetentionWorker: new TtlRetentionWorker({
      subject: "approval_resume_effect_journal",
      sweep: { deleteBefore: async () => 0 },
      audit: auditService,
      logger,
      retentionDays: 30,
    }),
    revisionEvalRunRetentionWorker: new TtlRetentionWorker({
      subject: "agent_revision_eval_run",
      sweep: { deleteBefore: async () => 0 },
      audit: auditService,
      logger,
      retentionDays: env.AGENT_REVISION_EVAL_RUN_RETENTION_DAYS,
    }),
    slackInboundEventRetentionWorker: new TtlRetentionWorker({
      subject: "slack_inbound_event",
      sweep: { deleteBefore: async () => 0 },
      audit: auditService,
      logger,
      retentionDays: env.SLACK_INBOUND_EVENT_RETENTION_DAYS,
    }),
    chatBootstrapService,
    agentStarterPromptReader,
    agentToolCatalog,
    agentPublicProfile: createAgentPublicProfileComposition({
      agentRepository,
      agentRevisionReader: publishedAgentRevisions,
      agentToolCatalog,
      env,
    }),
    chatHistoryService,
    assistantChatService,
    voiceTurns: createVoiceChannelComposition({
      sessions: voiceSessions,
      testExecutions: testExecutionService,
      assistantChatService,
      agentRepository,
      routineStates: routineStateStore,
      conversationOwnership: conversationOwnershipRepository,
      replies: messageRepository,
      auditService,
      metricsRegistry,
      logger,
      // Route tests meter no call time: the meter's own tests cover it.
      callMeters: { advance: async () => ({ seconds: 0, vendorCredential: "workspace" }) },
      usageLimitPolicy,
      timing: overrides.voiceTurnTiming,
    }),
    voiceSessionStarts,
    voiceSessionAvailability: voiceSessionStarts,
    voiceRecordings: voiceRecordings.recordings,
    voiceRecordingsLeftAtVendor: overrides.voiceRecordingsLeftAtVendor ?? { listForAccount: async () => ({ total: 0, recordings: [], nextCursor: null }) },
    visitorImages,
    visitorImageAvailability,
    chatModelImageReading,
    voiceRuntimeConnections,
    voiceRuntimeCredentials: runtimeCredentialCheckOver(voiceRuntimeConnectionStore),
    assistantHistoryService,
    conversationAttributeEdits,
    conversationErasure: overrides.conversationErasure ?? {
      // The in-memory app has no transaction to erase in; the Postgres erasure is covered by
      // tests/integration/conversation-erasure.integration.test.ts.
      eraseConversation: async () => { throw notFound("Conversation not found"); },
      eraseVisitor: async () => { throw notFound("Visitor not found"); },
      eraseChannelPersons: async () => ({ conversationCount: 0, messageCount: 0, rowsByOwner: {} }),
    },
    conversationConsents: overrides.conversationConsents ?? {
      // The Postgres withdrawal is covered by tests/integration/consent-withdrawal.integration.test.ts.
      list: async () => [],
      withdraw: async () => ({ kind: "not_found" }),
    },
    privacySettingsService,
    timeZoneSettingsService,
    dataSubjectAccess: overrides.dataSubjectAccess ?? {
      // The Postgres reads are covered by tests/integration/data-subject-access.integration.test.ts.
      lookup: async () => [],
      listConversations: async () => [],
      export: async ({ workspaceId, identities }) => ({
        format: DATA_SUBJECT_EXPORT_FORMAT,
        formatVersion: DATA_SUBJECT_EXPORT_FORMAT_VERSION,
        exportedAt: new Date().toISOString(),
        workspaceId,
        identities,
        sections: {},
      }),
      erase: async () => ({ visitorCount: 0, conversationCount: 0, messageCount: 0, complete: true }),
    },
    retrievalSearchService,
    retrievalAnswerService,
    retrievalDefaultsProvider,
    evalSnapshotService,
    evalMessageCaseService,
    evalCaseService,
    evalRunService,
    evalSuiteService,
    platformSettingsService,
    agentService,
    agentRevisionService,
    agentPublication: publishedAgentRevisions,
    authoredDirectiveService,
    routineDefinitionService,
    routineDraftAssistService,
    directiveAuthorService,
    starterPackDraftService,
    starterPackApplyService,
    agentSurfaceExtensions,
    skillCatalogService,
    skillAuthoringCatalog,
    accountRepository,
    userRepository,
    workspaceRepository,
    agentRepository,
    agentConverseSessionMappingRepository,
    contextVariableService,
    contextVariableResolutionReader: contextVariableRepository,
    identityNonceRepository,
    bootstrapGreetingCacheRepository,
    conversationRepository,
    messageRepository,
    connectorRegistry,
    connectorManagementService: new ConnectorManagementService({
      database: connectorDb,
      registry: connectorRegistry,
    }),
    connectorIngestionPort: {
      async ingest() { return { documentId: "test-doc", status: "queued" }; },
      async deleteByExternalId() { return false; },
      async ensureSource() { return { id: "test-source" }; },
    },
    connectorSourceDirectory: { async listByExternalIdPrefix() { return []; } },
    connectorDb: connectorDb as any,
    chatInferencePipeline,
    crawlerProvider,
    assertPublicWebsiteUrl: async () => {},
    websiteCrawlerLimits,
    agentWizardService,
    onboardingService: overrides.onboardingService ?? inMemoryOnboardingService(),
    visitorGeoResolver: createDefaultVisitorGeoResolver(),
  };

  void connectorRegistry.initializeAll({
    db: connectorDb,
    logger: dependencies.logger,
    chat: () => createConnectorChatPort(dependencies.chatService, dependencies.conversationIngestService),
    ingestion: dependencies.connectorIngestionPort,
    agentStarterPrompts: dependencies.agentStarterPromptReader,
    conversationLinks: dependencies.conversationLinks,
  });

  return {
    dependencies,
    routineStateStore,
    directiveStateStore,
    publishedAgentRevisions,
    repositories: {
      auditEventRepository,
      accessGrantRepository,
      userRepository,
      ingestionSettingsRepository,
      retrievalSettingsRepository,
      documentRepository,
      documentSourceRepository,
      websiteMissingPageStore,
      chunkRepository,
      documentProcessingJobRepository,
      conversationRepository,
      visitorRepository,
      conversationOwnershipRepository,
      conversationActivity,
      actionOutbox,
      messageRepository,
      agentRepository,
      agentRevisionRepository,
      agentSkillRepository,
      routineDefinitionRepository,
      machineAccessRepository,
      workspaceRepository,
      workspaceProviderCredentialsRepository,
    },
  };
};

export const createTestApp = (overrides: {
  chatGateway?: ChatGateway;
  lexicalSearch?: LexicalSearchPort;
  queryRewriteGateway?: QueryRewriteGateway;
  turnRouter?: TurnRouter;
  triggerAnalysisGateway?: TriggerAnalysisGateway;
  rerankGateway?: RerankGateway;
  envOverrides?: Partial<Env>;
  abuseControlRepository?: AbuseControlRepositoryPort;
  fallbackReplyComposer?: FallbackReplyComposer;
  usageLimitPolicy?: UsageLimitPolicy;
  managedModelPolicy?: ManagedModelPolicy;
  organizationCreationGuard?: OrganizationCreationGuard;
  answerFeedbackHistoryProvider?: AnswerFeedbackHistoryProviderPort;
  contactHistoryProvider?: ContactHistoryProviderPort;
  publicChatActionAdvertiser?: PublicChatActionAdvertiserPort;
  applicationRouteMounts?: ApplicationRouteMount[];
  workbenchReplayRunner?: Pick<WorkbenchReplayRunner, "run">;
  chatInferencePipelineComplete?: AppDependencies["chatInferencePipeline"]["complete"];
  /** Replaces the default resolver, whose `resolve` and `assertResolvable` fail for every workspace. */
  llmCapabilityResolver?: AppDependencies["llmCapabilityResolver"];
  /**
   * Replaces the default chat pipeline probe, which reports every workspace as having no chat
   * model. Feeds the workspace summary's `llmConfigured` and Ray's availability.
   */
  chatPipelineProbe?: ChatPipelineProbe;
  logger?: AppDependencies["logger"];
  skillExecutorRegistry?: SkillExecutorRegistry;
  agentSkillTurnSkillProvider?: AgentSkillTurnSkillProvider;
  realtimeRolloutPolicy?: RealtimeRolloutPolicy;
  testExecutionService?: TestExecutionService;
  agentToolCatalog?: NonNullable<Parameters<typeof createTestDependencies>[0]>["agentToolCatalog"];
  emailChannel?: AppDependencies["emailChannel"];
  deliveryFailures?: AppDependencies["deliveryFailures"];
  notificationDeliveries?: AppDependencies["notificationDeliveries"];
  noticeTests?: AppDependencies["noticeTests"];
  noticeReceipts?: AppDependencies["noticeReceipts"];
  workspaceEventLog?: AppDependencies["workspaceEventLog"];
  apiRequestSender?: ApiRequestSender;
  workspaceEventSubscriptions?: AppDependencies["workspaceEventSubscriptions"];
  conversationErasure?: AppDependencies["conversationErasure"];
  conversationConsents?: AppDependencies["conversationConsents"];
  dataSubjectAccess?: AppDependencies["dataSubjectAccess"];
  heldReplies?: AppDependencies["heldReplies"] & CopilotHeldReplyQueuePort;
  voiceVendorFetch?: typeof globalThis.fetch;
  /** The organization's list of recordings left at the vendor; the in-memory app keeps none by default. */
  voiceRecordingsLeftAtVendor?: VoiceRecordingsLeftAtVendorReader;
  visitorImageReader?: VisitorImageReader;
  handoffWaitingMessageGenerator?: ChatServiceOptions["handoffWaitingMessageGenerator"];
  cutReplyStore?: ChatServiceOptions["cutReplyStore"];
  turnPlanCoordinator?: ChatServiceOptions["turnPlanCoordinator"];
  embedConfigCacheInvalidator?: { invalidateForToken(token: string): Promise<void> };
  documentImages?: InMemoryDocumentImages;
  documentImageRows?: InMemoryDocumentImageRows;
  /** The page readings a document's reading view finds its read tables in; none when absent. */
  documentPageReadings?: Pick<PageReadingStore, "listForDocument">;
  toolImages?: Pick<ToolImageLookup, "find">;
  publicConversationEventBus?: PublicConversationEventBus;
  onboardingService?: OnboardingService;
} = {}) => {
  const {
    dependencies,
    repositories,
    routineStateStore,
    directiveStateStore,
    publishedAgentRevisions,
  } = createTestDependencies(overrides);
  const app = createApp(dependencies);
  appDependencyMap.set(app, dependencies);
  appRepositoryMap.set(app, repositories);
  appRevisionFixtures.set(app, publishedAgentRevisions);
  return {
    app,
    dependencies,
    repositories,
    routineStateStore,
    directiveStateStore,
  };
};

/**
 * Registers, verifies, and signs in a test user before issuing a personal API token.
 * Returns both the bearer token and the session cookie.
 */
export const issueTestToken = async (
  app: ReturnType<typeof createTestApp>["app"],
  email = `test-${randomUUID()}@example.com`,
): Promise<{ token: string; cookie: string; workspaceId: string; accountId: string }> => {
  const { cookie, workspaceId, userId, accountId } = await issueTestSession(app, email);

  const workspaces = await request(app)
    .get("/api/v1/workspace")
    .set("Cookie", cookie);
  const resolvedWorkspaceId: string = workspaces.body.workspaces[0].id ?? workspaceId;
  const dependencies = appDependencyMap.get(app);
  if (!dependencies) {
    throw new Error("Test app dependencies were not registered for token issuance");
  }

  const issued = await dependencies.personalCredentialService.issue({
    accountId,
    workspaceId: resolvedWorkspaceId,
    userId,
    label: "Test API token",
    roleCeiling: "admin",
    expiresAt: new Date(Date.now() + 89 * 24 * 60 * 60 * 1_000),
  });

  return { token: issued.secret, cookie, workspaceId: resolvedWorkspaceId, accountId };
};

export const issueTestSession = async (
  app: ReturnType<typeof createTestApp>["app"],
  email = `test-${randomUUID()}@example.com`,
): Promise<{ cookie: string; workspaceId: string; userId: string; accountId: string }> => {
  const password = "verysecurepassword";
  const dependencies = appDependencyMap.get(app);
  if (!dependencies) {
    throw new Error("Test app dependencies were not registered for session issuance");
  }
  const repositories = appRepositoryMap.get(app);
  if (!repositories) {
    throw new Error("Test app repositories were not registered for session issuance");
  }

  const register = await dependencies.authService.register({
    email,
    password,
  });
  await repositories.userRepository.markEmailVerified(register.userId, new Date());

  const login = await dependencies.authService.login({
    email,
    password,
  });
  const revisions = appRevisionFixtures.get(app);
  if (!revisions) {
    throw new Error("Test app revision fixture was not registered");
  }
  // This is the seeded/default contract fixture, not an authoring fallback. New
  // agents created by a test remain unpublished until publishTestAgentBaseline.
  const defaultAgent = await dependencies.agentService.resolve(login.workspaceId);
  repositories.workspaceRepository.setDefaultAgentForTest(login.workspaceId, defaultAgent.id);
  await revisions.publish(defaultAgent);

  return {
    cookie: login.sessionCookie,
    workspaceId: login.workspaceId,
    userId: login.userId,
    accountId: login.accountId,
  };
};

/** Explicitly publishes the current immutable baseline for a contract-test agent. */
export const publishTestAgentBaseline = async (
  app: ReturnType<typeof createTestApp>["app"],
  input: { workspaceId: string; agentId?: string; routines?: AgentRevision["snapshot"]["routines"] },
): Promise<AgentRevision> => {
  const [dependencies, revisions] = [appDependencyMap.get(app), appRevisionFixtures.get(app)];
  if (!dependencies || !revisions) {
    throw new Error("Test app revision fixture was not registered");
  }
  return revisions.publish(
    await dependencies.agentService.resolve(input.workspaceId, input.agentId),
    { routines: input.routines },
  );
};

export const adminSessionHeaders = (session: { cookie: string; workspaceId: string }) => ({
  Cookie: session.cookie,
  "X-Workspace-Id": session.workspaceId,
});

const keywordScore = (content: string, query: string): number => {
  const lowerContent = content.toLowerCase();
  const normalizedTerms = normalizeTerms(query);

  if (normalizedTerms.length === 0) {
    return 0;
  }

  let matches = 0;
  for (const term of normalizedTerms) {
    if (lowerContent.includes(term)) {
      matches += 1;
    }
  }

  return matches / normalizedTerms.length;
};

const keywordAllTermsMatch = (content: string, query: string): boolean => {
  const lowerContent = content.toLowerCase();
  const normalizedTerms = normalizeTerms(query);

  return normalizedTerms.length > 0 && normalizedTerms.every((term) => lowerContent.includes(term));
};

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

const normalizeTerms = (text: string): string[] =>
  [...wordSegmenter.segment(text.normalize("NFKC").toLowerCase())]
    .filter((segment) => segment.isWordLike)
    .map((segment) => segment.segment.replace(/[^\p{L}\p{N}]+/gu, ""))
    .filter((term) => term.length > 2);

const normalizeRewriteContext = (text: string): string =>
  text
    .trim()
    .replace(/[?.!]+$/g, "")
    .trim();

class InMemoryCopilotReplayEvidenceRepository implements CopilotReplayEvidenceRepositoryPort {
  private records: CopilotReplayEvidenceRecord[] = [];

  async record(input: Omit<CopilotReplayEvidenceRecord, "id" | "createdAt">): Promise<CopilotReplayEvidenceRecord> {
    const record: CopilotReplayEvidenceRecord = { ...input, id: randomUUID(), createdAt: new Date() };
    this.records.push(record);
    return record;
  }

  async findMany(input: { workspaceId: string; operatorUserId: string; ids: ReadonlyArray<string> }): Promise<ReadonlyArray<CopilotReplayEvidenceRecord>> {
    return this.records.filter((record) => input.ids.includes(record.id)
      && record.workspaceId === input.workspaceId
      && record.operatorUserId === input.operatorUserId);
  }
}
