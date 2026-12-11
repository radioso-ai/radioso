import { describe, expect, it, vi } from "vitest";
import OpenAI from "openai";

import type {
  ConversationRoutineActivator,
  ConversationRoutineReentryGate,
  ConversationRoutineSlotCorrection,
  ConversationTurnInterpreter,
  Directive,
  TurnContext,
} from "@radioso/conversation-contract";
import type { RankableRoutineCandidates } from "@radioso/conversation-defaults";
import type { MessageRecord } from "../../src/shared/domain/messageRecord.js";

import {
  contextualDirectiveCandidates,
  createTurnPlanHandle,
  standingInstructions,
  lazyPromise,
  planAwareDirectiveClassifications,
  planAwareResponseLanguage,
  planAwareRoutineReentryGate,
  planAwareRoutineActivator,
  planAwareRoutineSlotCorrection,
  planAwareTurnInterpreter,
  startTurnPlan,
  TurnPlanCoordinator,
  type PlanAwareRoutineRegistrySeams,
  type TurnPlanInputs,
  type TurnPlanOutcome,
} from "../../src/modules/chat/services/turnPlanCoordinator.js";
import { TurnPlanService as RealTurnPlanService, type TurnPlan, type TurnPlanService } from "../../src/modules/chat/services/turnPlanService.js";
import { CHAT_BEHAVIOR } from "../../src/shared/domain/behaviorConfig.js";
import type { AppLogger } from "../../src/shared/observability/logger.js";
import { ModelCallShedError } from "../../src/shared/infra/llm/modelCallAdmission.js";
import { ProviderRequestTimeoutError } from "../../src/shared/infra/llm/providerTimeouts.js";
import { setTraceAttributes } from "../../src/shared/observability/tracing/operations.js";

vi.mock("../../src/shared/observability/tracing/operations.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/shared/observability/tracing/operations.js")>();
  return { ...actual, setTraceAttributes: vi.fn() };
});

const turn = { agent: { id: "a" }, sessionId: "s", inputEvent: { id: "i", kind: "message", content: "q" }, history: [], stagedContext: [], steering: [] } as unknown as TurnContext;

const plan = (overrides: Partial<TurnPlan> = {}): TurnPlan => ({
  route: "retrieval",
  framing: { isIdentityQuestion: false },
  responseLanguage: "English",
  routineRankings: [{ routineId: "r1", confidence: 0.9, variables: { company: "Acme" } }],
  directiveClassifications: [
    { name: "d1", matched: true, confidence: 0.7 },
    { name: "d2", matched: false, confidence: 0.1 },
  ],
  requestPresent: false,
  openQuestion: false,
  rewritePresent: false,
  quickReply: { kind: "none", text: "" },
  ...overrides,
});

const preparedRank: RankableRoutineCandidates = {
  kind: "rank",
  registrations: [
    { routine: { id: "r1", rootStepId: "s", steps: [], transitions: [] }, trigger: { description: "d", priority: 0 } },
  ],
  candidates: [{ routineId: "r1", title: "R1", triggerSummary: "d", priority: 0, slotLines: [] }],
};

const handleFor = (outcome: TurnPlanOutcome | undefined) => () =>
  outcome === undefined ? undefined : Promise.resolve(outcome);

const inputs = (overrides: Partial<TurnPlanInputs> = {}): TurnPlanInputs => ({
  query: "q",
  history: [],
  routinePreparation: preparedRank,
  directiveCandidates: [{ name: "d1", condition: "c1" }],
  workspaceContext: { workspaceId: "w1" },
  usageContext: { workspaceId: "w1", surface: "assistant", operation: "turn_planning", attemptKey: "k" },
  ...overrides,
});

const serviceReturning = (value: TurnPlan | null): TurnPlanService & { plan: ReturnType<typeof vi.fn> } =>
  ({ plan: vi.fn(async () => value) }) as unknown as TurnPlanService & { plan: ReturnType<typeof vi.fn> };

describe("TurnPlanCoordinator.plan", () => {
  it("returns planned with the prepared rank set on success", async () => {
    const service = serviceReturning(plan());
    const outcome = await new TurnPlanCoordinator(service).plan(inputs());
    expect(outcome).toMatchObject({ status: "planned", prepared: preparedRank });
    expect(service.plan).toHaveBeenCalledTimes(1);
  });

  it("bypasses on a routine claim without calling the service", async () => {
    const service = serviceReturning(plan());
    const outcome = await new TurnPlanCoordinator(service).plan(
      inputs({ routinePreparation: { kind: "claim", activation: { kind: "activate", routineId: "r1" } } }),
    );
    expect(outcome).toEqual({ status: "bypassed", reason: "routine_claim" });
    expect(service.plan).not.toHaveBeenCalled();
  });

  it("passes prepared=null through to a planned outcome when there are no routine candidates", async () => {
    const service = serviceReturning(plan({ routineRankings: [] }));
    const outcome = await new TurnPlanCoordinator(service).plan(inputs({ routinePreparation: { kind: "none" } }));
    expect(outcome).toMatchObject({ status: "planned", prepared: null });
  });

  it("passes only the configured recent history tail to the planner", async () => {
    const service = serviceReturning(plan());
    const history = Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `history-${index}`,
    } as MessageRecord));

    await new TurnPlanCoordinator(service).plan(inputs({ history }));

    expect(service.plan).toHaveBeenCalledWith(expect.objectContaining({
      history: history.slice(-10),
    }), expect.anything(), expect.anything());
  });

  it("passes the period the previous request resolved to on to the planner", async () => {
    const service = serviceReturning(plan());
    const priorRequestedDateRange = { dateFrom: "2027-03-01", dateTo: "2027-03-31" };

    await new TurnPlanCoordinator(service).plan(inputs({ priorRequestedDateRange }));

    expect(service.plan).toHaveBeenCalledWith(
      expect.objectContaining({ priorRequestedDateRange }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("bypasses when routine candidates exceed the bound", async () => {
    const many: RankableRoutineCandidates = {
      kind: "rank",
      registrations: [],
      candidates: Array.from({ length: 9 }, (_v, index) => ({ routineId: `r${index}`, title: "t", triggerSummary: "s", priority: 0, slotLines: [] })),
    };
    const service = serviceReturning(plan());
    const outcome = await new TurnPlanCoordinator(service).plan(inputs({ routinePreparation: many }));
    expect(outcome).toEqual({ status: "bypassed", reason: "routine_candidates_over_bound" });
    expect(service.plan).not.toHaveBeenCalled();
  });

  it("bypasses when directive candidates exceed the bound", async () => {
    const service = serviceReturning(plan());
    const directiveCandidates = Array.from({ length: 41 }, (_v, index) => ({ name: `d${index}`, condition: "c" }));
    const outcome = await new TurnPlanCoordinator(service).plan(inputs({ directiveCandidates }));
    expect(outcome).toEqual({ status: "bypassed", reason: "directive_candidates_over_bound" });
  });

  it("bypasses when the estimated prompt exceeds the token budget", async () => {
    const service = serviceReturning(plan());
    const outcome = await new TurnPlanCoordinator(service).plan(inputs({ query: "x".repeat(25_000) }));
    expect(outcome).toEqual({ status: "bypassed", reason: "prompt_tokens_over_budget" });
  });

  it("counts custom rewrite guidance and the rolling summary in the prompt budget", async () => {
    const query = "x".repeat(4_000);
    expect(await new TurnPlanCoordinator(serviceReturning(plan())).plan(inputs({ query })))
      .toMatchObject({ status: "planned" });

    const service = serviceReturning(plan());
    const outcome = await new TurnPlanCoordinator(service).plan(inputs({
      query,
      semanticRewriteInstructions: "s".repeat(2_000),
      lexicalRewriteInstructions: "l".repeat(2_000),
      conversationSummary: "c".repeat(1_000),
    }));
    expect(outcome).toEqual({ status: "bypassed", reason: "prompt_tokens_over_budget" });
    expect(service.plan).not.toHaveBeenCalled();
  });

  it("budgets what the turn brings, not the planner's own instructions", async () => {
    const budgetCharacters = CHAT_BEHAVIOR.turnPlanning.maxEstimatedContentTokens * 4;
    // Every candidate the bounds allow, so the planner renders every section it has.
    const atTheBounds = {
      routinePreparation: {
        kind: "rank",
        registrations: [],
        candidates: Array.from({ length: CHAT_BEHAVIOR.turnPlanning.maxRoutineCandidates }, (_v, index) => ({
          routineId: `r${index}`, title: "t", triggerSummary: "s", priority: 0, slotLines: [],
        })),
      },
      directiveCandidates: Array.from({ length: CHAT_BEHAVIOR.turnPlanning.maxDirectiveCandidates }, (_v, index) => ({
        name: `d${index}`, condition: "c",
      })),
      standingInstructions: { customInstruction: "You are Acme's assistant.", directives: [] },
    } satisfies Partial<TurnPlanInputs>;

    const fits = serviceReturning(plan());
    expect(await new TurnPlanCoordinator(fits).plan(inputs({ ...atTheBounds, query: "x".repeat(budgetCharacters - 2_000) })))
      .toMatchObject({ status: "planned" });
    expect(fits.plan).toHaveBeenCalledWith(
      expect.objectContaining({ quickReplyLane: { standingInstructions: atTheBounds.standingInstructions } }),
      expect.anything(),
      expect.anything(),
    );

    const over = serviceReturning(plan());
    expect(await new TurnPlanCoordinator(over).plan(inputs({ query: "x".repeat(budgetCharacters + 400) })))
      .toEqual({ status: "bypassed", reason: "prompt_tokens_over_budget" });
    expect(over.plan).not.toHaveBeenCalled();
  });

  it("fails when the service returns no plan", async () => {
    const service = serviceReturning(null);
    const outcome = await new TurnPlanCoordinator(service).plan(inputs());
    expect(outcome).toEqual({ status: "failed", reason: "invalid_or_error", failureSource: "invalid_output" });
  });

  it("keeps the failed outcome's classification when the service's call threw a provider error", async () => {
    const service = {
      plan: vi.fn(async (_request: unknown, onFailure?: (failure: unknown) => void) => {
        onFailure?.({ kind: "model_unavailable", status: 404, code: "DeploymentNotFound" });
        return null;
      }),
    } as unknown as TurnPlanService;
    const outcome = await new TurnPlanCoordinator(service).plan(inputs());
    expect(outcome).toEqual({
      status: "failed",
      reason: "invalid_or_error",
      failureSource: "threw",
      failure: { kind: "model_unavailable", status: 404, code: "DeploymentNotFound" },
    });
  });

  it.each([
    ["rate_limited", 429, OpenAI.RateLimitError],
    ["quota_exhausted", 429, OpenAI.RateLimitError],
    ["provider_unavailable", 503, OpenAI.InternalServerError],
  ] as const)("stops the turn on a %s planner failure instead of fanning out into the staged calls", async (kind, status, Ctor) => {
    const providerError = new (Ctor as new (...args: unknown[]) => InstanceType<typeof OpenAI.APIError>)(
      status,
      {},
      "pushback",
      new Headers(),
    );
    const service = {
      plan: vi.fn(async (_request: unknown, onFailure?: (failure: unknown, error: unknown) => void) => {
        onFailure?.({ kind, status }, providerError);
        return null;
      }),
    } as unknown as TurnPlanService;

    // The provider's own error, so the turn's failure path classifies and renders it as it
    // would the answer call's.
    await expect(new TurnPlanCoordinator(service).plan(inputs())).rejects.toBe(providerError);
  });

  it("stops the turn when the planner's own bound timed out: a slow provider is not asked for four more calls", async () => {
    const service = {
      plan: vi.fn(async (_request: unknown, _onFailure?: (failure: unknown) => void, onTimeout?: () => void) => {
        onTimeout?.();
        return null;
      }),
    } as unknown as TurnPlanService;

    const planning = new TurnPlanCoordinator(service).plan(inputs());

    await expect(planning).rejects.toBeInstanceOf(ProviderRequestTimeoutError);
    await expect(planning).rejects.toMatchObject({ operation: "turn_planning" });
  });

  it("stops the turn when this instance shed the planner call", async () => {
    const shed = new ModelCallShedError("turn", "queue_timeout");
    const service = {
      plan: vi.fn(async (_request: unknown, onFailure?: (failure: unknown, error: unknown) => void) => {
        onFailure?.(null, shed);
        return null;
      }),
    } as unknown as TurnPlanService;

    await expect(new TurnPlanCoordinator(service).plan(inputs())).rejects.toBe(shed);
  });

  it("records a stopped turn as degraded, by bounded reason, on the outcome metric and log", async () => {
    const metrics = { incrementCounter: vi.fn(), observeHistogram: vi.fn() };
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const service = {
      plan: vi.fn(async (_request: unknown, onFailure?: (failure: unknown, error: unknown) => void) => {
        onFailure?.({ kind: "rate_limited", status: 429 }, new OpenAI.RateLimitError(429, {}, "x", new Headers()));
        return null;
      }),
    } as unknown as TurnPlanService;

    await expect(
      new TurnPlanCoordinator(service, logger as unknown as AppLogger, metrics).plan(inputs()),
    ).rejects.toThrow();

    expect(metrics.incrementCounter).toHaveBeenCalledWith(
      "chat_turn_planning_outcomes_total",
      expect.objectContaining({ labels: { outcome: "degraded", reason: "rate_limited" } }),
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "degraded", reason: "rate_limited", failureKind: "rate_limited", providerStatus: 429 }),
      "chat.turn_planning.outcome",
    );
  });

  it("keeps the staged fallback for a planner failure the staged calls can recover from", async () => {
    const service = {
      plan: vi.fn(async (_request: unknown, onFailure?: (failure: unknown, error: unknown) => void) => {
        onFailure?.({ kind: "provider_rejected", status: 400 }, new OpenAI.BadRequestError(400, {}, "x", new Headers()));
        return null;
      }),
    } as unknown as TurnPlanService;

    const outcome = await new TurnPlanCoordinator(service).plan(inputs());

    expect(outcome).toMatchObject({ status: "failed", failureSource: "threw", failure: { kind: "provider_rejected" } });
  });

  it("logs the classified failure kind/status/code on the outcome log, never the model output", async () => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const service = {
      plan: vi.fn(async (_request: unknown, onFailure?: (failure: unknown) => void) => {
        onFailure?.({ kind: "model_unavailable", status: 404, code: "DeploymentNotFound" });
        return null;
      }),
    } as unknown as TurnPlanService;
    await new TurnPlanCoordinator(service, logger as unknown as AppLogger).plan(inputs());

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: "fallback",
        reason: "invalid_or_error",
        failureSource: "threw",
        failureKind: "model_unavailable",
        providerStatus: 404,
        providerCode: "DeploymentNotFound",
      }),
      "chat.turn_planning.outcome",
    );
  });

  it("logs no failure fields for a clean miss (malformed output, never thrown)", async () => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const outcome = await new TurnPlanCoordinator(serviceReturning(null), logger as unknown as AppLogger).plan(inputs());

    expect(outcome).toEqual({ status: "failed", reason: "invalid_or_error", failureSource: "invalid_output" });
    const call = logger.info.mock.calls.find((args) => args[1] === "chat.turn_planning.outcome");
    expect(call?.[0]).toMatchObject({ failureSource: "invalid_output" });
    expect(call?.[0]).not.toHaveProperty("failureKind");
    expect(call?.[0]).not.toHaveProperty("providerStatus");
    expect(call?.[0]).not.toHaveProperty("providerCode");
  });

  it("logs a planner timeout as degraded, distinctly from a clean miss and from an unclassified throw", async () => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const service = {
      plan: vi.fn(async (_request: unknown, _onFailure?: (failure: unknown) => void, onTimeout?: () => void) => {
        onTimeout?.();
        return null;
      }),
    } as unknown as TurnPlanService;
    await expect(new TurnPlanCoordinator(service, logger as unknown as AppLogger).plan(inputs())).rejects.toThrow();

    const call = logger.info.mock.calls.find((args) => args[1] === "chat.turn_planning.outcome");
    expect(call?.[0]).toMatchObject({ outcome: "degraded", reason: "timeout" });
  });

  it("does not enter staged fallback after the caller cancels planning", async () => {
    const controller = new AbortController();
    const service = {
      plan: vi.fn(async () => {
        controller.abort(new Error("turn superseded"));
        return null;
      }),
    } as unknown as TurnPlanService;
    await expect(
      new TurnPlanCoordinator(service).plan(inputs({ signal: controller.signal })),
    ).rejects.toThrow("turn superseded");
  });

  it("records bounded outcome and latency metrics", async () => {
    const metrics = {
      incrementCounter: vi.fn(),
      observeHistogram: vi.fn(),
    };
    await new TurnPlanCoordinator(serviceReturning(plan()), undefined, metrics).plan(inputs());
    expect(metrics.incrementCounter).toHaveBeenCalledWith(
      "chat_turn_planning_outcomes_total",
      expect.objectContaining({ labels: { outcome: "fastpath" } }),
    );
    expect(metrics.observeHistogram).toHaveBeenCalledWith(
      "chat_turn_planning_latency_ms",
      expect.objectContaining({ value: expect.any(Number) }),
    );
  });

  it("labels fallback and bypass metrics with typed low-cardinality reasons", async () => {
    const metrics = {
      incrementCounter: vi.fn(),
      observeHistogram: vi.fn(),
    };
    await new TurnPlanCoordinator(serviceReturning(null), undefined, metrics).plan(inputs());
    await new TurnPlanCoordinator(serviceReturning(plan()), undefined, metrics).plan(
      inputs({ query: "x".repeat(25_000) }),
    );
    expect(metrics.incrementCounter).toHaveBeenNthCalledWith(
      1,
      "chat_turn_planning_outcomes_total",
      expect.objectContaining({ labels: { outcome: "fallback", reason: "invalid_or_error" } }),
    );
    expect(metrics.incrementCounter).toHaveBeenNthCalledWith(
      2,
      "chat_turn_planning_outcomes_total",
      expect.objectContaining({ labels: { outcome: "bypass", reason: "prompt_tokens_over_budget" } }),
    );
  });

  it("records a host-known bypass without starting planning", () => {
    const metrics = { incrementCounter: vi.fn(), observeHistogram: vi.fn() };
    const service = serviceReturning(plan());
    const coordinator = new TurnPlanCoordinator(service, undefined, metrics);

    coordinator.recordBypass("pending_clarification");

    expect(metrics.incrementCounter).toHaveBeenCalledWith(
      "chat_turn_planning_outcomes_total",
      expect.objectContaining({ labels: { outcome: "bypass", reason: "pending_clarification" } }),
    );
    expect(metrics.observeHistogram).not.toHaveBeenCalled();
    expect(service.plan).not.toHaveBeenCalled();
  });
});

describe("createTurnPlanHandle", () => {
  it("computes once on first resolve and memoizes for later consumers", async () => {
    const compute = vi.fn(async (): Promise<TurnPlanOutcome> => ({ status: "planned", plan: plan(), prepared: preparedRank }));
    const handle = createTurnPlanHandle(compute);
    const first = await handle.resolve(preparedRank);
    const second = await handle.resolve(null);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(compute).toHaveBeenCalledWith(preparedRank);
    expect(second).toBe(first);
  });

  it("bypass pins a bypassed outcome before any computation", async () => {
    const compute = vi.fn();
    const onPinnedBypass = vi.fn();
    const handle = createTurnPlanHandle(compute as never, onPinnedBypass);
    handle.bypass("routine_claim");
    await expect(handle.resolve(null)).resolves.toEqual({ status: "bypassed", reason: "routine_claim" });
    expect(compute).not.toHaveBeenCalled();
    expect(onPinnedBypass).toHaveBeenCalledWith("routine_claim");
  });

  it("bypass after computation started is a no-op", async () => {
    const handle = createTurnPlanHandle(async () => ({ status: "planned", plan: plan(), prepared: null }));
    const first = handle.resolve(null);
    handle.bypass("routine_claim");
    await expect(first).resolves.toMatchObject({ status: "planned" });
  });
});

describe("lazyPromise", () => {
  it("does not start until first consumption, then computes once", async () => {
    const compute = vi.fn(async () => "value");
    const promise = lazyPromise(compute);
    expect(compute).not.toHaveBeenCalled();
    await expect(promise).resolves.toBe("value");
    await expect(promise).resolves.toBe("value");
    expect(compute).toHaveBeenCalledTimes(1);
  });
});

describe("planAwareRoutineActivator", () => {
  const stagedActivate = vi.fn(
    async (): Promise<{ kind: "activate"; routineId: string }> => ({ kind: "activate", routineId: "fb" }),
  );
  const fallback: ConversationRoutineActivator = { activate: stagedActivate };

  const registryWith = (input: {
    prepared: Awaited<ReturnType<PlanAwareRoutineRegistrySeams["prepareCandidates"]>>;
    decision?: Awaited<ReturnType<PlanAwareRoutineRegistrySeams["applyRankedDecision"]>>;
  }) => ({
    prepareCandidates: vi.fn(async () => input.prepared),
    applyRankedDecision: vi.fn(async () => input.decision ?? null),
  });

  it("prepares once, feeds the plan, and applies precomputed rankings when planned", async () => {
    const registry = registryWith({ prepared: preparedRank, decision: { kind: "activate", routineId: "r1" } });
    const resolve = vi.fn(async (): Promise<TurnPlanOutcome> => ({ status: "planned", plan: plan(), prepared: preparedRank }));
    const activator = planAwareRoutineActivator({
      handle: { resolve, bypass: vi.fn() },
      registry,
      fallback,
    });
    const result = await activator.activate({ turn, suppressedRoutineIds: ["done"] });
    expect(registry.prepareCandidates).toHaveBeenCalledWith(turn, { suppressedRoutineIds: ["done"] });
    expect(resolve).toHaveBeenCalledWith(preparedRank);
    expect(registry.applyRankedDecision).toHaveBeenCalledWith(
      preparedRank,
      [{ routineId: "r1", confidence: 0.9, variables: { company: "Acme" } }],
      { turn },
    );
    expect(result).toMatchObject({ routineId: "r1" });
    expect(stagedActivate).not.toHaveBeenCalled();
  });

  it("short-circuits an explicit claim and pins the plan bypassed", async () => {
    const claim = { kind: "claim" as const, activation: { kind: "activate" as const, routineId: "claimed" } };
    const registry = registryWith({ prepared: claim });
    const bypass = vi.fn();
    const resolve = vi.fn();
    const activator = planAwareRoutineActivator({
      handle: { resolve: resolve as never, bypass },
      registry,
      fallback,
    });
    const result = await activator.activate({ turn });
    expect(result).toEqual({ kind: "activate", routineId: "claimed" });
    expect(bypass).toHaveBeenCalledWith("routine_claim");
    expect(resolve).not.toHaveBeenCalled();
    expect(stagedActivate).not.toHaveBeenCalled();
  });

  it("returns null on a none preparation without resolving the plan", async () => {
    const registry = registryWith({ prepared: { kind: "none" } });
    const resolve = vi.fn();
    const activator = planAwareRoutineActivator({
      handle: { resolve: resolve as never, bypass: vi.fn() },
      registry,
      fallback,
    });
    expect(await activator.activate({ turn })).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    expect(stagedActivate).not.toHaveBeenCalled();
  });

  it("falls back to the staged activator on a failed plan", async () => {
    const registry = registryWith({ prepared: preparedRank });
    const activator = planAwareRoutineActivator({
      handle: {
        resolve: vi.fn(async (): Promise<TurnPlanOutcome> => ({ status: "failed", reason: "invalid_or_error" })),
        bypass: vi.fn(),
      },
      registry,
      fallback,
    });
    await activator.activate({ turn, loopGuardCandidateIds: ["x"] });
    expect(stagedActivate).toHaveBeenCalledWith({ turn, loopGuardCandidateIds: ["x"] });
    expect(registry.applyRankedDecision).not.toHaveBeenCalled();
  });

  it("uses the staged activator directly when there is no handle", async () => {
    const registry = registryWith({ prepared: preparedRank });
    const activator = planAwareRoutineActivator({ handle: undefined, registry, fallback });
    await activator.activate({ turn });
    expect(stagedActivate).toHaveBeenCalled();
    expect(registry.prepareCandidates).not.toHaveBeenCalled();
  });
});

describe("completed-routine planner bypass adapters", () => {
  const handle = () => ({ resolve: vi.fn(), bypass: vi.fn() });

  it("pins a bypass before rendering a confirmed or invalid slot correction", async () => {
    const correction: ConversationRoutineSlotCorrection = {
      detect: vi.fn(async () => ({
        kind: "correction" as const,
        slots: [{ id: "email", key: "email", type: "email" as const, required: true, mutable: true }],
        consents: [],
        slotKey: "email",
        rawValue: "new@example.com",
      })),
      confirm: vi.fn(async () => "Updated."),
      rejectInvalid: vi.fn(async () => "Use a valid email."),
    };
    const planned = handle();
    const wrapped = planAwareRoutineSlotCorrection({ handle: planned, fallback: correction });

    await wrapped.confirm({ turn, routineId: "r1", slotKey: "email", value: "new@example.com" });
    await wrapped.rejectInvalid({ turn, routineId: "r1", slotKey: "email" });

    expect(planned.bypass).toHaveBeenCalledTimes(2);
    expect(planned.bypass).toHaveBeenCalledWith("routine_claim");
    expect(planned.resolve).not.toHaveBeenCalled();
  });

  it("pins a bypass only when semantic reentry claims the completed routine", async () => {
    const planned = handle();
    const fallback: ConversationRoutineReentryGate = {
      decide: vi.fn()
        .mockResolvedValueOnce({ kind: "suppress" })
        .mockResolvedValueOnce({ kind: "resume_existing" })
        .mockResolvedValueOnce({ kind: "start_new" }),
    };
    const wrapped = planAwareRoutineReentryGate({ handle: planned, fallback });
    const completedState = {
      sessionId: "s",
      routineId: "r1",
      path: ["done"],
      variables: {},
      status: "completed" as const,
    };

    await wrapped.decide({ turn, completedState });
    expect(planned.bypass).not.toHaveBeenCalled();
    await wrapped.decide({ turn, completedState });
    await wrapped.decide({ turn, completedState });
    expect(planned.bypass).toHaveBeenCalledTimes(2);
    expect(planned.resolve).not.toHaveBeenCalled();
  });
});

describe("startTurnPlan", () => {
  const coordinator = {
    plan: vi.fn(async (): Promise<TurnPlanOutcome> => ({ status: "planned", plan: plan(), prepared: null })),
    recordBypass: vi.fn(),
  };
  const basePlanInputs = {
    query: "q",
    history: [],
    directiveCandidates: [],
    workspaceContext: { workspaceId: "w1" },
    usageContext: {
      workspaceId: "w1",
      surface: "assistant" as const,
      operation: "turn_planning",
      attemptKey: "k",
    },
  };

  it("returns undefined on any pre-engine bypass signal", () => {
    for (const bypass of [
      { activeRoutine: true },
      { pendingClarification: true },
      { suspendedRoutine: true },
      // A picked card: its title says nothing of the visitor's language, so the staged detector reads the turn.
      { itemSelection: true },
    ]) {
      expect(startTurnPlan({
        coordinator: coordinator as never,
        bypass,
        plan: () => basePlanInputs,
      })).toBeUndefined();
    }
    expect(coordinator.plan).not.toHaveBeenCalled();
    expect(coordinator.recordBypass).toHaveBeenCalledWith("active_routine");
    expect(coordinator.recordBypass).toHaveBeenCalledWith("pending_clarification");
    expect(coordinator.recordBypass).toHaveBeenCalledWith("suspended_routine");
    expect(coordinator.recordBypass).toHaveBeenCalledWith("item_selection");
  });

  it("creates a lazy handle that plans with the first resolver's preparation", async () => {
    const handle = startTurnPlan({
      coordinator: coordinator as never,
      bypass: {},
      plan: () => basePlanInputs,
    });
    expect(handle).toBeDefined();
    expect(coordinator.plan).not.toHaveBeenCalled();
    await handle!.resolve(preparedRank);
    expect(coordinator.plan).toHaveBeenCalledTimes(1);
    expect(coordinator.plan).toHaveBeenCalledWith(
      expect.objectContaining({ routinePreparation: preparedRank }),
    );
  });
});

describe("contextualDirectiveCandidates", () => {
  it("preserves route identity for same-named contextual candidates", () => {
    const contextual = (name: string, condition: string): Directive => ({
      name,
      condition: { kind: "contextual", description: condition },
      action: "act",
    });
    const always: Directive = { name: "always", condition: { kind: "always" }, action: "act" };
    const candidates = contextualDirectiveCandidates({
      routes: ["direct", "retrieval", "direct"],
      directivesForRoute: (route) => route === "direct"
        ? [contextual("a", "when acknowledging"), always]
        : [contextual("a", "when asking for records"), contextual("b", "when b")],
    });
    expect(candidates).toEqual([
      { name: 'route:["direct","a"]', condition: "when acknowledging" },
      { name: 'route:["retrieval","a"]', condition: "when asking for records" },
      { name: "b", condition: "when b" },
    ]);
  });

  it("keeps same-name same-condition directives as one planner candidate", () => {
    const shared: Directive = {
      name: "shared",
      condition: { kind: "contextual", description: "when shared applies" },
      action: "act",
    };
    expect(contextualDirectiveCandidates({
      routes: ["direct", "retrieval"],
      directivesForRoute: () => [shared],
    })).toEqual([{ name: "shared", condition: "when shared applies" }]);
  });
});

describe("planAwareTurnInterpreter", () => {
  const fallback: ConversationTurnInterpreter = {
    interpret: vi.fn(async () => ({ route: "direct" as const })),
  };

  it("interprets from the plan and marks the source planned", async () => {
    const rewriteProposal = { rewrittenQuery: "rq" } as unknown as TurnPlan["rewriteProposal"];
    const interpreter = planAwareTurnInterpreter({
      handle: handleFor({ status: "planned", plan: plan({ rewriteProposal }), prepared: preparedRank }),
      fallback,
    });
    const result = await interpreter.interpret({ turn });
    expect(result.route).toBe("retrieval");
    expect(result.metadata).toMatchObject({ source: "planned", rewriteProposal });
    expect(fallback.interpret).not.toHaveBeenCalled();
  });

  it("falls back when bypassed", async () => {
    const interpreter = planAwareTurnInterpreter({
      handle: handleFor({ status: "bypassed", reason: "active_routine" }),
      fallback,
    });
    await interpreter.interpret({ turn });
    expect(fallback.interpret).toHaveBeenCalled();
  });
});

describe("planAwareResponseLanguage", () => {
  it("uses the plan language when planned", async () => {
    const fallback = vi.fn(async () => "fallback-lang");
    const language = await planAwareResponseLanguage({
      handle: handleFor({ status: "planned", plan: plan({ responseLanguage: "Spanish" }), prepared: preparedRank }),
      fallback,
    });
    expect(language).toBe("Spanish");
    expect(fallback).not.toHaveBeenCalled();
  });

  it("awaits the detector fallback otherwise", async () => {
    const fallback = vi.fn(async () => "detected");
    const language = await planAwareResponseLanguage({ handle: handleFor(undefined), fallback });
    expect(language).toBe("detected");
  });

  it("records a planned language and its planner source on the turn span", async () => {
    vi.mocked(setTraceAttributes).mockClear();
    await planAwareResponseLanguage({
      handle: handleFor({ status: "planned", plan: plan({ responseLanguage: "Italian" }), prepared: preparedRank }),
      fallback: vi.fn(async () => undefined),
    });
    expect(setTraceAttributes).toHaveBeenCalledWith({
      "chat.response.language": "Italian",
      "chat.response.language.source": "planner",
    });
  });

  // A valid plan may return `responseLanguage: null`; the span then carries the same
  // stable unresolved reason a detector no-label outcome does.
  it("records no_label when a valid plan carries no language", async () => {
    vi.mocked(setTraceAttributes).mockClear();
    const { responseLanguage: _omitted, ...unlabelled } = plan();
    const fallback = vi.fn(async () => "detected");
    const language = await planAwareResponseLanguage({
      handle: handleFor({ status: "planned", plan: unlabelled, prepared: preparedRank }),
      fallback,
    });
    expect(language).toBeUndefined();
    expect(fallback).not.toHaveBeenCalled();
    expect(setTraceAttributes).toHaveBeenCalledWith({
      "chat.response.language.source": "planner",
      "chat.response.language.unresolved_reason": "no_label",
    });
  });
});

describe("planAwareDirectiveClassifications", () => {
  it("returns matched classifications when planned", async () => {
    const result = await planAwareDirectiveClassifications(
      handleFor({ status: "planned", plan: plan(), prepared: preparedRank }),
    );
    expect(result).toEqual([{ name: "d1", confidence: 0.7 }]);
  });

  it("returns only classifications for the resolved route using real directive names", async () => {
    const result = await planAwareDirectiveClassifications(
      handleFor({
        status: "planned",
        plan: plan({
          directiveClassifications: [
            { name: 'route:["direct","shared"]', matched: true, confidence: 0.9 },
            { name: 'route:["retrieval","shared"]', matched: true, confidence: 0.8 },
          ],
        }),
        prepared: preparedRank,
      }),
      "direct",
    );
    expect(result).toEqual([{ name: "shared", confidence: 0.9 }]);
  });

  it("returns null when not planned so the matcher runs its gateway", async () => {
    expect(await planAwareDirectiveClassifications(handleFor({ status: "failed", reason: "invalid_or_error" }))).toBeNull();
    expect(await planAwareDirectiveClassifications(handleFor(undefined))).toBeNull();
  });
});

describe("quick-reply lane", () => {
  const debugLogger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

  it("sends the standing instructions with the lane when the prompt fits the budget", async () => {
    const service = serviceReturning(plan());
    const standingInstructions = {
      customInstruction: "You are Acme's assistant.",
      directives: [{ name: "sign-off", action: "Sign as the Acme team." }],
    };

    await new TurnPlanCoordinator(service).plan(inputs({ standingInstructions }));

    expect(service.plan).toHaveBeenCalledWith(expect.objectContaining({
      quickReplyLane: { standingInstructions },
    }), expect.anything(), expect.anything());
  });

  it("never opens the lane when composition turns it off, whatever the standing instructions", async () => {
    const service = serviceReturning(plan());
    const logger = debugLogger();

    const outcome = await new TurnPlanCoordinator(service, logger as unknown as AppLogger, null, { quickReplyLaneEnabled: false }).plan(inputs({
      standingInstructions: {
        customInstruction: "You are Acme's assistant.",
        directives: [{ name: "sign-off", action: "Sign as the Acme team." }],
      },
    }));

    expect(outcome.status).toBe("planned");
    expect((service.plan.mock.calls[0]?.[0] as { quickReplyLane?: unknown }).quickReplyLane).toBeUndefined();
    expect(logger.info).not.toHaveBeenCalledWith(expect.anything(), "chat.turn_planning.quick_reply_lane_off");
  });

  it("turns the lane off when the custom instruction alone overflows the budget", async () => {
    const service = serviceReturning(plan());

    const outcome = await new TurnPlanCoordinator(service, debugLogger() as unknown as AppLogger).plan(inputs({
      standingInstructions: { customInstruction: "p".repeat(40_000), directives: [] },
    }));

    expect(outcome.status).toBe("planned");
    expect((service.plan.mock.calls[0]?.[0] as { quickReplyLane?: unknown }).quickReplyLane).toBeUndefined();
  });

  it("turns the lane off instead of bypassing when only the standing directives exceed the budget", async () => {
    const logger = debugLogger();
    const service = serviceReturning(plan());

    const outcome = await new TurnPlanCoordinator(service, logger as unknown as AppLogger).plan(inputs({
      agentId: "agent-9",
      standingInstructions: { directives: [{ name: "manual", action: "a".repeat(40_000) }] },
      usageContext: { ...inputs().usageContext, conversationId: "conversation-3" },
    }));

    expect(outcome.status).toBe("planned");
    const sent = service.plan.mock.calls[0]?.[0] as { quickReplyLane?: unknown };
    expect(sent.quickReplyLane).toBeUndefined();
    const laneOff = logger.info.mock.calls.filter(([, message]) => message === "chat.turn_planning.quick_reply_lane_off");
    expect(laneOff).toEqual([[
      {
        agentId: "agent-9",
        conversationId: "conversation-3",
        standingDirectiveCount: 1,
        customInstructionPresent: false,
        budgetEstimate: expect.any(Number),
      },
      "chat.turn_planning.quick_reply_lane_off",
    ]]);
    expect(laneOff[0]?.[0].budgetEstimate).toBeGreaterThan(CHAT_BEHAVIOR.turnPlanning.maxEstimatedContentTokens);
  });

  it.each([
    ["on", {}, {}],
    ["off_content_budget", { standingInstructions: { directives: [{ name: "manual", action: "a".repeat(40_000) }] } }, {}],
    ["disabled", {}, { quickReplyLaneEnabled: false }],
  ] as const)("records the lane as %s on the outcome log and the turn span", async (state, overrides, options) => {
    vi.mocked(setTraceAttributes).mockClear();
    const logger = debugLogger();

    await new TurnPlanCoordinator(serviceReturning(plan()), logger as unknown as AppLogger, null, options)
      .plan(inputs(overrides));

    const outcomeLines = logger.info.mock.calls.filter(([, message]) => message === "chat.turn_planning.outcome");
    expect(outcomeLines).toEqual([[
      expect.objectContaining({ outcome: "fastpath", quickReplyLane: state, budgetEstimate: expect.any(Number) }),
      "chat.turn_planning.outcome",
    ]]);
    expect(setTraceAttributes).toHaveBeenCalledWith({
      "chat.turn_planning.quick_reply_lane": state,
      "chat.turn_planning.budget_estimate": outcomeLines[0]?.[0].budgetEstimate,
    });
  });

  it("records the lane on a turn the content budget sends to the staged path", async () => {
    const logger = debugLogger();

    await new TurnPlanCoordinator(serviceReturning(plan()), logger as unknown as AppLogger)
      .plan(inputs({ query: "x".repeat(25_000) }));

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "bypass", reason: "prompt_tokens_over_budget", quickReplyLane: "off_content_budget" }),
      "chat.turn_planning.outcome",
    );
  });

  it("records no lane on a turn bypassed before the content budget is read", async () => {
    const logger = debugLogger();

    await new TurnPlanCoordinator(serviceReturning(plan()), logger as unknown as AppLogger)
      .plan(inputs({ routinePreparation: { kind: "claim", activation: { kind: "activate", routineId: "r1" } } }));

    const [fields] = logger.info.mock.calls.find(([, message]) => message === "chat.turn_planning.outcome") ?? [];
    expect(fields).toMatchObject({ outcome: "bypass", reason: "routine_claim" });
    expect(fields).not.toHaveProperty("quickReplyLane");
  });

  it("still bypasses when the prompt is over budget without the standing directives", async () => {
    const service = serviceReturning(plan());

    const outcome = await new TurnPlanCoordinator(service).plan(inputs({
      query: "x".repeat(25_000),
      standingInstructions: { directives: [{ name: "manual", action: "a".repeat(40_000) }] },
    }));

    expect(outcome).toEqual({ status: "bypassed", reason: "prompt_tokens_over_budget" });
    expect(service.plan).not.toHaveBeenCalled();
  });

  it("omits the standing block from the request and drops the planner's reply when the lane is off", async () => {
    const complete = vi.fn(async (_request: { systemPrompt?: string; prompt: string }) => ({
      text: JSON.stringify({
        route: "direct",
        isIdentityQuestion: false,
        intentTopic: null,
        rewrite: null,
        responseLanguage: "English",
        directiveClassifications: [{ name: "d1", matched: false, confidence: 0.1 }],
        requestPresent: false,
        openQuestion: false,
        quickReply: { kind: "greeting", text: "Hello!" },
      }),
    }));
    const service = new RealTurnPlanService({ create: async () => ({ complete }) });

    const outcome = await new TurnPlanCoordinator(service, debugLogger() as unknown as AppLogger).plan(inputs({
      routinePreparation: { kind: "none" },
      standingInstructions: { directives: [{ name: "manual", action: "a".repeat(40_000) }] },
    }));

    expect(complete.mock.calls[0]?.[0].systemPrompt).not.toContain("Standing Instructions For Any Reply You Write");
    expect(outcome).toMatchObject({ status: "planned", plan: { route: "direct", quickReply: { kind: "none", text: "" } } });
  });
});

describe("standingInstructions", () => {
  const directive = (overrides: Partial<Directive> & Pick<Directive, "name">): Directive => ({
    condition: { kind: "always" },
    action: `${overrides.name} action`,
    ...overrides,
  });

  it("keeps only global, repeatable, always-on directives addressed to the answer", () => {
    const { directives: standing } = standingInstructions({ customInstruction: null, directives: [
      directive({ name: "always-answer" }),
      directive({ name: "always-explicit-answer", surfaces: ["answer"], lifecycle: { kind: "repeatable" } }),
      directive({ name: "always-both", surfaces: ["answer", "suggested_questions"] }),
      directive({ name: "contextual", condition: { kind: "contextual", description: "the visitor asks about refunds" } }),
      directive({ name: "suggestions-only", surfaces: ["suggested_questions"] }),
      directive({ name: "once", lifecycle: { kind: "once_per_conversation" } }),
      directive({ name: "cooldown", lifecycle: { kind: "cooldown", turns: 3 } }),
      directive({ name: "routine-scoped", tags: ["routine:book-demo"] }),
      directive({ name: "step-scoped", tags: ["step:book-demo:ask_email"] }),
      directive({ name: "dependent", dependsOn: ["contextual"] }),
      directive({ name: "coverage-gated", coverageCriteria: { coverage: ["unanswered"] } as never }),
      directive({ name: "labelled", tags: ["tone"] }),
    ] });

    expect(standing).toEqual([
      { name: "always-answer", action: "always-answer action" },
      { name: "always-explicit-answer", action: "always-explicit-answer action" },
      { name: "always-both", action: "always-both action" },
      { name: "labelled", action: "labelled action" },
    ]);
  });

  it("carries a trimmed custom instruction and drops a blank one", () => {
    expect(standingInstructions({ customInstruction: "  Be brief.  ", directives: [] })).toEqual({
      customInstruction: "Be brief.",
      directives: [],
    });
    expect(standingInstructions({ customInstruction: "   ", directives: [] })).toEqual({ directives: [] });
  });
});
