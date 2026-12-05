import type { SkillDefinition, SkillExecution } from "../skills/public.js";
import type { AgentSkillKindRuntime, AgentSkillRunRefusal } from "../../shared/domain/agentSkillKindRuntime.js";
import type { CapabilityPolicy } from "../../shared/domain/capabilityPolicy.js";
import type { ConversationSkill } from "../../shared/domain/conversationSkills.js";
import type { AgentSkillKind } from "./domain.js";

/** Each agent skill kind's runtime, as the module that owns the kind declares it; composition assembles it. */
export type AgentSkillKindRuntimes = Readonly<Record<AgentSkillKind, AgentSkillKindRuntime>>;

/** The runtime declared for a kind, or undefined for a kind the table does not hold (a release row's kind is an open string). */
export const agentSkillKindRuntime = (
  kinds: Partial<AgentSkillKindRuntimes>,
  kind: string,
): AgentSkillKindRuntime | undefined =>
  Object.hasOwn(kinds, kind) ? kinds[kind as AgentSkillKind] : undefined;

/** What deciding whether a workspace may run a skill of some kind reads. */
interface AgentSkillCapabilityRequirements {
  readonly kinds: Partial<AgentSkillKindRuntimes>;
  readonly capabilityPolicy: Pick<CapabilityPolicy, "can">;
}

/**
 * Whether the workspace denies a capability a skill of this kind requires. Every caller that runs
 * an agent skill outside a routine asks this. Fails closed: a capability check that throws, or a
 * kind with no declared runtime, counts as a denial.
 */
export const agentSkillCapabilityDenied = async (
  requirements: AgentSkillCapabilityRequirements,
  workspaceId: string,
  kind: string,
): Promise<boolean> => {
  const runtime = agentSkillKindRuntime(requirements.kinds, kind);
  if (!runtime) {
    return true;
  }
  for (const capability of runtime.requiredCapabilities) {
    try {
      const decision = await requirements.capabilityPolicy.can({ capability, workspaceId });
      if (!decision.allowed) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
};

type WebhookProvider = Extract<SkillExecution, { kind: "webhook" }>["provider"];
type DeliveryDestination = Extract<SkillExecution, { kind: "delivery_pipeline" }>["destinations"][number];

const isWebhookProvider = (value: unknown): value is WebhookProvider =>
  value === "make" || value === "zapier" || value === "custom";

const isDeliveryDestination = (value: unknown): value is DeliveryDestination =>
  value === "email" || value === "webhook";

const executionFromConfig = (value: unknown): SkillExecution | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === "internal" && typeof candidate.adapter === "string") {
    return {
      kind: "internal",
      adapter: candidate.adapter,
      ...(typeof candidate.enqueue === "boolean" ? { enqueue: candidate.enqueue } : {}),
    };
  }
  if (candidate.kind === "delivery_pipeline" && typeof candidate.adapter === "string") {
    return {
      kind: "delivery_pipeline",
      adapter: candidate.adapter,
      destinations: Array.isArray(candidate.destinations)
        ? candidate.destinations.filter(isDeliveryDestination)
        : [],
      enqueue: typeof candidate.enqueue === "boolean" ? candidate.enqueue : false,
    };
  }
  if (
    candidate.kind === "webhook" &&
    isWebhookProvider(candidate.provider) &&
    typeof candidate.endpointId === "string"
  ) {
    return {
      kind: "webhook",
      provider: candidate.provider,
      endpointId: candidate.endpointId,
      enqueue: typeof candidate.enqueue === "boolean" ? candidate.enqueue : false,
      ...(typeof candidate.timeoutMs === "number" ? { timeoutMs: candidate.timeoutMs } : {}),
    };
  }
  return null;
};

/**
 * How an agent skill runs: the execution its config names (`config.execution`), else in process
 * through its kind's executor adapter. `kinds` holds the kinds whose default this caller runs; a
 * kind it leaves out, or a kind no table knows (a frozen release row's kind is an open string),
 * has no default execution.
 */
export const agentSkillExecution = (
  skill: { readonly kind: string; readonly config?: Record<string, unknown> },
  kinds: Partial<AgentSkillKindRuntimes>,
): SkillExecution | undefined => {
  const configured = executionFromConfig(skill.config?.execution);
  if (configured) {
    return configured;
  }
  const runtime = agentSkillKindRuntime(kinds, skill.kind);
  return runtime ? { kind: "internal", adapter: runtime.executorAdapter, enqueue: false } : undefined;
};

/** The skill definition an agent skill runs as, handed to its executor. */
export type AgentSkillRunDefinition = SkillDefinition & {
  metadata?: Record<string, unknown>;
};

type RunnableAgentSkill = Pick<ConversationSkill, "id" | "skillName" | "kind" | "config">;

/** What the callers that run an agent skill decide for themselves. */
interface AgentSkillRunShape {
  description: string;
  supportedCallers: SkillDefinition["supportedCallers"];
  requiredCapabilities: readonly string[];
  execution: SkillExecution | undefined;
  requiresDurableConversation?: boolean;
}

export const agentSkillRunDefinition = (
  skill: RunnableAgentSkill,
  shape: AgentSkillRunShape,
): AgentSkillRunDefinition => ({
  name: skill.skillName,
  displayName: skill.skillName,
  description: shape.description,
  owner: "platform",
  executionClass: "interactive",
  supportedCallers: shape.supportedCallers,
  requiredCapabilities: [...shape.requiredCapabilities],
  contractReferences: [],
  execution: shape.execution,
  diagnostics: {
    defined: true,
    shapeAware: false,
    strategyAware: false,
  },
  steps: [],
  ...(shape.requiresDurableConversation ? { requiresDurableConversation: true } : {}),
  metadata: {
    agentSkillId: skill.id,
    agentSkillKind: skill.kind,
    ...(skill.kind === "retrieve" ? { retrieveConfig: skill.config ?? {} } : {}),
  },
});

/**
 * Kinds whose default execution never resolves a context variable: API request skills run from
 * routines only. A resolver skill whose config names an execution still runs it, whatever its kind.
 */
const ROUTINE_ONLY_KINDS: ReadonlySet<string> = new Set<AgentSkillKind>(["api_request"]);

/** What a context variable's resolver skill runs as, or why it runs nothing. */
type ContextResolverSkillRun =
  | { readonly definition: AgentSkillRunDefinition }
  | { readonly refused: AgentSkillRunRefusal };

/**
 * How a context variable's resolver skill runs, or why it does not. The workspace must grant every
 * capability the skill's kind requires, by the check a chat turn makes. A resolver hands its skill
 * the visitor's scope, never the conversation, so a kind whose executor resolves delivery or state
 * through the persisted conversation row never runs as one.
 */
export const contextResolverSkillRun = async (
  workspaceId: string,
  skill: RunnableAgentSkill,
  requirements: AgentSkillCapabilityRequirements & { readonly kinds: AgentSkillKindRuntimes },
): Promise<ContextResolverSkillRun> => {
  const runtime = agentSkillKindRuntime(requirements.kinds, skill.kind);
  if (!runtime || await agentSkillCapabilityDenied(requirements, workspaceId, skill.kind)) {
    return { refused: "capability_denied" };
  }
  if (runtime.requiresDurableConversation) {
    return { refused: "requires_durable_conversation" };
  }
  return {
    definition: agentSkillRunDefinition(skill, {
      description: "Context variable resolver skill routed through the skill executor registry.",
      supportedCallers: [],
      requiredCapabilities: runtime.requiredCapabilities,
      execution: agentSkillExecution(skill, ROUTINE_ONLY_KINDS.has(skill.kind) ? {} : requirements.kinds),
    }),
  };
};
