import { createHash, randomUUID } from "node:crypto";

import type { ChatCitation } from "../../shared/domain/answerCitation.js";
import { parseTestTurnFacts, type TestTurnFacts } from "../../shared/domain/testTurnFacts.js";
import type { SkillEffectPolicy } from "../../shared/domain/turnExecutionMode.js";
import type { TestExecutionAnswerUsage, TestExecutionService } from "./testExecution.js";
import type { TestExecutionTurn } from "./testExecutionTurns.js";

/** Where the one turn a key names stands. */
export type KeyedTestTurn =
  | {
    readonly state: "completed";
    readonly executionId: string;
    readonly turnId: string;
    /** The attempt whose answer the test stores. */
    readonly attemptId: string;
    readonly citations: readonly ChatCitation[];
    /** How the turn went, as typed enums; null for an entry stored before turns reported them. */
    readonly facts: TestTurnFacts | null;
  }
  /** Another attempt is still running it; ask again once its lease has run out. */
  | { readonly state: "in_progress" }
  | { readonly state: "failed"; readonly failureCode: string | null };

/**
 * One single test and one turn per key, for a caller that may run more than once, such as a
 * retried background job. Asking again never sends the message twice: a stored answer is read
 * back, a running turn is reported in progress, and a failed one is retried.
 */
export interface KeyedTestTurns {
  ask(input: {
    workspaceId: string;
    agentId: string;
    accountId: string | null;
    message: string;
    key: string;
    skillEffects: SkillEffectPolicy;
    /** What the send and any retry reserve instead of a test run, such as `onboarding`. */
    answerUsage?: TestExecutionAnswerUsage;
    signal?: AbortSignal;
  }): Promise<KeyedTestTurn>;
}

type KeyedExecutions = Pick<TestExecutionService, "start" | "transcript" | "send" | "retry" | "turn" | "detail">;

/** A stable UUID for a stable key, so every ask of one key names the same turn and first attempt. */
const uuidFrom = (key: string): string => {
  const hex = createHash("sha256").update(key).digest("hex");
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

export const createKeyedTestTurns = (executions: KeyedExecutions): KeyedTestTurns => ({
  ask: async ({ workspaceId, agentId, accountId, message, key, skillEffects, answerUsage, signal }) => {
    const execution = await executions.start({ workspaceId, agentId, accountId, mode: "single", testValues: [], idempotencyKey: key, skillEffects });
    const executionId = execution.id;
    const turnId = uuidFrom(`${key}:turn`);
    const identity = { workspaceId, agentId, accountId, executionId, generation: execution.generation, turnId, ...(answerUsage ? { answerUsage } : {}), ...(signal ? { signal } : {}) };
    const side = (await executions.transcript({ workspaceId, agentId, executionId })).sides[0];
    const stored = side?.turns.find((turn) => turn.turnId === turnId);

    let turn: TestExecutionTurn;
    if (!side || !stored) {
      turn = (await executions.send({ ...identity, attemptId: uuidFrom(`${key}:attempt`), message })).turn;
    } else if (stored.state === "failed" || stored.state === "unanswered") {
      // A retry takes an attempt id no earlier attempt used; one that lands unread is found completed on the next ask.
      await executions.retry({ ...identity, sideId: side.id, attemptId: randomUUID() });
      turn = (await executions.turn({ workspaceId, agentId, executionId, turnId })).turn;
    } else {
      turn = stored;
    }

    if (turn.state === "running") return { state: "in_progress" };
    if (turn.state !== "completed") return { state: "failed", failureCode: turn.failureCode };
    const answer = (await executions.detail({ workspaceId, agentId, executionId })).execution.sides[0]?.history
      .find((entry) => entry.role === "assistant" && entry.turnId === turnId);
    if (!answer) return { state: "failed", failureCode: null };
    return { state: "completed", executionId, turnId, attemptId: answer.attemptId, citations: answer.citations ?? [], facts: parseTestTurnFacts(answer.facts) };
  },
});
