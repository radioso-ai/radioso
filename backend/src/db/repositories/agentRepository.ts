import { randomUUID } from "node:crypto";

import { sql, type Transaction } from "kysely";

import { AppError, conflict, notFound } from "../../shared/domain/errors.js";
import {
  mergeAgentSurfaceSettings,
  validateAgentInput,
  type AgentBrandingSettings,
  type AgentChatModelOverride,
  type AgentInput,
  type AgentRecord,
  type AgentEmbedCopyPacks,
  type AgentEmbedExpertOverrides,
  type AgentLogo,
  type AgentEmbedTheme,
  type AgentSurfaceExtensionRegistry,
  type AgentSkillSettingsRegistry,
  type AgentSurfacePosition,
  type AgentContactRequestDelivery,
  type NormalizedAgentInput,
  authoredDirectiveInputSchema,
  type AuthoredDirective,
  type AuthoredDirectiveBinding,
  type AuthoredDirectiveLifecycle,
  type AuthoredDirectiveInput,
  type NormalizedAuthoredDirectiveInput,
  type AgentGreetingSnapshot,
  changedAgentProposalFields,
  storedAgentFieldReaders, writesAgentDraft,
} from "../../modules/agents/public.js";
import { parseDirectiveLifecycle } from "../../modules/directives/public.js";
import { answerCoverageCriteriaSchema } from "../../modules/answerCoverage/public.js";
import { MANUALLY_ADDED_DOCUMENTS_SOURCE_ID } from "../../modules/documents/contracts/index.js";
import { currentTimestamp, optionalTimestampMatch, toJsonb, transactionAdvisoryLock } from "../../shared/infra/kysely/sqlHelpers.js";
import type { DB, Db, OwnerCommitHook } from "../../shared/infra/kysely/types.js";
import type { LlmProviderName } from "../../shared/infra/llm/providerTypes.js";
import { toBehaviorSettings } from "./agentBehaviorSettingsRow.js";
import { withAgentDraftMutation } from "./agentDraftMutation.js";
import { withAgentDraftProjection } from "./agentDraftProjection.js";

interface AgentRow {
  id: string;
  workspace_id: string;
  name: string;
  internal_name: string;
  retrieval_enabled: boolean;
  source_scope_mode: "all" | "selected";
  source_ids: string[] | null;
  default_retrieve_enabled: boolean | null;
  default_retrieve_config: Record<string, unknown> | null;
  behavior_settings: unknown;
  greeting_settings: unknown;
  output_modes: unknown;
  skill_settings: unknown;
  chat_provider: LlmProviderName | null;
  chat_model: string | null;
  public_id: string | null;
  public_description: string;
  agent_card_enabled: boolean;
  public_agent_access_enabled: boolean;
  walk_in_conversations_per_hour: number | null;
  authored_directives: unknown;
  created_at: Date;
  updated_at: Date;
}

export interface AgentDirectiveRow {
  id: string;
  agent_id: string;
  name: string;
  condition_kind: "always" | "contextual";
  condition_description: string | null;
  action: string;
  priority: number | null;
  required_capabilities: string[];
  depends_on: string[];
  excludes: string[];
  routes: Array<AuthoredDirective["routes"][number]>;
  surfaces: Array<AuthoredDirective["surfaces"][number]>;
  scope_tags: string[];
  description: string | null;
  binding: AuthoredDirectiveBinding;
  lifecycle: AuthoredDirectiveLifecycle;
  enabled: boolean;
  coverage_criteria: unknown;
  metadata: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

interface LoadedDirectiveJson {
  id?: unknown;
  name?: unknown;
  conditionKind?: unknown;
  conditionDescription?: unknown;
  action?: unknown;
  priority?: unknown;
  requiredCapabilities?: unknown;
  dependsOn?: unknown;
  excludes?: unknown;
  routes?: unknown;
  surfaces?: unknown;
  tags?: unknown;
  description?: unknown;
  binding?: unknown;
  lifecycle?: unknown;
  coverageCriteria?: unknown;
  enabled?: unknown;
  metadata?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

const agentDirectiveNameUniqueConstraint = "agent_directives_agent_id_name_key";

const isAgentDirectiveNameUniqueViolation = (error: unknown): boolean => {
  if (!error || typeof error !== "object") {
    return false;
  }
  const candidate = error as {
    code?: unknown;
    constraint?: unknown;
    table?: unknown;
    detail?: unknown;
  };
  return candidate.code === "23505" && (
    candidate.constraint === agentDirectiveNameUniqueConstraint ||
    (
      candidate.table === "agent_directives" &&
      typeof candidate.detail === "string" &&
      candidate.detail.includes("(agent_id, name)")
    )
  );
};

// Carries a structured marker distinct from a bare `conflict()`: the copilot reviewed-execution
// path must tell this deliberate refusal apart from an optimistic-concurrency mismatch, and both
// throw the same AppError code ("conflict") from this repository, so the code alone can't do it.
const directiveNameConflict = (name: string) =>
  new AppError(409, "conflict", `A directive named "${name}" already exists for this agent.`, { reason: "duplicate_name" });

/**
 * The agent projection: the agents row plus two correlated subqueries that aggregate the
 * normalized `agent_document_sources` (manual-source NULL → the sentinel id) and the child
 * `agent_directives` as a JSON array. The aggregation/ordering shape is load-bearing for
 * `mapAgent`, so it stays a single `sql` fragment (the builder can't model the COALESCE'd
 * ARRAY_AGG / json_agg correlated subqueries without more noise than the SQL itself) and is
 * spliced into each agent SELECT. The sentinel id is a trusted constant, never user input.
 */
const agentColumns = sql`
  id,
  workspace_id,
  name,
  internal_name,
  retrieval_enabled,
  source_scope_mode,
  COALESCE(
    (
      SELECT ARRAY_AGG(
        COALESCE(source_id::text, ${sql.lit(MANUALLY_ADDED_DOCUMENTS_SOURCE_ID)})
        ORDER BY source_id IS NOT NULL, source_id::text
      )
      FROM agent_document_sources
      WHERE agent_id = agents.id
    ),
    ARRAY[]::text[]
  ) AS source_ids,
  (
    SELECT s.enabled
    FROM agent_skills s
    WHERE s.agent_id = agents.id
      AND s.kind = 'retrieve'
      AND s.invocation_mode = 'default_answer'
    ORDER BY s.created_at ASC
    LIMIT 1
  ) AS default_retrieve_enabled,
  (
    SELECT s.config
    FROM agent_skills s
    WHERE s.agent_id = agents.id
      AND s.kind = 'retrieve'
      AND s.invocation_mode = 'default_answer'
    ORDER BY s.created_at ASC
    LIMIT 1
  ) AS default_retrieve_config,
  behavior_settings,
  greeting_settings,
  output_modes,
  skill_settings,
  chat_provider,
  chat_model,
  COALESCE(
    (
      SELECT json_agg(
        json_build_object(
          'id', agent_directives.id::text,
          'name', agent_directives.name,
          'conditionKind', agent_directives.condition_kind,
          'conditionDescription', agent_directives.condition_description,
          'action', agent_directives.action,
          'priority', agent_directives.priority,
          'requiredCapabilities', agent_directives.required_capabilities,
          'dependsOn', agent_directives.depends_on,
          'excludes', agent_directives.excludes,
          'routes', agent_directives.routes,
          'surfaces', agent_directives.surfaces,
          'tags', agent_directives.scope_tags,
          'description', agent_directives.description,
          'binding', agent_directives.binding,
          'lifecycle', agent_directives.lifecycle,
          'enabled', agent_directives.enabled,
          'coverageCriteria', agent_directives.coverage_criteria,
          'metadata', agent_directives.metadata,
          'createdAt', agent_directives.created_at,
          'updatedAt', agent_directives.updated_at
        )
        ORDER BY agent_directives.created_at ASC, agent_directives.id ASC
      )
      FROM agent_directives
      WHERE agent_directives.agent_id = agents.id
    ),
    '[]'::json
  ) AS authored_directives,
  public_id,
  public_description,
  agent_card_enabled,
  public_agent_access_enabled,
  walk_in_conversations_per_hour,
  created_at,
  updated_at
`;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

const readString = (record: Record<string, unknown>, key: string): string | undefined =>
  typeof record[key] === "string" ? record[key] : undefined;

const readBoolean = (record: Record<string, unknown>, key: string): boolean | undefined =>
  typeof record[key] === "boolean" ? record[key] : undefined;

const readStringArray = <T extends object>(record: T, key: keyof T & string): string[] | undefined => {
  const value: unknown = (record as Record<string, unknown>)[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;
};

const sourceScopeFromRetrieveConfig = (
  config: Record<string, unknown> | null,
  fallback: { mode: "all" } | { mode: "selected"; sourceIds: string[] },
): { mode: "all" } | { mode: "selected"; sourceIds: string[] } => {
  const sourceScope = config?.sourceScope;
  if (sourceScope === "all") {
    return { mode: "all" };
  }
  if (sourceScope && typeof sourceScope === "object" && !Array.isArray(sourceScope)) {
    const sourceIds = readStringArray(sourceScope as Record<string, unknown>, "sourceIds");
    if (sourceIds) {
      return { mode: "selected", sourceIds };
    }
  }
  return fallback;
};

const skillSettingsFromRetrieveConfig = (
  legacy: Record<string, unknown>,
  config: Record<string, unknown> | null,
): Record<string, unknown> => {
  if (!config) {
    return legacy;
  }
  const { sourceScope: _sourceScope, exposedInputs: _exposedInputs, instruction, ...settings } = config;
  return {
    ...legacy,
    "retrieval.answer": {
      ...asRecord(legacy["retrieval.answer"]),
      ...settings,
      ...(typeof instruction === "string" ? { customInstruction: instruction } : {}),
    },
  };
};

const asMetadata = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

const asDirectiveBinding = (value: unknown): AuthoredDirectiveBinding => {
  const record = asRecord(value);
  return record.kind === "skill" && typeof record.skillName === "string"
    ? { kind: "skill", skillName: record.skillName }
    : null;
};

const asDirectiveLifecycle = (value: unknown): AuthoredDirectiveLifecycle =>
  parseDirectiveLifecycle(value) ?? null;

const readDate = (value: unknown): Date =>
  value instanceof Date ? value : new Date(String(value));

const mapDirectiveJson = (agentId: string, value: LoadedDirectiveJson): AuthoredDirective | null => {
  if (
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    (value.conditionKind !== "always" && value.conditionKind !== "contextual") ||
    typeof value.action !== "string"
  ) {
    return null;
  }
  const condition = value.conditionKind === "contextual"
    ? {
        kind: "contextual" as const,
        description: typeof value.conditionDescription === "string" ? value.conditionDescription : "",
      }
    : { kind: "always" as const };
  return {
    id: value.id,
    agentId,
    name: value.name,
    condition,
    action: value.action,
    priority: typeof value.priority === "number" ? value.priority : null,
    requiredCapabilities: readStringArray(value, "requiredCapabilities") ?? [],
    dependsOn: readStringArray(value, "dependsOn") ?? [],
    excludes: readStringArray(value, "excludes") ?? [],
    surfaces: Array.isArray(value.surfaces)
      ? value.surfaces.filter((item): item is AuthoredDirective["surfaces"][number] => typeof item === "string")
      : [],
    routes: Array.isArray(value.routes)
      ? value.routes.filter((item): item is AuthoredDirective["routes"][number] => typeof item === "string")
      : [],
    tags: readStringArray(value, "tags") ?? [],
    description: typeof value.description === "string" ? value.description : null,
    binding: asDirectiveBinding(value.binding),
    lifecycle: asDirectiveLifecycle(value.lifecycle),
    coverageCriteria: answerCoverageCriteriaSchema.safeParse(value.coverageCriteria).success
      ? answerCoverageCriteriaSchema.parse(value.coverageCriteria) : undefined,
    // A snapshot loaded from before this column existed carries no `enabled` at all;
    // its absence must read as "live," never as "off" (mirrors agentConfig materialize).
    enabled: typeof value.enabled === "boolean" ? value.enabled : true,
    metadata: asMetadata(value.metadata),
    createdAt: readDate(value.createdAt),
    updatedAt: readDate(value.updatedAt),
  };
};

const mapLoadedDirectives = (agentId: string, value: unknown): AuthoredDirective[] =>
  Array.isArray(value)
    ? value
        .map((entry) => mapDirectiveJson(agentId, asRecord(entry) as LoadedDirectiveJson))
        .filter((entry): entry is AuthoredDirective => entry !== null)
    : [];

export const mapDirectiveRow = (row: AgentDirectiveRow): AuthoredDirective => ({
  id: row.id,
  agentId: row.agent_id,
  name: row.name,
  condition: row.condition_kind === "contextual"
    ? { kind: "contextual", description: row.condition_description ?? "" }
    : { kind: "always" },
  action: row.action,
  priority: row.priority,
  requiredCapabilities: row.required_capabilities ?? [],
  dependsOn: row.depends_on ?? [],
  excludes: row.excludes ?? [],
  routes: (row.routes ?? []),
  surfaces: (row.surfaces ?? []),
  tags: row.scope_tags ?? [],
  description: row.description,
  binding: asDirectiveBinding(row.binding),
  lifecycle: asDirectiveLifecycle(row.lifecycle),
  coverageCriteria: answerCoverageCriteriaSchema.safeParse(row.coverage_criteria).success
    ? answerCoverageCriteriaSchema.parse(row.coverage_criteria) : undefined,
  enabled: row.enabled,
  metadata: asMetadata(row.metadata),
  createdAt: new Date(row.created_at),
  updatedAt: new Date(row.updated_at),
});

const hasOwn = <K extends PropertyKey>(value: object, key: K): value is object & Record<K, unknown> =>
  Object.prototype.hasOwnProperty.call(value, key);

const isCustomInstructionOnlyUpdate = (
  input: AgentInput,
): input is AgentInput & { customInstruction: string } =>
  Object.keys(input).length === 1 && typeof input.customInstruction === "string";

const readContactRequestDelivery = (record: Record<string, unknown>): AgentContactRequestDelivery | undefined =>
  record.contactRequestDelivery && typeof record.contactRequestDelivery === "object" && !Array.isArray(record.contactRequestDelivery)
    ? record.contactRequestDelivery as AgentContactRequestDelivery
    : undefined;

const parseSurfaceExtensions = (
  extensions: Record<string, unknown>,
  registry?: AgentSurfaceExtensionRegistry,
): Record<string, unknown> => {
  const parsed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(extensions)) {
    const extension = registry?.get(key);
    if (!extension) {
      parsed[key] = value;
      continue;
    }

    try {
      parsed[key] = extension.parse(value);
    } catch {
      parsed[key] = extension.defaults();
    }
  }
  return parsed;
};

const toGreetingSettings = (agent: NormalizedAgentInput): Record<string, unknown> => ({
  greetingInstruction: agent.greetingInstruction,
  assistantDefaultLocale: agent.assistantDefaultLocale,
  proactiveGreetingEnabled: agent.proactiveGreetingEnabled,
});

const toOutputModes = (agent: NormalizedAgentInput): Record<string, unknown> => ({
  authenticatedChat: {
    enabled: agent.surfaceSettings.authenticatedChat.enabled,
  },
  anonymousChat: {
    enabled: agent.surfaceSettings.anonymousChat.enabled,
    token: agent.surfaceSettings.anonymousChat.token,
  },
  websiteEmbed: {
    enabled: agent.surfaceSettings.websiteEmbed.enabled,
    token: agent.surfaceSettings.websiteEmbed.token,
    allowedOrigins: agent.surfaceSettings.websiteEmbed.allowedOrigins,
    launcherLabel: agent.surfaceSettings.websiteEmbed.launcherLabel,
    launcherPosition: agent.surfaceSettings.websiteEmbed.launcherPosition,
    theme: agent.surfaceSettings.websiteEmbed.theme,
    copy: agent.surfaceSettings.websiteEmbed.copy,
    expertOverrides: agent.surfaceSettings.websiteEmbed.expertOverrides,
    voiceCallsOffered: agent.surfaceSettings.websiteEmbed.voiceCallsOffered,
  },
  extensions: agent.surfaceSettings.extensions,
});

const toSkillSettings = (agent: NormalizedAgentInput): Record<string, unknown> => agent.skillSettings;

const toRetrieveSkillSourceScope = (
  sourceScope: NormalizedAgentInput["sourceScope"],
): "all" | { sourceIds: string[] } =>
  sourceScope.mode === "selected"
    ? { sourceIds: sourceScope.sourceIds }
    : "all";

/**
 * The default-answer retrieve skill's `agent_skills.config` projection - the same shape
 * migration 110 backfilled and `syncDefaultRetrieveSkill` keeps in sync. Exported so a
 * caller building an equivalent skill row outside a real transaction (the in-memory test
 * fakes in `tests/support/`) projects from this one definition instead of a drifting copy.
 * Takes only the fields it needs (rather than the full `NormalizedAgentInput`) so a already
 * persisted `AgentRecord` - whose optional-in-`AgentInput` fields are always present, just
 * not typed as `Required` - satisfies it too.
 */
export const toDefaultRetrieveSkillConfig = (
  agent: Pick<NormalizedAgentInput, "skillSettings" | "sourceScope" | "suggestedQuestionsEnabled">,
): Record<string, unknown> => {
  const retrievalSettings = asRecord(agent.skillSettings["retrieval.answer"]);
  const { customInstruction, similarityThreshold: _similarityThreshold, ...settings } = retrievalSettings;
  return {
    ...settings,
    ...(typeof customInstruction === "string" ? { instruction: customInstruction } : {}),
    sourceScope: toRetrieveSkillSourceScope(agent.sourceScope),
    suggestedQuestionsEnabled: agent.suggestedQuestionsEnabled,
    exposedInputs: { query: true },
  };
};

const persistableSourceIds = (sourceScope: NormalizedAgentInput["sourceScope"]): Array<string | null> =>
  sourceScope.mode === "selected"
    ? sourceScope.sourceIds.map((sourceId) => sourceId === MANUALLY_ADDED_DOCUMENTS_SOURCE_ID ? null : sourceId)
    : [];

const mapAgent = (
  row: AgentRow,
  surfaceExtensions?: AgentSurfaceExtensionRegistry,
  skillSettings?: AgentSkillSettingsRegistry,
): AgentRecord => {
  const behavior = asRecord(row.behavior_settings);
  const greeting = asRecord(row.greeting_settings);
  const outputModes = asRecord(row.output_modes);
  const authenticatedChat = asRecord(outputModes.authenticatedChat);
  const anonymousChat = asRecord(outputModes.anonymousChat);
  const websiteEmbed = asRecord(outputModes.websiteEmbed);
  const extensions = parseSurfaceExtensions(asRecord(outputModes.extensions), surfaceExtensions);
  const extensionWebsiteEmbed = asRecord(extensions.websiteEmbed);
  const websiteEmbedSource = Object.keys(extensionWebsiteEmbed).length > 0
    ? extensionWebsiteEmbed
    : websiteEmbed;

  const chatOverride: AgentChatModelOverride | null = row.chat_provider && row.chat_model
    ? { provider: row.chat_provider, model: row.chat_model }
    : null;

  const legacySourceScope = row.source_scope_mode === "selected"
    ? { mode: "selected" as const, sourceIds: row.source_ids ?? [] }
    : { mode: "all" as const };
  const retrieveConfig = asRecord(row.default_retrieve_config);
  const hasDefaultRetrieveSkill = row.default_retrieve_enabled !== null || Object.keys(retrieveConfig).length > 0;
  const sourceScope = hasDefaultRetrieveSkill
    ? sourceScopeFromRetrieveConfig(retrieveConfig, legacySourceScope)
    : legacySourceScope;
  const legacySkillSettings = asRecord(row.skill_settings);
  const normalized = validateAgentInput({
    name: row.name,
    internalName: row.internal_name,
    customInstruction: readString(behavior, "customInstruction"),
    suggestedQuestionsEnabled: hasDefaultRetrieveSkill
      ? readBoolean(retrieveConfig, "suggestedQuestionsEnabled")
      : readBoolean(behavior, "suggestedQuestionsEnabled"),
    assistantLinkUtmEnabled: readBoolean(behavior, "assistantLinkUtmEnabled") ?? true,
    citationDisplayEnabled: readBoolean(behavior, "citationDisplayEnabled") ?? true,
    contactRequestsEnabled: readBoolean(behavior, "contactRequestsEnabled") ?? false,
    webhookExportsEnabled: readBoolean(behavior, "webhookExportsEnabled") ?? false,
    handoffOnRetrievalMiss: readBoolean(behavior, "handoffOnRetrievalMiss") ?? false,
    visitorImagesEnabled: readBoolean(behavior, "visitorImagesEnabled") ?? false,
    replyCardsEnabled: readBoolean(behavior, "replyCardsEnabled") ?? false,
    contactRequestDelivery: readContactRequestDelivery(behavior),
    retrievalEnabled: hasDefaultRetrieveSkill ? row.default_retrieve_enabled ?? true : row.retrieval_enabled,
    sourceScope,
    skillSettings: skillSettingsFromRetrieveConfig(legacySkillSettings, hasDefaultRetrieveSkill ? retrieveConfig : null),
    logo: (behavior.logo ?? websiteEmbedSource.logo) as AgentLogo | null | undefined,
    theme: (behavior.theme ?? websiteEmbedSource.theme) as AgentEmbedTheme | undefined,
    branding: behavior.branding as AgentBrandingSettings | undefined,
    greetingInstruction: readString(greeting, "greetingInstruction"),
    assistantDefaultLocale: readString(greeting, "assistantDefaultLocale") ?? null,
    proactiveGreetingEnabled: readBoolean(greeting, "proactiveGreetingEnabled"),
    voice: storedAgentFieldReaders.voice(behavior.voice),
    mechanicsReplies: storedAgentFieldReaders.mechanicsReplies(behavior.mechanicsReplies),
    chatModelOverride: chatOverride,
    publicId: row.public_id,
    publicDescription: row.public_description,
    agentCardEnabled: row.agent_card_enabled,
    publicAgentAccessEnabled: row.public_agent_access_enabled,
    walkInConversationsPerHour: row.walk_in_conversations_per_hour,
    surfaceSettings: {
      authenticatedChat: {
        enabled: readBoolean(authenticatedChat, "enabled"),
      },
      anonymousChat: {
        enabled: readBoolean(anonymousChat, "enabled"),
        token: readString(anonymousChat, "token") ?? null,
      },
      websiteEmbed: {
        enabled: readBoolean(websiteEmbedSource, "enabled"),
        token: readString(websiteEmbedSource, "token") ?? null,
        allowedOrigins: readStringArray(websiteEmbedSource, "allowedOrigins"),
        launcherLabel: readString(websiteEmbedSource, "launcherLabel"),
        launcherPosition: readString(websiteEmbedSource, "launcherPosition") as AgentSurfacePosition | undefined,
        theme: websiteEmbedSource.theme as AgentEmbedTheme | undefined,
        copy: websiteEmbedSource.copy as AgentEmbedCopyPacks | undefined,
        expertOverrides: websiteEmbedSource.expertOverrides as AgentEmbedExpertOverrides | undefined,
        voiceCallsOffered: readBoolean(websiteEmbedSource, "voiceCallsOffered"),
      },
      extensions,
    },
  }, { skillSettings, skillSettingsMode: "read" });

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    ...normalized,
    authoredDirectives: mapLoadedDirectives(row.id, row.authored_directives),
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
};

export interface AgentUpdateOptions {
  expectedUpdatedAt?: Date;
}

/** The agent owner distinguishes a missing target from the fields that moved under a proposal. */
export type AgentProposalCasOutcome =
  | { readonly outcome: "applied"; readonly previous: AgentRecord; readonly agent: AgentRecord }
  | { readonly outcome: "changed"; readonly fields: readonly string[] }
  | { readonly outcome: "targetDeleted" };

export type AgentProposalCasGuard =
  | { readonly expectedFields: ReadonlyArray<{ key: string; value: unknown }>; readonly expectedDefaultAgentId?: string; readonly normalizeLocked?: (current: AgentRecord) => AgentInput; readonly onCommitted?: OwnerCommitHook<{ readonly agentId: string }> }
  | { readonly expectedUpdatedAt: Date; readonly expectedDefaultAgentId?: string; readonly normalizeLocked?: (current: AgentRecord) => AgentInput; readonly onCommitted?: OwnerCommitHook<{ readonly agentId: string }> };

export interface AgentDirectiveUpdateOptions {
  expectedUpdatedAt?: Date;
  expectedAgentUpdatedAt?: Date;
  onCommitted?: OwnerCommitHook<AuthoredDirective | { readonly directiveId: string }>;
}

export interface AgentGreetingUpdateOptions {
  /** Compared against `agent_drafts.generation` inside the same mutation transaction that
   * writes the greeting; a mismatch throws the same `conflict` a concurrent draft writer
   * (e.g. a directive or routine edit) already throws elsewhere in this file. Absent for the
   * dashboard's own draft route, which keeps last-write-wins like every other draft field. */
  expectedDraftGeneration?: number;
}

export interface AgentRepositoryPort {
  create(workspaceId: string, input: AgentInput, options?: { agentId?: string }): Promise<AgentRecord>;
  /** Race-safe first-agent bootstrap: one concurrent caller creates and defaults, the rest read it. */
  createDefaultIfAbsent(workspaceId: string, input: AgentInput): Promise<{ agent: AgentRecord; created: boolean }>;
  findByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<AgentRecord | null>;
  findDefaultByWorkspaceId(workspaceId: string): Promise<AgentRecord | null>;
  findByAnonymousChatToken(token: string): Promise<AgentRecord | null>;
  findByWebsiteEmbedToken(token: string): Promise<AgentRecord | null>;
  /** Workspace-free by design: the caller on this path holds a public id and nothing else. */
  findByPublicId(publicId: string): Promise<AgentRecord | null>;
  listByWorkspaceId(workspaceId: string): Promise<AgentRecord[]>;
  update(agentId: string, workspaceId: string, input: AgentInput, options?: AgentUpdateOptions): Promise<AgentRecord>;
  /** Locks, compares, normalizes, and writes one agent patch without exposing a read/write race. */
  applyProposalPatch(
    agentId: string,
    workspaceId: string,
    input: AgentInput,
    guard: AgentProposalCasGuard,
  ): Promise<AgentProposalCasOutcome>;
  /** Draft-only: unlike `update`, this never touches the live `agents` row (spec 1150 F3 —
   * Off stays a live kill switch; exact content and its enabled flag live only in the draft/
   * candidate/published snapshot). */
  updateDraftGreeting(agentId: string, workspaceId: string, input: AgentGreetingSnapshot, options?: AgentGreetingUpdateOptions): Promise<AgentGreetingSnapshot>;
  listDirectives(agentId: string, workspaceId: string): Promise<AuthoredDirective[]>;
  createDirective(agentId: string, workspaceId: string, input: AuthoredDirectiveInput, options?: AgentDirectiveUpdateOptions): Promise<AuthoredDirective>;
  updateDirective(agentId: string, workspaceId: string, directiveId: string, input: Partial<AuthoredDirectiveInput>, options?: AgentDirectiveUpdateOptions): Promise<AuthoredDirective>;
  deleteDirective(agentId: string, workspaceId: string, directiveId: string, options?: AgentDirectiveUpdateOptions): Promise<boolean>;
  setDefault(workspaceId: string, agentId: string): Promise<void>;
  deleteByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<boolean>;
  countByWorkspaceId(workspaceId: string): Promise<number>;
}

export class AgentRepository implements AgentRepositoryPort {
  constructor(
    private readonly db: Db,
    private readonly surfaceExtensions?: AgentSurfaceExtensionRegistry,
    private readonly skillSettings?: AgentSkillSettingsRegistry,
  ) {}

  async create(workspaceId: string, input: AgentInput, options: { agentId?: string } = {}): Promise<AgentRecord> {
    const normalized = validateAgentInput(input, {
      extensions: this.surfaceExtensions,
      skillSettings: this.skillSettings,
    });
    return this.db.transaction().execute(async (trx) => this.insertAgent(trx, workspaceId, normalized, options.agentId ?? randomUUID()));
  }

  /**
   * Creates the workspace's first agent and makes it the default, or returns the default that
   * already exists. Concurrent first requests serialize on a per-workspace lock and the default
   * is re-read inside it, so exactly one of them creates.
   */
  async createDefaultIfAbsent(workspaceId: string, input: AgentInput): Promise<{ agent: AgentRecord; created: boolean }> {
    const normalized = validateAgentInput(input, {
      extensions: this.surfaceExtensions,
      skillSettings: this.skillSettings,
    });
    return this.db.transaction().execute(async (trx) => {
      await transactionAdvisoryLock(`workspace-default-agent:${workspaceId}`).execute(trx);
      const existing = await sql<AgentRow>`
        SELECT ${agentColumns}
        FROM agents
        WHERE id = (SELECT default_agent_id FROM workspaces WHERE id = ${workspaceId})
          AND workspace_id = ${workspaceId}
      `.execute(trx);
      const existingRow = existing.rows[0];
      if (existingRow) {
        return { agent: mapAgent(existingRow, this.surfaceExtensions, this.skillSettings), created: false };
      }
      const agent = await this.insertAgent(trx, workspaceId, normalized, randomUUID());
      await trx
        .updateTable("workspaces")
        .set({ default_agent_id: agent.id, updated_at: currentTimestamp() })
        .where("id", "=", workspaceId)
        .execute();
      return { agent, created: true };
    });
  }

  private async insertAgent(
    trx: Transaction<DB>,
    workspaceId: string,
    normalized: ReturnType<typeof validateAgentInput>,
    agentId: string,
  ): Promise<AgentRecord> {
    const result = await sql<AgentRow>`
      INSERT INTO agents (
        id,
        workspace_id,
        name,
        internal_name,
        retrieval_enabled,
        source_scope_mode,
        behavior_settings,
        greeting_settings,
        output_modes,
        skill_settings,
        chat_provider,
        chat_model,
        public_id,
        public_description,
        agent_card_enabled,
        public_agent_access_enabled,
        walk_in_conversations_per_hour
      )
      VALUES (
        ${agentId},
        ${workspaceId},
        ${normalized.name},
        ${normalized.internalName},
        ${normalized.retrievalEnabled},
        ${normalized.sourceScope.mode},
        ${toJsonb(toBehaviorSettings(normalized))},
        ${toJsonb(toGreetingSettings(normalized))},
        ${toJsonb(toOutputModes(normalized))},
        ${toJsonb(toSkillSettings(normalized))},
        ${normalized.chatModelOverride?.provider ?? null},
        ${normalized.chatModelOverride?.model ?? null},
        ${normalized.publicId},
        ${normalized.publicDescription},
        ${normalized.agentCardEnabled},
        ${normalized.publicAgentAccessEnabled},
        ${normalized.walkInConversationsPerHour}
      )
      RETURNING ${agentColumns}
    `.execute(trx);
    await this.replaceSourceScope(trx, agentId, normalized.sourceScope);
    const syncedDefaultRetrieveSkill = await this.syncDefaultRetrieveSkill(trx, workspaceId, agentId, normalized);
    const row = result.rows[0];
    if (!row) {
      throw new Error("Expected created agent");
    }
    await trx.insertInto("agent_drafts").values({
      agent_id: agentId,
      workspace_id: workspaceId,
      snapshot: toJsonb({
        customInstruction: normalized.customInstruction,
        directives: [],
        routines: [],
        contextVariableEnablements: [],
        visitorImagesEnabled: normalized.visitorImagesEnabled,
      }),
    }).onConflict((oc) => oc.column("agent_id").doNothing()).execute();
    return mapAgent({
      ...row,
      source_ids: normalized.sourceScope.mode === "selected" ? normalized.sourceScope.sourceIds : [],
      default_retrieve_enabled: syncedDefaultRetrieveSkill ? normalized.retrievalEnabled : row.default_retrieve_enabled,
      default_retrieve_config: syncedDefaultRetrieveSkill ? toDefaultRetrieveSkillConfig(normalized) : row.default_retrieve_config,
    }, this.surfaceExtensions, this.skillSettings);
  }

  async findByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<AgentRecord | null> {
    const result = await sql<AgentRow>`
      SELECT ${agentColumns} FROM agents WHERE id = ${agentId} AND workspace_id = ${workspaceId}
    `.execute(this.db);
    const row = result.rows[0];
    return row ? mapAgent(row, this.surfaceExtensions, this.skillSettings) : null;
  }

  async findDefaultByWorkspaceId(workspaceId: string): Promise<AgentRecord | null> {
    const result = await sql<AgentRow>`
      SELECT ${agentColumns}
      FROM agents
      WHERE id = (SELECT default_agent_id FROM workspaces WHERE id = ${workspaceId})
        AND workspace_id = ${workspaceId}
    `.execute(this.db);
    const row = result.rows[0];
    return row ? mapAgent(row, this.surfaceExtensions, this.skillSettings) : null;
  }

  async findByAnonymousChatToken(token: string): Promise<AgentRecord | null> {
    const result = await sql<AgentRow>`
      SELECT ${agentColumns}
      FROM agents
      WHERE output_modes #>> '{anonymousChat,token}' = ${token}
    `.execute(this.db);
    const row = result.rows[0];
    return row ? mapAgent(row, this.surfaceExtensions, this.skillSettings) : null;
  }

  async findByWebsiteEmbedToken(token: string): Promise<AgentRecord | null> {
    const result = await sql<AgentRow>`
      SELECT ${agentColumns}
      FROM agents
      WHERE output_modes #>> '{websiteEmbed,token}' = ${token}
    `.execute(this.db);
    const row = result.rows[0];
    return row ? mapAgent(row, this.surfaceExtensions, this.skillSettings) : null;
  }

  async findByPublicId(publicId: string): Promise<AgentRecord | null> {
    const result = await sql<AgentRow>`
      SELECT ${agentColumns}
      FROM agents
      WHERE public_id = ${publicId}
    `.execute(this.db);
    const row = result.rows[0];
    return row ? mapAgent(row, this.surfaceExtensions, this.skillSettings) : null;
  }

  async listByWorkspaceId(workspaceId: string): Promise<AgentRecord[]> {
    const result = await sql<AgentRow>`
      SELECT ${agentColumns}
      FROM agents
      WHERE workspace_id = ${workspaceId}
      ORDER BY created_at ASC, id ASC
    `.execute(this.db);
    return result.rows.map((row) => mapAgent(row, this.surfaceExtensions, this.skillSettings));
  }

  async update(agentId: string, workspaceId: string, input: AgentInput, options: AgentUpdateOptions = {}): Promise<AgentRecord> {
    if (isCustomInstructionOnlyUpdate(input)) {
      return this.updateCustomInstruction(agentId, workspaceId, input.customInstruction, options);
    }
    const current = await this.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!current) {
      throw new Error(`Agent ${agentId} not found`);
    }
    const { authoredDirectives: _authoredDirectives, ...currentAgentInput } = current;
    const normalized = validateAgentInput(
      {
        ...currentAgentInput,
        ...input,
        surfaceSettings: mergeAgentSurfaceSettings(current.surfaceSettings, input.surfaceSettings),
      },
      { extensions: this.surfaceExtensions, skillSettings: this.skillSettings },
    );
    const expectedUpdatedAt = options.expectedUpdatedAt ?? current.updatedAt;
    if (writesAgentDraft(input)) {
      return withAgentDraftProjection(this.db, { workspaceId, agentId }, { input, normalized }, (trx) => this.updateLiveAgent(trx, agentId, workspaceId, normalized, expectedUpdatedAt, input.sourceScope !== undefined));
    }
    return this.db.transaction().execute(async (trx) => {
      return this.updateLiveAgent(trx, agentId, workspaceId, normalized, expectedUpdatedAt, input.sourceScope !== undefined);
    });
  }

  async applyProposalPatch(
    agentId: string,
    workspaceId: string,
    input: AgentInput,
    guard: AgentProposalCasGuard,
  ): Promise<AgentProposalCasOutcome> {
    return this.db.transaction().execute(async (trx) => {
      if (guard.expectedDefaultAgentId) {
        const workspace = await trx.selectFrom("workspaces")
          .select(["default_agent_id"])
          .where("id", "=", workspaceId)
          .forUpdate()
          .executeTakeFirst();
        if (!workspace) return { outcome: "targetDeleted" };
        if (workspace.default_agent_id !== guard.expectedDefaultAgentId) {
          return { outcome: "changed", fields: ["target"] };
        }
      }
      const locked = await sql<AgentRow>`
        SELECT ${agentColumns} FROM agents
        WHERE id = ${agentId} AND workspace_id = ${workspaceId}
        FOR UPDATE
      `.execute(trx);
      const row = locked.rows[0];
      if (!row) return { outcome: "targetDeleted" };

      const previous = mapAgent(row, this.surfaceExtensions, this.skillSettings);
      if ("expectedFields" in guard) {
        const changed = changedAgentProposalFields(previous, guard.expectedFields);
        if (changed.length > 0) return { outcome: "changed", fields: changed };
      } else if (previous.updatedAt.getTime() !== guard.expectedUpdatedAt.getTime()) {
        return { outcome: "changed", fields: ["target"] };
      }

      const lockedInput = guard.normalizeLocked?.(previous) ?? input;
      const { authoredDirectives: _authoredDirectives, ...currentAgentInput } = previous;
      const normalized = validateAgentInput({
        ...currentAgentInput,
        ...lockedInput,
        surfaceSettings: mergeAgentSurfaceSettings(previous.surfaceSettings, lockedInput.surfaceSettings),
      }, { extensions: this.surfaceExtensions, skillSettings: this.skillSettings });
      const writeLive = () => this.updateLiveAgent(trx, agentId, workspaceId, normalized, previous.updatedAt, lockedInput.sourceScope !== undefined);
      const agent = writesAgentDraft(lockedInput) ? await withAgentDraftProjection(trx, { workspaceId, agentId }, { input: lockedInput, normalized }, writeLive) : await writeLive();
      await guard.onCommitted?.(trx, { agentId });
      return { outcome: "applied", previous, agent };
    });
  }

  private async updateLiveAgent(
    trx: Transaction<DB>,
    agentId: string,
    workspaceId: string,
    normalized: NormalizedAgentInput,
    expectedUpdatedAt: Date,
    replaceSourceScope: boolean,
  ): Promise<AgentRecord> {
    const result = await sql<AgentRow>`
      UPDATE agents
      SET name = ${normalized.name},
          internal_name = ${normalized.internalName},
          retrieval_enabled = ${normalized.retrievalEnabled},
          source_scope_mode = ${normalized.sourceScope.mode},
          behavior_settings = ${toJsonb(toBehaviorSettings(normalized))},
          greeting_settings = ${toJsonb(toGreetingSettings(normalized))},
          output_modes = ${toJsonb(toOutputModes(normalized))},
          skill_settings = ${toJsonb(toSkillSettings(normalized))},
          chat_provider = ${normalized.chatModelOverride?.provider ?? null},
          chat_model = ${normalized.chatModelOverride?.model ?? null},
          public_id = ${normalized.publicId},
          public_description = ${normalized.publicDescription},
          agent_card_enabled = ${normalized.agentCardEnabled},
          public_agent_access_enabled = ${normalized.publicAgentAccessEnabled},
          walk_in_conversations_per_hour = ${normalized.walkInConversationsPerHour},
          updated_at = ${currentTimestamp()}
      WHERE id = ${agentId}
        AND workspace_id = ${workspaceId}
        AND date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', ${expectedUpdatedAt}::timestamptz)
      RETURNING ${agentColumns}
    `.execute(trx);
    const row = result.rows[0];
    if (!row) {
      throw conflict("Agent was updated by another writer; reload before saving again");
    }
    if (replaceSourceScope) {
      await this.replaceSourceScope(trx, agentId, normalized.sourceScope);
    }
    const syncedDefaultRetrieveSkill = await this.syncDefaultRetrieveSkill(trx, workspaceId, agentId, normalized);
    return mapAgent({
      ...row,
      source_ids: normalized.sourceScope.mode === "selected" ? normalized.sourceScope.sourceIds : [],
      default_retrieve_enabled: syncedDefaultRetrieveSkill ? normalized.retrievalEnabled : row.default_retrieve_enabled,
      default_retrieve_config: syncedDefaultRetrieveSkill ? toDefaultRetrieveSkillConfig(normalized) : row.default_retrieve_config,
    }, this.surfaceExtensions, this.skillSettings);
  }

  /**
   * Custom instructions are scoped authoring data. Keep the normalized authoring
   * row that powers operator reloads and the immutable draft projection together;
   * production resolution overlays the published revision instead of this row.
   */
  async updateCustomInstruction(
    agentId: string,
    workspaceId: string,
    customInstruction: string,
    options: AgentUpdateOptions = {},
  ): Promise<AgentRecord> {
    return withAgentDraftMutation(this.db, workspaceId, agentId, async (trx, snapshot) => {
      const result = await sql<AgentRow>`
        UPDATE agents
        SET behavior_settings = COALESCE(behavior_settings, '{}'::jsonb) || ${toJsonb({ customInstruction })},
            updated_at = ${currentTimestamp()}
        WHERE id = ${agentId}
          AND workspace_id = ${workspaceId}
          AND (${options.expectedUpdatedAt ?? null}::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', ${options.expectedUpdatedAt ?? null}::timestamptz))
        RETURNING ${agentColumns}
      `.execute(trx);
      const row = result.rows[0];
      if (!row) {
        throw options.expectedUpdatedAt
          ? conflict("Agent was updated by another writer; reload before saving again")
          : notFound("Agent not found");
      }
      const saved = mapAgent(row, this.surfaceExtensions, this.skillSettings);
      return {
        result: saved,
        snapshot: { ...snapshot, customInstruction },
      };
    });
  }

  /** No live table to write — greeting exact content exists only in the draft/candidate/
   * published snapshot (spec 1150 F3), so this is a projection into `agent_drafts.snapshot`
   * and nothing else, unlike `updateCustomInstruction` above. */
  async updateDraftGreeting(agentId: string, workspaceId: string, input: AgentGreetingSnapshot, options: AgentGreetingUpdateOptions = {}): Promise<AgentGreetingSnapshot> {
    return withAgentDraftMutation(this.db, workspaceId, agentId, async (_trx, snapshot, generation) => {
      if (options.expectedDraftGeneration !== undefined && generation !== options.expectedDraftGeneration) {
        throw conflict("Agent draft changed before the greeting proposal was applied; reload before saving again");
      }
      return { result: input, snapshot: { ...snapshot, greeting: input } };
    });
  }

  async listDirectives(agentId: string, workspaceId: string): Promise<AuthoredDirective[]> {
    const result = await sql<AgentDirectiveRow>`
      SELECT agent_directives.*
      FROM agent_directives
      INNER JOIN agents ON agents.id = agent_directives.agent_id
      WHERE agent_directives.agent_id = ${agentId}
        AND agents.workspace_id = ${workspaceId}
      ORDER BY agent_directives.created_at ASC, agent_directives.id ASC
    `.execute(this.db);
    return result.rows.map(mapDirectiveRow);
  }

  async createDirective(agentId: string, workspaceId: string, input: AuthoredDirectiveInput, options: AgentDirectiveUpdateOptions = {}): Promise<AuthoredDirective> {
    const directive: NormalizedAuthoredDirectiveInput = authoredDirectiveInputSchema.parse(input);
    return withAgentDraftMutation(this.db, workspaceId, agentId, async (trx, snapshot) => {
      let result: { rows: AgentDirectiveRow[] };
      try {
        result = await sql<AgentDirectiveRow>`
          WITH matched_agent AS (
            UPDATE agents
            SET updated_at = ${currentTimestamp()}
            WHERE id = ${agentId}
              AND workspace_id = ${workspaceId}
              AND (${options.expectedAgentUpdatedAt ?? null}::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', ${options.expectedAgentUpdatedAt ?? null}::timestamptz))
            RETURNING id
          )
          INSERT INTO agent_directives (
            agent_id,
            name,
            condition_kind,
            condition_description,
            action,
            priority,
            required_capabilities,
            depends_on,
            excludes,
            routes,
            surfaces,
            scope_tags,
            description,
            binding,
            lifecycle,
            enabled,
            coverage_criteria,
            metadata, created_at
          )
          SELECT
            matched_agent.id,
            ${directive.name},
            ${directive.condition.kind},
            ${directive.condition.kind === "contextual" ? directive.condition.description : null},
            ${directive.action},
            ${directive.priority},
            ${sql.val(directive.requiredCapabilities)}::text[],
            ${sql.val(directive.dependsOn)}::text[],
            ${sql.val(directive.excludes)}::text[],
            ${sql.val(directive.routes)}::text[],
            ${sql.val(directive.surfaces)}::text[],
            ${sql.val(directive.tags)}::text[],
            ${directive.description},
            ${toJsonb(directive.binding)},
            ${toJsonb(directive.lifecycle)},
            ${directive.enabled},
            ${directive.coverageCriteria ? toJsonb(directive.coverageCriteria) : null},
            ${toJsonb(directive.metadata)}, clock_timestamp() -- not now(): directives created in one transaction list in creation order
          FROM matched_agent
          RETURNING *
        `.execute(trx);
      } catch (error) {
        if (isAgentDirectiveNameUniqueViolation(error)) {
          throw directiveNameConflict(directive.name);
        }
        throw error;
      }
      const row = result.rows[0];
      if (!row) {
        throw options.expectedAgentUpdatedAt ? conflict("Agent was updated by another writer; reload before saving again") : notFound("Agent not found");
      }
      const saved = mapDirectiveRow(row);
      return {
        result: saved,
        snapshot: {
          ...snapshot,
          directives: [...snapshot.directives.filter((existing) => existing.id !== saved.id), saved],
        },
        ...(options.onCommitted ? { onCommitted: (transaction: Db) => options.onCommitted!(transaction, saved) } : {}),
      };
    });
  }

  async updateDirective(
    agentId: string,
    workspaceId: string,
    directiveId: string,
    input: Partial<AuthoredDirectiveInput>,
    options: AgentDirectiveUpdateOptions = {},
  ): Promise<AuthoredDirective> {
    return withAgentDraftMutation(this.db, workspaceId, agentId, async (trx, snapshot) => {
      const existingResult = await sql<AgentDirectiveRow>`
        SELECT agent_directives.*
        FROM agent_directives
        INNER JOIN agents ON agents.id = agent_directives.agent_id
        WHERE agent_directives.id = ${directiveId}
          AND agent_directives.agent_id = ${agentId}
          AND agents.workspace_id = ${workspaceId}
      `.execute(trx);
      const existingRow = existingResult.rows[0];
      if (!existingRow) {
        throw options.expectedUpdatedAt ? conflict("Directive was updated by another writer; reload before saving again") : notFound("Directive not found");
      }
      const existing = mapDirectiveRow(existingRow);
      const directive: NormalizedAuthoredDirectiveInput = authoredDirectiveInputSchema.parse({
        name: input.name ?? existing.name,
        condition: input.condition ?? existing.condition,
        action: input.action ?? existing.action,
        priority: hasOwn(input, "priority") ? input.priority : existing.priority,
        requiredCapabilities: input.requiredCapabilities ?? existing.requiredCapabilities,
        dependsOn: input.dependsOn ?? existing.dependsOn,
        excludes: input.excludes ?? existing.excludes,
        routes: input.routes ?? existing.routes,
        surfaces: input.surfaces ?? existing.surfaces,
        tags: input.tags ?? existing.tags,
        description: hasOwn(input, "description") ? input.description : existing.description,
        binding: hasOwn(input, "binding") ? input.binding : existing.binding,
        lifecycle: hasOwn(input, "lifecycle") ? input.lifecycle : existing.lifecycle,
        coverageCriteria: hasOwn(input, "coverageCriteria") ? input.coverageCriteria : existing.coverageCriteria,
        enabled: hasOwn(input, "enabled") ? input.enabled : existing.enabled,
        metadata: input.metadata ?? existing.metadata,
      });
      let rows: AgentDirectiveRow[];
      try {
        const result = await sql<AgentDirectiveRow>`
        WITH updated_directive AS (
          UPDATE agent_directives
          SET name = ${directive.name},
            condition_kind = ${directive.condition.kind},
            condition_description = ${directive.condition.kind === "contextual" ? directive.condition.description : null},
            action = ${directive.action},
            priority = ${directive.priority},
            required_capabilities = ${sql.val(directive.requiredCapabilities)}::text[],
            depends_on = ${sql.val(directive.dependsOn)}::text[],
            excludes = ${sql.val(directive.excludes)}::text[],
            routes = ${sql.val(directive.routes)}::text[],
            surfaces = ${sql.val(directive.surfaces)}::text[],
            scope_tags = ${sql.val(directive.tags)}::text[],
            description = ${directive.description},
            binding = ${toJsonb(directive.binding)},
            lifecycle = ${toJsonb(directive.lifecycle)},
            enabled = ${directive.enabled},
            coverage_criteria = ${directive.coverageCriteria ? toJsonb(directive.coverageCriteria) : null},
            metadata = ${toJsonb(directive.metadata)},
            updated_at = ${currentTimestamp()}
          FROM agents
          WHERE agent_directives.id = ${directiveId}
            AND agent_directives.agent_id = ${agentId}
            AND agents.id = agent_directives.agent_id
            AND agents.workspace_id = ${workspaceId}
            AND (${options.expectedUpdatedAt ?? null}::timestamptz IS NULL OR date_trunc('milliseconds', agent_directives.updated_at) = date_trunc('milliseconds', ${options.expectedUpdatedAt ?? null}::timestamptz))
          RETURNING agent_directives.*
        ), touched_agent AS (
          UPDATE agents
          SET updated_at = ${currentTimestamp()}
          FROM updated_directive
          WHERE agents.id = updated_directive.agent_id
          RETURNING agents.id
        )
        SELECT updated_directive.*
        FROM updated_directive
        INNER JOIN touched_agent ON touched_agent.id = updated_directive.agent_id
        `.execute(trx);
        rows = result.rows;
      } catch (error) {
        if (isAgentDirectiveNameUniqueViolation(error)) {
          throw directiveNameConflict(directive.name);
        }
        throw error;
      }
      const row = rows[0];
      if (!row) {
        throw options.expectedUpdatedAt ? conflict("Directive was updated by another writer; reload before saving again") : notFound("Directive not found");
      }
      const saved = mapDirectiveRow(row);
      return {
        result: saved,
        snapshot: {
          ...snapshot,
          directives: [...snapshot.directives.filter((current) => current.id !== saved.id), saved],
        },
        ...(options.onCommitted ? { onCommitted: (transaction: Db) => options.onCommitted!(transaction, saved) } : {}),
      };
    });
  }

  async deleteDirective(agentId: string, workspaceId: string, directiveId: string, options: AgentDirectiveUpdateOptions = {}): Promise<boolean> {
    return withAgentDraftMutation(this.db, workspaceId, agentId, async (trx, snapshot) => {
      const result = await sql<{ deleted: boolean }>`
      WITH deleted_directive AS (
        DELETE FROM agent_directives
        USING agents
        WHERE agent_directives.id = ${directiveId}
          AND agent_directives.agent_id = ${agentId}
          AND agents.id = agent_directives.agent_id
          AND agents.workspace_id = ${workspaceId}
          AND ${optionalTimestampMatch(sql.ref("agent_directives.updated_at"), options.expectedUpdatedAt)}
        RETURNING agent_directives.agent_id
      ), touched_agent AS (
        UPDATE agents
        SET updated_at = ${currentTimestamp()}
        FROM deleted_directive
        WHERE agents.id = deleted_directive.agent_id
        RETURNING agents.id
      )
      SELECT EXISTS(SELECT 1 FROM touched_agent) AS deleted
      `.execute(trx);
      const deleted = result.rows[0]?.deleted ?? false;
      return deleted
        ? {
            result: true,
            snapshot: {
              ...snapshot,
              directives: snapshot.directives.filter((directive) => directive.id !== directiveId),
            },
            ...(options.onCommitted ? { onCommitted: (transaction: Db) => options.onCommitted!(transaction, { directiveId }) } : {}),
          }
        : { result: false, unchanged: true };
    });
  }

  async setDefault(workspaceId: string, agentId: string): Promise<void> {
    await this.db
      .updateTable("workspaces")
      .set({ default_agent_id: agentId, updated_at: currentTimestamp() })
      .where("id", "=", workspaceId)
      .execute();
  }

  async deleteByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<boolean> {
    const result = await this.db
      .deleteFrom("agents")
      .where("id", "=", agentId)
      .where("workspace_id", "=", workspaceId)
      .executeTakeFirst();
    return (result.numDeletedRows ?? 0n) > 0n;
  }

  async countByWorkspaceId(workspaceId: string): Promise<number> {
    const row = await this.db
      .selectFrom("agents")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("workspace_id", "=", workspaceId)
      .executeTakeFirst();
    return row ? Number(row.count) : 0;
  }

  private async replaceSourceScope(
    db: Db,
    agentId: string,
    sourceScope: NormalizedAgentInput["sourceScope"],
  ): Promise<void> {
    await db
      .deleteFrom("agent_document_sources")
      .where("agent_id", "=", agentId)
      .execute();
    const sourceIds = persistableSourceIds(sourceScope);
    if (sourceScope.mode !== "selected" || sourceIds.length === 0) {
      return;
    }
    await sql`
      INSERT INTO agent_document_sources (agent_id, source_id)
      SELECT ${agentId}::uuid, UNNEST(${sql.val(sourceIds)}::uuid[])
      ON CONFLICT DO NOTHING
    `.execute(db);
  }

  /**
   * Keeps the agent's default-answer retrieve skill (`agent_skills` row named
   * "answer") aligned with its retrieval settings, creating it when absent.
   *
   * Migration 110 backfilled this row only for agents that existed when it ran;
   * every agent created since the unified skill model (#766) never got one, so
   * the Skills UI has no retrieve card to show and no skillId an operator could
   * PATCH. Self-healing here (on both create and update) closes that gap for an
   * agent as soon as either path touches it, without a separate backfill.
   *
   * Tries the update first because it is the common case (a row already exists).
   * Only inserts when no row was updated *and* the agent has no default-answer
   * skill of any other kind - `agent_skills_one_default_answer` allows exactly
   * one, and a differently-kinded one would mean an operator deliberately swapped
   * retrieval out as the agent's default answer, which this sync must not undo.
   */
  private async syncDefaultRetrieveSkill(
    db: Db,
    workspaceId: string,
    agentId: string,
    agent: NormalizedAgentInput,
  ): Promise<boolean> {
    const config = toDefaultRetrieveSkillConfig(agent);
    const updated = await db
      .updateTable("agent_skills")
      .set({
        enabled: agent.retrievalEnabled,
        // Replace the projected retrieve config instead of shallow-merging so
        // sourceScope and renamed instruction fields cannot retain stale values.
        config: toJsonb(config),
        updated_at: currentTimestamp(),
      })
      .where("agent_id", "=", agentId)
      .where("kind", "=", "retrieve")
      .where("invocation_mode", "=", "default_answer")
      .returning("id")
      .executeTakeFirst();
    if (updated) {
      return true;
    }
    const inserted = await sql<{ id: string }>`
      INSERT INTO agent_skills (
        id, workspace_id, agent_id, skill_name, kind, target_type, target_id, config, invocation_mode, enabled
      )
      SELECT gen_random_uuid(), ${workspaceId}, ${agentId}, 'answer', 'retrieve', 'source_scope', NULL, ${toJsonb(config)}, 'default_answer', ${agent.retrievalEnabled}
      WHERE NOT EXISTS (
        SELECT 1 FROM agent_skills WHERE agent_id = ${agentId} AND invocation_mode = 'default_answer'
      )
      ON CONFLICT (agent_id, skill_name) DO NOTHING
      RETURNING id
    `.execute(db);
    return inserted.rows.length > 0;
  }
}
