import type {
  ConversationRoutineSkillDispatcher,
  RoutineSkillResult,
  StagedContext,
} from "@radioso/conversation-contract";
import {
  noopSkillEmitPort,
  type SkillDefinition,
  type SkillDispatchResult,
  type SkillExecutorRegistry,
} from "../skills/public.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import { traceOperation } from "../../shared/observability/tracing/operations.js";
import { resolveSkillArguments, resolveUntypedSkillArguments } from "./skillArgumentResolver.js";
import { skillActsOutsideConversation } from "../retrieval/public.js";
import type { ConversationDurability, SkillEffectPolicy } from "../../shared/domain/turnExecutionMode.js";
import { withConversationSkills, type ConversationSkillSet } from "../../shared/domain/conversationSkills.js";

type RoutineCapabilityGate = (capability: string) => Promise<{ allowed: boolean; reason?: string }>;

interface RoutineSkillExecutorDispatcherOptions {
  capabilityGate?: RoutineCapabilityGate;
  metricsRegistry?: MetricsRegistry | null;
  workspaceId?: string;
  accountId?: string;
  throwIfCancelled?: () => void;
  skillEffects?: SkillEffectPolicy;
  conversationDurability?: ConversationDurability;
  /** The skills the conversation runs (its release's), handed to every executor this dispatches. */
  conversationSkills?: ConversationSkillSet;
}

const allowAllRoutineCapabilityGate: RoutineCapabilityGate = async () => ({ allowed: true });
const routineDispatchFailureReasons = new Set([
  "unknown_skill",
  "no_execution",
  "no_executor",
  "capability_denied",
  "executor_error",
  "deferred",
  "suppressed_for_safe_test",
  "requires_durable_conversation",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const contextVariableNameFor = (staged: StagedContext): string | null => {
  const metadataName = isRecord(staged.metadata) && typeof staged.metadata.variableName === "string"
    ? staged.metadata.variableName
    : null;
  const fallbackName = typeof staged.id === "string" ? staged.id : null;
  const name = metadataName ?? fallbackName;
  return name && name.trim().length > 0 ? name : null;
};

const contextVariableValueFor = (name: string, data: unknown): unknown => {
  if (name === "page_context") {
    return data;
  }
  if (isRecord(data) && data.kind === "variable" && "value" in data) {
    return data.value;
  }
  return data;
};

/** A context variable the host verified: staged at the `verified` tier, which a `signed` definition maps to. */
const isVerifiedContextVariable = (staged: StagedContext): boolean =>
  isRecord(staged.metadata) && (staged.metadata.trustTier === "verified" || staged.metadata.trustTier === "signed");

/** The turn's context variable values, and which of them the host verified, for argument origins. */
const contextValuesFromStagedContext = (
  stagedContext: readonly StagedContext[],
): { values: Record<string, unknown>; verified: Set<string> } => {
  const values: Record<string, unknown> = {};
  const verified = new Set<string>();
  for (const staged of stagedContext) {
    if (staged.kind !== "context_variable") {
      continue;
    }
    const name = contextVariableNameFor(staged);
    if (!name) {
      continue;
    }
    values[name] = contextVariableValueFor(name, staged.data);
    if (isVerifiedContextVariable(staged)) verified.add(name);
    else verified.delete(name);
  }
  return { values, verified };
};

/**
 * The arguments a skill step's skill is called with, and where each came from. Typed steps resolve
 * authored input bindings first. During the FR-019 compatibility window, untyped/legacy steps still
 * pass captured variables through so external-skill slotBinding routing keeps working — a sensitive
 * slot's masked, since no binding named it. This is the one place a skill's arguments are built, so
 * every executor (webhook, Slack, email, MCP, notify) gets the same rule.
 */
export const skillStepArguments = (
  { inputBindings, state, turn, sensitiveSlotKeys }: Parameters<ConversationRoutineSkillDispatcher["dispatch"]>[0],
): ReturnType<typeof resolveSkillArguments> => {
  const context = contextValuesFromStagedContext(turn.stagedContext);
  return inputBindings && Object.keys(inputBindings).length > 0
    ? resolveSkillArguments(inputBindings, state.variables ?? {}, context.values, context.verified)
    : resolveUntypedSkillArguments(state.variables ?? {}, sensitiveSlotKeys);
};

/**
 * Resolves an authored routine skill reference (its `@name`) to the runtime skill
 * definition that carries the execution descriptor. The built-in resolver is
 * backed by the static skill list; per-agent external (MCP) skills extend this
 * seam without touching the dispatcher or the runner.
 */
export interface RoutineSkillResolver {
  resolve(skillName: string): SkillDefinition | null;
}

export interface RoutineExternalEffectInterceptor {
  dispatch(input: {
    skillName: string;
    state: Parameters<ConversationRoutineSkillDispatcher["dispatch"]>[0]["state"];
    stepId: string;
    occurrenceOrdinal: number;
    resolvedInput: Record<string, unknown>;
    idempotencyKey?: string;
    execute(): Promise<RoutineSkillResult>;
  }): Promise<RoutineSkillResult>;
}

/** Whether running a resolved skill can reach outside the conversation (an email, a webhook). */
const definitionActsOutsideConversation = (skill: SkillDefinition): boolean =>
  skillActsOutsideConversation({
    retrieval: skill.owner === "retrieval",
    execution: skill.execution,
    readOnly: skill.readOnly === true,
  });

/** Resolves routine skill references against a fixed set of skill definitions. */
export class StaticRoutineSkillResolver implements RoutineSkillResolver {
  private readonly byName: Map<string, SkillDefinition>;

  constructor(skills: readonly SkillDefinition[], private readonly delegate: RoutineSkillResolver | null = null) {
    this.byName = new Map(skills.map((skill) => [skill.name, skill]));
  }

  resolve(skillName: string): SkillDefinition | null {
    return this.byName.get(skillName) ?? this.delegate?.resolve(skillName) ?? null;
  }
}

/**
 * Bridges a Routine skill (tool) step to the shared skill-executor port: resolve
 * the authored skill by name, dispatch it through the same registry the chat turn
 * uses, and project the {@link SkillOutcome} onto a {@link RoutineSkillResult} the
 * runner branches on. A custom (fine-grained) status survives the projection
 * verbatim — the closed-enum → open-union seam that lets condition-gated branches
 * match service-shaped outcomes.
 *
 * It knows nothing about any concrete skill or transport (MCP, retrieval, …):
 * those live behind the executor registry, so external MCP skills become usable
 * in routines with no change to this bridge.
 */
export class RoutineSkillExecutorDispatcher implements ConversationRoutineSkillDispatcher {
  private readonly capabilityGate: RoutineCapabilityGate;
  private readonly metricsRegistry: MetricsRegistry | null;
  private readonly workspaceId?: string;
  private readonly accountId?: string;
  private readonly throwIfCancelled?: () => void;
  private readonly skillEffects: SkillEffectPolicy;
  private readonly conversationDurability: ConversationDurability;
  private readonly conversationSkills?: ConversationSkillSet;

  constructor(
    private readonly resolver: RoutineSkillResolver,
    private readonly executorRegistry: SkillExecutorRegistry,
    options: RoutineSkillExecutorDispatcherOptions = {},
  ) {
    this.capabilityGate = options.capabilityGate ?? allowAllRoutineCapabilityGate;
    this.metricsRegistry = options.metricsRegistry ?? null;
    this.workspaceId = options.workspaceId;
    this.accountId = options.accountId;
    this.throwIfCancelled = options.throwIfCancelled;
    this.skillEffects = options.skillEffects ?? "allowed";
    this.conversationDurability = options.conversationDurability ?? "durable";
    this.conversationSkills = options.conversationSkills;
  }

  async dispatch(
    input: Parameters<ConversationRoutineSkillDispatcher["dispatch"]>[0],
  ): Promise<RoutineSkillResult> {
    return this.dispatchWithExternalEffectInterceptor(input);
  }

  /**
   * Whether running `skillName` can act outside the conversation, by the rule a dispatch applies,
   * read without running it. A skill that does not resolve never runs, so it acts nowhere; the
   * production chain ends in the external-tool resolver, which takes any remaining name as an MCP
   * tool, so there a removed or misspelled name reads as acting outside.
   */
  actsOutsideConversation(skillName: string): boolean {
    const skill = this.resolver.resolve(skillName);
    return skill?.execution ? definitionActsOutsideConversation(skill) : false;
  }

  async dispatchWithExternalEffectInterceptor(
    input: Parameters<ConversationRoutineSkillDispatcher["dispatch"]>[0],
    externalEffectInterceptor?: RoutineExternalEffectInterceptor,
  ): Promise<RoutineSkillResult> {
    const { skillName, state } = input;

    return traceOperation({
      name: "routine.skill.dispatch",
      attributes: routineDispatchTraceAttributes(skillName, state),
      run: async () => {
        const result = await this.dispatchInner(input, externalEffectInterceptor);
        this.recordDispatchMetric(result);
        return result;
      },
      resultAttributes: routineDispatchResultAttributes,
    });
  }

  private async dispatchInner(
    input: Parameters<ConversationRoutineSkillDispatcher["dispatch"]>[0],
    externalEffectInterceptor?: RoutineExternalEffectInterceptor,
  ): Promise<RoutineSkillResult> {
    const { skillName, state, turn, inputBindings } = input;
    const stepId = state.path.at(-1);
    // A routine runs on a resumable state machine, and the runner resolves this
    // BEFORE the turn is persisted — so throwing here would 500 the turn AND leave
    // the routine pinned at this step, re-throwing on every subsequent turn (a
    // permanently wedged conversation). An unresolvable / deferred skill is an
    // author/config error, not a programming bug, so it must degrade to a `failed`
    // result the runner advances off (its outgoing edges / a fallback branch).
    const skill = this.resolver.resolve(skillName);
    if (!skill) {
      return unavailable(skillName, "unknown_skill");
    }
    if (!skill.execution) {
      return unavailable(skillName, "no_execution");
    }
    // Whether running the skill can reach outside the conversation (an email, a webhook). A
    // safe test runs only the skills that cannot, by the same rule that decides which agent
    // skills a safe test may run and which routine replies live chat saves before showing.
    const actsOutsideConversation = definitionActsOutsideConversation(skill);
    if (this.skillEffects === "suppressed" && actsOutsideConversation) {
      return unavailable(skillName, "suppressed_for_safe_test");
    }
    if (this.conversationDurability === "ephemeral" && skill.requiresDurableConversation) {
      return unavailable(skillName, "requires_durable_conversation");
    }
    const executor = this.executorRegistry.resolve(skill.execution);
    if (!executor) {
      return unavailable(skillName, "no_executor");
    }
    const deniedCapability = await this.firstDeniedCapability(skill);
    if (deniedCapability) {
      return unavailable(skillName, "capability_denied");
    }

    // From here the executor runs, so the skill may act before the turn is saved: the result
    // reports whether that can reach outside the conversation, even when the executor fails.
    const { values: collected, origins: collectedOrigins } = skillStepArguments(input);
    // A binding that names a sensitive slot hands the skill the value itself; the executor masks it
    // in every copy it keeps beyond the delivery (the workspace event log's contact request).
    const sensitiveInputKeys = Object.entries(inputBindings ?? {})
      .filter(([, binding]) => binding.kind === "variableRef" && (input.sensitiveSlotKeys ?? []).includes(binding.ref))
      .map(([inputKey]) => inputKey);
    const execute = async (): Promise<RoutineSkillResult> => {
      let result: SkillDispatchResult;
      this.throwIfCancelled?.();
      try {
        result = await executor.dispatch({
          skill,
          collected,
          collectedOrigins,
          context: {
            turn,
            agentId: turn.agent.id,
            sessionId: turn.sessionId,
            ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
            // In the chat subsystem the routine state machine is keyed by the
            // conversation id, which TurnContext carries as `sessionId`. Surface it
            // under the name the action outbox + contact-delivery resolver expect so a
            // notify skill can scope its enqueue (recipients + dedup) to the conversation.
            conversationId: turn.sessionId,
            // Whether that id is a stored conversation. A private test's is minted for the test and
            // never stored, so an executor writing a row keyed to the conversation leaves it unset.
            conversationDurability: this.conversationDurability,
            routineId: state.routineId,
            ...(stepId ? { stepId } : {}),
            ...(sensitiveInputKeys.length > 0 ? { sensitiveInputKeys } : {}),
            ...(this.workspaceId ? { workspaceId: this.workspaceId } : {}),
            ...(this.accountId ? { accountId: this.accountId } : {}),
            ...withConversationSkills(this.conversationSkills),
          },
          emit: noopSkillEmitPort,
        });
      } catch {
        return unavailable(skillName, "executor_error", actsOutsideConversation);
      }

      if (result.disposition !== "settled") {
        // No v1 executor defers; the async-weave (reconcile a deferred result in a
        // later turn) isn't wired for routines, so degrade rather than wedge.
        return unavailable(skillName, "deferred", actsOutsideConversation);
      }

      const failureReason = result.outcome.status === "failed"
        ? result.outcome.error?.code
          ?? (typeof result.outcome.outputs?.reason === "string" ? result.outcome.outputs.reason : undefined)
        : undefined;
      const metadata = failureReason
        ? { ...result.outcome.metadata, failureReason }
        : result.outcome.metadata;
      return {
        status: result.outcome.status,
        outputs: result.outcome.outputs,
        ...(result.outcome.outputContract ? { outputContract: result.outcome.outputContract } : {}),
        answer: result.outcome.answer,
        ...(metadata ? { metadata } : {}),
        actsOutsideConversation,
      };
    };

    if (actsOutsideConversation && externalEffectInterceptor && input.stepId && input.occurrenceOrdinal) {
      return externalEffectInterceptor.dispatch({
        skillName,
        state,
        stepId: input.stepId,
        occurrenceOrdinal: input.occurrenceOrdinal,
        resolvedInput: collected,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        execute,
      });
    }
    return execute();
  }

  private async firstDeniedCapability(skill: SkillDefinition): Promise<string | null> {
    for (const capability of skill.requiredCapabilities ?? []) {
      try {
        const decision = await this.capabilityGate(capability);
        if (!decision.allowed) {
          return "capability_denied";
        }
      } catch {
        return "capability_denied";
      }
    }
    return null;
  }

  private recordDispatchMetric(result: RoutineSkillResult): void {
    this.metricsRegistry?.incrementCounter("routine_skill_dispatch_total", {
      help: "Routine skill dispatch outcomes.",
      labels: routineDispatchMetricLabels(result),
    });
  }
}

// A recoverable failure: the runner branches on `status` and can read `outputs`
// (skill name + reason) for an outcome guard or operator triage. The same reason
// also rides in host-private `metadata.failureReason` (never rendered into routine
// prompts) so the engine can surface WHY on the trace step without changing the
// author-facing `outputs` shape. A skill refused before its executor ran did nothing.
function unavailable(skillName: string, reason: string, actsOutsideConversation = false): RoutineSkillResult {
  return {
    status: "failed",
    outputs: { skill: skillName, reason },
    metadata: { failureReason: reason },
    actsOutsideConversation,
  };
}

const routineDispatchTraceAttributes = (
  skillName: string,
  state: Parameters<ConversationRoutineSkillDispatcher["dispatch"]>[0]["state"],
): Record<string, string> => {
  const stepId = state.path.at(-1);
  return {
    "routine.id": state.routineId,
    ...(stepId ? { "routine.step_id": stepId } : {}),
    "skill.name": skillName,
  };
};

const routineDispatchResultAttributes = (result: RoutineSkillResult): Record<string, string> => {
  const reason = typeof result.outputs?.reason === "string" ? result.outputs.reason : undefined;
  return {
    "outcome.status": result.status,
    "outcome.reason": reason ?? result.status,
  };
};

const routineDispatchMetricLabels = (result: RoutineSkillResult): Record<string, string> => {
  if (result.status !== "failed") {
    return {
      outcome: "settled",
      reason: "none",
    };
  }
  const reason = typeof result.outputs?.reason === "string" ? result.outputs.reason : undefined;
  return {
    outcome: "failed",
    reason: reason && routineDispatchFailureReasons.has(reason) ? reason : "skill_failed",
  };
};
