import type { CopilotToolDescriptor } from "../contracts.js";
import { attachCopilotCapabilityProvenance } from "../capabilityProvenance.js";
import { attachOperatorMcpDispositions } from "../operatorMcpDisposition.js";
import { createAgentConfigurationCopilotTools, createAgentSettingProposalCopilotTools, createGreetingProposalCopilotTools } from "./agents.js";
import type { AgentConfigurationCopilotToolDependencies, AgentSettingProposalCopilotToolDependencies, CopilotAgentConfigurationPort, GreetingProposalCopilotToolDependencies } from "./agents.js";
import { createAgentProposalCopilotTools, createWebsiteAnalysisProbeCopilotTools } from "./agentProposals.js";
import type { AgentProposalCopilotToolDependencies, WebsiteAnalysisProbeCopilotToolDependencies } from "./agentProposals.js";
import { createAgentSkillConfigProposalCopilotTools, createAgentSkillsCopilotTools, createOperatorNoticeDestinationsCopilotTools } from "./agentSkills.js";
import type { AgentSkillConfigProposalCopilotToolDependencies, AgentSkillsCopilotToolDependencies, CopilotAgentSkillsAgentPort, OperatorNoticeDestinationsCopilotToolDependencies } from "./agentSkills.js";
import { createNotificationDeliveriesCopilotTools } from "./notificationDeliveries.js";
import { createNoticeTestCopilotTools } from "./noticeTest.js";
import type { NoticeTestCopilotToolDependencies } from "./noticeTest.js";
import type { NotificationDeliveriesCopilotToolDependencies } from "./notificationDeliveries.js";
import { createEventSubscriptionsCopilotTools, type EventSubscriptionsCopilotToolDependencies } from "./eventSubscriptions.js";
import { createAudiencePulseCopilotTools } from "./audiencePulse.js";
import { createContextVariableProposalCopilotTools, createContextVariablesCopilotTools } from "./contextVariables.js";
import type { ContextVariableProposalCopilotToolDependencies, ContextVariablesCopilotToolDependencies, CopilotContextVariablesAgentPort } from "./contextVariables.js";
import { createConversationAttributeCopilotTools } from "./conversationAttributes.js";
import type { ConversationAttributeCopilotToolDependencies } from "./conversationAttributes.js";
import type { AudiencePulseCopilotToolDependencies } from "./audiencePulse.js";
import { createChatCopilotTools } from "./chat.js";
import { createReplyDraftCopilotTools } from "./replyDraft.js";
import type { ReplyDraftCopilotToolDependencies } from "./replyDraft.js";
import type { ChatCopilotToolDependencies } from "./chat.js";
import { createAgentTurnProbeCopilotTools } from "./agentTurnProbe.js";
import type { AgentTurnProbeCopilotToolDependencies } from "./agentTurnProbe.js";
import { createDirectiveProposalCopilotTools } from "./directives.js";
import type { DirectiveProposalCopilotToolDependencies } from "./directives.js";
import { createDocumentInventoryCopilotTools, createDocumentKnowledgeCopilotTools, createDocumentSearchCopilotTools, createDocumentStatusCopilotTools } from "./documents.js";
import type { DocumentInventoryCopilotToolDependencies, DocumentKnowledgeCopilotToolDependencies, DocumentSearchCopilotToolDependencies, DocumentStatusCopilotToolDependencies } from "./documents.js";
import { createDocumentProposalCopilotTools } from "./documentProposals.js";
import { createWebsiteCrawlProposalCopilotTools } from "./websiteCrawlProposals.js";
import { createIngestionSettingsProposalCopilotTools } from "./ingestionSettingsProposals.js";
import type { IngestionSettingsProposalCopilotToolDependencies } from "./ingestionSettingsProposals.js";
import { createIngestionSettingsReviewedPreparationTool } from "./ingestionSettingsReviewedPreparation.js";
import type { IngestionSettingsReviewedPreparationDependencies } from "./ingestionSettingsReviewedPreparation.js";
import { createAgentSettingsReviewedPreparationTool } from "./agentSettingsReviewedPreparation.js";
import type { AgentSettingsReviewedPreparationDependencies } from "./agentSettingsReviewedPreparation.js";
import { createDirectiveReviewedPreparationTool } from "./directiveReviewedPreparation.js";
import { createContextVariableReviewedPreparationTool, type ContextVariableReviewedPreparationDependencies } from "./contextVariableReviewedPreparation.js";
import type { DirectiveReviewedPreparationDependencies } from "./directiveReviewedPreparation.js";
import { createWorkspaceSettingProposalCopilotTools } from "./workspaceSettingProposals.js";
import { createPrivacySettingProposalCopilotTools } from "./privacySettingProposals.js";
import { createTimeZoneSettingProposalCopilotTools } from "./timeZoneSettingProposals.js";
import { createEvalCopilotTools, createEvalVerificationCopilotTools } from "./eval.js";
import type { EvalCopilotToolDependencies, EvalVerificationCopilotToolDependencies } from "./eval.js";
import { createRetrievalProbeCopilotTools } from "./retrievalProbe.js";
import type { RetrievalProbeCopilotToolDependencies } from "./retrievalProbe.js";
import { createTestChatCopilotTools } from "./testChat.js";
import type { TestChatCopilotToolDependencies } from "./testChat.js";
import { createQualityCopilotTools, createQualityTriageCopilotTools } from "./quality.js";
import type { QualityCopilotToolDependencies, QualityTriageCopilotToolDependencies } from "./quality.js";
import { createRoutineDefinitionCopilotTools, createRoutineProposalCopilotTools } from "./routines.js";
import type { RoutineDefinitionCopilotToolDependencies, RoutineProposalCopilotToolDependencies } from "./routines.js";
import { createWorkspaceTriageCopilotTools } from "./triage.js";
import { createNeedsAttentionCopilotTools } from "./needsAttention.js";
import type { WorkspaceTriageCopilotToolDependencies } from "./triage.js";
import { createProductDocsCopilotTools } from "./productDocs.js";
import type { ProductDocsCopilotToolDependencies } from "./productDocs.js";
import { createWorkspaceSettingsCopilotTools } from "./settings.js";
import type { CopilotWorkspaceSettingsPort } from "./settings.js";
import { createRoutineStructuralPreparationTool } from "./routineStructuralPreparation.js";
import type { RoutineStructuralPreparationDependencies } from "./routineStructuralPreparation.js";
import { createReviewedProposalExecutionTool } from "./reviewedProposalExecution.js";
import type { ReviewedProposalExecutionPort } from "./reviewedProposalExecution.js";
import { createReviewedProposalOutcomeTool } from "./reviewedProposalOutcome.js";
import type { ReviewedProposalOutcomePort } from "./reviewedProposalOutcome.js";
import { createCancelReviewedProposalTool } from "./cancelReviewedProposal.js";
import type { CancelReviewedProposalPort } from "./cancelReviewedProposal.js";
import { createAgentPublicationCopilotTools } from "./agentPublication.js";
import type { AgentPublicationCopilotToolDependencies } from "./agentPublication.js";
import { createRetrievalAuthoringCopilotTools } from "./retrievalAuthoring.js";
import type { RetrievalAuthoringCopilotToolDependencies } from "./retrievalAuthoring.js";
import { withoutStoredPresentation } from "../reviewedOperation.js";
import { createProposalDetailTool } from "./proposalDetail.js";
import type { CopilotProposalTargetTypeSet } from "../proposalContribution.js";
import type { CopilotVersionedProposals, CopilotProposalDetailReadPort } from "../service.js";
import { createDocumentReviewedOperationTools } from "./documentReviewedOperations.js";
import type { DocumentReviewedOperationToolDependencies } from "./documentReviewedOperations.js";
import { createEmailChannelCopilotTools } from "./emailChannel.js";
import type { EmailChannelCopilotToolDependencies } from "./emailChannel.js";
import { createWorkspaceSetupStateCopilotTools } from "./workspaceSetupState.js";
import type { CopilotWorkspaceSetupStatePort } from "./workspaceSetupState.js";
import { createOnboardingCopilotTools, withOnboardingModes } from "./onboarding.js";
import type { CopilotModeContribution } from "../contracts/onboardingAuthoring.js";

export type CopilotAgentPort = CopilotAgentConfigurationPort & CopilotAgentSkillsAgentPort & CopilotContextVariablesAgentPort;

type CopilotToolCatalogDependencies = AgentConfigurationCopilotToolDependencies
  & ChatCopilotToolDependencies
  & ReplyDraftCopilotToolDependencies
  & Omit<AgentTurnProbeCopilotToolDependencies, "agentLookup">
  & DocumentSearchCopilotToolDependencies
  & DocumentInventoryCopilotToolDependencies
  & DocumentStatusCopilotToolDependencies
  & DocumentKnowledgeCopilotToolDependencies
  & EvalCopilotToolDependencies
  & EvalVerificationCopilotToolDependencies
  & Omit<RetrievalProbeCopilotToolDependencies, "agentLookup">
  & Omit<TestChatCopilotToolDependencies, "agentLookup">
  & QualityCopilotToolDependencies
  & QualityTriageCopilotToolDependencies
  & AudiencePulseCopilotToolDependencies
  & AgentSkillsCopilotToolDependencies
  & OperatorNoticeDestinationsCopilotToolDependencies
  & NotificationDeliveriesCopilotToolDependencies
  & NoticeTestCopilotToolDependencies
  & EventSubscriptionsCopilotToolDependencies
  & ContextVariablesCopilotToolDependencies
  & ConversationAttributeCopilotToolDependencies
  & { readonly workspaceSettings: CopilotWorkspaceSettingsPort }
  & Omit<WorkspaceTriageCopilotToolDependencies, "agentLookup">
  & Omit<RoutineDefinitionCopilotToolDependencies, "agentLookup">
  & Omit<DirectiveProposalCopilotToolDependencies, "agentLookup">
  & Omit<RoutineProposalCopilotToolDependencies, "agentLookup">
  & Omit<AgentSettingProposalCopilotToolDependencies, "agentLookup">
  & Omit<GreetingProposalCopilotToolDependencies, "agentLookup">
  & Omit<AgentSkillConfigProposalCopilotToolDependencies, "agentLookup">
  & Omit<ContextVariableProposalCopilotToolDependencies, "agentLookup">
  & AgentProposalCopilotToolDependencies
  & WebsiteAnalysisProbeCopilotToolDependencies
  & IngestionSettingsProposalCopilotToolDependencies
  & Omit<IngestionSettingsReviewedPreparationDependencies, keyof IngestionSettingsProposalCopilotToolDependencies>
  & Omit<AgentSettingsReviewedPreparationDependencies, keyof IngestionSettingsProposalCopilotToolDependencies>
  & Omit<DirectiveReviewedPreparationDependencies, keyof IngestionSettingsProposalCopilotToolDependencies>
  & Omit<ContextVariableReviewedPreparationDependencies, keyof IngestionSettingsProposalCopilotToolDependencies>
  & ProductDocsCopilotToolDependencies
  & RoutineStructuralPreparationDependencies
  & AgentPublicationCopilotToolDependencies
  & RetrievalAuthoringCopilotToolDependencies
  & DocumentReviewedOperationToolDependencies
  & EmailChannelCopilotToolDependencies
  /** The onboarding mode, whose own tools are built here from its ports so they are governed with the rest. */
  & { readonly mode: Pick<CopilotModeContribution, "tools">; readonly proposalRepository: CopilotVersionedProposals }
  & { readonly workspaceSetupState: CopilotWorkspaceSetupStatePort }
  & { readonly reviewedProposalExecution: ReviewedProposalExecutionPort; readonly reviewedProposalOutcome: ReviewedProposalOutcomePort; readonly cancelReviewedProposal: CancelReviewedProposalPort; readonly proposalDetail: CopilotProposalDetailReadPort }
  /** The deployment's assembled target types; the first-party list when omitted. */
  & { readonly proposalTargetTypes?: CopilotProposalTargetTypeSet };

/** Composition-only barrel; each descriptor remains published from its owner module. */
export const createCopilotToolDescriptors = (
  catalogDeps: CopilotToolCatalogDependencies,
): ReadonlyArray<CopilotToolDescriptor> => {
  // Each owner's strict review schema reads back exactly what it wrote, so recovery never shows it the stored presentation.
  const deps = { ...catalogDeps, proposalRecovery: withoutStoredPresentation(catalogDeps.proposalRecovery) };
  return attachOperatorMcpDispositions(attachCopilotCapabilityProvenance(withOnboardingModes([
  ...createAgentConfigurationCopilotTools(deps),
  ...createRoutineDefinitionCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createChatCopilotTools(deps),
  ...createReplyDraftCopilotTools(deps),
  ...createAgentTurnProbeCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createDocumentSearchCopilotTools(deps),
  ...createDocumentInventoryCopilotTools(deps),
  ...createEvalCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createEvalVerificationCopilotTools(deps),
  ...createRetrievalProbeCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createTestChatCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createQualityCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createQualityTriageCopilotTools(deps),
  ...createAudiencePulseCopilotTools(deps),
  ...createDocumentStatusCopilotTools(deps),
  ...createDocumentKnowledgeCopilotTools(deps),
  ...createAgentSkillsCopilotTools(deps),
  ...createOperatorNoticeDestinationsCopilotTools(deps),
  ...createNotificationDeliveriesCopilotTools(deps),
  ...createNoticeTestCopilotTools(deps),
  ...createEventSubscriptionsCopilotTools(deps),
  ...createContextVariablesCopilotTools(deps),
  ...createConversationAttributeCopilotTools(deps),
  ...createWorkspaceSettingsCopilotTools(deps),
  ...createWorkspaceSetupStateCopilotTools(deps),
  ...createEmailChannelCopilotTools(deps),
  ...createProductDocsCopilotTools(deps),
  ...createWorkspaceTriageCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createNeedsAttentionCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createDirectiveProposalCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createRoutineProposalCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createAgentSettingProposalCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createGreetingProposalCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createAgentSkillConfigProposalCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createContextVariableProposalCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createWebsiteAnalysisProbeCopilotTools(deps),
  ...createAgentProposalCopilotTools(deps),
  ...createDocumentProposalCopilotTools(deps),
  ...createDocumentReviewedOperationTools({ ...deps, agentLookup: deps.agentService }),
  ...createIngestionSettingsProposalCopilotTools(deps),
  createIngestionSettingsReviewedPreparationTool({ ...deps, agentLookup: deps.agentService }),
  createAgentSettingsReviewedPreparationTool({ ...deps, agentLookup: deps.agentService }),
  createDirectiveReviewedPreparationTool({ ...deps, agentLookup: deps.agentService }),
  createContextVariableReviewedPreparationTool({ ...deps, agentLookup: deps.agentService }),
  ...createWorkspaceSettingProposalCopilotTools(deps),
  ...createPrivacySettingProposalCopilotTools(deps),
  ...createTimeZoneSettingProposalCopilotTools(deps),
  ...createWebsiteCrawlProposalCopilotTools(deps),
  createRoutineStructuralPreparationTool({ ...deps, agentLookup: deps.agentService }),
  ...createAgentPublicationCopilotTools({ ...deps, agentLookup: deps.agentService }),
  ...createRetrievalAuthoringCopilotTools({ ...deps, agentLookup: deps.agentService }),
  createProposalDetailTool(deps.proposalDetail, deps.proposalTargetTypes),
  createReviewedProposalExecutionTool(deps.reviewedProposalExecution),
  createReviewedProposalOutcomeTool(deps.reviewedProposalOutcome),
  createCancelReviewedProposalTool(deps.cancelReviewedProposal),
  ...createOnboardingCopilotTools({ ...deps.mode.tools, proposalRepository: deps.proposalRepository, auditService: deps.auditService }),
])));
};

export type { CopilotAgentSkillsPort, CopilotOperatorNoticeDestinationsPort, CopilotSkillCapabilityTargetsPort } from "./agentSkills.js";
export type { CopilotNotificationDeliveriesPort } from "./notificationDeliveries.js";
export type { CopilotNoticeTestPort } from "./noticeTest.js";
export type { CopilotEventSubscriptionsPort } from "./eventSubscriptions.js";
export type { CopilotAudiencePulsePort } from "./audiencePulse.js";
export type { CopilotContextVariablesPort } from "./contextVariables.js";
export type { ConversationAttributeCopilotToolDependencies } from "./conversationAttributes.js";
export type { CopilotConversationHistoryPort } from "./chat.js";
export type { CopilotReplyDraftPort } from "./replyDraft.js";
export type { CopilotAgentTurnProbePort } from "./agentTurnProbe.js";
export type { CopilotDocumentChunksPort, CopilotDocumentMaintenancePort, CopilotDocumentSearchPort, CopilotDocumentSourceStatusPort, CopilotDocumentStatusPort } from "./documents.js";
export type { CopilotEvalResultsPort } from "./eval.js";
export type { CopilotQualitySignalsPort, CopilotQualityTriagePort } from "./quality.js";
export type { CopilotRetrievalProbePort } from "./retrievalProbe.js";
export type { CopilotTestChatPort } from "./testChat.js";
export type { CopilotRoutineDefinitionPort } from "./routines.js";
export type { CopilotProductDocsPort } from "./productDocs.js";
export type { CopilotWorkspaceSettingsPort } from "./settings.js";
export type { CopilotWorkspaceSetupStatePort } from "./workspaceSetupState.js";
export type { CopilotEmailChannelPort } from "./emailChannel.js";
export type { CopilotPendingApprovalsPort, CopilotTriageLogPort } from "./escalationSources.js";
