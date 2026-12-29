import { randomUUID } from "node:crypto";

import type { AgentRevision } from "../../modules/agents/public.js";
import { sql, type Transaction } from "kysely";
import { parseAgentRevisionSnapshot } from "../../modules/agents/public.js";
import type { VisitorImageClaim } from "../../modules/visitorImages/public.js";
import { answerSources, type TestExecution, type TestExecutionAttempt, type TestExecutionAttemptRecord, type TestExecutionClaim, type TestExecutionHistoryItem, type TestExecutionHistorySide, type TestExecutionRepositoryPort, type TestExecutionRunnerResult, type TestExecutionSide, type TestExecutionState } from "../../modules/test-execution/testExecution.js";
import { currentTimestamp, toJsonb, transactionAdvisoryLock } from "../../shared/infra/kysely/sqlHelpers.js";
import type { DB, Db } from "../../shared/infra/kysely/types.js";
import { decodeCursorWithKeys, encodeCursor } from "../../shared/domain/cursorPagination.js";
import { visibleMessageText } from "../../shared/domain/visibleMessageText.js";

type ClaimInput = Parameters<TestExecutionRepositoryPort["claimTurn"]>[0];
type CompleteInput = Parameters<TestExecutionRepositoryPort["complete"]>[0];
type FailInput = Parameters<TestExecutionRepositoryPort["fail"]>[0];
type TransactionDb = Transaction<DB>;

const mapRevision = (row: { id: string; snapshot: unknown; source_draft_generation: number; source_base_published_revision_id: string | null; created_at: Date; published_at: Date | null; published_version: number | null }): AgentRevision => ({
  id: row.id, snapshot: parseAgentRevisionSnapshot(row.snapshot), sourceDraftGeneration: row.source_draft_generation,
  sourceBasePublishedRevisionId: row.source_base_published_revision_id, createdAt: new Date(row.created_at), publishedAt: row.published_at ? new Date(row.published_at) : null, publishedVersion: row.published_version,
});
const parseHistory = (value: unknown): TestExecutionSide["history"] => Array.isArray(value) ? value.map((entry) => {
  const item = entry as Omit<TestExecutionSide["history"][number], "createdAt"> & { createdAt: Date | string };
  return { ...item, createdAt: new Date(item.createdAt) };
}) : [];
const parseResult = (value: unknown): TestExecutionRunnerResult | undefined => value && typeof value === "object" ? value as TestExecutionRunnerResult : undefined;
const isLatestTurn = (history: TestExecutionSide["history"], turnId: string): boolean =>
  history.filter((entry) => entry.role === "user").at(-1)?.turnId === turnId;
/** A spoken turn's entries say so; a typed turn's carry no marker at all. */
const spokenMark = (input: { spoken?: true }) => (input.spoken ? { spoken: true as const } : {});
/** A new turn's message is stored under an id of its own, the id its replay gives the message and its trace names. */
const appendUser = (history: TestExecutionSide["history"], input: ClaimInput) => history.some((entry) => entry.role === "user" && entry.turnId === input.turnId) ? history : [...history, { turnId: input.turnId, attemptId: input.attemptId, role: "user" as const, content: input.message, messageId: randomUUID(), createdAt: input.now, ...spokenMark(input), ...(input.photos ? { imageInput: input.photos.imageInput } : {}) }];
/** A claim names the id its side stores the turn's message under; an entry stored before messages had ids names none. */
const withUserMessageId = (attempt: TestExecutionAttempt, history: TestExecutionSide["history"]): TestExecutionAttempt => {
  const userMessageId = history.find((entry) => entry.role === "user" && entry.turnId === attempt.turnId)?.messageId;
  return userMessageId ? { ...attempt, userMessageId } : attempt;
};
/** What a turn is listed by: the operator's message, or, for one with photos, what they typed, never the readings the turn text carries. */
const listedMessage = (input: ClaimInput): string => visibleMessageText({ content: input.message, inputMetadata: { imageInput: input.photos?.imageInput } }).text;

/**
 * Binds a new turn's photos to its test in the transaction that stores the turn, so a stored turn
 * never names photos the test does not hold, and a failed bind stores no turn. Composition
 * supplies it over the photo store.
 */
export type TestExecutionPhotoBinder = (trx: TransactionDb, input: { workspaceId: string; testExecutionId: string; claim: VisitorImageClaim }) => Promise<void>;
const appendAssistant = (history: TestExecutionSide["history"], input: CompleteInput) => [...history, {
  turnId: input.turnId,
  attemptId: input.attemptId,
  role: "assistant" as const,
  content: input.result.answer,
  messageId: input.result.messageId,
  ...answerSources(input.result),
  ...(input.result.turnTrace ? { turnTrace: input.result.turnTrace } : {}),
  ...(input.result.messageMetadata !== undefined ? { messageMetadata: input.result.messageMetadata } : {}),
  ...(input.result.facts ? { facts: input.result.facts } : {}),
  createdAt: input.now,
  ...spokenMark(input),
}];
const testExecutionStartLockKey = (workspaceId: string, agentId: string, idempotencyKey: string): string =>
  `test-execution-start:${workspaceId}:${agentId}:${idempotencyKey}`;

/** Postgres system of record for private test execution state and side-level fencing. */
export class TestExecutionRepository implements TestExecutionRepositoryPort {
  constructor(private readonly db: Db, private readonly bindPhotos?: TestExecutionPhotoBinder) {}

  async findRevision(input: { workspaceId: string; agentId: string; revisionId: string }): Promise<AgentRevision | null> {
    const row = await this.db.selectFrom("agent_revisions").selectAll().where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId).where("id", "=", input.revisionId).executeTakeFirst();
    return row ? mapRevision(row) : null;
  }

  async readDraftGeneration(input: { workspaceId: string; agentId: string }): Promise<number | null> {
    const row = await this.db.selectFrom("agent_drafts").select("generation").where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId).executeTakeFirst();
    return row?.generation ?? null;
  }

  async create(input: Parameters<TestExecutionRepositoryPort["create"]>[0]): Promise<TestExecution> {
    const existingId = await this.db.transaction().execute(async (trx) => {
      // Serializes concurrent starts sharing one idempotency key so the second never races the
      // first's insert; the lock is released automatically at transaction end either way.
      await transactionAdvisoryLock(testExecutionStartLockKey(input.workspaceId, input.agentId, input.idempotencyKey)).execute(trx);
      const replay = await trx.selectFrom("agent_test_executions").select("id").where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId).where("idempotency_key", "=", input.idempotencyKey).executeTakeFirst();
      if (replay) return replay.id;
      await trx.insertInto("agent_test_executions").values({ id: input.id, workspace_id: input.workspaceId, agent_id: input.agentId, mode: input.mode, generation: input.generation, state: input.state ?? "running", test_values: toJsonb(input.testValues), skill_effects: input.skillEffects, idempotency_key: input.idempotencyKey, seeded_turn_count: input.seededSummary?.turnCount ?? 0, seeded_first_message: input.seededSummary?.firstMessage ?? null }).execute();
      for (const [sideOrdinal, side] of input.sides.entries()) await trx.insertInto("agent_test_execution_sides").values({ id: side.id, execution_id: input.id, workspace_id: input.workspaceId, agent_id: input.agentId, revision_id: side.revision.id, conversation_id: side.conversationId, state: side.state, retryable: side.retryable, history: toJsonb(side.history), continuation: side.continuation === null ? null : toJsonb(side.continuation), active_turn_id: null, active_attempt_id: null, active_fence: null, side_ordinal: sideOrdinal }).execute();
      return input.id;
    });
    const created = await this.find({ workspaceId: input.workspaceId, agentId: input.agentId, executionId: existingId });
    if (!created) throw new Error("test_execution_create_lost");
    return created;
  }

  async findByIdempotencyKey(input: { workspaceId: string; agentId: string; idempotencyKey: string }): Promise<TestExecution | null> {
    const row = await this.db.selectFrom("agent_test_executions").select("id").where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId).where("idempotency_key", "=", input.idempotencyKey).executeTakeFirst();
    return row ? this.find({ workspaceId: input.workspaceId, agentId: input.agentId, executionId: row.id }) : null;
  }

  /**
   * Retention-only: unlike every other read here, a sweep is not scoped to one workspace/agent.
   * Child sides/turns/attempts cascade from the execution row.
   */
  async deleteExecutionsUpdatedBefore(input: { cutoff: Date; limit: number }): Promise<number> {
    const result = await this.db.deleteFrom("agent_test_executions")
      .where("id", "in", (eb) => eb.selectFrom("agent_test_executions").select("id").where("updated_at", "<", input.cutoff).orderBy("updated_at").limit(input.limit))
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  async findAgentId(input: { workspaceId: string; executionId: string }): Promise<string | null> {
    const row = await this.db.selectFrom("agent_test_executions").select("agent_id").where("id", "=", input.executionId).where("workspace_id", "=", input.workspaceId).executeTakeFirst();
    return row?.agent_id ?? null;
  }

  async find(input: { workspaceId: string; agentId: string; executionId: string }): Promise<TestExecution | null> {
    const execution = await this.db.selectFrom("agent_test_executions").selectAll().where("id", "=", input.executionId).where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId).executeTakeFirst();
    if (!execution) return null;
    const sides = await this.db.selectFrom("agent_test_execution_sides as s").innerJoin("agent_revisions as r", "r.id", "s.revision_id").select(["s.id as side_id", "s.execution_id as execution_id", "s.conversation_id as conversation_id", "s.state as side_state", "s.retryable as retryable", "s.history as history", "s.continuation as continuation", "r.id as id", "r.snapshot as snapshot", "r.source_draft_generation as source_draft_generation", "r.source_base_published_revision_id as source_base_published_revision_id", "r.created_at as created_at", "r.published_at as published_at", "r.published_version as published_version"]).where("s.execution_id", "=", execution.id).where("s.workspace_id", "=", input.workspaceId).where("s.agent_id", "=", input.agentId).orderBy("s.side_ordinal").execute();
    return { id: execution.id, workspaceId: execution.workspace_id, agentId: execution.agent_id, mode: execution.mode as TestExecution["mode"], generation: execution.generation, state: execution.state as TestExecutionState, testValues: execution.test_values as unknown as TestExecution["testValues"], skillEffects: execution.skill_effects as TestExecution["skillEffects"], createdAt: new Date(execution.created_at), seededTurnCount: execution.seeded_turn_count, sides: sides.map((side) => ({ id: side.side_id, executionId: side.execution_id, revision: mapRevision(side), conversationId: side.conversation_id, state: side.side_state as TestExecutionSide["state"], retryable: side.retryable, history: parseHistory(side.history), continuation: side.continuation })) };
  }

  async retainSide(input: Parameters<TestExecutionRepositoryPort["retainSide"]>[0]): Promise<Awaited<ReturnType<TestExecutionRepositoryPort["retainSide"]>>> {
    const retained = await this.db.transaction().execute(async (trx) => {
      const source = await trx.selectFrom("agent_test_executions").selectAll()
        .where("id", "=", input.executionId).where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId)
        .forUpdate().executeTakeFirst();
      if (!source) return "not_found" as const;
      if (source.mode !== "compare") return "not_comparison" as const;
      const side = await trx.selectFrom("agent_test_execution_sides").selectAll()
        .where("id", "=", input.sideId).where("execution_id", "=", input.executionId).where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId)
        .forUpdate().executeTakeFirst();
      if (!side) return "not_found" as const;
      // Consumed: a side already retained replays the execution it produced instead of
      // spawning another one, so a repeated retain call (a retry, a double-click) is a no-op.
      if (side.retained_execution_id !== null) return { retainedExecutionId: side.retained_execution_id } as const;
      if (side.active_attempt_id !== null || side.state === "failed") return "unsettled" as const;
      const state: TestExecutionState = side.state === "completed" ? "completed" : "running";
      await trx.insertInto("agent_test_executions").values({
        id: input.retainedExecutionId, workspace_id: input.workspaceId, agent_id: input.agentId,
        mode: "single", generation: 1, state, test_values: toJsonb(source.test_values),
        // A retained execution keeps the frozen policy of the comparison it forked from.
        skill_effects: source.skill_effects,
        // Retained executions are minted server-side, never client-retried directly; the new
        // execution's own id is a stable, always-unique fence for this NOT NULL column.
        idempotency_key: input.retainedExecutionId,
      }).execute();
      await trx.insertInto("agent_test_execution_sides").values({
        id: input.retainedSideId, execution_id: input.retainedExecutionId, workspace_id: input.workspaceId, agent_id: input.agentId,
        revision_id: side.revision_id, conversation_id: input.retainedConversationId, state: side.state, retryable: side.retryable,
        history: toJsonb(side.history), continuation: side.continuation === null ? null : toJsonb(side.continuation), active_turn_id: null, active_attempt_id: null, active_fence: null, side_ordinal: 0,
      }).execute();
      await this.copySideAttempts(trx, { executionId: input.executionId, sideId: side.id }, { executionId: input.retainedExecutionId, sideId: input.retainedSideId });
      await trx.updateTable("agent_test_execution_sides").set({ retained_execution_id: input.retainedExecutionId, updated_at: currentTimestamp() }).where("id", "=", side.id).execute();
      return { retainedExecutionId: input.retainedExecutionId } as const;
    });
    if (retained === "not_found" || retained === "not_comparison" || retained === "unsettled") return retained;
    return (await this.find({ workspaceId: input.workspaceId, agentId: input.agentId, executionId: retained.retainedExecutionId })) ?? "not_found";
  }

  /**
   * A retained side keeps its attempt evidence under the new execution and side ids, so a failed
   * turn that a later message superseded (history holds only its user message) still reads as
   * failed there. Each copied turn takes this side's own outcome: settled, never running.
   */
  private async copySideAttempts(trx: TransactionDb, from: { executionId: string; sideId: string }, to: { executionId: string; sideId: string }): Promise<void> {
    const attempts = await trx.selectFrom("agent_test_execution_attempts").selectAll().where("execution_id", "=", from.executionId).where("side_id", "=", from.sideId).orderBy("created_at").orderBy("fence").execute();
    if (attempts.length === 0) return;
    const latestByTurn = new Map<string, { fence: number; state: string }>();
    for (const attempt of attempts) {
      const current = latestByTurn.get(attempt.turn_id);
      if (!current || attempt.fence > current.fence) latestByTurn.set(attempt.turn_id, { fence: attempt.fence, state: attempt.state });
    }
    const turns = await trx.selectFrom("agent_test_execution_turns").selectAll().where("execution_id", "=", from.executionId).where("turn_id", "in", [...latestByTurn.keys()]).execute();
    await trx.insertInto("agent_test_execution_turns").values(turns.map((turn) => ({
      execution_id: to.executionId, turn_id: turn.turn_id, message: turn.message, input_fingerprint: turn.input_fingerprint,
      state: latestByTurn.get(turn.turn_id)?.state === "completed" ? "completed" : "partial", created_at: turn.created_at, updated_at: turn.updated_at,
    }))).execute();
    await trx.insertInto("agent_test_execution_attempts").values(attempts.map((attempt) => ({
      ...attempt, execution_id: to.executionId, side_id: to.sideId, result: attempt.result === null ? null : toJsonb(attempt.result),
    }))).execute();
  }

  async list(input: { workspaceId: string; agentId: string; limit: number; cursor?: string }): Promise<{ executions: readonly TestExecutionHistoryItem[]; nextCursor: string | null; hasMore: boolean }> {
    const cursor = input.cursor ? decodeCursorWithKeys(input.cursor, ["createdAt", "id"]) : null;
    const rows = await this.db.selectFrom("agent_test_executions")
      .select(["id", "created_at", "mode", "generation", "state", "skill_effects"])
      .where("workspace_id", "=", input.workspaceId)
      .where("agent_id", "=", input.agentId)
      // A test holding only a proactive greeting is not history yet: it lists once a message is sent or copied in.
      .where((eb) => eb.or([
        eb("seeded_turn_count", ">", 0),
        eb.exists(eb.selectFrom("agent_test_execution_turns as turn").select(sql.lit(1).as("sent")).whereRef("turn.execution_id", "=", "agent_test_executions.id")),
      ]))
      .$if(Boolean(cursor), (qb) => qb.where((eb) => eb.or([
        eb("created_at", "<", new Date(cursor!.keys.createdAt)),
        eb.and([eb("created_at", "=", new Date(cursor!.keys.createdAt)), eb("id", "<", cursor!.keys.id)]),
      ])))
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(input.limit + 1)
      .execute();
    const pageRows = rows.slice(0, input.limit);
    const executionIds = pageRows.map((row) => row.id);
    const sideRows = executionIds.length === 0 ? [] : await this.db.selectFrom("agent_test_execution_sides as side")
      .innerJoin("agent_revisions as revision", "revision.id", "side.revision_id")
      .select(["side.id as side_id", "side.execution_id as execution_id", "side.conversation_id as conversation_id", "side.state as side_state", "side.retryable", "revision.id as revision_id", "revision.created_at as revision_created_at", "revision.published_at as revision_published_at", "revision.published_version as revision_published_version"])
      .where("side.workspace_id", "=", input.workspaceId)
      .where("side.agent_id", "=", input.agentId)
      .where("side.execution_id", "in", executionIds)
      .orderBy("side.execution_id")
      .orderBy("side.side_ordinal")
      .execute();
    const sidesByExecution = new Map<string, TestExecutionHistorySide[]>();
    for (const side of sideRows) {
      const prior = sidesByExecution.get(side.execution_id) ?? [];
      prior.push({ id: side.side_id, conversationId: side.conversation_id, state: side.side_state as TestExecutionSide["state"], retryable: side.retryable, revision: { id: side.revision_id, createdAt: new Date(side.revision_created_at), publishedAt: side.revision_published_at ? new Date(side.revision_published_at) : null, publishedVersion: side.revision_published_version } });
      sidesByExecution.set(side.execution_id, prior);
    }
    const executions = pageRows.map((row) => ({ id: row.id, mode: row.mode as TestExecution["mode"], generation: row.generation, state: row.state as TestExecutionState, createdAt: new Date(row.created_at), skillEffects: row.skill_effects as TestExecution["skillEffects"], sides: sidesByExecution.get(row.id) ?? [] }));
    const last = pageRows.at(-1);
    return {
      executions,
      hasMore: rows.length > input.limit,
      nextCursor: rows.length > input.limit && last ? encodeCursor({ createdAt: new Date(last.created_at).toISOString(), id: last.id }) : null,
    };
  }

  async summarizeTurns(input: Parameters<TestExecutionRepositoryPort["summarizeTurns"]>[0]): ReturnType<TestExecutionRepositoryPort["summarizeTurns"]> {
    if (input.executionIds.length === 0) return new Map();
    // Read from the seed summary and the turn rows (keyed by execution), never the side histories, so
    // a list page does not expand transcripts and their turn traces. COALESCE skips the turn lookup for
    // a seeded test, and `left` runs once, on the one message chosen.
    const rows = await this.db.selectFrom("agent_test_executions as execution")
      .select([
        "execution.id as execution_id",
        sql<string>`execution.seeded_turn_count + (SELECT count(*) FROM agent_test_execution_turns AS turn WHERE turn.execution_id = execution.id)`.as("turn_count"),
        // A whitespace-only message is a sent turn but never a label, matching the seed summary's rule.
        sql<string | null>`left(COALESCE(execution.seeded_first_message, (SELECT turn.message FROM agent_test_execution_turns AS turn WHERE turn.execution_id = execution.id AND turn.message ~ '\\S' ORDER BY turn.created_at, turn.turn_id LIMIT 1)), ${input.firstMessageChars})`.as("first_message"),
      ])
      .where("execution.workspace_id", "=", input.workspaceId)
      .where("execution.agent_id", "=", input.agentId)
      .where("execution.id", "in", input.executionIds)
      .execute();
    return new Map(rows.map((row) => [row.execution_id, { turnCount: Number(row.turn_count), firstMessage: row.first_message }]));
  }

  async historyNamesImage(input: Parameters<TestExecutionRepositoryPort["historyNamesImage"]>[0]): Promise<boolean | null> {
    // Containment is decided in Postgres, so the test's transcripts and traces never leave it.
    const named = JSON.stringify([{ role: "user", imageInput: { images: [{ id: input.imageId }] } }]);
    const row = await this.db.selectFrom("agent_test_executions as execution")
      .select((eb) => eb.exists(eb.selectFrom("agent_test_execution_sides as side")
        .select(sql.lit(1).as("named"))
        .whereRef("side.execution_id", "=", "execution.id")
        .where(sql<boolean>`side.history @> ${named}::jsonb`)).as("names"))
      .where("execution.id", "=", input.executionId)
      .where("execution.workspace_id", "=", input.workspaceId)
      .where("execution.agent_id", "=", input.agentId)
      .executeTakeFirst();
    return row ? Boolean(row.names) : null;
  }

  async revisionPhotoSwitches(input: Parameters<TestExecutionRepositoryPort["revisionPhotoSwitches"]>[0]): Promise<ReadonlyArray<{ visitorImagesEnabled?: boolean }> | null> {
    const rows = await this.db.selectFrom("agent_test_executions as execution")
      .innerJoin("agent_test_execution_sides as side", "side.execution_id", "execution.id")
      .innerJoin("agent_revisions as revision", "revision.id", "side.revision_id")
      .select(sql<boolean | null>`(revision.snapshot ->> 'visitorImagesEnabled')::boolean`.as("enabled"))
      .where("execution.id", "=", input.executionId)
      .where("execution.workspace_id", "=", input.workspaceId)
      .where("execution.agent_id", "=", input.agentId)
      .orderBy("side.side_ordinal")
      .execute();
    return rows.length > 0 ? rows.map((row) => (row.enabled === null ? {} : { visitorImagesEnabled: row.enabled })) : null;
  }

  async listAttempts(input: { workspaceId: string; agentId: string; executionId: string }): Promise<readonly TestExecutionAttemptRecord[]> {
    const rows = await this.db.selectFrom("agent_test_execution_attempts as attempt")
      .innerJoin("agent_test_executions as execution", "execution.id", "attempt.execution_id")
      .select(["attempt.execution_id", "attempt.side_id", "attempt.turn_id", "attempt.attempt_id", "attempt.fence", "attempt.state", "attempt.failure_code", "attempt.lease_expires_at", "attempt.created_at", "attempt.updated_at"])
      .where("execution.id", "=", input.executionId)
      .where("execution.workspace_id", "=", input.workspaceId)
      .where("execution.agent_id", "=", input.agentId)
      .orderBy("attempt.created_at")
      .orderBy("attempt.side_id")
      .orderBy("attempt.fence")
      .execute();
    return rows.map((row) => ({
      executionId: row.execution_id,
      sideId: row.side_id,
      turnId: row.turn_id,
      attemptId: row.attempt_id,
      fence: row.fence,
      state: row.state as TestExecutionAttemptRecord["state"],
      failureCode: row.failure_code,
      leaseExpiresAt: new Date(row.lease_expires_at),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    }));
  }

  async claimTurn(input: ClaimInput): Promise<Awaited<ReturnType<TestExecutionRepositoryPort["claimTurn"]>>> {
    return this.db.transaction().execute(async (trx) => {
      const execution = await trx.selectFrom("agent_test_executions").selectAll().where("id", "=", input.executionId).where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId).forUpdate().executeTakeFirst();
      if (!execution || execution.generation !== input.generation) return "generation_conflict";
      const sideIds = [...new Set(input.sideIds)].sort();
      const sides = await trx.selectFrom("agent_test_execution_sides").selectAll().where("execution_id", "=", input.executionId).where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId).where("id", "in", sideIds).orderBy("id").forUpdate().execute();
      if (sides.length !== sideIds.length) return "turn_conflict";
      const turn = await trx.selectFrom("agent_test_execution_turns").selectAll().where("execution_id", "=", input.executionId).where("turn_id", "=", input.turnId).forUpdate().executeTakeFirst();
      if (!turn) {
        if (input.retry) return "retry_invalid";
        // Only a running turn blocks the next one. A settled turn whose side failed (`partial`)
        // is terminal for sending: the next message proceeds, as it would in a live chat,
        // instead of a failure that repeats on retry locking the session for good.
        const running = await trx.selectFrom("agent_test_execution_turns").select("turn_id").where("execution_id", "=", input.executionId).where("state", "=", "running").executeTakeFirst();
        if (running || sides.some((side) => side.active_attempt_id !== null)) return "turn_in_progress";
        await trx.insertInto("agent_test_execution_turns").values({ execution_id: input.executionId, turn_id: input.turnId, message: listedMessage(input), input_fingerprint: input.inputFingerprint, state: "running" }).execute();
        const started = await this.startClaims(trx, sides, input, 1);
        if (input.photos) {
          if (!this.bindPhotos) throw new Error("test_execution_photo_binder_missing");
          await this.bindPhotos(trx, { workspaceId: input.workspaceId, testExecutionId: input.executionId, claim: input.photos.claim });
        }
        return started;
      }
      if (turn.input_fingerprint !== input.inputFingerprint) return "turn_conflict";
      if (!input.retry) return await this.replayCompletedClaims(trx, sides, input) ?? "turn_conflict";
      return this.recoverRetryClaim(trx, sides[0], input, turn.state);
    });
  }

  async complete(input: CompleteInput): Promise<"stale" | TestExecution> { return this.finish(input, "completed"); }
  async fail(input: FailInput): Promise<"stale" | TestExecution> { return this.finish(input, "failed"); }

  private async startClaims(trx: TransactionDb, sides: ReadonlyArray<{ id: string; active_fence: number | null; history: unknown }>, input: ClaimInput, minimumFence: number): Promise<{ claims: TestExecutionClaim[] }> {
    const claims: TestExecutionClaim[] = [];
    for (const side of sides) {
      const fence = Math.max(minimumFence, (side.active_fence ?? 0) + 1);
      const leaseExpiresAt = new Date(input.now.getTime() + input.leaseMs);
      await trx.insertInto("agent_test_execution_attempts").values({ execution_id: input.executionId, side_id: side.id, turn_id: input.turnId, attempt_id: input.attemptId, input_fingerprint: input.inputFingerprint, fence, state: "running", lease_expires_at: leaseExpiresAt, result: null, failure_code: null }).execute();
      const history = appendUser(parseHistory(side.history), input);
      await trx.updateTable("agent_test_execution_sides").set({ state: "running", retryable: false, history: toJsonb(history), active_turn_id: input.turnId, active_attempt_id: input.attemptId, active_fence: fence, updated_at: currentTimestamp() }).where("id", "=", side.id).execute();
      claims.push({ sideId: side.id, attempt: withUserMessageId({ executionId: input.executionId, sideId: side.id, turnId: input.turnId, attemptId: input.attemptId, message: input.message, inputFingerprint: input.inputFingerprint, fence, leaseExpiresAt, state: "running" }, history) });
    }
    await trx.updateTable("agent_test_execution_turns").set({ state: "running", updated_at: currentTimestamp() }).where("execution_id", "=", input.executionId).where("turn_id", "=", input.turnId).execute();
    await trx.updateTable("agent_test_executions").set({ state: "running", updated_at: currentTimestamp() }).where("id", "=", input.executionId).execute();
    return { claims };
  }

  private async replayCompletedClaims(trx: TransactionDb, sides: ReadonlyArray<{ id: string; active_attempt_id: string | null; history: unknown }>, input: ClaimInput): Promise<{ claims: TestExecutionClaim[] } | null> {
    const claims: TestExecutionClaim[] = [];
    for (const side of sides) {
      if (side.active_attempt_id !== null) return null;
      const completed = await trx.selectFrom("agent_test_execution_attempts").selectAll().where("execution_id", "=", input.executionId).where("side_id", "=", side.id).where("turn_id", "=", input.turnId).where("attempt_id", "=", input.attemptId).where("state", "=", "completed").forUpdate().executeTakeFirst();
      const result = completed ? parseResult(completed.result) : undefined;
      if (!completed || !result) return null;
      claims.push({ sideId: side.id, attempt: withUserMessageId(this.mapAttempt(completed, input.message), parseHistory(side.history)), replay: result });
    }
    return { claims };
  }

  private async recoverRetryClaim(trx: TransactionDb, side: { id: string; active_attempt_id: string | null; active_turn_id: string | null; active_fence: number | null; state: string; history: unknown }, input: ClaimInput, turnState: string): Promise<Awaited<ReturnType<TestExecutionRepositoryPort["claimTurn"]>>> {
    const requested = await trx.selectFrom("agent_test_execution_attempts").selectAll().where("execution_id", "=", input.executionId).where("side_id", "=", side.id).where("turn_id", "=", input.turnId).where("attempt_id", "=", input.attemptId).forUpdate().executeTakeFirst();
    if (requested) {
      const result = requested.state === "completed" ? parseResult(requested.result) : undefined;
      return result ? { claims: [{ sideId: side.id, attempt: withUserMessageId(this.mapAttempt(requested, input.message), parseHistory(side.history)), replay: result }] } : "attempt_conflict";
    }
    const latest = await trx.selectFrom("agent_test_execution_attempts").selectAll().where("execution_id", "=", input.executionId).where("side_id", "=", side.id).where("turn_id", "=", input.turnId).orderBy("fence", "desc").forUpdate().executeTakeFirst();
    if (!latest) return "retry_invalid";
    if (latest.state === "completed") {
      const newerActiveTurn = await trx.selectFrom("agent_test_execution_turns")
        .select("turn_id")
        .where("execution_id", "=", input.executionId)
        .where("turn_id", "!=", input.turnId)
        .where("state", "=", "running")
        .executeTakeFirst();
      const result = parseResult(latest.result);
      if (newerActiveTurn || !result || side.active_attempt_id !== null) return "attempt_conflict";
      return {
        claims: [{
          sideId: side.id,
          // This is a delivery claim: preserve durable history and result, but fence SSE to the new request identity.
          attempt: withUserMessageId({ ...this.mapAttempt(latest, input.message), attemptId: input.attemptId }, parseHistory(side.history)),
          replay: result,
        }],
      };
    }
    if (side.active_attempt_id !== null) {
      if (side.active_turn_id !== input.turnId || !this.isStaleRunningAttempt(latest, input.now)) return "turn_conflict";
      await trx.updateTable("agent_test_execution_attempts").set({ state: "failed", failure_code: "lease_expired", updated_at: currentTimestamp() }).where("execution_id", "=", input.executionId).where("side_id", "=", side.id).where("turn_id", "=", input.turnId).where("attempt_id", "=", side.active_attempt_id).execute();
    } else if (turnState !== "partial" || side.state !== "failed" || !isLatestTurn(parseHistory(side.history), input.turnId)) {
      // A failed turn a later message superseded is not retryable: its answer would land
      // after the later turn's.
      return "retry_invalid";
    }
    return this.startClaims(trx, [side], input, (side.active_fence ?? latest.fence) + 1);
  }

  /**
   * The one stuck-run recovery rule shared by an explicit retry (above) and a plain read
   * (below): an attempt still marked "running" past its lease is abandoned, most often a
   * dropped SSE connection, never a still-working provider call.
   */
  private isStaleRunningAttempt(attempt: { state: string; lease_expires_at: Date } | undefined, now: Date): boolean {
    return attempt !== undefined && attempt.state === "running" && attempt.lease_expires_at <= now;
  }

  /**
   * Self-heals on a plain read, the same terms RevisionEvalRunService.get() reclaims a stuck
   * revision-eval case on every poll: a side whose lease expired is released to "failed,
   * retryable" without requiring the client to already know it must call retry with the
   * original turnId. Unlike the eval-run path, this never re-dispatches provider work on its
   * own — test-execution work only ever runs from an explicit client-driven message/retry call.
   */
  async recoverExpiredSides(input: { workspaceId: string; agentId: string; executionId: string; now: Date }): Promise<TestExecution | null> {
    const found = await this.db.transaction().execute(async (trx) => {
      const execution = await trx.selectFrom("agent_test_executions").selectAll().where("id", "=", input.executionId).where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId).forUpdate().executeTakeFirst();
      if (!execution) return false;
      const sides = await trx.selectFrom("agent_test_execution_sides").select(["id", "active_turn_id", "active_attempt_id"]).where("execution_id", "=", input.executionId).where("active_attempt_id", "is not", null).forUpdate().execute();
      const recoveredTurnIds = new Set<string>();
      for (const side of sides) {
        const attempt = await trx.selectFrom("agent_test_execution_attempts").select(["state", "lease_expires_at"]).where("execution_id", "=", input.executionId).where("side_id", "=", side.id).where("turn_id", "=", side.active_turn_id!).where("attempt_id", "=", side.active_attempt_id!).forUpdate().executeTakeFirst();
        if (!this.isStaleRunningAttempt(attempt, input.now)) continue;
        await trx.updateTable("agent_test_execution_attempts").set({ state: "failed", failure_code: "lease_expired", updated_at: currentTimestamp() }).where("execution_id", "=", input.executionId).where("side_id", "=", side.id).where("turn_id", "=", side.active_turn_id!).where("attempt_id", "=", side.active_attempt_id!).execute();
        await trx.updateTable("agent_test_execution_sides").set({ state: "failed", retryable: true, active_turn_id: null, active_attempt_id: null, active_fence: null, updated_at: currentTimestamp() }).where("id", "=", side.id).execute();
        recoveredTurnIds.add(side.active_turn_id!);
      }
      for (const turnId of recoveredTurnIds) await this.syncAggregateState(trx, input.executionId, turnId);
      return true;
    });
    if (!found) return null;
    return this.find({ workspaceId: input.workspaceId, agentId: input.agentId, executionId: input.executionId });
  }

  private async finish(input: CompleteInput | FailInput, state: "completed" | "failed"): Promise<"stale" | TestExecution> {
    const changed = await this.db.transaction().execute(async (trx) => {
      const execution = await trx.selectFrom("agent_test_executions").selectAll().where("id", "=", input.executionId).where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId).forUpdate().executeTakeFirst();
      if (!execution) return false;
      const side = await trx.selectFrom("agent_test_execution_sides").selectAll().where("id", "=", input.sideId).where("execution_id", "=", input.executionId).where("workspace_id", "=", input.workspaceId).where("agent_id", "=", input.agentId).forUpdate().executeTakeFirst();
      if (!side || side.active_turn_id !== input.turnId || side.active_attempt_id !== input.attemptId || side.active_fence !== input.fence) return false;
      const attempt = await trx.selectFrom("agent_test_execution_attempts").selectAll().where("execution_id", "=", input.executionId).where("side_id", "=", input.sideId).where("turn_id", "=", input.turnId).where("attempt_id", "=", input.attemptId).forUpdate().executeTakeFirst();
      if (!attempt || attempt.state !== "running" || attempt.fence !== input.fence) return false;
      const result = "result" in input ? input.result : undefined;
      await trx.updateTable("agent_test_execution_attempts").set({ state, result: result ? toJsonb(result) : null, failure_code: "code" in input ? input.code : null, lease_expires_at: input.now, updated_at: currentTimestamp() }).where("execution_id", "=", input.executionId).where("side_id", "=", input.sideId).where("turn_id", "=", input.turnId).where("attempt_id", "=", input.attemptId).execute();
      await trx.updateTable("agent_test_execution_sides").set({ state, retryable: state === "failed", history: toJsonb(state === "completed" && result ? appendAssistant(parseHistory(side.history), input as CompleteInput) : parseHistory(side.history)), continuation: state === "completed" && result ? toJsonb(result.continuation) : side.continuation, active_turn_id: null, active_attempt_id: null, active_fence: null, updated_at: currentTimestamp() }).where("id", "=", side.id).execute();
      await this.syncAggregateState(trx, input.executionId, input.turnId);
      return true;
    });
    if (!changed) return "stale";
    return (await this.find({ workspaceId: input.workspaceId, agentId: input.agentId, executionId: input.executionId })) ?? "stale";
  }

  /** Recomputes execution/turn state from current side states. Shared so a settle (above) and
   * a lease-expiry recovery (above) never disagree on how sides roll up. */
  private async syncAggregateState(trx: TransactionDb, executionId: string, turnId: string): Promise<void> {
    const allSides = await trx.selectFrom("agent_test_execution_sides").select("state").where("execution_id", "=", executionId).execute();
    const executionState: TestExecutionState = allSides.every((item) => item.state === "completed") ? "completed" : allSides.some((item) => item.state === "running" || item.state === "ready") ? "running" : "partial";
    const turnState = executionState === "completed" ? "completed" : executionState === "running" ? "running" : "partial";
    await trx.updateTable("agent_test_execution_turns").set({ state: turnState, updated_at: currentTimestamp() }).where("execution_id", "=", executionId).where("turn_id", "=", turnId).execute();
    await trx.updateTable("agent_test_executions").set({ state: executionState, updated_at: currentTimestamp() }).where("id", "=", executionId).execute();
  }

  private mapAttempt(row: { execution_id: string; side_id: string; turn_id: string; attempt_id: string; input_fingerprint: string; fence: number; lease_expires_at: Date; state: string; result: unknown }, message: string): TestExecutionAttempt {
    return { executionId: row.execution_id, sideId: row.side_id, turnId: row.turn_id, attemptId: row.attempt_id, message, inputFingerprint: row.input_fingerprint, fence: row.fence, leaseExpiresAt: new Date(row.lease_expires_at), state: row.state as TestExecutionAttempt["state"], result: parseResult(row.result) };
  }
}
