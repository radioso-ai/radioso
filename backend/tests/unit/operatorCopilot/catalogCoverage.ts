import { neverListExclusion, type CopilotNeverListEntry } from "../../../src/modules/operatorCopilot/neverList.js";

interface CatalogCoverageExclusion {
  readonly disposition: "deferred" | "permanent";
  readonly reason: string;
  readonly neverListEntry?: CopilotNeverListEntry;
}

type CatalogCoverageEntry = string | CatalogCoverageExclusion;

const deferred = (reason: string): CatalogCoverageExclusion => ({ disposition: "deferred", reason });
const permanent = (reason: string): CatalogCoverageExclusion => ({ disposition: "permanent", reason });
const coverage = (operationIds: ReadonlyArray<string>, entry: CatalogCoverageExclusion): Record<string, CatalogCoverageExclusion> =>
  Object.fromEntries(operationIds.map((operationId) => [operationId, entry]));

const catalogToolCoverage = {
  listAgents: "agent_configuration",
  getAgent: "agent_configuration",
  listAgentDirectives: "agent_configuration",
  listAgentRoutines: "routine_definition",
  getAgentRoutine: "routine_definition",
  getHistoryConversation: "conversation_transcript",
  tailHistoryConversation: "conversation_transcript",
  getLegacyHistoryConversation: "conversation_transcript",
  listHistory: "conversation_history_search",
  listChatHistory: "conversation_history_search",
  listHistorySearches: "conversation_history_search",
  getHistorySearch: "conversation_history_search",
  searchDocuments: "document_search",
  getDocument: "document_search",
  listDocuments: "list_documents",
  listDocumentSources: "document_status",
  listDocumentsBySource: "document_status",
  listDocumentChunks: "document_chunks",
  getDocumentChunk: "document_chunks",
  recrawlDocumentSource: "recrawl_source",
  setDocumentSourceRecrawlCadence: "set_recrawl_cadence",
  reprocessDocumentSource: "reprocess_document",
  reprocessDocument: "reprocess_document",
  createDocument: "propose_document",
  updateDocumentRetrieval: "propose_document_retrieval",
  deleteDocument: "propose_document_removal",
  listAgentSkills: "agent_skills",
  listOperatorNoticeDestinations: "operator_notice_destinations",
  listNotificationDeliveries: "list_notification_deliveries",
  sendOperatorNoticeTest: "send_test_notice",
  listAgentSkillCapabilities: "agent_skills",
  listMcpConnections: "agent_skills",
  getMcpConnection: "agent_skills",
  listApiConnections: "agent_skills",
  getApiConnection: "agent_skills",
  listExternalSkills: "agent_skills",
  getExternalSkill: "agent_skills",
  getEvalCaseBySourceMessage: "eval_results",
  getOrCreateEvalCaseBySourceMessage: "create_eval_case_from_turn",
  runEvalCases: "run_eval_suite",
  listEvalCases: "eval_results",
  listLowQualityTurns: "quality_signals",
  getQualityStats: "quality_signals",
  setQualityTurnTriage: "set_triage_state",
  setHistoryConversationAttribute: "set_conversation_attribute",
  resetHistoryConversationAttribute: "reset_conversation_attribute",
  getAudiencePulse: "audience_topics",
  getAudiencePulseRefreshStatus: "audience_topics",
  getPlatformSettings: "workspace_settings",
  updatePlatformSettings: "propose_workspace_setting",
  getPrivacySettings: "workspace_settings",
  updatePrivacySettings: "propose_privacy_setting",
  getTimeZoneSettings: "workspace_settings",
  updateTimeZoneSettings: "propose_time_zone_setting",
  getSettingsRetrievalDefaults: "workspace_settings",
  getIngestionSettings: "workspace_settings",
  getEmbeddingCoverage: "workspace_settings",
  getGeneralSettings: "workspace_settings",
  listWorkspaceProviderCredentials: "workspace_settings",
  getWorkspaceLlmModels: "workspace_settings",
  getWorkspaceSetupState: "workspace_setup_state",
  createAssistantChatResponse: "test_agent_turn",
  searchRetrievalEvidence: "retrieval_probe",
  updateIngestionSettings: "propose_ingestion_settings",
  crawlWebsiteDocuments: "start_crawl",
  getEmailChannel: "email_channel_configuration",
  getEmailMailbox: "email_channel_configuration",
  listEmailMailboxEvents: "email_channel_events",
  listEmailChannelEvents: "email_channel_events",
  getConversationEmailFacts: "email_conversation_facts",
  listDeliveryFailures: "needs_attention",
  listHeldReplies: "held_replies",
  getCurrentHeldReply: "held_replies",
} as const;

const routineStructuralEditing = deferred(
  "Deferred: Ray edits routines by stable id, which cannot add or remove a step, so deleting a routine and reworking its graph stay in the routine editor.",
);
const wave2BehaviorAuthoring = deferred("Deferred to Wave 2 behavior authoring: Ray will create operator-confirmed proposals, not edit live behavior directly.");
const agentRevisionLifecycle = deferred(
  "Deferred: agent revision state, candidate materialization, revision detail, and publication are dashboard lifecycle operations. Ray's current descriptors can propose scoped authoring changes, but they do not select immutable candidates, run candidate-pinned tests/evals, or publish a revision with the required concurrency and idempotency controls.",
);
const draftGreetingRead = deferred(
  "Deferred: reading the draft greeting back feeds the dashboard's greeting editor. Ray's greeting proposal card shows only the proposed wording, and showing the wording it replaces needs the greeting adapter to adopt this read.",
);
const revisionTestingAndEval = deferred(
  "Deferred: retrying or retaining a Test Chat side, capturing Test Chat evidence, and frozen revision-eval runs require comparison handling, sample-value validation, retry identity, and evidence handling that current Copilot descriptors do not expose.",
);
const wave3KnowledgeBase = deferred("Deferred to Wave 3 knowledge base work: document source and crawl changes need their own bounded proposal flows.");
// Ray reads documents as search snippets and paged chunks, both derived and partial. This
// operation replaces a document's whole body, so a proposal for it would apply text Ray never
// read in full under a card that says "update". Editing a document body stays with the operator;
// propose_document_retrieval covers the retrieval-facing change Ray can actually justify.
const documentBodyIsOperatorAuthored = permanent(
  "Replacing a document's body is operator-authored: Ray only ever sees snippets and chunks of a document, so it cannot propose a faithful replacement for one.",
);
// Cancelling a pending embedding-model switch is a safe de-escalation rather than a boundary: it
// stops a transition an operator started. It waits on a de-escalation act with its own guards,
// not on the never-list entry that governs starting one.
const pendingEmbeddingSwitchCancel = deferred(
  "Deferred: cancelling a pending embedding-model switch stops a transition an operator started, and needs its own de-escalation act rather than a proposal card.",
);
// The grounded-answer endpoint spends a generation to produce what `test_agent_turn` already
// produces with the agent's own behaviour attached, so exposing it would give Ray two ways to ask
// the same question and one of them would answer as nobody in particular.
const groundedAnswerDuplicatesTurnProbe = deferred(
  "Deferred: createRetrievalAnswer costs a generation and duplicates test_agent_turn, so it waits on a reason to exist alongside it.",
);
const audiencePulseMaintenance = deferred(
  "Deferred: refreshing the audience pulse and resolving its evidence anchors are analytics maintenance acts that need their own cost and freshness guards.",
);
// Dismissing a topic and recording a drafted document are the dashboard's own bookkeeping for the
// Pulse content queue: they change no count and steer no agent behaviour Ray tunes. The deferred
// backlog is ratcheted, and nothing here waits on a missing guard, so the exclusion is permanent.
const audiencePulseQueueBookkeeping = permanent(
  "Permanent exclusion: operator UI bookkeeping for the Pulse queue. \"Not for us\" is the operator's own call on their audience, and a draft link is recorded by the dashboard after it creates a document; neither changes a count or the agent's behaviour.",
);
// Sharing a report publishes it outside the workspace. The disclosure is the operator's own call,
// and the link's secret is shown once to its creator, so it must never pass through a transcript.
const audiencePulseSharePublishing = permanent(
  "Permanent exclusion: publishing a Pulse report outside the workspace is the operator's own disclosure decision, and the link's secret is shown once to its creator, so it must never pass through a Ray transcript; Ray reads the same figures through audience_topics.",
);
// Paging a topic's questions is how the dashboard drills into a topic Ray already reads whole, and
// each question is one more conversation Ray reads through its own transcript and search tools.
const audiencePulseTopicDrillDown = permanent(
  "Permanent exclusion: a dashboard drill-down behind a report topic. Ray reads the topics, their counts and examples through audience_topics, and any one conversation through conversation_history_search and conversation_transcript; paging a topic's visitor questions gives it no fact to act on that those leave out.",
);
// Paging a routine's stopped runs is the same drill-down behind a report routine: each run is one
// conversation, which Ray reads through its own transcript and search tools.
const audiencePulseRoutineDrillDown = permanent(
  "Permanent exclusion: a dashboard drill-down behind a report routine. Ray reads each listed routine's runs, outcomes and the steps they stopped at through audience_topics, and any one conversation through conversation_history_search and conversation_transcript; paging the conversations a routine stopped in gives it no fact to act on that those leave out.",
);
// `replay_eval_case` reaches this operation only through a case: it derives the snapshot from one
// and never attaches the run. Replaying a bare snapshot, and replaying one *into* a case's record,
// are still uncovered, so the operation stays on the ratchet rather than reading as done.
const snapshotOnlyReplay = deferred(
  "Deferred: replay_eval_case covers the case-derived, detached replay only. A snapshot-scoped replay tool would cover the rest.",
);
const workspaceLifecycle = permanent(
  "Permanent exclusion: creating or renaming a workspace changes the container Ray operates inside, not the behaviour it tunes within one.",
);
const organizationLifecycle = permanent(
  "Permanent exclusion: renaming the organization changes the account-level container every workspace sits inside, not the behaviour Ray tunes within one workspace.",
);
const organizationDeleteIsDestructive = permanent(
  "Permanent exclusion: deleting the organization is irreversible and removes every workspace it owns, the same destructive-deletion boundary workspace_delete and agent_delete set at the workspace and agent level.",
);
// No Ray reader exposes a past contact request's own record — its delivery status, attempt
// count, or final error — only the conversation it came from (conversation_transcript). A
// request-history reader is a plausible future tool, not a boundary Ray must never cross.
const contactRequestHistory = deferred(
  "Deferred: contact request history (who asked to be contacted, their message, and delivery status) has no Ray reader yet. conversation_transcript reads the conversation a request came from, but not the request record itself.",
);
const dashboardWorkspaceResolution = permanent(
  "Permanent exclusion: this is the dashboard resolving which workspace a URL points at, which Ray is handed already resolved.",
);
const workspaceSetupStateWrite = permanent(
  "Permanent exclusion: purpose, dismissal, receipt acknowledgement, and skips are the operator's own setup choices, not configuration Ray may make on their behalf.",
);
const brandAssetIsOperatorSupplied = permanent(
  "Permanent exclusion: the assistant logo is a binary brand asset the operator supplies and approves by looking at it, so Ray can neither produce the bytes nor judge the result.",
);
const interactiveOauthAuthorization = permanent(
  "Permanent exclusion: this starts an interactive OAuth consent flow a person completes elsewhere, so Ray can only ever leave a half-authorized connection behind.",
);
const installationCredentialTeardown = permanent(
  "Permanent exclusion: this deletes the stored installation credential, and only the interactive install Ray may not start can replace it.",
);
const accountWideUsageAnalytics = deferred(
  "Deferred: these report usage for the whole account, and Ray answers for one workspace. The endpoints take a workspaceId filter, so a workspace-scoped usage reader is the shape that would cover them.",
);
// PUT /settings takes these fields grouped under `assistant`/`channels`; PUT /settings/general
// takes the same fields flat.
const duplicateSettingsWritePath = permanent(
  "Permanent exclusion: this writes flat the same assistant and channel fields updatePlatformSettings writes grouped, through the same service. propose_workspace_setting applies through that one path, and exposing the second shape would let two cards mean the same change while each one's version check saw only its own draft.",
);
const historyTextSearch = deferred(
  "queryHistory is the merged history list with a text search over conversation titles and first visitor messages, carried in a request body so the search stays out of request logs. conversation_history_search lists recent conversations by limit alone; nobody has reviewed whether Ray should search conversations by a visitor's words.",
);
const workspaceModelSelection = deferred(
  "Deferred to its own proposal shape: chat, rewrite, and rerank preferences are per-capability rows rather than the one assistant-and-channel surface propose_workspace_setting replaces, and a model whose provider holds no credential would break every answer, so the draft has to refuse one before an operator can apply it. The embedding-model switch stays behind its own never-list entry.",
);
const workspaceWideReprocess = deferred(
  "Deferred: reprocessing every eligible document is the unbounded sibling of reprocess_document, so it needs a cost guard before Ray can spend it.",
);
const webhookDestinationConfiguration = deferred(
  "Deferred to Wave 5 channel configuration: a webhook destination is where the workspace's events leave it, so its name and URL need a proposal card; the reads land with the tool that proposes them.",
);
const webhookDestinationRemoval = deferred(
  "Deferred: deleting a destination silently stops delivery and recreating one mints a new secret the receiver must be reconfigured with, so removal needs its own proposal shape.",
);
const apiConnectionCredentialWrite = permanent(
  "Permanent exclusion: the body carries the connection's write-only credential, which the operator types into the dashboard and the copilot must never handle; Ray proposes the skills that use a connection, through propose_skill_config, not the connection.",
);
const apiConnectionRemoval = permanent(
  "Permanent exclusion: a deleted connection can only be recreated with its credential, which only the operator can supply, so Ray could neither undo nor redo the removal; it is refused anyway while a skill targets the connection.",
);
const apiConnectionTestRequest = permanent(
  "Permanent exclusion: it sends a real request with the stored credential, and its answer carries the API's raw response body, which can hold a customer's records; the model reads API data only through a skill's declared, typed outputs.",
);
const channelConnectionStatusRead = deferred(
  "Deferred to Wave 5 channel configuration: non-secret connection, installation, and binding status that no family reader covers; these land with the channel tools that act on them.",
);
const slackSelfHostManifest = deferred(
  "Deferred: the manifest is a setup artifact an operator pastes into Slack's own console, so its value is a copyable payload rather than something Ray reasons over.",
);
const emailSkillActivityRead = deferred(
  "Deferred: sanitized email skill activity is delivery evidence for the notify path, so it belongs with a delivery-diagnosis reader rather than with the connection writes.",
);
const emailConnectionConfiguration = deferred(
  "Deferred to Wave 5 channel configuration: a customer email connection is a customer-visible channel, so creating or changing one needs a proposal card.",
);
const emailConnectionRemoval = deferred(
  "Deferred: updateWorkspaceEmailConnection disables a connection, which is the reversible equivalent; deleting one drops the mailbox binding outright and needs its own removal shape.",
);
const emailConnectionHealthProbe = deferred(
  "Deferred: the health check is a probe — no persisted change, real work against the mail server — and it lands with the channel tools rather than ahead of them.",
);
const notifySkillRecipientStatesRead = permanent(
  "Permanent exclusion: the Skills form's per-skill recipient states. Ray reads recipient states for every destination an ending can name through operator_notice_destinations, and reads each notify skill's recipient list through agent_skills.",
);
const notificationConfirmationResendIsOperatorInitiated = permanent(
  "Permanent exclusion: re-sending a recipient confirmation is an owner/admin-initiated external email with a workspace daily cap. Ray reads recipient state through operator_notice_destinations but does not spend that anti-abuse allowance.",
);
const emailChannelConfiguration = deferred(
  "Deferred (FR-047): mailboxes, sending domains, the forwarding setup check and inbound retries decide which customer mail reaches which agent and from which domain it is answered, which is customer-visible routing and needs a proposal card. Ray reads the channel through email_channel_configuration and email_channel_events.",
);
const deliveryDecisionIsAPersons = permanent(
  "Permanent exclusion: acknowledging or resolving a delivery failure is an audited decision about a customer-visible send — resend is the only way a reply goes out twice — so it stays with a person. Ray reads open failures through needs_attention.",
);
const heldReplyDiscardIsAPersons = permanent(
  "Permanent exclusion: discarding a held reply is an audited decision that the customer hears nothing from the agent and the conversation waits for a teammate, so it stays with a person in the Inbox. Ray reads held replies through held_replies.",
);
const erasureIsAPersons = permanent(
  "Permanent exclusion: erasing a conversation or a visitor destroys a data subject's records with no undo, and the audit event that answers their request names the person who decided it, so erasure stays with a person in the dashboard or an automated request pipeline over the API.",
);
const consentWithdrawalIsAPersons = permanent(
  "Permanent exclusion: withdrawing a visitor's consent answers that person's request (Article 7(3)). It erases the values the consent covered and withholds the messages that carried them, with no undo, and the record and its audit event name the teammate who acted on the request, so it stays with a person in the dashboard or an automated request pipeline over the API. Reading the records is part of handling that request, not a model task.",
);
const dataSubjectRequestIsAPersons = permanent(
  "Permanent exclusion: finding, exporting and erasing one person's data answers their access, portability or erasure request. It is a human operator's audited action: a teammate confirms which identities are the person's, and the export hands their personal data to them, never to a model. It runs in the dashboard or an automated request pipeline over the API.",
);
const rawCustomerMail = permanent(
  "Permanent exclusion: raw customer mail and its headers are never model input; Ray reads an email conversation's facts through email_conversation_facts instead.",
);
const slackAnsweringBinding = deferred(
  "Deferred to Wave 5 channel configuration: a binding decides which agent answers in which Slack channel, which is customer-visible routing and needs a proposal card.",
);
const connectorConfiguration = deferred(
  "Deferred to Wave 5 connector configuration: enabling, disabling, or reconfiguring a connector changes what the agent can reach, so each needs a proposal card.",
);
const connectorManualSync = deferred(
  "Deferred: a manual sync is an act — idempotent, re-derived from the connector's own source of truth — and needs the same cost guard the document maintenance acts carry.",
);
// A permanent exclusion is the strongest claim this map makes — it is what a future implementer
// reads to decide whether something may be built at all. These were previously one bucket reasoned
// as "identity, authorization, and secret-bearing administration", which conflated four unrelated
// grounds and twice misfiled a harmless read (see listWorkspaceProviderCredentials, corrected when
// workspace_settings landed). Each ground is now stated separately so a wrong permanent is visible.
const secretBearingRead = permanent("Permanent exclusion: the response carries secret material itself, so it must never enter a model context.");
const identityAdministration = permanent("Permanent exclusion: Ray does not administer identity, accounts, or authorization.");
const accountScope = permanent("Permanent exclusion: this is account-scoped rather than workspace-scoped, and Ray operates on one workspace.");
const recordingsLeftAtVendor = permanent("Permanent exclusion: the organization-wide list of call recordings its deletions left at the voice vendor spans every workspace, deleted ones included, and Ray operates on one workspace; acting on it means deleting in the vendor's own account, which Radioso cannot do once it has given up.");
const endUserSurface = permanent("Permanent exclusion: this is an end-user or inbound integration surface, not an operator-copilot tool.");
const authOrRegistration = permanent("Permanent exclusion: authentication and registration are not an operator-copilot surface.");
const personalProfile = permanent("Permanent exclusion: a profile is the signed-in person's own identity, not workspace configuration; only that person edits their name.");
const visitorVoiceSessionStart = permanent("Permanent exclusion: a visitor's page starts a voice session from the website embed's public session. The operator configures what it opens through the agent's voice block (voice.runtime, which propose_agent_setting covers) and the workspace's vendor key in Settings, which the never-list's provider_credential_writes keeps from Ray. Whether the embed's widget shows Talk is its voiceCallsOffered switch, which only the operator turns on in the dashboard (propose_workspace_setting leaves it off its payload, see workspaceSettingAuthoring.ts); the start itself is gated by voice readiness alone.");
const visitorVoiceVendorConversationReport = permanent("Permanent exclusion: the website embed's page reports the vendor's id for the call it opened, once, from the visitor's public session. It records where the call's recording lives; nothing about it is operator configuration.");
const voiceRuntimeConnectionWrite = permanent("Permanent exclusion: Connect, Disconnect and the voice channel switch (which connects when it turns voice on with no runtime bound) create or delete a vendor agent in the workspace's own voice vendor account and issue or revoke the REST credential that agent carries, an access grant the never-list's access_grants keeps from Ray. The operator uses them on the agent's Voice card and the website widget's calls switch; Ray carries voice.runtime and voice.enabled over as stored in propose_agent_setting and never asks for or invents a vendor agent id.");
const voiceRuntimeConnectionStatus = permanent("Permanent exclusion: the Voice card's dashboard read of whether the runtime is one Radioso maintains; agent_configuration already shows Ray the agent's voice.runtime binding, and only the dashboard acts on the difference.");
const visitorImageUpload = permanent("Permanent exclusion: a visitor's page, or an API caller, uploads an image for its own next message, owned by its public session or credential. The operator turns images on with the agent's visitorImagesEnabled setting, which agent_configuration reads and propose_agent_setting and prepare_agent_settings change; the upload itself is end-user traffic.");
const visitorImageMedia = permanent("Permanent exclusion: the response is the image a visitor sent, binary media a teammate sees in the Inbox with each view audited against them, or the visitor sees in their own thread, not a Ray operation. Ray's conversation_transcript carries each image's reading as the text of the turn it was sent in.");
const testChatImageMedia = permanent("Permanent exclusion: the response is a photo in a Test Chat transcript, binary media the operator sees in Test Chat, not a Ray operation. Ray reads each photo's reading in test_chat_transcript, as the text of the turn it was sent in; send_test_chat_message sends text, since Ray uploads no photo.");
const testChatVoiceSessionStart = permanent("Permanent exclusion: Test Chat's Talk opens a call in the operator's browser, with their microphone, on the workspace's vendor account, and hands that page the vendor's signed URL, a bearer credential. Ray speaks no audio and holds no microphone. Ray already tests the draft through send_test_chat_message, and test_chat_transcript reads the call's turns, which the test records like typed ones.");
const voiceRecordingAudio = permanent("Permanent exclusion: the response is the call's audio, binary media a teammate listens to in the Inbox with each play audited against them, not a Ray operation. Ray's conversation_transcript says whether a voice conversation has a recording (recordingAvailable), and the transcript carries what was said.");
const agentDiscoveryDocument = permanent("Permanent exclusion: the public discovery documents are read by a visiting agent, not by an operator. They render what the operator already controls through the agent's card and walk-in settings, which `propose_agent_setting` covers.");
const copilotUiOnly = permanent("Permanent exclusion: this endpoint is the operator copilot UI/control surface, not a tool Ray may call.");
const ambientOperatorRuntime = permanent("Permanent exclusion: this is ambient operator-dashboard runtime transport, not an action Ray may call.");
const automationEventFeed = permanent("Permanent exclusion: the workspace event log is a feed automations poll by cursor. Ray reads the same facts where they live: conversation_transcript and conversation_history_search for conversations, contact requests, handoffs and routine endings, pending decisions through needs_attention, and a document's processing outcome through document_status and list_documents.");
// An event subscription is created by the automation client that receives it (a Zapier REST hook,
// an n8n trigger node): the create response is the only time the signing secret exists in plain
// text, and the client verifies every push with it. Ray creating one would put the secret in a
// model context and hand nobody a receiver that can use it.
const eventSubscriptionSecretGoesToItsClient = permanent(
  "Permanent exclusion: creating an event subscription answers with its signing secret once, and the automation client that created it is the one that verifies every push with that secret. Ray would hold a secret no receiver has.",
);
const eventSubscriptionRemoval = deferred(
  "Deferred: deleting an event subscription silently stops an automation its client believes is live, and only the client can subscribe again, so removal needs its own proposal shape. Operators delete one in Settings → API access; list_event_subscriptions reads them.",
);
// A context variable *value* is data written for one session, customer, agent, or workspace scope
// at runtime (by a resolver skill, a pushed API call, or the browser SDK) — it is what a visitor's
// conversation carries, not a setting an operator tunes. propose_context_variable covers the
// variable's definition and an agent's enablement of it; the values themselves stay off Ray's
// catalog on the same ground conversation content does.
const visitorScopedRuntimeData = permanent("Permanent exclusion: this reads or writes a context variable's per-scope runtime value, not agent configuration Ray authors.");
const liveEvalEffects = permanent("Permanent exclusion: Ray may replay and evaluate a case, but never enables the live external effects that a replay can invoke.");
// conversation_transcript never sets includeAgentInternalName, so no Ray tool's output ever
// carries a visitorId — there is nothing Ray could pass to this operation. Visitor identity
// (IP, geo, cross-conversation linkage) is also an operator-only triage surface by spec 1277's
// own boundaries, distinct from the conversation content conversation_transcript already reads.
const visitorProfileIsOperatorOnly = permanent(
  "Permanent exclusion: operator triage read for a visitor's own history panel. Ray reads conversations through conversation_transcript and conversation_history_search, and no Ray tool surfaces a visitor id for this operation to take as input.",
);

// A document's detail views are for the operator's eyes: the uploaded file is raw bytes no model
// context reads, and the reading is the same stored text document_chunks already gives Ray, cut
// into the sections the dashboard draws beside the original file.
const documentOriginalBytes = permanent(
  "Permanent exclusion: the response is the uploaded file's raw bytes, which no model context reads. Ray reads a document's text through document_chunks and document_search.",
);
const documentReadingView = permanent(
  "Permanent exclusion: the dashboard's page-by-page view of the stored text an operator compares with the original file. document_chunks already gives Ray the same stored text, chunk by chunk with offsets.",
);

/**
 * Runtime-only inference behavior has no OpenAPI operation for Ray to invoke.
 * Input token caching is selected per provider request and emits bounded operational
 * telemetry, so exposing it as an operator action would neither tune workspace
 * behavior nor produce evidence Ray can safely interpret. Keep this explicit next
 * to the route coverage map instead of inventing a tool for an internal mechanism.
 */
export const internalRuntimeCoverageExclusions = {
  providerInputTokenCaching: permanent(
    "Permanent exclusion: provider input-token caching is internal request rendering and bounded telemetry, not a workspace operation Ray can read, propose, or apply.",
  ),
  activityCallerKindFilter: permanent(
    "Permanent exclusion: caller kind is a read-only Activity view control. conversation_history_search already reads the underlying conversation data, including caller kind; Ray cannot operate a dashboard filter.",
  ),
  a2aSourceMarker: permanent(
    "Permanent exclusion: the A2A source marker in Activity and Inbox is a read-only label on conversations opened through the A2A endpoint. conversation_history_search already reads the underlying source channel and caller kind, and the walk-in setting that governs A2A access is the one propose_agent_setting already covers for MCP, so there is no new operator setting for a tool to carry.",
  ),
  needsYouQueueFilters: permanent(
    "Permanent exclusion: Needs-you escalation, agent, and channel filters are read-only Inbox view controls. Ray's needs-attention reader already composes the same work queue; it cannot operate a dashboard filter.",
  ),
  // `POST /api/v1/agents/:agentId/voice/:dialect/v1/chat/completions` speaks a vendor-owned OpenAI wire
  // format, not Radioso's API contract, so it has no OpenAPI operation for the catalog map above.
  voiceCompletionsAdapter: deferred(
    "Deferred exclusion: vendor-facing wire adapter; operators configure what it says through the agent's `voice` block, which propose_agent_setting and prepare_agent_settings carry.",
  ),
} as const;

/** Every OpenAPI operation is deliberately reachable through a family reader or explicitly planned/excluded. */
export const catalogCoverage: Record<string, CatalogCoverageEntry> = {
  ...catalogToolCoverage,

  listVisitorConversations: visitorProfileIsOperatorOnly,
  getDocumentOriginal: documentOriginalBytes,
  getDocumentReading: documentReadingView,

  ...coverage([
    "decideOperatorMcpConsentTransaction",
    "getOperatorMcpConsentTransaction",
    "getOperatorMcpGrant",
    "getOperatorMcpSetup",
    "listOperatorMcpGrants",
    "revokeOperatorMcpGrant",
  ], neverListExclusion("machine_access")),

  streamWorkspaceEvents: ambientOperatorRuntime,
  listWorkspaceEvents: automationEventFeed,
  listEventSubscriptions: "list_event_subscriptions",
  getEventSubscription: "list_event_subscriptions",
  ...coverage(["createEventSubscription"], eventSubscriptionSecretGoesToItsClient),
  ...coverage(["deleteEventSubscription"], eventSubscriptionRemoval),

  ...coverage([
    "getHealth",
    "createPublicChatSession",
    "getRegistrationAvailability",
    "registerAccount",
    "loginAccount",
    "requestPasswordReset",
    "confirmPasswordReset",
    "verifyEmail",
    "resendEmailVerification",
    "exchangePendingRegistrationSession",
    "getAccountInvitation",
    "acceptAccountInvitation",
    "acceptAccountInvitationAsCurrentUser",
    "getCurrentSession",
    "logoutAccount",
  ], authOrRegistration),
  ...coverage([
    "getUserProfile",
    "updateUserProfile",
  ], personalProfile),
  ...coverage([
    "getAgentCard",
    "getAgentMcpServerCard",
    "getAgentAiCatalog",
  ], agentDiscoveryDocument),
  ...coverage([
    "getAgentContextVariableSigningKey",
  ], secretBearingRead),
  ...coverage([
    "getApiAccessSummary",
    "listPersonalApiTokens",
    "issuePersonalApiToken",
    "relabelPersonalApiToken",
    "rotatePersonalApiToken",
    "revokePersonalApiToken",
    "listServiceAccounts",
    "createServiceAccount",
    "getServiceAccount",
    "updateServiceAccount",
    "disableServiceAccount",
    "enableServiceAccount",
    "archiveServiceAccount",
    "listServiceAccountCredentials",
    "issueServiceAccountCredential",
    "relabelServiceAccountCredential",
    "rotateServiceAccountCredential",
    "revokeServiceAccountCredential",
  ], neverListExclusion("machine_access")),
  ...coverage([
    "createAdditionalOrganization",
    "switchAccount",
  ], identityAdministration),
  ...coverage([
    "listAccessibleAccounts",
    "listAccountUsers",
  ], accountScope),
  listVoiceRecordingsLeftAtVendor: recordingsLeftAtVendor,
  ...coverage(["deleteWorkspace"], neverListExclusion("workspace_delete")),
  ...coverage(["deleteAgent"], neverListExclusion("agent_delete")),
  ...coverage(["renameOrganization"], organizationLifecycle),
  ...coverage(["deleteOrganization"], organizationDeleteIsDestructive),
  ...coverage(["listContactRequests", "getContactRequest"], contactRequestHistory),
  ...coverage([
    "createAccountInvitation",
    "revokeAccountInvitation",
    "updateAccountUserRole",
    "removeAccountUser",
  ], neverListExclusion("member_management")),
  ...coverage([
    "setWorkspaceGrant",
    "removeWorkspaceGrant",
    "createAgentChannelChatResponse",
    "listAgentChannelCredentials",
    "issueAgentChannelCredential",
    "revokeAgentChannelCredential",
  ], neverListExclusion("access_grants")),
  ...coverage([
    "rotateWebhookDestinationSecret",
    "rotateAnonymousChatToken",
    "rotateWebsiteEmbedToken",
    "rotateAgentAnonymousChatToken",
    "rotateAgentWebsiteEmbedToken",
    "rotateAgentChannelCredential",
    "rotateAgentPublicId",
    "rotateEmailMailboxRelayToken",
  ], neverListExclusion("secret_rotation")),
  ...coverage([
    "setWorkspaceProviderCredential",
    "removeWorkspaceProviderCredential",
  ], neverListExclusion("provider_credential_writes")),
  ...coverage(["cancelPendingEmbeddingModel"], pendingEmbeddingSwitchCancel),
  ...coverage(["replyToConversation"], neverListExclusion("unattended_live_customer_reply")),

  ...coverage(["getAccountUsageTrends", "getAccountUsageMessages", "getAccountInternalUsage"], accountWideUsageAnalytics),
  ...coverage(["listWorkspaces"], accountScope),
  ...coverage(["createWorkspace", "renameWorkspace"], workspaceLifecycle),
  ...coverage(["resolveWorkspaceRouteKey"], dashboardWorkspaceResolution),
  getWorkspaceSetupState: "workspace_setup_state",
  ...coverage(["updateWorkspaceSetupState"], workspaceSetupStateWrite),
  getWorkspaceSummary: "workspace_setup_state",
  // Answers with WebhookDestinationCreateResponse, the same one-time plaintext secret the
  // never-listed rotateWebhookDestinationSecret returns. The name-and-URL edit beside it carries none.
  ...coverage(["createWebhookDestination"], secretBearingRead),
  ...coverage([
    "listWebhookDestinations",
    "getWebhookDestination",
    "updateWebhookDestination",
  ], webhookDestinationConfiguration),
  ...coverage(["deleteWebhookDestination"], webhookDestinationRemoval),
  ...coverage(["createApiConnection", "updateApiConnection"], apiConnectionCredentialWrite),
  ...coverage(["deleteApiConnection"], apiConnectionRemoval),
  ...coverage(["testApiConnectionRequest"], apiConnectionTestRequest),
  ...coverage(["updateGeneralSettings"], duplicateSettingsWritePath),
  ...coverage(["queryHistory"], historyTextSearch),
  ...coverage(["updateWorkspaceLlmModels"], workspaceModelSelection),
  ...coverage(["reprocessWorkspaceIngestion"], workspaceWideReprocess),
  ...coverage(["uploadAssistantLogo", "deleteAssistantLogo", "getAgentAssistantLogo"], brandAssetIsOperatorSupplied),
  ...coverage([
    "startMcpConnectionOauth",
    "createWorkspaceOauthConnection",
    "reauthorizeWorkspaceOauthConnection",
    "startWorkspaceSlackInstall",
  ], interactiveOauthAuthorization),
  ...coverage(["disconnectWorkspaceSlackInstallation"], installationCredentialTeardown),
  ...coverage([
    "listWorkspaceOauthConnections",
    "getWorkspaceOauthConnection",
    "listWorkspaceEmailConnections",
    "listWorkspaceEmailOauthConnections",
    "getWorkspaceSlackInstallStatus",
    "getWorkspaceSlackBinding",
    "listWorkspaceSlackBindings",
    "listConnectors",
    "getConnectorDetail",
  ], channelConnectionStatusRead),
  ...coverage(["getWorkspaceSlackManifest"], slackSelfHostManifest),
  ...coverage(["listWorkspaceEmailSkillActivity"], emailSkillActivityRead),
  ...coverage(["resendNotificationRecipientConfirmation"], notificationConfirmationResendIsOperatorInitiated),
  ...coverage(["listNotifySkillRecipients"], notifySkillRecipientStatesRead),
  ...coverage(["createWorkspaceEmailConnection", "updateWorkspaceEmailConnection"], emailConnectionConfiguration),
  ...coverage(["deleteWorkspaceEmailConnection"], emailConnectionRemoval),
  ...coverage(["checkWorkspaceEmailConnectionHealth"], emailConnectionHealthProbe),
  ...coverage(["setWorkspaceSlackBinding", "deleteWorkspaceSlackChannelBinding"], slackAnsweringBinding),
  ...coverage([
    "createEmailMailbox",
    "updateEmailMailbox",
    "removeEmailMailbox",
    "startEmailMailboxSetupCheck",
    "retryEmailInboundEvent",
    "addEmailSendingDomain",
    "verifyEmailDomain",
    "reconcileEmailDomain",
    "enableEmailDirectReceiving",
    "removeEmailDomain",
  ], emailChannelConfiguration),
  ...coverage(["getEmailInboundRawMessage"], rawCustomerMail),
  ...coverage(["acknowledgeDeliveryFailure", "resolveDeliveryFailure"], deliveryDecisionIsAPersons),
  ...coverage(["releaseHeldReply"], neverListExclusion("unattended_live_customer_reply")),
  ...coverage(["discardHeldReply"], heldReplyDiscardIsAPersons),
  ...coverage(["deleteHistoryConversation", "deleteHistoryVisitor"], erasureIsAPersons),
  ...coverage(["listHistoryConversationConsents", "withdrawHistoryConversationConsent"], consentWithdrawalIsAPersons),
  ...coverage(["lookupDataSubject", "listDataSubjectConversations", "exportDataSubject", "eraseDataSubject"], dataSubjectRequestIsAPersons),
  ...coverage(["updateConnectorConfig", "enableConnector", "disableConnector"], connectorConfiguration),
  ...coverage(["syncConnector"], connectorManualSync),
  ...coverage(["deleteAgentRoutine"], routineStructuralEditing),
  ...coverage([
    "createEvalSnapshot",
    "getEvalSnapshot",
    "createEvalCase",
    "getEvalCase",
    "renameEvalCase",
    "replaceEvalCaseAssertions",
    "createEvalCaseRun",
  ], wave2BehaviorAuthoring),
  ...coverage([
    "createAgent",
    "updateAgent",
    "updateAgentGreetingDraft",
    "getAgentChannelsLifecycle",
    "createAgentDirective",
    "draftAgentDirective",
    "updateAgentDirective",
    "listAgentRoutineSkillCatalog",
    "draftAgentRoutineFromProcedure",
    "uploadAgentAssistantLogo",
    "deleteAgentAssistantLogo",
    "setDefaultAgent",
    "listSkills",
    "getSkill",
    "createMcpConnection",
    "discoverMcpConnectionTools",
    "deleteMcpConnection",
    "updateMcpConnection",
    "createExternalSkill",
    "deleteExternalSkill",
    "updateExternalSkill",
    "listAgentEmailSkills",
    "createAgentEmailSkill",
    "getAgentEmailSkill",
    "updateAgentEmailSkill",
    "deleteAgentEmailSkill",
    "listAgentWebhookSkills",
    "createAgentWebhookSkill",
    "getAgentWebhookSkill",
    "updateAgentWebhookSkill",
    "deleteAgentWebhookSkill",
    "listAgentSlackSkills",
    "createAgentSlackSkill",
    "getAgentSlackSkill",
    "updateAgentSlackSkill",
    "deleteAgentSlackSkill",
    "deleteEvalCase",
  ], wave2BehaviorAuthoring),
  ...coverage(["createEvalRun"], snapshotOnlyReplay),
  ...coverage([
    "listDocumentSearchHistory",
    "getDocumentSearchHistory",
    "updateDocumentSource",
    "deleteDocumentSource",
    "pauseDocumentSourceCrawl",
    "resumeDocumentSourceCrawl",
    "importDocument",
    "listWebsiteCrawlJobs",
    "deleteWebsiteCrawlJob",
    "getDocumentTypeCatalog",
    "updateDocumentTypeCatalog",
  ], wave3KnowledgeBase),
  ...coverage(["updateDocument"], documentBodyIsOperatorAuthored),
  // A scheduled recrawl holds a large removal precisely so that a person, not automation, decides it.
  ...coverage(["removeDocumentSourceHeldPages", "keepDocumentSourceHeldPages"], permanent(
    "Permanent exclusion: a scheduled recrawl holds pages it no longer finds when they are more than a fifth of the source, because a loss that large is more often a broken or moved site than a pruned one. Removing them deletes documents in bulk and keeping them exempts them from later scheduled removal, so the decision stays with a person on the source in the dashboard. Ray sets the cadence through set_recrawl_cadence and recrawls through recrawl_source.",
  )),
  ...coverage(["createRetrievalAnswer"], groundedAnswerDuplicatesTurnProbe),
  ...coverage(["refreshAudiencePulse", "getAudiencePulseEvidenceAnchor"], audiencePulseMaintenance),
  ...coverage([
    "dismissAudiencePulseTopic",
    "restoreAudiencePulseTopic",
    "linkAudiencePulseTopicDraft",
  ], audiencePulseQueueBookkeeping),
  ...coverage([
    "createAudiencePulseShare",
    "listAudiencePulseShares",
    "revokeAudiencePulseShare",
  ], audiencePulseSharePublishing),
  ...coverage(["listAudiencePulseTopicQuestions"], audiencePulseTopicDrillDown),
  ...coverage(["listAudiencePulseRoutineStoppedRuns"], audiencePulseRoutineDrillDown),
  // Who is answerable to a waiting customer is the operator's decision. Ray reads the queue and
  // drafts a reply; the person holding the conversation claims and releases it.
  ...coverage([
    "takeOverConversation",
    "transferConversationOwnership",
    "handBackConversation",
  ], neverListExclusion("live_conversation_ownership")),
  // The teammate list exists to pick a transfer target for the dashboard's "Hand to" menu.
  ...coverage(["listConversationOperators"], permanent(
    "Permanent exclusion: the teammate list only feeds the dashboard's transfer menu. Transferring a conversation stays with the operator (never-list `live_conversation_ownership`), so Ray has no use for the targets.",
  )),
  // The workspace-wide list of recent closures is a navigation aid for the Inbox strip.
  ...coverage(["listRecentlyClosedInboxItems"], permanent(
    "Permanent exclusion: the recently-closed list only feeds the Inbox strip. Ray reads who closed a conversation's handoff, approval, or feedback from conversation_transcript's activity.",
  )),
  ...coverage(["resolveDecision"], neverListExclusion("pending_decision_resolution")),
  ...coverage([
    "completeMcpConnectionOauth",
    "completeWorkspaceOauthCallback",
    "upsertAnswerFeedback",
    "clearAnswerFeedback",
    "upsertPublicAnswerFeedback",
    "clearPublicAnswerFeedback",
    "createMcpConverseSession",
    "validateMcpConverseSession",
    "askMcpConverseAgent",
    // Agent-audience read of the exposed-routine catalog, not an operator-facing surface.
    "getMcpConverseTools",
    // Agent-audience read of its own conversation after a handoff; the operator reads
    // the same conversation in the Inbox.
    "getMcpConverseMessages",
    "createPublicChatResponse",
    "listPublicChatHistory",
    "getPublicChatHistoryConversation",
    "tailPublicChatHistoryConversation",
    "streamPublicChatConversationEvents",
    // The public widget's own bootstrap config and logo asset, read unauthenticated by the
    // visitor's browser to render the launcher before any session exists.
    "getPublicChatEmbedConfig",
    "getPublicChatAssistantLogo",
    // A reply block's image, loaded by the visitor's browser or a messaging provider from the
    // address on the block; the operator sees the same block in the conversation.
    "getPublicReplyImage",
    // A shared Audience Pulse report and its brand logo, read unauthenticated by whoever holds
    // the share link.
    "getPublicAudiencePulseShare",
    "getPublicAudiencePulseShareLogo",
  ], endUserSurface),
  createPublicVoiceSession: visitorVoiceSessionStart,
  reportPublicVoiceVendorConversation: visitorVoiceVendorConversationReport,
  getConversationRecording: voiceRecordingAudio,
  uploadPublicChatImage: visitorImageUpload,
  uploadAssistantChatImage: visitorImageUpload,
  uploadAgentChannelImage: visitorImageUpload,
  getPublicChatImage: visitorImageMedia,
  getConversationImage: visitorImageMedia,
  getAgentTestExecutionImage: testChatImageMedia,
  uploadAgentTestExecutionImage: permanent("Permanent exclusion: Test Chat uploads a photo the operator picked in their browser for their next test message. Ray uploads no photo: send_test_chat_message sends text, and test_chat_transcript gives Ray each photo's reading."),
  getAgentVoiceConnection: voiceRuntimeConnectionStatus,
  connectAgentVoice: voiceRuntimeConnectionWrite,
  disconnectAgentVoice: voiceRuntimeConnectionWrite,
  switchAgentVoiceChannel: voiceRuntimeConnectionWrite,

  listPendingDecisions: "workspace_triage",
  createAgentDirective: "propose_directive",
  updateAgentDirective: "propose_directive",
  deleteAgentDirective: "propose_directive_removal",
  updateAgent: "propose_agent_setting",
  updateAgentGreetingDraft: "propose_greeting",
  // Revision lifecycle is intentionally dashboard-owned until Ray has explicit
  // candidate selection, candidate-pinned test/eval, and publish capabilities.
  getAgentGreetingDraft: draftGreetingRead,
  getAgentRevisionState: agentRevisionLifecycle,
  createAgentRevisionCandidate: agentRevisionLifecycle,
  listAgentRevisions: agentRevisionLifecycle,
  getAgentRevision: agentRevisionLifecycle,
  publishAgentRevision: agentRevisionLifecycle,
  // Test Chat's own reads and its single-revision start/send. What those tools leave out of the
  // start body (comparison, sample values, seeding) is recorded field by field in fieldParity.ts.
  listAgentTestExecutions: "test_chat_sessions",
  getAgentTestExecution: "test_chat_transcript",
  startAgentTestExecution: "send_test_chat_message",
  sendAgentTestExecutionMessage: "send_test_chat_message",
  retainAgentTestExecutionSide: revisionTestingAndEval,
  captureAgentTestExecutionEvalSnapshot: revisionTestingAndEval,
  retryAgentTestExecutionSide: revisionTestingAndEval,
  startAgentTestExecutionVoiceSession: testChatVoiceSessionStart,
  createRevisionEvalRun: revisionTestingAndEval,
  getRevisionEvalRun: revisionTestingAndEval,
  retryRevisionEvalCase: revisionTestingAndEval,
  analyzeWebsiteForAgentWizard: "analyze_website",
  streamAgentWizardWebsiteAnalysis: "analyze_website",
  createAgentFromWizard: "propose_agent",
  // propose_agent creates from an analyzed website and always queues that site for ingestion, so
  // the bare-create surface - an agent with a name and nothing to ground on - is not one it reaches.
  createAgent: deferred("Deferred: propose_agent creates an agent from an analyzed website; creating a bare agent with no source is a different surface Ray has no bounded flow for."),
  createAgentSkill: "propose_skill_config",
  updateAgentSkill: "propose_skill_config",
  // Disabling a skill is the reversible equivalent already reachable through propose_skill_config
  // (enabled: false); removal is destructive and stays out of Ray's reach for now.
  deleteAgentSkill: deferred("Deferred to Wave 2 behavior authoring: disabling a skill through propose_skill_config is the reversible equivalent; removal is destructive."),
  setEvalCaseExecutionMode: liveEvalEffects,
  listContextVariables: "context_variables",
  getContextVariable: "context_variables",
  listAgentContextVariables: "context_variables",
  createContextVariable: "propose_context_variable",
  updateContextVariable: "propose_context_variable",
  upsertAgentContextVariable: "propose_context_variable",
  // A routine step can bind an input to a context variable by name (routines/validator.ts), with
  // no foreign key enforcing the reference. Deleting the definition an agent's routines already
  // bind to breaks that binding silently until the routine is next validated or run. Disabling the
  // variable for the agent through propose_context_variable (enabled: false) is the reversible
  // equivalent and stays reachable; deleting the definition outright does not.
  deleteContextVariable: deferred("Deferred to Wave 2 behavior authoring: disabling an agent's use of a variable through propose_context_variable is the reversible equivalent; deleting the definition can silently break a routine step bound to it by name."),
  // Same reference risk, scoped to one agent: a routine step's contextVariableRef binding resolves
  // against this agent's enabled variables, so removing the enablement row breaks that binding the
  // same way deleting the definition does. enabled: false through propose_context_variable is the
  // reversible equivalent.
  deleteAgentContextVariable: deferred("Deferred to Wave 2 behavior authoring: disabling through propose_context_variable (enabled: false) is the reversible equivalent; removing the enablement row can silently break a routine step bound to it by name."),
  ...coverage([
    "upsertContextVariableValue",
    "getContextVariableValue",
    "deleteContextVariableValue",
  ], visitorScopedRuntimeData),
  createAgentRoutine: "propose_routine",
  updateAgentRoutine: "propose_routine_edit",
  draftAgentRoutineFromProcedure: deferred("Deferred to Wave 2 behavior authoring: Ray drafts new routines through propose_routine, which reaches this drafting pass through the service rather than the route."),
  validateAgentRoutine: "validate_routine",
  // The starter pack is the operator's own review-and-apply flow for a new agent. Ray reaches the
  // same outcome one operator-confirmed proposal at a time (propose_directive, propose_routine);
  // a batch apply would skip that per-item confirmation, so it stays off Ray's catalog.
  ...coverage([
    "draftAgentStarterPack",
    "applyAgentStarterPack",
  ], permanent("Permanent exclusion: the starter pack is an operator review-and-apply flow; Ray authors the same directives and routine through per-item proposals (propose_directive, propose_routine) and never runs a batch write that skips them.")),
  // Bundle export/import moves a whole agent as a file between workspaces. Export is a
  // bulk dump of what Ray already reads field by field through get_agent, so a tool for
  // it would add reach without adding an operator outcome. Import is the stronger
  // exclusion: it creates a whole agent from a document the operator holds, so the
  // operator supplying that file IS the review step, and there is nothing for Ray to
  // propose that the operator has not already decided.
  exportAgentBundle: permanent("Bulk read of configuration Ray already reads field by field through get_agent; a tool would widen reach without giving the operator a new outcome."),
  importAgentBundle: permanent("Creates a whole agent from an operator-supplied file. The operator choosing the file is the decision; Ray has no bundle to propose and no way to review one it did not author."),
  getAgentBundleImport: permanent("Import-job status only explains an operator-supplied bulk import. Ray cannot start or review that file import, so surfacing its recovery trail would add a detached operational read without an action Ray may take."),
  getCopilotAvailability: copilotUiOnly,
  getCopilotEmptyState: copilotUiOnly,
  listCopilotConversations: copilotUiOnly,
  getCopilotConversation: copilotUiOnly,
  getCopilotConversationHead: copilotUiOnly,
  deleteCopilotConversation: copilotUiOnly,
  createCopilotTurn: copilotUiOnly,
  getCopilotProposal: copilotUiOnly,
  applyCopilotProposal: copilotUiOnly,
  dismissCopilotProposal: copilotUiOnly,
  approveCopilotProposal: permanent("Permanent exclusion: approving a signed-in-tier reviewed operation is human-only proof of consent; no Ray or MCP tool may record it."),
  // The onboarding page's own routes. Adding a source and recording an answer are Ray's too, in the
  // onboarding thread; starting, reading and syncing the brief are what the page does around it.
  addOnboardingSource: "add_brief_source",
  recordOnboardingAnswer: "record_brief_answer",
  ...coverage([
    "startOnboardingBrief",
    "getOnboardingBrief",
    "syncOnboardingBrief",
  ], permanent("Permanent exclusion: these routes drive the onboarding thread; Ray reaches the same service through its onboarding tools.")),
};
