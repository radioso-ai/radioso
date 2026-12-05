import { describe, expect, it, vi } from "vitest";

import { SkillBackedContextResolver } from "../../src/app/composition/builtIn/contextResolverModule.js";
import type { AgentSkillRepositoryPort } from "../../src/modules/agentSkills/public.js";
import type { AgentSkillSpine } from "../../src/modules/agentSkills/public.js";
import {
  ContextVariableResolverService,
  type AgentContextVariableEnablement,
  type ContextVariable,
} from "../../src/modules/context-variables/public.js";
import type { ContextVariableResolverRepositoryPort } from "../../src/modules/context-variables/repository.js";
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

describe("a resolver skill the workspace's capability policy refuses", () => {
  const kindDefault = (adapter: string) => ({ kind: "internal" as const, adapter, enqueue: false });
  // An external MCP skill with no configured execution runs through its kind's adapter.
  const mcpSkill = agentSkill({ config: {} });
  const denyExternalSkills = new StrictCapabilityPolicy({ deniedCapabilities: [capabilityNames.externalSkills.invoke] });
  const throwingPolicy: Pick<CapabilityPolicy, "can"> = {
    can: vi.fn(async () => {
      throw new Error("capability store unavailable");
    }),
  };

  const spyRegistry = (adapter: string) => {
    const dispatch = vi.fn<SkillExecutorPort["dispatch"]>(async () => ({
      disposition: "settled",
      outcome: { status: "completed", outputs: { value: { state: "shipped" } } },
    }));
    const registry = new SkillExecutorRegistry();
    registry.register({ ...kindDefault(adapter), executor: { dispatch } });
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

  /** The turn-time resolution a chat turn runs, over the resolver composition wires. */
  const resolveForTurn = async (capabilityPolicy: Pick<CapabilityPolicy, "can">, skill: AgentSkillSpine = mcpSkill) => {
    const { registry, dispatch } = spyRegistry(EXTERNAL_SKILLS_ADAPTER);
    const repository: ContextVariableResolverRepositoryPort = {
      get: vi.fn(async () => variable),
      resolveForAgent: vi.fn(async () => []),
      listByAgent: vi.fn(async () => [enablement]),
      readValue: vi.fn(async () => null),
      readMostSpecificValues: vi.fn(async () => new Map()),
      upsertValue: vi.fn(async () => null),
    };
    const metrics = { incrementCounter: vi.fn(), observeHistogram: vi.fn() };
    const logger = { info: vi.fn(), warn: vi.fn() };
    const service = new ContextVariableResolverService({
      repository,
      resolver: new SkillBackedContextResolver({
        agentSkills: repositoryWith(skill),
        capabilityPolicy,
        skillExecutorRegistry: registry,
      }),
      logger,
      metrics,
    });
    const resolved = await service.resolveForAgent(workspaceId, agentId, [scope]);
    const outcomes = metrics.incrementCounter.mock.calls
      .filter(([name]) => name === "context_variable_resolve_total")
      .map(([, options]) => (options as { labels: { outcome: string } }).labels.outcome);
    return { resolved, dispatch, repository, outcomes, logger };
  };

  it("never runs an external MCP resolver skill when the workspace denies external_skills.invoke, and the variable has no value", async () => {
    const { resolved, dispatch, repository, outcomes } = await resolveForTurn(denyExternalSkills);

    expect(dispatch).not.toHaveBeenCalled();
    expect(resolved).toEqual([]);
    expect(repository.upsertValue).not.toHaveBeenCalled();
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

  it("refuses a resolver skill of a kind with no declared runtime, even when its config names an execution", async () => {
    const execution = kindDefault(EXTERNAL_SKILLS_ADAPTER);
    const { dispatch, outcomes } = await resolveForTurn(allowAll, agentSkill({ kind: "legacy_kind" as AgentSkillSpine["kind"], config: { execution } }));

    expect(dispatch).not.toHaveBeenCalled();
    expect(outcomes).toEqual(["cache_miss", "capability_denied"]);
  });

  it("never runs a notify skill as a resolver: its kind needs a conversation row the resolver never hands it", async () => {
    const { registry, dispatch } = spyRegistry(NOTIFY_SKILLS_ADAPTER);
    const resolver = new SkillBackedContextResolver({
      agentSkills: repositoryWith(agentSkill({ kind: "notify", config: {} })),
      capabilityPolicy: allowAll,
      skillExecutorRegistry: registry,
    });

    await expect(resolver.resolve({ workspaceId, agentId, resolverSkillId, variableName: "order_status", scope }))
      .resolves.toEqual({ refused: "requires_durable_conversation" });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
