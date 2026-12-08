import { sql } from "kysely";

import { VOICE_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import { isVoiceVendorAccount } from "../../../shared/domain/voiceVendor.js";
import type { Db } from "../../../shared/infra/kysely/types.js";
import type { VoiceCallMeterStore } from "../callMeterDomain.js";

/** How many idle call meters one session start clears out, so a start never waits on a backlog. */
const IDLE_METER_PRUNE_LIMIT = 100;

/** A call as its voice session names it; a session whose agent is gone has no meter left (it cascades). */
interface MeteredCall {
  agent_id: string | null;
  vendor: string;
  session_key: string;
}

/** Deletes the meters of the given calls in the workspace; returns how many it deleted. */
export const eraseCallMeters = async (db: Db, workspaceId: string, calls: readonly MeteredCall[]): Promise<number> => {
  const keyed = calls.flatMap((call) => (call.agent_id === null ? [] : [{ ...call, agent_id: call.agent_id }]));
  if (keyed.length === 0) return 0;
  const deleted = await db
    .deleteFrom("voice_call_meters")
    .where("workspace_id", "=", workspaceId)
    .where((eb) => eb(eb.refTuple("agent_id", "vendor", "session_key"), "in", keyed.map((call) => eb.tuple(call.agent_id, call.vendor, call.session_key))))
    .executeTakeFirst();
  return Number(deleted.numDeletedRows);
};

/** Deletes every call meter of the workspace; returns how many it deleted. */
export const eraseWorkspaceCallMeters = async (db: Db, workspaceId: string): Promise<number> => {
  const deleted = await db.deleteFrom("voice_call_meters").where("workspace_id", "=", workspaceId).executeTakeFirst();
  return Number(deleted.numDeletedRows);
};

/**
 * Clears out a few of the agent's call meters idle past the gap cap. A later turn of such a call
 * starts a new meter and charges at most what the old one would have, the cap, so the old row holds
 * nothing a charge needs.
 */
export const pruneIdleCallMeters = async (db: Db, agent: { workspaceId: string; agentId: string }): Promise<void> => {
  await db
    .deleteFrom("voice_call_meters")
    .where("id", "in", (qb) => qb
      .selectFrom("voice_call_meters")
      .select("id")
      .where("workspace_id", "=", agent.workspaceId)
      .where("agent_id", "=", agent.agentId)
      .where("metered_until", "<", sql<Date>`now() - make_interval(secs => ${VOICE_BEHAVIOR.callMeterMaxChargeSeconds})`)
      .limit(IDLE_METER_PRUNE_LIMIT))
    .execute();
};

/**
 * `voice_call_meters`: one row per call, keyed like its voice session. Each advance is one upsert,
 * so instances metering the same call serialize on its row: the first creates it, charging from the
 * session's start when Radioso started it (a `voice_sessions` row a start minted, with its
 * `start_expires_at`) on the vendor account that start records, and every later one charges the
 * span since `metered_until`, capped, and moves it forward, never back. The charge is whole seconds
 * of the exact running total, so turns' rounding never adds up. A call no start minted runs on
 * `unstartedAccount`, and on Radioso's account none is metered: the advance writes nothing and
 * answers `not_started`, so a session key a page chose, or a row a first turn bound, never opens a
 * meter on Radioso's account.
 *
 * `at` is the instance's clock, the session's start the database's; a start that reads later than
 * `at` starts the meter at `at`, so skew between them never charges time that did not pass.
 */
export class VoiceCallMeterRepository implements VoiceCallMeterStore {
  constructor(private readonly db: Db) {}

  async advance(input: Parameters<VoiceCallMeterStore["advance"]>[0]): Promise<Awaited<ReturnType<VoiceCallMeterStore["advance"]>>> {
    const { session } = input;
    const at = sql`${input.at.toISOString()}::timestamptz`;
    const maxMs = input.maxChargeSeconds * 1_000;
    const result = await sql<{ last_charged_seconds: number | null; vendor_credential: string | null; not_started: boolean }>`
      WITH started AS (
        SELECT created_at, vendor_credential FROM voice_sessions
         WHERE workspace_id = ${session.workspaceId} AND agent_id = ${session.agentId}
           AND vendor = ${session.vendor} AND session_key = ${session.sessionKey}
           AND start_expires_at IS NOT NULL
      ), start AS (
        SELECT least(${at}, coalesce((SELECT created_at FROM started), ${at})) AS started_at,
               coalesce((SELECT vendor_credential FROM started), ${input.unstartedAccount}::text) AS vendor_credential,
               NOT EXISTS (SELECT 1 FROM started) AND ${input.unstartedAccount}::text = 'platform' AS not_started
      ), first_charge AS (
        SELECT started_at, vendor_credential, least(${maxMs}, round(extract(epoch FROM (${at} - started_at)) * 1000))::bigint AS ms
          FROM start WHERE NOT not_started
      ), charged AS (
      INSERT INTO voice_call_meters AS m
        (workspace_id, agent_id, vendor, session_key, vendor_credential, started_at, metered_until, metered_ms, last_charged_seconds)
      SELECT ${session.workspaceId}, ${session.agentId}, ${session.vendor}, ${session.sessionKey}, vendor_credential,
             started_at, ${at}, ms, ceil(ms / 1000.0)::int
        FROM first_charge
      ON CONFLICT (agent_id, vendor, session_key) DO UPDATE SET
        metered_until = greatest(m.metered_until, excluded.metered_until),
        metered_ms = m.metered_ms + least(${maxMs}, greatest(0, round(extract(epoch FROM (excluded.metered_until - m.metered_until)) * 1000)))::bigint,
        last_charged_seconds = (
          ceil((m.metered_ms + least(${maxMs}, greatest(0, round(extract(epoch FROM (excluded.metered_until - m.metered_until)) * 1000)))) / 1000.0)
          - ceil(m.metered_ms / 1000.0)
        )::int
      WHERE m.workspace_id = ${session.workspaceId}
      RETURNING last_charged_seconds, vendor_credential
      )
      SELECT charged.last_charged_seconds, charged.vendor_credential, start.not_started
        FROM start LEFT JOIN charged ON true`.execute(this.db);
    const row = result.rows[0];
    if (row?.not_started) return "not_started";
    if (!row || row.last_charged_seconds === null || row.vendor_credential === null || !isVoiceVendorAccount(row.vendor_credential)) {
      throw new Error("Voice call meter row is missing after its advance");
    }
    return { seconds: row.last_charged_seconds, vendorCredential: row.vendor_credential };
  }
}
