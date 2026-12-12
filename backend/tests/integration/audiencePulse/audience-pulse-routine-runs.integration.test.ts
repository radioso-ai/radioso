import { randomUUID } from "node:crypto";

import { routineDefinitionDraftInputSchema } from "@radioso/routine-definition";
import { sql, type Transaction } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AccountRepository } from "../../../src/db/repositories/accountRepository.js";
import { AgentRevisionRuntimeRepository } from "../../../src/db/repositories/agentRevisionRuntimeRepository.js";
import { AudiencePulseHistoryHorizonRepository } from "../../../src/db/repositories/audiencePulseHistoryHorizonRepository.js";
import { RoutineRunReportRepository, RoutineRunRepository } from "../../../src/db/repositories/routineRunRepository.js";
import { WorkspaceRepository } from "../../../src/db/repositories/workspaceRepository.js";
import { Database } from "../../../src/shared/infra/database.js";
import type { DB } from "../../../src/shared/infra/kysely/schema.js";
import { resolveIntegrationDatabase } from "../support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const PERIOD_START = new Date("2026-11-01T00:00:00.000Z");
const PERIOD_END = new Date("2026-12-01T00:00:00.000Z");
const at = (iso: string) => new Date(iso);

/** A routine as a release's snapshot holds it, built through the authoring schema. */
const routineSnapshot = (input: {
  id: string;
  agentId: string;
  name: string;
  steps: Array<{ id: string; label?: string }>;
}) => ({
  ...routineDefinitionDraftInputSchema.parse({
    name: input.name,
    activation: { triggerDescription: `Visitor wants ${input.name}`, priority: 0 },
    steps: input.steps.map((step, ordinal) => ({
      stableStepId: step.id,
      kind: "chat",
      instruction: `Do ${step.id}`,
      ordinal,
      metadata: step.label ? { outlineLabel: step.label } : {},
    })),
    terminals: [{ stableStepId: "done", kind: "complete", ordinal: 0 }],
  }),
  id: input.id,
  agentId: input.agentId,
  lineageId: input.id,
  version: 1,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
});

describeIntegration("Audience Pulse routine run reads (Postgres, #2032)", () => {
  const database = new Database(integrationDatabaseUrl);
  const runs = new RoutineRunReportRepository(database.kysely);
  const releases = new AgentRevisionRuntimeRepository(database.kysely);
  const seededAccountIds: string[] = [];
  let workspaceId: string;
  let otherWorkspaceId: string;
  let agentId: string;
  let olderRevisionId: string;
  let newerRevisionId: string;
  const conversationIds: Record<string, string> = {};

  const seedWorkspace = async (name: string): Promise<string> => {
    const account = await new AccountRepository(database.kysely).create({
      name,
      email: `pulse-routines-${randomUUID()}@bookings.example`,
      passwordHash: "hash",
    });
    seededAccountIds.push(account.id);
    return (await new WorkspaceRepository(database.kysely).create(account.id, name)).id;
  };

  const seedConversation = async (input: {
    key: string;
    workspaceId: string;
    sourceChannel: string | null;
    revisionId: string | null;
    agentId?: string;
  }) => {
    const id = randomUUID();
    await database.query(
      `INSERT INTO conversations (id, workspace_id, source_channel, agent_id, agent_revision_id) VALUES ($1, $2, $3, $4, $5)`,
      [id, input.workspaceId, input.sourceChannel, input.agentId ?? null, input.revisionId],
    );
    conversationIds[input.key] = id;
    return id;
  };

  const seedRun = async (input: {
    conversation: string;
    workspaceId?: string;
    routineId?: string;
    revisionId?: string | null;
    startSource?: string;
    path: string[];
    outcome?: string | null;
    lastStepId?: string | null;
    startedAt: string;
    endedAt?: string | null;
  }) => {
    const executionId = randomUUID();
    await database.query(
      `INSERT INTO routine_runs (execution_id, workspace_id, conversation_id, routine_id, agent_revision_id, start_source, path,
                                 last_step_id, outcome, started_at, ended_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8, $9, $10, $11)`,
      [
        executionId,
        input.workspaceId ?? workspaceId,
        conversationIds[input.conversation],
        input.routineId ?? "booking",
        input.revisionId === undefined ? newerRevisionId : input.revisionId,
        input.startSource ?? "visitor_request",
        input.path,
        input.lastStepId ?? null,
        input.outcome ?? null,
        input.startedAt,
        input.outcome ? (input.endedAt ?? input.startedAt) : null,
      ],
    );
    return executionId;
  };

  beforeAll(async () => {
    workspaceId = await seedWorkspace("Pulse routines");
    otherWorkspaceId = await seedWorkspace("Another workspace");
    agentId = randomUUID();
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, 'Front desk')", [agentId, workspaceId]);
    olderRevisionId = randomUUID();
    newerRevisionId = randomUUID();
    const snapshotWith = (routines: unknown[]) => JSON.stringify({ routines, unrelated: { large: true } });
    await database.query(
      `INSERT INTO agent_revisions (id, agent_id, workspace_id, snapshot, source_draft_generation, created_at, published_at, published_version)
       VALUES ($1, $3, $4, $5::jsonb, 1, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', 1),
              ($2, $3, $4, $6::jsonb, 2, '2026-11-10T00:00:00Z', '2026-11-10T00:00:00Z', 2)`,
      [
        olderRevisionId,
        newerRevisionId,
        agentId,
        workspaceId,
        snapshotWith([
          routineSnapshot({ id: "booking", agentId, name: "Booking", steps: [{ id: "welcome" }, { id: "ask_guests" }, { id: "ask_email" }] }),
          routineSnapshot({ id: "lead", agentId, name: "Lead capture", steps: [{ id: "ask_name" }] }),
        ]),
        snapshotWith([
          routineSnapshot({ id: "booking", agentId, name: "Table booking", steps: [{ id: "ask_guests" }, { id: "ask_email", label: "Ask for email" }] }),
        ]),
      ],
    );
    await database.query("UPDATE agents SET published_revision_id = $1 WHERE id = $2", [newerRevisionId, agentId]);

    await seedConversation({ key: "embed", workspaceId, sourceChannel: "website_embed", revisionId: newerRevisionId, agentId });
    await seedConversation({ key: "signedIn", workspaceId, sourceChannel: null, revisionId: olderRevisionId, agentId });
    await seedConversation({ key: "legacy", workspaceId, sourceChannel: "website_embed", revisionId: null, agentId });
    await seedConversation({ key: "testChat", workspaceId, sourceChannel: "authenticated_chat", revisionId: newerRevisionId, agentId });
    await seedConversation({ key: "replay", workspaceId, sourceChannel: "workbench_replay", revisionId: newerRevisionId, agentId });
    await seedConversation({ key: "elsewhere", workspaceId: otherWorkspaceId, sourceChannel: "website_embed", revisionId: null });

    // A run's path holds the steps it moved to after its version's entry step, which it leaves
    // implicit: `ask_guests` on the newer release, `welcome` on the older one.
    // In the period: a completed run through a consent check, from a no-answer.
    await seedRun({
      conversation: "embed",
      startSource: "no_answer",
      path: ["consent:email_ok:ask_email", "ask_email", "done"],
      outcome: "complete",
      lastStepId: "done",
      startedAt: "2026-11-01T00:00:00.000Z",
    });
    // A visitor who looped back and left at the email step, on the older release.
    await seedRun({
      conversation: "signedIn",
      revisionId: olderRevisionId,
      path: ["ask_guests", "ask_email", "ask_guests", "ask_email"],
      outcome: "abandoned",
      lastStepId: "ask_email",
      startedAt: "2026-11-05T00:00:00.000Z",
      endedAt: "2026-11-05T01:00:00.000Z",
    });
    // A visitor who left the older release's greeting before moving on.
    await seedRun({
      conversation: "signedIn",
      revisionId: olderRevisionId,
      path: [],
      outcome: "abandoned",
      startedAt: "2026-11-06T00:00:00.000Z",
      endedAt: "2026-11-06T01:00:00.000Z",
    });
    // A visitor who came back to the entry step and left there: the path holds it once.
    await seedRun({
      conversation: "embed",
      path: ["ask_email", "ask_guests"],
      outcome: "abandoned",
      lastStepId: "ask_guests",
      startedAt: "2026-11-08T00:00:00.000Z",
      endedAt: "2026-11-08T01:00:00.000Z",
    });
    // A visitor who left while asked for consent, which counts against the step it guards.
    await seedRun({
      conversation: "embed",
      path: ["consent:email_ok:ask_email"],
      outcome: "abandoned",
      lastStepId: "consent:email_ok:ask_email",
      startedAt: "2026-11-20T00:00:00.000Z",
      endedAt: "2026-11-20T02:00:00.000Z",
    });
    // Stuck and dropped on the entry step, before any move.
    await seedRun({ conversation: "embed", path: [], outcome: "stuck", startedAt: "2026-11-12T00:00:00.000Z", endedAt: "2026-11-12T03:00:00.000Z" });
    await seedRun({ conversation: "embed", path: [], outcome: "abandoned", startedAt: "2026-11-21T00:00:00.000Z", endedAt: "2026-11-22T00:00:00.000Z" });
    // Still open on its entry step, pinned to no release.
    await seedRun({ conversation: "legacy", revisionId: null, startSource: "no_answer", path: [], startedAt: "2026-11-25T00:00:00.000Z" });
    for (const outcome of ["handoff", "consent_declined", "action"]) {
      await seedRun({ conversation: "embed", routineId: "lead", path: ["done"], outcome, lastStepId: "done", startedAt: "2026-11-15T00:00:00.000Z" });
    }

    // Left out: operator test traffic, the runs either side of the period, another workspace.
    await seedRun({ conversation: "testChat", path: [], outcome: "abandoned", startedAt: "2026-11-15T00:00:00.000Z" });
    await seedRun({ conversation: "replay", path: [], outcome: "abandoned", startedAt: "2026-11-15T00:00:00.000Z" });
    await seedRun({ conversation: "embed", path: [], outcome: "abandoned", startedAt: "2026-10-31T23:59:59.000Z" });
    await seedRun({ conversation: "embed", path: [], outcome: "abandoned", startedAt: "2026-12-01T00:00:00.000Z" });
    await seedRun({ conversation: "elsewhere", workspaceId: otherWorkspaceId, revisionId: null, path: [], startedAt: "2026-11-15T00:00:00.000Z" });

    // The previous period.
    await seedRun({ conversation: "embed", revisionId: olderRevisionId, path: ["ask_guests", "done"], outcome: "complete", lastStepId: "done", startedAt: "2026-10-10T00:00:00.000Z" });
    await seedRun({ conversation: "testChat", revisionId: olderRevisionId, path: ["ask_guests", "done"], outcome: "complete", lastStepId: "done", startedAt: "2026-10-10T00:00:00.000Z" });
  });

  afterAll(async () => {
    if (seededAccountIds.length > 0) {
      await database.query("DELETE FROM accounts WHERE id = ANY($1::uuid[])", [seededAccountIds]);
    }
    await database.close().catch(() => undefined);
  });

  describe("RoutineRunReportRepository", () => {
    it("counts each routine's runs started in the period on end-user channels, by outcome and by step", async () => {
      const tallies = await runs.readPeriod({ workspaceId, analysisStart: PERIOD_START, analysisEnd: PERIOD_END });
      const byId = new Map(tallies.map((tally) => [tally.routineId, tally]));

      expect([...byId.keys()].sort()).toEqual(["booking", "lead"]);
      const booking = byId.get("booking")!;
      expect(booking.agentId).toBe(agentId);
      expect(booking.outcomes).toEqual({
        complete: 1, handoff: 0, action: 0, stuck: 1, consentDeclined: 0, abandoned: 5, open: 1, noAnswerStarts: 2,
      });
      expect(booking.revisionIds).toEqual([newerRevisionId, olderRevisionId]);
      expect(booking.ranWithoutRevision).toBe(true);
      expect([...booking.steps].sort((left, right) => left.stepId.localeCompare(right.stepId))).toEqual([
        // The loop's second visit is the same run; the consent check folds into the step it guards.
        // The entry steps count only where a path holds them: `readEntryStepCounts` adds the rest.
        { stepId: "ask_email", reachedCount: 4, stoppedCount: 2 },
        { stepId: "ask_guests", reachedCount: 2, stoppedCount: 1 },
        { stepId: "done", reachedCount: 1, stoppedCount: 0 },
      ]);
      expect(byId.get("lead")!.outcomes).toMatchObject({ handoff: 1, consentDeclined: 1, action: 1, complete: 0 });
      expect(byId.get("lead")!.ranWithoutRevision).toBe(false);
    });

    it("counts the outcomes of the period a report compares with", async () => {
      const previous = await runs.readPeriodOutcomes({
        workspaceId,
        analysisStart: new Date("2026-10-02T00:00:00.000Z"),
        analysisEnd: PERIOD_START,
      });

      expect(previous).toEqual([{
        routineId: "booking",
        agentId,
        outcomes: { complete: 1, handoff: 0, action: 0, stuck: 0, consentDeclined: 0, abandoned: 1, open: 0, noAnswerStarts: 0 },
      }]);
    });

    const bookingEntrySteps = () => ({
      stepId: "ask_guests",
      versions: [{ revisionId: newerRevisionId, stepId: "ask_guests" }, { revisionId: olderRevisionId, stepId: "welcome" }],
    });

    it("counts the runs each version's entry step holds that their paths leave out", async () => {
      const entries = await runs.readEntryStepCounts({
        workspaceId,
        analysisStart: PERIOD_START,
        analysisEnd: PERIOD_END,
        routines: [
          // A run pinned to no release starts where the routine's listed version does.
          { routineId: "booking", ...bookingEntrySteps() },
          { routineId: "lead", stepId: "ask_name", versions: [] },
        ],
      });

      expect([...entries].sort((left, right) => `${left.routineId}${left.stepId}`.localeCompare(`${right.routineId}${right.stepId}`))).toEqual([
        // Every run on the newer release or none, but the one whose path came back to it; two stopped there.
        { routineId: "booking", stepId: "ask_guests", reachedCount: 5, stoppedCount: 2 },
        { routineId: "booking", stepId: "welcome", reachedCount: 2, stoppedCount: 1 },
        { routineId: "lead", stepId: "ask_name", reachedCount: 3, stoppedCount: 0 },
      ]);
      await expect(runs.readEntryStepCounts({ workspaceId, analysisStart: PERIOD_START, analysisEnd: PERIOD_END, routines: [] }))
        .resolves.toEqual([]);
    });

    it("lists a routine's dropped and stuck runs, the latest to end first, by the step they stopped at", async () => {
      const period = {
      workspaceId,
      analysisStart: PERIOD_START,
      analysisEnd: PERIOD_END,
      routineId: "booking",
      entrySteps: bookingEntrySteps(),
      asOf: new Date("2100-01-01T00:00:00.000Z"),
    };

      const all = await runs.listStoppedRuns({ ...period, stepId: null, offset: 0, limit: 10 });
      const atEntry = await runs.listStoppedRuns({ ...period, stepId: "ask_guests", offset: 0, limit: 10 });
      const atEmail = await runs.listStoppedRuns({ ...period, stepId: "ask_email", offset: 1, limit: 1 });

      expect(all.total).toBe(6);
      expect(all.runs).toEqual([
        { conversationId: conversationIds.embed, stepId: "ask_guests", outcome: "dropped", endedAt: at("2026-11-22T00:00:00.000Z") },
        { conversationId: conversationIds.embed, stepId: "ask_email", outcome: "dropped", endedAt: at("2026-11-20T02:00:00.000Z") },
        { conversationId: conversationIds.embed, stepId: "ask_guests", outcome: "stuck", endedAt: at("2026-11-12T03:00:00.000Z") },
        { conversationId: conversationIds.embed, stepId: "ask_guests", outcome: "dropped", endedAt: at("2026-11-08T01:00:00.000Z") },
        { conversationId: conversationIds.signedIn, stepId: "welcome", outcome: "dropped", endedAt: at("2026-11-06T01:00:00.000Z") },
        { conversationId: conversationIds.signedIn, stepId: "ask_email", outcome: "dropped", endedAt: at("2026-11-05T01:00:00.000Z") },
      ]);
      expect(atEntry.total).toBe(3);
      expect(atEntry.runs.map((run) => run.endedAt)).toEqual([
        at("2026-11-22T00:00:00.000Z"), at("2026-11-12T03:00:00.000Z"), at("2026-11-08T01:00:00.000Z"),
      ]);
      expect(atEmail).toEqual({
        total: 2,
        runs: [{ conversationId: conversationIds.signedIn, stepId: "ask_email", outcome: "dropped", endedAt: at("2026-11-05T01:00:00.000Z") }],
      });
      await expect(runs.listStoppedRuns({ ...period, workspaceId: otherWorkspaceId, stepId: null, offset: 0, limit: 10 }))
        .resolves.toEqual({ runs: [], total: 0 });
    });

    it("lists a run that never moved without a step when no version of its routine was read", async () => {
      const unread = await runs.listStoppedRuns({
        workspaceId,
        analysisStart: PERIOD_START,
        analysisEnd: PERIOD_END,
        routineId: "booking",
        entrySteps: null,
        asOf: new Date("2100-01-01T00:00:00.000Z"),
        stepId: null,
        offset: 0,
        limit: 1,
      });

      expect(unread).toEqual({
        total: 6,
        runs: [{ conversationId: conversationIds.embed, stepId: null, outcome: "dropped", endedAt: at("2026-11-22T00:00:00.000Z") }],
      });
    });
  });

  describe("RoutineRunReportRepository drill-down as of the report", () => {
    it("leaves out a run that was open when the counts were read and closed after", async () => {
      await seedConversation({ key: "late", workspaceId: otherWorkspaceId, sourceChannel: "website_embed", revisionId: null });
      await seedRun({
        conversation: "late",
        workspaceId: otherWorkspaceId,
        routineId: "waitlist",
        revisionId: null,
        path: ["ask_email"],
        startedAt: "2026-11-15T00:00:00.000Z",
      });
      const databaseNow = async () => (await sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(database.kysely)).rows[0]!.now;
      const countsReadAt = await databaseNow();

      await expect(new RoutineRunRepository(database.kysely).abandonOpen({ conversationId: conversationIds.late! })).resolves.toBe(1);
      const list = (asOf: Date) => runs.listStoppedRuns({
        workspaceId: otherWorkspaceId,
        analysisStart: PERIOD_START,
        analysisEnd: PERIOD_END,
        routineId: "waitlist",
        entrySteps: null,
        asOf,
        stepId: null,
        offset: 0,
        limit: 10,
      });

      await expect(list(countsReadAt)).resolves.toEqual({ runs: [], total: 0 });
      await expect(list(await databaseNow())).resolves.toMatchObject({ total: 1, runs: [{ stepId: "ask_email", outcome: "dropped" }] });
    });
  });

  describe("AgentRevisionRuntimeRepository.readRoutineReleases", () => {
    it("reads only the asked routines of the asked releases and the published one", async () => {
      const read = await releases.readRoutineReleases({
        workspaceId,
        agentId,
        revisionIds: [olderRevisionId],
        routineIds: ["booking"],
      });

      expect(read.currentRevisionId).toBe(newerRevisionId);
      expect([...read.routinesByRevision.keys()].sort()).toEqual([newerRevisionId, olderRevisionId].sort());
      expect(read.routinesByRevision.get(olderRevisionId)?.map((routine) => [routine.id, routine.name])).toEqual([["booking", "Booking"]]);
      expect(read.routinesByRevision.get(newerRevisionId)?.[0]?.steps.map((step) => step.metadata?.outlineLabel ?? step.stableStepId))
        .toEqual(["ask_guests", "Ask for email"]);
      await expect(releases.readRoutineReleases({ workspaceId: otherWorkspaceId, agentId, revisionIds: [olderRevisionId], routineIds: ["booking"] }))
        .resolves.toEqual({ currentRevisionId: null, routinesByRevision: new Map() });
    });
  });

  describe("AudiencePulseHistoryHorizonRepository routine run history", () => {
    const migrationRecord = sql`CREATE TABLE IF NOT EXISTS public.schema_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
    /** Runs `work` in a transaction it rolls back, so the shared database keeps no migration record. */
    const rolledBack = async (work: (trx: Transaction<DB>) => Promise<void>) => {
      const rollback = new Error("rollback");
      await database.kysely.transaction().execute(async (trx) => {
        await work(trx);
        throw rollback;
      }).catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    };

    it("reads when run history began from the installation's record of it", async () => {
      await rolledBack(async (trx) => {
        await migrationRecord.execute(trx);
        await sql`INSERT INTO public.schema_migrations (filename, applied_at) VALUES ('291_routine_runs.sql', '2026-12-12T09:00:00Z')`.execute(trx);

        await expect(new AudiencePulseHistoryHorizonRepository(trx).read(workspaceId)).resolves.toMatchObject({
          routineRunsRecordedFrom: new Date("2026-12-12T09:00:00.000Z"),
        });
      });
    });

    it("knows no start when the installation has no record of it", async () => {
      await rolledBack(async (trx) => {
        await migrationRecord.execute(trx);

        await expect(new AudiencePulseHistoryHorizonRepository(trx).read(workspaceId)).resolves.toMatchObject({ routineRunsRecordedFrom: null });
      });
      await rolledBack(async (trx) => {
        await sql`DROP TABLE IF EXISTS public.schema_migrations`.execute(trx);

        await expect(new AudiencePulseHistoryHorizonRepository(trx).read(workspaceId)).resolves.toMatchObject({ routineRunsRecordedFrom: null });
      });
    });
  });
});
