import { describe, expect, it, vi } from "vitest";

import type { AgentRevision } from "../../src/modules/agents/agentRevision.js";
import { createKeyedTestTurns } from "../../src/modules/test-execution/keyedTestTurn.js";
import {
  TestExecutionService,
  type TestExecution,
  type TestExecutionAttemptRecord,
  type TestExecutionRepositoryPort,
  type TestExecutionRunnerResult,
} from "../../src/modules/test-execution/testExecution.js";
import { AppError } from "../../src/shared/domain/errors.js";
import type { TestTurnFacts } from "../../src/shared/domain/testTurnFacts.js";
import { NoopUsageLimitPolicy, type UsageLimitPolicy, type UsageLimitReservation } from "../../src/shared/domain/usageLimitPolicy.js";

const WORKSPACE = "10000000-0000-4000-8000-000000000001";
const AGENT = "20000000-0000-4000-8000-000000000001";
const REVISION = "30000000-0000-4000-8000-000000000001";
const KEY = "onboarding.first_answer:brief:0123456789abcdef";
const QUESTION = "Do you have rooms with a lake view?";
const LEASE_MS = 300_000;

const revision: AgentRevision = {
  id: REVISION,
  snapshot: { customInstruction: null, directives: [], routines: [], contextVariableEnablements: [] },
  sourceDraftGeneration: 1, sourceBasePublishedRevisionId: null, createdAt: new Date(0), publishedAt: null, publishedVersion: null,
};

type ClaimInput = Parameters<TestExecutionRepositoryPort["claimTurn"]>[0];

/**
 * One single test in memory, under the repository's claim rules: a turn sent again replays only
 * the attempt that completed under the same attempt id, a retry needs an attempt id no attempt
 * used, and an attempt running past its lease is failed on a read.
 */
class KeyedTurnRepository implements Partial<TestExecutionRepositoryPort> {
  execution: TestExecution | null = null;
  attempts: TestExecutionAttemptRecord[] = [];
  results = new Map<string, TestExecutionRunnerResult>();
  private fingerprints = new Map<string, string>();

  async create(input: Parameters<TestExecutionRepositoryPort["create"]>[0]) {
    this.execution ??= { ...input, state: "running", createdAt: new Date(0), seededTurnCount: 0 };
    return this.execution;
  }
  async findByIdempotencyKey() { return this.execution; }
  async find() { return this.execution; }
  async findAgentId() { return this.execution?.agentId ?? null; }
  async listAttempts() { return this.attempts; }
  async recoverExpiredSides({ now }: { now: Date }) {
    for (const attempt of this.attempts) {
      if (attempt.state === "running" && attempt.leaseExpiresAt <= now) Object.assign(attempt, { state: "failed", failureCode: "lease_expired" });
    }
    return this.execution;
  }

  async claimTurn(input: ClaimInput) {
    const side = this.execution!.sides[0];
    const ofTurn = this.attempts.filter((attempt) => attempt.turnId === input.turnId);
    const stored = this.fingerprints.get(input.turnId);
    if (stored === undefined) {
      if (input.retry) return "retry_invalid" as const;
      if (this.attempts.some((attempt) => attempt.state === "running")) return "turn_in_progress" as const;
      this.fingerprints.set(input.turnId, input.inputFingerprint);
      (side.history as unknown[]).push({ turnId: input.turnId, attemptId: input.attemptId, role: "user", content: input.message, createdAt: input.now });
      return this.start(input, 1);
    }
    if (stored !== input.inputFingerprint) return "turn_conflict" as const;
    const requested = ofTurn.find((attempt) => attempt.attemptId === input.attemptId);
    if (!input.retry || requested) {
      return requested?.state === "completed" ? this.replay(requested, input) : input.retry ? "attempt_conflict" as const : "turn_conflict" as const;
    }
    const latest = ofTurn.reduce((top, attempt) => (attempt.fence > top.fence ? attempt : top));
    if (latest.state === "running") return "turn_conflict" as const;
    return this.start(input, latest.fence + 1);
  }

  async complete(input: Parameters<TestExecutionRepositoryPort["complete"]>[0]) {
    const attempt = this.attempts.find((candidate) => candidate.attemptId === input.attemptId && candidate.fence === input.fence);
    if (!attempt || attempt.state !== "running") return "stale" as const;
    attempt.state = "completed";
    this.results.set(attempt.attemptId, input.result);
    (this.execution!.sides[0].history as unknown[]).push({ turnId: input.turnId, attemptId: input.attemptId, role: "assistant", content: input.result.answer, messageId: input.result.messageId, citations: input.result.citations, ...(input.result.facts ? { facts: input.result.facts } : {}), createdAt: input.now });
    return this.execution!;
  }

  async fail(input: Parameters<TestExecutionRepositoryPort["fail"]>[0]) {
    const attempt = this.attempts.find((candidate) => candidate.attemptId === input.attemptId && candidate.fence === input.fence);
    if (!attempt || attempt.state !== "running") return "stale" as const;
    Object.assign(attempt, { state: "failed", failureCode: input.code });
    return this.execution!;
  }

  private start(input: ClaimInput, fence: number) {
    const leaseExpiresAt = new Date(input.now.getTime() + input.leaseMs);
    const record: TestExecutionAttemptRecord = { executionId: input.executionId, sideId: input.sideIds[0], turnId: input.turnId, attemptId: input.attemptId, fence, state: "running", failureCode: null, leaseExpiresAt, createdAt: input.now, updatedAt: input.now };
    this.attempts.push(record);
    return { claims: [{ sideId: record.sideId, attempt: { executionId: input.executionId, sideId: record.sideId, turnId: input.turnId, attemptId: input.attemptId, message: input.message, inputFingerprint: input.inputFingerprint, fence, leaseExpiresAt, state: "running" as const } }] };
  }

  private replay(attempt: TestExecutionAttemptRecord, input: ClaimInput) {
    return { claims: [{ sideId: attempt.sideId, attempt: { executionId: input.executionId, sideId: attempt.sideId, turnId: input.turnId, attemptId: attempt.attemptId, message: input.message, inputFingerprint: input.inputFingerprint, fence: attempt.fence, leaseExpiresAt: attempt.leaseExpiresAt, state: "completed" as const }, replay: this.results.get(attempt.attemptId)! }] };
  }
}

const citation = { documentId: "40000000-0000-4000-8000-000000000001", chunkId: "chunk-1", title: "Rooms", sourceUrl: "https://stillwater.example/rooms" };

/** A policy that grants everything and records what each reservation is charged as. */
const recordingUsagePolicy = (usages: string[]): UsageLimitPolicy => {
  const policy = new NoopUsageLimitPolicy();
  const reserveAnswer = async (input: Parameters<UsageLimitPolicy["reserveAnswer"]>[0]): Promise<UsageLimitReservation> => {
    usages.push(input.usage);
    return policy.reserveAnswer();
  };
  return Object.assign(policy, { reserveAnswer });
};

const world = (runner: () => Promise<TestExecutionRunnerResult>, usageLimitPolicy: UsageLimitPolicy = new NoopUsageLimitPolicy()) => {
  const repository = new KeyedTurnRepository();
  let clock = 1_000;
  let id = 0;
  const run = vi.fn(runner);
  const service = new TestExecutionService({
    revisions: { findRevision: vi.fn(async () => revision), readDraftGeneration: vi.fn(async () => 1) },
    defaultRevision: { resolveDefault: vi.fn(async () => ({ revisionId: REVISION, expectedDraftGeneration: 1 })) },
    contextCatalog: { get: vi.fn() },
    repository: repository as unknown as TestExecutionRepositoryPort,
    runner: { stream: async function* () { return await run(); } },
    usageLimitPolicy,
    createId: () => `50000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
    now: () => new Date(clock),
    leaseMs: LEASE_MS,
  });
  const turns = createKeyedTestTurns(service);
  const ask = (answerUsage?: "onboarding") => turns.ask({ workspaceId: WORKSPACE, agentId: AGENT, accountId: null, message: QUESTION, key: KEY, skillEffects: "suppressed", ...(answerUsage ? { answerUsage } : {}) });
  return { repository, service, run, ask, advance: (ms: number) => { clock += ms; } };
};

const answer = async (): Promise<TestExecutionRunnerResult> => ({ answer: "Yes, four of them.", messageId: "60000000-0000-4000-8000-000000000001", continuation: null, citations: [citation] });

const facts: TestTurnFacts = {
  coverage: { coverage: "unanswered", reason: "insufficient_evidence" },
  grounding: "no_support", declineReason: "content_gap", routine: "none", citationCount: 0,
};

describe("keyed Test Chat turns", () => {
  it("returns the facts the runner reported with the answer, read back from the stored entry", async () => {
    const w = world(async () => ({ ...(await answer()), citations: undefined, facts }));
    await expect(w.ask()).resolves.toMatchObject({ state: "completed", facts });
    // Asked again, the stored entry answers: the facts are read back, the turn is not run twice.
    await expect(w.ask()).resolves.toMatchObject({ state: "completed", facts });
    expect(w.run).toHaveBeenCalledTimes(1);
  });

  it("reads an entry stored before turns reported facts as null", async () => {
    const w = world(answer);
    await expect(w.ask()).resolves.toMatchObject({ state: "completed", facts: null });
  });

  it("asks once, and reads the stored answer back when asked again under the same key", async () => {
    const w = world(answer);
    const first = await w.ask();
    expect(first).toMatchObject({ state: "completed", citations: [citation] });

    // A job that stored nothing after the turn completed asks again: it reads, it never sends.
    const again = await w.ask();
    expect(again).toEqual(first);
    expect(w.run).toHaveBeenCalledTimes(1);
  });

  it("reports a turn still running as in progress, and retries it once its lease has run out", async () => {
    let release!: (result: TestExecutionRunnerResult) => void;
    const w = world(() => new Promise((resolve) => { release = resolve; }));
    const pending = w.ask();
    await vi.waitFor(() => expect(w.run).toHaveBeenCalledTimes(1));

    await expect(w.ask()).resolves.toEqual({ state: "in_progress" });

    w.advance(LEASE_MS + 1);
    w.run.mockImplementation(answer);
    await expect(w.ask()).resolves.toMatchObject({ state: "completed" });
    expect(w.run).toHaveBeenCalledTimes(2);
    release({ answer: "late", messageId: "60000000-0000-4000-8000-000000000002", continuation: null });
    await pending;
  });

  it("reports a failed turn with its code, and retries it under a fresh attempt when asked again", async () => {
    const w = world(async () => { throw new AppError(429, "usage_limit_exceeded", "The plan's test runs are used up"); });
    await expect(w.ask()).resolves.toEqual({ state: "failed", failureCode: "usage_limit_exceeded" });

    w.run.mockImplementation(answer);
    await expect(w.ask()).resolves.toMatchObject({ state: "completed" });
    expect(new Set(w.repository.attempts.map((attempt) => attempt.attemptId)).size).toBe(2);
  });

  it("charges the usage the caller names on the send and on the retry, never a test run", async () => {
    const usages: string[] = [];
    const w = world(async () => { throw new AppError(503, "provider_unavailable", "The provider is down"); }, recordingUsagePolicy(usages));
    await w.ask("onboarding");
    w.run.mockImplementation(answer);
    await w.ask("onboarding");

    expect(usages).toEqual(["onboarding", "onboarding"]);
  });
});
