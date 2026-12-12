import { sql } from "kysely";

import type {
  AudiencePulseHistoryHorizon,
  AudiencePulseHistoryHorizonSource,
} from "../../modules/audiencePulse/contracts.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/** The migration that began keeping routine run history (#2031). */
const ROUTINE_RUN_HISTORY_MIGRATION = "291_routine_runs.sql";

/**
 * Reads what bounds how far back Audience Pulse can compare: the workspace's creation and
 * conversation retention, and when this installation began keeping routine run history, which is
 * when its migration was applied.
 */
export class AudiencePulseHistoryHorizonRepository implements AudiencePulseHistoryHorizonSource {
  constructor(private readonly db: Db) {}

  async read(workspaceId: string): Promise<AudiencePulseHistoryHorizon | null> {
    const row = await this.db
      .selectFrom("workspaces")
      .select(["created_at", "conversation_retention_days"])
      .where("id", "=", workspaceId)
      .executeTakeFirst();
    if (!row) return null;
    return {
      workspaceCreatedAt: new Date(row.created_at),
      conversationRetentionDays: row.conversation_retention_days,
      routineRunsRecordedFrom: await this.routineRunsRecordedFrom(),
    };
  }

  /** Null when the installation keeps no record of the migration, as a database built some other way does. */
  private async routineRunsRecordedFrom(): Promise<Date | null> {
    const recorded = await sql<{ present: boolean }>`SELECT to_regclass('public.schema_migrations') IS NOT NULL AS present`
      .execute(this.db);
    if (!recorded.rows[0]?.present) return null;
    const applied = await sql<{ applied_at: Date }>`
      SELECT applied_at FROM public.schema_migrations WHERE filename = ${ROUTINE_RUN_HISTORY_MIGRATION}
    `.execute(this.db);
    const appliedAt = applied.rows[0]?.applied_at;
    return appliedAt ? new Date(appliedAt) : null;
  }
}
