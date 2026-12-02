import { sql } from "kysely";

import {
  audiencePulseShareSnapshotSchema,
  type AudiencePulseShareCreateRecord,
  type AudiencePulseShareRecord,
  type AudiencePulseShareRevokeResult,
  type AudiencePulseShareStore,
} from "../../modules/audiencePulse/contracts/share.js";
import { toJsonb } from "../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/** An ended (revoked or expired) link is kept this long, then deleted when its workspace next creates one. */
const ENDED_SHARE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

interface ShareListRow {
  id: string;
  token_hint: string;
  created_at: Date;
  expires_at: Date;
  view_count: number;
  last_viewed_at: Date | null;
  report_period: { start: string; end: string };
  report_generated_at: Date;
  summary_included: boolean;
}

const toRecord = (row: ShareListRow): AudiencePulseShareRecord => ({
  id: row.id,
  tokenHint: row.token_hint,
  createdAt: new Date(row.created_at),
  expiresAt: new Date(row.expires_at),
  viewCount: row.view_count,
  lastViewedAt: row.last_viewed_at ? new Date(row.last_viewed_at) : null,
  reportPeriod: { start: row.report_period.start, end: row.report_period.end },
  reportGeneratedAt: new Date(row.report_generated_at),
  summaryIncluded: row.summary_included,
});

/** Postgres adapter for Audience Pulse share links. Tokens arrive already hashed; none is stored. */
export class AudiencePulseShareRepository implements AudiencePulseShareStore {
  constructor(private readonly db: Db) {}

  async createWithinLimit(input: AudiencePulseShareCreateRecord): Promise<AudiencePulseShareRecord | null> {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`audience-pulse-shares:${input.workspaceId}`}, 0))`.execute(trx);

      const cutoff = new Date(input.now.getTime() - ENDED_SHARE_RETENTION_MS);
      await trx.deleteFrom("audience_pulse_shares")
        .where("workspace_id", "=", input.workspaceId)
        .where((eb) => eb.or([eb("revoked_at", "<", cutoff), eb("expires_at", "<", cutoff)]))
        .execute();

      const live = await trx.selectFrom("audience_pulse_shares")
        .select(({ fn }) => fn.countAll<number>().as("count"))
        .where("workspace_id", "=", input.workspaceId)
        .where("revoked_at", "is", null)
        .where("expires_at", ">", input.now)
        .executeTakeFirstOrThrow();
      if (Number(live.count) >= input.limit) return null;

      await trx.insertInto("audience_pulse_shares").values({
        id: input.id,
        workspace_id: input.workspaceId,
        created_by_user_id: input.createdByUserId,
        token_hash: input.tokenHash,
        token_hint: input.tokenHint,
        brand_agent_id: input.brandAgentId,
        snapshot: toJsonb(input.snapshot),
        report_generated_at: input.reportGeneratedAt,
        summary_included: input.summaryIncluded,
        expires_at: input.expiresAt,
        created_at: input.now,
      }).execute();

      return {
        id: input.id,
        tokenHint: input.tokenHint,
        createdAt: input.now,
        expiresAt: input.expiresAt,
        viewCount: 0,
        lastViewedAt: null,
        reportPeriod: { start: input.snapshot.period.start, end: input.snapshot.period.end },
        reportGeneratedAt: input.reportGeneratedAt,
        summaryIncluded: input.summaryIncluded,
      };
    });
  }

  async listLive(input: { workspaceId: string; now: Date }): Promise<AudiencePulseShareRecord[]> {
    const rows = await this.db.selectFrom("audience_pulse_shares")
      .select([
        "id", "token_hint", "created_at", "expires_at", "view_count", "last_viewed_at",
        "report_generated_at", "summary_included",
        sql<{ start: string; end: string }>`snapshot -> 'period'`.as("report_period"),
      ])
      .where("workspace_id", "=", input.workspaceId)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", input.now)
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .execute();
    return rows.map((row) => toRecord(row));
  }

  async revoke(input: { workspaceId: string; shareId: string; now: Date }): Promise<AudiencePulseShareRevokeResult> {
    const revoked = await this.db.updateTable("audience_pulse_shares")
      .set({ revoked_at: input.now })
      .where("id", "=", input.shareId)
      .where("workspace_id", "=", input.workspaceId)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", input.now)
      .returning("id")
      .executeTakeFirst();
    if (revoked) return "revoked";
    const existing = await this.db.selectFrom("audience_pulse_shares")
      .select("id")
      .where("id", "=", input.shareId)
      .where("workspace_id", "=", input.workspaceId)
      .executeTakeFirst();
    return existing ? "already_ended" : "not_found";
  }

  async readLive(input: { tokenHash: string; now: Date; countView: boolean }) {
    const row = input.countView
      ? await this.db.updateTable("audience_pulse_shares")
        .set({ view_count: sql<number>`view_count + 1`, last_viewed_at: input.now })
        .where("token_hash", "=", input.tokenHash)
        .where("revoked_at", "is", null)
        .where("expires_at", ">", input.now)
        .returning(["created_at", "expires_at", "snapshot"])
        .executeTakeFirst()
      : await this.db.selectFrom("audience_pulse_shares")
        .select(["created_at", "expires_at", "snapshot"])
        .where("token_hash", "=", input.tokenHash)
        .where("revoked_at", "is", null)
        .where("expires_at", ">", input.now)
        .executeTakeFirst();
    if (!row) return null;
    // A snapshot that no longer parses is unavailable, exactly like an unknown link.
    const snapshot = audiencePulseShareSnapshotSchema.safeParse(row.snapshot);
    return snapshot.success
      ? { createdAt: new Date(row.created_at), expiresAt: new Date(row.expires_at), snapshot: snapshot.data }
      : null;
  }

  async readLogoOwner(input: { tokenHash: string; now: Date }): Promise<{ workspaceId: string; agentId: string } | null> {
    const row = await this.db.selectFrom("audience_pulse_shares")
      .select(["workspace_id", "brand_agent_id"])
      .where("token_hash", "=", input.tokenHash)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", input.now)
      .executeTakeFirst();
    return row?.brand_agent_id ? { workspaceId: row.workspace_id, agentId: row.brand_agent_id } : null;
  }
}
