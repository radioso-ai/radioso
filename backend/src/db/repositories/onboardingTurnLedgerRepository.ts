import { sql } from "kysely";

import { CopilotThreadRepository } from "./copilotThreadRepository.js";
import { decideProbeTurnClaim } from "../../modules/onboarding/domain/turnRoom.js";
import type { ProbeTurnClaim } from "../../modules/onboarding/contracts/turnRoom.js";
import { transactionAdvisoryLock } from "../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/** The turns the cap counts for a workspace: Ray's operator messages in its briefs' threads, and the probe keys on its briefs. */
const usedTurns = async (db: Db, workspaceId: string): Promise<number> => {
  const briefs = await db
    .selectFrom("onboarding_briefs")
    .select(["copilot_conversation_id", sql<number>`CASE WHEN jsonb_typeof(observed -> 'probeTurns') = 'array' THEN jsonb_array_length(observed -> 'probeTurns') ELSE 0 END`.as("probes")])
    // Through the agent, so the brief's unique `agent_id` index serves the lookup.
    .where("agent_id", "in", (eb) => eb.selectFrom("agents").select("id").where("workspace_id", "=", workspaceId))
    .execute();
  const conversationIds = briefs.flatMap((brief) => (brief.copilot_conversation_id ? [brief.copilot_conversation_id] : []));
  const rayTurns = await new CopilotThreadRepository(db).countOperatorMessages({ workspaceId, conversationIds });
  return rayTurns + briefs.reduce((total, brief) => total + Number(brief.probes), 0);
};

/**
 * The one count of onboarding turns, and the ledger a probe takes its turn from. Both read the
 * same two tables, so a Ray turn and a probe see one number.
 */
export class OnboardingTurnLedgerRepository {
  constructor(private readonly db: Db) {}

  used(workspaceId: string): Promise<number> {
    return usedTurns(this.db, workspaceId);
  }

  /**
   * Claims a probe turn in one transaction. The workspace's lock serializes claims, so two probes
   * cannot both read 79 and pass; a refusal and a repeat of a claimed key write nothing.
   */
  async claim(input: { workspaceId: string; briefId: string; key: string; limit: number | null }): Promise<ProbeTurnClaim> {
    // With no limit there is nothing to count against: the key is recorded, so the turn still shows in the count.
    if (input.limit === null) return this.recordUnlimited(input);
    return this.db.transaction().execute(async (trx) => {
      await transactionAdvisoryLock(`onboarding_turns:${input.workspaceId}`).execute(trx);
      const brief = await trx
        .selectFrom("onboarding_briefs")
        .select(sql<boolean>`COALESCE(observed -> 'probeTurns', '[]'::jsonb) @> jsonb_build_array(${input.key}::text)`.as("claimed"))
        .where("id", "=", input.briefId)
        .where("workspace_id", "=", input.workspaceId)
        .executeTakeFirst();
      if (!brief) throw new Error("The brief the probe turn belongs to is gone");
      const decision = decideProbeTurnClaim({ alreadyClaimed: brief.claimed, used: brief.claimed ? 0 : await usedTurns(trx, input.workspaceId), limit: input.limit });
      if (decision !== "claimed") return decision;
      await trx
        .updateTable("onboarding_briefs")
        .set({ observed: sql`jsonb_set(observed, '{probeTurns}', COALESCE(observed -> 'probeTurns', '[]'::jsonb) || jsonb_build_array(${input.key}::text))` })
        .where("id", "=", input.briefId)
        .execute();
      return decision;
    });
  }

  private async recordUnlimited(input: { workspaceId: string; briefId: string; key: string }): Promise<ProbeTurnClaim> {
    const recorded = await this.db
      .updateTable("onboarding_briefs")
      .set({ observed: sql`jsonb_set(observed, '{probeTurns}', COALESCE(observed -> 'probeTurns', '[]'::jsonb) || jsonb_build_array(${input.key}::text))` })
      .where("id", "=", input.briefId)
      .where("workspace_id", "=", input.workspaceId)
      .where(sql<boolean>`NOT (COALESCE(observed -> 'probeTurns', '[]'::jsonb) @> jsonb_build_array(${input.key}::text))`)
      .executeTakeFirst();
    if (Number(recorded.numUpdatedRows) > 0) return "claimed";
    const exists = await this.db.selectFrom("onboarding_briefs").select("id").where("id", "=", input.briefId).where("workspace_id", "=", input.workspaceId).executeTakeFirst();
    if (!exists) throw new Error("The brief the probe turn belongs to is gone");
    return "already_claimed";
  }
}
