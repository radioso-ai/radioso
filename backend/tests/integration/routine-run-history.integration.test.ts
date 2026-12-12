import { randomUUID } from "node:crypto";

import type { ConversationRoutineStore, Routine, RoutineRunStart, RoutineState } from "@radioso/conversation-contract";
import { afterAll, describe, expect, it } from "vitest";

import { withWorkspaceEvents } from "../../src/app/composition/workspaceEventLog.js";
import { AccountRepository } from "../../src/db/repositories/accountRepository.js";
import { ConversationActivityRepository } from "../../src/db/repositories/conversationActivityRepository.js";
import { ConversationRepository } from "../../src/db/repositories/conversationRepository.js";
import { RoutineStateRepository, RoutineStateRetention } from "../../src/db/repositories/routineStateRepository.js";
import { postgresWorkspaceEventRecorder } from "../../src/db/repositories/workspaceEventLogRepository.js";
import { WorkspaceRepository } from "../../src/db/repositories/workspaceRepository.js";
import { PostgresAssistantTurnPersistence } from "../../src/modules/chat/infra/postgresAssistantTurnPersistence.js";
import { DeferredRoutineStore, type CapturedRoutineTransition } from "../../src/modules/chat/services/routines/deferredRoutineStore.js";
import type { RoutineRunClose, RoutineRunStartSource } from "../../src/shared/domain/routineRun.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

interface RunRow {
  execution_id: string;
  workspace_id: string;
  conversation_id: string;
  channel: string | null;
  routine_id: string;
  agent_revision_id: string | null;
  start_source: string;
  repeat: boolean;
  path: string[];
  last_step_id: string | null;
  outcome: string | null;
  started_at: Date;
  ended_at: Date | null;
  updated_at: Date;
}

describeIntegration("routine run history (Postgres, #2031)", () => {
  const database = new Database(integrationDatabaseUrl);
  const recorder = postgresWorkspaceEventRecorder;
  const conversations = new ConversationRepository(database.kysely, recorder);
  const closes: RoutineRunClose[] = [];
  const observer = { closed: (close: RoutineRunClose) => { closes.push(close); } };
  const persistence = new PostgresAssistantTurnPersistence(
    database.kysely,
    withWorkspaceEvents(new ConversationActivityRepository(database.kysely)),
    recorder,
    60_000,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    observer,
  );
  const seededAccountIds: string[] = [];

  afterAll(async () => {
    if (seededAccountIds.length > 0) {
      await database.query("DELETE FROM accounts WHERE id = ANY($1::uuid[])", [seededAccountIds]);
    }
    await database.close().catch(() => undefined);
  });

  const booking: Routine = {
    id: "booking",
    rootStepId: "ask_guests",
    steps: [
      { id: "ask_guests", kind: "chat" },
      { id: "ask_email", kind: "chat" },
      { id: "done", kind: "terminal", metadata: { terminalKind: "complete" } },
    ],
    transitions: [],
    slots: [
      { id: "slot-guests", key: "guests", type: "number", required: true },
      { id: "slot-email", key: "email", type: "email", required: true },
    ],
  };
  const callback: Routine = { ...booking, id: "callback" };

  const seedConversation = async (): Promise<{ workspaceId: string; conversationId: string; revisionId: string }> => {
    const account = await new AccountRepository(database.kysely).create({
      name: "Runs",
      email: `runs-${randomUUID()}@bookings.example`,
      passwordHash: "hash",
    });
    seededAccountIds.push(account.id);
    const workspace = await new WorkspaceRepository(database.kysely).create(account.id, "Runs Workspace");
    const agentId = randomUUID();
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, 'Front desk')", [agentId, workspace.id]);
    const [revision] = await database.query<{ id: string }>(
      `INSERT INTO agent_revisions (id, agent_id, workspace_id, snapshot, source_draft_generation, published_at, published_version)
       VALUES ($1, $2, $3, '{}'::jsonb, 1, now(), 1) RETURNING id`,
      [randomUUID(), agentId, workspace.id],
    );
    const conversation = await conversations.create({
      workspaceId: workspace.id,
      agentId,
      agentRevisionId: revision.id,
      sourceChannel: "website_embed",
    });
    return { workspaceId: workspace.id, conversationId: conversation.id, revisionId: revision.id };
  };

  /** The transition a turn captures when the engine saves `state`, started as `start` says, on a pass recording `source`. */
  const captured = async (
    state: RoutineState,
    options: { start?: RoutineRunStart; source?: RoutineRunStartSource; endedBefore?: RoutineState[] } = {},
  ): Promise<CapturedRoutineTransition | null> => {
    const inner: ConversationRoutineStore = {
      loadActive: async () => null,
      loadCompleted: async () => options.endedBefore ?? [],
      save: async () => {},
      clear: async () => {},
    };
    const store = new DeferredRoutineStore(inner, undefined, [booking, callback], options.source);
    await store.loadCompleted({ sessionId: state.sessionId });
    await (options.start ? store.save(state, options.start) : store.save(state));
    return store.getTransition();
  };

  const commit = async (workspaceId: string, conversationId: string, routineStateTransition: CapturedRoutineTransition | null) => {
    const receipt = await persistence.completeAssistantTurn({
      workspaceId,
      conversationId,
      routineStateTransition,
      assistantMessage: { id: randomUUID(), conversationId, workspaceId, role: "assistant", content: "Noted." },
      auditEvent: { eventType: "chat.answer", eventStatus: "success", workspaceId, metadata: { conversationId } },
    });
    receipt.afterCommit?.();
  };

  const runOf = async (executionId: string): Promise<RunRow | undefined> =>
    (await database.query<RunRow>("SELECT * FROM routine_runs WHERE execution_id = $1", [executionId]))[0];

  const active = (conversationId: string, executionId: string, path: string[], routineId = "booking"): RoutineState => ({
    sessionId: conversationId,
    routineId,
    executionId,
    path,
    variables: { guests: 2 },
    status: "active",
  });

  const ended = (conversationId: string, executionId: string, path: string[], terminalKind: string): RoutineState => ({
    ...active(conversationId, executionId, path),
    variables: { guests: 2, email: "ada@guests.example" },
    status: "completed",
    metadata: { terminalKind, terminalStepId: path.at(-1) },
  });

  /** Ages the conversation's routine state row as if its last write were `at`, and past its expiry. */
  const ageState = async (conversationId: string, at: string, expired = true): Promise<void> => {
    await database.query(
      `UPDATE routine_states SET updated_at = $2::timestamptz, expires_at = CASE WHEN $3 THEN $2::timestamptz + interval '30 minutes' ELSE expires_at END
        WHERE session_id = $1`,
      [conversationId, at, expired],
    );
  };

  describe("in the turn's transaction", () => {
    it("opens a run when a turn starts one, with where and how it started", async () => {
      const { workspaceId, conversationId, revisionId } = await seedConversation();
      const executionId = randomUUID();

      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests"]), { start: "activator", source: "visitor_request" }));

      expect(await runOf(executionId)).toMatchObject({
        workspace_id: workspaceId,
        conversation_id: conversationId,
        channel: "website_embed",
        routine_id: "booking",
        agent_revision_id: revisionId,
        start_source: "visitor_request",
        repeat: false,
        path: ["ask_guests"],
        last_step_id: null,
        outcome: null,
        ended_at: null,
      });
    });

    it("moves the run along its path and closes it with the outcome and last step of its ending", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const executionId = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests"]), { start: "activator", source: "no_answer" }));
      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests", "ask_email"]), { source: "visitor_request" }));

      expect(await runOf(executionId)).toMatchObject({ path: ["ask_guests", "ask_email"], start_source: "no_answer", ended_at: null });

      closes.length = 0;
      await commit(workspaceId, conversationId, await captured(ended(conversationId, executionId, ["ask_guests", "ask_email", "done"], "complete")));

      const run = await runOf(executionId);
      expect(run).toMatchObject({ path: ["ask_guests", "ask_email", "done"], last_step_id: "done", outcome: "complete" });
      expect(run?.ended_at).toBeInstanceOf(Date);
      expect(closes).toEqual([{ outcome: "complete", closedBy: "ending", count: 1 }]);
    });

    it("leaves the outcome alone when a correction saves the ended run again", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const executionId = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests"]), { start: "activator", source: "visitor_request" }));
      // Stuck on the step it was on: the stored state names no ending of its own.
      await commit(workspaceId, conversationId, await captured(ended(conversationId, executionId, ["ask_guests", "ask_email"], "stuck")));
      const closed = await runOf(executionId);
      expect(closed).toMatchObject({ outcome: "stuck", last_step_id: "ask_email" });

      const [stored] = await new RoutineStateRepository(database.kysely).loadCompleted({ sessionId: conversationId });
      const corrected = { ...stored, variables: { ...stored.variables, guests: 3 } };
      closes.length = 0;
      await commit(workspaceId, conversationId, await captured(corrected, { endedBefore: [stored] }));

      const after = await runOf(executionId);
      expect(after).toMatchObject({ outcome: "stuck", last_step_id: "ask_email", path: ["ask_guests", "ask_email"] });
      expect(after?.ended_at?.getTime()).toBe(closed?.ended_at?.getTime());
      expect(closes).toEqual([]);
    });

    it("reopens a run the re-entry gate resumes, keeping when and how it started, and closes it again at its next ending", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const executionId = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests"]), { start: "activator", source: "direct_invocation" }));
      await commit(workspaceId, conversationId, await captured(ended(conversationId, executionId, ["ask_guests", "done"], "complete")));
      const first = await runOf(executionId);

      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_email"]), { start: "reentry_gate", source: "visitor_request" }));

      const reopened = await runOf(executionId);
      expect(reopened).toMatchObject({ start_source: "direct_invocation", repeat: false, path: ["ask_email"], outcome: null, last_step_id: null, ended_at: null });
      expect(reopened?.started_at.getTime()).toBe(first?.started_at.getTime());

      await commit(workspaceId, conversationId, await captured(ended(conversationId, executionId, ["ask_email", "done"], "handoff")));
      expect(await runOf(executionId)).toMatchObject({ outcome: "handoff", last_step_id: "done", path: ["ask_email", "done"] });
    });

    it("marks a run a repeat when the conversation already closed a run of the same routine", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const first = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, first, ["ask_guests"]), { start: "activator", source: "visitor_request" }));
      await commit(workspaceId, conversationId, await captured(ended(conversationId, first, ["ask_guests", "done"], "complete")));

      const other = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, other, ["ask_guests"], "callback"), { start: "activator", source: "no_answer" }));
      await commit(workspaceId, conversationId, await captured(ended(conversationId, other, ["ask_guests", "done"], "complete")));
      const again = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, again, ["ask_guests"]), { start: "reentry_gate", source: "visitor_request" }));

      expect(await runOf(other)).toMatchObject({ repeat: false });
      expect(await runOf(again)).toMatchObject({ repeat: true, start_source: "visitor_request" });
    });

    it("closes the open run a new run's state replaces as abandoned when the run last moved", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const left = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, left, ["ask_guests", "ask_email"]), { start: "activator", source: "visitor_request" }));
      // The visitor walked away; the row expired, and the sweep has not reached it yet.
      await ageState(conversationId, "2026-12-01T10:00:00Z");
      await database.query("UPDATE routine_runs SET updated_at = '2026-12-01T10:00:00Z' WHERE execution_id = $1", [left]);

      closes.length = 0;
      const next = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, next, ["ask_guests"], "callback"), { start: "activator", source: "visitor_request" }));

      const abandoned = await runOf(left);
      expect(abandoned).toMatchObject({ outcome: "abandoned", last_step_id: "ask_email", path: ["ask_guests", "ask_email"] });
      expect(abandoned?.ended_at?.toISOString()).toBe("2026-12-01T10:00:00.000Z");
      expect(await runOf(next)).toMatchObject({ outcome: null, ended_at: null });
      expect(closes).toEqual([{ outcome: "abandoned", closedBy: "replacement", count: 1 }]);
    });

    it("closes every other open run of the conversation when a new run saves, its state row gone or not", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const left = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, left, ["ask_guests"]), { start: "activator", source: "visitor_request" }));
      // Its row went without closing it, so no state row names it any more.
      await database.query("DELETE FROM routine_states WHERE session_id = $1", [conversationId]);

      closes.length = 0;
      const next = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, next, ["ask_guests"], "callback"), { start: "activator", source: "visitor_request" }));

      expect(await runOf(left)).toMatchObject({ outcome: "abandoned", last_step_id: "ask_guests" });
      expect(await runOf(next)).toMatchObject({ outcome: null, ended_at: null });
      expect(closes).toEqual([{ outcome: "abandoned", closedBy: "replacement", count: 1 }]);
    });

    it("closes the conversation's open runs as abandoned when a turn clears its routine state", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const executionId = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests", "ask_email"]), { start: "activator", source: "visitor_request" }));

      closes.length = 0;
      await commit(workspaceId, conversationId, { kind: "clear", sessionId: conversationId });

      expect(await runOf(executionId)).toMatchObject({ outcome: "abandoned", last_step_id: "ask_email" });
      expect(await database.query("SELECT 1 FROM routine_states WHERE session_id = $1", [conversationId])).toEqual([]);
      expect(closes).toEqual([{ outcome: "abandoned", closedBy: "clear", count: 1 }]);
    });

    it("never touches a run of another conversation that a save names", async () => {
      const owner = await seedConversation();
      const executionId = randomUUID();
      await commit(owner.workspaceId, owner.conversationId, await captured(active(owner.conversationId, executionId, ["ask_guests"]), { start: "activator", source: "visitor_request" }));
      const before = await runOf(executionId);

      const other = await seedConversation();
      await commit(other.workspaceId, other.conversationId, await captured(active(other.conversationId, executionId, ["ask_email"]), { start: "reentry_gate", source: "no_answer" }));
      await commit(other.workspaceId, other.conversationId, await captured(ended(other.conversationId, executionId, ["ask_email", "done"], "handoff")));
      await database.query("UPDATE routine_states SET expires_at = '2026-12-01T10:00:00Z' WHERE session_id = $1", [other.conversationId]);
      await new RoutineStateRetention(database.kysely, observer).enforce({ now: new Date(), limit: 1_000 });

      const after = await runOf(executionId);
      expect(after).toMatchObject({ conversation_id: owner.conversationId, path: ["ask_guests"], start_source: "visitor_request", outcome: null, ended_at: null });
      expect(after?.updated_at.getTime()).toBe(before?.updated_at.getTime());
    });

    it("leaves a closed run alone when a new run replaces its row", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const done = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, done, ["ask_guests"]), { start: "activator", source: "visitor_request" }));
      await commit(workspaceId, conversationId, await captured(ended(conversationId, done, ["ask_guests", "done"], "complete")));
      const closed = await runOf(done);

      await commit(workspaceId, conversationId, await captured(active(conversationId, randomUUID(), ["ask_guests"]), { start: "reentry_gate", source: "visitor_request" }));

      const after = await runOf(done);
      expect(after).toMatchObject({ outcome: "complete", last_step_id: "done" });
      expect(after?.ended_at?.getTime()).toBe(closed?.ended_at?.getTime());
    });

    it("records no run a turn without a start source starts, as a safe-test probe's", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const executionId = randomUUID();

      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests"]), { start: "activator" }));
      await commit(workspaceId, conversationId, await captured(ended(conversationId, executionId, ["ask_guests", "done"], "complete")));

      expect(await runOf(executionId)).toBeUndefined();
      const [state] = await database.query<{ execution_id: string }>("SELECT execution_id FROM routine_states WHERE session_id = $1", [conversationId]);
      expect(state?.execution_id).toBe(executionId);
    });

    it("goes with its conversation", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const executionId = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests"]), { start: "activator", source: "visitor_request" }));

      await database.query("DELETE FROM conversations WHERE id = $1", [conversationId]);

      expect(await runOf(executionId)).toBeUndefined();
    });
  });

  describe("the retention sweep", () => {
    it("closes the open runs of the rows it deletes as abandoned when each row last moved, and leaves closed runs alone", async () => {
      const left = await seedConversation();
      const leftRun = randomUUID();
      await commit(left.workspaceId, left.conversationId, await captured(active(left.conversationId, leftRun, ["ask_guests", "ask_email"]), { start: "activator", source: "visitor_request" }));
      await ageState(left.conversationId, "2026-12-02T09:15:00Z");

      const finished = await seedConversation();
      const finishedRun = randomUUID();
      await commit(finished.workspaceId, finished.conversationId, await captured(active(finished.conversationId, finishedRun, ["ask_guests"]), { start: "activator", source: "visitor_request" }));
      await commit(finished.workspaceId, finished.conversationId, await captured(ended(finished.conversationId, finishedRun, ["ask_guests", "done"], "complete")));
      const finishedClosed = await runOf(finishedRun);
      await ageState(finished.conversationId, "2026-12-02T09:30:00Z");

      const waiting = await seedConversation();
      const waitingRun = randomUUID();
      await commit(waiting.workspaceId, waiting.conversationId, await captured(
        { ...active(waiting.conversationId, waitingRun, ["ask_guests"]), status: "suspended" },
        { start: "activator", source: "visitor_request" },
      ));
      // An approval wait nobody decided, in a conversation silent for longer than the idle rule.
      await database.query("UPDATE routine_states SET updated_at = '2026-08-01T08:00:00Z' WHERE session_id = $1", [waiting.conversationId]);
      await database.query("UPDATE conversations SET updated_at = '2026-08-01T08:00:00Z' WHERE id = $1", [waiting.conversationId]);
      await database.query("UPDATE messages SET created_at = '2026-08-01T08:00:00Z' WHERE conversation_id = $1", [waiting.conversationId]);

      const legacy = await seedConversation();
      await database.query(
        `INSERT INTO routine_states (session_id, routine_id, status, expires_at, updated_at)
         VALUES ($1, 'booking', 'active', '2026-12-02T10:00:00Z', '2026-12-02T09:30:00Z')`,
        [legacy.conversationId],
      );

      closes.length = 0;
      const deleted = await new RoutineStateRetention(database.kysely, observer).enforce({ now: new Date(), limit: 1_000 });

      expect(deleted).toBeGreaterThanOrEqual(4);
      for (const conversation of [left, finished, waiting, legacy]) {
        expect(await database.query("SELECT 1 FROM routine_states WHERE session_id = $1", [conversation.conversationId])).toEqual([]);
      }
      const leftClosed = await runOf(leftRun);
      expect(leftClosed).toMatchObject({ outcome: "abandoned", last_step_id: "ask_email" });
      expect(leftClosed?.ended_at?.toISOString()).toBe("2026-12-02T09:15:00.000Z");
      const waitingClosed = await runOf(waitingRun);
      expect(waitingClosed).toMatchObject({ outcome: "abandoned", last_step_id: "ask_guests" });
      expect(waitingClosed?.ended_at?.toISOString()).toBe("2026-08-01T08:00:00.000Z");
      const finishedAfter = await runOf(finishedRun);
      expect(finishedAfter).toMatchObject({ outcome: "complete", last_step_id: "done" });
      expect(finishedAfter?.ended_at?.getTime()).toBe(finishedClosed?.ended_at?.getTime());
      const swept = closes.filter((close) => close.closedBy === "sweep");
      expect(swept).toHaveLength(1);
      expect(swept[0]).toMatchObject({ outcome: "abandoned" });
      expect(swept[0].count).toBeGreaterThanOrEqual(2);
    });

    it("leaves the run it closed open to the turn that was still walking it, which closes it with its ending", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const executionId = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests"]), { start: "activator", source: "visitor_request" }));
      const sweepNow = async () => {
        await ageState(conversationId, "2026-12-03T11:00:00Z");
        await new RoutineStateRetention(database.kysely, observer).enforce({ now: new Date(), limit: 1_000 });
        expect(await runOf(executionId)).toMatchObject({ outcome: "abandoned" });
      };

      // Turns that loaded the run before the sweep closed it commit after it.
      await sweepNow();
      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests", "ask_email"])));
      expect(await runOf(executionId)).toMatchObject({ path: ["ask_guests", "ask_email"], outcome: null, last_step_id: null, ended_at: null });

      await sweepNow();
      closes.length = 0;
      await commit(workspaceId, conversationId, await captured(ended(conversationId, executionId, ["ask_guests", "ask_email", "done"], "complete")));

      expect(await runOf(executionId)).toMatchObject({ outcome: "complete", last_step_id: "done", path: ["ask_guests", "ask_email", "done"] });
      expect(closes).toEqual([{ outcome: "complete", closedBy: "ending", count: 1 }]);
    });

    it("keeps a run open while its row is not due", async () => {
      const { workspaceId, conversationId } = await seedConversation();
      const executionId = randomUUID();
      await commit(workspaceId, conversationId, await captured(active(conversationId, executionId, ["ask_guests"]), { start: "activator", source: "visitor_request" }));

      await new RoutineStateRetention(database.kysely, observer).enforce({ now: new Date(), limit: 1_000 });

      expect(await runOf(executionId)).toMatchObject({ outcome: null, ended_at: null });
    });
  });
});
