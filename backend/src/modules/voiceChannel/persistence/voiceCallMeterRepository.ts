import { sql } from "kysely";

import { isVoiceVendorCredential } from "../../../shared/domain/voiceVendor.js";
import type { Db } from "../../../shared/infra/kysely/types.js";
import type { VoiceCallMeterStore } from "../callMeterDomain.js";

/**
 * `voice_call_meters`: one row per call, keyed like its voice session. Each advance is one upsert,
 * so instances metering the same call serialize on its row: the first creates it, charging from the
 * session's start when Radioso started it (`voice_sessions.created_at`), and every later one
 * charges the span since `metered_until`, capped, and moves it forward, never back. The charge is
 * whole seconds of the exact running total, so turns' rounding never adds up.
 *
 * `at` is the instance's clock, the session's start the database's; a start that reads later than
 * `at` starts the meter at `at`, so skew between them never charges time that did not pass.
 */
export class VoiceCallMeterRepository implements VoiceCallMeterStore {
  constructor(private readonly db: Db) {}

  async advance(input: Parameters<VoiceCallMeterStore["advance"]>[0]): Promise<Awaited<ReturnType<VoiceCallMeterStore["advance"]>>> {
    const { session, credentialIfNew } = input;
    const at = sql`${input.at.toISOString()}::timestamptz`;
    const maxMs = input.maxChargeSeconds * 1_000;
    const result = await sql<{ last_charged_seconds: number; vendor_credential: string }>`
      WITH start AS (
        SELECT least(${at}, coalesce((
          SELECT created_at FROM voice_sessions
           WHERE workspace_id = ${session.workspaceId} AND agent_id = ${session.agentId}
             AND vendor = ${session.vendor} AND session_key = ${session.sessionKey}
        ), ${at})) AS started_at
      ), first_charge AS (
        SELECT started_at, least(${maxMs}, round(extract(epoch FROM (${at} - started_at)) * 1000))::bigint AS ms FROM start
      )
      INSERT INTO voice_call_meters AS m
        (workspace_id, agent_id, vendor, session_key, vendor_credential, started_at, metered_until, metered_ms, last_charged_seconds)
      SELECT ${session.workspaceId}, ${session.agentId}, ${session.vendor}, ${session.sessionKey}, ${credentialIfNew},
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
      RETURNING last_charged_seconds, vendor_credential`.execute(this.db);
    const row = result.rows[0];
    if (!row || !isVoiceVendorCredential(row.vendor_credential)) {
      throw new Error("Voice call meter row is missing after its advance");
    }
    return { seconds: row.last_charged_seconds, vendorCredential: row.vendor_credential };
  }
}
