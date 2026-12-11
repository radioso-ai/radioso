import { sql } from "kysely";

import type { RoutineRunWrite } from "../../shared/domain/routineRun.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/**
 * The durable routine run history (#2031): one row per run, written in the transaction of the turn
 * that saves the run's routine state, so a run is recorded exactly when its state is. Bound to that
 * transaction. The retention sweep closes the runs of the rows it deletes itself
 * (`RoutineStateRetention`).
 */
export class RoutineRunRepository {
  constructor(private readonly db: Db) {}

  /**
   * Locks the conversation's routine state row and, when the save about to replace it holds another
   * execution, closes the row's run as `abandoned` at the row's last update, if it is still open: an
   * expired run the sweep has not reached, or one a new run displaced. Run before the upsert.
   * Resolves whether it closed one.
   */
  async abandonReplaced(input: { conversationId: string; executionId: string | null }): Promise<boolean> {
    const closed = await sql<{ execution_id: string }>`
      WITH replaced AS (
        SELECT execution_id, updated_at FROM routine_states WHERE session_id = ${input.conversationId} FOR UPDATE
      )
      UPDATE routine_runs AS run
         SET ended_at = replaced.updated_at,
             outcome = 'abandoned',
             last_step_id = run.path[cardinality(run.path)],
             updated_at = now()
        FROM replaced
       WHERE run.execution_id = replaced.execution_id
         AND replaced.execution_id IS DISTINCT FROM ${input.executionId}::uuid
         AND run.ended_at IS NULL
      RETURNING run.execution_id
    `.execute(this.db);
    return closed.rows.length > 0;
  }

  /**
   * Records a saved state on its run. A save that starts the run opens its row, from the
   * conversation it runs in; one that starts a run the conversation already has (a `resume_existing`
   * re-entry) reopens it with its new path, keeping when and how it first started. Then an open run
   * takes the save's path, and closes with its outcome and last step when the save ends it. A closed
   * run takes nothing, so a correction to an ended run never rewrites its outcome. Resolves whether
   * the save closed the run.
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
      `.execute(this.db);
    }
    if (!write.outcome) {
      await sql`
        UPDATE routine_runs SET path = ${path}, updated_at = now()
         WHERE execution_id = ${write.executionId} AND ended_at IS NULL
      `.execute(this.db);
      return false;
    }
    const closed = await sql<{ execution_id: string }>`
      UPDATE routine_runs
         SET path = ${path}, ended_at = now(), outcome = ${write.outcome}, last_step_id = ${write.path.at(-1) ?? null}, updated_at = now()
       WHERE execution_id = ${write.executionId} AND ended_at IS NULL
      RETURNING execution_id
    `.execute(this.db);
    return closed.rows.length > 0;
  }
}
