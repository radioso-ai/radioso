import type { components, operations } from '../../typescript-sdk/src/generated/types'
import type { RoutineInputBinding } from '@radioso/routine-document'
import { API_BASE } from './api-client'
import {
  readRetrievalSkillSettingsOverride,
  type AgentSkillSettingsMap,
  type RetrievalSkillSettingsOverride,
} from './retrieval-skill-settings'

type ApiSchemas = components['schemas']
type RelaxedAssistantChatResponse<T> = T extends unknown
  ? Omit<T, 'conversationId' | 'assistantMessageId' | 'route' | 'suggestions'> & {
      conversationId?: string
      assistantMessageId?: string
      bootstrapGreetingId?: string
      route?: ApiSchemas['AssistantRoute']
      suggestions?: ChatSuggestion[]
      activitySummary?: ActivitySummary
      activityTrace?: ActivityTrace
    }
  : never
export type RegisterRequest = ApiSchemas['RegisterRequest']
export type RegisterResponse = ApiSchemas['RegisterResponse']
export type RegistrationAvailabilityResponse = ApiSchemas['RegistrationAvailabilityResponse']
export type LoginRequest = ApiSchemas['LoginRequest']
export type LoginResponse = ApiSchemas['LoginResponse']
export type AcceptedResponse = ApiSchemas['AcceptedResponse']
export type PasswordResetRequest = ApiSchemas['PasswordResetRequest']
export type PasswordResetConfirmRequest = ApiSchemas['PasswordResetConfirmRequest']
export type PasswordResetConfirmResponse = ApiSchemas['PasswordResetConfirmResponse']
export type SessionResponse = ApiSchemas['SessionResponse']
export type UserProfile = ApiSchemas['UserProfile']
export type UserProfileUpdateRequest = ApiSchemas['UserProfileUpdateRequest']
export type InvitationAcceptRequest = ApiSchemas['InvitationAcceptRequest']
export type EmailVerificationVerifyRequest = ApiSchemas['EmailVerificationVerifyRequest']
export type EmailVerificationVerifyResponse = ApiSchemas['EmailVerificationVerifyResponse']
export type PendingRegistrationSessionResponse = ApiSchemas['PendingRegistrationSessionResponse']
export type EmailVerificationResendRequest = ApiSchemas['EmailVerificationResendRequest']

export type RetrievalDefaults = Omit<ApiSchemas['RetrievalDefaultsResponse'], 'metadataRules'> & {
  metadataRules: RetrievalMetadataRule[]
}

export type AgentChatModelOverride = NonNullable<ApiSchemas['ConversationAgent']['chatModelOverride']>
export type AgentContactRequestDelivery = ApiSchemas['AgentContactRequestDelivery']
export type DirectiveCondition = ApiSchemas['AuthoredDirectiveCondition']
export type Directive = ApiSchemas['AuthoredDirective']
export type BuiltInDirective = ApiSchemas['BuiltInDirective']
export type DirectiveCreateRequest = ApiSchemas['AuthoredDirectiveCreateRequest']
export type DirectiveUpdateRequest = ApiSchemas['AuthoredDirectiveUpdateRequest']
export type DirectiveCoherence = ApiSchemas['DirectiveCoherenceVerdict']
export type DirectiveMutationResponse = ApiSchemas['AuthoredDirectiveSaveResponse']
export type DirectiveListResponse = ApiSchemas['DirectiveListResponse']
export type DirectiveDraftRequest = ApiSchemas['DirectiveDraftRequest']
export type DirectiveDraftResponse = ApiSchemas['DirectiveDraftResponse']
export type DirectiveDraftDirective = ApiSchemas['DirectiveDraftDirective']

export type ExactContentItem = ApiSchemas['ExactContentItem']
export type AgentGreetingDraft = ApiSchemas['AgentGreetingDraft']
export type AgentGreetingValidation = ApiSchemas['AgentGreetingValidation']
export type AgentGreetingValidationIssue = NonNullable<AgentGreetingValidation['issues']>[number]
export type AgentGreetingDraftResponse = ApiSchemas['AgentGreetingDraftResponse']

export type ContextVariable = ApiSchemas['ContextVariable']
export type ContextVariableOption = ApiSchemas['ContextVariableOption']
export type ContextVariableCreateRequest = ApiSchemas['ContextVariableCreateRequest']
export type ContextVariableUpdateRequest = ApiSchemas['ContextVariableUpdateRequest']
export type ContextVariableResponse = ApiSchemas['ContextVariableResponse']
export type ContextVariableListResponse = ApiSchemas['ContextVariableListResponse']
export type AgentContextVariableEnablement = ApiSchemas['AgentContextVariableEnablement']
export type AgentContextVariableEnablementRequest = ApiSchemas['AgentContextVariableEnablementRequest']
export type AgentContextVariableEnablementResponse = ApiSchemas['AgentContextVariableEnablementResponse']
export type AgentContextVariableEnablementListResponse = ApiSchemas['AgentContextVariableEnablementListResponse']
export type ContextVariableSource = Extract<AgentContextVariableEnablementRequest['source'], 'pushed' | 'classified'>
export type ContextVariableSurfacing = AgentContextVariableEnablementRequest['surfacing']
export type ContextVariableValueType = ContextVariableCreateRequest['valueType']

export type RoutineSlotType = 'text' | 'number' | 'boolean' | 'email' | 'date' | 'item'
export type RoutineStepKind = 'chat' | 'tool' | 'action' | 'approval'
export type RoutineGuardKind = 'llm' | 'default' | 'slot_filled' | 'outcome' | 'counter' | 'field'
export type RoutineReentryMode = 'once_per_conversation' | 'always' | 'semantic'
export type RoutineFieldGuardOp =
  | 'is_true' | 'is_false' | 'equals' | 'not_equals' | 'in' | 'is_present' | 'is_absent'
  | 'gt' | 'gte' | 'lt' | 'lte' | 'older_than' | 'within'
export type RoutineFieldGuardUnit = 'days' | 'weeks' | 'months' | 'years'
export type RoutineTerminalKind = 'complete' | 'handoff'
// Binding kinds come from the shared definition package so the frontend dialect
// cannot drift from the wire contract again (this type was stale after spec 097
// added contextVariableRef, which silently excluded context-bound routines).
type RoutineStepMetadata = {
  inputBindings?: Record<string, RoutineInputBinding>
  outputAssignments?: Record<string, string>
  mode?: 'typed' | 'untyped'
} & Record<string, unknown>
// Derived from the wire contract rather than restated, so a new backend validation code
// cannot go missing here. The hand-written union had already drifted, dropping
// unknown_context_variable.
export type RoutineValidationCode = ApiSchemas['RoutineValidationResult']['diagnostics'][number]['code']

export type RoutineValidationDiagnostic = {
  code: RoutineValidationCode
  location: string
  message: string
}
export type RoutineValidationResult = {
  ok: boolean
  diagnostics: RoutineValidationDiagnostic[]
}
export type RoutineSlot = Omit<ApiSchemas['RoutineDefinition']['slots'][number], 'type'> & { type: RoutineSlotType }
export type RoutineStep = Omit<ApiSchemas['RoutineDefinition']['steps'][number], 'kind' | 'metadata'> & {
  kind: RoutineStepKind
  metadata: RoutineStepMetadata
}
export type RoutineTransition = Omit<ApiSchemas['RoutineDefinition']['transitions'][number], 'guardKind'> & {
  guardKind: RoutineGuardKind
}
export type RoutineTerminal = Omit<ApiSchemas['RoutineDefinition']['terminals'][number], 'kind'> & {
  kind: RoutineTerminalKind
}
export type RoutineOperatorNotice = NonNullable<RoutineTerminal['operatorNotice']>
export type RoutineCompletionExport = NonNullable<ApiSchemas['RoutineDefinition']['completionExport']>
export type RoutineExposure = NonNullable<ApiSchemas['RoutineDefinition']['exposure']>
export type RoutineConsent = NonNullable<ApiSchemas['RoutineDefinition']['consents']>[number]
export type RoutineDefinitionDraft = {
  name: string
  // Whether the routine may activate. Optional on the draft shape so a caller that never reads
  // or shows it (e.g. an older client) omits it rather than sending a stale default — the
  // backend carries the stored value forward for a field the payload never mentions.
  enabled?: boolean
  activation: {
    triggerDescription: string
    gateRef?: string | null
    priority: number
    reentryMode?: RoutineReentryMode
    coverageCriteria?: {
      coverage: Array<'answered' | 'partial' | 'unanswered' | 'unclear'>
      reasons?: Array<'sufficient_evidence' | 'insufficient_evidence' | 'conflicting_evidence' | 'ambiguous_request' | 'intentional_scope_boundary'>
    }
  }
  slots: RoutineSlot[]
  steps: RoutineStep[]
  transitions: RoutineTransition[]
  terminals: RoutineTerminal[]
  completionExport?: RoutineCompletionExport
  // How the routine is offered to calling AI agents as a named tool. Absent means not offered;
  // omitted from an update payload means unchanged, the same as completionExport.
  exposure?: RoutineExposure
  // The consents visitors give before a sensitive field is collected (#1544). Omitted from an
  // update payload means unchanged; an empty list removes them.
  consents?: RoutineConsent[]
}
export type RoutineDefinition = RoutineDefinitionDraft & {
  id: string
  lineageId: string
  agentId: string
  version: number
  enabled: boolean
  createdAt: string
  updatedAt: string
}
// The single write shape: authored content, enablement, or both. A row toggle sends only
// `enabled` so it cannot overwrite content it never read.
export type RoutineDefinitionUpdate = Partial<RoutineDefinitionDraft>
export type RoutineDefinitionListResponse = { routines: RoutineDefinition[] }
export type RoutineDefinitionGetResponse = { routine: RoutineDefinition }
export type RoutineDefinitionSaveResponse = {
  routine: RoutineDefinition
  validation: RoutineValidationResult
}
export type RoutineDefinitionValidateResponse = { validation: RoutineValidationResult }
export type RoutineDraftAssistRequest = { prose: string }
export type RoutineDraftAssistResponse = {
  draft: RoutineDefinitionDraft
  validation: RoutineValidationResult
}
export type WebhookDestination = ApiSchemas['WebhookDestination']
export type WebhookDestinationRequest = ApiSchemas['WebhookDestinationRequest']
export type WebhookDestinationListResponse = ApiSchemas['WebhookDestinationListResponse']
export type WebhookDestinationResponse = ApiSchemas['WebhookDestinationResponse']
export type WebhookDestinationCreateResponse = ApiSchemas['WebhookDestinationCreateResponse']

export type AssistantBehaviorSettings = Pick<
  RetrievalDefaults,
  'suggestedQuestionsEnabled' | 'customInstruction'
> & {
  assistantLinkUtmEnabled: boolean
  citationDisplayEnabled: boolean
  // Per-agent "contact a human" capability. Only meaningful in the per-agent
  // (assistant) settings; the workspace-level mapping leaves it undefined.
  contactRequestsEnabled?: boolean
  webhookExportsEnabled?: boolean
  handoffOnRetrievalMiss?: boolean
  // Per-agent "replies may carry cards" (reply blocks), such as pictures from the documents.
  replyCardsEnabled?: boolean
  // Per-agent "visitors may attach photos". It takes effect only when the agent's chat model reads images.
  visitorImagesEnabled?: boolean
  // Computed by the server from the agent's resolved chat model; read-only, never part of an update.
  chatModelReadsImages?: boolean
  contactRequestDelivery?: AgentContactRequestDelivery
  theme: WebsiteEmbedThemeSettings
  branding?: AgentBrandingSettings
  sourceScope?: AgentSourceScope
  chatModelOverride?: AgentChatModelOverride | null
  retrievalEnabled?: boolean
  skillSettings?: AgentSkillSettingsMap
  retrievalSkillSettings?: RetrievalSkillSettingsOverride
}

export type PlatformSettings = ApiSchemas['PlatformSettingsResponse']

// `internalName` is an operator-only agent label, not part of the workspace
// GeneralSettingsResponse contract. It is carried here as a frontend-only
// projection field so the identity form can reuse the existing anon-settings
// plumbing; it is populated from the agent (per-agent mode) and forwarded
// straight to updateAgent, never to the workspace /settings endpoint.
export type GeneralSettings = ApiSchemas['GeneralSettingsResponse'] & {
  internalName?: string
}
export type WebsiteEmbedThemeSettings = ApiSchemas['GeneralSettingsResponse']['websiteEmbedTheme']
export type AgentBrandingSettings = ApiSchemas['ConversationAgent']['branding']
export type WebsiteEmbedCopyPacks = ApiSchemas['GeneralSettingsResponse']['websiteEmbedCopy']
export type WebsiteEmbedExpertOverrides = ApiSchemas['GeneralSettingsResponse']['websiteEmbedExpertOverrides']

export type RetrievalMetadataRule = Omit<ApiSchemas['RetrievalMetadataRule'], 'combinator' | 'conditions'> &
  Partial<Pick<ApiSchemas['RetrievalMetadataRule'], 'combinator' | 'conditions'>>
export type RetrievalMetadataValueType = RetrievalMetadataRule['valueType']
export type MetadataFieldSuggestion = ApiSchemas['RetrievalDefaultsResponse']['metadataFieldSuggestions'][number]
export type RetrievalMetadataRuleOperator = RetrievalMetadataRule['operator']
export type RetrievalMetadataCondition = NonNullable<RetrievalMetadataRule['conditions']>[number]

export type IngestionSettings = ApiSchemas['IngestionSettings']
export type PrivacySettings = ApiSchemas['PrivacySettings']
export type TimeZoneSettings = ApiSchemas['TimeZoneSettings']
export type DocumentTypeCatalog = ApiSchemas['DocumentTypeCatalog']
export type DocumentTypeDefinition = ApiSchemas['DocumentTypeDefinition']
export type DocumentTypeField = ApiSchemas['DocumentTypeField']
export type DocumentTypeFieldValueType = DocumentTypeField['valueType']
export type RetiredDocumentTypeField = ApiSchemas['RetiredDocumentTypeField']
export type UpdateDocumentTypeCatalogRequest = ApiSchemas['UpdateDocumentTypeCatalogRequest']
export type EmbeddingCoverage = ApiSchemas['EmbeddingCoverage']
export type WorkspaceIngestionReprocessResponse = ApiSchemas['WorkspaceIngestionReprocessResponse']
export type DocumentCreateRequest = ApiSchemas['DocumentCreateRequest']
export type DocumentCreateResponse = ApiSchemas['DocumentOperationResponse']
export type AgentSourceScope = ApiSchemas['AgentSourceScope']
/** Hand-authored tag values. The write contract accepts flat JSON scalars only. */
export type DocumentMetadataRecord = Record<string, string | number | boolean | null>
/** What the read contract returns: the same scalars, plus null. */

export type DocumentSourceListItem = ApiSchemas['DocumentSourceListItem']
export type DocumentSourceListResponse = ApiSchemas['DocumentSourceListResponse']
export type DocumentSourceCrawlSettings = ApiSchemas['DocumentSourceCrawlSettings']
export type DocumentSourceRecrawlCadence = ApiSchemas['DocumentSourceRecrawlCadenceRequest']['recrawlCadence']
export type DocumentSourceHeldPagesRemoved = ApiSchemas['DocumentSourceHeldPagesRemoved']
export type DocumentSourceHeldPagesKept = ApiSchemas['DocumentSourceHeldPagesKept']
export type SourceReprocessResponse = ApiSchemas['SourceReprocessResponse']
export type DocumentSummary = ApiSchemas['DocumentSummary']
export type DocumentDetails = ApiSchemas['DocumentDetails']
export type DocumentReading = ApiSchemas['DocumentReading']
export type DocumentRetrievalUpdateRequest = ApiSchemas['DocumentRetrievalUpdateRequest']
export type DocumentListResponse = ApiSchemas['DocumentListResponse']

export interface DocumentChunkSummary {
  id: string
  chunkIndex: number
  contentPreview: string
  contentLength: number
  startOffset: number
  endOffset: number
  dateFrom: string | null
  dateTo: string | null
}

export interface DocumentChunkListResponse {
  documentId: string
  chunks: DocumentChunkSummary[]
}

export interface DocumentChunkDetail {
  id: string
  documentId: string
  workspaceId: string
  chunkIndex: number
  content: string
  searchText: string | null
  startOffset: number
  endOffset: number
  metadata: Record<string, unknown>
  createdAt: string
  embeddingDimensions: number | null
}

export type DocumentSearchResponse = ApiSchemas['DocumentSearchResponse'] & {
  activityTrace?: ActivityTrace
}
export type DocumentSearchHistoryEntry = ApiSchemas['DocumentSearchHistoryEntry']
export type DocumentSearchHistoryListResponse = ApiSchemas['DocumentSearchHistoryListResponse']
export type WebsiteCrawlJobStatus = ApiSchemas['WebsiteCrawlJobStatus']
export type WebsiteCrawlJobSummary = ApiSchemas['WebsiteCrawlJobSummary']
export type WebsiteCrawlEnqueueResponse = ApiSchemas['WebsiteCrawlJobResponse']
export type WebsiteCrawlJobListResponse = ApiSchemas['WebsiteCrawlJobListResponse']

export type WebsiteEmbedPageContext = NonNullable<ApiSchemas['PublicChatSessionRequest']['pageContext']>
export type ClientContextCapabilities = NonNullable<ApiSchemas['PublicChatRequest']['clientContextCapabilities']>
export interface PublicChatIntakeAction {
  skillName: string
  intentName?: string
  display?: SkillDisplayMetadata
}
export type PublicChatSessionResponse = ApiSchemas['PublicChatSessionResponse'] & {
  assistantLinkUtmEnabled?: boolean
  citationDisplayEnabled?: boolean
  intakeActions?: PublicChatIntakeAction[]
}

export const toGeneralSettings = (settings: PlatformSettings): GeneralSettings => ({
  ...settings.channels,
  assistantName: settings.assistant.assistantName,
  greetingInstruction: settings.assistant.greetingInstruction,
  assistantDefaultLocale: settings.assistant.assistantDefaultLocale,
  proactiveGreetingEnabled: settings.assistant.proactiveGreetingEnabled,
  assistantBootstrapActive: settings.assistant.assistantBootstrapActive,
  assistantLogoUrl: settings.assistant.assistantLogoUrl,
})

type GeneratedChatUserInputMetadata = NonNullable<
  Extract<ApiSchemas['AssistantChatRequest'], { inputMetadata?: unknown }>['inputMetadata']
>
/** A calling agent's tool call as recorded on a user message (history `UserMessageInputMetadata.routine`). */
export type ChatUserRoutineInvocation = NonNullable<ApiSchemas['UserMessageInputMetadata']['routine']>
/** What the visitor typed and the photos they sent, as a history message records them (`inputMetadata.imageInput`). */
export type VisitorImageInput = ApiSchemas['VisitorImageInput']
export type VisitorImageUploadResponse = ApiSchemas['VisitorImageUploadResponse']
export type ChatUserInputMetadata = Omit<GeneratedChatUserInputMetadata, 'method' | 'intent'> & {
  method: ApiSchemas['UserMessageInputMetadata']['method']
  intent?: PublicChatIntakeAction
  routine?: ChatUserRoutineInvocation
  /** Set by a history read, and on the visitor's own message once it is sent; never sent as part of a request. */
  imageInput?: VisitorImageInput
}
export type Citation = ApiSchemas['Citation']
/** A structured part of an assistant reply, such as picture cards, rendered beside its text. */
export type ReplyBlock = ApiSchemas['ReplyBlock']
export type SkillDisplayMetadata = NonNullable<ApiSchemas['SkillCatalogEntry']['display']>
export type AnswerSegment = ApiSchemas['AnswerSegment']
export type ChatSuggestionKind = ApiSchemas['ChatSuggestion']['kind']
export type ChatSuggestion = Omit<ApiSchemas['ChatSuggestion'], 'kind'> & {
  kind?: ChatSuggestionKind
}

export type ActivitySummary = ApiSchemas['ActivitySummary']
export type ActivityStage = ApiSchemas['ActivityStage']
export type ActivityTrace = ApiSchemas['ActivityTrace']
export type TurnTraceEnvelope = ApiSchemas['TurnTraceEnvelope']
export type ConversationTrace = ApiSchemas['ConversationTrace']
export type ConversationTraceStage = ApiSchemas['ConversationTraceStage']
export type CapabilitySubTrace = ApiSchemas['CapabilitySubTrace']
export type ChatResponse = RelaxedAssistantChatResponse<ApiSchemas['AssistantChatResponse']>

export type AnswerFeedbackValue = 'up' | 'down'

export interface AnswerFeedbackEntry {
  id: string
  value: AnswerFeedbackValue
  comment: string | null
  actorType: 'authenticated_user' | 'api_token' | 'anonymous_user'
  actorId: string
  accountId: string | null
  userId: string | null
  anonymousSessionId: string | null
  createdAt: string
  updatedAt: string
}

export interface AnswerFeedbackState {
  value: AnswerFeedbackValue
  comment?: string | null
}

export interface ChatStreamConversation {
  conversationId: string
}

export interface ChatStreamChunk {
  text: string
}

export interface ChatStreamCancelled {
  conversationId: string
  reason: 'superseded'
  stage: 'waiting' | 'preparing' | 'routing' | 'rendering' | 'persisting'
}

export interface ChatStreamBlock {
  conversationId?: string
  assistantMessageId?: string
  block: ReplyBlock
}

export interface ChatStreamSuggestions {
  conversationId?: string
  suggestions?: ChatSuggestion[]
}

export type SkillStreamPhase = 'active' | 'completed' | 'failed'

interface SkillReceiptField {
  name: string
  displayName: string
  value: string
}

export interface SkillReceipt {
  fields: SkillReceiptField[]
  statusLabel?: string
}

export interface SkillStreamPayload {
  skillName: string
  phase: SkillStreamPhase
  display?: SkillDisplayMetadata
  localizedTitle?: string
  receipt?: SkillReceipt
}

export interface ChatStreamSkill extends SkillStreamPayload {
  conversationId?: string
}

export interface ChatStreamCompletion {
  agentId?: string
  agentName?: string
  conversationId?: string
  assistantMessageId?: string
  answer?: string
  citations?: Citation[]
  answerSegments?: AnswerSegment[]
  suggestions?: ChatSuggestion[]
  blocks?: ReplyBlock[]
  ownership?: ChatResponse['ownership']
  debug?: ChatResponse['debug']
  skill?: SkillStreamPayload
}

export type ConversationChannelContext =
  | {
      provider: 'slack'
      team: { id: string; name?: string }
      channel: { id: string; type: 'im' | 'channel' }
      threadTs?: string
      user: { id: string; displayName?: string }
    }
  | {
      provider: 'web'
      origin?: string
    }
  | {
      provider: 'email'
      mailbox: { id: string; address: string }
      threadKey: string
      participant: { address: string }
    }
  | {
      provider: 'voice'
      vendor: string
      sessionKey: string
      transport: 'phone' | 'web'
      callerId?: string
    }

export type ChatConversationSummary = ApiSchemas['ChatConversationSummary'] & {
  channelContext?: ConversationChannelContext | null
}
export type ConversationOwnership = ApiSchemas['ConversationOwnership']
export type ConversationOperator = ApiSchemas['ConversationOperator']
export type ConversationOperatorsResponse = ApiSchemas['ConversationOperatorsResponse']
export type ConversationActivityEntry = ApiSchemas['ConversationActivityEntry']
export type ConversationActivityKind = ConversationActivityEntry['kind']
export type RecentlyClosedInboxItemsResponse = ApiSchemas['RecentlyClosedInboxItemsResponse']
export type ConversationRequestContext = ApiSchemas['ConversationRequestContext']
export type ConversationVisitorProfile = ApiSchemas['ConversationVisitorProfile']
export type ChatConversationMessage = ApiSchemas['ChatConversationMessage']
export type ConversationConsent = ApiSchemas['ConversationConsent']
export type ChatConversationTail = ApiSchemas['ChatConversationTail']
export type PublicChatConversationTail = ApiSchemas['PublicChatConversationTail']

export type PublicChatConversationEvent =
  | { type: 'ready'; conversationId: string }
  | { type: 'message.created'; conversationId: string; messageId: string; createdAt: string }
export type PendingApprovalDecision = ApiSchemas['PendingApprovalDecision'] & {
  canResolve: boolean
}
export type PendingApprovalDecisionListResponse = Omit<ApiSchemas['PendingApprovalDecisionListResponse'], 'decisions'> & {
  decisions: PendingApprovalDecision[]
}
export type ResolveDecisionRequest =
  operations['resolveDecision']['requestBody']['content']['application/json']
export type ResolveDecisionResponse =
  operations['resolveDecision']['responses'][200]['content']['application/json']
export type TakeOverConversationRequest =
  operations['takeOverConversation']['requestBody']['content']['application/json']
export type HumanReplyRequest =
  operations['replyToConversation']['requestBody']['content']['application/json']
export type HumanReplyMessageResponse = ApiSchemas['HumanReplyMessageResponse']
export type TransferConversationOwnershipRequest =
  operations['transferConversationOwnership']['requestBody']['content']['application/json']
export type HandBackConversationRequest =
  operations['handBackConversation']['requestBody']['content']['application/json']
export type ConversationOwnershipResponse = ApiSchemas['ConversationOwnershipResponse']
export type ChatConversationTurnDebug = ApiSchemas['ChatConversationMessageDebug']
export type ReplyInterruption = ApiSchemas['ReplyInterruption']
export type OperatorReplySpeech = ApiSchemas['OperatorReplySpeech']
export type ChatConversationTurn = ApiSchemas['ChatConversationMessage'] & {
  answerFeedbackEntries?: AnswerFeedbackEntry[]
}
export type ConversationAttribute = ApiSchemas['ConversationAttribute']
export type ConversationAttributeChange = ApiSchemas['ConversationAttributeChange']
export type ChatConversationDetail = Omit<ApiSchemas['ChatConversationDetail'], 'messages' | 'channelContext'> & {
  messages: ChatConversationTurn[]
  tailCursor: string | null
  channelContext?: ConversationChannelContext | null
}

export interface ContactHistorySummary {
  id: string
  sortAt: string
  workspaceId: string
  conversationId: string
  assistantMessageId: string | null
  sourceChannel: string | null
  sourceOrigin: string | null
  userEmail: string
  messagePreview: string
  triggerSource: string
  triggerReason: string | null
  status: 'pending' | 'delivering' | 'delivered' | 'failed'
  attempts: number
  createdAt: string
  updatedAt: string
  activitySummary?: ActivitySummary
}

export interface ContactHistoryDetail extends ContactHistorySummary {
  message: string
  finalDeliveryError: string | null
  activityTrace?: ActivityTrace
}

export interface ContactHistoryListResponse {
  contacts: ContactHistorySummary[]
  total: number
  nextCursor: null
  hasMore: boolean
}

export interface ContactHistoryDetailResponse {
  contact: ContactHistoryDetail
  conversation: ChatConversationDetail
}

/** The list a public chat session reads: the history list plus whether the agent takes photos right now. */
export type PublicChatHistoryList = ChatHistoryListResponse & Partial<Pick<ApiSchemas['PublicConversationListResponse'], 'acceptsImages'>>
export type ChatHistoryListResponse = ApiSchemas['ChatHistoryListResponse'] & {
  workspaceName?: string
  assistantBootstrapActive?: boolean
  assistantLinkUtmEnabled?: boolean
  citationDisplayEnabled?: boolean
  intakeActions?: PublicChatIntakeAction[]
}

/** A visitor's other conversations for the drawer's "Previous conversations" panel (spec 1277, FR-041). */
export type VisitorConversationsResponse = Omit<ApiSchemas['VisitorConversationsResponse'], 'conversations'> & {
  conversations: ChatConversationSummary[]
}

export type HistoryItem =
  | ApiSchemas['HistoryItem']
  | {
      kind: 'contact'
      id: string
      sortAt: string
      contact: ContactHistorySummary
    }

export interface HistoryItemsResponse {
  items: HistoryItem[]
  total: number
  nextCursor: null
  hasMore: boolean
}

export type HistoryItemsApiResponse =
  | HistoryItemsResponse
  | ChatHistoryListResponse
  | DocumentSearchHistoryListResponse
  | ContactHistoryListResponse

export const normalizeHistoryItemsResponse = (response: HistoryItemsApiResponse): HistoryItemsResponse => {
  if ('items' in response) {
    return response
  }

  if ('conversations' in response) {
    return {
      items: response.conversations.map((conversation) => {
        return {
          kind: 'chat',
          id: conversation.id,
          sortAt: conversation.updatedAt,
          conversation,
        }
      }),
      total: response.total,
      nextCursor: null,
      hasMore: response.hasMore,
    }
  }

  if ('contacts' in response) {
    return {
      items: response.contacts.map((contact) => {
        return {
          kind: 'contact',
          id: contact.id,
          sortAt: contact.sortAt,
          contact,
        }
      }),
      total: response.total,
      nextCursor: null,
      hasMore: response.hasMore,
    }
  }

  return {
    items: response.searches.map((search) => {
      return {
        kind: 'search',
        id: search.searchId,
        sortAt: search.createdAt,
        search,
      }
    }),
    total: response.total,
    nextCursor: null,
    hasMore: response.hasMore,
  }
}

export interface ChatStreamHandlers {
  onConversation?: (payload: ChatStreamConversation) => void
  onChunk?: (payload: ChatStreamChunk) => void
  onCancelled?: (payload: ChatStreamCancelled) => void
  /** Called per `block` event, with every block the reply has sent so far, one per id. */
  onBlock?: (payload: ChatStreamBlock & { blocks: ReplyBlock[] }) => void
  onDone?: (payload: ChatStreamCompletion) => void
  onSuggestions?: (payload: ChatStreamSuggestions) => void
  onSkill?: (payload: ChatStreamSkill) => void
}

export type ErrorResponse = ApiSchemas['ErrorResponse'] & {
  error: ApiSchemas['ErrorResponse']['error'] & {
    retryAfterSeconds?: number
  }
}

export type Workspace = ApiSchemas['Workspace']
export type AccountUserSummary = ApiSchemas['AccountUser']

export type AccountMembershipRole = AccountUserSummary['role']
export type AssignableAccountRole = Exclude<AccountMembershipRole, 'owner'>
export type WorkspaceGrantRole = ApiSchemas['WorkspaceGrant']['role']
export type AccountInvitationSummary = ApiSchemas['AccountInvitation']
export type WorkspaceGrantSummary = ApiSchemas['WorkspaceGrant']
export type UsageTrendsResponse = ApiSchemas['UsageTrendsResponse']
export type UsageTrendBucket = ApiSchemas['UsageTrendBucket']
export type MessageUsageResponse = ApiSchemas['MessageUsageResponse']
export type MessageUsageSummary = ApiSchemas['MessageUsageSummary']
export type InternalUsageResponse = ApiSchemas['InternalUsageResponse']
export type InternalUsageEvent = ApiSchemas['InternalUsageEvent']


export type AccountUsersResponse = ApiSchemas['AccountUsersResponse']
export type AccessibleAccountSummary = ApiSchemas['AccessibleAccount']
export type AccessibleAccountsResponse = ApiSchemas['AccessibleAccountsResponse']
export type CreateAccountInvitationResponse = ApiSchemas['CreateAccountInvitationResponse']
export type InvitationDetailsResponse = ApiSchemas['InvitationDetailsResponse']
export type WorkspaceRouteResolutionResponse = ApiSchemas['WorkspaceRouteResolutionResponse']
export type WorkspaceSummaryResponse = ApiSchemas['WorkspaceSummaryResponse']

/** What `POST /api/public/chat/:token/voice/sessions` answers with when it starts a session. */
export type PublicVoiceSessionResponse = ApiSchemas['PublicVoiceSessionResponse']

/** Whether the agent's voice is ready for calls, as `GET /agents/:agentId` tells a dashboard session. */
export type VoiceCallReadiness = ApiSchemas['VoiceCallReadiness']

export type AgentSettings = ApiSchemas['ConversationAgent'] & {
  assistantLinkUtmEnabled: boolean
}

/** One agent as `GET /agents/:agentId` returns it, with its voice readiness for a dashboard session. */
export type AgentDetail = ApiSchemas['AgentDetail'] & {
  assistantLinkUtmEnabled: boolean
}
export type AgentListResponse = ApiSchemas['AgentListResponse']
export type AgentSettingsUpdate = ApiSchemas['ConversationAgentRequest'] & {
  assistantLinkUtmEnabled?: boolean
}
export type AgentVoiceSettings = ApiSchemas['AgentVoiceSettings']
/** Where an agent's voice runtime stands, as `GET`/`POST /agents/:agentId/voice/connection` answer. */
export type AgentVoiceConnection = ApiSchemas['AgentVoiceConnection']
/** The same after `DELETE /agents/:agentId/voice/connection`, with whether the vendor agent may still be there. */
export type AgentVoiceDisconnection = ApiSchemas['AgentVoiceDisconnection']
export type AgentMechanicsReplies = ApiSchemas['AgentMechanicsReplies']
const hashLogoCacheKeyPart = (value: string): string => {
  let hash = 5381
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) + hash) ^ value.charCodeAt(index)
  }
  return (hash >>> 0).toString(36)
}

/**
 * The operator route names the agent rather than a public launch token, because a launch
 * token only exists once a visitor channel is enabled and the logo is editable before that.
 */
const buildAgentAssistantLogoUrl = (agent: AgentSettings): string | null => {
  if (!agent.logo || typeof window === 'undefined') {
    return null
  }

  const apiBaseUrl = new URL(API_BASE.endsWith('/') ? API_BASE : `${API_BASE}/`, window.location.origin)
  const logoUrl = new URL(`agents/${encodeURIComponent(agent.id)}/assistant-logo`, apiBaseUrl)
  logoUrl.searchParams.set('workspaceId', agent.workspaceId)
  logoUrl.searchParams.set('v', [
    hashLogoCacheKeyPart(agent.logo.objectPath),
    agent.logo.generation ?? '',
    agent.logo.sizeBytes,
  ].join(':'))
  return logoUrl.toString()
}

export const agentToGeneralSettings = (agent: AgentSettings): GeneralSettings => ({
  anonymousChatEnabled: agent.surfaceSettings.anonymousChat.enabled,
  anonymousChatUrl: agent.surfaceSettings.anonymousChat.enabled && agent.surfaceSettings.anonymousChat.token && typeof window !== 'undefined'
      ? `${window.location.origin}/chat/${agent.surfaceSettings.anonymousChat.token}`
      : null,
  anonymousChatLastUsedAt: null,
  assistantName: agent.name,
  internalName: agent.internalName ?? '',
  greetingInstruction: agent.greetingInstruction,
  assistantDefaultLocale: agent.assistantDefaultLocale,
  proactiveGreetingEnabled: agent.proactiveGreetingEnabled,
  assistantBootstrapActive: agent.assistantBootstrapActive,
  assistantLogoUrl: buildAgentAssistantLogoUrl(agent),
  websiteEmbedEnabled: agent.surfaceSettings.websiteEmbed.enabled,
  websiteEmbedToken: agent.surfaceSettings.websiteEmbed.token,
  websiteEmbedLastUsedAt: null,
  websiteEmbedScriptUrl: typeof window !== 'undefined' ? `${window.location.origin}/radioso-embed.js` : null,
  websiteEmbedSnippet: null,
  websiteEmbedAllowedOrigins: agent.surfaceSettings.websiteEmbed.allowedOrigins,
  websiteEmbedLauncherLabel: agent.surfaceSettings.websiteEmbed.launcherLabel,
  websiteEmbedLauncherPosition: agent.surfaceSettings.websiteEmbed.launcherPosition,
  websiteEmbedTheme: agent.surfaceSettings.websiteEmbed.theme,
  websiteEmbedCopy: agent.surfaceSettings.websiteEmbed.copy,
  websiteEmbedExpertOverrides: agent.surfaceSettings.websiteEmbed.expertOverrides,
})

export const agentToAssistantBehaviorSettings = (agent: AgentSettings & Pick<AgentDetail, 'chatModelReadsImages'>): AssistantBehaviorSettings => ({
  suggestedQuestionsEnabled: agent.suggestedQuestionsEnabled,
  customInstruction: agent.customInstruction,
  assistantLinkUtmEnabled: agent.assistantLinkUtmEnabled,
  citationDisplayEnabled: agent.citationDisplayEnabled,
  contactRequestsEnabled: agent.contactRequestsEnabled,
  webhookExportsEnabled: agent.webhookExportsEnabled,
  handoffOnRetrievalMiss: agent.handoffOnRetrievalMiss,
  replyCardsEnabled: agent.replyCardsEnabled,
  visitorImagesEnabled: agent.visitorImagesEnabled,
  chatModelReadsImages: agent.chatModelReadsImages,
  contactRequestDelivery: agent.contactRequestDelivery,
  theme: agent.theme,
  branding: agent.branding,
  sourceScope: agent.sourceScope,
  chatModelOverride: agent.chatModelOverride,
  retrievalEnabled: agent.retrievalEnabled,
  skillSettings: agent.skillSettings,
  retrievalSkillSettings: readRetrievalSkillSettingsOverride(agent.skillSettings),
})

export interface RenameOrganizationResponse {
  accountId: string
  organizationName: string
}

export interface UsageLimitProfile {
  key: string
  displayName: string
  monthlyAnswerLimit: number | null
  storedDocumentLimit: number | null
  storedIndexedByteLimit: number | null
  monthlyIndexedByteLimit: number | null
  monthlyConversationLimit: number | null
  repliesPerConversation: number
  createdAt: string
  updatedAt: string
}

/** Server-computed state of the month's conversation budget (EE `conversationUsageLevel`). */
export type PlanUsageLevel = 'ok' | 'nearing_limit' | 'limit_reached' | 'grace_exhausted'

export interface AccountUsageSummary {
  accountId: string
  profile: UsageLimitProfile | null
  monthlyAnswers: {
    periodStart: string
    resetAt: string
    used: number
    limit: number | null
  }
  storedDocuments: {
    used: number
    limit: number | null
  }
  storedIndexedBytes: {
    used: number
    limit: number | null
  }
  monthlyIndexedBytes: {
    periodStart: string
    resetAt: string
    used: number
    limit: number | null
  }
  /** Present when the profile meters conversations instead of answers; `monthlyAnswers.limit` is null in that case. */
  monthlyConversations: {
    periodStart: string
    resetAt: string
    used: number
    limit: number
    /** Remaining prepaid top-up conversations from grants made in the last 12 months.
     *  `max(balance, 0)`: a negative balance (borrowed grace) reports 0 here rather
     *  than a negative credit figure. */
    credits: number
    /** Conversations spendable before borrowing: max(used, limit) + max(balance, 0). The bar
     *  denominator — `limit + credits` drifts wrong once credits are partly spent. */
    capacity: number
    /** How far a customer conversation may still push the account-wide balance negative. */
    grace: { limit: number; borrowed: number }
    level: PlanUsageLevel
    byKind: Record<'conversation' | 'copilot' | 'test_run' | 'pulse_report' | 'page_read', number>
  } | null
  /**
   * Voice calls, in seconds: this month's call time (`platformSeconds` ran on Radioso's voice
   * account) and the prepaid balance calls on Radioso's voice account spend from. Voice never
   * spends conversations. Absent from a backend from before voice was metered.
   */
  monthlyVoice?: {
    periodStart: string
    resetAt: string
    seconds: number
    platformSeconds: number
    balanceSeconds: number
  }
}

export type BillingSubscriptionStatus = 'active' | 'past_due' | 'canceled' | 'none'
export type BillingInterval = 'month' | 'year'

export interface EnterpriseBillingSummary {
  configured: boolean
  planId: string
  planName: string
  status: BillingSubscriptionStatus
  hasCustomer: boolean
  interval: BillingInterval | null
  currentPeriodEnd: string | null
  /** Next self-serve plan above `planId`. Null at the catalog's self-serve ceiling. */
  upgradePlanId: string | null
  /** Whether this account's plan may buy the prepaid top-up pack — false on the free plan and on
   *  a plan id the catalog does not recognize (a legacy or hand-assigned profile). Server-computed;
   *  the frontend never re-derives this from plan id, since it has no catalog of its own to check it against. */
  topUpAvailable: boolean
  autoTopUp: EnterpriseAutoTopUpSummary
  /** Voice minutes on Radioso's voice account: whether they are on sale to the account (paid plans,
   *  on a stack that runs calls on Radioso's voice account), and their own auto top-up.
   *  Server-computed, like `topUpAvailable`. */
  voiceMinutes: { available: boolean; autoTopUp: EnterpriseAutoTopUpSummary }
}

/** Opt-in auto top-up, read inside `EnterpriseBillingSummary` and returned again by
 *  `PUT /auto-top-up` so a caller sees the effect of its own write without a second round trip. */
export interface EnterpriseAutoTopUpSummary {
  /** False on the free plan or without an active subscription — mirrors `topUpAvailable`'s own
   *  server-computed contract: the frontend never re-derives this. */
  available: boolean
  enabled: boolean
  maxPacksPerMonth: number
  /** The upper bound `maxPacksPerMonth` may be set to. */
  maxPacksPerMonthLimit: number
  /** Packs already charged or in flight this period, against `maxPacksPerMonth`. */
  packsThisPeriod: number
  disabledReason: 'payment_failed' | 'payment_disputed' | 'payment_refunded' | null
  disabledAt: string | null
}

export type BillingCheckoutRequest =
  | { plan: string; interval: BillingInterval; returnPath: string }
  | { pack: true | 'voice_minutes'; returnPath: string }

export interface BillingPortalRequest {
  returnPath: string
}

export interface BillingCheckoutResponse {
  url: string
}

export interface BillingAutoTopUpRequest {
  /** Which auto top-up to set; conversations when absent. */
  pack?: 'conversations' | 'voice_minutes'
  enabled: boolean
  maxPacksPerMonth: number
}

export interface BillingAutoTopUpResponse {
  autoTopUp: EnterpriseAutoTopUpSummary
}

/** `GET /api/v1/plans` — the `@radioso/plan-catalog` payload, read over HTTP rather than imported (EE-only package). */
interface PlanCatalogStripePricing {
  monthLookupKey: string
  yearLookupKey: string
}

export interface PlanCatalogEntry {
  id: string
  name: string
  priceCents: number
  annualPriceCents: number | null
  interval: 'month'
  monthlyConversations: number
  storedBytes: number
  monthlyIndexedBytes: number
  documents: number
  models: 'managed' | 'byok'
  support: 'community' | 'email' | 'priority'
  /** Null on the free plan: nothing to buy. */
  stripe: PlanCatalogStripePricing | null
  /** Whether the plan sells voice minutes on Radioso's voice account. */
  voiceMinutes: boolean
}

export interface PlanCatalogTopUp {
  conversations: number
  priceCents: number
  stripeLookupKey: string
}

export interface PlanCatalogResponse {
  currency: string
  plans: PlanCatalogEntry[]
  defaultPlanId: string
  selfServeCeilingPlanId: string
  topUp: PlanCatalogTopUp
  /** The voice-minute pack; absent where the stack sells none, as it runs no voice call on Radioso's voice account. */
  voiceMinutes?: { packMinutes: number; packPriceCents: number; stripeLookupKey: string }
}
