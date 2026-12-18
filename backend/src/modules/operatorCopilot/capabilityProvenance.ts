import type { CopilotCapabilityProvenance, CopilotToolDescriptor } from "./contracts.js";
import { copilotApplicationPrimitiveRegistry, copilotRayOwnedPrimitiveIds } from "./applicationPrimitiveRegistry.js";

type ProductionDescriptorName =
  | "agent_configuration" | "agent_skills" | "analyze_website" | "audience_topics" | "context_variables"
  | "conversation_history_search"
  | "conversation_transcript" | "create_eval_case_from_turn" | "draft_reply" | "document_chunks" | "document_search" | "document_status" | "list_documents"
  | "eval_results" | "list_event_subscriptions" | "list_notification_deliveries" | "send_test_notice" | "needs_attention" | "operator_notice_destinations" | "propose_agent" | "propose_agent_setting" | "propose_context_variable" | "propose_directive" | "propose_greeting"
  | "propose_document" | "propose_document_removal" | "propose_document_retrieval"
  | "product_doc_page" | "product_docs"
  | "propose_ingestion_settings" | "prepare_ingestion_settings" | "prepare_agent_settings" | "prepare_directive" | "prepare_context_variable" | "propose_workspace_setting" | "propose_privacy_setting" | "propose_time_zone_setting" | "start_crawl"
  | "propose_directive_enablement" | "propose_directive_removal" | "propose_routine"
  | "propose_routine_edit" | "propose_routine_exposure" | "propose_skill_config" | "quality_signals"
  | "replay_eval_case"
  | "recrawl_source" | "reprocess_document" | "retrieval_probe" | "set_recrawl_cadence"
  | "routine_definition" | "run_eval_suite" | "set_triage_state" | "set_conversation_attribute" | "reset_conversation_attribute" | "test_agent_turn" | "turn_trace" | "validate_routine"
  | "workspace_settings" | "workspace_setup_state" | "workspace_triage" | "prepare_routine_structure" | "execute_reviewed_proposal" | "reviewed_proposal_outcome" | "cancel_reviewed_proposal"
  | "agent_publication_state" | "prepare_agent_publication" | "agent_publication_candidate" | "agent_publication_candidate_change"
  | "retrieval_settings" | "prepare_retrieval_settings"
  | "proposal_detail"
  | "prepare_document_import" | "prepare_document_removal" | "prepare_document_reprocess"
  | "test_chat_sessions" | "test_chat_transcript" | "test_chat_turn_trace" | "send_test_chat_message"
  | "email_channel_configuration" | "email_channel_events" | "email_conversation_facts" | "held_replies"
  | "add_brief_source" | "record_brief_answer" | "show_onboarding_card" | "propose_job_description";

const rayOnly = (reason: string) => ({ rayOnly: { reason } }) as const;

/**
 * Catalog-owned declarations keep descriptor factories focused on their model
 * shape and owner ports. The complete production assembly applies this map and
 * governance rejects any descriptor omitted from it.
 */
export const copilotCapabilityProvenance: Readonly<Record<ProductionDescriptorName, CopilotCapabilityProvenance>> = {
  add_brief_source: { backingOperationIds: ["addOnboardingSource"] },
  record_brief_answer: { backingOperationIds: ["recordOnboardingAnswer"] },
  propose_job_description: rayOnly("Ray stores the job description the brief drafts as one proposal for the operator to sign; the brief, not Ray, decides what it holds, and applying it signs the brief through the proposal apply route."),
  show_onboarding_card: rayOnly("Ray asks the brief's interview plan for a card the onboarding thread may show next and creates the card row the reply carries; the plan, not Ray, decides which cards exist."),
  agent_configuration: { backingOperationIds: ["listAgents", "getAgent", "listAgentDirectives"], applicationPrimitiveIds: ["agents.configuration.read"] },
  agent_skills: { backingOperationIds: ["listAgentSkills", "listAgentSkillCapabilities"], applicationPrimitiveIds: ["agents.configuration.read"] },
  operator_notice_destinations: { backingOperationIds: ["listOperatorNoticeDestinations"] },
  list_notification_deliveries: { backingOperationIds: ["listNotificationDeliveries"] },
  send_test_notice: { backingOperationIds: ["sendOperatorNoticeTest"] },
  list_event_subscriptions: { backingOperationIds: ["listEventSubscriptions", "getEventSubscription"] },
  agent_publication_state: { backingOperationIds: ["getAgentRevisionState"], applicationPrimitiveIds: ["agents.revision.publish"] },
  prepare_agent_publication: { backingOperationIds: ["createAgentRevisionCandidate"], applicationPrimitiveIds: ["agents.revision.publish", "operatorCopilot.proposal.create"] },
  agent_publication_candidate: { backingOperationIds: ["getAgentRevision"], applicationPrimitiveIds: ["agents.revision.publish"] },
  agent_publication_candidate_change: { backingOperationIds: ["getAgentRevision"], applicationPrimitiveIds: ["agents.revision.publish"] },
  analyze_website: { backingOperationIds: ["analyzeWebsiteForAgentWizard", "streamAgentWizardWebsiteAnalysis"], applicationPrimitiveIds: ["agentWizard.analysis.probe"] },
  audience_topics: { backingOperationIds: ["getAudiencePulse", "getAudiencePulseRefreshStatus"] },
  context_variables: { backingOperationIds: ["listContextVariables", "listAgentContextVariables"], applicationPrimitiveIds: ["agents.configuration.read"] },
  conversation_history_search: { backingOperationIds: ["listHistory", "listChatHistory", "listHistorySearches", "getHistorySearch"] },
  conversation_transcript: { backingOperationIds: ["getHistoryConversation", "tailHistoryConversation", "getLegacyHistoryConversation"], applicationPrimitiveIds: ["chat.conversation.identity.read"] },
  create_eval_case_from_turn: { backingOperationIds: ["getOrCreateEvalCaseBySourceMessage"], applicationPrimitiveIds: ["eval.case.capture"] },
  draft_reply: { applicationPrimitiveIds: ["chat.reply-draft.probe"], ...rayOnly("Ray bounds an ephemeral draft run, spends the operator budget for it, and keeps the result on the drafting side of the send boundary.") },
  document_search: { backingOperationIds: ["searchDocuments", "getDocument"], applicationPrimitiveIds: ["documents.source-status.read"] },
  document_status: { backingOperationIds: ["listDocuments", "listDocumentSources", "listDocumentsBySource"], applicationPrimitiveIds: ["documents.status.read", "documents.source-status.read"] },
  list_documents: { applicationPrimitiveIds: ["documents.inventory.read"] },
  document_chunks: { applicationPrimitiveIds: ["documents.chunks.read"] },
  email_channel_configuration: { backingOperationIds: ["getEmailChannel", "getEmailMailbox"] },
  email_channel_events: { backingOperationIds: ["listEmailMailboxEvents", "listEmailChannelEvents"] },
  email_conversation_facts: { backingOperationIds: ["getConversationEmailFacts"] },
  held_replies: { backingOperationIds: ["listHeldReplies", "getCurrentHeldReply"] },
  eval_results: { backingOperationIds: ["listEvalCases"] },
  needs_attention: { applicationPrimitiveIds: ["operatorCopilot.needs-attention"], ...rayOnly("Ray composes the authorized escalation sources into one operator working list carrying the handles its follow-up acts consume.") },
  product_docs: { applicationPrimitiveIds: ["productDocs.corpus.read"] },
  product_doc_page: { applicationPrimitiveIds: ["productDocs.corpus.read"] },
  // Coverage-map exclusion (spec 1150 F10): propose_agent's card and apply carry no exact
  // greeting content. Creation-from-website drafts an agent from `copilotAgentChangeSchema`
  // (contracts/agentAuthoring.ts), which the wizard's own creation contract also does not accept
  // for exact content; authoring exact greeting content on an already-created agent's draft is
  // propose_greeting, the same split propose_agent already draws for the chunking strategy.
  propose_agent: { backingOperationIds: ["createAgentFromWizard"], applicationPrimitiveIds: ["agentWizard.agent.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray persists an operator-reviewable draft before the agent wizard creates an agent and queues its website.") },
  propose_agent_setting: { backingOperationIds: ["updateAgent"], applicationPrimitiveIds: ["agents.setting.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray persists an operator-reviewable draft before the agent service receives a setting mutation.") },
  propose_context_variable: { backingOperationIds: ["createContextVariable", "updateContextVariable", "upsertAgentContextVariable"], applicationPrimitiveIds: ["contextVariables.definition.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray persists an operator-reviewable draft before the context-variable service applies a definition or enablement mutation.") },
  propose_directive: { backingOperationIds: ["createAgentDirective", "updateAgentDirective"], applicationPrimitiveIds: ["agents.directive.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray presents directive coaching as a pending, operator-confirmed proposal.") },
  propose_directive_enablement: { backingOperationIds: ["updateAgentDirective"], applicationPrimitiveIds: ["agents.directive.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray presents a reversible directive enablement change as a pending, operator-confirmed proposal.") },
  propose_directive_removal: { backingOperationIds: ["deleteAgentDirective"], applicationPrimitiveIds: ["agents.directive.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray presents directive removal as a pending, operator-confirmed proposal, the same as any other directive change.") },
  propose_document: { backingOperationIds: ["createDocument"], applicationPrimitiveIds: ["documents.authoring.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray drafts a knowledge document as an operator-reviewable proposal rather than writing one into the workspace.") },
  // Backed by the same public route the dashboard's greeting editor writes through
  // (updateAgentGreetingDraft), so this is a one-to-one operation like propose_agent_setting
  // rather than a Ray-only capability; permission parity is enforced against that operation's
  // own HTTP requirement in operationPermissionRequirements.ts.
  propose_greeting: { backingOperationIds: ["updateAgentGreetingDraft"] },
  propose_document_removal: { backingOperationIds: ["deleteDocument"], applicationPrimitiveIds: ["documents.deletion.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray presents permanent document removal as a pending, operator-confirmed proposal, the same as any other document change.") },
  propose_document_retrieval: { backingOperationIds: ["updateDocumentRetrieval"], applicationPrimitiveIds: ["documents.authoring.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray persists an operator-reviewable draft before the document service receives a retrieval-eligibility or metadata change.") },
  propose_ingestion_settings: { backingOperationIds: ["updateIngestionSettings"], applicationPrimitiveIds: ["settings.ingestion.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray persists an operator-reviewable draft before the ingestion settings service receives a chunking or enrichment change.") },
  prepare_ingestion_settings: { backingOperationIds: ["updateIngestionSettings"], applicationPrimitiveIds: ["settings.ingestion.propose", "operatorCopilot.proposal.create"], ...rayOnly("The trusted MCP client prepares a digest-bound settings receipt; it is not a Ray turn capability.") },
  prepare_agent_settings: { backingOperationIds: ["updateAgent"], applicationPrimitiveIds: ["agents.setting.propose", "operatorCopilot.proposal.create"], ...rayOnly("The trusted MCP client prepares a digest-bound multi-field agent-settings receipt; it is not a Ray turn capability.") },
  prepare_directive: { backingOperationIds: ["createAgentDirective", "updateAgentDirective", "deleteAgentDirective"], applicationPrimitiveIds: ["agents.directive.propose", "operatorCopilot.proposal.create"], ...rayOnly("The trusted MCP client prepares a digest-bound directive receipt; it is not a Ray turn capability.") },
  prepare_context_variable: { backingOperationIds: ["createContextVariable", "updateContextVariable", "upsertAgentContextVariable"], applicationPrimitiveIds: ["contextVariables.definition.propose", "operatorCopilot.proposal.create"], ...rayOnly("The trusted MCP client prepares a digest-bound context-variable receipt; Ray in the dashboard drafts the same change with propose_context_variable.") },
  propose_workspace_setting: { backingOperationIds: ["updatePlatformSettings"], applicationPrimitiveIds: ["settings.workspace.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray persists an operator-reviewable draft before the platform settings service receives an assistant or channel change, and marks the draft when applying it would change who can reach the agent.") },
  propose_privacy_setting: { backingOperationIds: ["updatePrivacySettings"], applicationPrimitiveIds: ["privacy.settings.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray persists an operator-reviewable draft before the privacy settings receive a retention window, and states on the card when applying it lets the retention sweep erase conversations sooner.") },
  propose_time_zone_setting: { backingOperationIds: ["updateTimeZoneSettings"], applicationPrimitiveIds: ["settings.timeZone.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray persists an operator-reviewable draft before the time zone settings receive a zone, checked against the runtime's IANA zone data and the stored zone it replaces.") },
  start_crawl: { backingOperationIds: ["crawlWebsiteDocuments"], applicationPrimitiveIds: ["websiteCrawler.crawl.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray presents a website crawl as a pending, operator-confirmed proposal, because starting one fetches an external site and spends crawl budget.") },
  propose_routine: { backingOperationIds: ["createAgentRoutine"], applicationPrimitiveIds: ["routines.proposal.prepare", "operatorCopilot.proposal.create"], ...rayOnly("Ray drafts routine evidence and review state; authority over what an agent serves remains with the agent revision service.") },
  propose_routine_edit: { backingOperationIds: ["updateAgentRoutine"], applicationPrimitiveIds: ["routines.proposal.prepare", "operatorCopilot.proposal.create"], ...rayOnly("Ray-specific stale-draft guards protect a proposal without expanding routine mutation authority.") },
  propose_routine_exposure: { backingOperationIds: ["updateAgentRoutine"], applicationPrimitiveIds: ["routines.proposal.prepare", "operatorCopilot.proposal.create"], ...rayOnly("Ray drafts a routine's tool exposure as an operator-reviewable edit; the revision gate, not Ray, decides whether the tool name may go live.") },
  prepare_routine_structure: { backingOperationIds: ["updateAgentRoutine"], applicationPrimitiveIds: ["routines.proposal.prepare", "routines.validation", "operatorCopilot.proposal.create"] },
  execute_reviewed_proposal: { applicationPrimitiveIds: ["operatorCopilot.proposal.create"], targetAwareAuthorization: true, ...rayOnly("The trusted MCP client invokes this digest-bound, one-time execution receipt after conversational confirmation; it is not a Ray turn capability.") },
  reviewed_proposal_outcome: { applicationPrimitiveIds: ["operatorCopilot.proposal.create"], targetAwareAuthorization: true, ...rayOnly("A grant-and-client-bound read reconciles one immutable reviewed operation without becoming authority to execute it.") },
  cancel_reviewed_proposal: { applicationPrimitiveIds: ["operatorCopilot.proposal.create"], targetAwareAuthorization: true, ...rayOnly("A still-authorized, grant-and-client-bound MCP caller can cancel its pending reviewed operation.") },
  propose_skill_config: { backingOperationIds: ["createAgentSkill", "updateAgentSkill"], applicationPrimitiveIds: ["agentSkills.config.propose", "operatorCopilot.proposal.create"], ...rayOnly("Ray persists an operator-reviewable draft before the agent skill service receives a configuration mutation.") },
  quality_signals: { backingOperationIds: ["listLowQualityTurns", "getQualityStats"] },
  replay_eval_case: { backingOperationIds: ["createEvalRun"], applicationPrimitiveIds: ["eval.case.replay"], ...rayOnly("Ray replays a selected case and carries bounded proposal evidence rather than exposing a general eval-run surface.") },
  recrawl_source: { backingOperationIds: ["recrawlDocumentSource"], applicationPrimitiveIds: ["documents.source-recrawl.act"] },
  set_recrawl_cadence: { backingOperationIds: ["setDocumentSourceRecrawlCadence"], applicationPrimitiveIds: ["websiteCrawler.recrawl-cadence.act"] },
  reprocess_document: { backingOperationIds: ["reprocessDocument", "reprocessDocumentSource"], applicationPrimitiveIds: ["documents.reprocess.act", "documents.source-reprocess.act"] },
  retrieval_probe: { backingOperationIds: ["searchRetrievalEvidence"], applicationPrimitiveIds: ["retrieval.evidence.probe"] },
  retrieval_settings: { backingOperationIds: ["getSettingsRetrievalDefaults", "listAgentSkills"], applicationPrimitiveIds: ["agents.configuration.read"] },
  prepare_retrieval_settings: { backingOperationIds: ["updateAgentSkill"], applicationPrimitiveIds: ["agentSkills.config.propose", "operatorCopilot.proposal.create"] },
  proposal_detail: { backingOperationIds: ["getCopilotProposal"], applicationPrimitiveIds: ["operatorCopilot.proposal.create"], targetAwareAuthorization: true },
  prepare_document_import: { applicationPrimitiveIds: ["documents.reviewed-operation", "operatorCopilot.proposal.create"], ...rayOnly("The MCP review carries bounded import identities and hashes; documents owns import planning and ingestion.") },
  prepare_document_removal: { applicationPrimitiveIds: ["documents.reviewed-operation", "operatorCopilot.proposal.create"], ...rayOnly("The MCP review carries exact CAS-fenced document identities; documents owns resolution and deletion.") },
  prepare_document_reprocess: { applicationPrimitiveIds: ["documents.reviewed-operation", "operatorCopilot.proposal.create"], ...rayOnly("The MCP review carries a bounded selector and owner-computed queue counts; documents owns requeueing.") },
  routine_definition: { backingOperationIds: ["listAgentRoutines", "getAgentRoutine"], applicationPrimitiveIds: ["routines.definition.read"] },
  run_eval_suite: { backingOperationIds: ["runEvalCases"], applicationPrimitiveIds: ["eval.suite.run"] },
  set_triage_state: { backingOperationIds: ["setQualityTurnTriage"] },
  set_conversation_attribute: { backingOperationIds: ["setHistoryConversationAttribute"] },
  reset_conversation_attribute: { backingOperationIds: ["resetHistoryConversationAttribute"] },
  test_chat_sessions: { backingOperationIds: ["listAgentTestExecutions", "getAgentTestExecution"] },
  test_chat_transcript: { backingOperationIds: ["getAgentTestExecution"] },
  test_chat_turn_trace: { backingOperationIds: ["getAgentTestExecution"] },
  // The dashboard's Test Chat send, end to end: a candidate of the saved draft when no revision is
  // named, a single-revision start, then the message.
  send_test_chat_message: { backingOperationIds: ["createAgentRevisionCandidate", "startAgentTestExecution", "sendAgentTestExecutionMessage"] },
  test_agent_turn: { backingOperationIds: ["createAssistantChatResponse"], applicationPrimitiveIds: ["operatorCopilot.safe-test.orchestration"], ...rayOnly("Ray adds operator provenance, bounded projection, and proposal evidence to the generic safe-test turn.") },
  turn_trace: { applicationPrimitiveIds: ["chat.conversation.trace.read"] },
  validate_routine: { backingOperationIds: ["validateAgentRoutine"], applicationPrimitiveIds: ["routines.validation"] },
  workspace_settings: { backingOperationIds: ["getPlatformSettings", "getSettingsRetrievalDefaults", "getIngestionSettings", "getEmbeddingCoverage", "getGeneralSettings", "getWorkspaceLlmModels", "getPrivacySettings", "getTimeZoneSettings"], applicationPrimitiveIds: ["settings.workspace.read", "embedding.coverage.read", "privacy.settings.read"] },
  workspace_setup_state: { backingOperationIds: ["getWorkspaceSetupState"], applicationPrimitiveIds: ["settings.workspace.read"] },
  workspace_triage: { applicationPrimitiveIds: ["operatorCopilot.workspace-triage"], ...rayOnly("Ray composes authorized source summaries into a ranked operator triage projection.") },
};

export const attachCopilotCapabilityProvenance = (
  descriptors: ReadonlyArray<CopilotToolDescriptor>,
): ReadonlyArray<CopilotToolDescriptor> => descriptors.map((descriptor) => ({
  ...descriptor,
  capabilityProvenance: copilotCapabilityProvenance[descriptor.name as ProductionDescriptorName],
}));

/**
 * The registry is reviewed coverage, so it must be a bijection with the assembled catalog:
 * missing entries leave a descriptor ungoverned and stale entries turn a removed capability into
 * false coverage. Keep this separate from per-descriptor validation so focused fixture tests can
 * validate individual declarations without pretending to assemble production.
 */
export const assertCopilotCapabilityProvenanceRegistry = (
  descriptors: ReadonlyArray<CopilotToolDescriptor>,
  provenance: Readonly<Record<string, CopilotCapabilityProvenance>> = copilotCapabilityProvenance,
): void => {
  const descriptorNames = new Set(descriptors.map((descriptor) => descriptor.name));
  const provenanceNames = new Set(Object.keys(provenance));
  const missing = [...descriptorNames].filter((name) => !provenanceNames.has(name));
  if (missing.length > 0) throw new Error(`Missing copilot capability provenance: ${missing.sort().join(", ")}`);
  const stale = [...provenanceNames].filter((name) => !descriptorNames.has(name));
  if (stale.length > 0) throw new Error(`Stale copilot capability provenance: ${stale.sort().join(", ")}`);
};

/**
 * The identities a descriptor may cite. Contributed catalog tools declare their own operation and
 * primitive identities (see `contribution.ts`), so these are assembled per
 * application rather than read from the first-party registries directly.
 */
interface CopilotCapabilityIdentityRegistries {
  readonly publicOperationIds: ReadonlySet<string>;
  readonly operationPermissions?: Readonly<Record<string, readonly string[]>>;
  readonly ownerExportedPrimitiveIds?: ReadonlySet<string>;
  /** Defaults to the first-party registry; an application widens it with contributed primitives. */
  readonly applicationPrimitiveIds?: ReadonlySet<string>;
}

export const assertCopilotCapabilityProvenance = (
  descriptors: ReadonlyArray<CopilotToolDescriptor>,
  registries: CopilotCapabilityIdentityRegistries,
): void => {
  const publicOperationIds = registries.publicOperationIds;
  const operationPermissions = registries.operationPermissions ?? {};
  const ownerExportedPrimitiveIds = registries.ownerExportedPrimitiveIds ?? new Set<string>();
  const applicationPrimitiveIds = registries.applicationPrimitiveIds
    ?? new Set(Object.keys(copilotApplicationPrimitiveRegistry));
  const seen = new Set<string>();
  for (const descriptor of descriptors) {
    if (seen.has(descriptor.name)) throw new Error(`Duplicate copilot descriptor: ${descriptor.name}`);
    seen.add(descriptor.name);
    const provenance = descriptor.capabilityProvenance;
    if (!provenance) throw new Error(`Missing capability provenance for copilot descriptor: ${descriptor.name}`);
    const operationIds = provenance.backingOperationIds ?? [];
    const primitiveIds = provenance.applicationPrimitiveIds ?? [];
    const reason = provenance.rayOnly?.reason.trim();
    if (provenance.rayOnly && !reason) throw new Error(`Copilot descriptor ${descriptor.name} has an empty Ray-only reason`);
    if (operationIds.length === 0 && primitiveIds.length === 0 && !reason) throw new Error(`Copilot descriptor ${descriptor.name} has no backing identity or Ray-only reason`);
    if (new Set(operationIds).size !== operationIds.length || new Set(primitiveIds).size !== primitiveIds.length) throw new Error(`Copilot descriptor ${descriptor.name} declares duplicate capability identities`);
    for (const operationId of operationIds) if (!publicOperationIds.has(operationId)) throw new Error(`Unknown public operation identity: ${operationId}`);
    // Supplementary owner primitives and Ray-only safety may explain composition, but never
    // weaken a descriptor's ordinary authorization when it represents one public operation.
    if (provenance.targetAwareAuthorization && descriptor.requiredPermissions.length !== 0) {
      throw new Error(`Copilot descriptor ${descriptor.name} declares target-aware authorization with static permissions`);
    }
    // The reverse must hold too: leaving requiredPermissions empty without declaring
    // targetAwareAuthorization would list a descriptor to, and let it be invoked by, every caller
    // with catalog access, on the strength of no static gate and no declared per-invocation one.
    if (descriptor.requiredPermissions.length === 0 && !provenance.targetAwareAuthorization) {
      throw new Error(`Copilot descriptor ${descriptor.name} has no required permissions and no target-aware authorization`);
    }
    if (operationIds.length === 1 && !provenance.targetAwareAuthorization) {
      const requiredByOperation = operationPermissions[operationIds[0]];
      if (!requiredByOperation) throw new Error(`Missing HTTP permission requirement for one-to-one operation: ${operationIds[0]}`);
      if (!requiredByOperation.every((permission) => descriptor.requiredPermissions.includes(permission as never))) {
        throw new Error(`Copilot descriptor ${descriptor.name} weakens permission parity for ${operationIds[0]}`);
      }
    }
    for (const primitiveId of primitiveIds) {
      if (!applicationPrimitiveIds.has(primitiveId)) throw new Error(`Unknown application primitive identity: ${primitiveId}`);
      if (!copilotRayOwnedPrimitiveIds.includes(primitiveId as never) && !ownerExportedPrimitiveIds.has(primitiveId)) {
        throw new Error(`Application primitive is not exported by its owning module: ${primitiveId}`);
      }
    }
  }
};
