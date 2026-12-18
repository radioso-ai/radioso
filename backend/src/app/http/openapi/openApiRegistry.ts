import "./zodOpenApiExtension.js";
import type { z } from "zod";
import { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import { registerCommonSchemas } from "./schemas/commonSchemas.js";
import { registerIdentitySchemas } from "./schemas/identitySchemas.js";
import { registerSettingsSchemas } from "./schemas/settingsSchemas.js";
import { registerAgentSchemas } from "./schemas/agentSchemas.js";
import { registerAgentCardSchemas } from "./schemas/agentCardSchemas.js";
import { registerAgentToolCatalogSchemas } from "./schemas/agentToolCatalogSchemas.js";
import { registerConverseMessagesSchemas } from "./schemas/converseMessagesSchemas.js";
import { registerDocumentRetrievalSchemas } from "./schemas/documentRetrievalSchemas.js";
import { registerAssistantHistorySchemas } from "./schemas/assistantHistorySchemas.js";
import { registerReplyBlockSchemas } from "./schemas/replyBlockSchemas.js";
import { registerHistoryContactSchemas } from "./schemas/historyContactSchemas.js";
import { registerConnectorSchemas } from "./schemas/connectorSchemas.js";
import { registerQualitySchemas } from "./schemas/qualitySchemas.js";
import { registerUsageTrendSchemas } from "./schemas/usageTrendSchemas.js";
import { registerUsageDetailsSchemas } from "./schemas/usageDetailsSchemas.js";
import { registerContextVariableSchemas } from "./schemas/contextVariableSchemas.js";
import { registerAgentWizardSchemas } from "./schemas/agentWizardSchemas.js";
import { registerAgentStarterPackSchemas } from "./schemas/agentStarterPackSchemas.js";
import { registerAudiencePulseSchemas } from "./schemas/audiencePulseSchemas.js";
import { registerAudiencePulseShareSchemas } from "./schemas/audiencePulseShareSchemas.js";
import { registerWorkspaceEventsSchemas } from "./schemas/workspaceEventsSchemas.js";

type RouteParameterSchema = z.ZodObject | z.ZodPipe<z.ZodObject>;

export interface OpenApiSchemaCatalog {
  AccessibleAccountSchema: z.ZodTypeAny;
  AccessibleAccountsResponseSchema: z.ZodTypeAny;
  AccountInvitationCreateRequestSchema: z.ZodTypeAny;
  AccountInvitationSchema: z.ZodTypeAny;
  accountInvitationParamsSchema: RouteParameterSchema;
  accountMembershipParamsSchema: RouteParameterSchema;
  AccountMembershipRoleUpdateRequestSchema: z.ZodTypeAny;
  OrganizationRenameRequestSchema: z.ZodTypeAny;
  OrganizationRenameResponseSchema: z.ZodTypeAny;
  accountSwitchSchema: z.ZodTypeAny;
  AccountUserSchema: z.ZodTypeAny;
  AccountUsersResponseSchema: z.ZodTypeAny;
  AgentSourceScopeSchema: z.ZodTypeAny;
  AgentPrivacyNoticesSchema: z.ZodTypeAny;
  AgentListResponseSchema: z.ZodTypeAny;
  AgentLogoSchema: z.ZodTypeAny;
  AgentAssistantLogoQuerySchema: RouteParameterSchema;
  AgentChannelLifecycleSchema: z.ZodTypeAny;
  AgentChannelsLifecycleResponseSchema: z.ZodTypeAny;
  AgentChannelChatRequestSchema: z.ZodTypeAny;
  AgentChannelCredentialIssueRequestSchema: z.ZodTypeAny;
  AgentChannelCredentialIssueResponseSchema: z.ZodTypeAny;
  AgentChannelCredentialListResponseSchema: z.ZodTypeAny;
  AgentChannelCredentialListQuerySchema: RouteParameterSchema;
  AgentChannelCredentialMetadataSchema: z.ZodTypeAny;
  AgentChannelCredentialParamsSchema: RouteParameterSchema;
  AgentParamsSchema: RouteParameterSchema;
  AgentRevisionStateSchema: z.ZodTypeAny;
  AgentGreetingDraftSchema: z.ZodTypeAny;
  AgentGreetingDraftResponseSchema: z.ZodTypeAny;
  AgentRevisionCandidateRequestSchema: z.ZodTypeAny;
  AgentRevisionCandidateResponseSchema: z.ZodTypeAny;
  AgentRevisionListResponseSchema: z.ZodTypeAny;
  AgentRevisionDetailResponseSchema: z.ZodTypeAny;
  AgentRevisionPublishRequestSchema: z.ZodTypeAny;
  AgentRevisionPublishResponseSchema: z.ZodTypeAny;
  AgentRevisionParamsSchema: RouteParameterSchema;
  AgentSchema: z.ZodTypeAny;
  AgentContextVariableEnablementListResponseSchema: z.ZodTypeAny;
  AgentContextVariableEnablementRequestSchema: z.ZodTypeAny;
  AgentContextVariableEnablementResponseSchema: z.ZodTypeAny;
  AgentContextVariableParamsSchema: RouteParameterSchema;
  AgentConfigRefPlaceholderSchema: z.ZodTypeAny;
  AgentConfigSecretPlaceholderSchema: z.ZodTypeAny;
  AgentBundleAuthoredDirectiveSchema: z.ZodTypeAny;
  AgentBundleExternalSkillsSchema: z.ZodTypeAny;
  AgentBundleAgentConfigSchema: z.ZodTypeAny;
  AgentBundleRoutineSchema: z.ZodTypeAny;
  AgentBundleContextVariableSchema: z.ZodTypeAny;
  AgentBundleSkillSchema: z.ZodTypeAny;
  AgentBundleUnresolvedKindSchema: z.ZodTypeAny;
  AgentBundleUnresolvedReferenceSchema: z.ZodTypeAny;
  AgentBundleSchema: z.ZodTypeAny;
  AgentBundleImportAgentConfigSchema: z.ZodTypeAny;
  AgentBundleImportSkillSchema: z.ZodTypeAny;
  AgentBundleImportRequestSchema: z.ZodTypeAny;
  AgentBundleImportResponseSchema: z.ZodTypeAny;
  AgentBundleImportParamsSchema: RouteParameterSchema;
  AgentBundleImportStatusSchema: z.ZodTypeAny;
  AuthoredDirectiveConditionSchema: z.ZodTypeAny;
  AuthoredDirectiveCreateRequestSchema: z.ZodTypeAny;
  AuthoredDirectiveListResponseSchema: z.ZodTypeAny;
  AuthoredDirectiveParamsSchema: RouteParameterSchema;
  AuthoredDirectiveResponseSchema: z.ZodTypeAny;
  AuthoredDirectiveSaveResponseSchema: z.ZodTypeAny;
  AuthoredDirectiveUpdateRequestSchema: z.ZodTypeAny;
  BuiltInDirectiveSchema: z.ZodTypeAny;
  DirectiveDraftRequestSchema: z.ZodTypeAny;
  DirectiveDraftResponseSchema: z.ZodTypeAny;
  DirectiveCoherenceVerdictSchema: z.ZodTypeAny;
  DirectiveListResponseSchema: z.ZodTypeAny;
  RoutineDefinitionCreateRequestSchema: z.ZodTypeAny;
  RoutineDraftAssistRequestSchema: z.ZodTypeAny;
  RoutineDraftAssistResponseSchema: z.ZodTypeAny;
  RoutineDefinitionGetResponseSchema: z.ZodTypeAny;
  RoutineDefinitionListResponseSchema: z.ZodTypeAny;
  RoutineDefinitionParamsSchema: RouteParameterSchema;
  RoutineDefinitionResponseSchema: z.ZodTypeAny;
  RoutineDefinitionSaveResponseSchema: z.ZodTypeAny;
  RoutineDefinitionUpdateRequestSchema: z.ZodTypeAny;
  RoutineDefinitionValidateResponseSchema: z.ZodTypeAny;
  RoutineSkillCatalogResponseSchema: z.ZodTypeAny;
  SkillAuthoringDescriptorSchema: z.ZodTypeAny;
  RoutineValidationResultSchema: z.ZodTypeAny;
  AnswerSegmentSchema: z.ZodTypeAny;
  ReplyBlockSchema: z.ZodTypeAny;
  AnswerFeedbackEntrySchema: z.ZodTypeAny;
  AnswerFeedbackRequestSchema: z.ZodTypeAny;
  AnswerFeedbackResponseSchema: z.ZodTypeAny;
  answerFeedbackParamsSchema: RouteParameterSchema;
  AppliedConstraintSchema: z.ZodTypeAny;
  AssistantChatRequestSchema: z.ZodTypeAny;
  AssistantChatResponseSchema: z.ZodTypeAny;
  AgentChannelChatResponseSchema: z.ZodTypeAny;
  AgentChannelChatTurnResponseSchema: z.ZodTypeAny;
  AgentReplyEnvelopeCoreSchema: z.ZodTypeAny;
  AgentToolDescriptorSchema: z.ZodTypeAny;
  A2aAgentCardSchema: z.ZodTypeAny;
  McpServerCardSchema: z.ZodTypeAny;
  AiCatalogSchema: z.ZodTypeAny;
  AgentPublicIdParamsSchema: RouteParameterSchema;
  AgentToolInputSchemaSchema: z.ZodTypeAny;
  ChatOwnershipAckSchema: z.ZodTypeAny;
  ConverseMessageSchema: z.ZodTypeAny;
  ConverseOwnershipStateSchema: z.ZodTypeAny;
  ConverseMessagesResponseSchema: z.ZodTypeAny;
  McpConverseAskResponseSchema: z.ZodTypeAny;
  McpConverseToolsResponseSchema: z.ZodTypeAny;
  RoutineInvocationErrorSchema: z.ZodTypeAny;
  RoutineInvocationInvalidDetailsSchema: z.ZodTypeAny;
  RoutinePendingInputSchema: z.ZodTypeAny;
  RoutineTurnStateSchema: z.ZodTypeAny;
  RoutineInvocationReportSchema: z.ZodTypeAny;
  AssistantLogoUploadRequestSchema: z.ZodTypeAny;
  AssistantRouteDiagnosticsSchema: z.ZodTypeAny;
  AssistantRouteSchema: z.ZodTypeAny;
  AssistantSettingsSectionSchema: z.ZodTypeAny;
  CandidateCountsSchema: z.ZodTypeAny;
  ChatBootstrapResponseSchema: z.ZodTypeAny;
  ChatConversationDetailSchema: z.ZodTypeAny;
  ConversationAttributeChangeSchema: z.ZodTypeAny;
  ChatConversationMessageDebugSchema: z.ZodTypeAny;
  ChatConversationMessageSchema: z.ZodTypeAny;
  ChatConversationTailSchema: z.ZodTypeAny;
  ChatConversationTurnFailureSchema: z.ZodTypeAny;
  ClearAnswerFeedbackResponseSchema: z.ZodTypeAny;
  ChatConversationSummarySchema: z.ZodTypeAny;
  ChatHistoryListResponseSchema: z.ZodTypeAny;
  ChatResponseSchema: z.ZodTypeAny;
  ChatStatusEventSchema: z.ZodTypeAny;
  ChatStatusStageSchema: z.ZodTypeAny;
  ChatSuggestionActionSchema: z.ZodTypeAny;
  ChatSuggestionSchema: z.ZodTypeAny;
  ConversationOwnershipResponseSchema: z.ZodTypeAny;
  ConversationOwnershipSchema: z.ZodTypeAny;
  ConversationOperatorsResponseSchema: z.ZodTypeAny;
  RecentlyClosedInboxItemsResponseSchema: z.ZodTypeAny;
  ContextVariableCreateRequestSchema: z.ZodTypeAny;
  ContextVariableListResponseSchema: z.ZodTypeAny;
  ContextVariableParamsSchema: RouteParameterSchema;
  ContextVariableResponseSchema: z.ZodTypeAny;
  ContextVariableSigningKeyResponseSchema: z.ZodTypeAny;
  ContextVariableUpdateRequestSchema: z.ZodTypeAny;
  ContextVariableValueDeleteRequestSchema: z.ZodTypeAny;
  ContextVariableValueQuerySchema: RouteParameterSchema;
  ContextVariableValueResponseSchema: z.ZodTypeAny;
  ContextVariableValueUpsertRequestSchema: z.ZodTypeAny;
  CitationSchema: z.ZodTypeAny;
  ConnectorConfigUpdateSchema: z.ZodTypeAny;
  ConnectorConflictSchema: z.ZodTypeAny;
  ConnectorDetailSchema: z.ZodTypeAny;
  ConnectorFieldSchema: z.ZodTypeAny;
  connectorIdPathParamsSchema: RouteParameterSchema;
  ConnectorListResponseSchema: z.ZodTypeAny;
  ConnectorSyncResponseSchema: z.ZodTypeAny;
  ConnectorSummarySchema: z.ZodTypeAny;
  ConnectorValidationErrorSchema: z.ZodTypeAny;
  ConnectorValidationIssueSchema: z.ZodTypeAny;
  ConversationAgentRequestSchema: z.ZodTypeAny;
  ConversationAgentSchema: z.ZodTypeAny;
  AgentDetailSchema: z.ZodTypeAny;
  ConversationAgentSurfaceSettingsSchema: z.ZodTypeAny;
  conversationParamsSchema: RouteParameterSchema;
  visitorConversationsParamsSchema: RouteParameterSchema;
  ConversationRequestContextSchema: z.ZodTypeAny;
  ConversationVisitorProfileSchema: z.ZodTypeAny;
  VisitorConversationsResponseSchema: z.ZodTypeAny;
  CreateAccountInvitationResponseSchema: z.ZodTypeAny;
  chunkParamsSchema: RouteParameterSchema;
  DocumentChunkSchema: z.ZodTypeAny;
  DocumentChunkSummarySchema: z.ZodTypeAny;
  DocumentChunkListResponseSchema: z.ZodTypeAny;
  DocumentCreateRequestSchema: z.ZodTypeAny;
  DocumentDetailsSchema: z.ZodTypeAny;
  DocumentEnrichmentSchema: z.ZodTypeAny;
  DocumentImportRequestSchema: z.ZodTypeAny;
  DocumentListResponseSchema: z.ZodTypeAny;
  DocumentOperationResponseSchema: z.ZodTypeAny;
  documentParamsSchema: RouteParameterSchema;
  documentSchema: z.ZodTypeAny;
  DocumentSearchActionSchema: z.ZodTypeAny;
  DocumentSearchHistoryEntrySchema: z.ZodTypeAny;
  DocumentSearchHistoryListResponseSchema: z.ZodTypeAny;
  documentSearchHistoryParamsSchema: RouteParameterSchema;
  DocumentSearchRequestSchema: z.ZodTypeAny;
  DocumentSearchResponseSchema: z.ZodTypeAny;
  DocumentSearchResultSchema: z.ZodTypeAny;
  DocumentSourceDocumentsQuerySchema: RouteParameterSchema;
  DocumentSourceSummarySchema: z.ZodTypeAny;
  DocumentSourceCrawlSettingsSchema: z.ZodTypeAny;
  DocumentSourceListItemSchema: z.ZodTypeAny;
  DocumentSourceUpdateRequestSchema: z.ZodTypeAny;
  DocumentReprocessRequestSchema: z.ZodTypeAny;
  SingleDocumentReprocessRequestSchema: z.ZodTypeAny;
  DocumentRetrievalUpdateRequestSchema: z.ZodTypeAny;
  SourceReprocessResponseSchema: z.ZodTypeAny;
  DocumentSourceListResponseSchema: z.ZodTypeAny;
  DocumentStatusSchema: z.ZodTypeAny;
  sourceParamsSchema: RouteParameterSchema;
  DocumentSummarySchema: z.ZodTypeAny;
  ErrorResponseSchema: z.ZodTypeAny;
  FlatErrorResponseSchema: z.ZodTypeAny;
  GeneralSettingsResponseSchema: z.ZodTypeAny;
  HealthResponseSchema: z.ZodTypeAny;
  HistoryItemSchema: z.ZodTypeAny;
  HistoryItemsResponseSchema: z.ZodTypeAny;
  historyContactParamsSchema: RouteParameterSchema;
  historyItemsPageQuerySchema: RouteParameterSchema;
  conversationWindowQuerySchema: RouteParameterSchema;
  ContactHistorySummarySchema: z.ZodTypeAny;
  ContactHistoryListResponseSchema: z.ZodTypeAny;
  ContactHistoryDetailSchema: z.ZodTypeAny;
  ContactHistoryDetailResponseSchema: z.ZodTypeAny;
  HumanReplyMessageResponseSchema: z.ZodTypeAny;
  HumanReplyMessageSchema: z.ZodTypeAny;
  LowQualityTurnSchema: z.ZodTypeAny;
  GroundingDiagnosticSchema: z.ZodTypeAny;
  LowQualityTurnsPageSchema: z.ZodTypeAny;
  QualityFeedbackCommentSchema: z.ZodTypeAny;
  QualityFeedbackSummarySchema: z.ZodTypeAny;
  QualityFeedbackValueSchema: z.ZodTypeAny;
  QualityResolutionReasonSchema: z.ZodTypeAny;
  QualityResolutionSchema: z.ZodTypeAny;
  QualityVerificationSchema: z.ZodTypeAny;
  QualityTriageConflictResponseSchema: z.ZodTypeAny;
  QualitySignalIdSchema: z.ZodTypeAny;
  QualitySkillStatusSchema: z.ZodTypeAny;
  QualityStatsBucketSchema: z.ZodTypeAny;
  QualityStatsMetricSchema: z.ZodTypeAny;
  QualityStatsRangeSchema: z.ZodTypeAny;
  QualityStatsSchema: z.ZodTypeAny;
  QualityStatsWindowSchema: z.ZodTypeAny;
  QualityTriageStateSchema: z.ZodTypeAny;
  QualityTriageRecordSchema: z.ZodTypeAny;
  SetQualityTriageRequestSchema: z.ZodTypeAny;
  AgentWizardAnalyzeRequestSchema: z.ZodTypeAny;
  AgentWizardAnalysisSchema: z.ZodTypeAny;
  AgentWizardProgressEventSchema: z.ZodTypeAny;
  AgentWizardStreamErrorSchema: z.ZodTypeAny;
  AgentWizardAnalysisStreamSchema: z.ZodTypeAny;
  AgentWizardCreateRequestSchema: z.ZodTypeAny;
  AgentWizardCreateResponseSchema: z.ZodTypeAny;
  StarterPackDraftRequestSchema: z.ZodTypeAny;
  StarterPackDraftResponseSchema: z.ZodTypeAny;
  StarterPackApplyRequestSchema: z.ZodTypeAny;
  StarterPackApplyResponseSchema: z.ZodTypeAny;
  AudiencePulseEvidenceAnchorRequestSchema: z.ZodTypeAny;
  AudiencePulseEvidenceAnchorResponseSchema: z.ZodTypeAny;
  AudiencePulseReadResponseSchema: z.ZodTypeAny;
  AudiencePulseRefreshResponseSchema: z.ZodTypeAny;
  AudiencePulseRefreshStatusResponseSchema: z.ZodTypeAny;
  AudiencePulseTopicDraftLinkRequestSchema: z.ZodTypeAny;
  audiencePulseTopicParamsSchema: RouteParameterSchema;
  AudiencePulseShareCreateRequestSchema: z.ZodTypeAny;
  AudiencePulseShareCreateResponseSchema: z.ZodTypeAny;
  AudiencePulseShareListResponseSchema: z.ZodTypeAny;
  AudiencePulsePublicShareResponseSchema: z.ZodTypeAny;
  AudiencePulsePublicShareQuerySchema: RouteParameterSchema;
  AudiencePulsePublicShareParamsSchema: RouteParameterSchema;
  audiencePulseShareParamsSchema: RouteParameterSchema;
  AudiencePulseTopicQuestionPageSchema: z.ZodTypeAny;
  audiencePulseTopicQuestionsParamsSchema: RouteParameterSchema;
  audiencePulseTopicQuestionsQuerySchema: RouteParameterSchema;
  AudiencePulseRoutineStoppedRunPageSchema: z.ZodTypeAny;
  AudiencePulseRoutinesSectionSchema: z.ZodTypeAny;
  audiencePulseRoutineParamsSchema: RouteParameterSchema;
  audiencePulseRoutineStoppedRunsQuerySchema: RouteParameterSchema;
  UsageTrendBucketSchema: z.ZodTypeAny;
  UsageTrendGranularitySchema: z.ZodTypeAny;
  UsageTrendsQuerySchema: RouteParameterSchema;
  UsageTrendsResponseSchema: z.ZodTypeAny;
  UsageDetailsQuerySchema: RouteParameterSchema;
  MessageUsageResponseSchema: z.ZodTypeAny;
  InternalUsageResponseSchema: z.ZodTypeAny;
  IngestionSettingsSchema: z.ZodTypeAny;
  PrivacySettingsSchema: z.ZodTypeAny;
  UpdatePrivacySettingsRequestSchema: z.ZodTypeAny;
  TimeZoneSettingsSchema: z.ZodTypeAny;
  UpdateTimeZoneSettingsRequestSchema: z.ZodTypeAny;
  DocumentTypeFieldSchema: z.ZodTypeAny;
  DocumentTypeDefinitionSchema: z.ZodTypeAny;
  RetiredDocumentTypeFieldSchema: z.ZodTypeAny;
  DocumentTypeCatalogSchema: z.ZodTypeAny;
  UpdateDocumentTypeCatalogRequestSchema: z.ZodTypeAny;
  EmbeddingCoverageSchema: z.ZodTypeAny;
  ReprocessIngestionRequestSchema: z.ZodTypeAny;
  InvitationAcceptRequestSchema: z.ZodTypeAny;
  InvitationDetailsResponseSchema: z.ZodTypeAny;
  invitationTokenParamsSchema: RouteParameterSchema;
  AcceptedResponseSchema: z.ZodTypeAny;
  EmailVerificationResendRequestSchema: z.ZodTypeAny;
  EmailVerificationVerifyRequestSchema: z.ZodTypeAny;
  EmailVerificationVerifyResponseSchema: z.ZodTypeAny;
  PendingRegistrationSessionResponseSchema: z.ZodTypeAny;
  LoginRequestSchema: z.ZodTypeAny;
  LoginResponseSchema: z.ZodTypeAny;
  RegistrationAvailabilityResponseSchema: z.ZodTypeAny;
  PasswordResetConfirmRequestSchema: z.ZodTypeAny;
  PasswordResetConfirmResponseSchema: z.ZodTypeAny;
  SessionResponseSchema: z.ZodTypeAny;
  UserProfileSchema: z.ZodTypeAny;
  UserProfileUpdateRequestSchema: z.ZodTypeAny;
  PasswordResetRequestSchema: z.ZodTypeAny;
  ParsedQuerySchema: z.ZodTypeAny;
  PlatformChannelsSettingsSectionSchema: z.ZodTypeAny;
  PlatformSettingsResponseSchema: z.ZodTypeAny;
  PublicChatRequestSchema: z.ZodTypeAny;
  PublicChatSessionRequestSchema: z.ZodTypeAny;
  PublicVoiceSessionRequestSchema: z.ZodTypeAny;
  PublicVoiceSessionResponseSchema: z.ZodTypeAny;
  TestChatVoiceSessionResponseSchema: z.ZodTypeAny;
  PublicVoiceVendorConversationRequestSchema: z.ZodTypeAny;

  PublicChatSessionResponseSchema: z.ZodTypeAny;
  PublicChatConversationTailSchema: z.ZodTypeAny;
  PublicChatConversationDetailSchema: z.ZodTypeAny;
  PublicChatConversationMessageSchema: z.ZodTypeAny;
  PublicConversationListResponseSchema: z.ZodTypeAny;
  publicConversationParamsSchema: z.ZodObject;
  PublicConversationSummarySchema: z.ZodTypeAny;
  RagStatusSchema: z.ZodTypeAny;
  RateLimitExceededSchema: z.ZodTypeAny;
  RegisterRequestSchema: z.ZodTypeAny;
  RegisterResponseSchema: z.ZodTypeAny;
  CreateAccountRequestSchema: z.ZodTypeAny;
  RetrievalAnswerEvidenceSchema: z.ZodTypeAny;
  RetrievalAnswerRequestSchema: z.ZodTypeAny;
  RetrievalAnswerResponseSchema: z.ZodTypeAny;
  RetrievalAnswerSuccessSchema: z.ZodTypeAny;
  RetrievalExecutionMetadataSchema: z.ZodTypeAny;
  ActivitySummarySchema: z.ZodTypeAny;
  RetrievalMetadataRuleSchema: z.ZodTypeAny;
  RetrievalSearchEvidenceSchema: z.ZodTypeAny;
  RetrievalSearchRequestSchema: z.ZodTypeAny;
  RetrievalSearchResponseSchema: z.ZodTypeAny;
  RetrievalDefaultsResponseSchema: z.ZodTypeAny;
  RetrievalSubquerySchema: z.ZodTypeAny;
  ActivityLinkSchema: z.ZodTypeAny;
  ActivityTraceSchema: z.ZodTypeAny;
  ActivityStageSchema: z.ZodTypeAny;
  RewriteInfoSchema: z.ZodTypeAny;
  SkillAvailabilitySchema: z.ZodTypeAny;
  SkillCatalogEntrySchema: z.ZodTypeAny;
  SkillCatalogResponseSchema: z.ZodTypeAny;
  SkillContractReferenceSchema: z.ZodTypeAny;
  SkillDiagnosticDefinitionSchema: z.ZodTypeAny;
  SkillDiagnosticEvidenceSchema: z.ZodTypeAny;
  SkillDiagnosticsSummarySchema: z.ZodTypeAny;
  SkillOutcomeDefinitionSchema: z.ZodTypeAny;
  SkillParamsSchema: RouteParameterSchema;
  tokenPathParamsSchema: z.ZodObject;
  /** Registered by the history schemas; reused wherever a turn's trace is returned. */
  TurnTraceEnvelopeSchema: z.ZodTypeAny;
  TriggerAnalysisRuleSchema: z.ZodTypeAny;
  TriggerAnalysisSchema: z.ZodTypeAny;
  TriggerBackoffSchema: z.ZodTypeAny;
  UpdateGeneralSettingsRequestSchema: z.ZodTypeAny;
  UpdateIngestionSettingsRequestSchema: z.ZodTypeAny;
  UpdatePlatformSettingsRequestSchema: z.ZodTypeAny;
  WebsiteCrawlJobListQuerySchema: RouteParameterSchema;
  WebsiteCrawlJobListResponseSchema: z.ZodTypeAny;
  WebsiteCrawlJobResponseSchema: z.ZodTypeAny;
  WebsiteCrawlJobStatusSchema: z.ZodTypeAny;
  CrawlPageFailureSchema: z.ZodTypeAny;
  WebsiteCrawlJobSummarySchema: z.ZodTypeAny;
  WebsiteCrawlPublicationResponseSchema: z.ZodTypeAny;
  WebsiteCrawlRequestSchema: z.ZodTypeAny;
  WorkspaceCreateRequestSchema: z.ZodTypeAny;
  workspaceGrantParamsSchema: RouteParameterSchema;
  WorkspaceGrantRequestSchema: z.ZodTypeAny;
  WorkspaceGrantSchema: z.ZodTypeAny;
  WorkspaceIngestionReprocessResponseSchema: z.ZodTypeAny;
  workspaceKeyParamsSchema: RouteParameterSchema;
  WorkspaceListResponseSchema: z.ZodTypeAny;
  WorkspaceProviderCredentialSummarySchema: z.ZodTypeAny;
  WorkspaceProviderCredentialsResponseSchema: z.ZodTypeAny;
  SetWorkspaceProviderCredentialRequestSchema: z.ZodTypeAny;
  WebhookDestinationSchema: z.ZodTypeAny;
  WebhookDestinationListResponseSchema: z.ZodTypeAny;
  WebhookDestinationResponseSchema: z.ZodTypeAny;
  WebhookDestinationCreateResponseSchema: z.ZodTypeAny;
  WebhookDestinationRequestSchema: z.ZodTypeAny;
  WebhookDestinationParamsSchema: RouteParameterSchema;
  WorkspaceLlmCapabilityPreferenceSchema: z.ZodTypeAny;
  WorkspaceLlmManagedModelSchema: z.ZodTypeAny;
  WorkspaceLlmModelsResponseSchema: z.ZodTypeAny;
  UpdateWorkspaceLlmModelsRequestSchema: z.ZodTypeAny;
  workspaceParamsSchema: RouteParameterSchema;
  WorkspaceRenameRequestSchema: z.ZodTypeAny;
  WorkspaceRouteResolutionResponseSchema: z.ZodTypeAny;
  WorkspaceSchema: z.ZodTypeAny;
  WorkspaceSummaryResponseSchema: z.ZodTypeAny;
  WorkspaceSetupStateSchema: z.ZodTypeAny;
  SetupOutcomeSchema: z.ZodTypeAny;
  UpdateWorkspaceSetupStateRequestSchema: z.ZodTypeAny;
  WorkspaceEventInvalidateDataSchema: z.ZodTypeAny;
  WorkspaceEventReadyDataSchema: z.ZodTypeAny;
  WorkspaceEventResyncDataSchema: z.ZodTypeAny;
  WorkspaceEventStreamSchema: z.ZodTypeAny;
  WorkspaceInvalidationKindSchema: z.ZodTypeAny;
}

export const createOpenApiRegistry = () => {
  const registry = new OpenAPIRegistry();

  const sessionCookieScheme = registry.registerComponent("securitySchemes", "sessionCookie", {
    description: "Interactive Radioso dashboard session. Session-only operations also require the selected workspace header when specified.",
    type: "apiKey",
    in: "cookie",
    name: "radioso_session",
  });

  const workspaceSelectionScheme = registry.registerComponent("securitySchemes", "workspaceSelection", {
    type: "apiKey",
    in: "header",
    name: "X-Workspace-Id",
  });

  const bearerAuthScheme = registry.registerComponent("securitySchemes", "bearerAuth", {
    description: "Personal API tokens and service-account credentials for eligible REST API operations. MCP, public launch, agent-converse, and session-only operations use separate credentials or a signed-in session.",
    type: "http",
    scheme: "bearer",
    bearerFormat: "APIKey",
  });

  const agentChannelBearerAuthScheme = registry.registerComponent("securitySchemes", "agentChannelBearerAuth", {
    description: "Short-lived bearer credential issued for one agent channel. This credential authorizes only REST agent chat and carries no workspace role.",
    type: "http",
    scheme: "bearer",
    bearerFormat: "AgentChannelCredential",
  });

  const mcpConverseSessionBearerAuthScheme = registry.registerComponent("securitySchemes", "mcpConverseSessionBearerAuth", {
    description: "Short-lived bearer session issued by the MCP converse credential exchange. This credential authorizes only MCP ask_agent turns.",
    type: "http",
    scheme: "bearer",
    bearerFormat: "McpConverseSession",
  });

  const anonymousSessionCookieScheme = registry.registerComponent("securitySchemes", "anonymousSessionCookie", {
    type: "apiKey",
    in: "cookie",
    name: "anon_session_{token}",
  });

  const workspaceAdminSecurity = [{ [sessionCookieScheme.name]: [], [workspaceSelectionScheme.name]: [] }];
  const schemas = {} as OpenApiSchemaCatalog;

  registerCommonSchemas(registry, schemas);
  registerIdentitySchemas(registry, schemas);
  registerSettingsSchemas(registry, schemas);
  registerAgentSchemas(registry, schemas);
  registerDocumentRetrievalSchemas(registry, schemas);
  registerReplyBlockSchemas(registry, schemas);
  registerAssistantHistorySchemas(registry, schemas);
  registerHistoryContactSchemas(registry, schemas);
  registerAgentToolCatalogSchemas(registry, schemas);
  registerConverseMessagesSchemas(registry, schemas);
  registerAgentCardSchemas(registry, schemas);
  registerConnectorSchemas(registry, schemas);
  registerQualitySchemas(registry, schemas);
  registerUsageTrendSchemas(registry, schemas);
  registerUsageDetailsSchemas(registry, schemas);
  registerContextVariableSchemas(registry, schemas);
  registerAgentWizardSchemas(registry, schemas);
  registerAgentStarterPackSchemas(registry, schemas);
  registerAudiencePulseSchemas(registry, schemas);
  registerAudiencePulseShareSchemas(registry, schemas);
  registerWorkspaceEventsSchemas(registry, schemas);

  return {
    registry,
    schemas,
    security: {
      anonymousSessionCookieScheme,
      bearerAuthScheme,
      agentChannelBearerAuthScheme,
      mcpConverseSessionBearerAuthScheme,
      sessionCookieScheme,
      workspaceAdminSecurity,
      workspaceSelectionScheme,
    },
  };
};

export type OpenApiRegistryBundle = ReturnType<typeof createOpenApiRegistry>;
export type OpenApiSchemas = OpenApiRegistryBundle["schemas"];
export type OpenApiSecurity = OpenApiRegistryBundle["security"];
