import { sql, type RawBuilder } from "kysely";

import {
  exportTimestamp,
  type DataSubjectDataExporter,
  type DataSubjectExportRecord,
  type DataSubjectExportScope,
} from "../../shared/domain/dataSubjectAccess.js";
import type {
  AudiencePulseRoutineEntrySteps,
  AudiencePulseRoutineEntryTally,
  AudiencePulseRoutineRunOutcomes,
  AudiencePulseRoutineRunSource,
  AudiencePulseRoutineRunTally,
  AudiencePulseRoutineStoppedRun,
} from "../../modules/audiencePulse/contracts/routines.js";
import { OPERATOR_TEST_SOURCE_CHANNELS } from "../../shared/domain/conversationSource.js";
import type { RoutineRunWrite } from "../../shared/domain/routineRun.js";
import { anyOf } from "../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/**
 * The durable routine run history (#2031): one row per run, written in the transaction of the turn
 * that saves the run's routine state, so a run is recorded exactly when its state is. Bound to that
 * transaction. The retention sweep closes the runs of the rows it deletes itself
 * (`RoutineStateRetention`). Every write is scoped to the conversation the turn runs in.
 *
 * `path` mirrors the routine state's path: the steps the run moved to after the entry step its
 * version starts on (`routineEntryStepId`), which it leaves implicit. A run that never moved has an
 * empty path, and when it ends `last_step_id` is null: it stopped on the entry step. Readers that
 * count steps add the entry back, as `RoutineRunReportRepository` does.
 */
export class RoutineRunRepository {
  constructor(private readonly db: Db) {}

  /**
   * Closes the conversation's open runs as `abandoned` at each run's last move, all but the run
   * `keepExecutionId` names: a save that puts a run's state in the conversation's row passes its
   * execution, and a clear that empties the row passes none. Run after the state write, which locks
   * the row, so a run a concurrent turn opened has committed and is seen. Resolves how many it closed.
   */
  async abandonOpen(input: { conversationId: string; keepExecutionId?: string | null }): Promise<number> {
    const closed = await sql<{ execution_id: string }>`
      UPDATE routine_runs
         SET ended_at = updated_at, outcome = 'abandoned', last_step_id = path[cardinality(path)], updated_at = now()
       WHERE conversation_id = ${input.conversationId}
         AND ended_at IS NULL
         AND execution_id IS DISTINCT FROM ${input.keepExecutionId ?? null}::uuid
      RETURNING execution_id
    `.execute(this.db);
    return closed.rows.length;
  }

  /**
   * Records a saved state on its run, in the save's conversation only. A save that starts the run
   * opens its row, from the conversation it runs in; one that starts a run the conversation already
   * has (a `resume_existing` re-entry) reopens it with its new path, keeping when and how it first
   * started. Then an open run takes the save's path, and closes with its outcome and last step when
   * the save ends it. `abandoned` is provisional: a turn that loaded the run before the sweep or a
   * replacement closed it commits after, and its save reopens the run or closes it with its ending.
   * A run its ending closed takes nothing, so a correction to an ended run never rewrites its
   * outcome. Resolves whether the save closed the run.
   */
  async record(write: RoutineRunWrite): Promise<boolean> {
    const path = sql`${sql.val([...write.path])}::text[]`;
    if (write.startSource) {
      await sql`
        INSERT INTO routine_runs (execution_id, workspace_id, conversation_id, channel, routine_id, agent_revision_id, start_source, repeat, path)
        SELECT ${write.executionId}, conversation.workspace_id, conversation.id, conversation.source_channel, ${write.routineId},
               conversation.agent_revision_id, ${write.startSource}, EXISTS (
                 SELECT 1 FROM routine_runs AS earlier
                  WHERE earlier.conversation_id = conversation.id
                    AND earlier.routine_id = ${write.routineId}
                    AND earlier.ended_at IS NOT NULL
               ), ${path}
          FROM conversations AS conversation
         WHERE conversation.id = ${write.conversationId}
        ON CONFLICT (execution_id) DO UPDATE
           SET path = EXCLUDED.path, ended_at = NULL, outcome = NULL, last_step_id = NULL, updated_at = now()
         WHERE routine_runs.conversation_id = EXCLUDED.conversation_id
      `.execute(this.db);
    }
    const takesSave = sql`execution_id = ${write.executionId} AND conversation_id = ${write.conversationId}
      AND (ended_at IS NULL OR outcome = 'abandoned')`;
    if (!write.outcome) {
      await sql`
        UPDATE routine_runs SET path = ${path}, ended_at = NULL, outcome = NULL, last_step_id = NULL, updated_at = now()
         WHERE ${takesSave}
      `.execute(this.db);
      return false;
    }
    const closed = await sql<{ execution_id: string }>`
      UPDATE routine_runs
         SET path = ${path}, ended_at = now(), outcome = ${write.outcome}, last_step_id = ${write.path.at(-1) ?? null}, updated_at = now()
       WHERE ${takesSave}
      RETURNING execution_id
    `.execute(this.db);
    return closed.rows.length > 0;
  }
}

/**
 * The export's `routine_runs` section: each routine run in the subject's conversations, when and
 * how it started, the ids of the steps it walked and how it ended. What a run collected is in
 * `routine_values`.
 */
export class RoutineRunExporter implements DataSubjectDataExporter {
  readonly section = "routine_runs";

  constructor(private readonly db: Db) {}

  async export(scope: DataSubjectExportScope): Promise<DataSubjectExportRecord[]> {
    if (scope.conversationIds.length === 0) return [];
    const rows = await this.db
      .selectFrom("routine_runs")
      .select(["conversation_id", "routine_id", "started_at", "ended_at", "start_source", "outcome", "last_step_id", "path", "repeat", "channel"])
      .where("workspace_id", "=", scope.workspaceId)
      .where((eb) => anyOf(eb.ref("conversation_id"), scope.conversationIds, "uuid[]"))
      .orderBy("started_at")
      .orderBy("execution_id")
      .execute();
    return rows.map((row) => ({
      conversationId: row.conversation_id,
      routineId: row.routine_id,
      startedAt: exportTimestamp(row.started_at),
      endedAt: exportTimestamp(row.ended_at),
      startSource: row.start_source,
      outcome: row.outcome,
      lastStepId: row.last_step_id,
      path: row.path,
      repeat: row.repeat,
      channel: row.channel,
    }));
  }
}

/** The release ids a routine's tally names, the most recently run first. */
const ROUTINE_REPORT_REVISION_LIMIT = 20;

/**
 * A run-path entry as the step it counts against: a consent check, compiled as
 * `consent:<key>:<stepId>` (`consentGateStepId` in `modules/routines/consentGates.ts`), folds into
 * the step it guards. Authored keys and step ids hold no colon, so the prefix is unambiguous.
 */
const foldedStep = (entry: RawBuilder<unknown>) => sql<string>`regexp_replace(${entry}, '^consent:[^:]+:', '')`;

/**
 * Runs started in the period, on the conversations Audience Pulse counts questions on: an end-user
 * channel, a null channel included, as `audiencePulseHistorySource` reads it.
 */
const periodRuns = (input: { workspaceId: string; analysisStart: Date; analysisEnd: Date }) => sql`
  SELECT r.execution_id, r.routine_id, r.agent_revision_id, r.path, r.outcome, r.last_step_id, r.start_source,
         r.started_at, r.ended_at, r.updated_at, r.conversation_id, c.agent_id
    FROM routine_runs AS r
    JOIN conversations AS c ON c.id = r.conversation_id
   WHERE r.workspace_id = ${input.workspaceId}
     AND r.started_at >= ${input.analysisStart}
     AND r.started_at < ${input.analysisEnd}
     AND (c.source_channel IS NULL OR c.source_channel NOT IN (${sql.join(OPERATOR_TEST_SOURCE_CHANNELS.map((channel) => sql.val(channel)))}))
`;

const outcomeColumns = sql`
  count(*) FILTER (WHERE outcome = 'complete')::int AS complete,
  count(*) FILTER (WHERE outcome = 'handoff')::int AS handoff,
  count(*) FILTER (WHERE outcome = 'action')::int AS action,
  count(*) FILTER (WHERE outcome = 'stuck')::int AS stuck,
  count(*) FILTER (WHERE outcome = 'consent_declined')::int AS consent_declined,
  count(*) FILTER (WHERE outcome = 'abandoned')::int AS abandoned,
  count(*) FILTER (WHERE outcome IS NULL)::int AS open,
  count(*) FILTER (WHERE start_source = 'no_answer')::int AS no_answer_starts
`;

interface OutcomeRow {
  routine_id: string;
  agent_id: string | null;
  complete: number;
  handoff: number;
  action: number;
  stuck: number;
  consent_declined: number;
  abandoned: number;
  open: number;
  no_answer_starts: number;
}

const outcomesOf = (row: OutcomeRow): AudiencePulseRoutineRunOutcomes => ({
  complete: row.complete,
  handoff: row.handoff,
  action: row.action,
  stuck: row.stuck,
  consentDeclined: row.consent_declined,
  abandoned: row.abandoned,
  open: row.open,
  noAnswerStarts: row.no_answer_starts,
});

/** A dropped or stuck run: its last step, or its entry step when it never moved, is where it stopped. */
const stoppedOutcome = sql`outcome IN ('abandoned', 'stuck')`;

type RoutineEntrySteps = { routineId: string } & AudiencePulseRoutineEntrySteps;

/**
 * The entry step of each version of the given routines, as a relation: `revision_key` is the
 * release a run was pinned to, '' for the runs pinned to none, and NULL for the version a run on
 * any other falls back on.
 */
const entryStepsRelation = (routines: readonly RoutineEntrySteps[]) => {
  const rows = routines.flatMap((routine) => [
    ...(routine.stepId === null ? [] : [{ routineId: routine.routineId, revisionKey: null, stepId: routine.stepId }]),
    ...[...new Map(routine.versions.map((version) => [version.revisionId ?? "", version.stepId]))]
      .map(([revisionKey, stepId]) => ({ routineId: routine.routineId, revisionKey, stepId })),
  ]);
  return sql`
    SELECT * FROM unnest(
      ${sql.val(rows.map((row) => row.routineId))}::text[],
      ${sql.val(rows.map((row) => row.revisionKey))}::text[],
      ${sql.val(rows.map((row) => row.stepId))}::text[]
    ) AS entry(routine_id, revision_key, step_id)
  `;
};

/** `runs` with the entry step of each run's version as `entry_step_id`; null when no version of its routine was read. */
const runsWithEntryStep = sql`
  SELECT runs.*, COALESCE(own_entry.step_id, fallback_entry.step_id) AS entry_step_id
    FROM runs
    LEFT JOIN entry_steps AS own_entry
      ON own_entry.routine_id = runs.routine_id AND own_entry.revision_key = COALESCE(runs.agent_revision_id::text, '')
    LEFT JOIN entry_steps AS fallback_entry
      ON fallback_entry.routine_id = runs.routine_id AND fallback_entry.revision_key IS NULL
`;

/**
 * Audience Pulse's read of routine run history (#2032): counts and step ids of the runs started in a
 * period, never a slot value. Every read scans the workspace's runs in the period through
 * `routine_runs_workspace_started_idx` and joins each run's conversation by its key.
 */
export class RoutineRunReportRepository implements AudiencePulseRoutineRunSource {
  constructor(private readonly db: Db) {}

  async readPeriod(input: { workspaceId: string; analysisStart: Date; analysisEnd: Date }): Promise<AudiencePulseRoutineRunTally[]> {
    const result = await sql<OutcomeRow & {
      revision_ids: string[];
      ran_without_revision: boolean;
      steps: Array<{ stepId: string; reachedCount: number; stoppedCount: number }>;
    }>`
      WITH runs AS MATERIALIZED (${periodRuns(input)}),
      outcomes AS (
        SELECT routine_id, max(agent_id::text) AS agent_id, ${outcomeColumns},
               bool_or(agent_revision_id IS NULL) AS ran_without_revision
          FROM runs
         GROUP BY routine_id
      ),
      -- Each run once per step however often a loop came back to it: deduplicated by hash, then counted.
      reached AS (
        SELECT routine_id, step_id, count(*)::int AS reached
          FROM (
            SELECT DISTINCT runs.routine_id, runs.execution_id, ${foldedStep(sql.ref("entry.id"))} AS step_id
              FROM runs CROSS JOIN LATERAL unnest(runs.path) AS entry(id)
          ) AS walked
         GROUP BY 1, 2
      ),
      stopped AS (
        SELECT routine_id, ${foldedStep(sql.ref("last_step_id"))} AS step_id, count(*)::int AS stopped
          FROM runs WHERE ${stoppedOutcome} AND last_step_id IS NOT NULL
         GROUP BY 1, 2
      ),
      step_lists AS (
        SELECT reached.routine_id,
               json_agg(json_build_object(
                 'stepId', reached.step_id, 'reachedCount', reached.reached, 'stoppedCount', COALESCE(stopped.stopped, 0)
               ) ORDER BY reached.step_id) AS steps
          FROM reached
          LEFT JOIN stopped ON stopped.routine_id = reached.routine_id AND stopped.step_id = reached.step_id
         GROUP BY reached.routine_id
      ),
      releases AS (
        SELECT routine_id, agent_revision_id,
               row_number() OVER (PARTITION BY routine_id ORDER BY max(started_at) DESC, agent_revision_id) AS recency
          FROM runs WHERE agent_revision_id IS NOT NULL
         GROUP BY routine_id, agent_revision_id
      ),
      release_lists AS (
        SELECT routine_id, array_agg(agent_revision_id::text ORDER BY recency) AS revision_ids
          FROM releases
         WHERE recency <= ${ROUTINE_REPORT_REVISION_LIMIT}
         GROUP BY routine_id
      )
      SELECT outcomes.*,
             COALESCE(release_lists.revision_ids, '{}') AS revision_ids,
             COALESCE(step_lists.steps, '[]') AS steps
        FROM outcomes
        LEFT JOIN release_lists ON release_lists.routine_id = outcomes.routine_id
        LEFT JOIN step_lists ON step_lists.routine_id = outcomes.routine_id
       ORDER BY outcomes.routine_id
    `.execute(this.db);
    return result.rows.map((row) => ({
      routineId: row.routine_id,
      agentId: row.agent_id,
      outcomes: outcomesOf(row),
      revisionIds: row.revision_ids,
      ranWithoutRevision: row.ran_without_revision,
      steps: row.steps,
    }));
  }

  async readPeriodOutcomes(input: { workspaceId: string; analysisStart: Date; analysisEnd: Date }) {
    const result = await sql<OutcomeRow>`
      WITH runs AS (${periodRuns(input)})
      SELECT routine_id, max(agent_id::text) AS agent_id, ${outcomeColumns}
        FROM runs
       GROUP BY routine_id
       ORDER BY routine_id
    `.execute(this.db);
    return result.rows.map((row) => ({ routineId: row.routine_id, agentId: row.agent_id, outcomes: outcomesOf(row) }));
  }

  async readEntryStepCounts(input: {
    workspaceId: string;
    analysisStart: Date;
    analysisEnd: Date;
    routines: readonly RoutineEntrySteps[];
  }): Promise<AudiencePulseRoutineEntryTally[]> {
    if (input.routines.length === 0) return [];
    const result = await sql<{ routine_id: string; step_id: string; reached: number; stopped: number }>`
      WITH entry_steps AS (${entryStepsRelation(input.routines)}),
      runs AS (${periodRuns(input)}),
      entered AS (${runsWithEntryStep})
      SELECT routine_id, entry_step_id AS step_id,
             count(*) FILTER (WHERE NOT EXISTS (
               SELECT 1 FROM unnest(entered.path) AS walked(id) WHERE ${foldedStep(sql.ref("walked.id"))} = entered.entry_step_id
             ))::int AS reached,
             count(*) FILTER (WHERE ${stoppedOutcome} AND last_step_id IS NULL)::int AS stopped
        FROM entered
       WHERE routine_id = ANY(${sql.val(input.routines.map((routine) => routine.routineId))}::text[])
         AND entry_step_id IS NOT NULL
       GROUP BY 1, 2
       ORDER BY 1, 2
    `.execute(this.db);
    return result.rows.map((row) => ({
      routineId: row.routine_id,
      stepId: row.step_id,
      reachedCount: row.reached,
      stoppedCount: row.stopped,
    }));
  }

  async listStoppedRuns(input: {
    workspaceId: string;
    analysisStart: Date;
    analysisEnd: Date;
    routineId: string;
    entrySteps: AudiencePulseRoutineEntrySteps | null;
    asOf: Date;
    stepId: string | null;
    offset: number;
    limit: number;
  }): Promise<{ runs: AudiencePulseRoutineStoppedRun[]; total: number }> {
    const entrySteps = input.entrySteps ? [{ routineId: input.routineId, ...input.entrySteps }] : [];
    const stopped = sql`
      WITH entry_steps AS (${entryStepsRelation(entrySteps)}),
      runs AS (${periodRuns(input)})
      SELECT conversation_id, COALESCE(${foldedStep(sql.ref("last_step_id"))}, entry_step_id) AS step_id,
             outcome, ended_at, execution_id
        FROM (${runsWithEntryStep}) AS entered
       WHERE routine_id = ${input.routineId} AND ${stoppedOutcome}
         AND updated_at <= ${input.asOf}
    `;
    const atStep = input.stepId === null ? sql`TRUE` : sql`step_id = ${input.stepId}`;
    const [page, total] = await Promise.all([
      sql<{ conversation_id: string; step_id: string | null; outcome: string; ended_at: Date }>`
        SELECT conversation_id, step_id, outcome, ended_at FROM (${stopped}) AS stopped
         WHERE ${atStep}
         ORDER BY ended_at DESC, execution_id
         OFFSET ${input.offset} LIMIT ${input.limit}
      `.execute(this.db),
      sql<{ total: number }>`SELECT count(*)::int AS total FROM (${stopped}) AS stopped WHERE ${atStep}`.execute(this.db),
    ]);
    return {
      runs: page.rows.map((row) => ({
        conversationId: row.conversation_id,
        stepId: row.step_id,
        outcome: row.outcome === "stuck" ? "stuck" : "dropped",
        endedAt: new Date(row.ended_at),
      })),
      total: total.rows[0]?.total ?? 0,
    };
  }
}
