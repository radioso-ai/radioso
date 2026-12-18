import { describe, expect, it, vi } from "vitest";

import type { AgentRevision } from "../../src/modules/agents/agentRevision.js";
import {
  TEST_EXECUTION_LABEL_CHARS,
  TestExecutionService,
  type TestExecution,
  type TestExecutionAttemptRecord,
  type TestExecutionDefaultRevisionPort,
  type TestExecutionEvent,
  type TestExecutionHistoryItem,
  type TestExecutionRepositoryPort,
  type TestExecutionRunnerResult,
  type TestExecutionSeed,
  type TestExecutionSeedSource,
  type TrustedTestExecutionRunnerPort,
} from "../../src/modules/test-execution/testExecution.js";
import { readSideTurns } from "../../src/modules/test-execution/testExecutionTurns.js";
import { NoopUsageLimitPolicy, type UsageLimitPolicy } from "../../src/shared/domain/usageLimitPolicy.js";

const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003", "00000000-0000-4000-8000-000000000004", "00000000-0000-4000-8000-000000000005", "00000000-0000-4000-8000-000000000006", "00000000-0000-4000-8000-000000000007", "00000000-0000-4000-8000-000000000008", "00000000-0000-4000-8000-000000000009", "00000000-0000-4000-8000-000000000010"];
const workspaceId = "10000000-0000-4000-8000-000000000001";
const agentId = "20000000-0000-4000-8000-000000000001";
const revision = (id: string, enabled = true): AgentRevision => ({
  id,
  snapshot: {
    customInstruction: null, directives: [], routines: [], contextVariableEnablements: [{
      id: "30000000-0000-4000-8000-000000000001", agentId, variableId: "40000000-0000-4000-8000-000000000001",
      source: "pushed", resolverSkillId: null, maxAgeSeconds: null, resolverTimeoutMs: null, surfacing: "always", enabled,
      createdAt: new Date(0), updatedAt: new Date(0),
    }],
  }, sourceDraftGeneration: 1, sourceBasePublishedRevisionId: null, createdAt: new Date(0), publishedAt: null, publishedVersion: null,
});

class MemoryRepository implements TestExecutionRepositoryPort {
  execution: TestExecution | null = null;
  calls: string[] = [];
  completeCalls = 0;
  replay?: TestExecutionRunnerResult;
  failThrows = false;
  byIdempotencyKey = new Map<string, TestExecution>();
  async create(input: Parameters<TestExecutionRepositoryPort["create"]>[0]) {
    const existing = this.byIdempotencyKey.get(input.idempotencyKey);
    if (existing) return existing;
    this.execution = { ...input, state: input.state ?? "running", createdAt: new Date(0), seededTurnCount: input.seededSummary?.turnCount ?? 0 };
    this.byIdempotencyKey.set(input.idempotencyKey, this.execution);
    return this.execution;
  }
  async findByIdempotencyKey(input: Parameters<TestExecutionRepositoryPort["findByIdempotencyKey"]>[0]): Promise<TestExecution | null> {
    return this.byIdempotencyKey.get(input.idempotencyKey) ?? null;
  }
  async find(): Promise<TestExecution | null> { return this.execution; }
  async historyNamesImage(): Promise<boolean | null> {
    return this.execution ? false : null;
  }

  async revisionPhotoSwitches(): Promise<ReadonlyArray<{ visitorImagesEnabled?: boolean }> | null> {
    return this.execution ? this.execution.sides.map((side) => side.revision.snapshot) : null;
  }

  async findAgentId(input: Parameters<TestExecutionRepositoryPort["findAgentId"]>[0]): Promise<string | null> {
    return this.execution && this.execution.id === input.executionId && this.execution.workspaceId === input.workspaceId
      ? this.execution.agentId
      : null;
  }
  recoverExpiredSidesCalls = 0;
  async recoverExpiredSides(input: Parameters<TestExecutionRepositoryPort["recoverExpiredSides"]>[0]): Promise<TestExecution | null> {
    this.recoverExpiredSidesCalls += 1;
    if (!this.execution) return null;
    for (const side of this.execution.sides) {
      if (side.state !== "running" || !this.staleLease || this.staleLease > input.now) continue;
      side.state = "failed"; side.retryable = true;
    }
    this.execution.state = this.execution.sides.every((item) => item.state === "completed") ? "completed"
      : this.execution.sides.some((item) => item.state === "running" || item.state === "ready") ? "running" : "partial";
    return this.execution;
  }
  staleLease: Date | null = null;
  async retainSide(input: Parameters<TestExecutionRepositoryPort["retainSide"]>[0]) {
    const source = this.execution;
    const side = source?.sides.find((candidate) => candidate.id === input.sideId);
    if (!source || !side) return "not_found" as const;
    if (source.mode !== "compare") return "not_comparison" as const;
    if (side.state === "running" || side.state === "failed") return "unsettled" as const;
    this.execution = {
      ...structuredClone(source),
      id: input.retainedExecutionId,
      mode: "single",
      generation: 1,
      state: side.state === "completed" ? "completed" : "running",
      sides: [{ ...structuredClone(side), id: input.retainedSideId, executionId: input.retainedExecutionId, conversationId: input.retainedConversationId }],
    };
    return this.execution;
  }
  async list(_input?: Parameters<TestExecutionRepositoryPort["list"]>[0]): ReturnType<TestExecutionRepositoryPort["list"]> { return { executions: this.execution ? [this.execution] : [], nextCursor: null, hasMore: false }; }
  attempts: TestExecutionAttemptRecord[] = [];
  async listAttempts() { return this.attempts; }
  turnSummaries = new Map<string, { turnCount: number; firstMessage: string | null }>();
  async summarizeTurns(input: Parameters<TestExecutionRepositoryPort["summarizeTurns"]>[0]) {
    this.calls.push(`summarize:${input.executionIds.join(",")}`);
    return new Map([...this.turnSummaries].filter(([id]) => input.executionIds.includes(id)));
  }
  lastLeaseMs: number | null = null;
  claimRefusal: "turn_in_progress" | null = null;
  async claimTurn(input: Parameters<TestExecutionRepositoryPort["claimTurn"]>[0]) {
    this.calls.push(`claim:${input.sideIds.join(",")}`);
    this.lastLeaseMs = input.leaseMs;
    if (this.claimRefusal) return this.claimRefusal;
    if (this.replay) {
      return { claims: input.sideIds.map((sideId) => ({ sideId, attempt: { executionId: input.executionId, sideId, turnId: input.turnId, attemptId: input.attemptId, message: input.message, inputFingerprint: input.inputFingerprint, fence: 1, leaseExpiresAt: input.now, state: "completed" as const }, replay: this.replay })) };
    }
    const claims = input.sideIds.map((sideId) => {
      const side = this.execution!.sides.find((item) => item.id === sideId)!;
      const existing = side.history.find((item) => item.turnId === input.turnId && item.role === "user");
      const userMessageId = existing ? existing.messageId : `user-message:${sideId}:${input.turnId}`;
      if (!existing) (side.history as Array<unknown>).push({ turnId: input.turnId, attemptId: input.attemptId, role: "user", content: input.message, messageId: userMessageId, createdAt: input.now });
      side.state = "running";
      return { sideId, attempt: { executionId: input.executionId, sideId, turnId: input.turnId, attemptId: input.attemptId, message: input.message, inputFingerprint: input.inputFingerprint, fence: 1, leaseExpiresAt: new Date(input.now.getTime() + input.leaseMs), state: "running" as const, ...(userMessageId ? { userMessageId } : {}) } };
    });
    return { claims };
  }
  /** A newer attempt's fence won: the store keeps this attempt's result out and records nothing for it. */
  completeStale = false;
  async complete(input: Parameters<TestExecutionRepositoryPort["complete"]>[0]) {
    this.completeCalls += 1;
    if (this.completeStale) return "stale" as const;
    const side = this.execution!.sides.find((item) => item.id === input.sideId)!;
    side.state = "completed"; side.retryable = false; side.continuation = input.result.continuation;
    (side.history as Array<unknown>).push({ turnId: input.turnId, attemptId: input.attemptId, role: "assistant", content: input.result.answer, messageId: input.result.messageId, createdAt: input.now });
    this.execution!.state = this.execution!.sides.every((item) => item.state === "completed") ? "completed" : "running";
    return this.execution!;
  }
  async fail(input: Parameters<TestExecutionRepositoryPort["fail"]>[0]) {
    if (this.failThrows) throw new Error("persistence unavailable");
    const side = this.execution!.sides.find((item) => item.id === input.sideId)!;
    side.state = "failed"; side.retryable = true; this.execution!.state = "partial";
    return this.execution!;
  }
}

type RunnerInput = Parameters<TrustedTestExecutionRunnerPort["stream"]>[0];

/** A runner that settles its whole turn before returning, streaming no text of its own. */
const settledTurn = (run: (input: RunnerInput) => Promise<TestExecutionRunnerResult>): TrustedTestExecutionRunnerPort["stream"] =>
  async function* (input) { return await run(input); };

const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
};

const drain = async (events: AsyncGenerator<TestExecutionEvent>): Promise<TestExecutionEvent[]> => {
  const drained: TestExecutionEvent[] = [];
  for await (const event of events) drained.push(event);
  return drained;
};

const setup = (
  runner = vi.fn(async (_input: RunnerInput): Promise<TestExecutionRunnerResult> => ({ answer: "answer", messageId: ids[6], continuation: { routine: "next" } })),
  usageLimitPolicy: Pick<UsageLimitPolicy, "reserveAnswer"> = new NoopUsageLimitPolicy(),
  options: { defaultRevision?: TestExecutionDefaultRevisionPort; draftGeneration?: number; logger?: { warn(bindings: Record<string, unknown>, message: string): void }; stream?: TrustedTestExecutionRunnerPort["stream"] } = {},
) => {
  const repository = new MemoryRepository();
  let next = 2;
  const revisions = { findRevision: vi.fn(async ({ revisionId }: { revisionId: string }) => revisionId === ids[0] ? revision(ids[0]) : revision(ids[1])), readDraftGeneration: vi.fn(async () => options.draftGeneration ?? 1) };
  const service = new TestExecutionService({
    revisions,
    ...(options.defaultRevision ? { defaultRevision: options.defaultRevision } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    contextCatalog: { get: vi.fn(async () => ({ id: "40000000-0000-4000-8000-000000000001", workspaceId, name: "account_tier", description: null, valueType: "string" as const, options: null, trustTier: "signed" as const, sensitivity: "normal" as const, defaultSurfacing: "always" as const, createdAt: new Date(0), updatedAt: new Date(0) })) },
    repository, runner: { stream: options.stream ?? settledTurn(runner) }, usageLimitPolicy, createId: () => ids[next++], now: () => new Date(1000),
  });
  return { service, repository, runner, revisions };
};

describe("TestExecutionService", () => {
  it("freezes distinct selected revisions and validated samples before creating independent compare sides", async () => {
    const { service, repository } = setup();
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [{ contextVariableId: "40000000-0000-4000-8000-000000000001", value: "gold" }], expectedDraftGeneration: 1 });
    expect(execution.sides).toHaveLength(2);
    expect(execution.sides.map((side) => side.conversationId)).not.toContain(undefined);
    expect(execution.testValues[0]).toMatchObject({ name: "account_tier", trust: "verified", value: "gold" });
    expect(repository.execution?.mode).toBe("compare");
    expect(execution.seededTurnCount).toBe(0);
  });

  it("persists one isolated assistant-first greeting per selected immutable side", async () => {
    const repository = new MemoryRepository();
    const bootstrap = vi.fn(async ({ candidateRevision }: { candidateRevision: AgentRevision }) => ({
      answer: `Ciao from ${candidateRevision.id}`,
      messageId: `greeting-${candidateRevision.id}`,
    }));
    const service = new TestExecutionService({
      revisions: { findRevision: vi.fn(async ({ revisionId }) => revision(revisionId, false)), readDraftGeneration: vi.fn(async () => 1) },
      contextCatalog: { get: vi.fn() }, repository,
      runner: { bootstrap, stream: vi.fn() }, usageLimitPolicy: new NoopUsageLimitPolicy(), createId: () => ids[2], now: () => new Date(1000),
    });

    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: "account-1", mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [] });

    expect(bootstrap).toHaveBeenCalledTimes(2);
    expect(bootstrap).toHaveBeenNthCalledWith(1, expect.objectContaining({ candidateRevision: expect.objectContaining({ id: ids[0] }) }));
    expect(execution.sides.map((side) => side.history)).toEqual([
      [expect.objectContaining({ role: "assistant", content: `Ciao from ${ids[0]}` })],
      [expect.objectContaining({ role: "assistant", content: `Ciao from ${ids[1]}` })],
    ]);
  });

  it("keeps lazy first send when no runner bootstrap is configured", async () => {
    const { service } = setup();
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

    expect(execution.sides[0]?.history).toEqual([]);
  });

  it("defaults skillEffects to suppressed and threads the frozen policy into every runner turn", async () => {
    const { service, runner } = setup();
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

    expect(execution.skillEffects).toBe("suppressed");

    await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });

    expect(runner.mock.calls.at(-1)?.[0]).toMatchObject({ skillEffects: "suppressed" });
  });

  it("passes the requesting account through to the runner so account-scoped skills (e.g. Slack) can resolve", async () => {
    const { service, runner } = setup();
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: "account-7", mode: "single", revisionIds: [ids[0]], testValues: [], skillEffects: "allowed" });

    await service.message({ workspaceId, agentId, accountId: "account-7", executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });

    expect(runner.mock.calls.at(-1)?.[0]).toMatchObject({ accountId: "account-7" });
  });

  it("hands the operator's browser time zone to every side's runner turn, and to a retry of a failed side", async () => {
    let invocation = 0;
    const runner = vi.fn(async (input: { candidateRevision: AgentRevision }): Promise<TestExecutionRunnerResult> => {
      invocation += 1;
      if (invocation === 2) throw new Error("provider timeout");
      return { answer: input.candidateRevision.id, messageId: ids[6], continuation: null };
    });
    const { service, repository } = setup(runner);
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [] });

    await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "What's on tomorrow?", generation: 1, turnId: ids[6], attemptId: ids[7], userTimeZone: "America/Los_Angeles" });
    const failed = repository.execution!.sides.find((side) => side.state === "failed")!;
    await service.retry({ workspaceId, agentId, accountId: null, executionId: execution.id, sideId: failed.id, generation: 1, turnId: ids[6], attemptId: "70000000-0000-4000-8000-000000000001", userTimeZone: "Europe/Rome" });

    expect(runner.mock.calls.map(([input]) => (input as { userTimeZone?: string }).userTimeZone)).toEqual([
      "America/Los_Angeles",
      "America/Los_Angeles",
      "Europe/Rome",
    ]);
  });

  // #1766: the turn's trace names the operator's message by the id each side's transcript stores.
  it("runs each side's turn under the id its transcript stores the message under, and names it when the side starts", async () => {
    let invocation = 0;
    const runner = vi.fn(async (_input: RunnerInput): Promise<TestExecutionRunnerResult> => {
      invocation += 1;
      if (invocation === 2) throw new Error("provider timeout");
      return { answer: "answer", messageId: ids[8], continuation: null };
    });
    const { service, repository } = setup(runner);
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [] });

    const events = await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "Open on Sunday?", generation: 1, turnId: ids[6], attemptId: ids[7] });
    const storedIds = repository.execution!.sides.map((side) => side.history.find((entry) => entry.role === "user")?.messageId);
    const failed = repository.execution!.sides.find((side) => side.state === "failed")!;
    await service.retry({ workspaceId, agentId, accountId: null, executionId: execution.id, sideId: failed.id, generation: 1, turnId: ids[6], attemptId: "70000000-0000-4000-8000-000000000001" });

    expect(new Set(storedIds).size).toBe(2);
    expect(events.flatMap((event) => event.type === "side_started" ? [[event.sideId, event.userMessageId]] : []))
      .toEqual(repository.execution!.sides.map((side, index) => [side.id, storedIds[index]]));
    expect(runner.mock.calls.slice(0, 2).map(([input]) => input.userMessageId).sort()).toEqual([...storedIds].sort());
    // A retry runs the same stored message again.
    expect(runner.mock.calls[2]?.[0].userMessageId).toBe(failed.history.find((entry) => entry.role === "user")?.messageId);
  });

  // #1763: each side reads the pick against its own transcript; a side that never showed the card runs the words.
  it("hands a card pick to every side's runner turn", async () => {
    const selection = { messageId: ids[8], blockId: "b1", itemKey: "122" };
    const runner = vi.fn(async (_input: RunnerInput): Promise<TestExecutionRunnerResult> => ({ answer: "answer", messageId: ids[8], continuation: null }));
    const { service } = setup(runner);
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [] });

    await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "Phone Two", selection, generation: 1, turnId: ids[6], attemptId: ids[7] });

    expect(runner.mock.calls.map(([input]) => [input.message, input.itemSelection])).toEqual([["Phone Two", selection], ["Phone Two", selection]]);
  });

  it("runs a turn without a time zone when the client sent none", async () => {
    const { service, runner } = setup();
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

    await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });

    expect(runner.mock.calls.at(-1)?.[0]).not.toHaveProperty("userTimeZone", expect.any(String));
  });

  it("claims each attempt with a lease that outlasts a turn carrying a full-length external tool call", async () => {
    const { service, repository } = setup();
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], skillEffects: "allowed" });

    await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });

    // An external call is bounded at up to 90s (EXTERNAL_MCP_TOOL_CALL_TIMEOUT_MS cap) plus a
    // 10s connect, and a turn can chain a few such steps; the lease must cover more than one so
    // a concurrent detail read cannot expire a still-running attempt and let Retry re-fire it.
    expect(repository.lastLeaseMs).toBeGreaterThanOrEqual(200_000);
  });

  it("persists and echoes an explicitly requested skillEffects override", async () => {
    const { service, runner } = setup();
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], skillEffects: "allowed" });

    expect(execution.skillEffects).toBe("allowed");

    await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });

    expect(runner.mock.calls.at(-1)?.[0]).toMatchObject({ skillEffects: "allowed" });
  });

  it("rejects duplicate, disabled, and incompatible supplied samples instead of omitting them", async () => {
    const { service } = setup();
    await expect(service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [{ contextVariableId: "40000000-0000-4000-8000-000000000001", value: "a" }, { contextVariableId: "40000000-0000-4000-8000-000000000001", value: "b" }] })).rejects.toMatchObject({ code: "bad_request" });
    await expect(service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [{ contextVariableId: "40000000-0000-4000-8000-000000000001", value: 3 }] })).rejects.toMatchObject({ code: "bad_request" });
  });

  it("rejects a selected deleted definition without a sample and freezes candidate and supplied JSON values", async () => {
    const sourceRevision = revision(ids[0]);
    const repository = new MemoryRepository();
    const supplied = { plan: "gold" };
    const service = new TestExecutionService({
      revisions: { findRevision: vi.fn(async () => sourceRevision), readDraftGeneration: vi.fn(async () => 1) },
      contextCatalog: { get: vi.fn(async () => null) }, repository,
      runner: { stream: vi.fn() }, usageLimitPolicy: new NoopUsageLimitPolicy(), createId: () => ids[2], now: () => new Date(1000),
    });
    await expect(service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] })).rejects.toMatchObject({ code: "bad_request" });

    const jsonRevision = structuredClone(sourceRevision);
    jsonRevision.snapshot.contextVariableEnablements[0].variableId = "40000000-0000-4000-8000-000000000009";
    const jsonService = new TestExecutionService({
      revisions: { findRevision: vi.fn(async () => jsonRevision), readDraftGeneration: vi.fn(async () => 1) },
      contextCatalog: { get: vi.fn(async () => ({ id: jsonRevision.snapshot.contextVariableEnablements[0].variableId, workspaceId, name: "options", description: null, valueType: "json" as const, options: null, trustTier: "unverified" as const, sensitivity: "normal" as const, defaultSurfacing: "always" as const, createdAt: new Date(0), updatedAt: new Date(0) })) },
      repository, runner: { stream: vi.fn() }, usageLimitPolicy: new NoopUsageLimitPolicy(), createId: () => ids[3], now: () => new Date(1000),
    });
    await expect(jsonService.start({ idempotencyKey: "idem-json-invalid", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [{ contextVariableId: jsonRevision.snapshot.contextVariableEnablements[0].variableId, value: undefined }] })).rejects.toMatchObject({ code: "bad_request" });
    const execution = await jsonService.start({ idempotencyKey: "idem-json-valid", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [{ contextVariableId: jsonRevision.snapshot.contextVariableEnablements[0].variableId, value: supplied }] });
    supplied.plan = "draft changed";
    jsonRevision.snapshot.contextVariableEnablements[0].enabled = false;
    expect(execution.testValues[0]?.value).toEqual({ plan: "gold" });
    expect(Object.isFrozen(execution.testValues[0]?.value)).toBe(true);
    expect(execution.sides[0]?.revision.snapshot.contextVariableEnablements[0]?.enabled).toBe(true);
  });

  it("passes persisted side continuation into the next safe-test turn only after the claim is durable", async () => {
    const runner = vi.fn(async (input: { continuation: unknown }): Promise<TestExecutionRunnerResult> => ({ answer: "answer", messageId: ids[6], continuation: input.continuation ? { routine: "later" } : { routine: "next" } }));
    const { service, repository } = setup(runner);
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
    await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });
    repository.execution!.state = "completed";
    await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "second", generation: 1, turnId: "50000000-0000-4000-8000-000000000001", attemptId: "60000000-0000-4000-8000-000000000001" });
    expect(runner).toHaveBeenCalledTimes(2);
    expect(runner.mock.calls.at(-1)?.[0].continuation).toEqual({ routine: "next" });
    expect(repository.calls).toEqual(expect.arrayContaining([expect.stringMatching(/^claim:/)]));
  });

  it("forks one settled comparison side into a single private execution without replaying the other version", async () => {
    const runner = vi.fn(async (input: { continuation: unknown }): Promise<TestExecutionRunnerResult> => ({
      answer: "answer", messageId: ids[6], continuation: input.continuation ? { routine: "later" } : { routine: "next" },
    }));
    const { service, repository } = setup(runner);
    const comparison = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [] });
    await service.message({ workspaceId, agentId, accountId: null, executionId: comparison.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });
    const retained = await service.retainSide({ workspaceId, agentId, accountId: null, executionId: comparison.id, sideId: comparison.sides[1].id });

    expect(retained).toMatchObject({ mode: "single", testValues: comparison.testValues });
    expect(retained.sides).toHaveLength(1);
    expect(retained.sides[0]).toMatchObject({ revision: { id: ids[1] }, continuation: { routine: "next" } });
    expect(retained.sides[0]?.conversationId).not.toBe(comparison.sides[1]?.conversationId);
    expect(retained.sides[0]?.history).toEqual(comparison.sides[1]?.history);

    await service.message({ workspaceId, agentId, accountId: null, executionId: retained.id, message: "follow-up", generation: 1, turnId: "50000000-0000-4000-8000-000000000001", attemptId: "60000000-0000-4000-8000-000000000001" });
    expect(runner).toHaveBeenCalledTimes(3);
    expect(runner.mock.calls.at(-1)?.[0]).toMatchObject({ candidateRevision: { id: ids[1] }, continuation: { routine: "next" } });
    expect(repository.calls.at(-1)).toBe(`claim:${retained.sides[0].id}`);
  });

  it("retains the successful comparison side and emits retry output for only the failed side", async () => {
    let invocation = 0;
    const runner = vi.fn(async (input: { candidateRevision: AgentRevision }): Promise<TestExecutionRunnerResult> => {
      invocation += 1;
      if (invocation === 2) throw new Error("provider timeout");
      return { answer: input.candidateRevision.id, messageId: ids[6], continuation: null };
    });
    const { service, repository } = setup(runner);
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [] });
    const initial = await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "test", generation: 1, turnId: ids[6], attemptId: ids[7] });
    expect(initial.some((event) => event.type === "execution_partial")).toBe(true);
    const successful = repository.execution!.sides.find((side) => side.state === "completed")!;
    const failed = repository.execution!.sides.find((side) => side.state === "failed")!;
    const retry = await service.retry({ workspaceId, agentId, accountId: null, executionId: execution.id, sideId: failed.id, generation: 1, turnId: ids[6], attemptId: "70000000-0000-4000-8000-000000000001" });
    expect(retry.filter((event) => event.type === "message_delta")).toHaveLength(1);
    expect(successful.state).toBe("completed");
  });

  it("delivery-replays a persisted result without provider work or a second completion", async () => {
    const commit = vi.fn(async () => undefined);
    const reserveAnswer = vi.fn(async () => ({ commit, release: vi.fn(async () => undefined) }));
    const { service, repository, runner } = setup(undefined, { reserveAnswer });
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
    await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });
    repository.replay = { answer: "cached", messageId: ids[6], continuation: null };
    const replay = await service.retry({ workspaceId, agentId, accountId: null, executionId: execution.id, sideId: execution.sides[0].id, generation: 1, turnId: ids[6], attemptId: "70000000-0000-4000-8000-000000000001" });
    // A reconnect re-delivers the stored answer whole, exactly once.
    expect(replay.filter((event) => event.type === "message_delta")).toEqual([expect.objectContaining({ delta: "cached" })]);
    expect(replay.find((event) => event.type === "side_completed")).toMatchObject({ answer: "cached" });
    expect(runner).toHaveBeenCalledTimes(1);
    expect(repository.completeCalls).toBe(1);
    expect(reserveAnswer).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
  });

  it("reserves and commits once for each actual comparison-side provider attempt with request attribution", async () => {
    const commit = vi.fn(async () => undefined);
    const reserveAnswer = vi.fn(async () => ({ commit, release: vi.fn(async () => undefined) }));
    const { service, runner } = setup(undefined, { reserveAnswer });
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: "account-1", mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [] });

    await service.message({ workspaceId, agentId, accountId: "account-1", executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });

    expect(runner).toHaveBeenCalledTimes(2);
    expect(reserveAnswer).toHaveBeenCalledTimes(2);
    expect(reserveAnswer).toHaveBeenNthCalledWith(1, { accountId: "account-1", workspaceId, surface: "test_execution", usage: "test_run" });
    expect(reserveAnswer).toHaveBeenNthCalledWith(2, { accountId: "account-1", workspaceId, surface: "test_execution", usage: "test_run" });
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it("charges an onboarding turn and its retry as onboarding, never as a test run", async () => {
    const reserveAnswer = vi.fn(async () => ({ commit: vi.fn(async () => undefined), release: vi.fn(async () => undefined) }));
    let attempts = 0;
    const runner = vi.fn(async (): Promise<TestExecutionRunnerResult> => {
      attempts += 1;
      if (attempts === 1) throw new Error("provider unavailable");
      return { answer: "answer", messageId: ids[6], continuation: null };
    });
    const { service } = setup(runner, { reserveAnswer });
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: "account-1", mode: "single", revisionIds: [ids[0]], testValues: [] });
    const turn = { workspaceId, agentId, accountId: "account-1", executionId: execution.id, generation: 1, turnId: ids[6], answerUsage: "onboarding" as const };

    await service.send({ ...turn, message: "first", attemptId: ids[7] });
    await service.retry({ ...turn, sideId: execution.sides[0].id, attemptId: "70000000-0000-4000-8000-000000000001" });

    expect(reserveAnswer).toHaveBeenCalledTimes(2);
    expect(reserveAnswer).toHaveBeenNthCalledWith(1, { accountId: "account-1", workspaceId, surface: "test_execution", usage: "onboarding" });
    expect(reserveAnswer).toHaveBeenNthCalledWith(2, { accountId: "account-1", workspaceId, surface: "test_execution", usage: "onboarding" });
  });

  it("refuses a quota-exhausted side before dispatching its runner and preserves the quota error code", async () => {
    const runner = vi.fn(async (): Promise<TestExecutionRunnerResult> => ({ answer: "answer", messageId: ids[6], continuation: null }));
    const reserveAnswer = vi.fn(async () => { throw Object.assign(new Error("Usage limit exceeded"), { code: "usage_limit_exceeded", statusCode: 429 }); });
    const { service } = setup(runner, { reserveAnswer });
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: "account-1", mode: "single", revisionIds: [ids[0]], testValues: [] });

    const events = await service.message({ workspaceId, agentId, accountId: "account-1", executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });

    expect(runner).not.toHaveBeenCalled();
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "side_failed", code: "usage_limit_exceeded", retryable: true })]));
  });

  it("commits a reservation when a dispatched provider attempt fails", async () => {
    const commit = vi.fn(async () => undefined);
    const reserveAnswer = vi.fn(async () => ({ commit, release: vi.fn(async () => undefined) }));
    const runner = vi.fn(async (): Promise<TestExecutionRunnerResult> => { throw new Error("provider unavailable"); });
    const { service } = setup(runner, { reserveAnswer });
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: "account-1", mode: "single", revisionIds: [ids[0]], testValues: [] });

    await service.message({ workspaceId, agentId, accountId: "account-1", executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });

    expect(commit).toHaveBeenCalledOnce();
  });

  // #1362: a runner failure used to be recorded as `runner_failed` with nothing in the logs.
  it("logs a runner failure's error name and code with its IDs, never its message text", async () => {
    const warn = vi.fn();
    const runner = vi.fn(async (): Promise<TestExecutionRunnerResult> => {
      throw Object.assign(new Error("visitor wrote: call me at guest@example.com"), { name: "PinnedRevisionRoutineNotFoundError", code: "pinned_revision_routine_not_found" });
    });
    const { service } = setup(runner, new NoopUsageLimitPolicy(), { logger: { warn } });
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

    await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "guest@example.com", generation: 1, turnId: ids[6], attemptId: ids[7] });

    expect(warn).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId,
      agentId,
      executionId: execution.id,
      sideId: execution.sides[0].id,
      turnId: ids[6],
      attemptId: ids[7],
      failureCode: "runner_failed",
      errorType: "PinnedRevisionRoutineNotFoundError",
      errorCode: "pinned_revision_routine_not_found",
    }), expect.any(String));
    expect(JSON.stringify(warn.mock.calls)).not.toContain("guest@example.com");
  });

  it("refuses a message while another turn is still running with a typed conflict", async () => {
    const { service, repository } = setup();
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
    repository.claimRefusal = "turn_in_progress";

    await expect(service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "next", generation: 1, turnId: ids[6], attemptId: ids[7] }))
      .rejects.toMatchObject({ statusCode: 409, code: "test_turn_in_progress" });
  });

  it("yields a fast side before a slow comparison side settles", async () => {
    let resolveSlow!: (result: TestExecutionRunnerResult) => void;
    const slow = new Promise<TestExecutionRunnerResult>((resolve) => { resolveSlow = resolve; });
    let calls = 0;
    const runner = vi.fn(async (): Promise<TestExecutionRunnerResult> => {
      calls += 1;
      return calls === 1 ? { answer: "fast", messageId: ids[6], continuation: null } : slow;
    });
    const { service } = setup(runner);
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [] });
    const stream = service.streamMessage({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "test", generation: 1, turnId: ids[6], attemptId: ids[7] });
    expect((await stream.next()).value).toMatchObject({ type: "side_started" });
    expect((await stream.next()).value).toMatchObject({ type: "side_started" });
    expect((await stream.next()).value).toMatchObject({ type: "message_delta", delta: "fast" });
    resolveSlow({ answer: "slow", messageId: ids[7], continuation: null });
  });

  describe("streaming the answer", () => {
    const send = (service: TestExecutionService, executionId: string, signal?: AbortSignal) =>
      service.streamMessage({ workspaceId, agentId, accountId: null, executionId, message: "How long do refunds take?", generation: 1, turnId: ids[6], attemptId: ids[7], ...(signal ? { signal } : {}) });

    it("forwards each answer delta while the runner is still generating, then completes without resending the text", async () => {
      const finish = deferred();
      const stream = vi.fn(async function* (_input: RunnerInput) {
        yield "Refunds take ";
        yield "five days.";
        await finish.promise;
        return { answer: "Refunds take five days.", messageId: ids[8], continuation: { routine: "next" } };
      });
      const { service, repository } = setup(undefined, undefined, { stream });
      const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
      const abort = new AbortController();
      const events = send(service, execution.id, abort.signal);

      expect((await events.next()).value).toMatchObject({ type: "side_started" });
      expect((await events.next()).value).toMatchObject({ type: "message_delta", sideId: execution.sides[0].id, delta: "Refunds take " });
      expect((await events.next()).value).toMatchObject({ type: "message_delta", delta: "five days." });
      // The turn is still generating: nothing is stored yet.
      expect(repository.completeCalls).toBe(0);
      expect(stream.mock.calls[0]?.[0].signal).toBe(abort.signal);

      finish.resolve();
      const rest = await drain(events);
      expect(rest.map((event) => event.type)).toEqual(["side_completed", "execution_completed"]);
      expect(rest[0]).toMatchObject({ messageId: ids[8], answer: "Refunds take five days." });
      expect(repository.execution?.sides[0]?.history.at(-1)).toMatchObject({ role: "assistant", content: "Refunds take five days." });
    });

    it("carries the turn's reply blocks on its completion, and none when it presents none", async () => {
      const block = { type: "item_list" as const, id: "b1", layout: "carousel" as const, selection: "none" as const, caption: "Flats", items: [{ key: "/0", title: "Loft", actions: [] }] };
      const results = [
        { answer: "One loft fits.", messageId: ids[8], continuation: null, blocks: [block] },
        { answer: "Nothing else fits.", messageId: ids[8], continuation: null },
      ];
      let call = 0;
      const stream = async function* (_input: RunnerInput) {
        return results[call++];
      };
      const { service, repository } = setup(undefined, undefined, { stream });
      const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

      const first = await drain(send(service, execution.id));
      expect(first.find((event) => event.type === "side_completed")).toMatchObject({ answer: "One loft fits.", blocks: [block] });

      repository.execution!.state = "completed";
      const second = await drain(service.streamMessage({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "Any more?", generation: 1, turnId: ids[9], attemptId: "70000000-0000-4000-8000-000000000001" }));
      expect(second.find((event) => event.type === "side_completed")).not.toHaveProperty("blocks");
    });

    it("carries the sources a turn's answer cites on its completion and into the store, and none when it cites none (#1816)", async () => {
      const citations = [{ documentId: "doc-hours", chunkId: "chunk-hours", title: "Opening hours", sourceUrl: "https://studio.example/hours" }];
      const answerSegments = [{ text: "The studio is open nine to five on weekdays.", citationIndices: [0] }];
      const results: TestExecutionRunnerResult[] = [
        { answer: "The studio is open nine to five on weekdays.", messageId: ids[8], continuation: null, citations, answerSegments },
        { answer: "Anything else?", messageId: ids[8], continuation: null },
      ];
      let call = 0;
      const stream = async function* (_input: RunnerInput) {
        return results[call++];
      };
      const { service, repository } = setup(undefined, undefined, { stream });
      const stored: TestExecutionRunnerResult[] = [];
      const complete = repository.complete.bind(repository);
      repository.complete = async (input) => {
        stored.push(input.result);
        return complete(input);
      };
      const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

      const first = await drain(send(service, execution.id));
      expect(first.find((event) => event.type === "side_completed")).toMatchObject({ citations, answerSegments });
      expect(stored[0]).toMatchObject({ citations, answerSegments });

      repository.execution!.state = "completed";
      const second = await drain(service.streamMessage({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "Thanks", generation: 1, turnId: ids[9], attemptId: "70000000-0000-4000-8000-000000000001" }));
      const uncited = second.find((event) => event.type === "side_completed");
      expect(uncited).not.toHaveProperty("citations");
      expect(uncited).not.toHaveProperty("answerSegments");
    });

    it("sends only what the stored answer adds past the streamed text, and nothing when it diverges", async () => {
      const answers = ["Refunds take five days.", "Refunds take five days."];
      const streamed = [["Refunds take five days"], ["  Refunds take [[1]] five days.\n"]];
      let call = 0;
      const stream = async function* (_input: RunnerInput) {
        const index = call++;
        for (const delta of streamed[index]) yield delta;
        return { answer: answers[index], messageId: ids[8], continuation: null };
      };
      const { service, repository } = setup(undefined, undefined, { stream });
      const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

      const extended = await drain(send(service, execution.id));
      expect(extended.filter((event) => event.type === "message_delta").map((event) => event.type === "message_delta" && event.delta))
        .toEqual(["Refunds take five days", "."]);

      repository.execution!.state = "completed";
      const diverged = await drain(service.streamMessage({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "And exchanges?", generation: 1, turnId: ids[9], attemptId: "70000000-0000-4000-8000-000000000001" }));
      expect(diverged.filter((event) => event.type === "message_delta").map((event) => event.type === "message_delta" && event.delta))
        .toEqual(["  Refunds take [[1]] five days.\n"]);
      // The stored answer stays the authority the client settles on.
      expect(diverged.find((event) => event.type === "side_completed")).toMatchObject({ answer: "Refunds take five days." });
    });

    it("interleaves both comparison sides' deltas as each arrives and settles each side on its own", async () => {
      const gates = { left: [deferred(), deferred()], right: [deferred(), deferred()] };
      const stream = async function* (input: RunnerInput) {
        const label = input.candidateRevision.id === ids[0] ? "left" : "right";
        const [first, second] = gates[label];
        await first.promise;
        yield `${label} 1 `;
        await second.promise;
        yield `${label} 2`;
        return { answer: `${label} 1 ${label} 2`, messageId: input.candidateRevision.id === ids[0] ? ids[8] : ids[9], continuation: null };
      };
      const { service } = setup(undefined, undefined, { stream });
      const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [] });
      const [left, right] = execution.sides;
      const events = send(service, execution.id);
      const next = async () => (await events.next()).value as TestExecutionEvent;

      expect([await next(), await next()]).toEqual([
        expect.objectContaining({ type: "side_started", sideId: left.id }),
        expect.objectContaining({ type: "side_started", sideId: right.id }),
      ]);
      gates.right[0].resolve();
      expect(await next()).toMatchObject({ type: "message_delta", sideId: right.id, delta: "right 1 " });
      gates.left[0].resolve();
      expect(await next()).toMatchObject({ type: "message_delta", sideId: left.id, delta: "left 1 " });
      gates.right[1].resolve();
      expect(await next()).toMatchObject({ type: "message_delta", sideId: right.id, delta: "right 2" });
      // The faster side settles while the other is still generating.
      expect(await next()).toMatchObject({ type: "side_completed", sideId: right.id, answer: "right 1 right 2" });
      gates.left[1].resolve();
      expect((await drain(events)).map((event) => [event.type, "sideId" in event ? event.sideId : null])).toEqual([
        ["message_delta", left.id],
        ["side_completed", left.id],
        ["execution_completed", null],
      ]);
    });

    it("fails a side that breaks after partial deltas, without completing it, and still charges the dispatched attempt", async () => {
      const commit = vi.fn(async () => undefined);
      const reserveAnswer = vi.fn(async () => ({ commit, release: vi.fn(async () => undefined) }));
      const stream = async function* (_input: RunnerInput): AsyncGenerator<string, TestExecutionRunnerResult> {
        yield "Refunds take";
        throw new Error("provider dropped the stream");
      };
      const { service, repository } = setup(undefined, { reserveAnswer }, { stream });
      const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

      const events = await drain(send(service, execution.id));

      expect(events.map((event) => event.type)).toEqual(["side_started", "message_delta", "side_failed", "execution_partial"]);
      expect(events[2]).toMatchObject({ code: "runner_failed", retryable: true });
      expect(repository.completeCalls).toBe(0);
      expect(repository.execution?.sides[0]?.state).toBe("failed");
      expect(commit).toHaveBeenCalledOnce();
    });

    it("reports a streamed turn whose attempt went stale as a stale failure, not a completion", async () => {
      const commit = vi.fn(async () => undefined);
      const reserveAnswer = vi.fn(async () => ({ commit, release: vi.fn(async () => undefined) }));
      const stream = async function* (_input: RunnerInput) {
        yield "Refunds take five days.";
        return { answer: "Refunds take five days.", messageId: ids[8], continuation: null };
      };
      const { service, repository } = setup(undefined, { reserveAnswer }, { stream });
      repository.completeStale = true;
      const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

      const events = await drain(send(service, execution.id));

      expect(events.filter((event) => event.type === "side_completed")).toEqual([]);
      expect(events.find((event) => event.type === "side_failed")).toMatchObject({ code: "stale_attempt", retryable: false });
      expect(repository.completeCalls).toBe(1);
      expect(commit).toHaveBeenCalledOnce();
    });

    it("stores a side's result even after the reader stops consuming the stream", async () => {
      const finish = deferred();
      const stream = async function* (_input: RunnerInput) {
        yield "Refunds take five days.";
        await finish.promise;
        return { answer: "Refunds take five days.", messageId: ids[8], continuation: null };
      };
      const { service, repository } = setup(undefined, undefined, { stream });
      const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
      const events = send(service, execution.id);
      await events.next();
      await events.next();

      await events.return(undefined);
      finish.resolve();

      await vi.waitFor(() => expect(repository.completeCalls).toBe(1));
      expect(repository.execution?.sides[0]?.state).toBe("completed");
    });

    // The production disconnect path: the route aborts the turn's signal once the post-disconnect
    // ceiling passes, then abandons its pending pull with `iterator.return()`.
    it("fails and still charges a side whose turn is aborted after it streamed part of its answer", async () => {
      const commit = vi.fn(async () => undefined);
      const reserveAnswer = vi.fn(async () => ({ commit, release: vi.fn(async () => undefined) }));
      // Fails only when the signal it received aborts: without one it waits forever, so a broken
      // propagation hangs this test rather than failing the side some other way.
      const rejectOnAbort = (signal: AbortSignal | undefined) => new Promise<never>((_, reject) => {
        // The route aborts without a reason, so this is the platform's AbortError, as the real runner throws.
        signal?.addEventListener("abort", () => reject(signal.reason instanceof Error ? signal.reason : new Error("aborted")), { once: true });
      });
      let receivedSignal: AbortSignal | undefined;
      const stream = async function* (input: RunnerInput) {
        receivedSignal = input.signal;
        yield "Refunds take ";
        yield "five days";
        return await rejectOnAbort(input.signal);
      };
      const { service, repository } = setup(undefined, { reserveAnswer }, { stream });
      const fail = vi.spyOn(repository, "fail");
      const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
      const disconnectAbort = new AbortController();
      const events = send(service, execution.id, disconnectAbort.signal);
      expect((await events.next()).value).toMatchObject({ type: "side_started" });
      expect((await events.next()).value).toMatchObject({ type: "message_delta", delta: "Refunds take " });
      expect((await events.next()).value).toMatchObject({ type: "message_delta", delta: "five days" });
      expect(receivedSignal).toBe(disconnectAbort.signal);

      let pullSettled = false;
      const pendingPull = events.next();
      void pendingPull.then(() => { pullSettled = true; });
      await new Promise((resolve) => setTimeout(resolve, 0));
      // Still generating until the route aborts: nothing failed, stored, or charged yet.
      expect(pullSettled).toBe(false);
      expect(fail).not.toHaveBeenCalled();
      expect(commit).not.toHaveBeenCalled();

      disconnectAbort.abort();
      const abandoned = events.return(undefined);

      expect((await pendingPull).value).toMatchObject({ type: "side_failed", code: "runner_failed", retryable: true });
      await expect(abandoned).resolves.toEqual({ done: true, value: undefined });
      expect(fail).toHaveBeenCalledOnce();
      expect(fail).toHaveBeenCalledWith(expect.objectContaining({ sideId: execution.sides[0].id, turnId: ids[6], attemptId: ids[7], fence: 1, code: "runner_failed" }));
      expect(repository.completeCalls).toBe(0);
      expect(repository.execution?.sides[0]).toMatchObject({ state: "failed", retryable: true });
      expect(reserveAnswer).toHaveBeenCalledOnce();
      expect(commit).toHaveBeenCalledOnce();
    });
  });

  it("turns a side persistence rejection into a bounded failed transport event", async () => {
    const runner = vi.fn(async (): Promise<TestExecutionRunnerResult> => { throw new Error("provider unavailable"); });
    const { service, repository } = setup(runner);
    repository.failThrows = true;
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
    const events = await service.message({ workspaceId, agentId, accountId: null, executionId: execution.id, message: "first", generation: 1, turnId: ids[6], attemptId: ids[7] });
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "side_failed", code: "persistence_failed", retryable: false })]));
  });

  it("self-heals a side stuck running past its lease on a plain detail read, without requiring a client-driven retry", async () => {
    const { service, repository } = setup();
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
    repository.execution!.sides[0].state = "running";
    repository.execution!.state = "running";
    repository.staleLease = new Date(500);

    const detail = await service.detail({ workspaceId, agentId, executionId: execution.id });

    expect(repository.recoverExpiredSidesCalls).toBe(1);
    expect(detail.execution.sides[0]?.state).toBe("failed");
    expect(detail.execution.sides[0]?.retryable).toBe(true);
  });

  it("does not attempt lease recovery on a read once the execution has already settled", async () => {
    const { service, repository } = setup();
    const execution = await service.start({ idempotencyKey: "idem-test", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
    repository.execution!.sides[0].state = "completed";
    repository.execution!.state = "completed";

    await service.detail({ workspaceId, agentId, executionId: execution.id });

    expect(repository.recoverExpiredSidesCalls).toBe(0);
  });

  describe("seeded from a conversation", () => {
    const seedConversationId = "70000000-0000-4000-8000-000000000001";
    const seed = (messages: TestExecutionSeed["messages"], continuation: unknown = null): TestExecutionSeed => ({ messages, continuation });
    const thread: TestExecutionSeed["messages"] = [
      { role: "assistant", content: "Welcome", messageId: "m-0", createdAt: new Date(10) },
      { role: "user", content: "hello", messageId: "m-1", createdAt: new Date(20) },
      { role: "assistant", content: "hi there", messageId: "m-2", createdAt: new Date(30) },
      { role: "user", content: "another", messageId: "m-3", createdAt: new Date(40) },
    ];
    const seededSetup = (loadSeed: TestExecutionSeedSource["loadSeed"], bootstrap?: TrustedTestExecutionRunnerPort["bootstrap"]) => {
      const repository = new MemoryRepository();
      const audit = vi.fn(async () => {});
      let next = 1;
      const service = new TestExecutionService({
        revisions: { findRevision: vi.fn(async ({ revisionId }) => revision(revisionId, false)), readDraftGeneration: vi.fn(async () => 1) },
        contextCatalog: { get: vi.fn() }, repository,
        runner: { stream: vi.fn(), ...(bootstrap ? { bootstrap } : {}) }, seedSource: { loadSeed },
        audit: { record: audit }, usageLimitPolicy: new NoopUsageLimitPolicy(), createId: () => `80000000-0000-4000-8000-${String(next++).padStart(12, "0")}`, now: () => new Date(1000),
      });
      return { service, repository, audit };
    };

    it("populates the single side's history and continuation from the source and keeps its own fresh conversation id", async () => {
      const continuation = { version: 1, routineState: { routineId: "booking", path: ["start"], variables: {}, status: "active" }, pendingClarification: null, directiveState: null };
      const loadSeed = vi.fn(async () => seed(thread, continuation));
      const { service } = seededSetup(loadSeed);

      const execution = await service.start({ idempotencyKey: "idem-seed", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], seedConversationId });

      expect(loadSeed).toHaveBeenCalledWith({ workspaceId, agentId, conversationId: seedConversationId });
      const side = execution.sides[0];
      expect(side.conversationId).not.toBe(seedConversationId);
      expect(side.continuation).toEqual(continuation);
      expect(side.history.map(({ role, content, messageId, createdAt }) => ({ role, content, messageId, createdAt }))).toEqual(thread);
    });

    it("keeps the sources a copied reply cites on its history entry, and none on one that cites none (#1816)", async () => {
      const citations = [{ documentId: "doc-hours", chunkId: "chunk-hours", title: "Opening hours" }];
      const answerSegments = [{ text: "Nine to five.", citationIndices: [0] }];
      const { service } = seededSetup(async () => seed([
        { role: "user", content: "When is the studio open?", messageId: "m-1", createdAt: new Date(10) },
        { role: "assistant", content: "Nine to five.", messageId: "m-2", createdAt: new Date(20), citations, answerSegments },
        { role: "assistant", content: "Anything else?", messageId: "m-3", createdAt: new Date(30), citations: [] },
      ]));

      const execution = await service.start({ idempotencyKey: "idem-seed", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], seedConversationId });

      const [question, cited, uncited] = execution.sides[0].history;
      expect(question).not.toHaveProperty("citations");
      expect(cited).toMatchObject({ citations, answerSegments });
      expect(uncited).not.toHaveProperty("citations");
    });

    it("records what the seed copied in, so history can count and label the test without its transcript", async () => {
      const { service, repository } = seededSetup(async () => seed(thread));
      const create = vi.spyOn(repository, "create");

      const execution = await service.start({ idempotencyKey: "idem-seed", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], seedConversationId });

      expect(create).toHaveBeenCalledWith(expect.objectContaining({ seededSummary: { turnCount: 2, firstMessage: "hello" } }));
      // The copy notice reads this straight off the execution, not by re-deriving it from history.
      expect(execution.seededTurnCount).toBe(2);
    });

    it("labels a copied test by its first user message with text, kept only as long as a label needs", async () => {
      const { service, repository } = seededSetup(async () => seed([
        { role: "user", content: "", messageId: "m-attachment", createdAt: new Date(10) },
        { role: "assistant", content: "I see a photo", messageId: "m-reply", createdAt: new Date(20) },
        { role: "user", content: "w".repeat(5_000), messageId: "m-long", createdAt: new Date(30) },
      ]));
      const create = vi.spyOn(repository, "create");

      await service.start({ idempotencyKey: "idem-seed", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], seedConversationId });

      expect(create).toHaveBeenCalledWith(expect.objectContaining({ seededSummary: { turnCount: 2, firstMessage: "w".repeat(1_000) } }));
    });

    it("keeps a copied label longer than the label limit even when an emoji straddles the cut", async () => {
      const opening = `${"a".repeat(TEST_EXECUTION_LABEL_CHARS)}😀 and more`;
      const { service, repository } = seededSetup(async () => seed([{ role: "user", content: opening, messageId: "m-1", createdAt: new Date(10) }]));
      const create = vi.spyOn(repository, "create");

      await service.start({ idempotencyKey: "idem-seed", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], seedConversationId });

      // Kept whole well past the label, so the list still sees it is longer and marks it clipped.
      const stored = create.mock.calls[0][0].seededSummary?.firstMessage;
      expect(stored).toBe(opening);
      expect(stored!.length).toBeGreaterThan(TEST_EXECUTION_LABEL_CHARS);
    });

    it("groups a seeded user message with the assistant reply that follows it under one turn", async () => {
      const { service } = seededSetup(async () => seed(thread));

      const execution = await service.start({ idempotencyKey: "idem-seed", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], seedConversationId });

      const history = execution.sides[0].history;
      expect(history.every((entry) => entry.turnId && entry.attemptId)).toBe(true);
      expect(history[1].turnId).toBe(history[2].turnId);
      expect(history[1].attemptId).toBe(history[2].attemptId);
      expect(new Set(history.map((entry) => entry.turnId)).size).toBe(3);
    });

    it("never injects a greeting into a seeded execution, even when the runner bootstraps", async () => {
      const bootstrap = vi.fn(async () => ({ answer: "Ciao", messageId: "greeting" }));
      const { service } = seededSetup(async () => seed([]), bootstrap);

      const execution = await service.start({ idempotencyKey: "idem-seed", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], seedConversationId });

      expect(bootstrap).not.toHaveBeenCalled();
      expect(execution.sides[0].history).toEqual([]);
      expect(execution.sides[0].continuation).toBeNull();
    });

    it("rejects seeding a comparison before touching the source", async () => {
      const loadSeed = vi.fn(async () => seed(thread));
      const { service } = seededSetup(loadSeed);

      await expect(service.start({ idempotencyKey: "idem-seed", workspaceId, agentId, accountId: null, mode: "compare", revisionIds: [ids[0], ids[1]], testValues: [], seedConversationId }))
        .rejects.toMatchObject({ statusCode: 400 });
      expect(loadSeed).not.toHaveBeenCalled();
    });

    it("answers 404 when the seed source does not own the conversation", async () => {
      const { service, repository } = seededSetup(async () => null);

      await expect(service.start({ idempotencyKey: "idem-seed", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], seedConversationId }))
        .rejects.toMatchObject({ statusCode: 404 });
      expect(repository.execution).toBeNull();
    });

    it("records the seed conversation on the start audit event", async () => {
      const { service, audit } = seededSetup(async () => seed(thread));

      await service.start({ idempotencyKey: "idem-seed", workspaceId, agentId, accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [], seedConversationId });

      expect(audit).toHaveBeenCalledWith(expect.objectContaining({ eventType: "agent.test_execution.started", metadata: expect.objectContaining({ seedConversationId, seededMessageCount: 4 }) }));
    });
  });
});

describe("test execution turns", () => {
  const entry = (overrides: Partial<TestExecution["sides"][number]["history"][number]>) => ({
    turnId: "turn-1", attemptId: "attempt-1", role: "user" as const, content: "Can I book a demo?", createdAt: new Date(1_000), ...overrides,
  });
  const attempt = (overrides: Partial<TestExecutionAttemptRecord>): TestExecutionAttemptRecord => ({
    executionId: "execution-1", sideId: "side-1", turnId: "turn-1", attemptId: "attempt-1", fence: 1, state: "completed", failureCode: null,
    leaseExpiresAt: new Date(0), createdAt: new Date(0), updatedAt: new Date(0), ...overrides,
  });

  it("pairs each user message with its answer and keeps a greeting as a turn with no user message", () => {
    const turns = readSideTurns({ id: "side-1", history: [
      entry({ turnId: "greeting", role: "assistant", content: "Hi!", messageId: "bootstrap:1", createdAt: new Date(500) }),
      entry({}),
      entry({ role: "assistant", content: "Sure, here is how.", messageId: "message-1", turnTrace: { version: 1 }, createdAt: new Date(2_000) }),
    ] }, [attempt({})]);

    expect(turns).toEqual([
      { turnId: "greeting", userMessage: null, answer: { messageId: "bootstrap:1", content: "Hi!" }, state: "completed", failureCode: null, createdAt: new Date(500), turnTrace: undefined },
      { turnId: "turn-1", userMessage: "Can I book a demo?", answer: { messageId: "message-1", content: "Sure, here is how." }, state: "completed", failureCode: null, createdAt: new Date(1_000), turnTrace: { version: 1 } },
    ]);
  });

  it("takes an unanswered turn's state and failure code from its highest-fenced attempt on the same side", () => {
    const turns = readSideTurns({ id: "side-1", history: [entry({ turnId: "failed" }), entry({ turnId: "running" }), entry({ turnId: "seeded" })] }, [
      attempt({ turnId: "failed", fence: 2, state: "failed", failureCode: "runner_failed" }),
      attempt({ turnId: "failed", fence: 1, state: "failed", failureCode: "lease_expired" }),
      attempt({ turnId: "running", state: "running" }),
      attempt({ turnId: "seeded", sideId: "side-2", state: "failed", failureCode: "runner_failed" }),
    ]);

    expect(turns.map(({ turnId, answer, state, failureCode }) => ({ turnId, answer, state, failureCode }))).toEqual([
      { turnId: "failed", answer: null, state: "failed", failureCode: "runner_failed" },
      { turnId: "running", answer: null, state: "running", failureCode: null },
      { turnId: "seeded", answer: null, state: "unanswered", failureCode: null },
    ]);
  });
});

describe("TestExecutionService turn reads", () => {
  const scope = { workspaceId, agentId };

  it("reads an execution as turns per side, without its continuation, conversation, or frozen inputs", async () => {
    const { service, repository } = setup();
    const execution = await service.start({ ...scope, idempotencyKey: "idem-read", accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
    await service.message({ ...scope, accountId: null, executionId: execution.id, message: "hello", generation: 1, turnId: "turn-1", attemptId: "attempt-1" });
    repository.execution!.state = "running";

    const transcript = await service.transcript({ ...scope, executionId: execution.id });

    expect(repository.recoverExpiredSidesCalls).toBe(1);
    expect(transcript).toEqual({
      id: execution.id, mode: "single", generation: 1, state: "completed", skillEffects: "suppressed", createdAt: new Date(0),
      sides: [{ id: execution.sides[0].id, revision: execution.sides[0].revision, state: "completed", turns: [
        { turnId: "turn-1", userMessage: "hello", answer: { messageId: ids[6], content: "answer" }, state: "completed", failureCode: null, createdAt: new Date(1000), turnTrace: undefined },
      ] }],
    });
  });

  it("reads the turn a message settled, on the first side unless one is named, and answers 404 for an unknown side or turn", async () => {
    const { service, repository } = setup();
    const execution = await service.start({ ...scope, idempotencyKey: "idem-turn", accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });
    const sideId = execution.sides[0].id;
    await service.message({ ...scope, accountId: null, executionId: execution.id, message: "hello", generation: 1, turnId: "turn-1", attemptId: "attempt-1" });
    repository.attempts = [{ executionId: execution.id, sideId, turnId: "turn-1", attemptId: "attempt-1", fence: 1, state: "completed", failureCode: null, leaseExpiresAt: new Date(0), createdAt: new Date(0), updatedAt: new Date(0) }];

    await expect(service.turn({ ...scope, executionId: execution.id, turnId: "turn-1" })).resolves.toEqual({
      executionId: execution.id,
      side: { id: sideId, revision: execution.sides[0].revision, state: "completed" },
      turn: expect.objectContaining({ turnId: "turn-1", answer: { messageId: ids[6], content: "answer" }, state: "completed" }),
    });
    await expect(service.turn({ ...scope, executionId: execution.id, turnId: "turn-1", sideId })).resolves.toMatchObject({ side: { id: sideId } });
    await expect(service.turn({ ...scope, executionId: execution.id, turnId: "turn-2" })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.turn({ ...scope, executionId: execution.id, turnId: "turn-1", sideId: "side-unknown" })).rejects.toMatchObject({ statusCode: 404 });
  });

  it("resolves the effective agent from the execution itself when the caller has no agentId yet (#1361: an operator MCP client continuing a session by id alone)", async () => {
    const { service } = setup();
    const execution = await service.start({ ...scope, idempotencyKey: "idem-resolve", accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

    await expect(service.transcript({ workspaceId, executionId: execution.id })).resolves.toMatchObject({ id: execution.id });
  });

  it("reads a testExecutionId this workspace does not own, or one that does not exist, as not found rather than resolving an agent", async () => {
    const { service } = setup();
    const execution = await service.start({ ...scope, idempotencyKey: "idem-resolve-missing", accountId: null, mode: "single", revisionIds: [ids[0]], testValues: [] });

    await expect(service.transcript({ workspaceId: "99999999-9999-4999-8999-999999999999", executionId: execution.id })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.transcript({ workspaceId, executionId: "88888888-8888-4888-8888-888888888888" })).rejects.toMatchObject({ statusCode: 404 });
  });

  it("lists a page with each execution's turn count and opening message from one projection read", async () => {
    const { service, repository } = setup();
    const item = (id: string): TestExecutionHistoryItem => ({ id, mode: "single", generation: 1, state: "completed", createdAt: new Date(0), skillEffects: "suppressed", sides: [] });
    const list = vi.spyOn(repository, "list").mockResolvedValue({ executions: [item("execution-1"), item("execution-2")], nextCursor: "cursor-2", hasMore: true });
    repository.turnSummaries.set("execution-1", { turnCount: 2, firstMessage: "Can I book a demo?" });
    repository.turnSummaries.set("execution-3", { turnCount: 1, firstMessage: "z".repeat(TEST_EXECUTION_LABEL_CHARS + 1) });
    list.mockResolvedValueOnce({ executions: [item("execution-1"), item("execution-2"), item("execution-3")], nextCursor: "cursor-2", hasMore: true });
    const summarize = vi.spyOn(repository, "summarizeTurns");

    const page = await service.summaries({ ...scope, limit: 2, cursor: "cursor-1" });

    expect(list).toHaveBeenCalledWith({ ...scope, limit: 2, cursor: "cursor-1" });
    expect(repository.calls).toEqual(["summarize:execution-1,execution-2,execution-3"]);
    // The store reads one character past the label, so the service can tell a longer message apart and mark it.
    expect(summarize).toHaveBeenCalledWith(expect.objectContaining({ firstMessageChars: TEST_EXECUTION_LABEL_CHARS + 1 }));
    expect(page).toEqual({
      executions: [
        { ...item("execution-1"), turnCount: 2, firstMessage: "Can I book a demo?", firstMessageClipped: false },
        { ...item("execution-2"), turnCount: 0, firstMessage: null, firstMessageClipped: false },
        { ...item("execution-3"), turnCount: 1, firstMessage: `${"z".repeat(TEST_EXECUTION_LABEL_CHARS - 1)}…`, firstMessageClipped: true },
      ],
      nextCursor: "cursor-2",
      hasMore: true,
    });
  });
});

describe("TestExecutionService send", () => {
  const scope = { workspaceId, agentId, accountId: null };
  const running = (executionId: string, sideId: string): TestExecutionAttemptRecord => ({
    executionId, sideId, turnId: "turn-1", attemptId: "attempt-other", fence: 2, state: "running", failureCode: null, leaseExpiresAt: new Date(10_000), createdAt: new Date(0), updatedAt: new Date(0),
  });
  const started = async (context: ReturnType<typeof setup>) => {
    const execution = await context.service.start({ ...scope, idempotencyKey: "idem-send", mode: "single", revisionIds: [ids[0]], testValues: [] });
    return { execution, send: { ...scope, executionId: execution.id, message: "hello", generation: 1, turnId: "turn-1", attemptId: "attempt-1" } };
  };

  it("returns the stored turn when this attempt completes", async () => {
    const context = setup();
    const { execution, send } = await started(context);

    await expect(context.service.send(send)).resolves.toEqual({
      executionId: execution.id,
      side: { id: execution.sides[0].id, revision: execution.sides[0].revision, state: "completed" },
      turn: { turnId: "turn-1", userMessage: "hello", answer: { messageId: ids[6], content: "answer" }, state: "completed", failureCode: null, createdAt: new Date(1000), turnTrace: undefined },
    });
  });

  it("reports a stale attempt as failed with its code, though the store still shows another attempt running the turn", async () => {
    const context = setup();
    const { execution, send } = await started(context);
    context.repository.completeStale = true;
    context.repository.attempts = [running(execution.id, execution.sides[0].id)];

    const { turn } = await context.service.send(send);

    expect(turn).toMatchObject({ turnId: "turn-1", userMessage: "hello", state: "failed", failureCode: "stale_attempt", answer: null, turnTrace: undefined });
    await expect(context.service.turn({ ...scope, executionId: execution.id, turnId: "turn-1" })).resolves.toMatchObject({ turn: { state: "running", failureCode: null } });
  });

  it("resolves the effective agent from the execution and claims the turn under it when the caller has no agentId yet", async () => {
    // #1361: an operator MCP client continuing a Test Chat session by testExecutionId alone.
    const context = setup();
    const { send } = await started(context);
    const { agentId: _omitted, ...withoutAgentId } = send;

    await expect(context.service.send(withoutAgentId)).resolves.toMatchObject({ turn: { state: "completed" } });
  });

  it("reports an attempt whose outcome could not be saved as failed with its code", async () => {
    const context = setup(vi.fn(async (): Promise<TestExecutionRunnerResult> => { throw new Error("provider unavailable"); }));
    const { send } = await started(context);
    context.repository.failThrows = true;

    const { turn } = await context.service.send(send);

    expect(turn).toMatchObject({ turnId: "turn-1", state: "failed", failureCode: "persistence_failed", answer: null });
  });
});

describe("TestExecutionService default revision", () => {
  const scope = { workspaceId, agentId, accountId: null, testValues: [] };

  it("starts a single test on the agent's default revision, fenced on the draft generation it was chosen from, once per idempotency key", async () => {
    const resolveDefault = vi.fn(async () => ({ revisionId: ids[1], expectedDraftGeneration: 1 }));
    const { service, revisions } = setup(undefined, undefined, { defaultRevision: { resolveDefault } });

    const execution = await service.start({ ...scope, mode: "single", idempotencyKey: "idem-default" });
    await service.start({ ...scope, mode: "single", idempotencyKey: "idem-default" });

    expect(resolveDefault).toHaveBeenCalledTimes(1);
    expect(resolveDefault).toHaveBeenCalledWith({ workspaceId, agentId });
    expect(revisions.readDraftGeneration).toHaveBeenCalledWith({ workspaceId, agentId });
    expect(execution.sides.map((side) => side.revision.id)).toEqual([ids[1]]);
  });

  it("refuses a default start when the draft moved after the default was chosen", async () => {
    const resolveDefault = vi.fn(async () => ({ revisionId: ids[1], expectedDraftGeneration: 1 }));
    const { service } = setup(undefined, undefined, { defaultRevision: { resolveDefault }, draftGeneration: 2 });

    await expect(service.start({ ...scope, mode: "single", idempotencyKey: "idem-moved" })).rejects.toMatchObject({ statusCode: 409 });
  });

  it("refuses a default for a comparison, or where no default source is configured", async () => {
    const resolveDefault = vi.fn(async () => ({ revisionId: ids[1], expectedDraftGeneration: 1 }));

    await expect(setup(undefined, undefined, { defaultRevision: { resolveDefault } }).service.start({ ...scope, mode: "compare", idempotencyKey: "idem-compare" }))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(resolveDefault).not.toHaveBeenCalled();
    await expect(setup().service.start({ ...scope, mode: "single", idempotencyKey: "idem-unconfigured" })).rejects.toMatchObject({ statusCode: 400 });
  });
});
