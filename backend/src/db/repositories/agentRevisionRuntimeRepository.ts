import { sql } from "kysely";

import {
  parseAgentRevisionRoutineSnapshot,
  parseAgentRevisionSnapshot,
  parseContextVariableEnablementSnapshots,
  type AgentPublicationReader,
  type AgentRevision,
  type AgentRevisionRoutineSnapshot,
  type AgentRevisionEnablementReader,
  type AgentRevisionRuntimeReaderPort,
  type ContextVariableEnablementSnapshot,
} from "../../modules/agents/public.js";
import type { ConversationSkillSet } from "../../shared/domain/conversationSkills.js";
import type { Db } from "../../shared/infra/kysely/types.js";

const mapRevision = (row: {
  id: string;
  snapshot: unknown;
  source_draft_generation: number;
  source_base_published_revision_id: string | null;
  created_at: Date;
  published_at: Date | null;
  published_version: number | null;
}): AgentRevision => ({
  id: row.id,
  snapshot: parseAgentRevisionSnapshot(row.snapshot),
  sourceDraftGeneration: row.source_draft_generation,
  sourceBasePublishedRevisionId: row.source_base_published_revision_id,
  createdAt: new Date(row.created_at),
  publishedAt: row.published_at ? new Date(row.published_at) : null,
  publishedVersion: row.published_version,
});

/** Postgres adapter for the narrow immutable runtime reader. */
export class AgentRevisionRuntimeRepository implements AgentRevisionRuntimeReaderPort, AgentRevisionEnablementReader, AgentPublicationReader {
  constructor(private readonly db: Db) {}

  /** The agent's current published release, joined the one way both reads below take it. */
  private currentRelease(input: { workspaceId: string; agentId: string }) {
    return this.db
      .selectFrom("agents as a")
      .innerJoin("agent_revisions as r", (join) =>
        join.onRef("r.id", "=", "a.published_revision_id")
          .onRef("r.agent_id", "=", "a.id")
          .onRef("r.workspace_id", "=", "a.workspace_id"),
      )
      .where("a.workspace_id", "=", input.workspaceId)
      .where("a.id", "=", input.agentId);
  }

  async isPublished(input: { workspaceId: string; agentId: string }): Promise<boolean> {
    return (await this.currentRelease(input).select("r.id").executeTakeFirst()) !== undefined;
  }

  async findCurrentPublished(input: { workspaceId: string; agentId: string }): Promise<AgentRevision | null> {
    const row = await this.currentRelease(input)
      .select([
        "r.id as id",
        "r.snapshot as snapshot",
        "r.source_draft_generation as source_draft_generation",
        "r.source_base_published_revision_id as source_base_published_revision_id",
        "r.created_at as created_at",
        "r.published_at as published_at",
        "r.published_version as published_version",
      ])
      .executeTakeFirst();
    return row ? mapRevision(row) : null;
  }

  async findRevision(input: { workspaceId: string; agentId: string; revisionId: string }): Promise<AgentRevision | null> {
    const row = await this.db
      .selectFrom("agent_revisions")
      .select([
        "id",
        "snapshot",
        "source_draft_generation",
        "source_base_published_revision_id",
        "created_at",
        "published_at",
        "published_version",
      ])
      .where("workspace_id", "=", input.workspaceId)
      .where("agent_id", "=", input.agentId)
      .where("id", "=", input.revisionId)
      .executeTakeFirst();
    return row ? mapRevision(row) : null;
  }

  async findRevisionEnablements(input: { workspaceId: string; agentId: string; revisionId: string }): Promise<ContextVariableEnablementSnapshot[] | null> {
    const row = await this.db
      .selectFrom("agent_revisions")
      // Postgres hands back only this key of the snapshot, not the release's directives and routines.
      .select(sql<unknown>`snapshot -> 'contextVariableEnablements'`.as("enablements"))
      .where("workspace_id", "=", input.workspaceId)
      .where("agent_id", "=", input.agentId)
      .where("id", "=", input.revisionId)
      .executeTakeFirst();
    return row ? parseContextVariableEnablementSnapshots(row.enablements) : null;
  }

  /**
   * The skills of the release a stored conversation is pinned to (`ConversationReleaseSkillsReader`):
   * `null` when the conversation is pinned to none, `agentSkills` absent when that release predates
   * skill tracking.
   */
  async findConversationRelease(input: { workspaceId: string; conversationId: string }): Promise<{ agentSkills?: ConversationSkillSet } | null> {
    const row = await this.db
      .selectFrom("conversations as c")
      .innerJoin("agent_revisions as r", (join) =>
        join.onRef("r.id", "=", "c.agent_revision_id")
          .onRef("r.workspace_id", "=", "c.workspace_id"),
      )
      .select("r.snapshot as snapshot")
      .where("c.workspace_id", "=", input.workspaceId)
      .where("c.id", "=", input.conversationId)
      .executeTakeFirst();
    if (!row) return null;
    const { agentSkills } = parseAgentRevisionSnapshot(row.snapshot);
    return agentSkills ? { agentSkills } : {};
  }

  /**
   * The named routines as the agent's releases froze them: those `revisionIds` name and the one
   * published now, which `currentRevisionId` names (null when none is). Postgres hands back only
   * those routines of each snapshot. A frozen routine that no longer parses is left out, so its
   * names fall back to what the other releases hold.
   */
  async readRoutineReleases(input: {
    workspaceId: string;
    agentId: string;
    revisionIds: readonly string[];
    routineIds: readonly string[];
  }): Promise<{ currentRevisionId: string | null; routinesByRevision: Map<string, AgentRevisionRoutineSnapshot[]> }> {
    const rows = await sql<{ id: string; is_current: boolean; routines: unknown[] }>`
      SELECT r.id::text AS id, r.id = a.published_revision_id AS is_current,
             CASE WHEN jsonb_typeof(r.snapshot -> 'routines') = 'array' THEN COALESCE((
               SELECT jsonb_agg(routine)
                 FROM jsonb_array_elements(r.snapshot -> 'routines') AS routine
                WHERE routine ->> 'id' = ANY(${sql.val([...input.routineIds])}::text[])
             ), '[]'::jsonb) ELSE '[]'::jsonb END AS routines
        FROM agents AS a
        JOIN agent_revisions AS r ON r.agent_id = a.id AND r.workspace_id = a.workspace_id
       WHERE a.workspace_id = ${input.workspaceId}
         AND a.id = ${input.agentId}
         AND (r.id = ANY(${sql.val([...input.revisionIds])}::uuid[]) OR r.id = a.published_revision_id)
    `.execute(this.db);
    const routinesByRevision = new Map(rows.rows.map((row) => [row.id, row.routines.flatMap((routine) => {
      try {
        return [parseAgentRevisionRoutineSnapshot(routine)];
      } catch {
        return [];
      }
    })]));
    return { currentRevisionId: rows.rows.find((row) => row.is_current)?.id ?? null, routinesByRevision };
  }
}
