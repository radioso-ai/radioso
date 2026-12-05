import { describe, expect, it, vi } from "vitest";

import { SkillBackedContextResolver } from "../../src/app/composition/builtIn/contextResolverModule.js";
import type { AgentSkillRepositoryPort } from "../../src/modules/agentSkills/public.js";
import type { AgentSkillSpine } from "../../src/modules/agentSkills/public.js";
import {
  ContextVariableResolverService,
  type AgentContextVariableEnablement,
  type ContextVariable,
  type ContextVariableValue,
} from "../../src/modules/context-variables/public.js";
import type { ContextVariableResolverRepositoryPort } from "../../src/modules/context-variables/repository.js";
import { API_REQUEST_SKILLS_ADAPTER } from "../../src/modules/apiRequestSkills/public.js";
import { EXTERNAL_SKILLS_ADAPTER } from "../../src/modules/externalSkills/public.js";
import { NOTIFY_SKILLS_ADAPTER } from "../../src/modules/notify/public.js";
import {
  SkillExecutorRegistry,
  type SkillExecutorPort,
  type SkillInvocation,
  type SkillOutcome,
} from "../../src/modules/skills/public.js";
import {
  DefaultAllowCapabilityPolicy,
  StrictCapabilityPolicy,
  capabilityNames,
  type CapabilityPolicy,
} from "../../src/shared/domain/capabilityPolicy.js";

const workspaceId = "workspace-1";
const agentId = "agent-1";
const resolverSkillId = "skill-1";
const scope = { type: "session" as const, id: "session-1" };
const execution = { kind: "internal" as const, adapter: "resolver-test", enqueue: false };

const agentSkill = (overrides: Partial<AgentSkillSpine> = {}): AgentSkillSpine => ({
  id: resolverSkillId,
  workspaceId,
  agentId,
  skillName: "fetch_order_status",
  kind: "external_mcp",
  invocationMode: "routine_named",
  enabled: true,
  targetType: null,
  targetId: null,
  config: { execution },
  createdAt: new Date("2026-06-01T00:00:00.000Z"),
  updatedAt: new Date("2026-06-01T00:00:00.000Z"),
  ...overrides,
});

const settledExecutor = (
  outcome: SkillOutcome,
  capture?: (invocation: SkillInvocation) => void,
): SkillExecutorPort => ({
  async dispatch(invocation) {
    capture?.(invocation);
    return { disposition: "settled", outcome };
  },
});

const deferredExecutor: SkillExecutorPort = {
  async dispatch() {
    return { disposition: "deferred", ticket: { ticketId: "ticket-1" } };
  },
};

const registryWith = (executor: SkillExecutorPort): SkillExecutorRegistry => {
  const registry = new SkillExecutorRegistry();
  registry.register({ ...execution, executor });
  return registry;
};

const repositoryWith = (skill: AgentSkillSpine | null): Pick<AgentSkillRepositoryPort, "findById"> => ({
  findById: vi.fn(async () => skill),
});

const allowAll = new DefaultAllowCapabilityPolicy();

describe("SkillBackedContextResolver", () => {
  it("dispatches a settled resolver skill and extracts the returned value", async () => {
    let invocation: SkillInvocation | undefined;
    const resolver = new SkillBackedContextResolver({
      agentSkills: repositoryWith(agentSkill()),
      capabilityPolicy: allowAll,
      skillExecutorRegistry: registryWith(settledExecutor({
        status: "completed",
        outputs: { value: { state: "shipped" } },
      }, (nextInvocation) => {
        invocation = nextInvocation;
      })),
    });

    await expect(resolver.resolve({
      workspaceId,
      agentId,
      resolverSkillId,
      variableName: "order_status",
      scope,
    })).resolves.toEqual({ value: { state: "shipped" } });

    expect(invocation).toMatchObject({
      skill: {
        name: "fetch_order_status",
        execution,
      },
      collected: {
        variableName: "order_status",
        scope,
      },
      context: {
        workspaceId,
        agentId,
        sessionId: "session-1",
        variableName: "order_status",
      },
    });
  });

  it("returns null for missing or disabled skills", async () => {
    const registry = registryWith(settledExecutor({
      status: "completed",
      outputs: { value: "ok" },
    }));

    await expect(new SkillBackedContextResolver({
      agentSkills: repositoryWith(null),
      capabilityPolicy: allowAll,
      skillExecutorRegistry: registry,
    }).resolve({ workspaceId, agentId, resolverSkillId, variableName: "order_status", scope })).resolves.toBeNull();

    await expect(new SkillBackedContextResolver({
      agentSkills: repositoryWith(agentSkill({ enabled: false })),
      capabilityPolicy: allowAll,
      skillExecutorRegistry: registry,
    }).resolve({ workspaceId, agentId, resolverSkillId, variableName: "order_status", scope })).resolves.toBeNull();
  });

  it("returns null when no executor is registered", async () => {
    const resolver = new SkillBackedContextResolver({
      agentSkills: repositoryWith(agentSkill()),
      capabilityPolicy: allowAll,
      skillExecutorRegistry: new SkillExecutorRegistry(),
    });

    await expect(resolver.resolve({
      workspaceId,
      agentId,
      resolverSkillId,
      variableName: "order_status",
      scope,
    })).resolves.toBeNull();
  });

  it("returns null for deferred or failed outcomes", async () => {
    await expect(new SkillBackedContextResolver({
      agentSkills: repositoryWith(agentSkill()),
      capabilityPolicy: allowAll,
      skillExecutorRegistry: registryWith(deferredExecutor),
    }).resolve({ workspaceId, agentId, resolverSkillId, variableName: "order_status", scope })).resolves.toBeNull();

    await expect(new SkillBackedContextResolver({
      agentSkills: repositoryWith(agentSkill()),
      capabilityPolicy: allowAll,
      skillExecutorRegistry: registryWith(settledExecutor({
        status: "failed",
        outputs: { value: "nope" },
      })),
    }).resolve({ workspaceId, agentId, resolverSkillId, variableName: "order_status", scope })).resolves.toBeNull();
  });
});

describe("a resolver skill that may not run", () => {
  const kindDefault = (adapter: string) => ({ kind: "internal" as const, adapter, enqueue: false });
  // An external MCP skill with no configured execution runs through its kind's adapter.
  const mcpSkill = agentSkill({ config: {} });
  const denyExternalSkills = new StrictCapabilityPolicy({ deniedCapabilities: [capabilityNames.externalSkills.invoke] });
  const throwingPolicy: Pick<CapabilityPolicy, "can"> = {
    can: vi.fn(async () => {
      throw new Error("capability store unavailable");
    }),
  };

  /** One executor spy behind every adapter these skills could run through. */
  const spyRegistry = () => {
    const dispatch = vi.fn<SkillExecutorPort["dispatch"]>(async () => ({
      disposition: "settled",
      outcome: { status: "completed", outputs: { value: { state: "shipped" } } },
    }));
    const registry = new SkillExecutorRegistry();
    for (const adapter of [EXTERNAL_SKILLS_ADAPTER, NOTIFY_SKILLS_ADAPTER, API_REQUEST_SKILLS_ADAPTER]) {
      registry.register({ ...kindDefault(adapter), executor: { dispatch } });
    }
    return { registry, dispatch };
  };

  const variable: ContextVariable = {
    id: "var-1",
    workspaceId,
    name: "order_status",
    description: null,
    valueType: "json",
    options: null,
    trustTier: "unverified",
    sensitivity: "normal",
    defaultSurfacing: "always",
    createdAt: new Date("2026-06-01T00:00:00.000Z"),
    updatedAt: new Date("2026-06-01T00:00:00.000Z"),
  };
  const enablement: AgentContextVariableEnablement = {
    id: "enablement-1",
    agentId,
    variableId: variable.id,
    source: "resolver",
    resolverSkillId,
    maxAgeSeconds: 60,
    resolverTimeoutMs: 1_000,
    surfacing: "always",
    enabled: true,
    createdAt: new Date("2026-06-01T00:00:00.000Z"),
    updatedAt: new Date("2026-06-01T00:00:00.000Z"),
    variable,
  };
  const cachedAgo = (seconds: number): ContextVariableValue => ({
    id: "value-1",
    workspaceId,
    variableId: variable.id,
    scope,
    data: { state: "cached" },
    lastModified: new Date(Date.now() - seconds * 1_000),
    writtenBy: { kind: "api", ref: null },
  });

  /**
   * The turn-time resolution a chat turn runs, over the resolver composition wires: the agent's
   * live enablements, or a pinned release's enablements and skills when `conversationSkills` is given.
   */
  const resolveForTurn = async (
    capabilityPolicy: Pick<CapabilityPolicy, "can">,
    options: { skill?: AgentSkillSpine; cached?: ContextVariableValue; conversationSkills?: AgentSkillSpine[] } = {},
  ) => {
    const { registry, dispatch } = spyRegistry();
    const repository: ContextVariableResolverRepositoryPort = {
      get: vi.fn(async () => variable),
      resolveForAgent: vi.fn(async () => []),
      listByAgent: vi.fn(async () => [enablement]),
      readValue: vi.fn(async () => options.cached ?? null),
      readMostSpecificValues: vi.fn(async () => new Map()),
      upsertValue: vi.fn(async () => null),
    };
    const agentSkills = repositoryWith(options.skill ?? mcpSkill);
    const metrics = { incrementCounter: vi.fn(), observeHistogram: vi.fn() };
    const logger = { info: vi.fn(), warn: vi.fn() };
    const service = new ContextVariableResolverService({
      repository,
      resolver: new SkillBackedContextResolver({ agentSkills, capabilityPolicy, skillExecutorRegistry: registry }),
      logger,
      metrics,
    });
    const resolved = options.conversationSkills
      ? await service.resolveForEnablements(workspaceId, agentId, [enablement], [scope], options.conversationSkills)
      : await service.resolveForAgent(workspaceId, agentId, [scope]);
    const outcomes = metrics.incrementCounter.mock.calls
      .filter(([name]) => name === "context_variable_resolve_total")
      .map(([, counter]) => (counter as { labels: { outcome: string } }).labels.outcome);
    return { resolved, dispatch, repository, agentSkills, outcomes, logger };
  };

  it("never runs an external MCP resolver skill when the workspace denies external_skills.invoke, and the variable has no value", async () => {
    const { resolved, dispatch, repository, outcomes } = await resolveForTurn(denyExternalSkills);

    expect(dispatch).not.toHaveBeenCalled();
    expect(resolved).toEqual([]);
    expect(repository.upsertValue).not.toHaveBeenCalled();
    expect(outcomes).toEqual(["cache_miss", "capability_denied"]);
  });

  it("refuses a pinned release's resolver skill the workspace denies, reading it from the release", async () => {
    const released = agentSkill({ config: {} });
    const { resolved, dispatch, agentSkills, outcomes } = await resolveForTurn(denyExternalSkills, {
      skill: agentSkill({ enabled: false }),
      conversationSkills: [released],
    });

    expect(agentSkills.findById).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    expect(resolved).toEqual([]);
    expect(outcomes).toEqual(["cache_miss", "capability_denied"]);
  });

  it("records the denial with the resolution's bounded fields only", async () => {
    const { logger } = await resolveForTurn(denyExternalSkills);

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith({
      event: "context_variable_resolve",
      outcome: "capability_denied",
      latencyMs: expect.any(Number),
      workspaceId,
      agentId,
      variableId: variable.id,
      variableName: variable.name,
    }, expect.any(String));
  });

  it("runs the resolver skill when the workspace grants every capability its kind requires", async () => {
    const { resolved, dispatch, outcomes } = await resolveForTurn(
      new StrictCapabilityPolicy({ deniedCapabilities: [capabilityNames.retrieval.answer] }),
    );

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(resolved).toMatchObject([{ name: "order_status", value: { state: "shipped" } }]);
    expect(outcomes).toEqual(["cache_miss", "fetch"]);
  });

  it("treats a capability check that throws as a denial", async () => {
    const { resolved, dispatch, outcomes } = await resolveForTurn(throwingPolicy);

    expect(dispatch).not.toHaveBeenCalled();
    expect(resolved).toEqual([]);
    expect(outcomes).toEqual(["cache_miss", "capability_denied"]);
  });

  it("serves a value cached before the denial until it is older than the enablement's max age", async () => {
    const fresh = await resolveForTurn(denyExternalSkills, { cached: cachedAgo(30) });
    expect(fresh.resolved).toMatchObject([{ name: "order_status", value: { state: "cached" } }]);
    expect(fresh.outcomes).toEqual(["cache_hit"]);

    const expired = await resolveForTurn(denyExternalSkills, { cached: cachedAgo(120) });
    expect(expired.resolved).toEqual([]);
    expect(expired.outcomes).toEqual(["cache_miss", "capability_denied"]);

    expect(fresh.dispatch).not.toHaveBeenCalled();
    expect(expired.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    { name: "a notify skill", skill: agentSkill({ kind: "notify", config: {} }) },
    { name: "an API request skill", skill: agentSkill({ kind: "api_request", config: {} }) },
    {
      name: "an API request skill whose config names an execution",
      skill: agentSkill({ kind: "api_request", config: { execution: kindDefault(EXTERNAL_SKILLS_ADAPTER) } }),
    },
    {
      name: "a skill of a kind no runtime declares",
      skill: agentSkill({ kind: "legacy_kind" as AgentSkillSpine["kind"], config: { execution: kindDefault(EXTERNAL_SKILLS_ADAPTER) } }),
    },
  ])("never runs $name as a resolver, and records the kind rather than a policy denial", async ({ skill }) => {
    const { resolved, dispatch, outcomes } = await resolveForTurn(allowAll, { skill });

    expect(dispatch).not.toHaveBeenCalled();
    expect(resolved).toEqual([]);
    expect(outcomes).toEqual(["cache_miss", "kind_not_resolvable"]);
  });
});
