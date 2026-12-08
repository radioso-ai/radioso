import {
  createCopilotToolDescriptors,
  type CopilotAgentPort,
  type CopilotAgentSkillsPort,
  type CopilotOperatorNoticeDestinationsPort,
  type CopilotNotificationDeliveriesPort,
  type CopilotEventSubscriptionsPort,
  type CopilotConversationHistoryPort,
  type CopilotAgentTurnProbePort,
  type CopilotDocumentSearchPort,
  type CopilotDocumentChunksPort,
  type CopilotDocumentMaintenancePort,
  type CopilotDocumentSourceStatusPort,
  type CopilotDocumentStatusPort,
  type CopilotEvalResultsPort,
  type CopilotPendingApprovalsPort,
  type CopilotQualitySignalsPort,
  type CopilotReplyDraftPort,
  type CopilotQualityTriagePort,
  type CopilotRetrievalProbePort,
  type CopilotTestChatPort,
  type CopilotTriageLogPort,
  type CopilotRoutineDefinitionPort,
  type CopilotSkillCapabilityTargetsPort,
  type CopilotAudiencePulsePort,
  type CopilotContextVariablesPort,
  type ConversationAttributeCopilotToolDependencies,
  type CopilotWorkspaceSettingsPort,
  type CopilotProductDocsPort,
  type CopilotEmailChannelPort,
  type CopilotWorkspaceSetupStatePort,
  type CopilotVoiceAccountPort,
} from "../../modules/operatorCopilot/tools/index.js";
import type { DocumentInventoryPort } from "../../modules/documents/contracts/index.js";
import type { CopilotWebsiteAnalysisProbePort } from "../../modules/operatorCopilot/contracts/agentAuthoring.js";
import type { CopilotDeliveryFailuresPort, CopilotHeldRepliesPort } from "../../modules/operatorCopilot/tools/escalationSources.js";
import type { RoutineStructuralPreparationDependencies } from "../../modules/operatorCopilot/tools/routineStructuralPreparation.js";
import type { ReviewedProposalExecutionPort } from "../../modules/operatorCopilot/tools/reviewedProposalExecution.js";
import type { ReviewedProposalOutcomePort } from "../../modules/operatorCopilot/tools/reviewedProposalOutcome.js";
import type { AgentPublicationCopilotToolDependencies } from "../../modules/operatorCopilot/tools/agentPublication.js";
import type { RetrievalAuthoringCopilotToolDependencies } from "../../modules/operatorCopilot/tools/retrievalAuthoring.js";
import type { CopilotProposalDetailReadPort } from "../../modules/operatorCopilot/service.js";
import type { DocumentReviewedOperationToolDependencies } from "../../modules/operatorCopilot/tools/documentReviewedOperations.js";
import type { AgentSettingsReviewedPreparationDependencies } from "../../modules/operatorCopilot/tools/agentSettingsReviewedPreparation.js";
import type { IngestionSettingsReviewedPreparationDependencies } from "../../modules/operatorCopilot/tools/ingestionSettingsReviewedPreparation.js";
import type { DirectiveReviewedPreparationDependencies } from "../../modules/operatorCopilot/tools/directiveReviewedPreparation.js";
import type {
  CopilotEvalCaseCapturePort,
  CopilotEvalCaseReplayPort,
  ProposalEvidenceDependencies,
  CopilotEvalSuiteProbePort,
  CopilotProposalAdapterRegistry,
  CopilotMcpProposalRecoveryPort,
  CopilotWorkspaceRouteKeyResolver,
} from "../../modules/operatorCopilot/public.js";
import type { CopilotDocumentAuthoringPort, CopilotDocumentSummary, CopilotWorkspaceAccountResolver } from "../../modules/operatorCopilot/contracts/documentAuthoring.js";
import type { CopilotWorkspaceSettingPort } from "../../modules/operatorCopilot/contracts/workspaceSettingAuthoring.js";
import type { PlatformSettingsService } from "../../modules/settings/composition.js";
import { websiteCrawlerCopilotPrimitives } from "../../modules/websiteCrawler/public.js";
import type { CopilotProposalAdapterContribution, CopilotProposalTargetTypeSet, CopilotToolContribution, CopilotToolDescriptor } from "../../modules/operatorCopilot/public.js";
import { createContributedProposalToolContributions } from "../../modules/operatorCopilot/tools/contributedProposals.js";
import { copilotApplicationPrimitiveRegistry, resolveCopilotToolContributions } from "../../modules/operatorCopilot/public.js";
import type { CopilotRepositoryPort } from "../../modules/operatorCopilot/public.js";
import type { CopilotAuditPort } from "../../modules/operatorCopilot/public.js";
import { enrichCopilotToolCatalog } from "../../modules/operatorCopilot/catalog.js";
import { assertCopilotCapabilityProvenance, assertCopilotCapabilityProvenanceRegistry } from "../../modules/operatorCopilot/capabilityProvenance.js";
import { assertOperatorMcpToolSchemas } from "../../modules/operatorCopilot/mcpToolSchema.js";
import { assertOperatorMcpOperationIdentities } from "../../modules/operatorCopilot/operatorMcpDisposition.js";
import { createOpenApiDocument } from "../http/openapi/openApiDocument.js";
import { operationPermissionRequirements } from "../http/openapi/operationPermissionRequirements.js";
import { agentCopilotPrimitives, type AgentContextVariableUsersReader } from "../../modules/agents/public.js";
import { agentWizardCopilotPrimitives } from "../../modules/agentWizard/public.js";
import { agentSkillsCopilotPrimitives } from "../../modules/agentSkills/public.js";
import { chatCopilotPrimitives } from "../../modules/chat/public.js";
import { documentCopilotPrimitives } from "../../modules/documents/public.js";
import { embeddingProfileCopilotPrimitives } from "../../modules/embeddingProfiles/public.js";
import { evalCopilotPrimitives } from "../../modules/eval/public.js";
import { retrievalCopilotPrimitives } from "../../modules/retrieval/public.js";
import { routineCopilotPrimitives } from "../../modules/routines/public.js";
import { productDocsCopilotPrimitives } from "../../modules/productDocs/public.js";
import { privacyCopilotPrimitives } from "../../modules/privacy/public.js";
import { settingsCopilotPrimitives } from "../../modules/settings/public.js";
import { contextVariableCopilotPrimitives } from "../../modules/context-variables/public.js";
import type { WorkspaceRepositoryPort } from "../../modules/workspace/contracts/workspaceRepository.js";
import type { VoiceRecordingAvailabilityPort } from "../../modules/voiceChannel/public.js";

/** Composition assembles module-owned reader contributions; it owns no tool behavior. */
/**
 * Projects the ingestion service down to what the copilot may see. The port's type already omits a
 * document's body, but a type is a compile-time claim: the object composition injects still carries
 * `content` at runtime, so anything that reached it through a widening cast or a JSON dump would
 * carry the body with it. Selecting the fields here makes the boundary a runtime fact.
 */
export const createCopilotDocumentAuthoringPort = (
  documentIngestionService: {
    getDocument(workspaceId: string, documentId: string): Promise<CopilotDocumentSummary>;
    ingest: CopilotDocumentAuthoringPort["ingest"];
    updateRetrievalSettings: CopilotDocumentAuthoringPort["updateRetrievalSettings"];
  },
): CopilotDocumentAuthoringPort => ({
  getDocument: async (workspaceId, documentId) => {
    const document = await documentIngestionService.getDocument(workspaceId, documentId);
    return {
      id: document.id,
      title: document.title,
      status: document.status,
      metadata: document.metadata,
      retrievalEnabled: document.retrievalEnabled,
      retrievalExpiresAt: document.retrievalExpiresAt,
      updatedAt: document.updatedAt,
    };
  },
  ingest: (input) => documentIngestionService.ingest(input),
  updateRetrievalSettings: (input) => documentIngestionService.updateRetrievalSettings(input),
});

/**
 * Projects the platform settings service down to what the copilot may propose. Two things are
 * happening here, and both are boundaries rather than plumbing.
 *
 * The read drops the anonymous-chat and website-embed tokens and the embed snippet that carries
 * one. The port's type already omits them, but a type is a compile-time claim: selecting the
 * fields makes it a runtime fact, so no widening cast or JSON dump can put a token in a model
 * context.
 *
 * The write goes through the same service the dashboard's own settings page writes through, so an
 * applied proposal gets the embed validation and the channel audit events an operator's edit gets.
 * It names no rotation flag, which is why applying a proposal can never rotate a token.
 */
export const createCopilotWorkspaceSettingPort = (
  platformSettingsService: Pick<PlatformSettingsService, "prepareFieldProposal" | "readFieldProposalVersion" | "readFieldProposalDisplay" | "applyFieldProposal">,
): CopilotWorkspaceSettingPort => ({
  prepareFieldProposal: (workspaceId, patch) => platformSettingsService.prepareFieldProposal(workspaceId, patch),
  readFieldProposalVersion: (workspaceId, expected) => platformSettingsService.readFieldProposalVersion(workspaceId, expected),
  readFieldProposalDisplay: (workspaceId) => platformSettingsService.readFieldProposalDisplay(workspaceId),
  applyFieldProposal: (workspaceId, prepared) => platformSettingsService.applyFieldProposal(workspaceId, prepared),
});

export const createCopilotWorkspaceAccountResolver = (
  deps: { readonly workspaceRepository: Pick<WorkspaceRepositoryPort, "findById"> },
): CopilotWorkspaceAccountResolver => ({
  resolveAccountId: async (workspaceId) => {
    const workspace = await deps.workspaceRepository.findById(workspaceId);
    if (!workspace) throw new Error("Copilot workspace no longer exists");
    return workspace.accountId;
  },
});

export const createCopilotWorkspaceRouteKeyResolver = (
  deps: { readonly workspaceRepository: Pick<WorkspaceRepositoryPort, "findById"> },
): CopilotWorkspaceRouteKeyResolver => ({
  resolveWorkspaceKey: async (workspaceId) => {
    const workspace = await deps.workspaceRepository.findById(workspaceId);
    if (!workspace) throw new Error("Copilot workspace no longer exists");
    return workspace.publicRouteKey;
  },
});

/** Ray's agent port over the agent service, each method bound to it. */
export const createCopilotAgentPort = (agentService: CopilotAgentPort): CopilotAgentPort => ({
  get: agentService.get.bind(agentService),
  listExisting: agentService.listExisting.bind(agentService),
  resolve: agentService.resolve.bind(agentService),
});

export const createCopilotToolCatalog = (deps: {
  readonly agentService: CopilotAgentPort;
  readonly routineDefinitionService: CopilotRoutineDefinitionPort;
  readonly chatHistoryService: CopilotConversationHistoryPort;
  readonly voiceRecordings: VoiceRecordingAvailabilityPort;
  /** The vendor account each agent's calls run on, for `agent_configuration`. */
  readonly voiceAccounts?: CopilotVoiceAccountPort;
  readonly replyDraft: CopilotReplyDraftPort;
  readonly agentTurnProbe: CopilotAgentTurnProbePort;
  readonly documentSearchService: CopilotDocumentSearchPort;
  readonly documentInventory: DocumentInventoryPort;
  readonly documentChunks: CopilotDocumentChunksPort;
  readonly documentMaintenance: CopilotDocumentMaintenancePort;
  readonly evalResultsService: CopilotEvalResultsPort;
  readonly pendingApprovals: CopilotPendingApprovalsPort;
  readonly evalCaseCapture: CopilotEvalCaseCapturePort;
  readonly evalSuiteProbe: CopilotEvalSuiteProbePort;
  readonly evalCaseReplay: CopilotEvalCaseReplayPort;
  readonly proposalEvidence: ProposalEvidenceDependencies;
  readonly qualitySignalsService: CopilotQualitySignalsPort;
  readonly qualityTriageService: CopilotQualityTriagePort;
  readonly retrievalProbe: CopilotRetrievalProbePort;
  readonly testChat: CopilotTestChatPort;
  readonly websiteAnalysisProbe: CopilotWebsiteAnalysisProbePort;
  readonly audiencePulseService: CopilotAudiencePulsePort;
  readonly documentStatusService: CopilotDocumentStatusPort;
  readonly documentSourceStatusService: CopilotDocumentSourceStatusPort;
  readonly agentSkillsService: CopilotAgentSkillsPort;
  readonly skillCapabilityRegistry: CopilotSkillCapabilityTargetsPort;
  readonly operatorNoticeDestinations: CopilotOperatorNoticeDestinationsPort;
  readonly notificationDeliveries: CopilotNotificationDeliveriesPort;
  readonly eventSubscriptions: CopilotEventSubscriptionsPort;
  readonly contextVariables: CopilotContextVariablesPort;
  readonly contextVariableUsers: AgentContextVariableUsersReader;
  readonly conversationAttributeEdits: ConversationAttributeCopilotToolDependencies["conversationAttributeEdits"];
  readonly workspaceSettings: CopilotWorkspaceSettingsPort;
  readonly workspaceSetupState: CopilotWorkspaceSetupStatePort;
  /** Null when the deployment has no email provider. */
  readonly emailChannel: CopilotEmailChannelPort | null;
  /** Open delivery failures, for `needs_attention` and `workspace_triage`. */
  readonly deliveryFailures: CopilotDeliveryFailuresPort;
  /** Replies held for review, for `held_replies` and the approvals of `needs_attention` and `workspace_triage`. */
  readonly heldReplies: CopilotHeldRepliesPort;
  readonly productDocs: CopilotProductDocsPort;
  readonly proposalRepository: Pick<CopilotRepositoryPort, "createProposal">;
  readonly proposalRecovery: CopilotMcpProposalRecoveryPort;
  readonly proposalAdapters: CopilotProposalAdapterRegistry;
  readonly auditService: CopilotAuditPort;
  readonly workspaceRouteKeyResolver: CopilotWorkspaceRouteKeyResolver;
  readonly appBaseUrl?: string | null;
  readonly logger?: CopilotTriageLogPort;
  readonly routines: RoutineStructuralPreparationDependencies["routines"];
  readonly scopedReferences: RoutineStructuralPreparationDependencies["scopedReferences"];
  readonly revisions: AgentPublicationCopilotToolDependencies["revisions"];
  readonly reviewedProposalExecution: ReviewedProposalExecutionPort;
  readonly reviewedProposalOutcome: ReviewedProposalOutcomePort;
  readonly cancelReviewedProposal: import("../../modules/operatorCopilot/tools/cancelReviewedProposal.js").CancelReviewedProposalPort;
  readonly proposalDetail: CopilotProposalDetailReadPort;
  readonly retrievalAuthoring: RetrievalAuthoringCopilotToolDependencies["retrievalAuthoring"];
  readonly documents: DocumentReviewedOperationToolDependencies["documents"];
  readonly agentSettings: AgentSettingsReviewedPreparationDependencies["agentSettings"];
  readonly ingestionSettings: IngestionSettingsReviewedPreparationDependencies["ingestionSettings"];
  readonly directiveAuthor: DirectiveReviewedPreparationDependencies["directiveAuthor"];
  readonly directives: DirectiveReviewedPreparationDependencies["directives"];
  /**
   * Tools contributed by application modules outside this repository's first-party catalog. They
   * are merged before governance and enrichment so permission filtering, authorization re-checks,
   * duplicate-name rejection, and dashboard handoffs apply to them with no special case.
   */
  readonly toolContributions?: ReadonlyArray<CopilotToolContribution>;
  /**
   * Proposal adapters contributed by application modules. Ray builds a propose tool for each and
   * merges it with the contributed tools, so the same governance holds it to its declared identities.
   */
  readonly proposalContributions?: ReadonlyArray<CopilotProposalAdapterContribution>;
  /** The deployment's assembled target types, which `proposal_detail` reads. */
  readonly proposalTargetTypes?: CopilotProposalTargetTypeSet;
}): ReadonlyArray<CopilotToolDescriptor> => {
  const firstPartyDescriptors = createCopilotToolDescriptors(deps);
  const publicOperationIds = new Set(Object.values(createOpenApiDocument().paths ?? {})
    .flatMap((path) => Object.values(path ?? {}))
    .flatMap((operation) => operation && typeof operation === "object" && "operationId" in operation && typeof operation.operationId === "string"
      ? [operation.operationId]
      : []));
  const ownerExportedPrimitiveIds = new Set([
    ...agentCopilotPrimitives,
    ...agentWizardCopilotPrimitives,
    ...agentSkillsCopilotPrimitives,
    ...chatCopilotPrimitives,
    ...contextVariableCopilotPrimitives,
    ...documentCopilotPrimitives,
    ...embeddingProfileCopilotPrimitives,
    ...evalCopilotPrimitives,
    ...retrievalCopilotPrimitives,
    ...routineCopilotPrimitives,
    ...productDocsCopilotPrimitives,
    ...privacyCopilotPrimitives,
    ...settingsCopilotPrimitives,
    ...websiteCrawlerCopilotPrimitives,
  ]);
  // Reviewed first-party coverage, so it stays a bijection with the first-party descriptors alone.
  // Running it over the merged catalog would report every contributed descriptor as ungoverned and
  // force this repository to enumerate identities it does not own.
  assertCopilotCapabilityProvenanceRegistry(firstPartyDescriptors);
  const contributed = resolveCopilotToolContributions([
    ...(deps.toolContributions ?? []),
    ...createContributedProposalToolContributions(deps.proposalContributions ?? [], deps),
  ], {
    operationIds: publicOperationIds,
    applicationPrimitiveIds: new Set(Object.keys(copilotApplicationPrimitiveRegistry)),
  });
  const descriptors = [...firstPartyDescriptors, ...contributed.descriptors];
  assertCopilotCapabilityProvenance(descriptors, {
    publicOperationIds: new Set([...publicOperationIds, ...contributed.operationIds]),
    operationPermissions: { ...operationPermissionRequirements, ...contributed.operationPermissions },
    ownerExportedPrimitiveIds: new Set([...ownerExportedPrimitiveIds, ...contributed.applicationPrimitiveIds]),
    applicationPrimitiveIds: new Set([...Object.keys(copilotApplicationPrimitiveRegistry), ...contributed.applicationPrimitiveIds]),
  });
  // Over the merged catalog, not the first-party half: a contributed descriptor is served through
  // the same `tools/list`, and one schema a client cannot read hides every other tool with it.
  assertOperatorMcpToolSchemas(descriptors);
  assertOperatorMcpOperationIdentities(descriptors);
  return enrichCopilotToolCatalog(descriptors, deps.workspaceRouteKeyResolver);
};
