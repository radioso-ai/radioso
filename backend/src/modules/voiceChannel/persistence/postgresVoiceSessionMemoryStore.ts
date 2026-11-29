import { sql, type RawBuilder } from "kysely";
import { z } from "zod";

import type { NotificationHandlers } from "../../../shared/infra/postgresNotificationListener.js";
import { anyOf } from "../../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../../shared/infra/kysely/types.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { VoiceExchange } from "../services/voiceSessionMemory.js";
import type {
  StoredVoiceArrival,
  StoredVoiceRequest,
  VoiceSessionMemoryStore,
  VoiceSessionNotices,
} from "../services/voiceSessionSharing.js";

/** The channel every process listens on; a notice carries a session row's id and an arrival number, nothing else. */
const VOICE_SESSION_CHANNEL = "radioso_voice_sessions";

/** How many forgotten sessions one settle deletes. */
const PRUNE_BATCH = 20;

/** `last_exchange`: the exchange without its conversation, which has a column of its own. */
const storedExchangeSchema = z.object({
  utteranceDigest: z.string().min(1),
  reply: z.object({ messageId: z.string(), text: z.string(), partial: z.boolean().optional() }).nullable(),
  spoken: z.object({
    operatorReplies: z.array(z.string()),
    bridge: z.string().nullable(),
    answer: z.array(z.string()),
  }).nullable(),
  cutOffAt: z.number().nullable(),
});

const noteSchema = z.enum(["none", "pending", "recorded"]);

/** An instant in epoch milliseconds, as the timestamp `touched_at` and the note claim hold. */
const instant = (ms: number): RawBuilder<Date> => sql<Date>`to_timestamp(${ms}::double precision / 1000)`;

interface ArrivalRow {
  session_id: string;
  sequence: string;
  in_flight_elsewhere: boolean;
  bridge_at_ms: string | null;
  bridge_cut_off: boolean | null;
  exchange_sequence: string | null;
  exchange_conversation_id: string | null;
  exchange: unknown;
  note: string;
}

const lastExchangeOf = (row: ArrivalRow): StoredVoiceArrival["lastExchange"] => {
  if (row.exchange_sequence === null || row.exchange_conversation_id === null) {
    return null;
  }
  const stored = storedExchangeSchema.safeParse(row.exchange);
  const note = noteSchema.safeParse(row.note);
  if (!stored.success || !note.success) {
    return null;
  }
  return { sequence: row.exchange_sequence, exchange: { ...stored.data, conversationId: row.exchange_conversation_id }, note: note.data };
};

const storedExchangeOf = (exchange: VoiceExchange): z.infer<typeof storedExchangeSchema> => ({
  utteranceDigest: exchange.utteranceDigest,
  reply: exchange.reply,
  spoken: exchange.spoken ? { operatorReplies: [...exchange.spoken.operatorReplies], bridge: exchange.spoken.bridge, answer: [...exchange.spoken.answer] } : null,
  cutOffAt: exchange.cutOffAt,
});

/**
 * What voice sessions remember for the instances that share them, in `voice_session_memories`
 * (migration 284). Every write locks the session's row and decides from that locked row, never from
 * the statement's snapshot, so two instances' writes to one session are ordered. Arriving is one
 * statement: it draws the session's next arrival number under the lock, drops requests past their
 * lifetime, forgets an idle session's exchange and bridge, registers the request, announces the
 * request it overtook when another instance runs that one, and reads back what the request needs.
 * Settling is one statement too, and deletes forgotten sessions as it goes.
 */
export class PostgresVoiceSessionMemoryStore implements VoiceSessionMemoryStore {
  constructor(private readonly db: Db) {}

  async arrive(input: Parameters<VoiceSessionMemoryStore["arrive"]>[0]): Promise<StoredVoiceArrival> {
    const { session, instanceId, now, retention } = input;
    const entry = sql`jsonb_build_object('instance', ${instanceId}::text, 'arrivedAt', ${now}::bigint)`;
    const forgotten = (column: string, otherwise: RawBuilder<unknown> = sql`NULL`) =>
      sql`CASE WHEN idle.forgotten THEN ${otherwise} ELSE ${sql.ref(`m.${column}`)} END`;
    const { rows } = await sql<ArrivalRow>`
      WITH arrived AS (
        INSERT INTO voice_session_memories AS m (workspace_id, agent_id, vendor, session_key, arrivals, touched_at, requests)
        VALUES (${session.workspaceId}::uuid, ${session.agentId}::uuid, ${session.vendor}::text, ${session.sessionKey}::text,
          1, ${instant(now)}, jsonb_build_object('1', ${entry}))
        ON CONFLICT (agent_id, vendor, session_key) DO UPDATE SET
          -- Evaluated on the locked row: the count, the requests and what the row remembers are current.
          (arrivals, touched_at, requests,
            last_bridge_sequence, last_bridge_instance, last_bridge_at_ms, last_bridge_cut_off,
            last_exchange_sequence, last_exchange_conversation_id, last_exchange,
            last_exchange_note, last_exchange_note_claim, last_exchange_note_claimed_at) = (
            SELECT m.arrivals + 1, GREATEST(m.touched_at, ${instant(now)}),
              live.requests || jsonb_build_object((m.arrivals + 1)::text, ${entry}),
              ${forgotten("last_bridge_sequence")}, ${forgotten("last_bridge_instance")},
              ${forgotten("last_bridge_at_ms")}, ${forgotten("last_bridge_cut_off")},
              ${forgotten("last_exchange_sequence")}, ${forgotten("last_exchange_conversation_id")}, ${forgotten("last_exchange")},
              ${forgotten("last_exchange_note", sql`'none'`)}, ${forgotten("last_exchange_note_claim")},
              ${forgotten("last_exchange_note_claimed_at")}
            FROM (
              -- A request past its lifetime belongs to an instance that stopped without settling it.
              SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) AS requests
              FROM jsonb_each(m.requests) e
              WHERE (e.value ->> 'arrivedAt')::bigint > ${now - retention.requestLifetimeMs}::bigint
            ) live
            CROSS JOIN LATERAL (
              SELECT m.touched_at < ${instant(now - retention.forgetAfterMs)} AND live.requests = '{}'::jsonb AS forgotten
            ) idle
          )
        RETURNING m.id, m.arrivals, m.requests, m.last_bridge_instance, m.last_bridge_at_ms, m.last_bridge_cut_off,
          m.last_exchange_sequence, m.last_exchange_conversation_id, m.last_exchange,
          m.last_exchange_note, m.last_exchange_note_claimed_at
      ), announced AS (
        -- The request this one overtook, when it is still in flight on another instance.
        SELECT pg_notify(${VOICE_SESSION_CHANNEL}, json_build_object('session', a.id, 'sequence', (a.arrivals - 1)::text)::text)
        FROM arrived a
        WHERE a.requests -> (a.arrivals - 1)::text ->> 'instance' <> ${instanceId}::text
      )
      SELECT a.id::text AS session_id,
        a.arrivals::text AS sequence,
        EXISTS (SELECT 1 FROM jsonb_each(a.requests) e WHERE e.value ->> 'instance' <> ${instanceId}::text) AS in_flight_elsewhere,
        CASE WHEN a.last_bridge_instance <> ${instanceId}::text THEN a.last_bridge_at_ms::text END AS bridge_at_ms,
        CASE WHEN a.last_bridge_instance <> ${instanceId}::text THEN a.last_bridge_cut_off END AS bridge_cut_off,
        a.last_exchange_sequence::text AS exchange_sequence,
        a.last_exchange_conversation_id::text AS exchange_conversation_id,
        a.last_exchange AS exchange,
        -- A claim its holder never released lapses, so the note may be written again.
        CASE WHEN a.last_exchange_note = 'pending' AND a.last_exchange_note_claimed_at < ${instant(now - retention.noteClaimLifetimeMs)}
          THEN 'none' ELSE a.last_exchange_note END AS note,
        (SELECT count(*) FROM announced) AS announced
      FROM arrived a
    `.execute(this.db);
    const row = rows[0];
    if (!row) {
      throw new Error("Expected the voice session request to be recorded");
    }
    return {
      sessionId: row.session_id,
      sequence: row.sequence,
      inFlightElsewhere: row.in_flight_elsewhere,
      lastBridge: row.bridge_at_ms === null ? null : { atMs: Number(row.bridge_at_ms), cutOff: row.bridge_cut_off },
      lastExchange: lastExchangeOf(row),
    };
  }

  async bridgeSpoken(input: Parameters<VoiceSessionMemoryStore["bridgeSpoken"]>[0]): Promise<void> {
    const { request, instanceId, at } = input;
    await this.db
      .updateTable("voice_session_memories")
      .set({
        last_bridge_sequence: request.sequence,
        last_bridge_instance: instanceId,
        last_bridge_at_ms: at,
        last_bridge_cut_off: null,
        touched_at: sql<Date>`GREATEST(touched_at, ${instant(at)})`,
      })
      .where("id", "=", request.sessionId)
      // A newer request's bridge stays the session's last.
      .where((eb) => eb.or([eb("last_bridge_sequence", "is", null), eb("last_bridge_sequence", "<=", request.sequence)]))
      .execute();
  }

  async settle(input: Parameters<VoiceSessionMemoryStore["settle"]>[0]): Promise<void> {
    const { request, now, cutOff, exchange, retention } = input;
    const sequence = sql`${request.sequence}::bigint`;
    const newer = sql<boolean>`(${exchange !== null}::boolean
      AND (m.last_exchange_sequence IS NULL OR m.last_exchange_sequence < ${sequence}))`;
    const remembered = <T>(value: RawBuilder<T>, column: string) => sql`CASE WHEN ${newer} THEN ${value} ELSE ${sql.ref(`m.${column}`)} END`;
    // A reply stored as its heard part carries its marker already, so no report of it is noted again.
    const note = exchange?.reply?.partial ? "recorded" : "none";
    await sql`
      WITH settled AS (
        UPDATE voice_session_memories m SET
          requests = m.requests - ${request.sequence}::text,
          touched_at = GREATEST(m.touched_at, ${instant(now)}),
          last_bridge_cut_off = CASE WHEN m.last_bridge_sequence = ${sequence} THEN ${cutOff}::boolean ELSE m.last_bridge_cut_off END,
          last_exchange_sequence = ${remembered(sequence, "last_exchange_sequence")},
          last_exchange_conversation_id = ${remembered(sql`${exchange?.conversationId ?? null}::uuid`, "last_exchange_conversation_id")},
          last_exchange = ${remembered(sql`${exchange ? JSON.stringify(storedExchangeOf(exchange)) : null}::jsonb`, "last_exchange")},
          last_exchange_note = ${remembered(sql`${note}::text`, "last_exchange_note")},
          last_exchange_note_claim = ${remembered(sql`NULL::uuid`, "last_exchange_note_claim")},
          last_exchange_note_claimed_at = ${remembered(sql`NULL::timestamptz`, "last_exchange_note_claimed_at")}
        WHERE m.id = ${request.sessionId}::uuid
        RETURNING 1
      ), forgotten AS (
        DELETE FROM voice_session_memories WHERE id IN (
          SELECT idle.id FROM voice_session_memories idle
          WHERE idle.touched_at < ${instant(now - retention.forgetAfterMs)}
            AND idle.id <> ${request.sessionId}::uuid
            AND NOT EXISTS (
              SELECT 1 FROM jsonb_each(idle.requests) e
              WHERE (e.value ->> 'arrivedAt')::bigint > ${now - retention.requestLifetimeMs}::bigint
            )
          ORDER BY idle.touched_at
          LIMIT ${PRUNE_BATCH}
          FOR UPDATE SKIP LOCKED
        )
        RETURNING 1
      )
      SELECT (SELECT count(*) FROM settled) AS settled, (SELECT count(*) FROM forgotten) AS forgotten
    `.execute(this.db);
  }

  async markUnheard(input: Parameters<VoiceSessionMemoryStore["markUnheard"]>[0]): Promise<void> {
    const { request, at } = input;
    await sql`
      UPDATE voice_session_memories
      SET last_exchange = jsonb_set(last_exchange, '{cutOffAt}', to_jsonb(${at}::bigint))
      WHERE id = ${request.sessionId}::uuid
        AND last_exchange_sequence = ${request.sequence}::bigint
        AND last_exchange -> 'cutOffAt' = 'null'::jsonb
    `.execute(this.db);
  }

  async claimNote(input: Parameters<VoiceSessionMemoryStore["claimNote"]>[0]): Promise<boolean> {
    const { request, claim, now, claimLifetimeMs } = input;
    const claimed = await this.db
      .updateTable("voice_session_memories")
      .set({ last_exchange_note: "pending", last_exchange_note_claim: claim, last_exchange_note_claimed_at: instant(now) })
      .where("id", "=", request.sessionId)
      .where("last_exchange_sequence", "=", request.sequence)
      .where((eb) => eb.or([
        eb("last_exchange_note", "=", "none"),
        eb.and([eb("last_exchange_note", "=", "pending"), eb("last_exchange_note_claimed_at", "<", instant(now - claimLifetimeMs))]),
      ]))
      .returning("id")
      .executeTakeFirst();
    return claimed !== undefined;
  }

  async releaseNote(input: Parameters<VoiceSessionMemoryStore["releaseNote"]>[0]): Promise<void> {
    await this.db
      .updateTable("voice_session_memories")
      .set({ last_exchange_note: input.recorded ? "recorded" : "none", last_exchange_note_claim: null, last_exchange_note_claimed_at: null })
      .where("id", "=", input.request.sessionId)
      .where("last_exchange_sequence", "=", input.request.sequence)
      .where("last_exchange_note_claim", "=", input.claim)
      .execute();
  }

  async supersededAmong(requests: StoredVoiceRequest[]): Promise<StoredVoiceRequest[]> {
    if (requests.length === 0) {
      return [];
    }
    // Every request below a session's count was overtaken by the one after it.
    const rows = await this.db
      .selectFrom("voice_session_memories")
      .select(["id", "arrivals"])
      .where((eb) => anyOf(eb.ref("id"), [...new Set(requests.map((request) => request.sessionId))], "uuid[]"))
      .execute();
    const arrivals = new Map(rows.map((row) => [row.id, BigInt(row.arrivals)]));
    return requests.filter((request) => {
      const count = arrivals.get(request.sessionId);
      return count !== undefined && BigInt(request.sequence) < count;
    });
  }
}

const noticeSchema = z.object({
  session: z.string().uuid(),
  sequence: z.string().regex(/^\d+$/u),
});

const parseNotice = (payload: string): StoredVoiceRequest | null => {
  try {
    const parsed = noticeSchema.safeParse(JSON.parse(payload));
    return parsed.success ? { sessionId: parsed.data.session, sequence: parsed.data.sequence } : null;
  } catch {
    return null;
  }
};

/** Supersession notices, heard through the process's Postgres notification listener. */
export class PostgresVoiceSessionNotices implements VoiceSessionNotices {
  constructor(
    private readonly listener: { subscribe(channel: string, handlers: NotificationHandlers): () => void },
    private readonly logger?: Pick<AppLogger, "warn">,
  ) {}

  subscribe(handlers: Parameters<VoiceSessionNotices["subscribe"]>[0]): () => void {
    return this.listener.subscribe(VOICE_SESSION_CHANNEL, {
      notification: (payload) => {
        const notice = parseNotice(payload);
        if (notice) {
          handlers.superseded(notice);
        } else {
          this.logger?.warn({ event: "voice.session_memory_notice_unreadable" }, "Voice session memory notice could not be read");
        }
      },
      listening: () => handlers.listening(),
      interrupted: () => handlers.interrupted(),
    });
  }
}
