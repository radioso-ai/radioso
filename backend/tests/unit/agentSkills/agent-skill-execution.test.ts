import { describe, expect, it, vi } from "vitest";

import { agentSkillKindRuntimes } from "../../../src/app/composition/agentSkillKindRuntimes.js";
import { SkillBackedContextResolver } from "../../../src/app/composition/builtIn/contextResolverModule.js";
import {
  AgentSkillTurnPolicy,
  agentSkillExecution,
  type AgentSkillKindRuntimes,
  type AgentSkillSpine,
} from "../../../src/modules/agentSkills/public.js";
import { API_REQUEST_SKILLS_ADAPTER } from "../../../src/modules/apiRequestSkills/public.js";
import { CUSTOMER_EMAIL_SKILLS_ADAPTER } from "../../../src/modules/customerEmail/public.js";
import { EXTERNAL_SKILLS_ADAPTER } from "../../../src/modules/externalSkills/public.js";
import { NOTIFY_SKILLS_ADAPTER } from "../../../src/modules/notify/public.js";
import { RETRIEVAL_ANSWER_ADAPTER } from "../../../src/modules/retrieval/public.js";
import type { SkillExecution, SkillExecutorRegistry } from "../../../src/modules/skills/public.js";
import { SLACK_SKILLS_ADAPTER } from "../../../src/modules/slackSkills/public.js";
import { WEBHOOK_SKILLS_ADAPTER } from "../../../src/modules/webhookSkills/public.js";
import { DefaultAllowCapabilityPolicy } from "../../../src/shared/domain/capabilityPolicy.js";

/**
 * The two places an agent skill becomes a runnable skill read its execution the same way: the
 * chat turn (agentSkills' turn policy) and the context-variable resolver. These pin what each
 * hands the executor registry, including where the two differ on purpose.
 */

const agentSkill = (overrides: Partial<AgentSkillSpine> = {}): AgentSkillSpine => ({
  id: "skill-1",
  workspaceId: "workspace-1",
  agentId: "agent-1",
  skillName: "fetch_order_status",
  kind: "external_mcp",
  invocationMode: "agent_selectable",
  enabled: true,
  targetType: null,
  targetId: null,
  config: {},
  createdAt: new Date("2026-06-01T00:00:00.000Z"),
  updatedAt: new Date("2026-06-01T00:00:00.000Z"),
  ...overrides,
});

const turnExecution = (skill: AgentSkillSpine): SkillExecution | undefined =>
  new AgentSkillTurnPolicy({ kinds: agentSkillKindRuntimes, capabilityPolicy: new DefaultAllowCapabilityPolicy() })
    .skillDefinition(skill)?.execution;

/** What the context resolver asks the registry for, or undefined when it finds no execution to ask about. */
const contextResolverExecution = async (skill: { kind: string; config?: Record<string, unknown> }) => {
  const resolve = vi.fn((_execution: SkillExecution) => null);
  const resolver = new SkillBackedContextResolver({
    agentSkills: { findById: vi.fn(async () => ({ ...agentSkill(), ...skill }) as AgentSkillSpine) },
    skillExecutorRegistry: { resolve } as unknown as SkillExecutorRegistry,
    capabilityPolicy: new DefaultAllowCapabilityPolicy(),
  });
  const resolved = await resolver.resolve({
    workspaceId: "workspace-1",
    agentId: "agent-1",
    resolverSkillId: "skill-1",
    variableName: "order_status",
    scope: { type: "session", id: "session-1" },
  });
  // It asks the registry and finds no executor (null), or refuses the skill before it asks.
  expect(resolved === null || "refused" in resolved).toBe(true);
  return resolve.mock.calls[0]?.[0];
};

const kindDefault = (adapter: string): SkillExecution => ({ kind: "internal", adapter, enqueue: false });

describe("an agent skill's configured execution", () => {
  const cases: Array<{ name: string; execution: unknown; expected: SkillExecution }> = [
    { name: "no execution", execution: undefined, expected: kindDefault(EXTERNAL_SKILLS_ADAPTER) },
    { name: "an internal adapter", execution: { kind: "internal", adapter: "order-lookup" }, expected: { kind: "internal", adapter: "order-lookup" } },
    {
      name: "an internal adapter with enqueue",
      execution: { kind: "internal", adapter: "order-lookup", enqueue: true },
      expected: { kind: "internal", adapter: "order-lookup", enqueue: true },
    },
    {
      name: "an internal adapter with a non-boolean enqueue",
      execution: { kind: "internal", adapter: "order-lookup", enqueue: "yes" },
      expected: { kind: "internal", adapter: "order-lookup" },
    },
    {
      name: "a delivery pipeline with an unknown destination",
      execution: { kind: "delivery_pipeline", adapter: "fan-out", destinations: ["email", "sms", "webhook"] },
      expected: { kind: "delivery_pipeline", adapter: "fan-out", destinations: ["email", "webhook"], enqueue: false },
    },
    {
      name: "a delivery pipeline whose destinations are not a list",
      execution: { kind: "delivery_pipeline", adapter: "fan-out", destinations: "email", enqueue: true },
      expected: { kind: "delivery_pipeline", adapter: "fan-out", destinations: [], enqueue: true },
    },
    {
      name: "a webhook",
      execution: { kind: "webhook", provider: "zapier", endpointId: "endpoint-1" },
      expected: { kind: "webhook", provider: "zapier", endpointId: "endpoint-1", enqueue: false },
    },
    {
      name: "a webhook with enqueue and a timeout",
      execution: { kind: "webhook", provider: "custom", endpointId: "endpoint-1", enqueue: true, timeoutMs: 5000 },
      expected: { kind: "webhook", provider: "custom", endpointId: "endpoint-1", enqueue: true, timeoutMs: 5000 },
    },
    { name: "a webhook from an unknown provider", execution: { kind: "webhook", provider: "ifttt", endpointId: "endpoint-1" }, expected: kindDefault(EXTERNAL_SKILLS_ADAPTER) },
    { name: "a webhook with no endpoint", execution: { kind: "webhook", provider: "make" }, expected: kindDefault(EXTERNAL_SKILLS_ADAPTER) },
    { name: "an internal execution with no adapter", execution: { kind: "internal" }, expected: kindDefault(EXTERNAL_SKILLS_ADAPTER) },
    { name: "an unknown execution kind", execution: { kind: "queue", adapter: "order-lookup" }, expected: kindDefault(EXTERNAL_SKILLS_ADAPTER) },
    { name: "a list", execution: [], expected: kindDefault(EXTERNAL_SKILLS_ADAPTER) },
    { name: "a string", execution: "internal", expected: kindDefault(EXTERNAL_SKILLS_ADAPTER) },
    { name: "null", execution: null, expected: kindDefault(EXTERNAL_SKILLS_ADAPTER) },
  ];

  it.each(cases)("reads $name the same for a chat turn and a context resolver", async ({ execution, expected }) => {
    const config = execution === undefined ? {} : { execution };

    expect(turnExecution(agentSkill({ config }))).toEqual(expected);
    await expect(contextResolverExecution({ kind: "external_mcp", config })).resolves.toEqual(expected);
  });
});

describe("an agent skill's kind default execution", () => {
  it.each([
    { kind: "external_mcp", adapter: EXTERNAL_SKILLS_ADAPTER },
    { kind: "customer_email", adapter: CUSTOMER_EMAIL_SKILLS_ADAPTER },
    { kind: "webhook", adapter: WEBHOOK_SKILLS_ADAPTER },
    { kind: "slack", adapter: SLACK_SKILLS_ADAPTER },
    { kind: "retrieve", adapter: RETRIEVAL_ANSWER_ADAPTER },
  ] as const)("runs a $kind skill through its kind's adapter for a chat turn and a context resolver", async ({ kind, adapter }) => {
    expect(turnExecution(agentSkill({ kind }))).toEqual(kindDefault(adapter));
    await expect(contextResolverExecution({ kind })).resolves.toEqual(kindDefault(adapter));
  });

  it("runs a notify skill through its adapter for a chat turn, and never for a context resolver, which hands it no conversation", async () => {
    expect(turnExecution(agentSkill({ kind: "notify" }))).toEqual(kindDefault(NOTIFY_SKILLS_ADAPTER));
    await expect(contextResolverExecution({ kind: "notify" })).resolves.toBeUndefined();
  });

  it("runs an API request skill through its adapter for a chat turn, which never offers one", () => {
    expect(turnExecution(agentSkill({ kind: "api_request" }))).toEqual(kindDefault(API_REQUEST_SKILLS_ADAPTER));
  });

  it("never resolves a context variable through an API request skill, since those run from routines only", async () => {
    await expect(contextResolverExecution({ kind: "api_request" })).resolves.toBeUndefined();
    await expect(contextResolverExecution({
      kind: "api_request",
      config: { execution: { kind: "internal", adapter: "order-lookup" } },
    })).resolves.toBeUndefined();
  });

  it("finds no execution for a skill of a kind it does not know", async () => {
    await expect(contextResolverExecution({ kind: "legacy_kind" })).resolves.toBeUndefined();
    await expect(contextResolverExecution({ kind: "toString" })).resolves.toBeUndefined();
  });
});

describe("which kinds resolve a context variable", () => {
  it("is declared by each kind's runtime", () => {
    const resolvable = Object.entries(agentSkillKindRuntimes)
      .filter(([, runtime]) => runtime.resolvesContextVariables)
      .map(([kind]) => kind)
      .sort();
    expect(resolvable).toEqual(["customer_email", "external_mcp", "retrieve", "slack", "webhook"]);
  });

  it("leaves out every kind whose executor needs the conversation row, which a resolver never hands it", () => {
    for (const runtime of Object.values(agentSkillKindRuntimes)) {
      if (runtime.requiresDurableConversation) {
        expect(runtime.resolvesContextVariables).toBe(false);
      }
    }
  });
});

describe("agentSkillExecution", () => {
  const onlyExternal: Partial<AgentSkillKindRuntimes> = { external_mcp: agentSkillKindRuntimes.external_mcp };

  it("finds no kind default for a kind the caller's table leaves out", () => {
    expect(agentSkillExecution({ kind: "webhook" }, onlyExternal)).toBeUndefined();
    expect(agentSkillExecution({ kind: "external_mcp" }, onlyExternal)).toEqual(kindDefault(EXTERNAL_SKILLS_ADAPTER));
  });

  it("reads no kind default off the table's prototype", () => {
    expect(agentSkillExecution({ kind: "constructor" }, agentSkillKindRuntimes)).toBeUndefined();
  });
});
