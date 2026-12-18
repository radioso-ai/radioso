import { sql } from "kysely";

import type { NormalizedAgentInput } from "../../modules/agents/public.js";
import { MANUALLY_ADDED_DOCUMENTS_SOURCE_ID } from "../../modules/documents/contracts/index.js";
import { currentTimestamp, toJsonb } from "../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../shared/infra/kysely/types.js";

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

const toRetrieveSkillSourceScope = (
  sourceScope: NormalizedAgentInput["sourceScope"],
): "all" | { sourceIds: string[] } =>
  sourceScope.mode === "selected"
    ? { sourceIds: sourceScope.sourceIds }
    : "all";

/**
 * The default-answer retrieve skill's `agent_skills.config` projection - the same shape
 * migration 110 backfilled and `syncDefaultRetrieveSkill` keeps in sync. Exported so a
 * caller building an equivalent skill row outside a real transaction (the in-memory test
 * fakes in `tests/support/`) projects from this one definition instead of a drifting copy.
 * Takes only the fields it needs (rather than the full `NormalizedAgentInput`) so a already
 * persisted `AgentRecord` - whose optional-in-`AgentInput` fields are always present, just
 * not typed as `Required` - satisfies it too.
 */
export const toDefaultRetrieveSkillConfig = (
  agent: Pick<NormalizedAgentInput, "skillSettings" | "sourceScope" | "suggestedQuestionsEnabled">,
): Record<string, unknown> => {
  const retrievalSettings = asRecord(agent.skillSettings["retrieval.answer"]);
  const { customInstruction, similarityThreshold: _similarityThreshold, ...settings } = retrievalSettings;
  return {
    ...settings,
    ...(typeof customInstruction === "string" ? { instruction: customInstruction } : {}),
    sourceScope: toRetrieveSkillSourceScope(agent.sourceScope),
    suggestedQuestionsEnabled: agent.suggestedQuestionsEnabled,
    exposedInputs: { query: true },
  };
};

const persistableSourceIds = (sourceScope: NormalizedAgentInput["sourceScope"]): Array<string | null> =>
  sourceScope.mode === "selected"
    ? sourceScope.sourceIds.map((sourceId) => sourceId === MANUALLY_ADDED_DOCUMENTS_SOURCE_ID ? null : sourceId)
    : [];

export const replaceAgentSourceScope = async (
  db: Db,
  agentId: string,
  sourceScope: NormalizedAgentInput["sourceScope"],
): Promise<void> => {
  await db
    .deleteFrom("agent_document_sources")
    .where("agent_id", "=", agentId)
    .execute();
  const sourceIds = persistableSourceIds(sourceScope);
  if (sourceScope.mode !== "selected" || sourceIds.length === 0) {
    return;
  }
  await sql`
    INSERT INTO agent_document_sources (agent_id, source_id)
    SELECT ${agentId}::uuid, UNNEST(${sql.val(sourceIds)}::uuid[])
    ON CONFLICT DO NOTHING
  `.execute(db);
};

/**
 * Keeps the agent's default-answer retrieve skill (`agent_skills` row named
 * "answer") aligned with its retrieval settings, creating it when absent.
 *
 * Migration 110 backfilled this row only for agents that existed when it ran;
 * every agent created since the unified skill model (#766) never got one, so
 * the Skills UI has no retrieve card to show and no skillId an operator could
 * PATCH. Self-healing here (on both create and update) closes that gap for an
 * agent as soon as either path touches it, without a separate backfill.
 *
 * Tries the update first because it is the common case (a row already exists).
 * Only inserts when no row was updated *and* the agent has no default-answer
 * skill of any other kind - `agent_skills_one_default_answer` allows exactly
 * one, and a differently-kinded one would mean an operator deliberately swapped
 * retrieval out as the agent's default answer, which this sync must not undo.
 */
export const syncDefaultRetrieveSkill = async (
  db: Db,
  workspaceId: string,
  agentId: string,
  agent: NormalizedAgentInput,
): Promise<boolean> => {
  const config = toDefaultRetrieveSkillConfig(agent);
  const updated = await db
    .updateTable("agent_skills")
    .set({
      enabled: agent.retrievalEnabled,
      // Replace the projected retrieve config instead of shallow-merging so
      // sourceScope and renamed instruction fields cannot retain stale values.
      config: toJsonb(config),
      updated_at: currentTimestamp(),
    })
    .where("agent_id", "=", agentId)
    .where("kind", "=", "retrieve")
    .where("invocation_mode", "=", "default_answer")
    .returning("id")
    .executeTakeFirst();
  if (updated) {
    return true;
  }
  const inserted = await sql<{ id: string }>`
    INSERT INTO agent_skills (
      id, workspace_id, agent_id, skill_name, kind, target_type, target_id, config, invocation_mode, enabled
    )
    SELECT gen_random_uuid(), ${workspaceId}, ${agentId}, 'answer', 'retrieve', 'source_scope', NULL, ${toJsonb(config)}, 'default_answer', ${agent.retrievalEnabled}
    WHERE NOT EXISTS (
      SELECT 1 FROM agent_skills WHERE agent_id = ${agentId} AND invocation_mode = 'default_answer'
    )
    ON CONFLICT (agent_id, skill_name) DO NOTHING
    RETURNING id
  `.execute(db);
  return inserted.rows.length > 0;
};
