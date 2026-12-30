import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { ConversationTrace } from "@radioso/conversation-contract";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { isRoutineStepReplyTurn } from "../../../src/modules/chat/services/routines/visitorMessageMarks.js";
import { Database } from "../../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "../support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const BACKFILL_SQL = await readFile(
  fileURLToPath(new URL("../../../scripts/backfillRoutineStepReplies.sql", import.meta.url)),
  "utf8",
);

type Stages = ConversationTrace["stages"];

const routineStage = (kind: string, status: "applied" | "rejected" = "applied"): Stages[number] =>
  ({ id: `${kind}:booking`, kind, status, outputs: { routineId: "booking" } });
const MESSAGE_STAGE = { id: "message", kind: "message", status: "applied" } as Stages[number];
const ASSESSED_COVERAGE = {
  id: "answer_coverage_head",
  kind: "answer_coverage_head",
  status: "applied",
  outputs: { availability: "assessed" },
} as Stages[number];
const lookupStage = (askedBy: "step" | "visitor", outcome: string): Stages[number] =>
  ({ id: `routine_step_lookup:${askedBy}`, kind: "routine_step_lookup", status: "applied", outputs: { askedBy, outcome, excerptCount: 0 } });

/** Turns the live rule reads, with what it decides for each, so the backfill is held to the same answers. */
const TURNS: ReadonlyArray<{ name: string; stages: Stages; answerOutcome: string; citationCount?: number; stepReply: boolean }> = [
  { name: "a question a routine step answered with citations", stages: [MESSAGE_STAGE, routineStage("routine_resume")], answerOutcome: "non_retrieval_response", citationCount: 2, stepReply: false },
  { name: "a reply to a running routine's step", stages: [MESSAGE_STAGE, routineStage("routine_resume")], answerOutcome: "non_retrieval_response", stepReply: true },
  { name: "a correction after the routine finished", stages: [MESSAGE_STAGE, routineStage("routine_slot_correction")], answerOutcome: "non_retrieval_response", stepReply: true },
  { name: "a correction the routine rejected", stages: [MESSAGE_STAGE, routineStage("routine_slot_correction", "rejected")], answerOutcome: "non_retrieval_response", stepReply: false },
  { name: "a question the running routine answered from content", stages: [MESSAGE_STAGE, routineStage("routine_resume")], answerOutcome: "grounded_success", stepReply: false },
  { name: "a turn that assessed an answer's coverage", stages: [MESSAGE_STAGE, ASSESSED_COVERAGE, routineStage("routine_resume")], answerOutcome: "non_retrieval_response", stepReply: false },
  { name: "the message that starts a routine", stages: [MESSAGE_STAGE, routineStage("routine_activate")], answerOutcome: "non_retrieval_response", stepReply: false },
  { name: "a question a step's search found nothing for", stages: [MESSAGE_STAGE, routineStage("routine_resume"), lookupStage("visitor", "empty")], answerOutcome: "non_retrieval_response", stepReply: false },
  { name: "a reply whose step then searched for its own fact", stages: [MESSAGE_STAGE, routineStage("routine_resume"), lookupStage("step", "found")], answerOutcome: "grounded_success", citationCount: 1, stepReply: true },
  { name: "a question a step's search did not settle, whose step then searched for its own fact", stages: [MESSAGE_STAGE, routineStage("routine_resume"), lookupStage("visitor", "unsettled"), lookupStage("step", "found")], answerOutcome: "grounded_success", citationCount: 1, stepReply: false },
  { name: "a turn no routine took", stages: [MESSAGE_STAGE], answerOutcome: "non_retrieval_response", stepReply: false },
];

describeIntegration("routine step reply backfill (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();

  const recordTurn = async (input: {
    workspace?: string;
    stages: Stages;
    answerOutcome: string;
    citationCount?: number;
    daysAgo?: number;
    eventType?: "chat.answer" | "chat.suspended";
    marked?: boolean;
  }): Promise<string> => {
    const workspace = input.workspace ?? workspaceId;
    const conversationId = randomUUID();
    const messageId = randomUUID();
    await database.query("INSERT INTO conversations (id, workspace_id) VALUES ($1, $2)", [conversationId, workspace]);
    await database.query(
      `INSERT INTO messages (id, conversation_id, role, content, workspace_id, metadata_json)
       VALUES ($1, $2, 'user', 'irrelevant', $3, $4)`,
      [messageId, conversationId, workspace, JSON.stringify(input.marked ? { routineStepReply: true } : {})],
    );
    await database.query(
      "INSERT INTO message_facets (message_id, workspace_id, facet_text, prompt_version) VALUES ($1, $2, 'a facet', 'v1')",
      [messageId, workspace],
    );
    const spine = { traceId: "conversation-turn", startedAt: "2026-01-01T00:00:00.000Z", stages: input.stages };
    await database.query(
      `INSERT INTO audit_events (id, account_id, workspace_id, event_type, event_status, metadata_json, created_at)
       VALUES ($1, $2, $3, $4, 'success', $5, now() - make_interval(days => $6))`,
      [
        randomUUID(),
        accountId,
        workspace,
        input.eventType ?? "chat.answer",
        JSON.stringify({
          conversationId,
          userMessageId: messageId,
          answerOutcome: input.answerOutcome,
          citationCount: input.citationCount ?? 0,
          turnTrace: { version: 2, spine },
        }),
        input.daysAgo ?? 1,
      ],
    );
    return messageId;
  };

  /** Runs the backfill file the way the db-support job does: one session, the settings set first. */
  const runBackfill = async (settings: { workspace?: string; days?: number; readOnly?: boolean }): Promise<string[]> => {
    const client = new pg.Client({ connectionString: integrationDatabaseUrl });
    const notices: string[] = [];
    client.on("notice", (notice) => notices.push(notice.message ?? ""));
    await client.connect();
    try {
      await client.query("SELECT set_config('radioso_backfill.workspace_id', $1, false)", [settings.workspace ?? workspaceId]);
      if (settings.days !== undefined) {
        await client.query("SELECT set_config('radioso_backfill.days', $1, false)", [String(settings.days)]);
      }
      if (settings.readOnly) await client.query("SET default_transaction_read_only = on");
      await client.query(BACKFILL_SQL);
    } finally {
      await client.end();
    }
    return notices;
  };

  const isMarked = async (messageId: string): Promise<boolean> => {
    const row = await database.queryOne<{ marked: boolean }>(
      "SELECT metadata_json @> '{\"routineStepReply\": true}'::jsonb AS marked FROM messages WHERE id = $1",
      [messageId],
    );
    return row.marked;
  };

  const hasFacet = async (messageId: string): Promise<boolean> => {
    const rows = await database.query("SELECT 1 FROM message_facets WHERE message_id = $1", [messageId]);
    return rows.length > 0;
  };

  beforeAll(async () => {
    await database.query(
      "INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)",
      [accountId, "Routine Step Reply Backfill Test", `routine-step-backfill-${accountId}@example.com`, "hash"],
    );
    for (const id of [workspaceId, otherWorkspaceId]) {
      await database.query(
        "INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)",
        [id, accountId, "Routine Step Reply Backfill Workspace", `routine-step-backfill-${id}`],
      );
    }
  });

  beforeEach(async () => {
    for (const id of [workspaceId, otherWorkspaceId]) {
      await database.query("DELETE FROM audit_events WHERE workspace_id = $1", [id]);
      await database.query("DELETE FROM message_facets WHERE workspace_id = $1", [id]);
      await database.query("DELETE FROM messages WHERE workspace_id = $1", [id]);
      await database.query("DELETE FROM conversations WHERE workspace_id = $1", [id]);
    }
  });

  afterAll(async () => {
    for (const id of [workspaceId, otherWorkspaceId]) {
      await database.query("DELETE FROM audit_events WHERE workspace_id = $1", [id]).catch(() => undefined);
    }
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("marks the messages the live rule marks, and deletes their facets", async () => {
    const recorded = await Promise.all(TURNS.map(async (turn) => ({ turn, messageId: await recordTurn(turn) })));

    await runBackfill({});

    for (const { turn, messageId } of recorded) {
      const liveRule = isRoutineStepReplyTurn({
        trace: { traceId: "conversation-turn", startedAt: "2026-01-01T00:00:00.000Z", stages: turn.stages },
        answerOutcome: turn.answerOutcome,
        citationCount: turn.citationCount ?? 0,
      });
      expect({ turn: turn.name, liveRule, marked: await isMarked(messageId), facet: await hasFacet(messageId) })
        .toEqual({ turn: turn.name, liveRule: turn.stepReply, marked: turn.stepReply, facet: !turn.stepReply });
    }
  });

  it("reads a turn that waits on a decision like one that answered", async () => {
    const messageId = await recordTurn({
      stages: [MESSAGE_STAGE, routineStage("routine_resume")],
      answerOutcome: "non_retrieval_response",
      eventType: "chat.suspended",
    });

    await runBackfill({});

    expect(await isMarked(messageId)).toBe(true);
  });

  it("prints the counts and writes nothing in a read-only session", async () => {
    const stepReply = await recordTurn({ stages: [MESSAGE_STAGE, routineStage("routine_resume")], answerOutcome: "non_retrieval_response" });
    await recordTurn({ stages: [MESSAGE_STAGE, routineStage("routine_resume")], answerOutcome: "non_retrieval_response", marked: true });
    const question = await recordTurn({ stages: [MESSAGE_STAGE, routineStage("routine_resume")], answerOutcome: "grounded_success" });

    const notices = await runBackfill({ readOnly: true });

    expect(notices).toEqual(["routine step replies: 1 to mark, 1 already marked; facets: 2 to delete; dry run, nothing written"]);
    expect(await isMarked(stepReply)).toBe(false);
    expect(await hasFacet(stepReply)).toBe(true);
    expect(await hasFacet(question)).toBe(true);
  });

  it("marks nothing new when it runs again", async () => {
    await recordTurn({ stages: [MESSAGE_STAGE, routineStage("routine_resume")], answerOutcome: "non_retrieval_response" });

    const first = await runBackfill({});
    const second = await runBackfill({});

    expect(first).toEqual(["routine step replies: 1 marked, 0 already marked; facets: 1 deleted"]);
    expect(second).toEqual(["routine step replies: 0 marked, 1 already marked; facets: 0 deleted"]);
  });

  it("reads the last 61 days of turns unless given more", async () => {
    const older = await recordTurn({
      stages: [MESSAGE_STAGE, routineStage("routine_resume")],
      answerOutcome: "non_retrieval_response",
      daysAgo: 70,
    });

    await runBackfill({});
    expect(await isMarked(older)).toBe(false);

    await runBackfill({ days: 90 });
    expect(await isMarked(older)).toBe(true);
  });

  it("leaves other workspaces alone when given one", async () => {
    const elsewhere = await recordTurn({
      workspace: otherWorkspaceId,
      stages: [MESSAGE_STAGE, routineStage("routine_resume")],
      answerOutcome: "non_retrieval_response",
    });

    await runBackfill({ workspace: workspaceId });

    expect(await isMarked(elsewhere)).toBe(false);
    expect(await hasFacet(elsewhere)).toBe(true);
  });
});
