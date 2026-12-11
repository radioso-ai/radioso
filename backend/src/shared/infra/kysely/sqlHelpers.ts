import { sql, type Expression, type RawBuilder } from "kysely";

import { routineStepReplyMetadata } from "../../domain/routineStepReply.js";
import { stringifyJsonb } from "../jsonb.js";
import type { JsonValue } from "./schema.js";
import type { Db } from "./types.js";

/**
 * Typed Postgres-specific SQL fragments.
 *
 * This is the **only** place in application code (besides the migration runner) where
 * raw SQL lives. Kysely's builder covers ordinary queries; everything Postgres-specific
 * that the builder can't express — pgvector distance/casts, full-text predicates and
 * ranking, JSONB operators, row-lock clauses, session settings — is expressed here as a
 * small, individually-tested `sql` fragment and imported by repositories. Keeping these
 * centralized makes the escape hatch auditable (the boundary lint allowlists this file)
 * and prevents `sql` tags from sprawling across ~40 repositories.
 *
 * Helpers are added alongside the first repository that needs them (vector/full-text
 * helpers land with the retrieval migration). Each helper ships with a focused test
 * asserting its compiled SQL.
 */

/**
 * Serialize a value as `jsonb`. node-postgres serializes a plain JS object to JSON for a
 * json/jsonb column, but a JS **array** is sent as a Postgres array literal (→ "invalid
 * input syntax for type json"). Stringifying and casting with `::jsonb` is unambiguous for
 * both objects and arrays. Use for every jsonb write value.
 */
export const toJsonb = (value: unknown): RawBuilder<JsonValue> => sql`${JSON.stringify(value)}::jsonb`;

/**
 * Serialize arbitrary text-bearing payloads as `jsonb`, preserving the repository-wide
 * sanitization for NUL bytes and lone surrogates before Postgres sees the value.
 */
export const toSanitizedJsonb = (value: unknown): RawBuilder<JsonValue> => sql`${stringifyJsonb(value)}::jsonb`;

/**
 * jsonb `->> key` — extract a top-level key as text (NULL if absent). Use as a comparison
 * operand, e.g. `.where(jsonbKeyText(eb.ref("metadata_json"), "conversationId"), "=", id)`.
 */
export const jsonbKeyText = (column: Expression<unknown>, key: string): RawBuilder<string | null> =>
  sql`${column} ->> ${key}`;

/**
 * `jsonb_set(coalesce(<column>, '{}'), '{<path>}', <value>, true)` — set/replace a nested
 * key, creating missing parents. `path` is a trusted key sequence; `value` is `toJsonb(...)`.
 */
export const jsonbSet = (
  column: Expression<unknown>,
  path: readonly string[],
  value: Expression<unknown>,
): RawBuilder<JsonValue> =>
  sql`jsonb_set(coalesce(${column}, '{}'::jsonb), ${sql.lit(`{${path.join(",")}}`)}, ${value}, true)`;

/**
 * How many photos a user message carries, in SQL: the length of `imageInput.images` in its
 * metadata when that record is well formed (a text `typedText` and a non-empty list), otherwise 0.
 * The query-side twin of `visibleMessageText`'s `photoCount`; the pair is held to one answer by
 * `visible-message-text-twin.integration.test.ts`.
 */
export const visibleMessagePhotoCountSql = (metadata: Expression<unknown>): RawBuilder<number> =>
  sql`(case when jsonb_typeof(${metadata} -> 'imageInput' -> 'typedText') = 'string' and jsonb_typeof(${metadata} -> 'imageInput' -> 'images') = 'array' then jsonb_array_length(${metadata} -> 'imageInput' -> 'images') else 0 end)`;

/**
 * Whether a message answers a running routine's step (#2029), in SQL: its metadata contains the
 * marker. The query-side twin of `isRoutineStepReply`; never NULL on a non-null metadata column.
 */
export const routineStepReplySql = (metadata: Expression<unknown>): RawBuilder<boolean> =>
  sql`(${metadata} @> ${toJsonb(routineStepReplyMetadata())})`;

/**
 * The text of a user message as a person reads it, in SQL: what the visitor typed when the message
 * carries photos (`imageInput.typedText` in its metadata), otherwise its content. The query-side
 * twin of `visibleMessageText`, for a query that must pick or match a message by the words a
 * person sees: `content` of a message with photos is the turn text, readings included.
 */
export const visibleMessageTextSql = (content: Expression<unknown>, metadata: Expression<unknown>): RawBuilder<string> =>
  sql`(case when ${visibleMessagePhotoCountSql(metadata)} > 0 then ${metadata} -> 'imageInput' ->> 'typedText' else ${content} end)`;

/** `<expression>::text` — cast to text (e.g. to compare a uuid column against an arbitrary string). */
export const castText = (expr: Expression<unknown>): RawBuilder<string> => sql`${expr}::text`;

/**
 * jsonb `||` concatenation (shallow merge), e.g. `config || '{...}'::jsonb`. Right-hand keys
 * win, matching the raw `config = config || EXCLUDED.config` merge pattern. Pass `toJsonb(obj)`
 * for the right operand and `eb.ref("col")` for the existing column.
 */
export const jsonbConcat = (
  left: Expression<unknown>,
  right: Expression<unknown>,
): RawBuilder<JsonValue> => sql`${left} || ${right}`;

/**
 * `now()` — the Postgres transaction clock, for `created_at` / `updated_at` writes that
 * must use the database clock (not the app clock) to match the original raw SQL and stay
 * consistent across rows written in one statement. Prefer this over `new Date()` for
 * server-set timestamps.
 */
export const currentTimestamp = (): RawBuilder<Date> => sql`now()`;

/** The SQLSTATE and constraint name a Postgres error carries, when it carries them. */
export const pgErrorMeta = (error: unknown): { code?: string; constraint?: string } => {
  if (!error || typeof error !== "object") {
    return {};
  }
  const candidate = error as { code?: unknown; constraint?: unknown };
  return {
    code: typeof candidate.code === "string" ? candidate.code : undefined,
    constraint: typeof candidate.constraint === "string" ? candidate.constraint : undefined,
  };
};

/** Postgres' unique violation (`23505`): the row would duplicate a unique key. */
export const isUniqueViolation = (error: unknown): boolean => pgErrorMeta(error).code === "23505";

export const isForeignKeyViolation = (error: unknown): boolean => pgErrorMeta(error).code === "23503";

/**
 * A foreign key violation (`23503`) on one named constraint, including one a delete trigger
 * raises under that name to refuse removing a row something still uses.
 */
export const isForeignKeyViolationOn = (error: unknown, constraint: string): boolean => {
  const meta = pgErrorMeta(error);
  return meta.code === "23503" && meta.constraint === constraint;
};

/**
 * Atomically consumes one abuse-control entry against a sliding window. The `ON CONFLICT`
 * update takes the row lock before it decides whether the window can accept another attempt,
 * so concurrent callers cannot each observe the same remaining slot.
 *
 * Admission weighs the expiring window against the running one: `previous * overlap + current`,
 * where `overlap` falls from 1 to 0 as the current window advances. A caller that spends the
 * whole budget at the end of one window is therefore still over the limit at the start of the
 * next, which a plain per-window counter would admit.
 *
 * Windows sit end to end: the window after an expired one starts where it ended, not at the
 * attempt that opens it, so `overlap` is the share of the expired window still inside the last
 * `windowMs`. Two windows or more after the last one started, nothing overlaps and the next
 * window starts at the attempt.
 */
export const consumeAbuseControlEntry = (input: {
  scope: string;
  subjectKey: string;
  limit: number;
  windowMs: number;
  blockMs: number;
  now: Date;
}): RawBuilder<{
  scope: string;
  subject_key: string;
  attempt_count: number;
  previous_attempt_count: number;
  window_started_at: Date;
  blocked_until: Date | null;
  created_at: Date;
  updated_at: Date;
  weighted_attempt_count: number;
}> => {
  const now = sql`${input.now}::timestamptz`;
  const windowCutoff = new Date(input.now.getTime() - input.windowMs);
  const previousWindowCutoff = new Date(input.now.getTime() - 2 * input.windowMs);
  const blockedUntil = sql`${now} + (${input.blockMs} * interval '1 millisecond')`;
  const nextAttemptCount = sql`case
    when abuse_control_entries.blocked_until > ${now} then abuse_control_entries.attempt_count
    when abuse_control_entries.window_started_at > ${windowCutoff} then abuse_control_entries.attempt_count + 1
    else 1
  end`;
  const nextPreviousAttemptCount = sql`case
    when abuse_control_entries.blocked_until > ${now} then abuse_control_entries.previous_attempt_count
    when abuse_control_entries.window_started_at > ${windowCutoff} then abuse_control_entries.previous_attempt_count
    when abuse_control_entries.window_started_at > ${previousWindowCutoff} then abuse_control_entries.attempt_count
    else 0
  end`;
  const nextWindowStartedAt = sql`case
    when abuse_control_entries.blocked_until > ${now} then abuse_control_entries.window_started_at
    when abuse_control_entries.window_started_at > ${windowCutoff} then abuse_control_entries.window_started_at
    when abuse_control_entries.window_started_at > ${previousWindowCutoff}
      then abuse_control_entries.window_started_at + (${input.windowMs} * interval '1 millisecond')
    else ${now}
  end`;
  const weightedAttemptCount = (
    attemptCount: RawBuilder<unknown>,
    previousAttemptCount: RawBuilder<unknown>,
    windowStartedAt: RawBuilder<unknown>,
  ): RawBuilder<number> => sql`(
    (${previousAttemptCount}) * greatest(
      0,
      1 - (extract(epoch from (${now} - (${windowStartedAt}))) * 1000) / ${input.windowMs}::double precision
    ) + (${attemptCount})
  )`;
  const nextBlockedUntil = sql`case
    when abuse_control_entries.blocked_until > ${now} then abuse_control_entries.blocked_until
    when ${weightedAttemptCount(nextAttemptCount, nextPreviousAttemptCount, nextWindowStartedAt)} > ${input.limit}
      then ${blockedUntil}
    else null
  end`;
  const consumedWeight = weightedAttemptCount(
    sql`abuse_control_entries.attempt_count`,
    sql`abuse_control_entries.previous_attempt_count`,
    sql`abuse_control_entries.window_started_at`,
  );

  return sql`insert into abuse_control_entries as abuse_control_entries (
      scope, subject_key, attempt_count, previous_attempt_count, window_started_at, blocked_until
    ) values (
      ${input.scope}, ${input.subjectKey}, 1, 0, ${now},
      case when ${input.limit} < 1 then ${blockedUntil} else null end
    )
    on conflict (scope, subject_key) do update set
      attempt_count = ${nextAttemptCount},
      previous_attempt_count = ${nextPreviousAttemptCount},
      window_started_at = ${nextWindowStartedAt},
      blocked_until = ${nextBlockedUntil},
      updated_at = now()
    returning scope, subject_key, attempt_count, previous_attempt_count, window_started_at, blocked_until,
      created_at, updated_at, ${consumedWeight} as weighted_attempt_count`;
};

/**
 * `clock_timestamp()` — the wall clock read fresh on each call (unlike `now()`, which is
 * fixed for the whole transaction). Used where rows inserted within one transaction must
 * get strictly increasing timestamps (e.g. message ordering). Do not substitute `now()`.
 */
export const clockTimestamp = (): RawBuilder<Date> => sql`clock_timestamp()`;

/** `now() - make_interval(secs => <seconds>)` — a timestamp `seconds` in the past (DB clock). */
export const nowMinusSeconds = (seconds: number): RawBuilder<Date> =>
  sql`now() - make_interval(secs => ${seconds})`;

/**
 * `clock_timestamp() - make_interval(secs => <seconds>)` — `seconds` before this moment rather than
 * before the transaction's start, for a comparison against times written with `clock_timestamp()`.
 */
export const clockTimestampMinusSeconds = (seconds: number): RawBuilder<Date> =>
  sql`clock_timestamp() - make_interval(secs => ${seconds})`;

/** `now() + make_interval(secs => <seconds>)` — a timestamp `seconds` in the future (DB clock). */
export const nowPlusSeconds = (seconds: number): RawBuilder<Date> =>
  sql`now() + make_interval(secs => ${seconds})`;

/**
 * `SET LOCAL <name> = <value>` — a session setting scoped to the current transaction.
 * Must run inside a transaction (e.g. `db.transaction().execute(...)`) on the same
 * connection as the statements it affects, mirroring how the migration runner and the
 * pgvector index-scan hint use it. `name` and `value` are emitted as raw identifiers/
 * literals, so they must be trusted constants, never user input.
 */
export const setLocal = (name: string, value: string): RawBuilder<unknown> =>
  sql`set local ${sql.raw(name)} = ${sql.raw(value)}`;

/**
 * Transaction-scoped advisory lock for a stable text key. Callers use this to
 * serialize a short get-or-create transaction without holding application data
 * in the lock key. PostgreSQL releases the lock automatically at transaction end.
 */
export const transactionAdvisoryLock = (key: string): RawBuilder<unknown> =>
  sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`;

/**
 * Session-level advisory lock statements for adapters that must hold one lock
 * on one pinned database connection across calls. The lock key is always bound
 * as a parameter; callers must unlock on the same connection that acquired it.
 */
export const sessionAdvisoryLock = (key: string): RawBuilder<unknown> =>
  sql`select pg_advisory_lock(hashtextextended(${key}, 0))`;

export const trySessionAdvisoryLock = (key: string): RawBuilder<{ acquired: boolean }> =>
  sql<{ acquired: boolean }>`select pg_try_advisory_lock(hashtextextended(${key}, 0)) as acquired`;

export const sessionAdvisoryUnlock = (key: string): RawBuilder<{ released: boolean }> =>
  sql<{ released: boolean }>`select pg_advisory_unlock(hashtextextended(${key}, 0)) as released`;

/**
 * Whether a table (or other relation) currently exists, via `to_regclass`. Mirrors the
 * defensive guard some repositories use before querying a table that may be absent in a
 * partially-migrated schema (returns NULL rather than erroring on a missing relation).
 * `name` is a trusted constant, never user input.
 */
export const tableExists = async (db: Db, name: string): Promise<boolean> => {
  const result = await sql<{ reg: string | null }>`select to_regclass(${name}) as reg`.execute(db);
  return (result.rows[0]?.reg ?? null) !== null;
};

/**
 * Whether `text` contains one of `valueTexts`: a substring, ignoring case, with runs of whitespace
 * in `text` collapsed to one space (the values come collapsed, from `matchableValueTexts`). False
 * for no values. `strpos`, not `LIKE`, so a value's `%` or `_` is only itself.
 */
export const containsAnyValueText = (text: Expression<unknown>, valueTexts: readonly string[]): RawBuilder<boolean> =>
  sql`exists (select 1 from unnest(${sql.val([...valueTexts])}::text[]) as value_text
               where strpos(lower(regexp_replace(${text}, '\\s+', ' ', 'g')), lower(value_text)) > 0)`;

/** Whether any string anywhere in the jsonb `document` contains one of `valueTexts`, by {@link containsAnyValueText}'s rule; keys are not read. */
export const jsonbStringContainsAnyValueText = (document: Expression<unknown>, valueTexts: readonly string[]): RawBuilder<boolean> =>
  sql`exists (select 1 from jsonb_path_query(${document}, 'strict $.**') as leaf
               where jsonb_typeof(leaf) = 'string'
                 and ${containsAnyValueText(sql`leaf #>> '{}'`, valueTexts)})`;

/**
 * `<expression> = ANY(<values>::<pgArrayType>)` — array membership, the Kysely-typed
 * equivalent of the raw `col = ANY($1::uuid[])` pattern. `pgArrayType` is a trusted
 * constant such as `"uuid[]"` or `"text[]"`.
 */
export const anyOf = (
  expression: Expression<unknown>,
  values: readonly unknown[],
  pgArrayType: string,
): RawBuilder<boolean> => sql`${expression} = any(${sql.val(values)}::${sql.raw(pgArrayType)})`;

/**
 * `<expected> IS NULL OR date_trunc('milliseconds', <column>) = date_trunc('milliseconds', <expected>)`
 * — an optimistic-concurrency guard for an UPDATE/DELETE predicate: skip the check when `expected`
 * is `undefined`/`null` (no version gating requested by the caller), otherwise require the column
 * to match at millisecond precision. JS `Date` only carries millisecond precision while Postgres
 * `timestamptz` carries microseconds, so a plain `=` would spuriously fail on a timestamp that
 * round-tripped through the app.
 *
 * Push this into the mutation's own `WHERE` (or an `ON CONFLICT ... DO UPDATE ... WHERE`) rather
 * than comparing a freshly-read row to an expected value beforehand: a separate read-then-compare
 * leaves a window where a concurrent writer's change lands between the read and the write.
 */
export const optionalTimestampMatch = (
  column: Expression<unknown>,
  expected: Date | null | undefined,
): RawBuilder<boolean> =>
  sql`(${expected ?? null}::timestamptz IS NULL OR date_trunc('milliseconds', ${column}) = date_trunc('milliseconds', ${expected ?? null}::timestamptz))`;

/**
 * `date_trunc('milliseconds', <column>) = date_trunc('milliseconds', <expected>)` when `expected`
 * is a timestamp, or always `false` when `expected` is `null`. Use as an
 * `ON CONFLICT ... DO UPDATE SET ... WHERE` guard for a proposal drafted against "no row exists
 * yet": if a row now exists (a conflict occurs) the guard is false, so the `DO UPDATE` is skipped
 * and the statement becomes a no-op for that row instead of silently overwriting a row the caller
 * never saw. Contrast with {@link optionalTimestampMatch}, whose `null`/`undefined` means "no
 * gating" rather than "expect absence".
 */
export const timestampMatchOrAbsent = (
  column: Expression<unknown>,
  expected: Date | null,
): RawBuilder<boolean> =>
  expected === null
    ? sql`false`
    : sql`date_trunc('milliseconds', ${column}) = date_trunc('milliseconds', ${expected}::timestamptz)`;

/**
 * `pg_snapshot_xmin(pg_current_snapshot())` as text: the oldest transaction id still running when
 * the snapshot was taken (in a repeatable-read transaction, the transaction's own snapshot). Every
 * transaction below it has finished, so no row one of them writes can appear later.
 */
export const snapshotHorizon = (): RawBuilder<string> =>
  sql`pg_snapshot_xmin(pg_current_snapshot())::text`;

/**
 * How many transaction ids the snapshot's horizon trails its newest (`xmax - xmin`), as text. It
 * grows while one long write transaction holds the horizon back.
 */
export const snapshotHorizonSpan = (): RawBuilder<string> =>
  sql`(pg_snapshot_xmax(pg_current_snapshot())::text::numeric - pg_snapshot_xmin(pg_current_snapshot())::text::numeric)::text`;

/** `(<document> -> <field>) ?| <keys>`: the object at `field` has any of `keys`. */
export const jsonbFieldHasAnyKey = (document: Expression<unknown>, field: string, keys: readonly string[]): RawBuilder<boolean> =>
  sql`(${document} -> ${field}) ?| ${sql.val([...keys])}::text[]`;

/** `<transaction column> < <horizon>::xid8`: the row's transaction finished before the horizon. */
export const finishedBefore = (txColumn: Expression<unknown>, horizon: string): RawBuilder<boolean> =>
  sql`${txColumn} < ${horizon}::xid8`;

/**
 * `(<transaction column>, <position column>) > (<tx>::xid8, <position>::bigint)`: the row comes
 * after a log cursor in (transaction, position) order.
 */
export const logRowAfter = (
  txColumn: Expression<unknown>,
  positionColumn: Expression<unknown>,
  cursor: { tx: string; position: string },
): RawBuilder<boolean> =>
  sql`(${txColumn}, ${positionColumn}) > (${cursor.tx}::xid8, ${cursor.position}::bigint)`;
