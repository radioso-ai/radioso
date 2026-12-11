import { sql } from "kysely";

import {
  exportTimestamp,
  type DataSubjectDataExporter,
  type DataSubjectExportRecord,
  type DataSubjectExportScope,
} from "../../shared/domain/dataSubjectAccess.js";
import type { RoutineRunWrite } from "../../shared/domain/routineRun.js";
import { anyOf } from "../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/**
 * The durable routine run history (#2031): one row per run, written in the transaction of the turn
 * that saves the run's routine state, so a run is recorded exactly when its state is. Bound to that
 * transaction. The retention sweep closes the runs of the rows it deletes itself
 * (`RoutineStateRetention`). Every write is scoped to the conversation the turn runs in.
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
