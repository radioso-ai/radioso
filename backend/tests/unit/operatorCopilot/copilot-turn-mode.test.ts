import { SpanStatusCode } from "@opentelemetry/api";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { OperatorCopilotService, type CopilotSseEvent, type CopilotToolDescriptor } from "../../../src/modules/operatorCopilot/public.js";
import type { CopilotContextContributor } from "../../../src/modules/operatorCopilot/context/contributor.js";
import type { CopilotTurnMode } from "../../../src/modules/operatorCopilot/contracts/onboardingAuthoring.js";
import { noContributedCopilotProposals } from "../../../src/modules/operatorCopilot/proposalContribution.js";
import type { UsageLimitPolicy } from "../../../src/shared/domain/usageLimitPolicy.js";
import { initializeTracing, shutdownTracing } from "../../../src/shared/observability/tracing/index.js";
import { InMemoryCopilotRepository } from "../../support/inMemoryCopilotRepository.js";

const workspaceId = "workspace-1";
const operatorUserId = "operator-1";

const tool = (name: string, modes?: CopilotToolDescriptor["modes"]): CopilotToolDescriptor => ({
  name,
  shape: "read",
  verificationCost: () => 0,
  uiLabel: name,
  description: name,
  inputSchema: z.object({}),
  outputSchema: z.object({}),
  requiredPermissions: [],
  contributingModule: "test",
  dashboardSubject: { type: "agent" },
  ...(modes ? { modes } : {}),
  createTool: () => ({ name, description: name, inputSchema: z.object({}), outputSchema: z.object({}), invoke: async () => ({}) }),
});

const usagePolicy = (overrides: Partial<UsageLimitPolicy> = {}): UsageLimitPolicy => ({
  reserveAnswer: vi.fn(async () => ({ commit: vi.fn(async () => {}), release: vi.fn(async () => {}) })),
  reserveDocument: vi.fn(),
  reserveIndexedStorage: vi.fn(),
  reserveMonthlyIndexedContent: vi.fn(),
  recordVoiceTime: vi.fn(),
  ...overrides,
});

const setup = (options: {
  mode?: CopilotTurnMode | ((conversationId: string) => CopilotTurnMode) | Error;
  usage?: UsageLimitPolicy;
  tools?: ReadonlyArray<CopilotToolDescriptor>;
  contextContributors?: ReadonlyArray<CopilotContextContributor>;
} = {}) => {
  const repository = new InMemoryCopilotRepository();
  const audit = vi.fn(async (_event: { eventType: string; metadata: Record<string, unknown> }) => {});
  const runStreaming = vi.fn((_request: { systemPrompt: string; userMessage: string }, _tools: ReadonlyArray<{ name: string }>) => ({
    events: (async function* () {})(),
    result: Promise.resolve({ terminatedReason: "completed" as const, finalMessage: "Done", stepsTaken: 1, toolResultTokensUsed: 0, wallTimeMs: 1 }),
  }));
  const { mode } = options;
  const modeFor = vi.fn(async ({ conversationId }: { conversationId: string }): Promise<CopilotTurnMode> => {
    if (mode instanceof Error) throw mode;
    if (typeof mode === "function") return mode(conversationId);
    return mode ?? { mode: "default" };
  });
  const usage = options.usage ?? usagePolicy();
  const service = new OperatorCopilotService({
    contributedProposals: noContributedCopilotProposals,
    repository,
    threads: repository,
    capabilityRunner: { runStreaming },
    usageLimitPolicy: usage,
    auditService: { record: audit },
    prompt: "SYSTEM PROMPT",
    modePrompts: { onboarding: "ONBOARDING SECTION" },
    ...(mode === undefined ? {} : { mode: { modes: { modeFor }, cards: new Map(), context: { id: "brief", contribute: async () => null } } }),
    workspaceRouteKeyResolver: { resolveWorkspaceKey: async () => "acme" },
    currentAuthorization: { hasAllPermissions: async () => true },
    tools: options.tools ?? [],
    contextContributors: options.contextContributors ?? [],
  });
  const stream = (conversationId: string | null) => service.runTurn({
    surface: "dashboard",
    workspaceId,
    accountId: "account-1",
    operatorUserId,
    conversationId,
    message: "Parking, and whether there is a shuttle.",
    pageContext: { view: "other", agentId: null, conversationId: null, selection: null, entities: [] },
    permissions: new Set(["workspace.agents.manage", "workspace.agents.read"]),
  });
  const turn = async (conversationId: string | null) => {
    const events: CopilotSseEvent[] = [];
    for await (const event of stream(conversationId)) events.push(event);
    return events;
  };
  const thread = async () => (await repository.createConversation({ workspaceId, operatorUserId, title: null })).id;
  return { service, repository, runStreaming, modeFor, usage, audit, stream, turn, thread };
};

const onboarding = (threadIds: readonly string[] = []) => (conversationId: string): CopilotTurnMode => ({ mode: "onboarding", briefId: "brief-1", threadIds: [conversationId, ...threadIds] });

describe("Ray's turn mode", () => {
  it("asks the mode port about this conversation and this operator", async () => {
    const { modeFor, turn, thread } = setup({ mode: { mode: "default" } });
    const conversationId = await thread();
    await turn(conversationId);
    expect(modeFor).toHaveBeenCalledWith({ workspaceId, operatorUserId, conversationId });
  });

  it("keeps a tool that names no modes out of an onboarding turn, and gives it one that names onboarding", async () => {
    const tools = [tool("list_routines"), tool("product_docs", ["default", "onboarding"]), tool("record_brief_answer", ["onboarding"])];
    const { runStreaming, turn, thread } = setup({ mode: onboarding(), tools });
    await turn(await thread());
    expect(runStreaming.mock.calls[0][1].map((entry) => entry.name)).toEqual(["product_docs", "record_brief_answer"]);
  });

  it("gives a default turn only the tools whose modes include the default, an omitted field among them", async () => {
    const tools = [tool("list_routines"), tool("product_docs", ["default", "onboarding"]), tool("record_brief_answer", ["onboarding"])];
    const { runStreaming, turn } = setup({ tools });
    await turn(null);
    expect(runStreaming.mock.calls[0][1].map((entry) => entry.name)).toEqual(["list_routines", "product_docs"]);
  });

  it("charges an onboarding turn as onboarding and a default turn as a Ray turn", async () => {
    const onboardingTurn = setup({ mode: onboarding() });
    await onboardingTurn.turn(await onboardingTurn.thread());
    expect(onboardingTurn.usage.reserveAnswer).toHaveBeenCalledWith(expect.objectContaining({ usage: "onboarding", surface: "operator_copilot" }));

    const defaultTurn = setup({ mode: { mode: "default" } });
    await defaultTurn.turn(await defaultTurn.thread());
    expect(defaultTurn.usage.reserveAnswer).toHaveBeenCalledWith(expect.objectContaining({ usage: "copilot_turn" }));
  });

  it("puts the onboarding section after the system prompt and before the context, with the safety boundaries last", async () => {
    const contextContributors = [{ id: "onboarding", contribute: async () => ({ id: "onboarding", data: { briefId: "brief-1" } }) }];
    const { runStreaming, turn, thread } = setup({ mode: onboarding(), contextContributors });
    await turn(await thread());
    const prompt = runStreaming.mock.calls[0][0].systemPrompt;
    const order = ["SYSTEM PROMPT", "ONBOARDING SECTION", "Workspace context", "Deliberate safety boundaries"].map((marker) => prompt.indexOf(marker));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
  });

  it("leaves the onboarding section out of a default turn", async () => {
    const { runStreaming, turn, thread } = setup({ mode: { mode: "default" } });
    await turn(await thread());
    expect(runStreaming.mock.calls[0][0].systemPrompt).not.toContain("ONBOARDING SECTION");
  });

  it("tells each context contributor the conversation and the mode", async () => {
    const contribute = vi.fn(async () => null);
    const { turn, thread } = setup({ mode: onboarding(), contextContributors: [{ id: "probe", contribute }] });
    const conversationId = await thread();
    await turn(conversationId);
    expect(contribute).toHaveBeenCalledWith(expect.objectContaining({ conversationId, mode: { mode: "onboarding", briefId: "brief-1", threadIds: [conversationId] } }));
  });

  it("records the mode on the turn's audits", async () => {
    const { audit, turn, thread } = setup({ mode: onboarding() });
    await turn(await thread());
    const types = audit.mock.calls.map(([event]) => [event.eventType, event.metadata.mode]);
    expect(types).toEqual(expect.arrayContaining([["copilot.turn.started", "onboarding"], ["copilot.turn.completed", "onboarding"]]));
  });

  it("fails a turn whose mode cannot be read, and frees the conversation for the next one", async () => {
    const { repository, turn, thread } = setup({ mode: new Error("database unavailable") });
    const conversationId = await thread();
    await expect(turn(conversationId)).rejects.toThrow("database unavailable");
    expect(repository.conversations.find((conversation) => conversation.id === conversationId)?.status).toBe("idle");
  });
});

describe("the onboarding turn cap", () => {
  it("counts the operator's turns across every onboarding thread and refuses the one past the cap", async () => {
    const usage = usagePolicy({ getOnboardingTurnLimit: vi.fn(async () => 2) });
    let earlier = "";
    const harness = setup({ usage, mode: (conversationId) => ({ mode: "onboarding", briefId: "brief-1", threadIds: [earlier, conversationId] }) });
    earlier = await harness.thread();
    const current = await harness.thread();
    await harness.repository.createConversation({ workspaceId, operatorUserId, title: "not an onboarding thread" }).then(({ id }) =>
      harness.repository.createMessage({ conversationId: id, role: "operator", content: "outside the brief" }));
    await harness.repository.createMessage({ conversationId: earlier, role: "operator", content: "first" });
    await harness.repository.createMessage({ conversationId: earlier, role: "copilot", content: "a reply is not a turn", outcome: "completed" });
    await harness.repository.createMessage({ conversationId: current, role: "operator", content: "second" });

    await expect(harness.turn(current)).rejects.toMatchObject({ statusCode: 429, code: "usage_limit_exceeded", details: { resource: "onboarding_turns", limit: 2, used: 2 } });
    expect(usage.reserveAnswer).not.toHaveBeenCalled();
    expect(harness.repository.conversations.find((conversation) => conversation.id === current)?.status).toBe("idle");
  });

  it("runs the turn while the cap has room", async () => {
    const usage = usagePolicy({ getOnboardingTurnLimit: vi.fn(async () => 2) });
    const { turn, thread, repository } = setup({ mode: onboarding(), usage });
    const conversationId = await thread();
    await repository.createMessage({ conversationId, role: "operator", content: "first" });
    const events = await turn(conversationId);
    expect(events).toContainEqual({ event: "outcome", data: { status: "completed" } });
  });

  it("sets no cap where the policy names none", async () => {
    const getOnboardingTurnLimit = vi.fn(async () => null);
    const { turn, thread, repository } = setup({ mode: onboarding(), usage: usagePolicy({ getOnboardingTurnLimit }) });
    const conversationId = await thread();
    for (let index = 0; index < 3; index += 1) await repository.createMessage({ conversationId, role: "operator", content: `turn ${index}` });
    const events = await turn(conversationId);
    expect(events).toContainEqual({ event: "outcome", data: { status: "completed" } });
    expect(getOnboardingTurnLimit).toHaveBeenCalledWith({ accountId: "account-1", workspaceId });
  });

  it("never caps a default turn", async () => {
    const getOnboardingTurnLimit = vi.fn(async () => 0);
    const { turn, thread } = setup({ mode: { mode: "default" }, usage: usagePolicy({ getOnboardingTurnLimit }) });
    const events = await turn(await thread());
    expect(events).toContainEqual({ event: "outcome", data: { status: "completed" } });
    expect(getOnboardingTurnLimit).not.toHaveBeenCalled();
  });
});

describe("a turn the usage policy refuses", () => {
  it("frees the conversation, so the operator's next turn is not answered as a conflict", async () => {
    const refusal = Object.assign(new Error("Usage limit exceeded"), { statusCode: 429, code: "usage_limit_exceeded" });
    const reserveAnswer = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValue({ commit: vi.fn(async () => {}), release: vi.fn(async () => {}) });
    const { turn, thread, repository } = setup({ usage: usagePolicy({ reserveAnswer }) });
    const conversationId = await thread();

    await expect(turn(conversationId)).rejects.toMatchObject({ code: "usage_limit_exceeded" });
    expect(repository.conversations.find((conversation) => conversation.id === conversationId)?.status).toBe("idle");
    await expect(turn(conversationId)).resolves.toContainEqual({ event: "outcome", data: { status: "completed" } });
  });
});

class RecordingExporter implements SpanExporter {
  readonly spans: ReadableSpan[] = [];
  export(spans: ReadableSpan[], callback: Parameters<SpanExporter["export"]>[1]): void {
    this.spans.push(...spans);
    callback({ code: 0 });
  }
  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

const traced = (): RecordingExporter => {
  const exporter = new RecordingExporter();
  initializeTracing({ enabled: true, environment: "test", logger: { error: vi.fn(), info: vi.fn() }, otlpEndpoint: "http://localhost:4318/v1/traces", runtimeRole: "api", serviceName: "radioso-api", spanExporter: exporter, version: "test" });
  return exporter;
};

const turnSpan = (exporter: RecordingExporter) => exporter.spans.find((span) => span.name === "copilot.turn");

describe("the turn's span", () => {
  afterEach(async () => {
    await shutdownTracing();
  });

  it("names a turn refused for a running conversation without marking the span failed", async () => {
    const exporter = traced();
    const { turn, thread, repository } = setup();
    const conversationId = await thread();
    await repository.acquireTurn({ id: conversationId, workspaceId, operatorUserId });

    await expect(turn(conversationId)).rejects.toThrow();

    expect(turnSpan(exporter)?.status.code).toBe(SpanStatusCode.UNSET);
    expect(turnSpan(exporter)?.attributes).toHaveProperty("radioso.refusal");
  });

  it("names a turn the usage policy refuses without marking the span failed", async () => {
    const exporter = traced();
    const refusal = Object.assign(new Error("Usage limit exceeded"), { statusCode: 429, code: "usage_limit_exceeded", message: "Usage limit exceeded" });
    const { turn, thread } = setup({ usage: usagePolicy({ reserveAnswer: vi.fn().mockRejectedValue(refusal) }) });

    await expect(turn(await thread())).rejects.toMatchObject({ code: "usage_limit_exceeded" });

    expect(turnSpan(exporter)?.status.code).toBe(SpanStatusCode.UNSET);
  });

  it("still marks a turn that faults", async () => {
    const exporter = traced();
    const { turn, thread } = setup({ mode: new Error("mode store unavailable") });

    await expect(turn(await thread())).rejects.toThrow("mode store unavailable");

    expect(turnSpan(exporter)?.status.code).toBe(SpanStatusCode.ERROR);
  });

  it("frees the conversation and gives the reservation back when its reader stops early", async () => {
    traced();
    const release = vi.fn(async () => {});
    const { stream, thread, repository } = setup({ usage: usagePolicy({ reserveAnswer: vi.fn(async () => ({ commit: vi.fn(async () => {}), release })) }) });
    const conversationId = await thread();

    for await (const event of stream(conversationId)) {
      expect(event.event).toBe("conversation");
      break;
    }

    expect(release).toHaveBeenCalledTimes(1);
    expect(repository.conversations.find((conversation) => conversation.id === conversationId)?.status).toBe("idle");
  });
});
