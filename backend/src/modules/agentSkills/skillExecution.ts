import type { SkillExecution } from "../skills/public.js";
import type { AgentSkillKind } from "./domain.js";

/**
 * What running one kind of agent skill needs, whether a routine step or a chat turn runs it.
 * Each kind's own module declares it beside its routine skill resolver, which reads the same
 * declaration; composition assembles the table, since the kind modules sit on the far side of
 * the module cycle this one is in.
 */
export interface AgentSkillKindRuntime {
  /** The executor adapter a skill of this kind runs through when its config names no execution. */
  readonly executorAdapter: string;
  /** The workspace capabilities running a skill of this kind requires. */
  readonly requiredCapabilities: readonly string[];
  /** The kind's executor resolves delivery or state through the persisted conversation row. */
  readonly requiresDurableConversation?: boolean;
}

export type AgentSkillKindRuntimes = Readonly<Record<AgentSkillKind, AgentSkillKindRuntime>>;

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
  const runtime = Object.hasOwn(kinds, skill.kind) ? kinds[skill.kind as AgentSkillKind] : undefined;
  return runtime ? { kind: "internal", adapter: runtime.executorAdapter, enqueue: false } : undefined;
};
