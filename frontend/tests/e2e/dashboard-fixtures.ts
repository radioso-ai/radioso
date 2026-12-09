import type { Page, Route } from "@playwright/test";
import type { components, operations } from "../../../typescript-sdk/src/generated/types";
import type { SkillAuthoringDescriptor } from "@/lib/api-routine-skill-catalog";
import type { NotificationDelivery } from "@/lib/notification-deliveries";
import type { OperatorNoticeDestinations } from "@/lib/operator-notice-destinations";

type ApiSchemas = components["schemas"];
type TransferRequestFixture = operations["transferConversationOwnership"]["requestBody"]["content"]["application/json"];

/** Test execution ids are UUIDs, as the backend mints them; a dashboard link drops anything else. */
export const testExecutionFixtureId = (generation: number) => `00000000-0000-4000-8000-${String(generation).padStart(12, "0")}`;

export const workspaceId = "workspace-1";
export const workspaceKey = "workspace-key";
export const accountId = "account-1";
/** The signed-in teammate `seedDashboardStorage` seeds. */
export const currentUserId = "user-1";
/** What the backend computes from the agent's chat model. In these fixtures only an `openai-compatible` override cannot read images: the default model is in the catalogue. */
const chatModelReadsImages = (agent: { chatModelOverride?: { provider: string } | null }): boolean =>
  agent.chatModelOverride?.provider !== "openai-compatible";

export const defaultAgentId = "67acb0c8-caad-4a1b-9fef-70cbca3f7d12";
export const defaultCandidateRevisionId = "11111111-1111-4111-8111-111111111111";
export const defaultPublishedRevisionId = "22222222-2222-4222-8222-222222222222";

export const nowIso = "2026-04-26T12:00:00.000Z";

type AgentRevisionSummaryFixture = ApiSchemas["AgentRevisionSummary"];
type AgentRevisionStateFixture = ApiSchemas["AgentRevisionState"];
type AuthoredDirectiveFixture = ApiSchemas["AuthoredDirective"];
// What a spec has to state to seed a directive: the rest is filled from the same defaults the
// API applies.
type AuthoredDirectiveDraftFixture =
  Partial<AuthoredDirectiveFixture> & Pick<AuthoredDirectiveFixture, "id" | "name" | "action">;
type BuiltInDirectiveFixture = ApiSchemas["BuiltInDirective"];
type ContextVariableFixture = ApiSchemas["ContextVariable"];
const contextVariableOptionsFixture = (
  options: ApiSchemas["ContextVariableOptionInput"][] | null | undefined,
): ContextVariableFixture["options"] =>
  options?.map((option) => ({ ...option, description: option.description ?? null, archived: option.archived ?? false })) ?? null;
type AgentContextVariableEnablementFixture = ApiSchemas["AgentContextVariableEnablement"];
export type ContextVariableRequestFixture = {
  method: "POST" | "PATCH" | "DELETE" | "PUT";
  path: string;
  body?: unknown;
};
type ChannelLifecycleFixture = {
  lastUsedAt: string | null;
};
type ChannelsLifecycleFixture = {
  anonymousChat: ChannelLifecycleFixture;
  websiteEmbed: ChannelLifecycleFixture;
};
type DirectiveMutationFixture = {
  method: "POST" | "PATCH" | "DELETE";
  directiveId?: string;
  body?: unknown;
};
export type RoutineFixture = ApiSchemas["RoutineDefinition"];
type RoutineDraftFixture = ApiSchemas["RoutineDefinitionCreateRequest"];
type RoutineDraftAssistFixture = {
  draft: RoutineDraftFixture;
  validation: ApiSchemas["RoutineValidationResult"];
};
export type RoutineMutationFixture = {
  method: "POST" | "PATCH" | "DELETE" | "VALIDATE" | "ASSIST";
  routineId?: string;
  body?: Partial<RoutineDraftFixture> & { enabled?: boolean };
};
type WebhookDestinationFixture = ApiSchemas["WebhookDestination"];
type McpConnectionFixture = {
  id: string;
  displayName: string;
  serverUrl: string;
  authMethod: string;
  status: string;
  hasCredential: boolean;
  usedByAgents?: Array<{ id: string; name: string }>;
  createdAt: string;
  updatedAt: string;
};
type DiscoveredMcpToolFixture = {
  name: string;
  description?: string;
  inputSchema?: unknown;
};
export type AgentChannelCredentialFixture = {
  id: string;
  audience: "mcp" | "rest";
  label: string;
  prefix: string;
  status: "active" | "expired" | "revoked" | "disabled";
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
};
type CustomerEmailSkillFixture = {
  id: string;
  workspaceId: string;
  agentId: string;
  connectionId: string;
  skillName: string;
  mode: "draft" | "send";
  boundInputs: Record<string, unknown>;
  exposedInputs: Record<string, { description?: string; slotBinding?: string }>;
  enabled: boolean;
  outcomes: string[];
  createdAt: string;
  updatedAt: string;
};
type CustomerEmailActivityFixture = {
  id: string;
  workspaceId: string;
  agentId: string;
  routineId: string | null;
  conversationId: string | null;
  skillDefinitionId: string;
  connectionId: string;
  skillName: string;
  mode: "draft" | "send";
  outcome: "drafted" | "sent" | "missing_input" | "disabled_connection" | "needs_reauth" | "provider_rejected" | "failed";
  recipientSummary: {
    toCount: number;
    ccCount: number;
    domains: string[];
    redactedRecipients: string[];
  };
  providerMessageId: string | null;
  errorCode: string | null;
  createdAt: string;
};
type SlackInstallStatusFixture = {
  status: "connected" | "needs_reauth" | "disabled" | "not_configured";
  readiness?: {
    configured: boolean;
    missingEnvVars: string[];
  };
  installationId?: string;
  teamName?: string;
  answeringAgentId?: string;
};
type SlackBindingRespondModeFixture = "mention" | "every_message";
type SlackBindingFixture = {
  channelId: string | null;
  answeringAgentId: string | null;
  escalationChannelId: string | null;
  gapEscalationEnabled: boolean;
  respondMode: SlackBindingRespondModeFixture;
};

type SlackManifestFixture = {
  manifest: Record<string, unknown>;
  requiredEnvVars: string[];
};
type SlackSkillFixture = {
  id: string;
  workspaceId: string;
  agentId: string;
  installationId: string;
  skillName: string;
  boundInputs: Record<string, unknown>;
  exposedInputs: Record<string, { slotBinding?: string; required?: boolean }>;
  enabled: boolean;
  outcomes: Array<"enqueued" | "missing_input" | "failed">;
  createdAt: string;
  updatedAt: string;
};
export type AgentSkillFixture = {
  id: string;
  workspaceId: string;
  agentId: string;
  name: string;
  capability: "retrieve" | "mcp_tool" | "email" | "slack_post" | "webhook_call" | "notify" | "api_request";
  storedKind: string;
  target: { kind: string; id: string | null };
  config: Record<string, unknown>;
  invocationMode: "default_answer" | "routine_named" | "agent_selectable";
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};
export type SkillCapabilityFixture = {
  id: AgentSkillFixture["capability"];
  storedKind: string;
  targetKind: string;
  requiresTarget: boolean;
  inputSchema: { source: "discovered" } | { source: "static"; schema: Record<string, unknown> };
  settingsFields: Array<{
    key: string;
    label: string;
    type: "boolean" | "number" | "text" | "textarea" | "select" | "string_list" | "source_scope" | "metadata_rules";
    help?: string;
    defaultValue?: boolean | number | string;
    dependsOnKey?: string;
    options?: Array<{ value: string; label: string }>;
    min?: number;
    max?: number;
    usageCap?: { raisedByKey: string; floor: number; ceiling: number; notice: string };
    group?: string;
    advanced?: boolean;
  }>;
  outcomeVocabulary: string[];
  supportedInvocationModes: AgentSkillFixture["invocationMode"][];
  defaultInvocationMode?: AgentSkillFixture["invocationMode"];
  executorAdapter: string;
  targets: Array<{ id: string; label: string; status?: string }>;
  available: boolean;
  unavailableReason: string | null;
};
type RoutineSkillCatalogFixture = SkillAuthoringDescriptor[];
export type WebhookDestinationMutationFixture = {
  method: "POST" | "PUT" | "DELETE" | "ROTATE_SECRET";
  destinationId?: string;
  body?: unknown;
};

/** The slice of a conversation-detail fixture a seeded test execution copies. */
type SeedableConversationDetail = {
  conversationId: string;
  messages: Array<{ id: string; role: "user" | "assistant"; content: string; createdAt: string }>;
};

const defaultPublishedRevision: AgentRevisionSummaryFixture = {
  id: defaultPublishedRevisionId,
  label: "v1",
  kind: "published",
  versionNumber: 1,
  createdAt: nowIso,
  publishedAt: nowIso,
};

const defaultCandidateRevision: AgentRevisionSummaryFixture = {
  id: defaultCandidateRevisionId,
  label: "Draft",
  kind: "candidate",
  versionNumber: null,
  createdAt: nowIso,
};

const baseAgentRevisionState = (): AgentRevisionStateFixture => ({
  agentId: defaultAgentId,
  status: "draft_clean",
  draft: {
    generation: 1,
    basePublishedRevisionId: defaultPublishedRevisionId,
    updatedAt: nowIso,
  },
  publishedRevision: defaultPublishedRevision,
  canPublish: true,
  proactiveGreetingEnabled: false,
});

const noGreeting: ApiSchemas["AgentGreetingDraft"] = { exactWordsEnabled: false, exactContent: null };

/** `greeting` is the wording the revision carries; the published revision before it carries none. */
const buildRevisionDetail = (
  revision: AgentRevisionSummaryFixture,
  greeting: ApiSchemas["AgentGreetingDraft"] = noGreeting,
): ApiSchemas["AgentRevisionDetailResponse"] => ({
  revision: {
    ...revision,
    snapshotFormatVersion: 1,
    scope: {
      customInstructions: true,
      directives: true,
      routines: true,
      contextVariableEnablements: true,
      greeting: true,
    },
    dependencyWarnings: [],
    enabledContextVariableIds: [],
    scopedChanges: {
      customInstruction: { before: "Existing instructions", after: "Existing instructions", changed: false },
      directives: [],
      routines: [],
      contextVariableEnablements: [],
      agentSkills: [],
      greeting: {
        before: noGreeting,
        after: greeting,
        changed: JSON.stringify(greeting) !== JSON.stringify(noGreeting),
      },
      visitorImagesEnabled: { before: false, after: false, changed: false },
    },
  },
});

export const basePlatformSettings = (): ApiSchemas["PlatformSettingsResponse"] => ({
  assistant: {
    assistantName: "Marta",
    greetingInstruction: "",
    assistantDefaultLocale: "en-US",
    proactiveGreetingEnabled: true,
    assistantBootstrapActive: true,
    assistantLogoUrl: null,
    suggestedQuestionsEnabled: true,
    customInstruction: "Keep answers concise.",
  },
  channels: {
    anonymousChatEnabled: false,
    anonymousChatUrl: "http://localhost:3000/chat/public-token",
    anonymousChatLastUsedAt: null,
    websiteEmbedEnabled: false,
    websiteEmbedToken: "embed-token",
    websiteEmbedLastUsedAt: null,
    websiteEmbedScriptUrl: "http://localhost:3000/embed.js",
    websiteEmbedSnippet: "<script src=\"http://localhost:3000/embed.js\"></script>",
    websiteEmbedAllowedOrigins: [],
    websiteEmbedLauncherLabel: "Chat with us",
    websiteEmbedLauncherPosition: "bottom-right",
    websiteEmbedTheme: {
      brand: "#0f172a",
      brandText: "#f8fafc",
      surface: "#ffffff",
      text: "#0f172a",
    },
    websiteEmbedCopy: {},
    websiteEmbedExpertOverrides: {},
  },
});

type PlatformSettingsFixture = ReturnType<typeof basePlatformSettings>;

export const baseRetrievalDefaults = (): ApiSchemas["RetrievalDefaultsResponse"] => ({
  queryRewriteEnabled: false,
  temporalStructuredLookupEnabled: true,
  temporalBoostUpcomingEnabled: true,
  temporalDeterministicSortEnabled: true,
  semanticRewriteInstructions: "Keep semantic rewrites standalone.",
  lexicalRewriteInstructions: "Prefer exact phrases.",
  suggestedQuestionsEnabled: true,
  suggestedQuestionsCount: 3,
  rerankEnabled: false,
  vectorTopK: 20,
  rerankTopK: 5,
  retrievalStrategy: "fixed",
  citationHoldEnabled: true,
  customInstruction: "Keep answers concise.",
  metadataFieldSuggestions: [
    { field: "region", inferredType: "string" },
    { field: "publishedAt", inferredType: "date" },
  ],
  metadataRules: [],
});

type RetrievalDefaultsFixture = ReturnType<typeof baseRetrievalDefaults>;

export const baseIngestionSettings = (): ApiSchemas["IngestionSettings"] => ({
  workspaceId,
  chunkingStrategy: "fixed_window",
  fixedWindowChunkSize: 1000,
  fixedWindowChunkOverlap: 200,
  structuredMinChunkSize: 200,
  structuredMaxChunkSize: 1200,
  embeddingModel: "text-embedding-3-small",
  pendingEmbeddingModel: null,
  documentEnrichmentEnabled: false,
  pdfPageReadingEnabled: true,
  manualDocumentEnrichmentOverride: "inherit",
  supportedEmbeddingModels: [
    "text-embedding-3-small",
    "text-embedding-3-large",
    "text-embedding-ada-002",
    "gemini-embedding-001",
  ],
  createdAt: nowIso,
  updatedAt: nowIso,
});

type IngestionSettingsFixture = ReturnType<typeof baseIngestionSettings>;

export const baseDocumentTypeCatalog = (): ApiSchemas["DocumentTypeCatalog"] => ({
  workspaceId,
  revision: "1",
  types: [
    {
      key: "event",
      label: "Event",
      description: "Event announcements — anything scheduled on a date or a date range.",
      enabled: true,
      origin: "built_in",
      payload: "facts",
      disableable: true,
      fields: [
        { key: "dateFrom", label: "Start date", valueType: "date", instruction: "The first day the document's dated subject covers." },
        { key: "dateTo", label: "End date", valueType: "date", instruction: "The last day the document's dated subject covers." },
      ],
    },
    {
      key: "article",
      label: "Article",
      description: "Dated articles — news, posts, and releases carrying a publication date.",
      enabled: true,
      origin: "built_in",
      payload: "facts",
      disableable: true,
      fields: [
        { key: "dateFrom", label: "Start date", valueType: "date", instruction: "The first day the document's dated subject covers." },
        { key: "dateTo", label: "End date", valueType: "date", instruction: "The last day the document's dated subject covers." },
      ],
    },
    {
      key: "profile",
      label: "Profile",
      description: "People or organizations.",
      enabled: true,
      origin: "built_in",
      payload: "none",
      disableable: true,
      fields: [],
    },
    {
      key: "reference",
      label: "Reference",
      description: "Stable reference material.",
      enabled: true,
      origin: "built_in",
      payload: "none",
      disableable: true,
      fields: [],
    },
    {
      key: "generic",
      label: "Generic",
      description: "The reserved fallback for documents that match no other type.",
      enabled: true,
      origin: "built_in",
      payload: "none",
      disableable: false,
      fields: [],
    },
  ],
  retiredFields: [],
  referencedFieldKeys: [],
});

type DocumentTypeCatalogFixture = ReturnType<typeof baseDocumentTypeCatalog>;

const baseEmbeddingCoverage = (): ApiSchemas["EmbeddingCoverage"] => ({
  eligibleChunks: 0,
  coveredChunks: 0,
  missingChunks: 0,
  hasEmbeddingProfile: true,
  queuedJobs: 0,
  failedJobs: 0,
});

type EmbeddingCoverageFixture = ReturnType<typeof baseEmbeddingCoverage>;

export const baseWebhookDestination = (): WebhookDestinationFixture => ({
  id: "33333333-3333-4333-8333-333333333333",
  name: "crm-leads",
  url: "https://hooks.example.com/leads",
  lastDeliveryStatus: null,
  lastDeliveryAt: null,
  createdAt: nowIso,
  updatedAt: nowIso,
});

const buildDefaultAgentSettings = (settings: PlatformSettingsFixture): ApiSchemas["ConversationAgent"] => ({
  id: defaultAgentId,
  workspaceId,
  name: settings.assistant.assistantName,
  internalName: "",
  isDefault: true,
  publicId: null,
  publicDescription: "",
  agentCardEnabled: false,
  publicAgentAccessEnabled: false,
  walkInConversationsPerHour: null,
  customInstruction: settings.assistant.customInstruction,
  suggestedQuestionsEnabled: settings.assistant.suggestedQuestionsEnabled,
  assistantLinkUtmEnabled: true,
  citationDisplayEnabled: true,
  contactRequestsEnabled: false,
  visitorImagesEnabled: false,
  replyCardsEnabled: false,
  webhookExportsEnabled: false,
  handoffOnRetrievalMiss: false,
  contactRequestDelivery: {
    recipientEmails: [],
    webhook: null,
  },
  theme: settings.channels.websiteEmbedTheme,
  branding: {
    hidePoweredBy: false,
    privacyPolicyUrl: null,
  },
  greetingInstruction: settings.assistant.greetingInstruction,
  assistantDefaultLocale: settings.assistant.assistantDefaultLocale,
  proactiveGreetingEnabled: settings.assistant.proactiveGreetingEnabled,
  voice: { enabled: false, bridgeLines: {}, fallbackLine: {}, runtime: null },
  mechanicsReplies: {},
  assistantBootstrapActive: settings.assistant.assistantBootstrapActive,
  logo: null,
  retrievalEnabled: true,
  sourceScope: { mode: "all" },
  chatModelOverride: null,
  skillSettings: {},
  surfaceSettings: {
    authenticatedChat: {
      enabled: true,
    },
    anonymousChat: {
      enabled: settings.channels.anonymousChatEnabled,
      token: "public-token",
    },
    websiteEmbed: {
      enabled: settings.channels.websiteEmbedEnabled,
      token: settings.channels.websiteEmbedToken,
      allowedOrigins: settings.channels.websiteEmbedAllowedOrigins,
      launcherLabel: settings.channels.websiteEmbedLauncherLabel,
      launcherPosition: settings.channels.websiteEmbedLauncherPosition,
      theme: settings.channels.websiteEmbedTheme,
      copy: settings.channels.websiteEmbedCopy,
      expertOverrides: settings.channels.websiteEmbedExpertOverrides,
      voiceCallsOffered: false,
    },
  },
  createdAt: nowIso,
  updatedAt: nowIso,
});

const validateRoutineFixture = (routine: RoutineDraftFixture | RoutineFixture): ApiSchemas["RoutineValidationResult"] => {
  const diagnostics: ApiSchemas["RoutineValidationResult"]["diagnostics"] = [];
  const stepIds = new Set(routine.steps.map((step) => step.stableStepId));
  const terminalIds = new Set(routine.terminals.map((terminal) => terminal.stableStepId));
  const nodeIds = new Set([...stepIds, ...terminalIds]);
  const slotKeys = new Set(routine.slots.map((slot) => slot.key));
  const referencedSlots = new Set<string>();

  for (const step of routine.steps) {
    for (const match of step.instruction.matchAll(/\{\{\s*slot\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/gu)) {
      if (match[1]) referencedSlots.add(match[1]);
    }
  }
  for (const key of referencedSlots) {
    if (!slotKeys.has(key)) {
      diagnostics.push({
        code: "referenced_undeclared_slot",
        location: `slot:${key}`,
        message: `referenced-but-undeclared slot: "${key}" is referenced but is not declared.`,
      });
    }
  }
  for (const slot of routine.slots) {
    if (!referencedSlots.has(slot.key)) {
      diagnostics.push({
        code: "declared_unused_slot",
        location: `slot:${slot.key}`,
        message: `declared-but-unused slot: "${slot.key}" is declared but never referenced.`,
      });
    }
  }
  // Mirrors the backend validator's variable namespace: a variable a skill step sets is declared
  // by that assignment, so a field of the same name collides, and a rule may read either.
  const assignedVariables = new Set<string>();
  for (const step of routine.steps) {
    for (const [outputKey, target] of Object.entries(step.metadata?.outputAssignments ?? {})) {
      assignedVariables.add(target);
      if (slotKeys.has(target)) {
        diagnostics.push({
          code: "variable_name_collision",
          location: `step:${step.stableStepId}.outputAssignments.${outputKey}`,
          message: `variable name collision: output assignment target "${target}" collides with a declared slot key.`,
        });
      }
    }
  }
  for (const transition of routine.transitions) {
    const approvalStep = routine.steps.find((step) => step.stableStepId === transition.fromStep && step.kind === "approval");
    const readsApprovalDecision = Boolean(approvalStep?.captureKey) && transition.fieldRef === `${approvalStep?.captureKey}.id`;
    if (transition.guardKind === "field" && transition.fieldRef && !readsApprovalDecision && !slotKeys.has(transition.fieldRef) && !assignedVariables.has(transition.fieldRef)) {
      diagnostics.push({
        code: "field_guard_unknown_reference",
        location: `transition:${transition.fromStep}->${transition.toRef}`,
        message: `field guard references "${transition.fieldRef}", which is not a declared variable.`,
      });
    }
    if (!stepIds.has(transition.fromStep) || !nodeIds.has(transition.toRef)) {
      diagnostics.push({
        code: "dangling_step_reference",
        location: `transition:${transition.fromStep}->${transition.toRef}`,
        message: `dangling step reference: transition "${transition.fromStep}" points at "${transition.toRef}".`,
      });
    }
  }
  if (routine.terminals.length === 0 || !routine.transitions.some((transition) => terminalIds.has(transition.toRef))) {
    diagnostics.push({
      code: "missing_terminal",
      location: `routine:${routine.name}`,
      message: `missing terminal: no terminal is reachable from the first step.`,
    });
  }
  // Mirrors the backend validator's reply-to rule: an ending's notice replies only to an email field.
  for (const terminal of routine.terminals) {
    const replyToSlot = terminal.operatorNotice?.replyToSlot;
    if (replyToSlot && routine.slots.find((slot) => slot.key === replyToSlot)?.type !== "email") {
      diagnostics.push({
        code: "operator_notice_reply_to_slot_invalid",
        location: `step:${terminal.stableStepId}.operatorNotice.replyToSlot`,
        message: `operator notice reply-to invalid: ending "${terminal.stableStepId}" sends replies to "${replyToSlot}", which is not an email field.`,
      });
    }
  }
  // Mirrors the backend's consent coverage rule (#1544): every sensitive field a chat step asks
  // the visitor for (one that names it) needs a consent.
  const coveredSlotKeys = new Set((routine.consents ?? []).flatMap((consent) => consent.slotKeys));
  const askedOfVisitor = (key: string) => routine.steps.some((step) => step.kind === "chat" && step.instruction.includes(`{{slot.${key}}}`));
  for (const slot of routine.slots) {
    if (slot.sensitivity === "sensitive" && askedOfVisitor(slot.key) && !coveredSlotKeys.has(slot.key)) {
      diagnostics.push({
        code: "sensitive_slot_without_consent",
        location: `slot:${slot.key}`,
        message: `sensitive slot without consent: "${slot.key}" is marked sensitive, a step asks the visitor for it, and no consent covers it; add a consent that covers it before publishing.`,
      });
    }
  }
  // Mirrors the backend validator's tool-name grammar (routineExposureToolNamePattern).
  if (routine.exposure?.enabled && !/^[a-z][a-z0-9_]{1,62}$/u.test(routine.exposure.toolName)) {
    diagnostics.push({
      code: "exposure_tool_name_invalid",
      location: "exposure.toolName",
      message: `invalid tool name: "${routine.exposure.toolName}" must be 2-63 characters of lower-case letters, digits, and underscores, starting with a letter.`,
    });
  }
  return { ok: diagnostics.length === 0, diagnostics };
};

const buildRoutine = (input: RoutineDraftFixture & Partial<Pick<RoutineFixture, "id" | "lineageId" | "enabled" | "version">>): RoutineFixture => ({
  ...input,
  id: input.id ?? "55555555-5555-4555-8555-000000000001",
  lineageId: input.lineageId ?? input.id ?? "55555555-5555-4555-7555-000000000001",
  agentId: defaultAgentId,
  enabled: input.enabled ?? true,
  version: input.version ?? 1,
  createdAt: nowIso,
  updatedAt: nowIso,
});

const buildDefaultChannelsLifecycle = (settings: PlatformSettingsFixture): ChannelsLifecycleFixture => ({
  anonymousChat: {
    lastUsedAt: settings.channels.anonymousChatLastUsedAt,
  },
  websiteEmbed: {
    lastUsedAt: settings.channels.websiteEmbedLastUsedAt,
  },
});

export const seedDashboardStorage = async (page: Page) => {
  await page.addInitScript(({ accountIdValue, userIdValue, workspaceIdValue, workspaceKeyValue }) => {
    window.localStorage.setItem(
      "radioso.authUser",
      JSON.stringify({
        userId: userIdValue,
        accountId: accountIdValue,
        email: "operator@example.com",
      }),
    );
    window.localStorage.setItem("radioso.lastAccountId", accountIdValue);
    window.localStorage.setItem("radioso.activeWorkspaceId", workspaceIdValue);
    window.localStorage.setItem("radioso.activeWorkspacePublicRouteKey", workspaceKeyValue);
  }, {
    accountIdValue: accountId,
    userIdValue: currentUserId,
    workspaceIdValue: workspaceId,
    workspaceKeyValue: workspaceKey,
  });
};

const json = async (route: Route, body: unknown, status = 200) => {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
};

const documentListResponse = {
  documents: [
    {
      id: "doc-1",
      title: "Course Guide",
      status: "processed",
      ragStatus: "processed",
      createdAt: nowIso,
      updatedAt: nowIso,
      metadata: {},
      sourceKind: "inline_text",
      retrievalEnabled: true,
      retrievalExpiresAt: null,
    },
  ],
  total: 1,
  nextCursor: null,
  hasMore: false,
};

const emptySearchHistory = {
  searches: [],
  total: 0,
  nextCursor: null,
  hasMore: false,
};

const emptyDocumentSources = {
  sources: [],
};

const buildDirective = (input: Partial<AuthoredDirectiveFixture> & Pick<AuthoredDirectiveFixture, "id" | "name" | "action">): AuthoredDirectiveFixture => ({
  agentId: defaultAgentId,
  condition: { kind: "always" },
  priority: null,
  requiredCapabilities: [],
  dependsOn: [],
  excludes: [],
  surfaces: [],
  routes: [],
  tags: [],
  description: null,
  metadata: {},
  binding: null,
  lifecycle: null,
  enabled: true,
  createdAt: nowIso,
  updatedAt: nowIso,
  ...input,
});

const baseBuiltInDirectives = (): BuiltInDirectiveFixture[] => [
  {
    name: "concise-readable-formatting",
    title: "Readable formatting",
    condition: { kind: "always" },
    action: "Prefer short paragraphs and answer directly.",
    priority: 60,
    description: "Default readable answer formatting for public assistant replies.",
  },
  {
    name: "represent-organization",
    title: "Speak as the organization",
    condition: { kind: "always" },
    action: "Represent the organization as its assistant.",
    priority: 80,
    description: "Speak as the represented organization for grounded retrieval answers.",
  },
  {
    name: "inline-supported-links",
    title: "Inline source links",
    condition: { kind: "always" },
    action: "Use available source URLs as inline links in grounded answers.",
    priority: 90,
    description: "Use available source URLs as inline links in grounded answers.",
  },
];

export const baseSkillCapabilities = (): SkillCapabilityFixture[] => [
  {
    id: "retrieve",
    storedKind: "retrieve",
    targetKind: "source_scope",
    requiresTarget: false,
    inputSchema: { source: "static", schema: { fields: ["query"], required: ["query"] } },
    settingsFields: [
      { key: "sourceScope", label: "Source scope", type: "source_scope", group: "Scope" },
      { key: "instruction", label: "Instruction", type: "textarea", group: "Scope" },
      {
        key: "retrievalStrategy",
        label: "Retrieval strategy",
        type: "select",
        options: [
          { value: "fixed", label: "Fixed" },
          { value: "reasoning", label: "Reasoning" },
          { value: "auto", label: "Auto" },
        ],
        help: "Fixed runs one search pass. Reasoning lets the model plan and run multiple searches. Auto picks per query.",
        defaultValue: "fixed",
        group: "Retrieval tuning",
        advanced: true,
      },
      { key: "vectorTopK", label: "Vector top K", type: "number", help: "How many chunks each vector search fetches, before filters, boosts and merging. The top Rerank top K of the result (at least 12) go on to the answer.", defaultValue: 24, min: 1, max: 300, usageCap: { raisedByKey: "rerankTopK", floor: 12, ceiling: 50, notice: "The answer draws on the top {cap} candidates after filters and boosts. To use more, raise Rerank top K with Rerank results on." }, group: "Retrieval tuning", advanced: true },
      { key: "rerankEnabled", label: "Rerank results", type: "boolean", help: "Re-score the fetched chunks with a reranker model to improve ordering.", defaultValue: true, group: "Retrieval tuning", advanced: true },
      { key: "rerankTopK", label: "Rerank top K", type: "number", help: "How many top candidates go on to the answer, reordered by the reranker when it's on. Values below 12 act as 12; max 50. The answer uses up to 12 of them, at most 2 per document while another document's passage is waiting to go in, each cut to 900 characters. When temporal structured lookup finds passages in the period a question names, the answer holds up to 20: those passages plus up to 4 of the best matches from outside the period. A match dated to another period keeps its place only when the question is about a named topic and search ranks the match above everything in the period; otherwise its place goes to the period's own passages, and it comes in only to fill out a sparse period.", defaultValue: 5, dependsOnKey: "rerankEnabled", min: 1, max: 50, group: "Retrieval tuning", advanced: true },
      { key: "metadataRules", label: "Metadata rules", type: "metadata_rules", group: "Retrieval tuning", advanced: true },
      { key: "citationHoldEnabled", label: "Hold the answer until it cites a source", type: "boolean", help: "Answers stream immediately when off; an answer with no citations is still shown and flagged in Quality.", defaultValue: true, group: "Grounded evidence", advanced: true },
      { key: "temporalStructuredLookupEnabled", label: "Temporal structured lookup", type: "boolean", help: "When a question names a date or period, also fetch the documents dated in it, closest to the question first; when someone asks what's coming up without naming an event, fetch upcoming ones. Needs dateFrom/dateTo dates on documents, from their metadata or from metadata extraction.", defaultValue: true, group: "Temporal retrieval", advanced: true },
      { key: "temporalBoostUpcomingEnabled", label: "Upcoming event boost", type: "boolean", help: "Rank documents dated in the period a question names above the rest, or, for an event-date question that names no period, ongoing and upcoming events.", defaultValue: true, group: "Temporal retrieval", advanced: true },
      { key: "temporalDeterministicSortEnabled", label: "Deterministic temporal sort", type: "boolean", help: "Present event evidence in date order (soonest first, events in the period the question names first) for event-date questions and questions that name a period, instead of relying on the model to order them.", defaultValue: true, group: "Temporal retrieval", advanced: true },
      { key: "queryRewriteEnabled", label: "Query rewrite", type: "boolean", help: "Rewrite the user message into search queries before retrieval.", defaultValue: true, group: "Query rewrite", advanced: true },
      { key: "semanticRewriteInstructions", label: "Semantic rewrite instructions", type: "textarea", help: "Instructions used to rewrite the user message into the semantic (vector) search query. Replaces the default; leave empty to keep the default shown.", defaultValue: "Preserve product identifiers.", dependsOnKey: "queryRewriteEnabled", group: "Query rewrite", advanced: true },
      { key: "lexicalRewriteInstructions", label: "Lexical rewrite instructions", type: "textarea", help: "Instructions used to rewrite the user message into the lexical (keyword) search query. Replaces the default; leave empty to keep the default shown.", defaultValue: "Produce a concise keyword-style query.", dependsOnKey: "queryRewriteEnabled", group: "Query rewrite", advanced: true },
      { key: "suggestedQuestionsEnabled", label: "Suggested questions", type: "boolean", help: "Offer follow-up question suggestions after each answer.", defaultValue: true, group: "Suggested questions" },
      { key: "suggestedQuestionsCount", label: "Suggested questions count", type: "number", help: "How many follow-up questions to suggest.", defaultValue: 4, dependsOnKey: "suggestedQuestionsEnabled", min: 1, max: 4, group: "Suggested questions" },
    ],
    outcomeVocabulary: ["found", "empty"],
    supportedInvocationModes: ["default_answer", "routine_named", "agent_selectable"],
    defaultInvocationMode: "default_answer",
    executorAdapter: "retrieval.answer",
    targets: [
      { id: "11111111-1111-4111-8111-111111111111", label: "Course guide", status: "ready" },
      { id: "22222222-2222-4222-8222-222222222222", label: "Release notes", status: "ready" },
    ],
    available: true,
    unavailableReason: null,
  },
  {
    id: "mcp_tool",
    storedKind: "external_mcp",
    targetKind: "mcp_connection",
    requiresTarget: true,
    inputSchema: { source: "discovered" },
    settingsFields: [],
    outcomeVocabulary: ["completed", "failed"],
    supportedInvocationModes: ["routine_named", "agent_selectable"],
    defaultInvocationMode: "routine_named",
    executorAdapter: "external_mcp",
    targets: [],
    available: false,
    unavailableReason: "no_connection",
  },
  {
    id: "email",
    storedKind: "customer_email",
    targetKind: "customer_email_connection",
    requiresTarget: true,
    inputSchema: { source: "static", schema: { fields: ["to", "cc", "subject", "bodyText", "bodyHtml", "replyTo"], required: ["to", "subject", "bodyText"] } },
    settingsFields: [
      {
        key: "mode",
        label: "Mode",
        type: "select",
        options: [
          { value: "draft", label: "Draft" },
          { value: "send", label: "Send" },
        ],
      },
    ],
    outcomeVocabulary: ["drafted", "sent", "missing_input", "disabled_connection", "needs_reauth", "provider_rejected", "failed"],
    supportedInvocationModes: ["routine_named", "agent_selectable"],
    defaultInvocationMode: "routine_named",
    executorAdapter: "customer_email",
    targets: [{ id: "99999999-9999-4999-8999-000000000001", label: "Support outbound", status: "authorized" }],
    available: true,
    unavailableReason: null,
  },
  {
    id: "slack_post",
    storedKind: "slack",
    targetKind: "slack_installation",
    requiresTarget: true,
    inputSchema: { source: "static", schema: { fields: ["channelId", "text", "threadTs"], required: ["channelId", "text"] } },
    settingsFields: [],
    outcomeVocabulary: ["enqueued", "missing_input", "failed"],
    supportedInvocationModes: ["routine_named", "agent_selectable"],
    defaultInvocationMode: "routine_named",
    executorAdapter: "slack",
    targets: [],
    available: false,
    unavailableReason: "no_connection",
  },
  {
    id: "webhook_call",
    storedKind: "webhook",
    targetKind: "webhook_destination",
    requiresTarget: true,
    inputSchema: { source: "static", schema: { fields: ["payload"], required: ["payload"] } },
    settingsFields: [],
    outcomeVocabulary: ["delivered", "failed"],
    supportedInvocationModes: ["routine_named", "agent_selectable"],
    defaultInvocationMode: "routine_named",
    executorAdapter: "webhook",
    targets: [{ id: "33333333-3333-4333-8333-333333333333", label: "crm-leads", status: "available" }],
    available: true,
    unavailableReason: null,
  },
  {
    id: "notify",
    storedKind: "notify",
    targetKind: "notify_delivery",
    requiresTarget: false,
    inputSchema: { source: "static", schema: { fields: ["message", "email"], required: ["message"] } },
    settingsFields: [
      { key: "delivery.recipientEmails", label: "Recipient emails", type: "string_list", group: "Delivery" },
      { key: "delivery.webhook.url", label: "Webhook URL", type: "text", group: "Delivery" },
    ],
    outcomeVocabulary: ["delivered", "failed"],
    supportedInvocationModes: ["routine_named", "agent_selectable"],
    defaultInvocationMode: "routine_named",
    executorAdapter: "notify",
    targets: [],
    available: true,
    unavailableReason: null,
  },
];

const emptyCrawlJobs = {
  jobs: [],
  total: 0,
  nextCursor: null,
  hasMore: false,
};

const establishedWorkspaceSetupState = () => ({
  purpose: null,
  dismissed: true,
  skippedSteps: [],
  shouldShowFirstRun: false,
  hasDirectivesOrRoutines: true,
  hasNotifyDestination: false,
  hasNotifyDeliveryConfirmed: false,
  hasCredential: true,
});

const buildWorkspaceSummary = (input: {
  documentList: unknown;
  historyList: unknown;
}) => {
  const documentList = input.documentList as {
    documents?: Array<{ ragStatus?: string; status?: string; metadata?: Record<string, unknown> }>;
    total?: number;
  };
  const historyList = input.historyList as { total?: number };
  const documents = Array.isArray(documentList.documents) ? documentList.documents : [];
  const documentCount = documentList.total ?? documents.length;
  const readyDocumentCount = documents.filter((document) => document.ragStatus === "processed" || document.status === "ready").length;
  const pendingDocumentCount = Math.max(0, documentCount - readyDocumentCount);
  const sampleDocumentSlugs = documents
    .filter((document) => document.metadata?.sampleDocument === true)
    .map((document) => document.metadata?.sampleSlug)
    .filter((value): value is string => typeof value === "string");
  const conversationCount = historyList.total ?? 0;

  return {
    documentCount,
    readyDocumentCount,
    pendingDocumentCount,
    sampleDocumentCount: sampleDocumentSlugs.length,
    sampleDocumentSlugs,
    conversationCount,
    hasDocuments: documentCount > 0,
    hasPendingDocuments: pendingDocumentCount > 0,
    hasReadyDocuments: readyDocumentCount > 0,
    hasCompletedChat: conversationCount > 0,
    sampleDocumentsImported: sampleDocumentSlugs.length > 0,
    websiteCrawlerEnabled: true,
    setup: establishedWorkspaceSetupState(),
    llmConfigured: true,
  };
};

const qualityMetric = (count: number, denominator: number) => ({
  count,
  denominator,
  rate: denominator === 0 ? null : count / denominator,
});

/**
 * Quality health rollup. Every window sits well above the dashboard's
 * MIN_RATE_SAMPLE floor so rates and deltas render by default; a spec that wants
 * the "too few to rate" path passes its own thin payload via `qualityStats`.
 */
export const baseQualityStats = () => ({
  range: "30d" as const,
  filters: {},
  current: {
    from: "2026-03-27T00:00:00.000Z",
    to: "2026-04-26T00:00:00.000Z",
    turnCount: 600,
    grounded: qualityMetric(420, 480),
    negativeFeedback: qualityMetric(24, 120),
    skillFailures: qualityMetric(12, 600),
  },
  previous: {
    from: "2026-02-25T00:00:00.000Z",
    to: "2026-03-27T00:00:00.000Z",
    turnCount: 500,
    grounded: qualityMetric(391, 460),
    negativeFeedback: qualityMetric(39, 130),
    skillFailures: qualityMetric(20, 500),
  },
  buckets: Array.from({ length: 30 }, (_, index) => ({
    date: `2026-04-${String(index + 1).padStart(2, "0")}`,
    turnCount: 12 + index,
    grounded: qualityMetric(10 + index, 14 + index),
    negativeFeedback: qualityMetric(1, 6),
    skillFailures: qualityMetric(index % 3, 12 + index),
  })),
  backlog: {
    negative_feedback: 7,
    grounding_gaps: 3,
    skill_failures: 2,
    unmet_directives: 1,
  },
  resolutionBreakdown: [],
  voice: null,
});

/** Account usage summary for a conversation-metered enterprise account, under 80% used. */
export const baseAccountUsageSummary = () => ({
  accountId,
  profile: {
    key: "satellite",
    displayName: "Satellite",
    monthlyAnswerLimit: null,
    storedDocumentLimit: 10000,
    storedIndexedByteLimit: 20971520,
    monthlyIndexedByteLimit: 41943040,
    monthlyConversationLimit: 1000,
    repliesPerConversation: 10,
    createdAt: nowIso,
    updatedAt: nowIso,
  },
  monthlyAnswers: {
    periodStart: "2026-04-01",
    resetAt: "2026-05-01T00:00:00.000Z",
    used: 0,
    limit: null,
  },
  storedDocuments: { used: 12, limit: 10000 },
  storedIndexedBytes: { used: 1048576, limit: 20971520 },
  monthlyIndexedBytes: {
    periodStart: "2026-04-01",
    resetAt: "2026-05-01T00:00:00.000Z",
    used: 65536,
    limit: 41943040,
  },
  monthlyConversations: {
    periodStart: "2026-04-01",
    resetAt: "2026-05-01T00:00:00.000Z",
    used: 400,
    limit: 1000,
    credits: 0,
    capacity: 1000,
    grace: { limit: 100, borrowed: 0 },
    level: "ok" as const,
    byKind: { conversation: 380, copilot: 15, test_run: 5, pulse_report: 0, page_read: 0 },
  },
  monthlyVoice: {
    periodStart: "2026-04-01",
    resetAt: "2026-05-01T00:00:00.000Z",
    seconds: 0,
    platformSeconds: 0,
    balanceSeconds: 0,
  },
});

const baseAutoTopUp = () => ({
  available: true,
  enabled: false,
  maxPacksPerMonth: 3,
  maxPacksPerMonthLimit: 10,
  packsThisPeriod: 0,
  disabledReason: null as "payment_failed" | null,
  disabledAt: null as string | null,
});

export const baseBillingSummary = () => ({
  configured: true,
  planId: "satellite",
  planName: "Satellite",
  status: "active" as const,
  hasCustomer: true,
  interval: "month" as const,
  currentPeriodEnd: "2026-05-01T00:00:00.000Z",
  upgradePlanId: "planet",
  topUpAvailable: true,
  autoTopUp: baseAutoTopUp(),
  voiceMinutes: { available: true, autoTopUp: baseAutoTopUp() },
});

export const basePlanCatalog = () => ({
  currency: "EUR",
  plans: [
    { id: "comet", name: "Comet", priceCents: 0, annualPriceCents: null, interval: "month" as const, monthlyConversations: 50, storedBytes: 10485760, monthlyIndexedBytes: 20971520, documents: 2000, models: "managed" as const, support: "community" as const, stripe: null, voiceMinutes: false },
    { id: "satellite", name: "Satellite", priceCents: 14900, annualPriceCents: 149000, interval: "month" as const, monthlyConversations: 1000, storedBytes: 20971520, monthlyIndexedBytes: 41943040, documents: 10000, models: "managed" as const, support: "email" as const, stripe: { monthLookupKey: "satellite_month", yearLookupKey: "satellite_year" }, voiceMinutes: true },
    { id: "planet", name: "Planet", priceCents: 57900, annualPriceCents: 579000, interval: "month" as const, monthlyConversations: 5000, storedBytes: 104857600, monthlyIndexedBytes: 209715200, documents: 50000, models: "byok" as const, support: "priority" as const, stripe: { monthLookupKey: "planet_month", yearLookupKey: "planet_year" }, voiceMinutes: true },
  ],
  defaultPlanId: "comet",
  selfServeCeilingPlanId: "planet",
  topUp: { conversations: 300, priceCents: 5000, stripeLookupKey: "topup_300" },
  voiceMinutes: { packMinutes: 250, packPriceCents: 5000, stripeLookupKey: "voice_minutes_250" },
});

/** The default agent's voice connection as the mocked backend holds it; see `voiceConnection` below. */
type VoiceConnectionFixture = {
  vendorKey?: ApiSchemas["AgentVoiceConnection"]["vendorKey"];
  platformVoice?: boolean;
  connectAvailable?: boolean;
  managedVendorAgentId?: string | null;
  connectVendorAgentId?: string;
  connectRegion?: NonNullable<ApiSchemas["AgentVoiceConnection"]["region"]>;
  connectFailure?: { status: number; code: string };
  vendorAgentLeftOnDisconnect?: boolean;
};

type VoiceVendorAccount = ApiSchemas["AgentVoiceConnection"]["vendorAccount"];

export const installDashboardApiMocks = async (
  page: Page,
  options: {
    platformSettings?: PlatformSettingsFixture;
    retrievalDefaults?: RetrievalDefaultsFixture;
    documentList?: unknown;
    documentDetails?: Record<string, Record<string, unknown>>;
    settingsUpdates?: unknown[];
    workspaceSummary?: unknown;
    historyList?: unknown;
    historyItems?: unknown;
    searchHistory?: unknown;
    documentSources?: unknown;
    conversationDetail?: unknown;
    conversationDetails?: Record<string, unknown>;
    /** GET /history/visitors/{visitorId}/conversations response, keyed by visitorId (spec 1277). */
    visitorConversations?: Record<string, unknown>;
    /** Every `POST /agents/:id/test-executions` body, in order. */
    testExecutionRequests?: unknown[];
    pendingDecisions?: ApiSchemas["PendingApprovalDecision"][];
    conversationTailResponses?: ApiSchemas["ChatConversationTail"][];
    takeOverConversationResponse?: ApiSchemas["ConversationOwnershipResponse"];
    handBackConversationResponse?: ApiSchemas["ConversationOwnershipResponse"];
    /** GET /conversations/operators: the teammates a conversation can be handed to. */
    conversationOperators?: ApiSchemas["ConversationOperator"][];
    /** Every `POST /conversations/:id/transfer` body, in order. */
    transferRequests?: TransferRequestFixture[];
    /** Transfer targets the backend no longer accepts: a transfer to one returns 404. */
    ineligibleTransferTargets?: string[];
    /** GET /conversations/recently-closed, newest first; a hand-back adds its conversation to the front. */
    recentlyClosed?: ApiSchemas["RecentlyClosedInboxItem"][];
    humanReplyResponse?: ApiSchemas["HumanReplyMessageResponse"];
    resolveDecisionResponse?: unknown;
    agentUpdates?: unknown[];
    /** Merged over the default agent's settings before the first request. */
    agentSettingsOverrides?: Partial<ApiSchemas["ConversationAgent"]>;
    /**
     * More agents beside the default one: each is listed by GET /agents and served on GET/PUT
     * /agents/:id from its own settings; every route under /agents/:id/ answers as the default
     * agent's. `readGate` holds GET /agents/:id until it resolves; `updates` collects PUT bodies.
     */
    extraAgents?: Array<{
      settings: Partial<ApiSchemas["ConversationAgent"]> & { id: string };
      readGate?: Promise<void>;
      updates?: unknown[];
    }>;
    directiveUpdates?: DirectiveMutationFixture[];
    directives?: AuthoredDirectiveDraftFixture[];
    builtIns?: BuiltInDirectiveFixture[];
    contextVariables?: ContextVariableFixture[];
    contextVariableEnablements?: AgentContextVariableEnablementFixture[];
    contextVariableRequests?: ContextVariableRequestFixture[];
    routineUpdates?: RoutineMutationFixture[];
    routines?: RoutineFixture[];
    routineDraftAssist?: RoutineDraftAssistFixture;
    webhookDestinations?: WebhookDestinationFixture[];
    webhookDestinationUpdates?: WebhookDestinationMutationFixture[];
    requestLog?: string[];
    providerEncryptionConfigured?: boolean;
    /** What `GET /agents/:id` says of the agent's voice readiness. Defaults to the voice channel missing. */
    voiceCallReadiness?: ApiSchemas["VoiceCallReadiness"];
    /**
     * The default agent's managed voice runtime (`/agents/:id/voice/connection`) and voice switch
     * (`/agents/:id/voice/channel`). `managedVendorAgentId` is the vendor agent Radioso maintains; a
     * bound runtime naming another reads as set up outside Radioso. Connect, and switching voice on
     * with nothing bound, binds `connectVendorAgentId` in `connectRegion`, or answers `connectFailure`;
     * switching on with no usable key stored answers the key's own failure. Disconnect turns voice
     * off. Storing an
     * ElevenLabs key under Settings → Providers makes `vendorKey` stored. `platformVoice`: the
     * workspace's plan includes calls on Radioso's own ElevenLabs account, so with no key stored
     * Connect and switching on bind there and need no key. Defaults to no key stored, no platform
     * voice and no managed agent.
     */
    voiceConnection?: VoiceConnectionFixture;
    /** Every `POST`/`DELETE /agents/:id/voice/connection`, as `METHOD`. */
    voiceConnectionRequests?: string[];
    /** The `enabled` of every `PUT /agents/:id/voice/channel`. */
    voiceChannelSwitches?: boolean[];
    providerCredentialUpdates?: Array<{ method: "PUT" | "DELETE"; provider: string; body?: unknown }>;
    llmModelUpdates?: Array<unknown>;
    /** Per capability, the model the plan runs instead of the preference. Defaults to none. */
    llmManagedModels?: Partial<Record<"chat" | "rewrite" | "rerank", { provider: string; model: string } | null>>;
    /** Per capability, the stored model preference. Defaults to none. */
    llmModels?: Partial<Record<"chat" | "rewrite" | "rerank", { provider: string; model: string } | null>>;
    /**
     * Per provider, the catalog models the deployment's shared key runs. Defaults to the whole
     * catalog; a provider the workspace stores its own key for runs the whole catalog, as on the backend.
     */
    runnableModelsByProvider?: Partial<Record<"openai" | "openai-compatible" | "gemini" | "claude", string[]>>;
    ingestionSettings?: IngestionSettingsFixture;
    ingestionSettingsUpdates?: unknown[];
    ingestionSettingsUpdateError?: string;
    documentTypeCatalog?: DocumentTypeCatalogFixture;
    documentTypeCatalogUpdates?: unknown[];
    /** Rejects the first PUT with 409 and the current revision, as a concurrent save does. */
    documentTypeCatalogStaleRevision?: boolean;
    embeddingCoverage?: EmbeddingCoverageFixture;
    usageTrends?: unknown;
    messageUsage?: unknown;
    messageUsageNextPage?: unknown;
    messageUsageLoadMoreDelayMs?: number;
    internalUsage?: unknown;
    qualityStats?: unknown;
    accountUsageSummary?: unknown;
    billingSummary?: unknown;
    planCatalog?: unknown;
    billingCheckoutUrl?: string;
    billingPortalUrl?: string;
    billingRequests?: Array<{ method: "GET" | "POST" | "PUT"; path: string; body?: unknown }>;
    mcpConnections?: McpConnectionFixture[];
    mcpDiscoveredTools?: DiscoveredMcpToolFixture[];
    mcpConnectionRequests?: string[];
    agentChannelCredentials?: AgentChannelCredentialFixture[];
    agentChannelCredentialRequests?: Array<{ method: "GET" | "POST"; path: string; body?: unknown }>;
    mcpHealth?: { enabled: boolean; standalone: boolean; path: string };
    emailSkills?: CustomerEmailSkillFixture[];
    emailActivity?: CustomerEmailActivityFixture[];
    slackStatus?: SlackInstallStatusFixture;
    slackBinding?: SlackBindingFixture;
    slackBindings?: SlackBindingFixture[];
    slackManifest?: SlackManifestFixture;
    slackSkills?: SlackSkillFixture[];
    slackRequests?: Array<{ method: string; path: string; body?: unknown }>;
    skillCapabilities?: SkillCapabilityFixture[];
    agentSkills?: AgentSkillFixture[];
    agentSkillRequests?: Array<{ method: string; path: string; body?: unknown }>;
    routineSkillCatalog?: RoutineSkillCatalogFixture;
    operatorNoticeDestinations?: OperatorNoticeDestinations;
    /** What GET /notification-deliveries returns, newest first; the mock pages it by the cursor it hands out. */
    notificationDeliveries?: NotificationDelivery[];
    notificationDeliveryRequests?: string[];
    /** Records each POST to resend a recipient confirmation; the mock answers it with `confirmationResendSent`. */
    confirmationResends?: Array<{ agentId: string; email: string }>;
    confirmationResendSent?: boolean;
  } = {},
) => {
  let platformSettings = options.platformSettings ?? basePlatformSettings();
  const retrievalDefaults = options.retrievalDefaults ?? baseRetrievalDefaults();
  let ingestionSettings = options.ingestionSettings ?? baseIngestionSettings();
  let documentTypeCatalog = options.documentTypeCatalog ?? baseDocumentTypeCatalog();
  const documentTypeCatalogUpdates = options.documentTypeCatalogUpdates;
  let documentTypeCatalogStaleRevisionPending = options.documentTypeCatalogStaleRevision ?? false;
  let agentPublicIdCounter = 0;
  const nextAgentPublicId = (): string => {
    agentPublicIdCounter += 1;
    return `ag_${String(agentPublicIdCounter).padStart(22, "m")}`;
  };
  let agentSettings = { ...buildDefaultAgentSettings(platformSettings), ...options.agentSettingsOverrides };
  const extraAgents = (options.extraAgents ?? []).map((extra) => ({ ...extra, current: { ...agentSettings, ...extra.settings } }));
  let agentRevisionState = baseAgentRevisionState();
  let agentGreetingDraft: ApiSchemas["AgentGreetingDraft"] = { exactWordsEnabled: false, exactContent: null };
  let nextTestExecutionIndex = 1;
  const testExecutions = new Map<string, {
    id: string;
    generation: number;
    mode: "single" | "compare";
    skillEffects: "suppressed" | "allowed";
    sides: Array<{
      id: string;
      revision: AgentRevisionSummaryFixture;
      conversationId: string;
      state: string;
      retryable: boolean;
      history: Array<{ turnId: string; role: "user" | "assistant"; content: string; messageId: string; attemptId: string; createdAt: string }>;
    }>;
  }>();
  let channelsLifecycle = buildDefaultChannelsLifecycle(platformSettings);
  const providerEncryptionConfigured = options.providerEncryptionConfigured ?? true;
  const providerCredentials: Record<string, { updatedAt: string; residency: string } | null> = {
    openai: null,
    "openai-compatible": null,
    gemini: null,
    claude: null,
  };
  const providerCredentialUpdates = options.providerCredentialUpdates;
  const knownModelsByProvider = {
    openai: ["gpt-5.2", "gpt-5-mini"],
    "openai-compatible": [],
    gemini: [
      "gemini-3.5-flash",
      "gemini-3.1-flash-lite",
      "gemini-3-flash-preview",
      "gemini-flash-latest",
      "gemini-2.5-flash",
      "gemini-2.5-pro",
      "gemini-2.5-flash-lite",
    ],
    claude: ["claude-opus-4-7", "claude-sonnet-4-6", "claude-sonnet-4-5"],
  };
  let llmModels: {
    chat: { provider: string; model: string } | null;
    rewrite: { provider: string; model: string } | null;
    rerank: { provider: string; model: string } | null;
  } = {
    chat: options.llmModels?.chat ?? null,
    rewrite: options.llmModels?.rewrite ?? null,
    rerank: options.llmModels?.rerank ?? null,
  };
  const runnableModelsByProvider = () => Object.fromEntries(
    Object.entries(knownModelsByProvider).map(([provider, catalog]) => [
      provider,
      providerCredentials[provider]
        ? catalog
        : options.runnableModelsByProvider?.[provider as keyof typeof knownModelsByProvider] ?? catalog,
    ]),
  );
  const llmModelUpdates = options.llmModelUpdates;
  const llmManagedModels = {
    chat: options.llmManagedModels?.chat ?? null,
    rewrite: options.llmManagedModels?.rewrite ?? null,
    rerank: options.llmManagedModels?.rerank ?? null,
  };
  const documents = options.documentList ?? documentListResponse;
  const settingsUpdates = options.settingsUpdates;
  const ingestionSettingsUpdates = options.ingestionSettingsUpdates;
  const agentUpdates = options.agentUpdates;
  const voiceConnection: VoiceConnectionFixture & { connectedAccount?: VoiceVendorAccount } = { ...options.voiceConnection };
  /** The account Connect chooses: the workspace's stored key wins, else Radioso's when the plan includes it. */
  const accountToConnect = (): VoiceVendorAccount =>
    (voiceConnection.vendorKey ?? "missing") === "missing" && voiceConnection.platformVoice ? "platform" : "workspace";
  /** `AgentVoiceConnection` for the default agent, as its voice is stored now. */
  const voiceConnectionStatus = () => {
    const bound = agentSettings.voice?.runtime ?? null;
    const state = bound === null ? "not_connected" as const : bound.agentId === voiceConnection.managedVendorAgentId ? "connected" as const : "connected_externally" as const;
    return {
      vendor: "elevenlabs" as const,
      state,
      vendorAccount: state === "connected" ? voiceConnection.connectedAccount ?? "workspace" : state === "not_connected" ? accountToConnect() : "workspace" as const,
      region: bound?.region ?? null,
      vendorKey: voiceConnection.vendorKey ?? "missing",
      connectAvailable: voiceConnection.connectAvailable ?? true,
      runtime: bound,
      enabled: agentSettings.voice?.enabled ?? false,
    };
  };
  let directives: AuthoredDirectiveFixture[] = (options.directives ?? []).map(buildDirective);
  const builtIns = options.builtIns ?? baseBuiltInDirectives();
  let nextDirectiveIndex = 1;
  const directiveUpdates = options.directiveUpdates;
  let contextVariables = options.contextVariables ?? [];
  let contextVariableEnablements = options.contextVariableEnablements ?? [];
  let nextContextVariableIndex = contextVariables.length + 1;
  let nextContextVariableEnablementIndex = contextVariableEnablements.length + 1;
  const contextVariableRequests = options.contextVariableRequests;
  let routines = options.routines ?? [];
  let nextRoutineIndex = 1;
  const routineUpdates = options.routineUpdates;
  const emailSkills = options.emailSkills ?? [];
  const emailActivity = options.emailActivity ?? [];
  const slackReady = { configured: true, missingEnvVars: [] };
  let slackStatus = { readiness: slackReady, ...(options.slackStatus ?? { status: "not_configured" as const }) };
  let slackBinding = options.slackBinding ?? {
    channelId: null,
    answeringAgentId: null,
    escalationChannelId: null,
    gapEscalationEnabled: false,
    respondMode: "mention" as const,
  };
  let slackBindings = options.slackBindings ?? [slackBinding];
  const slackManifest = options.slackManifest ?? {
    manifest: {
      display_information: { name: "Radioso" },
      oauth_config: {
        redirect_urls: ["https://self-host.example.com/api/v1/oauth/callback/slack"],
        scopes: {
          bot: ["app_mentions:read", "chat:write", "im:history", "im:read", "im:write"],
        },
      },
      settings: {
        event_subscriptions: {
          request_url: "https://self-host.example.com/api/connectors/slack/events",
          bot_events: ["app_mention", "message.im"],
        },
      },
    },
    requiredEnvVars: ["SLACK_OAUTH_CLIENT_ID", "SLACK_OAUTH_CLIENT_SECRET", "SLACK_SIGNING_SECRET"],
  };
  let slackSkills = options.slackSkills ?? [];
  let nextSlackSkillIndex = slackSkills.length + 1;
  const skillCapabilities = options.skillCapabilities ?? baseSkillCapabilities();
  let agentSkills = options.agentSkills ?? [];
  let nextAgentSkillIndex = agentSkills.length + 1;
  const platformAnswerSkills = [
    { owner: "platform", name: "clarification.answer", displayName: "Clarification answer", description: "Ask for the detail needed to answer." },
    { owner: "platform", name: "retrieval.answer", displayName: "Retrieval answer", description: "Answer from workspace documents." },
    { owner: "platform", name: "direct.answer", displayName: "Direct answer", description: "Answer without retrieval." },
  ];
  const routineSkillCatalog = options.routineSkillCatalog ?? [];
  const operatorNoticeDestinations: OperatorNoticeDestinations = options.operatorNoticeDestinations ?? {
    default: { skillName: null, via: "workspace_owner", recipientEmails: ["owner@example.com"], recipients: [{ email: "owner@example.com", state: "confirmed" }], recipientsFromWorkspaceOwner: true, webhookConfigured: false },
    skills: [],
    dailyEmailAllowance: null,
  };
  let webhookDestinations = options.webhookDestinations ?? [];
  let nextWebhookDestinationIndex = webhookDestinations.length + 1;
  const mcpConnections = options.mcpConnections ?? [];
  const mcpDiscoveredTools = options.mcpDiscoveredTools ?? [];
  const mcpConnectionRequests = options.mcpConnectionRequests;
  let nextMcpConnectionIndex = mcpConnections.length + 1;
  let agentChannelCredentials = options.agentChannelCredentials ?? [];
  const agentChannelCredentialRequests = options.agentChannelCredentialRequests;
  let nextAgentChannelCredentialIndex = agentChannelCredentials.length + 1;
  const webhookDestinationUpdates = options.webhookDestinationUpdates;
  const accountUsageSummary = options.accountUsageSummary ?? baseAccountUsageSummary();
  const billingSummary = options.billingSummary ?? baseBillingSummary();
  const planCatalog = options.planCatalog ?? basePlanCatalog();
  const billingCheckoutUrl = options.billingCheckoutUrl ?? `/w/${workspaceKey}/usage?billing=success`;
  const billingPortalUrl = options.billingPortalUrl ?? `/w/${workspaceKey}/usage?billing=success`;
  const billingRequests = options.billingRequests;
  const coherenceFor = (directive: AuthoredDirectiveFixture): ApiSchemas["DirectiveCoherenceVerdict"] => {
    // Mirrors the backend: a disabled directive is not checked at all, so disabling one
    // always comes back coherent regardless of what would otherwise conflict.
    if (!directive.enabled) {
      return {
        coherent: true,
        conflicts: [],
        rationale: "Skipped: this directive is disabled and was not checked.",
      };
    }
    const hasConflict =
      (directive.name.toLowerCase().includes("conflict") || directive.action.toLowerCase().includes("verbose")) &&
      directive.excludes.length === 0;
    if (!hasConflict) {
      return {
        coherent: true,
        conflicts: [],
        rationale: "No conflicts were detected.",
      };
    }

    const authoredConflict = directives.find((item) => item.id !== directive.id);
    return {
      coherent: false,
      conflicts: authoredConflict
        ? [{
            directiveId: authoredConflict.id,
            directiveName: authoredConflict.name,
            reason: "Both directives steer answer behavior in opposite directions.",
          }]
        : [{
            directiveName: "concise-readable-formatting",
            reason: "Both directives steer answer length in opposite directions.",
          }],
      rationale: "The saved directive may conflict with a formatting rule.",
    };
  };
  const historyList = options.historyList ?? {
    conversations: [],
    total: 0,
    nextCursor: null,
    hasMore: false,
  };
  const searchHistory = options.searchHistory ?? emptySearchHistory;
  let conversationDetail = options.conversationDetail;
  const conversationDetails = new Map<string, unknown>(Object.entries(options.conversationDetails ?? {}));
  const visitorConversations = new Map<string, unknown>(Object.entries(options.visitorConversations ?? {}));
  if (
    conversationDetail &&
    typeof conversationDetail === "object" &&
    "conversationId" in conversationDetail &&
    typeof conversationDetail.conversationId === "string"
  ) {
    conversationDetails.set(conversationDetail.conversationId, conversationDetail);
  }
  let pendingDecisions = options.pendingDecisions ?? [];
  const conversationTailResponses = [...(options.conversationTailResponses ?? [])];
  // Conversation activity the ownership mocks record, as the backend would: each transfer and
  // hand-back adds an event to its conversation's detail, and a hand-back closes the handoff.
  const recentlyClosed: ApiSchemas["RecentlyClosedInboxItem"][] = [...(options.recentlyClosed ?? [])];
  let activitySequence = 0;
  const teammate = (userId: string) => ({
    userId,
    label: (options.conversationOperators ?? []).find((operator) => operator.userId === userId)?.label ?? "Test Operator",
  });
  const activityOf = (detail: unknown): ApiSchemas["ConversationActivityEntry"][] =>
    detail && typeof detail === "object" && Array.isArray((detail as { activity?: unknown }).activity)
      ? (detail as { activity: ApiSchemas["ConversationActivityEntry"][] }).activity
      : [];
  const activityEntry = (
    entry: Pick<ApiSchemas["ConversationActivityEntry"], "kind" | "actor"> & Partial<ApiSchemas["ConversationActivityEntry"]>,
  ): ApiSchemas["ConversationActivityEntry"] => {
    activitySequence += 1;
    return {
      id: `00000000-0000-4000-8000-${String(activitySequence).padStart(12, "0")}`,
      createdAt: new Date(Date.parse(nowIso) + activitySequence * 1000).toISOString(),
      subject: null,
      from: null,
      handoffReason: null,
      decision: null,
      resolution: null,
      assistantMessageId: null,
      ...entry,
    };
  };
  let humanReplyCreated = false;
  type OwnershipFixture = ApiSchemas["ConversationOwnership"];
  const ownershipOf = (conversationId: string): OwnershipFixture | undefined => {
    const detail = conversationDetails.get(conversationId) ?? conversationDetail;
    return (detail as { ownership?: OwnershipFixture } | undefined)?.ownership;
  };
  // Takes the conversation for the signed-in teammate: a takeover, or a reply to a conversation
  // nobody holds. Every read of it afterwards shows the claim.
  const claimConversation = (conversationId: string): ApiSchemas["ConversationOwnershipResponse"] => {
    const response = options.takeOverConversationResponse ?? {
      ownership: {
        conversationId,
        workspaceId,
        state: "human_owned",
        ownerAccountId: accountId,
        ownerUserId: currentUserId,
        ownerDisplayName: "Test Operator",
        reason: null,
        version: 2,
        takenOverAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    };
    if (conversationDetail && typeof conversationDetail === "object") {
      conversationDetail = {
        ...conversationDetail,
        ownership: response.ownership,
      };
    }
    const activeConversationDetail = conversationDetails.get(conversationId);
    if (activeConversationDetail && typeof activeConversationDetail === "object") {
      conversationDetails.set(conversationId, {
        ...activeConversationDetail,
        ownership: response.ownership,
      });
    }
    if (conversationTailResponses[0] && conversationTailResponses[0].messages.length === 0) {
      conversationTailResponses[0] = {
        ...conversationTailResponses[0],
        ownership: response.ownership,
      };
    }
    return response;
  };
  const documentSources = options.documentSources ?? emptyDocumentSources;
  const historyItems = options.historyItems ?? {
    items: Array.isArray((historyList as { conversations?: unknown[] }).conversations)
      ? (historyList as { conversations: Array<{ id: string; updatedAt: string }> }).conversations.map((conversation) => ({
          kind: "chat",
          id: conversation.id,
          sortAt: conversation.updatedAt,
          conversation,
        }))
      : [],
    total: (historyList as { total?: number }).total ?? 0,
    nextCursor: null,
    hasMore: (historyList as { hasMore?: boolean }).hasMore ?? false,
  };
  const workspaceSummary = options.workspaceSummary ?? buildWorkspaceSummary({ documentList: documents, historyList });
  const workspaceSetupState = (workspaceSummary as { setup?: Record<string, unknown> }).setup
    ?? establishedWorkspaceSetupState();
  const usageTrends = options.usageTrends ?? {
    granularity: "day",
    from: "2026-05-28",
    to: "2026-06-26",
    filters: { workspaceId: null, agentId: null },
    buckets: [
      {
        periodStart: "2026-06-01T00:00:00.000Z",
        periodEnd: "2026-06-02T00:00:00.000Z",
        conversationsCreated: 1,
        messages: { total: 2, user: 1, assistant: 1 },
        tokens: { input: 120, output: 80, total: 200 },
      },
      {
        periodStart: "2026-06-02T00:00:00.000Z",
        periodEnd: "2026-06-03T00:00:00.000Z",
        conversationsCreated: 2,
        messages: { total: 4, user: 2, assistant: 2 },
        tokens: { input: 260, output: 140, total: 400 },
      },
    ],
  };
  const messageUsage = options.messageUsage ?? {
    from: "2026-05-28",
    to: "2026-06-26",
    filters: { workspaceId: null },
    items: [
      {
        messageId: "11111111-1111-4111-8111-111111111111",
        conversationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        workspaceId,
        agentId: defaultAgentId,
        content: "A visitor message must never be rendered in Usage.",
        lastOccurredAt: nowIso,
        providers: ["openai"],
        models: ["gpt-5.2", "text-embedding-3-small"],
        operations: [{ surface: "assistant", name: "respond", label: "Assistant response" }],
        attempts: { total: 2, succeeded: 2, failed: 0 },
        quality: { actual: 2, estimated: 0 },
        modelTokens: {
          input: 120,
          completion: 80,
          reasoning: { tokens: null, coverage: "unavailable" },
          visibleOutput: null,
          total: 200,
        },
        embeddingTokens: { input: 40, total: 40, vectors: 1, attempts: 1 },
        unknownHistorical: { total: 0, attempts: 0 },
      },
    ],
    nextCursor: "next-message-page",
  };
  const internalUsage = options.internalUsage ?? {
    from: "2026-05-28",
    to: "2026-06-26",
    filters: { workspaceId: null },
    items: [
      {
        eventId: "22222222-2222-4222-8222-222222222222",
        workspaceId,
        agentId: defaultAgentId,
        occurredAt: nowIso,
        kind: "embedding",
        operation: { surface: "documents", name: "document_enrichment", label: "Metadata generation" },
        provider: "openai",
        model: "text-embedding-3-small",
        status: "succeeded",
        usageQuality: "actual",
        tokens: { input: 80, completion: null, reasoning: null, visibleOutput: null, total: 80 },
        vectorCount: 3,
      },
      {
        eventId: "33333333-3333-4333-8333-333333333333",
        workspaceId,
        agentId: defaultAgentId,
        occurredAt: "2026-04-26T11:00:00.000Z",
        kind: "model",
        operation: { surface: "agent_wizard", name: "analyze_website", label: "Agent setup" },
        provider: "openai",
        model: "gpt-5-mini",
        status: "succeeded",
        usageQuality: "actual",
        tokens: { input: 140, completion: 90, reasoning: 30, visibleOutput: 60, total: 230 },
        vectorCount: null,
      },
    ],
    nextCursor: null,
  };
  const qualityStats = options.qualityStats ?? baseQualityStats();

  await page.route("**/backend/health", async (route) => {
    await json(route, {
      status: "ok",
      mcp: options.mcpHealth ?? { enabled: true, standalone: false, path: "/mcp" },
    });
  });

  await page.route("**/backend/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const requestedPath = url.pathname.replace(/^\/backend\/api\/v1/, "");
    options.requestLog?.push(`${request.method()} ${requestedPath}${url.search}`);

    const extraAgent = extraAgents.find((extra) => requestedPath === `/agents/${extra.settings.id}`);
    if (extraAgent && request.method() === "GET") {
      await extraAgent.readGate;
      await json(route, extraAgent.current);
      return;
    }
    if (extraAgent && request.method() === "PUT") {
      const body = request.postDataJSON() as Partial<typeof agentSettings>;
      extraAgent.updates?.push(body);
      extraAgent.current = { ...extraAgent.current, ...body, updatedAt: nowIso };
      await json(route, extraAgent.current);
      return;
    }
    const extraAgentSubroute = extraAgents.find((extra) => requestedPath.startsWith(`/agents/${extra.settings.id}/`));
    const path = extraAgentSubroute
      ? requestedPath.replace(`/agents/${extraAgentSubroute.settings.id}/`, `/agents/${defaultAgentId}/`)
      : requestedPath;

    if (request.method() === "GET" && path === `/workspace/resolve/${workspaceKey}`) {
      await json(route, {
        workspaceKey,
        workspaceId,
        workspaceName: "Default",
        accountId,
        organizationName: "Radioso Test",
        realtimeEnabled: false,
      });
      return;
    }

    if (request.method() === "GET" && path === "/workspace") {
      await json(route, {
        workspaces: [
          {
            id: workspaceId,
            name: "Default",
            publicRouteKey: workspaceKey,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        ],
      });
      return;
    }

    if (request.method() === "GET" && path === "/workspace/summary") {
      await json(route, { ...workspaceSummary, setup: workspaceSetupState });
      return;
    }

    if (request.method() === "GET" && path === "/workspace/setup-state") {
      await json(route, workspaceSetupState);
      return;
    }

    // No automation has subscribed to this workspace's events unless a spec routes its own list.
    if (request.method() === "GET" && path === "/workspace/event-subscriptions") {
      await json(route, { subscriptions: [] });
      return;
    }

    if (request.method() === "PATCH" && path === "/workspace/setup-state") {
      Object.assign(workspaceSetupState, request.postDataJSON());
      workspaceSetupState.shouldShowFirstRun = workspaceSetupState.dismissed !== true;
      await json(route, workspaceSetupState);
      return;
    }

    if (request.method() === "GET" && path === "/ee/usage-limits/me") {
      await json(route, accountUsageSummary);
      return;
    }

    if (request.method() === "GET" && path === "/ee/billing/me") {
      await json(route, billingSummary);
      return;
    }

    if (request.method() === "GET" && path === "/plans") {
      await json(route, planCatalog);
      return;
    }

    if (request.method() === "POST" && path === "/ee/billing/checkout") {
      const body = request.postDataJSON();
      billingRequests?.push({ method: "POST", path, body });
      await json(route, { url: billingCheckoutUrl });
      return;
    }

    if (request.method() === "POST" && path === "/ee/billing/portal") {
      const body = request.postDataJSON();
      billingRequests?.push({ method: "POST", path, body });
      await json(route, { url: billingPortalUrl });
      return;
    }

    if (request.method() === "PUT" && path === "/ee/billing/auto-top-up") {
      const body = request.postDataJSON();
      billingRequests?.push({ method: "PUT", path, body });
      const summary = billingSummary as ReturnType<typeof baseBillingSummary>;
      const currentAutoTopUp = body.pack === "voice_minutes" ? summary.voiceMinutes.autoTopUp : summary.autoTopUp;
      await json(route, {
        autoTopUp: {
          ...currentAutoTopUp,
          enabled: body.enabled,
          maxPacksPerMonth: body.maxPacksPerMonth,
          ...(body.enabled ? { disabledReason: null, disabledAt: null } : {}),
        },
      });
      return;
    }

    if (request.method() === "GET" && path === "/account/accounts") {
      await json(route, {
        accounts: [
          {
            accountId,
            organizationName: "Radioso Test",
            role: "admin",
            status: "active",
          },
        ],
      });
      return;
    }

    if (request.method() === "GET" && path === "/account/usage-trends") {
      await json(route, usageTrends);
      return;
    }

    if (request.method() === "GET" && path === "/account/usage/messages") {
      const isNextPage = Boolean(url.searchParams.get("cursor"));
      if (isNextPage && options.messageUsageLoadMoreDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.messageUsageLoadMoreDelayMs));
      }
      const nextPage = isNextPage
        ? options.messageUsageNextPage ?? { ...(messageUsage as Record<string, unknown>), items: [], nextCursor: null }
        : messageUsage;
      await json(route, nextPage);
      return;
    }

    if (request.method() === "GET" && path === "/account/usage/internal-operations") {
      await json(route, internalUsage);
      return;
    }

    if (request.method() === "GET" && path === "/document") {
      await json(route, documents);
      return;
    }

    if (request.method() === "GET" && path === "/document/sources") {
      await json(route, documentSources);
      return;
    }

    if (request.method() === "GET" && path === "/document/crawl/jobs") {
      await json(route, emptyCrawlJobs);
      return;
    }

    if (request.method() === "GET" && path.startsWith("/document/")) {
      const documentId = path.replace("/document/", "");
      const documentListItems = (documents as { documents?: Array<Record<string, unknown>> }).documents ?? [];
      const summary = options.documentDetails?.[documentId] ?? documentListItems.find((document) => document.id === documentId);
      if (summary) {
        await json(route, {
          ...summary,
          content: (summary as { content?: string }).content ?? "Document content",
        });
        return;
      }
    }

    if (request.method() === "GET" && path === "/document/search/history") {
      await json(route, searchHistory);
      return;
    }

    if ((request.method() === "GET" && path === "/history") || (request.method() === "POST" && path === "/history/query")) {
      // The All lens's search/outcome/agent/site/caller filters are server-side (issue #1126):
      // simulate just enough of that filtering here so an e2e test that types into the
      // toolbar search box exercises a real request round trip, not client-side narrowing.
      // A text search arrives in a POST body; the other filters arrive either way.
      const url = new URL(request.url());
      const body = request.method() === "POST" ? (request.postDataJSON() as Record<string, string | undefined>) : {};
      const filter = (name: string): string | null => body[name] ?? url.searchParams.get(name);
      const q = filter("q");
      const agentId = filter("agentId");
      const sourceOrigin = filter("sourceOrigin");
      const callerKind = filter("callerKind");
      const hasFilter = Boolean(q || agentId || sourceOrigin || callerKind || filter("outcome"));
      const allItems = (historyItems as { items?: Array<Record<string, unknown>> }).items ?? [];
      const filteredItems = !hasFilter ? allItems : allItems.filter((item) => {
        if (item.kind !== "chat") {
          return false;
        }
        const conversation = item.conversation as Record<string, unknown>;
        if (agentId && conversation.agentId !== agentId) {
          return false;
        }
        if (sourceOrigin && conversation.sourceOrigin !== sourceOrigin) {
          return false;
        }
        if (callerKind && conversation.callerKind !== callerKind) {
          return false;
        }
        if (q) {
          const title = typeof conversation.title === "string" ? conversation.title : "";
          const preview = typeof conversation.preview === "string" ? conversation.preview : "";
          const haystack = `${title} ${preview}`.toLowerCase();
          if (!haystack.includes(q.toLowerCase())) {
            return false;
          }
        }
        return true;
      });
      await json(route, hasFilter
        ? { ...historyItems, items: filteredItems, total: filteredItems.length, hasMore: false }
        : historyItems);
      return;
    }

    if (request.method() === "GET" && path === "/history/chat") {
      await json(route, historyList);
      return;
    }

    if (request.method() === "GET" && path === "/agents") {
      await json(route, { agents: [agentSettings, ...extraAgents.map((extra) => extra.current)] });
      return;
    }

    if (request.method() === "GET" && path === "/history/search") {
      await json(route, searchHistory);
      return;
    }

    // A conversation's routine consent records: none, unless a spec routes its own.
    if (request.method() === "GET" && /^\/history\/chat\/[^/]+\/consents$/.test(path)) {
      await json(route, { consents: [] });
      return;
    }

    if (request.method() === "GET" && path.startsWith("/history/chat/") && path.endsWith("/tail")) {
      const conversationId = path.replace("/history/chat/", "").replace("/tail", "");
      const activeConversationDetail = conversationDetails.get(conversationId) ?? conversationDetail;
      const tailResponse =
        !humanReplyCreated && conversationTailResponses.length > 1
          ? conversationTailResponses[0]
          : conversationTailResponses.shift();
      await json(route, tailResponse ?? {
        messages: [],
        cursor: null,
        ownership: (activeConversationDetail as { ownership?: unknown } | undefined)?.ownership,
        activity: (activeConversationDetail as { activity?: unknown } | undefined)?.activity,
      });
      return;
    }

    if (request.method() === "GET" && path.startsWith("/history/chat/")) {
      const conversationId = path.replace("/history/chat/", "");
      const activeConversationDetail = conversationDetails.get(conversationId) ?? conversationDetail;
      if (activeConversationDetail) {
        await json(route, activeConversationDetail);
        return;
      }
    }

    if (request.method() === "GET" && path.startsWith("/history/chat/") && conversationDetail) {
      await json(route, conversationDetail);
      return;
    }

    if (request.method() === "GET" && /^\/history\/visitors\/[^/]+\/conversations$/.test(path)) {
      const visitorId = path.replace("/history/visitors/", "").replace("/conversations", "");
      await json(route, visitorConversations.get(visitorId) ?? {
        conversations: [],
        total: 0,
        nextCursor: null,
        hasMore: false,
      });
      return;
    }

    if (request.method() === "GET" && path === "/decisions") {
      await json(route, { decisions: pendingDecisions });
      return;
    }

    // Quality health rollup. Echoes the requested range so a spec can assert the
    // range control actually refetches with the new window.
    if (request.method() === "GET" && path === "/quality/stats") {
      const requestedRange = url.searchParams.get("range") === "7d" ? "7d" : "30d";
      await json(route, { ...(qualityStats as Record<string, unknown>), range: requestedRange });
      return;
    }

    if (request.method() === "POST" && path.startsWith("/conversations/") && path.endsWith("/takeover")) {
      await json(route, claimConversation(path.replace("/conversations/", "").replace("/takeover", "")));
      return;
    }

    if (request.method() === "GET" && path === "/conversations/operators") {
      await json(route, { operators: options.conversationOperators ?? [] });
      return;
    }

    if (request.method() === "GET" && path === "/conversations/recently-closed") {
      await json(route, { items: recentlyClosed });
      return;
    }

    if (request.method() === "POST" && path.startsWith("/conversations/") && path.endsWith("/transfer")) {
      const conversationId = path.replace("/conversations/", "").replace("/transfer", "");
      const body = request.postDataJSON() as TransferRequestFixture;
      options.transferRequests?.push(body);
      if (options.ineligibleTransferTargets?.includes(body.toUserId)) {
        await json(route, { error: { code: "transfer_target_unavailable", message: "Transfer target not found" } }, 404);
        return;
      }
      const target = (options.conversationOperators ?? []).find((operator) => operator.userId === body.toUserId);
      const activeConversationDetail = conversationDetails.get(conversationId) ?? conversationDetail;
      const currentOwnership = activeConversationDetail && typeof activeConversationDetail === "object"
        ? (activeConversationDetail as { ownership?: ApiSchemas["ConversationOwnership"] }).ownership
        : undefined;
      const ownership: ApiSchemas["ConversationOwnership"] = {
        conversationId,
        workspaceId,
        state: "human_owned",
        ownerAccountId: accountId,
        ownerUserId: body.toUserId,
        ownerDisplayName: target?.label ?? null,
        reason: currentOwnership?.reason ?? null,
        version: body.expectedVersion + 1,
        takenOverAt: currentOwnership?.takenOverAt ?? nowIso,
        createdAt: currentOwnership?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };
      const activity = [...activityOf(activeConversationDetail), activityEntry({
        kind: "reassigned",
        actor: teammate(currentUserId),
        subject: teammate(body.toUserId),
        from: currentOwnership?.ownerUserId ? teammate(currentOwnership.ownerUserId) : null,
      })];
      if (conversationDetail && typeof conversationDetail === "object") {
        conversationDetail = { ...conversationDetail, ownership, activity };
      }
      if (conversationDetails.has(conversationId)) {
        conversationDetails.set(conversationId, { ...(conversationDetails.get(conversationId) as object), ownership, activity });
      }
      await json(route, { ownership });
      return;
    }

    if (request.method() === "POST" && path.startsWith("/conversations/") && path.endsWith("/handback")) {
      const conversationId = path.replace("/conversations/", "").replace("/handback", "");
      const response = options.handBackConversationResponse ?? {
        ownership: {
          conversationId,
          workspaceId,
          state: "ai_owned",
          ownerAccountId: null,
          ownerUserId: null,
          ownerDisplayName: null,
          reason: null,
          version: 3,
          takenOverAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      };
      const handedBack = activityEntry({ kind: "handed_back", actor: teammate(currentUserId) });
      const activeConversationDetail = conversationDetails.get(conversationId);
      const activity = [...activityOf(activeConversationDetail ?? conversationDetail), handedBack];
      if (conversationDetail && typeof conversationDetail === "object") {
        conversationDetail = {
          ...conversationDetail,
          ownership: response.ownership,
          activity,
        };
      }
      if (activeConversationDetail && typeof activeConversationDetail === "object") {
        conversationDetails.set(conversationId, {
          ...activeConversationDetail,
          ownership: response.ownership,
          activity,
        });
      }
      const closed = (activeConversationDetail ?? conversationDetail) as { title?: string | null; messages?: Array<{ content?: string }> } | undefined;
      recentlyClosed.unshift({
        id: handedBack.id,
        conversationId,
        itemKind: "handoff",
        outcome: "handed_back",
        closedAt: handedBack.createdAt,
        closedBy: handedBack.actor,
        decision: null,
        resolution: null,
        assistantMessageId: null,
        title: closed?.title ?? null,
        preview: closed?.messages?.[0]?.content ?? null,
        previewPhotoCount: 0,
      });
      await json(route, response);
      return;
    }

    if (request.method() === "POST" && path.startsWith("/conversations/") && path.endsWith("/reply")) {
      const conversationId = path.replace("/conversations/", "").replace("/reply", "");
      // A reply to a conversation the signed-in teammate does not hold claims it in the same write.
      const current = ownershipOf(conversationId);
      const heldByMe = current?.state === "human_owned" && current.ownerUserId === currentUserId;
      const claim = heldByMe ? null : claimConversation(conversationId);
      humanReplyCreated = true;
      if (conversationTailResponses.length > 1 && conversationTailResponses[0]?.messages.length === 0) {
        conversationTailResponses.shift();
      }
      await json(route, options.humanReplyResponse ?? {
        message: {
          id: "human-reply-1",
          conversationId,
          workspaceId,
          role: "assistant",
          source: "human_agent",
          content: "Human reply",
          createdAt: nowIso,
        },
        ...(claim ? { ownership: claim.ownership } : current ? { ownership: current } : {}),
      }, 201);
      return;
    }

    if (request.method() === "POST" && path.startsWith("/agents/") && path.includes("/decisions/") && path.endsWith("/resolve")) {
      pendingDecisions = pendingDecisions.filter((decision) => !path.includes(`/decisions/${decision.handle}/`));
      await json(route, options.resolveDecisionResponse ?? {
        status: "resolved",
        optionId: "approve",
        conversationId: null,
        resumed: true,
      });
      return;
    }

    if (request.method() === "GET" && path === `/agents/${defaultAgentId}/channels/lifecycle`) {
      await json(route, channelsLifecycle);
      return;
    }

    if (path === `/workspaces/${workspaceId}/slack/install/status` && request.method() === "GET") {
      await json(route, slackStatus);
      return;
    }

    if (path === `/workspaces/${workspaceId}/slack/install/start` && request.method() === "POST") {
      options.slackRequests?.push({ method: request.method(), path });
      slackStatus = {
        status: "connected",
        readiness: slackReady,
        installationId: "99999999-9999-4999-8999-000000000003",
        teamName: "Radioso Test",
        answeringAgentId: defaultAgentId,
      };
      slackBinding = {
        channelId: null,
        answeringAgentId: defaultAgentId,
        escalationChannelId: null,
        gapEscalationEnabled: false,
        respondMode: "mention",
      };
      slackBindings = [slackBinding];
      await json(route, {
        authorizationUrl: "/oauth/connections/callback?status=authorized&provider=slack",
        connectionId: "99999999-9999-4999-8999-000000000002",
        status: "pending",
      });
      return;
    }

    if (path === `/workspaces/${workspaceId}/slack/bindings` && request.method() === "GET") {
      await json(route, { bindings: slackBindings });
      return;
    }

    if (path === `/workspaces/${workspaceId}/slack/manifest` && request.method() === "GET") {
      await json(route, slackManifest);
      return;
    }

    if (path === `/workspaces/${workspaceId}/slack/binding`) {
      if (request.method() === "GET") {
        await json(route, slackBinding);
        return;
      }

      if (request.method() === "PUT") {
        const body = request.postDataJSON() as Partial<SlackBindingFixture> & { answeringAgentId: string };
        options.slackRequests?.push({ method: request.method(), path, body });
        const channelId = body.channelId ?? null;
        const previousBinding = channelId === null
          ? slackBinding
          : slackBindings.find((binding) => binding.channelId === channelId);
        const nextBinding: SlackBindingFixture = {
          channelId,
          answeringAgentId: body.answeringAgentId,
          escalationChannelId: body.escalationChannelId === undefined
            ? previousBinding?.escalationChannelId ?? null
            : body.escalationChannelId,
          gapEscalationEnabled: body.gapEscalationEnabled ?? previousBinding?.gapEscalationEnabled ?? false,
          respondMode: body.respondMode ?? previousBinding?.respondMode ?? "mention",
        };
        slackBindings = [
          ...slackBindings.filter((binding) => binding.channelId !== channelId),
          nextBinding,
        ].sort((left, right) => {
          if (left.channelId === null && right.channelId !== null) return -1;
          if (left.channelId !== null && right.channelId === null) return 1;
          return (left.channelId ?? "").localeCompare(right.channelId ?? "");
        });
        if (channelId === null) {
          slackBinding = nextBinding;
        }
        slackStatus = {
          ...slackStatus,
          readiness: slackStatus.readiness ?? slackReady,
          answeringAgentId: slackBinding.answeringAgentId ?? undefined,
        };
        await json(route, nextBinding);
        return;
      }

      if (request.method() === "DELETE") {
        const channelId = url.searchParams.get("channelId");
        options.slackRequests?.push({ method: request.method(), path, body: { channelId } });
        slackBindings = slackBindings.filter((binding) => binding.channelId === null || binding.channelId !== channelId);
        await route.fulfill({ status: 204 });
        return;
      }
    }

    if (path === `/workspaces/${workspaceId}/slack/installation` && request.method() === "DELETE") {
      options.slackRequests?.push({ method: request.method(), path });
      slackStatus = { status: "not_configured", readiness: slackReady };
      slackBinding = { channelId: null, answeringAgentId: null, escalationChannelId: null, gapEscalationEnabled: false, respondMode: "mention" };
      slackBindings = [slackBinding];
      slackSkills = [];
      await route.fulfill({ status: 204 });
      return;
    }

    if (path === `/agents/${defaultAgentId}/slack-skills`) {
      if (request.method() === "GET") {
        await json(route, { skills: slackSkills });
        return;
      }

      if (request.method() === "POST") {
        const body = request.postDataJSON() as Omit<SlackSkillFixture, "id" | "workspaceId" | "agentId" | "outcomes" | "createdAt" | "updatedAt">;
        options.slackRequests?.push({ method: request.method(), path, body });
        const skill: SlackSkillFixture = {
          id: `77777777-7777-4777-8777-${String(nextSlackSkillIndex).padStart(12, "0")}`,
          workspaceId,
          agentId: defaultAgentId,
          skillName: body.skillName,
          installationId: body.installationId,
          boundInputs: body.boundInputs ?? {},
          exposedInputs: body.exposedInputs ?? {},
          enabled: body.enabled ?? true,
          outcomes: ["enqueued", "missing_input", "failed"],
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        nextSlackSkillIndex += 1;
        slackSkills = [...slackSkills, skill];
        await json(route, { skill }, 201);
        return;
      }
    }

    if (path.startsWith(`/agents/${defaultAgentId}/slack-skills/`)) {
      const skillId = path.replace(`/agents/${defaultAgentId}/slack-skills/`, "");
      const skill = slackSkills.find((item) => item.id === skillId);
      if (!skill) {
        await json(route, { error: { message: "Slack skill not found" } }, 404);
        return;
      }

      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as Partial<SlackSkillFixture>;
        options.slackRequests?.push({ method: request.method(), path, body });
        slackSkills = slackSkills.map((item) => item.id === skillId ? { ...item, ...body, updatedAt: nowIso } : item);
        await json(route, { skill: slackSkills.find((item) => item.id === skillId) });
        return;
      }

      if (request.method() === "DELETE") {
        options.slackRequests?.push({ method: request.method(), path });
        slackSkills = slackSkills.filter((item) => item.id !== skillId);
        await route.fulfill({ status: 204 });
        return;
      }
    }

    if (request.method() === "POST" && path === `/agents/${defaultAgentId}/anonymous-chat-token/rotate`) {
      agentSettings = {
        ...agentSettings,
        surfaceSettings: {
          ...agentSettings.surfaceSettings,
          anonymousChat: {
            ...agentSettings.surfaceSettings.anonymousChat,
            token: "public-token-rotated",
          },
        },
        updatedAt: nowIso,
      };
      channelsLifecycle = {
        ...channelsLifecycle,
        anonymousChat: { lastUsedAt: null },
      };
      await json(route, agentSettings);
      return;
    }

    if (request.method() === "POST" && path === `/agents/${defaultAgentId}/website-embed-token/rotate`) {
      agentSettings = {
        ...agentSettings,
        surfaceSettings: {
          ...agentSettings.surfaceSettings,
          websiteEmbed: {
            ...agentSettings.surfaceSettings.websiteEmbed,
            token: "embed-token-rotated",
          },
        },
        updatedAt: nowIso,
      };
      channelsLifecycle = {
        ...channelsLifecycle,
        websiteEmbed: { lastUsedAt: null },
      };
      await json(route, agentSettings);
      return;
    }

    if (request.method() === "GET" && path === `/agents/${defaultAgentId}/revision-state`) {
      await json(route, agentRevisionState);
      return;
    }

    if (request.method() === "GET" && path === `/agents/${defaultAgentId}/greeting/draft`) {
      await json(route, agentGreetingDraft);
      return;
    }

    if (request.method() === "PUT" && path === `/agents/${defaultAgentId}/greeting/draft`) {
      agentGreetingDraft = request.postDataJSON() as ApiSchemas["AgentGreetingDraft"];
      await json(route, { greeting: agentGreetingDraft, validation: { ok: true } });
      return;
    }

    if (request.method() === "GET" && path === `/agents/${defaultAgentId}/revisions`) {
      await json(route, { revisions: url.searchParams.get("include") === "published" ? [defaultPublishedRevision] : [defaultCandidateRevision, defaultPublishedRevision] });
      return;
    }

    if (request.method() === "POST" && path === `/agents/${defaultAgentId}/revisions/candidates`) {
      await json(route, { candidate: defaultCandidateRevision }, 201);
      return;
    }

    if (request.method() === "GET" && path === `/agents/${defaultAgentId}/revisions/${defaultCandidateRevisionId}`) {
      await json(route, buildRevisionDetail(defaultCandidateRevision, agentGreetingDraft));
      return;
    }

    if (request.method() === "GET" && path === `/agents/${defaultAgentId}/revisions/${defaultPublishedRevisionId}`) {
      await json(route, buildRevisionDetail(defaultPublishedRevision));
      return;
    }

    if (request.method() === "POST" && path === `/agents/${defaultAgentId}/revisions/${defaultCandidateRevisionId}/publish`) {
      agentRevisionState = {
        ...agentRevisionState,
        status: "draft_clean",
        publishedRevision: defaultCandidateRevision,
        canPublish: false,
      };
      await json(route, {
        publication: {
          id: "publication-1",
          revisionId: defaultCandidateRevisionId,
          publishedAt: nowIso,
          idempotentReplay: false,
          revision: defaultCandidateRevision,
        },
        state: agentRevisionState,
      });
      return;
    }

    if (request.method() === "GET" && path === "/evals/cases") {
      await json(route, { cases: [], summary: {} });
      return;
    }

    if (request.method() === "GET" && path === `/agents/${defaultAgentId}/test-executions`) {
      await json(route, { executions: [], nextCursor: null, hasMore: false });
      return;
    }

    if (request.method() === "POST" && path === `/agents/${defaultAgentId}/test-executions`) {
      const body = request.postDataJSON() as { mode?: "single" | "compare"; revisionIds?: string[]; skillEffects?: "suppressed" | "allowed"; seedConversationId?: string };
      options.testExecutionRequests?.push(body);
      const generation = nextTestExecutionIndex;
      nextTestExecutionIndex += 1;
      // A seeded start copies the source conversation's thread into the side's
      // history, the way the backend does for `seedConversationId`.
      const seedCandidate = body.seedConversationId ? conversationDetails.get(body.seedConversationId) : undefined;
      const seedSource =
        typeof seedCandidate === "object" && seedCandidate !== null && "messages" in seedCandidate
          ? (seedCandidate as SeedableConversationDetail)
          : undefined;
      const seededHistory = (seedSource?.messages ?? []).map((message, index) => ({
        turnId: `seed-turn-${generation}-${index}`,
        role: message.role,
        content: message.content,
        messageId: message.id,
        attemptId: `seed-attempt-${generation}-${index}`,
        createdAt: message.createdAt,
      }));
      const execution = {
        id: testExecutionFixtureId(generation),
        generation,
        mode: body.mode ?? "single",
        skillEffects: body.skillEffects ?? "suppressed",
        // What the seed copied in, the way the backend's `seeded_turn_count` does: user messages only.
        seededTurnCount: seededHistory.filter((entry) => entry.role === "user").length,
        sides: (body.revisionIds?.length ? body.revisionIds : [defaultCandidateRevisionId]).map((revisionId, index) => ({
          id: `side-${generation}-${index}`,
          revision: revisionId === defaultPublishedRevisionId ? defaultPublishedRevision : defaultCandidateRevision,
          conversationId: `conversation-${generation}-${index}`,
          state: "running",
          retryable: false,
          history: seededHistory,
        })),
      };
      testExecutions.set(execution.id, execution);
      await json(route, execution, 201);
      return;
    }

    if (request.method() === "GET" && /^\/agents\/[^/]+\/test-executions\/[^/]+$/.test(path)) {
      const execution = testExecutions.get(path.split("/").pop() ?? "");
      if (!execution) {
        await json(route, { error: { message: "Test execution not found" } }, 404);
        return;
      }
      await json(route, {
        execution: {
          ...execution,
          state: "completed",
          createdAt: nowIso,
          testValues: [],
          sides: execution.sides.map((side) => ({ ...side, state: "ready" })),
          attempts: [],
        },
      });
      return;
    }

    if (request.method() === "POST" && /\/agents\/[^/]+\/test-executions\/[^/]+\/messages$/.test(path)) {
      const body = request.postDataJSON() as { message?: string; executionGeneration?: number; turnId?: string; attemptId?: string };
      const generation = body.executionGeneration ?? 1;
      const turnId = body.turnId ?? `turn-${generation}`;
      const attemptId = body.attemptId ?? `attempt-${generation}`;
      const answer = `Chat answer: ${body.message ?? ""}`;
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          { type: "message_delta", executionId: testExecutionFixtureId(generation), generation, sideId: `side-${generation}-0`, delta: answer, turnId, attemptId },
          { type: "side_completed", executionId: testExecutionFixtureId(generation), generation, sideId: `side-${generation}-0`, messageId: `message-${generation}`, answer, turnId, attemptId },
        ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
      });
      return;
    }

    if (path === `/agents/${defaultAgentId}`) {
      if (request.method() === "GET") {
        await json(route, { ...agentSettings, chatModelReadsImages: chatModelReadsImages(agentSettings), voiceCallReadiness: options.voiceCallReadiness ?? { ready: false, missing: "voice_channel" } });
        return;
      }

      if (request.method() === "PUT") {
        const body = request.postDataJSON() as Partial<typeof agentSettings> & {
          surfaceSettings?: {
            authenticatedChat?: Partial<typeof agentSettings.surfaceSettings.authenticatedChat>;
            anonymousChat?: Partial<typeof agentSettings.surfaceSettings.anonymousChat>;
            websiteEmbed?: Partial<typeof agentSettings.surfaceSettings.websiteEmbed>;
          };
        };
        agentUpdates?.push(body);
        agentSettings = {
          ...agentSettings,
          ...body,
          surfaceSettings: {
            authenticatedChat: {
              ...agentSettings.surfaceSettings.authenticatedChat,
              ...(body.surfaceSettings?.authenticatedChat ?? {}),
            },
            anonymousChat: {
              ...agentSettings.surfaceSettings.anonymousChat,
              ...(body.surfaceSettings?.anonymousChat ?? {}),
            },
            websiteEmbed: {
              ...agentSettings.surfaceSettings.websiteEmbed,
              ...(body.surfaceSettings?.websiteEmbed ?? {}),
            },
          },
          updatedAt: nowIso,
        };
        // Mirrors the backend minting a public id on the write that first makes the agent
        // reachable (modules/agents/services/agentPublicIdentity.ts).
        if (!agentSettings.publicId && (agentSettings.agentCardEnabled || agentSettings.publicAgentAccessEnabled)) {
          agentSettings = { ...agentSettings, publicId: nextAgentPublicId() };
        }
        await json(route, { ...agentSettings, chatModelReadsImages: chatModelReadsImages(agentSettings) });
        return;
      }
    }

    if (request.method() === "POST" && path === `/agents/${defaultAgentId}/public-id/rotate`) {
      if (!agentSettings.publicId) {
        await json(route, { error: { code: "bad_request", message: "This agent has no public id yet" } }, 400);
        return;
      }
      agentSettings = { ...agentSettings, publicId: nextAgentPublicId(), updatedAt: nowIso };
      await json(route, agentSettings);
      return;
    }

    if (path === `/agents/${defaultAgentId}/skill-capabilities` && request.method() === "GET") {
      await json(route, { capabilities: skillCapabilities });
      return;
    }

    if (path === `/agents/${defaultAgentId}/skills`) {
      if (request.method() === "GET") {
        await json(route, {
          skills: agentSkills,
          platformSkills: platformAnswerSkills,
        });
        return;
      }

      if (request.method() === "POST") {
        const body = request.postDataJSON() as Omit<AgentSkillFixture, "id" | "workspaceId" | "agentId" | "storedKind" | "createdAt" | "updatedAt">;
        options.agentSkillRequests?.push({ method: request.method(), path, body });
        const capability = skillCapabilities.find((candidate) => candidate.id === body.capability);
        const skill: AgentSkillFixture = {
          id: `66666666-6666-4666-8666-${String(nextAgentSkillIndex).padStart(12, "0")}`,
          workspaceId,
          agentId: defaultAgentId,
          name: body.name,
          capability: body.capability,
          storedKind: capability?.storedKind ?? body.capability,
          target: body.target,
          config: body.config,
          invocationMode: body.invocationMode,
          enabled: body.enabled,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        nextAgentSkillIndex += 1;
        agentSkills = [skill, ...agentSkills];
        await json(route, { skill }, 201);
        return;
      }
    }

    if (path.startsWith(`/agents/${defaultAgentId}/skills/`)) {
      const skillId = path.replace(`/agents/${defaultAgentId}/skills/`, "");
      const skill = agentSkills.find((item) => item.id === skillId);
      if (!skill) {
        await json(route, { error: { code: "not_found", message: "Skill not found" } }, 404);
        return;
      }

      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as Partial<AgentSkillFixture>;
        options.agentSkillRequests?.push({ method: request.method(), path, body });
        agentSkills = agentSkills.map((item) => item.id === skillId ? { ...item, ...body, updatedAt: nowIso } : item);
        await json(route, { skill: agentSkills.find((item) => item.id === skillId) });
        return;
      }

      if (request.method() === "DELETE") {
        options.agentSkillRequests?.push({ method: request.method(), path });
        agentSkills = agentSkills.filter((item) => item.id !== skillId);
        await route.fulfill({ status: 204 });
        return;
      }
    }

    if (path === "/context-variables") {
      if (request.method() === "GET") {
        await json(route, { contextVariables });
        return;
      }

      if (request.method() === "POST") {
        const body = request.postDataJSON() as ApiSchemas["ContextVariableCreateRequest"];
        contextVariableRequests?.push({ method: "POST", path, body });
        const contextVariable: ContextVariableFixture = {
          id: `88888888-8888-4888-8888-${String(nextContextVariableIndex).padStart(12, "0")}`,
          workspaceId,
          name: body.name,
          description: body.description ?? null,
          valueType: body.valueType,
          options: contextVariableOptionsFixture(body.options),
          trustTier: body.trustTier,
          sensitivity: body.sensitivity,
          defaultSurfacing: body.defaultSurfacing,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        nextContextVariableIndex += 1;
        contextVariables = [...contextVariables, contextVariable];
        await json(route, { contextVariable }, 201);
        return;
      }
    }

    if (path.startsWith("/context-variables/")) {
      const variableId = path.replace("/context-variables/", "");
      const contextVariable = contextVariables.find((item) => item.id === variableId);
      if (!contextVariable) {
        await json(route, { error: { code: "not_found", message: "Context variable not found" } }, 404);
        return;
      }

      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as ApiSchemas["ContextVariableUpdateRequest"];
        contextVariableRequests?.push({ method: "PATCH", path, body });
        contextVariables = contextVariables.map((item) =>
          item.id === variableId
            ? {
                ...item,
                ...body,
                description: body.description === undefined ? item.description : body.description,
                options: body.options === undefined ? item.options : contextVariableOptionsFixture(body.options),
                updatedAt: nowIso,
              }
            : item
        );
        await json(route, { contextVariable: contextVariables.find((item) => item.id === variableId) });
        return;
      }

      if (request.method() === "DELETE") {
        contextVariableRequests?.push({ method: "DELETE", path });
        contextVariables = contextVariables.filter((item) => item.id !== variableId);
        contextVariableEnablements = contextVariableEnablements.filter((item) => item.variableId !== variableId);
        await route.fulfill({ status: 204 });
        return;
      }
    }

    if (path === `/agents/${defaultAgentId}/context-variables`) {
      if (request.method() === "GET") {
        await json(route, {
          enablements: contextVariableEnablements.map((enablement) => ({
            ...enablement,
            variable: contextVariables.find((item) => item.id === enablement.variableId),
          })),
        });
        return;
      }
    }

    if (path.startsWith(`/agents/${defaultAgentId}/context-variables/`)) {
      const variableId = path.replace(`/agents/${defaultAgentId}/context-variables/`, "");
      const contextVariable = contextVariables.find((item) => item.id === variableId);
      if (!contextVariable) {
        await json(route, { error: { code: "not_found", message: "Context variable not found" } }, 404);
        return;
      }

      if (request.method() === "PUT") {
        const body = request.postDataJSON() as ApiSchemas["AgentContextVariableEnablementRequest"];
        contextVariableRequests?.push({ method: "PUT", path, body });
        const existing = contextVariableEnablements.find((item) => item.variableId === variableId);
        const enablement: AgentContextVariableEnablementFixture = {
          id: existing?.id ?? `99999999-9999-4999-9999-${String(nextContextVariableEnablementIndex).padStart(12, "0")}`,
          agentId: defaultAgentId,
          variableId,
          source: body.source,
          resolverSkillId: body.resolverSkillId ?? null,
          maxAgeSeconds: body.maxAgeSeconds ?? null,
          resolverTimeoutMs: body.resolverTimeoutMs ?? null,
          surfacing: body.surfacing,
          enabled: body.enabled ?? true,
          createdAt: existing?.createdAt ?? nowIso,
          updatedAt: nowIso,
          variable: contextVariable,
        };
        if (!existing) nextContextVariableEnablementIndex += 1;
        contextVariableEnablements = [
          ...contextVariableEnablements.filter((item) => item.variableId !== variableId),
          enablement,
        ];
        await json(route, { enablement });
        return;
      }

      if (request.method() === "DELETE") {
        contextVariableRequests?.push({ method: "DELETE", path });
        contextVariableEnablements = contextVariableEnablements.filter((item) => item.variableId !== variableId);
        await route.fulfill({ status: 204 });
        return;
      }
    }

    if (path === `/agents/${defaultAgentId}/directives`) {
      if (request.method() === "GET") {
        await json(route, { directives, builtIns });
        return;
      }

      if (request.method() === "POST") {
        const body = request.postDataJSON() as ApiSchemas["AuthoredDirectiveCreateRequest"];
        directiveUpdates?.push({ method: "POST", body });
        const directive = buildDirective({
          id: `44444444-4444-4444-8444-${String(nextDirectiveIndex).padStart(12, "0")}`,
          name: body.name,
          condition: body.condition,
          action: body.action,
          binding: body.binding ?? null,
          priority: body.priority ?? null,
          dependsOn: body.dependsOn ?? [],
          excludes: body.excludes ?? [],
          requiredCapabilities: body.requiredCapabilities ?? [],
          description: body.description ?? null,
          metadata: body.metadata ?? {},
          enabled: body.enabled ?? true,
        });
        nextDirectiveIndex += 1;
        directives = [...directives, directive];
        await json(route, {
          directive,
          coherence: coherenceFor(directive),
        }, 201);
        return;
      }
    }

    if (path.startsWith(`/agents/${defaultAgentId}/directives/`)) {
      const directiveId = path.replace(`/agents/${defaultAgentId}/directives/`, "");

      if (request.method() === "PATCH") {
        const body = request.postDataJSON() as ApiSchemas["AuthoredDirectiveUpdateRequest"];
        directiveUpdates?.push({ method: "PATCH", directiveId, body });
        const existing = directives.find((directive) => directive.id === directiveId);
        if (!existing) {
          await json(route, { error: { code: "not_found", message: "Directive not found" } }, 404);
          return;
        }
        const { coverageCriteria, ...directivePatch } = body;
        const directive = {
          ...existing,
          ...directivePatch,
          condition: body.condition ?? existing.condition,
          ...(coverageCriteria === null
            ? { coverageCriteria: undefined }
            : coverageCriteria === undefined ? {} : { coverageCriteria }),
          updatedAt: nowIso,
        };
        directives = directives.map((item) => item.id === directiveId ? directive : item);
        await json(route, {
          directive,
          coherence: coherenceFor(directive),
        });
        return;
      }

      if (request.method() === "DELETE") {
        directiveUpdates?.push({ method: "DELETE", directiveId });
        directives = directives.filter((directive) => directive.id !== directiveId);
        await route.fulfill({ status: 204, contentType: "application/json", body: "" });
        return;
      }
    }

    if (path === `/agents/${defaultAgentId}/routines/draft-assist` && request.method() === "POST") {
      routineUpdates?.push({ method: "ASSIST", body: request.postDataJSON() });
      await json(route, options.routineDraftAssist ?? {
        draft: {
          name: "assisted-contact",
          activation: {
            triggerDescription: "Visitor asks for a person to follow up.",
            gateRef: null,
            priority: 0,
          },
          slots: [{
            stableSlotId: "email",
            key: "email",
            type: "email",
            required: true,
            description: "Visitor email",
            ordinal: 0,
          }],
          steps: [
            {
              stableStepId: "collect_email",
              kind: "chat",
              instruction: "Ask for {{slot.email}}.",
              toolRef: null,
              actionType: null,
              ordinal: 0,
              metadata: { outlineLabel: "Collect email" },
            },
            {
              stableStepId: "send_contact",
              kind: "action",
              instruction: "Send the contact request.",
              toolRef: null,
              actionType: "contact.send",
              ordinal: 1,
              metadata: { outlineLabel: "Send contact request" },
            },
          ],
          transitions: [
            {
              fromStep: "collect_email",
              toRef: "send_contact",
              guardKind: "default",
              guardText: null,
              outcomeStatus: null,
              counterLimit: null,
              ordinal: 0,
            },
            {
              fromStep: "send_contact",
              toRef: "done",
              guardKind: "default",
              guardText: null,
              outcomeStatus: null,
              counterLimit: null,
              ordinal: 1,
            },
          ],
          terminals: [{
            stableStepId: "done",
            kind: "complete",
            instruction: "Confirm the request is open.",
            ordinal: 0,
          }],
        },
        validation: { ok: true, diagnostics: [] },
      });
      return;
    }

    if (path === `/agents/${defaultAgentId}/email-skills` && request.method() === "GET") {
      await json(route, { skills: emailSkills });
      return;
    }

    if (path === `/agents/${defaultAgentId}/routine-skill-catalog` && request.method() === "GET") {
      await json(route, { skills: routineSkillCatalog });
      return;
    }

    if (path === `/agents/${defaultAgentId}/operator-notice-destinations` && request.method() === "GET") {
      await json(route, operatorNoticeDestinations);
      return;
    }

    if (path === "/notification-deliveries" && request.method() === "GET") {
      const url = new URL(request.url());
      options.notificationDeliveryRequests?.push(`${url.pathname}${url.search}`);
      const all = (options.notificationDeliveries ?? []).filter((item) => item.agentId === url.searchParams.get("agentId"));
      const start = Number(url.searchParams.get("cursor") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const items = all.slice(start, start + limit);
      await json(route, { items, nextCursor: start + limit < all.length ? String(start + limit) : null });
      return;
    }

    if (path === `/agents/${defaultAgentId}/notification-recipient-confirmations/resend` && request.method() === "POST") {
      const body = request.postDataJSON() as { email: string };
      options.confirmationResends?.push({ agentId: defaultAgentId, email: body.email });
      await json(route, { sent: options.confirmationResendSent ?? true }, 202);
      return;
    }

    const notifySkillRecipientsMatch = path.match(new RegExp(`^/agents/${defaultAgentId}/skills/([^/]+)/notification-recipients$`));
    if (notifySkillRecipientsMatch && request.method() === "GET") {
      const skill = agentSkills.find((item) => item.id === notifySkillRecipientsMatch[1]);
      const delivery = skill?.config?.delivery as { recipientEmails?: string[] } | undefined;
      await json(route, { recipients: (delivery?.recipientEmails ?? []).map((email) => ({ email, state: "confirmed" })) });
      return;
    }

    if (path === `/workspaces/${workspaceId}/email-skill-activity` && request.method() === "GET") {
      await json(route, { activities: emailActivity });
      return;
    }

    if (path === `/agents/${defaultAgentId}/routines`) {
      if (request.method() === "GET") {
        await json(route, { routines });
        return;
      }

      if (request.method() === "POST") {
        const body = request.postDataJSON() as RoutineDraftFixture;
        routineUpdates?.push({ method: "POST", body });
        const routineId = `55555555-5555-4555-8555-${String(nextRoutineIndex).padStart(12, "0")}`;
        const routine = buildRoutine({
          ...body,
          id: routineId,
          lineageId: routineId,
        });
        nextRoutineIndex += 1;
        routines = [...routines, routine];
        await json(route, {
          routine,
          validation: validateRoutineFixture(routine),
        }, 201);
        return;
      }
    }

    if (path.startsWith(`/agents/${defaultAgentId}/routines/`)) {
      const suffix = path.replace(`/agents/${defaultAgentId}/routines/`, "");
      const [routineId, action] = suffix.split("/");
      const existing = routines.find((routine) => routine.id === routineId);

      if (request.method() === "GET" && !action) {
        if (!existing) {
          await json(route, { error: { code: "not_found", message: "Routine not found" } }, 404);
          return;
        }
        await json(route, { routine: existing });
        return;
      }

      if (request.method() === "PATCH" && !action) {
        const body = request.postDataJSON() as Partial<RoutineDraftFixture> & { enabled?: boolean };
        routineUpdates?.push({ method: "PATCH", routineId, body });
        if (!existing) {
          await json(route, { error: { code: "not_found", message: "Routine not found" } }, 404);
          return;
        }
        const routine: RoutineFixture = {
          ...existing,
          ...body,
          updatedAt: nowIso,
        };
        routines = routines.map((item) => item.id === routineId ? routine : item);
        await json(route, {
          routine,
          validation: validateRoutineFixture(routine),
        });
        return;
      }

      if (request.method() === "DELETE" && !action) {
        routineUpdates?.push({ method: "DELETE", routineId });
        routines = routines.filter((routine) => routine.id !== routineId);
        await route.fulfill({ status: 204, contentType: "application/json", body: "" });
        return;
      }

      if (request.method() === "POST" && action === "validate") {
        routineUpdates?.push({ method: "VALIDATE", routineId });
        if (!existing) {
          await json(route, { error: { code: "not_found", message: "Routine not found" } }, 404);
          return;
        }
        await json(route, { validation: validateRoutineFixture(existing) });
        return;
      }
    }

    if (path === "/settings/webhook-destinations") {
      if (request.method() === "GET") {
        await json(route, { destinations: webhookDestinations });
        return;
      }

      if (request.method() === "POST") {
        const body = request.postDataJSON() as ApiSchemas["WebhookDestinationRequest"];
        webhookDestinationUpdates?.push({ method: "POST", body });
        if (webhookDestinations.some((destination) => destination.name.toLowerCase() === body.name.toLowerCase())) {
          await json(route, { error: { code: "conflict", message: `Webhook destination named "${body.name}" already exists in this workspace` } }, 409);
          return;
        }
        const destination: WebhookDestinationFixture = {
          id: `33333333-3333-4333-8333-${String(nextWebhookDestinationIndex).padStart(12, "0")}`,
          name: body.name,
          url: body.url,
          lastDeliveryStatus: null,
          lastDeliveryAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        nextWebhookDestinationIndex += 1;
        webhookDestinations = [...webhookDestinations, destination];
        await json(route, { destination, secret: `whsec_${destination.id.slice(-6)}` }, 201);
        return;
      }
    }

    if (path.startsWith("/settings/webhook-destinations/")) {
      const suffix = path.replace("/settings/webhook-destinations/", "");
      const [destinationId, action] = suffix.split("/");
      const existing = webhookDestinations.find((destination) => destination.id === destinationId);

      if (request.method() === "GET" && !action) {
        if (!existing) {
          await json(route, { error: { code: "not_found", message: "Webhook destination not found" } }, 404);
          return;
        }
        await json(route, { destination: existing });
        return;
      }

      if (request.method() === "PUT" && !action) {
        const body = request.postDataJSON() as ApiSchemas["WebhookDestinationRequest"];
        webhookDestinationUpdates?.push({ method: "PUT", destinationId, body });
        if (!existing) {
          await json(route, { error: { code: "not_found", message: "Webhook destination not found" } }, 404);
          return;
        }
        const destination = { ...existing, name: body.name, url: body.url, updatedAt: nowIso };
        webhookDestinations = webhookDestinations.map((item) => item.id === destinationId ? destination : item);
        await json(route, { destination });
        return;
      }

      if (request.method() === "POST" && action === "rotate-secret") {
        webhookDestinationUpdates?.push({ method: "ROTATE_SECRET", destinationId });
        if (!existing) {
          await json(route, { error: { code: "not_found", message: "Webhook destination not found" } }, 404);
          return;
        }
        await json(route, { destination: { ...existing, updatedAt: nowIso }, secret: `whsec_rotated_${destinationId.slice(-6)}` });
        return;
      }

      if (request.method() === "DELETE" && !action) {
        webhookDestinationUpdates?.push({ method: "DELETE", destinationId });
        webhookDestinations = webhookDestinations.filter((destination) => destination.id !== destinationId);
        await route.fulfill({ status: 204, contentType: "application/json", body: "" });
        return;
      }
    }

    if (request.method() === "GET" && path === "/settings") {
      await json(route, platformSettings);
      return;
    }

    if (request.method() === "GET" && path === "/settings/retrieval-defaults") {
      await json(route, retrievalDefaults);
      return;
    }

    if (request.method() === "GET" && path === "/settings/credentials") {
      await json(route, {
        encryptionConfigured: providerEncryptionConfigured,
        credentials: Object.entries(providerCredentials)
          .filter(([, value]) => value !== null)
          .map(([provider, value]) => ({ provider, residency: value!.residency, updatedAt: value!.updatedAt })),
        envProviderAvailability: {
          openai: true,
          "openai-compatible": true,
          gemini: true,
          claude: true,
        },
      });
      return;
    }

    if (request.method() === "PUT" && path.startsWith("/settings/credentials/")) {
      const provider = path.replace("/settings/credentials/", "");
      const body = (request.postDataJSON() ?? {}) as { apiKey?: string; residency?: string };
      providerCredentials[provider] = {
        updatedAt: new Date().toISOString(),
        residency: body.residency ?? providerCredentials[provider]?.residency ?? "global",
      };
      if (provider === "elevenlabs" && body.apiKey) voiceConnection.vendorKey = "stored";
      providerCredentialUpdates?.push({ method: "PUT", provider, body: request.postDataJSON() });
      await route.fulfill({ status: 204, contentType: "application/json", body: "" });
      return;
    }

    if (request.method() === "DELETE" && path.startsWith("/settings/credentials/")) {
      const provider = path.replace("/settings/credentials/", "");
      providerCredentials[provider] = null;
      if (provider === "elevenlabs") voiceConnection.vendorKey = "missing";
      providerCredentialUpdates?.push({ method: "DELETE", provider });
      await route.fulfill({ status: 204, contentType: "application/json", body: "" });
      return;
    }

    if (request.method() === "GET" && path === "/settings/llm-models") {
      await json(route, {
        ...llmModels,
        managed: llmManagedModels,
        knownModelsByProvider,
        runnableModelsByProvider: runnableModelsByProvider(),
      });
      return;
    }

    if (request.method() === "PUT" && path === "/settings/llm-models") {
      const body = request.postDataJSON() as Partial<typeof llmModels>;
      llmModelUpdates?.push(body);
      llmModels = {
        chat: 'chat' in body ? body.chat ?? null : llmModels.chat,
        rewrite: 'rewrite' in body ? body.rewrite ?? null : llmModels.rewrite,
        rerank: 'rerank' in body ? body.rerank ?? null : llmModels.rerank,
      };
      await json(route, {
        ...llmModels,
        managed: llmManagedModels,
        knownModelsByProvider,
        runnableModelsByProvider: runnableModelsByProvider(),
      });
      return;
    }

    if (request.method() === "GET" && path === "/settings/ingestion/embedding-coverage") {
      await json(route, options.embeddingCoverage ?? baseEmbeddingCoverage());
      return;
    }

    if (request.method() === "GET" && path === "/settings/ingestion") {
      await json(route, ingestionSettings);
      return;
    }

    if (request.method() === "PUT" && path === "/settings/ingestion") {
      const body = request.postDataJSON() as Partial<IngestionSettingsFixture>;
      ingestionSettingsUpdates?.push(body);
      if (options.ingestionSettingsUpdateError) {
        await json(route, {
          error: {
            code: "embedding_transition_failed",
            message: options.ingestionSettingsUpdateError,
          },
        }, 503);
        return;
      }
      const requestedEmbeddingModel = body.embeddingModel;
      const supportedEmbeddingModel = ingestionSettings.supportedEmbeddingModels.find(
        (model) => model === requestedEmbeddingModel,
      );
      const embeddingFields =
        supportedEmbeddingModel && supportedEmbeddingModel !== ingestionSettings.embeddingModel
          ? {
              embeddingModel: ingestionSettings.embeddingModel,
              pendingEmbeddingModel: supportedEmbeddingModel,
            }
          : {
              embeddingModel: requestedEmbeddingModel ?? ingestionSettings.embeddingModel,
            };
      ingestionSettings = {
        ...ingestionSettings,
        ...body,
        ...embeddingFields,
        updatedAt: nowIso,
      };
      await json(route, ingestionSettings);
      return;
    }

    if (request.method() === "GET" && path === "/settings/document-types") {
      await json(route, documentTypeCatalog);
      return;
    }

    if (request.method() === "PUT" && path === "/settings/document-types") {
      const body = request.postDataJSON() as ApiSchemas["UpdateDocumentTypeCatalogRequest"];
      documentTypeCatalogUpdates?.push(body);

      if (documentTypeCatalogStaleRevisionPending) {
        // A concurrent editor already moved the revision on; the next GET serves it.
        documentTypeCatalogStaleRevisionPending = false;
        documentTypeCatalog = {
          ...documentTypeCatalog,
          revision: String(Number(documentTypeCatalog.revision) + 1),
        };
        await json(route, {
          error: {
            code: "conflict",
            message: `The document type catalog changed since it was loaded (current revision ${documentTypeCatalog.revision}). Reload before saving again.`,
          },
        }, 409);
        return;
      }

      const builtIns = documentTypeCatalog.types.filter((type) => type.origin === "built_in");
      const disabled = new Set(body.disabledBuiltInTypeKeys ?? []);
      documentTypeCatalog = {
        ...documentTypeCatalog,
        revision: String(Number(documentTypeCatalog.revision) + 1),
        types: [
          ...builtIns.map((type) => ({
            ...type,
            enabled: type.disableable ? !disabled.has(type.key) : true,
          })),
          ...(body.types ?? []).map((type) => ({
            key: type.key,
            label: type.label,
            description: type.description ?? "",
            enabled: type.enabled ?? true,
            origin: "operator" as const,
            payload: "fields" as const,
            disableable: true,
            fields: (type.fields ?? []).map((field) => ({ ...field, instruction: field.instruction ?? "" })),
          })),
        ],
      };
      await json(route, documentTypeCatalog);
      return;
    }

    if (request.method() === "POST" && path === "/settings/ingestion/embedding-model/cancel") {
      ingestionSettings = {
        ...ingestionSettings,
        pendingEmbeddingModel: null,
        updatedAt: nowIso,
      };
      await json(route, ingestionSettings);
      return;
    }

    if (request.method() === "PUT" && path === "/settings") {
      const body = request.postDataJSON() as Partial<PlatformSettingsFixture>;
      settingsUpdates?.push(body);
      platformSettings = {
        assistant: {
          ...platformSettings.assistant,
          ...(body.assistant ?? {}),
        },
        channels: {
          ...platformSettings.channels,
          ...(body.channels ?? {}),
        },
      };
      await json(route, platformSettings);
      return;
    }

    if (request.method() === "GET" && path === `/agents/${defaultAgentId}/mcp-connections`) {
      await json(route, { connections: mcpConnections });
      return;
    }

    if (path === `/agents/${defaultAgentId}/voice/connection`) {
      if (request.method() === "GET") {
        await json(route, voiceConnectionStatus());
        return;
      }
      options.voiceConnectionRequests?.push(request.method());
      if (request.method() === "POST") {
        if (voiceConnection.connectFailure) {
          await json(route, { error: { code: voiceConnection.connectFailure.code, message: "Connect failed" } }, voiceConnection.connectFailure.status);
          return;
        }
        const vendorAgentId = voiceConnection.connectVendorAgentId ?? "agent_managed_1";
        voiceConnection.connectedAccount ??= accountToConnect();
        voiceConnection.managedVendorAgentId = vendorAgentId;
        agentSettings = {
          ...agentSettings,
          voice: { ...agentSettings.voice, runtime: { vendor: "elevenlabs", agentId: vendorAgentId, region: voiceConnection.connectRegion ?? "eu" } },
        };
        await json(route, voiceConnectionStatus());
        return;
      }
      if (request.method() === "DELETE") {
        voiceConnection.managedVendorAgentId = null;
        voiceConnection.connectedAccount = undefined;
        agentSettings = { ...agentSettings, voice: { ...agentSettings.voice, runtime: null, enabled: false } };
        await json(route, { ...voiceConnectionStatus(), state: "not_connected", region: null, runtime: null, enabled: false, vendorAgentLeft: voiceConnection.vendorAgentLeftOnDisconnect ?? false });
        return;
      }
    }

    if (request.method() === "PUT" && path === `/agents/${defaultAgentId}/voice/channel`) {
      const { enabled } = request.postDataJSON() as { enabled: boolean };
      options.voiceChannelSwitches?.push(enabled);
      const bound = agentSettings.voice?.runtime ?? null;
      // On needs a usable key on the workspace's account; with nothing bound it connects first, as
      // Connect does, on the account Connect chooses. A failure leaves voice as it was.
      const vendorKey = voiceConnection.vendorKey ?? "missing";
      const account = bound === null ? accountToConnect() : voiceConnection.connectedAccount ?? "workspace";
      const keyFailure = enabled && account === "workspace" && vendorKey !== "stored"
        ? { status: 409, code: vendorKey === "unreadable" ? "voice_vendor_key_unreadable" : "voice_vendor_key_missing" }
        : null;
      const failure = keyFailure ?? (enabled && bound === null ? voiceConnection.connectFailure : undefined);
      if (failure) {
        await json(route, { error: { code: failure.code, message: "Switch failed" } }, failure.status);
        return;
      }
      if (enabled && bound === null) {
        const vendorAgentId = voiceConnection.connectVendorAgentId ?? "agent_managed_1";
        voiceConnection.connectedAccount = account;
        voiceConnection.managedVendorAgentId = vendorAgentId;
        agentSettings = {
          ...agentSettings,
          voice: { ...agentSettings.voice, enabled: true, runtime: { vendor: "elevenlabs", agentId: vendorAgentId, region: voiceConnection.connectRegion ?? "eu" } },
        };
      } else {
        agentSettings = { ...agentSettings, voice: { ...agentSettings.voice, enabled } };
      }
      await json(route, voiceConnectionStatus());
      return;
    }

    if (request.method() === "GET" && path === `/agents/${defaultAgentId}/channel-credentials`) {
      const audience = new URL(request.url()).searchParams.get("audience");
      agentChannelCredentialRequests?.push({ method: "GET", path });
      await json(route, { credentials: agentChannelCredentials.filter((credential) => !audience || credential.audience === audience) });
      return;
    }

    if (request.method() === "POST" && path === `/agents/${defaultAgentId}/channel-credentials`) {
      const body = request.postDataJSON() as { audience: "mcp" | "rest"; label: string; expiresAt: string | null };
      agentChannelCredentialRequests?.push({ method: "POST", path, body });
      const token = `radioso_${body.audience}_${nextAgentChannelCredentialIndex}_plaintext`;
      const credential: AgentChannelCredentialFixture = {
        id: `agent-channel-credential-${nextAgentChannelCredentialIndex++}`,
        audience: body.audience,
        label: body.label,
        prefix: token.slice(0, 18),
        status: "active",
        createdAt: nowIso,
        expiresAt: body.expiresAt,
        lastUsedAt: null,
        revokedAt: null,
      };
      agentChannelCredentials = [credential, ...agentChannelCredentials];
      await json(route, { credential, secret: token }, 201);
      return;
    }

    if (request.method() === "POST" && /\/agents\/[^/]+\/channel-credentials\/[^/]+\/rotate$/.test(path)) {
      const credentialId = path.split("/")[4];
      agentChannelCredentialRequests?.push({ method: "POST", path });
      const credential = agentChannelCredentials.find((entry) => entry.id === credentialId);
      const token = `radioso_agent_rotated_${credentialId}`;
      if (credential) {
        credential.prefix = token.slice(0, 18);
        credential.createdAt = nowIso;
      }
      await json(route, { credential, secret: token });
      return;
    }

    if (request.method() === "POST" && /\/agents\/[^/]+\/channel-credentials\/[^/]+\/revoke$/.test(path)) {
      const credentialId = path.split("/")[4];
      agentChannelCredentialRequests?.push({ method: "POST", path });
      agentChannelCredentials = agentChannelCredentials.map((credential) => credential.id === credentialId
        ? { ...credential, status: "revoked", revokedAt: nowIso }
        : credential);
      await route.fulfill({ status: 204, contentType: "application/json", body: "" });
      return;
    }

    if (request.method() === "GET" && path === `/agents/${defaultAgentId}/external-skills`) {
      await json(route, { skills: [] });
      return;
    }

    if (request.method() === "POST" && path === `/agents/${defaultAgentId}/mcp-connections`) {
      const body = request.postDataJSON() as { displayName: string; serverUrl: string; authMethod: string };
      mcpConnectionRequests?.push(`POST ${path}`);
      const connection: McpConnectionFixture = {
        id: `mcp-connection-${nextMcpConnectionIndex++}`,
        displayName: body.displayName,
        serverUrl: body.serverUrl,
        authMethod: body.authMethod,
        status: body.authMethod === "oauth" ? "unconfigured" : "authorized",
        hasCredential: body.authMethod !== "oauth",
        usedByAgents: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      mcpConnections.unshift(connection);
      await json(route, connection, 201);
      return;
    }

    if (request.method() === "POST" && /\/agents\/[^/]+\/mcp-connections\/[^/]+\/discover$/.test(path)) {
      mcpConnectionRequests?.push(`POST ${path}`);
      await json(route, { tools: mcpDiscoveredTools });
      return;
    }

    if (request.method() === "POST" && /\/agents\/[^/]+\/mcp-connections\/[^/]+\/oauth\/authorize$/.test(path)) {
      mcpConnectionRequests?.push(`POST ${path}`);
      await json(route, {
        authorizationUrl: "https://auth.example.com/authorize?response_type=code&state=test-state",
      });
      return;
    }

    if (request.method() === "POST" && /\/agents\/[^/]+\/mcp-connections\/([^/]+)\/oauth\/complete$/.test(path)) {
      const connectionId = path.split("/")[4];
      mcpConnectionRequests?.push(`POST ${path}`);
      const connection = mcpConnections.find((entry) => entry.id === connectionId);
      if (connection) {
        connection.status = "authorized";
        connection.hasCredential = true;
      }
      await json(route, connection ?? {}, 200);
      return;
    }

    await json(route, { error: { code: "not_found", message: `Unhandled mock route: ${request.method()} ${path}` } }, 404);
  });
};
