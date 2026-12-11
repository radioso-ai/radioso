import type {
  ConversationRoutineActivator,
  ConversationRoutineReentryGate,
  ConversationRoutineSlotCorrection,
  ConversationTurnInterpretation,
  ConversationTurnInterpreter,
  Directive,
  DirectiveClassification,
  PreparedRoutineCandidates,
  RankableRoutineCandidates,
  RankedRoutineMatch,
  RoutineActivationResult,
  TurnContext,
} from "@radioso/conversation-contract";

import { CHAT_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import { GENERATION_SURFACE } from "../../../shared/domain/generationSurface.js";
import type { ModelCallUsageContext } from "../../../shared/domain/modelCallUsageContext.js";
import { addressesSurface } from "../../../shared/domain/steeringRule.js";
import type { LlmCapabilityResolveInput } from "../../../shared/infra/llm/workspaceContext.js";
import type { LlmProviderFailureClassification } from "../../../shared/infra/llm/llmProviderFailureClassification.js";
import { ModelCallShedError } from "../../../shared/infra/llm/modelCallAdmission.js";
import { ProviderRequestTimeoutError } from "../../../shared/infra/llm/providerTimeouts.js";
import type { MessageRecord } from "../../../shared/domain/messageRecord.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";
import { setTraceAttributes } from "../../../shared/observability/tracing/operations.js";
import type { RequestedDateRange } from "../../retrieval/public.js";
import type { PageReadCapability } from "./pageRead/pageReadDecision.js";
import { traceTurnResponseLanguage } from "./turnResponseLanguage.js";
import {
  estimateTurnPlanningContentTokens,
  TurnPlanService,
  type TurnPlanRequest,
  turnPlanDirectiveClassifications,
  type TurnPlan,
  type TurnPlanDirectiveCandidate,
  type TurnPlanStandingDirective,
  type TurnPlanStandingInstructions,
} from "./turnPlanService.js";

/** Why a turn never ran the fused planner (recorded for observability). */
export type TurnPlanBypassReason =
  | "active_routine"
  | "pending_clarification"
  | "suspended_routine"
  /** A picked card: its title is the item's text, so the planner would read the wrong language from it. */
  | "item_selection"
  | "routine_claim"
  | "routine_candidates_over_bound"
  | "directive_candidates_over_bound"
  | "prompt_tokens_over_budget";

/** Why a planner call produced no usable plan (adapters fall back). */
export type TurnPlanFailureReason = "invalid_or_error";

/**
 * How a `failed` outcome arose, for the outcome log only — `reason` stays the single
 * bare `"invalid_or_error"` on purpose (a stable metric label; see the comment on
 * `TurnPlanFailureReason`'s one value). Before this existed, a clean parse miss
 * (`invalid_output`), the planner's own call timing out (`timeout`), and any other
 * thrown error (`threw`) were one indistinguishable line.
 */
export type TurnPlanFailureSource = "threw" | "invalid_output" | "timeout";

/**
 * Why a planner failure stops the turn instead of falling back. Each says the provider (or
 * this instance) is saturated, out of credit, or too slow: the staged path would answer one
 * failed call with three or four more against the same provider, amplifying the overload.
 */
type TurnPlanDegradeReason = "rate_limited" | "quota_exhausted" | "provider_unavailable" | "timeout" | "capacity";

/** A planner failure that stops the turn. Internal: `plan()` records it, then throws `error`. */
interface DegradedTurnPlan {
  status: "degraded";
  reason: TurnPlanDegradeReason;
  error: unknown;
  failure?: LlmProviderFailureClassification;
}

/**
 * Whether the planner could write a quick reply this turn: `on`; `off_content_budget` when the
 * turn's content with the standing instructions was over `maxEstimatedContentTokens`; `disabled`
 * by composition's kill switch. `budgetEstimate` is the content estimate the budget judged, in
 * tokens. Neither key may hold "token" or "content": the telemetry redaction policy blanks those.
 */
interface QuickReplyLaneRecord {
  state: "on" | "off_content_budget" | "disabled";
  budgetEstimate: number;
}

/** One attempt's outcome, with the lane record once the turn reached the content budget. */
interface PlanAttempt {
  outcome: TurnPlanOutcome | DegradedTurnPlan;
  lane?: QuickReplyLaneRecord;
}

const DEGRADE_REASON_BY_KIND: Partial<Record<LlmProviderFailureClassification["kind"], TurnPlanDegradeReason>> = {
  rate_limited: "rate_limited",
  quota_exhausted: "quota_exhausted",
  provider_unavailable: "provider_unavailable",
};

/**
 * The planner failures the staged path cannot help with. Malformed output, a rejected request,
 * an unavailable model, or a rejected credential keep the staged fallback, which runs on its
 * own prompts and tier.
 */
const degradeReasonFor = (input: {
  failure: LlmProviderFailureClassification | null;
  error: unknown;
  timedOut: boolean;
}): TurnPlanDegradeReason | null => {
  if (input.timedOut) {
    return "timeout";
  }
  if (input.error instanceof ModelCallShedError) {
    return "capacity";
  }
  return input.failure ? DEGRADE_REASON_BY_KIND[input.failure.kind] ?? null : null;
};

/**
 * The per-turn plan outcome, memoized on the session. `planned` carries the plan
 * plus the SAME rankable routine candidates sent to the planner, so the routine
 * activator applies the precomputed rankings to the identical prepared set.
 * `bypassed`/`failed` mean every adapter takes its staged fallback — the staged
 * path is all-or-nothing per turn (never a planner/staged mix).
 */
export type TurnPlanOutcome =
  | { status: "planned"; plan: TurnPlan; prepared: RankableRoutineCandidates | null }
  | { status: "bypassed"; reason: TurnPlanBypassReason }
  | {
    status: "failed";
    reason: TurnPlanFailureReason;
    /** Always set by `resolvePlan`; optional only so a fixture that does not exercise this stays valid. */
    failureSource?: TurnPlanFailureSource;
    /** Absent for a clean miss or a timeout; present when the planner call threw something classifiable. */
    failure?: LlmProviderFailureClassification;
  };

/**
 * The lazy, memoized per-turn plan handle that rides on the session. Computation
 * starts on the FIRST `resolve` call and every later consumer awaits the same
 * promise. The routine activator adapter is the earliest consumer in the engine
 * schedule; it supplies the prepared routine candidates the planner ranks. Later
 * consumers (interpreter, response language, directive matcher) pass `null` —
 * by then the computation has already started, so their argument is ignored.
 * `bypass` pins a bypassed outcome if nothing has started yet (used by the
 * routine-claim short-circuit, where the routine owns the turn and planning the
 * route/language/directives for a normal answer would be wasted work).
 */
export interface ChatTurnPlanHandle {
  resolve(routinePreparation: RankableRoutineCandidates | null): Promise<TurnPlanOutcome>;
  bypass(reason: TurnPlanBypassReason): void;
}

export const createTurnPlanHandle = (
  compute: (routinePreparation: RankableRoutineCandidates | null) => Promise<TurnPlanOutcome>,
  onPinnedBypass?: (reason: TurnPlanBypassReason) => void,
): ChatTurnPlanHandle => {
  let memo: Promise<TurnPlanOutcome> | undefined;
  return {
    resolve(routinePreparation) {
      memo ??= compute(routinePreparation);
      return memo;
    },
    bypass(reason) {
      if (!memo) {
        onPinnedBypass?.(reason);
        memo = Promise.resolve({ status: "bypassed", reason });
      }
    },
  };
};

/**
 * A Promise-shaped thenable whose computation starts on first consumption. Used
 * for the response-language promise on planned turns: creating it must not start
 * the plan (the routine activator, which supplies the routine candidates, has to
 * be the first resolver), but any consumer that awaits it still triggers exactly
 * one computation.
 */
export const lazyPromise = <T>(compute: () => Promise<T>): Promise<T> => {
  let inner: Promise<T> | undefined;
  const ensure = (): Promise<T> => {
    inner ??= compute();
    return inner;
  };
  const thenable = {
    then: <TResult1 = T, TResult2 = never>(
      onfulfilled?: ((value: T) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ) => ensure().then(onfulfilled, onrejected),
    catch: <TResult = never>(onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null) =>
      ensure().catch(onrejected),
    finally: (onfinally?: (() => void) | null) => ensure().finally(onfinally),
    [Symbol.toStringTag]: "Promise",
  };
  return thenable;
};

export interface TurnPlanInputs {
  query: string;
  history: MessageRecord[];
  semanticRewriteInstructions?: string;
  lexicalRewriteInstructions?: string;
  conversationSummary?: string;
  /** The period the conversation's previous request resolved to. */
  priorRequestedDateRange?: RequestedDateRange;
  pageReadCapability?: PageReadCapability | null;
  /**
   * The owning module's prepared routine candidates for this turn (already
   * suppression/prefilter-bounded), or `null` when no routines are registered or
   * none survived preparation.
   */
  routinePreparation: PreparedRoutineCandidates | null;
  /** Union-of-routes contextual directive candidates (name + condition). */
  directiveCandidates: readonly TurnPlanDirectiveCandidate[];
  /** Bounded, redacted visitor context the directive conditions may reference. */
  visitorContext?: Record<string, unknown>;
  /**
   * The custom instruction and always-on answer directives a planner-written quick
   * reply must follow (see {@link standingInstructions}); absent means there are none.
   */
  standingInstructions?: TurnPlanStandingInstructions;
  /** The answering agent, for diagnostics only. */
  agentId?: string;
  /** The zone the turn reads today's date in; UTC when absent. */
  timeZone?: string;
  workspaceContext: LlmCapabilityResolveInput;
  usageContext: ModelCallUsageContext;
  signal?: AbortSignal;
}

/**
 * Builds and resolves the fused turn plan. Owns the fast-path eligibility bounds
 * (candidate counts, prompt-token budget) and the claim short-circuit; it does
 * NOT own the pre-engine bypass signals (active routine, pending clarification,
 * suspended routine) — {@link startTurnPlan} checks those from state the host
 * already has and simply never creates a handle. No new DB or model work exists
 * for bypass detection.
 */
export class TurnPlanCoordinator {
  private readonly bounds = CHAT_BEHAVIOR.turnPlanning;

  private readonly quickReplyLaneEnabled: boolean;

  constructor(
    private readonly service: TurnPlanService,
    private readonly logger?: AppLogger,
    private readonly metrics?: Pick<MetricsRegistry, "incrementCounter" | "observeHistogram"> | null,
    /** `quickReplyLaneEnabled: false` (composition's kill switch) plans every turn without the lane. */
    options: { quickReplyLaneEnabled?: boolean } = {},
  ) {
    this.quickReplyLaneEnabled = options.quickReplyLaneEnabled ?? true;
  }

  /**
   * The turn's plan outcome. Rejects, instead of returning `failed`, when the planner failed
   * because the provider or this instance is overloaded (see {@link TurnPlanDegradeReason}):
   * the turn then fails through the host's typed failure path with no staged fan-out.
   */
  async plan(input: TurnPlanInputs): Promise<TurnPlanOutcome> {
    const startedAt = Date.now();
    const { outcome, lane } = await this.computePlan(input);
    this.recordOutcome(input, outcome, Date.now() - startedAt, lane);
    if (outcome.status === "degraded") {
      throw outcome.error;
    }
    return outcome;
  }

  /** Records a host-known bypass without forcing lazy plan-input assembly. */
  recordBypass(reason: TurnPlanBypassReason): void {
    this.recordOutcome(undefined, { status: "bypassed", reason }, 0);
  }

  private async computePlan(input: TurnPlanInputs): Promise<PlanAttempt> {
    // A routine explicitly claims the turn — activate directly, no planner (the
    // turn is owned by the routine, so route/language/directive planning is moot).
    if (input.routinePreparation && input.routinePreparation.kind === "claim") {
      return { outcome: { status: "bypassed", reason: "routine_claim" } };
    }
    const prepared: RankableRoutineCandidates | null =
      input.routinePreparation && input.routinePreparation.kind === "rank"
        ? input.routinePreparation
        : null;

    if (prepared && prepared.candidates.length > this.bounds.maxRoutineCandidates) {
      return { outcome: { status: "bypassed", reason: "routine_candidates_over_bound" } };
    }
    if (input.directiveCandidates.length > this.bounds.maxDirectiveCandidates) {
      return { outcome: { status: "bypassed", reason: "directive_candidates_over_bound" } };
    }
    const withoutQuickReplyLane = {
      query: input.query,
      history: input.history.slice(-this.bounds.historyTailMessages),
      semanticRewriteInstructions: input.semanticRewriteInstructions,
      lexicalRewriteInstructions: input.lexicalRewriteInstructions,
      conversationSummary: input.conversationSummary,
      priorRequestedDateRange: input.priorRequestedDateRange,
      pageReadCapability: input.pageReadCapability,
      routineCandidates: prepared ? prepared.candidates : [],
      directiveCandidates: input.directiveCandidates,
      visitorContext: input.visitorContext,
      timeZone: input.timeZone,
      workspaceContext: input.workspaceContext,
      usageContext: input.usageContext,
      signal: input.signal,
    };
    if (!this.quickReplyLaneEnabled) {
      const lane: QuickReplyLaneRecord = {
        state: "disabled",
        budgetEstimate: estimateTurnPlanningContentTokens(withoutQuickReplyLane),
      };
      if (this.overContentBudget(lane.budgetEstimate)) {
        return { outcome: { status: "bypassed", reason: "prompt_tokens_over_budget" }, lane };
      }
      return { outcome: await this.resolvePlan(withoutQuickReplyLane, input.signal, prepared), lane };
    }
    const standing = input.standingInstructions ?? { directives: [] };
    const hasStandingInstructions = Boolean(standing.customInstruction) || standing.directives.length > 0;
    const withQuickReplyLane: TurnPlanRequest = {
      ...withoutQuickReplyLane,
      quickReplyLane: { standingInstructions: standing },
    };
    const budgetEstimate = estimateTurnPlanningContentTokens(withQuickReplyLane);
    if (!this.overContentBudget(budgetEstimate)) {
      return {
        outcome: await this.resolvePlan(withQuickReplyLane, input.signal, prepared),
        lane: { state: "on", budgetEstimate },
      };
    }
    const lane: QuickReplyLaneRecord = { state: "off_content_budget", budgetEstimate };
    // The standing instructions are the one part of the turn's content the planner needs
    // only for its own reply. When they alone push it over the budget, the turn still
    // plans, without them and without the quick-reply lane.
    if (!hasStandingInstructions || this.overContentBudget(estimateTurnPlanningContentTokens(withoutQuickReplyLane))) {
      return { outcome: { status: "bypassed", reason: "prompt_tokens_over_budget" }, lane };
    }
    // Info, not debug: with the lane off every greeting and thanks costs a composed
    // answer, and this line is the one record of it and of how far over the turn was.
    this.logger?.info(
      {
        agentId: input.agentId,
        conversationId: input.usageContext.conversationId ?? undefined,
        standingDirectiveCount: standing.directives.length,
        customInstructionPresent: Boolean(standing.customInstruction),
        budgetEstimate,
      },
      "chat.turn_planning.quick_reply_lane_off",
    );
    return { outcome: await this.resolvePlan(withoutQuickReplyLane, input.signal, prepared), lane };
  }

  private overContentBudget(budgetEstimate: number): boolean {
    return budgetEstimate > this.bounds.maxEstimatedContentTokens;
  }

  private async resolvePlan(
    request: TurnPlanRequest,
    signal: AbortSignal | undefined,
    prepared: RankableRoutineCandidates | null,
  ): Promise<TurnPlanOutcome | DegradedTurnPlan> {
    if (signal?.aborted) {
      throw signal.reason ?? new Error("chat_turn_aborted");
    }

    let failure: LlmProviderFailureClassification | null = null;
    let failureError: unknown;
    let threw = false;
    let timedOut = false;
    const plan = await this.service.plan(
      request,
      (classified, error) => {
        threw = true;
        failure = classified;
        failureError = error;
      },
      () => {
        timedOut = true;
      },
    );
    // An external turn cancellation is not a planner failure. Propagate it so the
    // host stops the turn instead of starting the four staged fallback calls after
    // the planner request was aborted.
    if (signal?.aborted) {
      throw signal.reason ?? new Error("chat_turn_aborted");
    }
    if (!plan) {
      const degradeReason = degradeReasonFor({ failure, error: failureError, timedOut });
      if (degradeReason) {
        const error = timedOut ? new ProviderRequestTimeoutError("turn_planning", this.bounds.timeoutMs) : failureError;
        return { status: "degraded", reason: degradeReason, error, ...(failure ? { failure } : {}) };
      }
      const failureSource: TurnPlanFailureSource = timedOut ? "timeout" : threw ? "threw" : "invalid_output";
      return { status: "failed", reason: "invalid_or_error", failureSource, ...(failure ? { failure } : {}) };
    }
    return { status: "planned", plan, prepared };
  }

  private recordOutcome(
    input: TurnPlanInputs | undefined,
    outcome: TurnPlanOutcome | DegradedTurnPlan,
    latencyMs: number,
    lane?: QuickReplyLaneRecord,
  ): void {
    const metricOutcome = outcome.status === "planned"
      ? "fastpath"
      : outcome.status === "bypassed"
        ? "bypass"
        : outcome.status === "degraded" ? "degraded" : "fallback";
    const metricLabels = {
      outcome: metricOutcome,
      ...(outcome.status === "planned" ? {} : { reason: outcome.reason }),
    };
    this.metrics?.incrementCounter("chat_turn_planning_outcomes_total", {
      help: "Fused turn-planning outcomes by fast path, fallback, or bypass reason.",
      labels: metricLabels,
    });
    if (outcome.status !== "bypassed") {
      this.metrics?.observeHistogram("chat_turn_planning_latency_ms", {
        help: "Latency of fused turn-planning attempts in milliseconds.",
        labels: { outcome: metricOutcome },
        value: latencyMs,
      });
    }

    const routineCandidateCount =
      input?.routinePreparation && input.routinePreparation.kind === "rank"
        ? input.routinePreparation.candidates.length
        : 0;
    const quickReply = outcome.status === "planned"
      ? { quickReplyKind: outcome.plan.quickReply.kind, quickReplyDiscarded: outcome.plan.quickReplyDiscarded === true }
      : {};
    if (outcome.status === "planned") {
      setTraceAttributes({
        "chat.turn_planning.quick_reply_kind": outcome.plan.quickReply.kind,
        "chat.turn_planning.quick_reply_discarded": outcome.plan.quickReplyDiscarded === true,
      });
    }
    if (lane) {
      setTraceAttributes({
        "chat.turn_planning.quick_reply_lane": lane.state,
        "chat.turn_planning.budget_estimate": lane.budgetEstimate,
      });
    }
    // The classified failure kind/status/code, only when the planner call threw — a clean
    // miss (malformed output) stays indistinguishable from itself, but no longer from a
    // provider outage: the fields below are absent either way, unlike before this existed,
    // when both reasons collapsed into the same bare "invalid_or_error".
    const failureFields = (outcome.status === "failed" || outcome.status === "degraded") && outcome.failure
      ? { failureKind: outcome.failure.kind, providerStatus: outcome.failure.status, providerCode: outcome.failure.code }
      : {};
    this.logger?.info(
      {
        outcome: metricOutcome,
        reason: outcome.status === "planned" ? undefined : outcome.reason,
        failureSource: outcome.status === "failed" ? outcome.failureSource : undefined,
        latencyMs,
        routineCandidateCount,
        directiveCandidateCount: input?.directiveCandidates.length ?? 0,
        ...failureFields,
        ...quickReply,
        ...(lane ? { quickReplyLane: lane.state, budgetEstimate: lane.budgetEstimate } : {}),
      },
      "chat.turn_planning.outcome",
    );
  }
}

/**
 * Shared host entry point (live chat + workbench replay run the identical
 * schedule through it): create the lazy plan handle for a turn, or return
 * `undefined` (all consumers staged) when the coordinator is absent or a
 * pre-engine bypass signal holds — an active routine, a
 * pending clarification/decision being resolved this turn, or a parked
 * (suspended) routine. Those states are read from what the host already loaded;
 * bypass detection never adds model or DB work. Slot-correction turns cannot be
 * distinguished pre-engine (detection is a model call inside the routine
 * machinery), but they only occur when a completed routine exists for the
 * session, which the activator path resolves against the same handle — a
 * correction turn simply falls out as a claim/normal decision there.
 */
export const startTurnPlan = (input: {
  coordinator: TurnPlanCoordinator | undefined;
  bypass: { activeRoutine?: boolean; pendingClarification?: boolean; suspendedRoutine?: boolean; itemSelection?: boolean };
  /**
   * Thunk so plan-input assembly (directive candidate collection, scope-reference
   * rendering) runs only when a consumer actually resolves the handle — never on
   * gated-off or bypassed turns, where this function returns before planning.
   */
  plan: () => Omit<TurnPlanInputs, "routinePreparation">;
}): ChatTurnPlanHandle | undefined => {
  const { coordinator } = input;
  if (!coordinator) {
    return undefined;
  }
  const stateBypassReason = input.bypass.activeRoutine
    ? "active_routine"
    : input.bypass.pendingClarification
      ? "pending_clarification"
      : input.bypass.suspendedRoutine
        ? "suspended_routine"
        : input.bypass.itemSelection
          ? "item_selection"
          : undefined;
  if (stateBypassReason) {
    coordinator.recordBypass(stateBypassReason);
    return undefined;
  }
  return createTurnPlanHandle(
    (routinePreparation) => coordinator.plan({ ...input.plan(), routinePreparation }),
    (reason) => coordinator.recordBypass(reason),
  );
};

const ROUTE_SCOPED_DIRECTIVE_PREFIX = "route:";

const routeScopedDirectiveCandidateName = (route: string, name: string): string =>
  `${ROUTE_SCOPED_DIRECTIVE_PREFIX}${JSON.stringify([route, name])}`;

const parseRouteScopedDirectiveCandidateName = (
  candidateName: string,
): { route: string; name: string } | null => {
  if (!candidateName.startsWith(ROUTE_SCOPED_DIRECTIVE_PREFIX)) {
    return null;
  }
  try {
    const parsed = JSON.parse(candidateName.slice(ROUTE_SCOPED_DIRECTIVE_PREFIX.length));
    return Array.isArray(parsed)
      && parsed.length === 2
      && typeof parsed[0] === "string"
      && typeof parsed[1] === "string"
      ? { route: parsed[0], name: parsed[1] }
      : null;
  } catch {
    return null;
  }
};

/**
 * The union-of-routes contextual directive candidate set for the planner. The
 * planner-facing name is an opaque route-scoped identity, so unrelated
 * directives may safely reuse a display name on different routes. Lifecycle
 * narrowing and steering policy remain owned by the directive runtime.
 */
export const contextualDirectiveCandidates = (input: {
  routes: Iterable<string>;
  directivesForRoute: (route: string) => Directive[];
}): TurnPlanDirectiveCandidate[] => {
  const entriesByName = new Map<string, Array<{ route: string; condition: string }>>();
  for (const route of new Set(input.routes)) {
    for (const directive of input.directivesForRoute(route)) {
      if (directive.condition.kind === "contextual") {
        const entries = entriesByName.get(directive.name) ?? [];
        entries.push({ route, condition: directive.condition.description });
        entriesByName.set(directive.name, entries);
      }
    }
  }
  const candidates: TurnPlanDirectiveCandidate[] = [];
  for (const [name, entries] of entriesByName) {
    if (new Set(entries.map((entry) => entry.condition)).size === 1) {
      candidates.push({ name, condition: entries[0].condition });
      continue;
    }
    const byIdentity = new Map<string, TurnPlanDirectiveCandidate>();
    for (const entry of entries) {
      const identity = routeScopedDirectiveCandidateName(entry.route, name);
      byIdentity.set(identity, { name: identity, condition: entry.condition });
    }
    candidates.push(...byIdentity.values());
  }
  return candidates;
};

const ROUTINE_SCOPE_TAG_PREFIXES = ["routine:", "step:"] as const;

const isRoutineScoped = (directive: Directive): boolean =>
  (directive.tags ?? []).some((tag) => ROUTINE_SCOPE_TAG_PREFIXES.some((prefix) => tag.startsWith(prefix)));

const standingAnswerDirectives = (directives: readonly Directive[]): TurnPlanStandingDirective[] =>
  directives
    .filter((directive) =>
      directive.condition.kind === "always"
      && addressesSurface(directive.surfaces, GENERATION_SURFACE.ANSWER)
      && (directive.lifecycle?.kind ?? "repeatable") === "repeatable"
      && !isRoutineScoped(directive)
      && (directive.dependsOn ?? []).length === 0
      && directive.coverageCriteria == null)
    .map((directive) => ({ name: directive.name, action: directive.action }));

/**
 * What a planner-written quick reply must follow, as a composed answer would: the
 * agent's custom instruction, and the always-on directives from one route's directive
 * set (the direct route: a quick reply is a direct answer). Only directives that hold
 * on every such turn qualify, so the set stays the same from turn to turn for one
 * agent configuration: always-on, addressed to the answer, repeatable, not scoped to
 * a routine or step (no routine is active on a quick-reply turn), not dependent on
 * another directive, and not gated on a coverage verdict. A directive left out here
 * that still steers a turn sends that turn to the composer, because the host uses a
 * quick reply only when the turn's answer rules are exactly these.
 */
export const standingInstructions = (input: {
  customInstruction: string | null | undefined;
  directives: readonly Directive[];
}): TurnPlanStandingInstructions => {
  const customInstruction = input.customInstruction?.trim();
  return {
    ...(customInstruction ? { customInstruction } : {}),
    directives: standingAnswerDirectives(input.directives),
  };
};

const rankedMatchesFromPlan = (plan: TurnPlan): RankedRoutineMatch[] =>
  plan.routineRankings.map((ranking) => ({
    routineId: ranking.routineId,
    ...(ranking.asks ? { asks: ranking.asks } : {}),
    confidence: ranking.confidence,
    ...(ranking.variables ? { variables: ranking.variables } : {}),
  }));

type PlanHandle = () => Promise<TurnPlanOutcome> | undefined;

/** The RoutineRegistry seams the plan-aware activator consumes (no policy leaks). */
export interface PlanAwareRoutineRegistrySeams {
  prepareCandidates(
    turn: TurnContext,
    options?: { suppressedRoutineIds?: readonly string[] },
  ): Promise<PreparedRoutineCandidates>;
  applyRankedDecision(
    prepared: RankableRoutineCandidates,
    rankings: readonly RankedRoutineMatch[],
    options: { turn: TurnContext; loopGuardCandidateIds?: string[]; suppressClarificationAsk?: boolean },
  ): Promise<RoutineActivationResult | null>;
}

/**
 * A routine activator that prepares candidates once through the owning module's
 * seam, feeds them to the shared plan (it is the earliest consumer, so its
 * preparation is what the planner ranks), and applies the plan's precomputed
 * rankings via `applyRankedDecision`. Claims short-circuit exactly as staged and
 * pin the plan bypassed. On a bypassed/failed plan it falls back to the staged
 * ranked-activation activator — which re-runs `prepareCandidates` internally (an
 * accepted, once-per-failed-plan duplication of the embedding prefilter; the
 * decision itself is identical because both paths run the same seams).
 */
export const planAwareRoutineActivator = (deps: {
  handle: ChatTurnPlanHandle | undefined;
  registry: PlanAwareRoutineRegistrySeams;
  fallback: ConversationRoutineActivator;
}): ConversationRoutineActivator => ({
  async activate(activateInput) {
    const { handle } = deps;
    if (!handle) {
      return deps.fallback.activate(activateInput);
    }
    const prepared = await deps.registry.prepareCandidates(activateInput.turn, {
      suppressedRoutineIds: activateInput.suppressedRoutineIds,
    });
    if (prepared.kind === "claim") {
      handle.bypass("routine_claim");
      return prepared.activation;
    }
    if (prepared.kind === "none") {
      // No rankable routine candidates: no routine activates (as staged). The
      // planner may still run for route/language/directives when the next
      // consumer resolves the handle with a null preparation.
      return null;
    }
    const outcome = await handle.resolve(prepared);
    if (outcome.status === "planned" && outcome.prepared) {
      return deps.registry.applyRankedDecision(outcome.prepared, rankedMatchesFromPlan(outcome.plan), {
        turn: activateInput.turn,
        ...(activateInput.loopGuardCandidateIds
          ? { loopGuardCandidateIds: activateInput.loopGuardCandidateIds }
          : {}),
        ...(activateInput.suppressClarificationAsk
          ? { suppressClarificationAsk: activateInput.suppressClarificationAsk }
          : {}),
      });
    }
    return deps.fallback.activate(activateInput);
  },
});

/**
 * Completed-routine correction is an engine interceptor that runs before fresh
 * activation. Pin the shared plan as bypassed only once the interceptor has
 * accepted a correction and is about to render its terminal reply; a detection
 * that falls through can still use normal fused planning.
 */
export const planAwareRoutineSlotCorrection = (deps: {
  handle: ChatTurnPlanHandle | undefined;
  fallback: ConversationRoutineSlotCorrection;
}): ConversationRoutineSlotCorrection => ({
  detect: (input) => deps.fallback.detect(input),
  confirm: (input) => {
    deps.handle?.bypass("routine_claim");
    return deps.fallback.confirm(input);
  },
  rejectInvalid: (input) => {
    deps.handle?.bypass("routine_claim");
    return deps.fallback.rejectInvalid(input);
  },
});

/**
 * Semantic reentry also intercepts before fresh activation. A suppress decision
 * falls through and leaves planning eligible; either claiming decision pins the
 * plan before the routine runner can consume language or directive adapters.
 */
export const planAwareRoutineReentryGate = (deps: {
  handle: ChatTurnPlanHandle | undefined;
  fallback: ConversationRoutineReentryGate;
}): ConversationRoutineReentryGate => ({
  async decide(input) {
    const decision = await deps.fallback.decide(input);
    if (decision.kind !== "suppress") {
      deps.handle?.bypass("routine_claim");
    }
    return decision;
  },
});

/**
 * A turn interpreter that sources route + rewrite framing from the plan, marking
 * the interpretation `source: "planned"` so traces distinguish the fast path.
 * Falls back to the staged structured interpretation when the plan is absent.
 */
export const planAwareTurnInterpreter = (deps: {
  handle: PlanHandle;
  fallback: ConversationTurnInterpreter;
}): ConversationTurnInterpreter => ({
  async interpret(interpretInput) {
    const outcome = await deps.handle();
    if (!outcome || outcome.status !== "planned") {
      return deps.fallback.interpret(interpretInput);
    }
    const interpretation: ConversationTurnInterpretation = {
      route: outcome.plan.route,
      framing: outcome.plan.framing,
      metadata: {
        source: "planned",
        ...(outcome.plan.rewriteProposal ? { rewriteProposal: outcome.plan.rewriteProposal } : {}),
      },
    };
    return interpretation;
  },
});

/**
 * Resolve the turn's response language from the plan when planned, recording the same
 * trace attributes the detector would have set (a valid plan with no language records
 * `no_label`); otherwise await the staged detector promise.
 */
export const planAwareResponseLanguage = async (deps: {
  handle: PlanHandle;
  fallback: () => Promise<string | undefined>;
}): Promise<string | undefined> => {
  const outcome = await deps.handle();
  if (!outcome || outcome.status !== "planned") {
    return deps.fallback();
  }
  traceTurnResponseLanguage("planner", outcome.plan.responseLanguage);
  return outcome.plan.responseLanguage;
};

/**
 * The plan's contextual directive classifications when planned, else `null` so
 * the directive matcher runs its staged gateway call. Route-scoped planner
 * identities are narrowed to the resolved route and translated back to the
 * directive names consumed by the runtime.
 */
export const planAwareDirectiveClassifications = async (
  handle: PlanHandle,
  route?: string,
): Promise<DirectiveClassification[] | null> => {
  const outcome = await handle();
  if (!outcome || outcome.status !== "planned") {
    return null;
  }
  const classifications = turnPlanDirectiveClassifications(outcome.plan);
  if (route === undefined) {
    return classifications;
  }
  return classifications.flatMap((classification) => {
    const identity = parseRouteScopedDirectiveCandidateName(classification.name);
    if (!identity) {
      return [classification];
    }
    return identity.route === route
      ? [{ name: identity.name, confidence: classification.confidence }]
      : [];
  });
};
