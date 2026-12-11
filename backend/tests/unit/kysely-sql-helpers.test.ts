import { Kysely, PostgresDialect, sql } from "kysely";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";

import type { DB } from "../../src/shared/infra/kysely/schema.js";
import { pgVectorCosineDistance, pgVectorText, serializePgVector, toPgVector } from "../../src/shared/infra/kysely/pgVectorSql.js";
import { anyOf, castText, clockTimestamp, containsAnyValueText, finishedBefore, isForeignKeyViolationOn, jsonbStringContainsAnyValueText, consumeAbuseControlEntry, jsonbConcat, jsonbKeyText, jsonbSet, logRowAfter, optionalTimestampMatch, routineStepReplySql, setLocal, snapshotHorizon, timestampMatchOrAbsent, toJsonb, toSanitizedJsonb, transactionAdvisoryLock } from "../../src/shared/infra/kysely/sqlHelpers.js";

// Compilation is synchronous and never touches the pool, so a Kysely bound to a dummy pool
// is enough to assert the SQL each helper emits.
const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: {} as Pool }) });

describe("kysely sqlHelpers", () => {
  it("emits parameterized pgvector casts and cosine distance", () => {
    const vector = serializePgVector([1, 0, -0.5]);
    expect(vector).toBe("[1,0,-0.5]");
    expect(toPgVector(vector).compile(db)).toMatchObject({
      sql: "$1::vector",
      parameters: [vector],
    });
    expect(pgVectorText(sql.ref("embedding")).compile(db).sql).toBe('"embedding"::text');
    const distance = pgVectorCosineDistance(sql.ref("stored"), toPgVector(vector)).compile(db);
    expect(distance.sql).toBe('"stored" <=> $1::vector');
    expect(distance.parameters).toEqual([vector]);
  });

  it("finds a reply to a running routine's step by its metadata containing the marker", () => {
    expect(routineStepReplySql(sql.ref("m.metadata_json")).compile(db)).toMatchObject({
      sql: '("m"."metadata_json" @> $1::jsonb)',
      parameters: ['{"routineStepReply":true}'],
    });
  });

  it("setLocal emits a transaction-scoped SET LOCAL with no parameters", () => {
    const compiled = setLocal("statement_timeout", "0").compile(db);

    expect(compiled.sql).toBe("set local statement_timeout = 0");
    expect(compiled.parameters).toEqual([]);
  });

  it("emits the event log's snapshot horizon and (transaction, position) cursor comparisons", () => {
    expect(snapshotHorizon().compile(db).sql).toBe("pg_snapshot_xmin(pg_current_snapshot())::text");
    expect(finishedBefore(sql.ref("tx_id"), "742").compile(db)).toMatchObject({
      sql: '"tx_id" < $1::xid8',
      parameters: ["742"],
    });
    expect(logRowAfter(sql.ref("tx_id"), sql.ref("position"), { tx: "742", position: "9" }).compile(db)).toMatchObject({
      sql: '("tx_id", "position") > ($1::xid8, $2::bigint)',
      parameters: ["742", "9"],
    });
  });

  it("transactionAdvisoryLock emits a parameterized text-key transaction lock", () => {
    const compiled = transactionAdvisoryLock("slack_conversation:workspace:key").compile(db);

    expect(compiled.sql).toBe("select pg_advisory_xact_lock(hashtextextended($1, 0))");
    expect(compiled.parameters).toEqual(["slack_conversation:workspace:key"]);
  });

  it("toJsonb stringifies the value and casts to jsonb (works for arrays)", () => {
    const compiled = db
      .selectFrom("sessions")
      .select(() => toJsonb([{ id: "a" }]).as("payload"))
      .compile();

    expect(compiled.sql).toContain("::jsonb");
    expect(compiled.parameters).toEqual(['[{"id":"a"}]']);
  });

  it("toSanitizedJsonb preserves the jsonb cast and replaces invalid text characters", () => {
    const compiled = db
      .selectFrom("sessions")
      .select(() => toSanitizedJsonb({ value: `bad ${String.fromCharCode(0)} text` }).as("payload"))
      .compile();

    expect(compiled.sql).toContain("::jsonb");
    expect(compiled.parameters).toEqual([`{"value":"bad ${String.fromCharCode(0xfffd)} text"}`]);
  });

  it("clockTimestamp emits clock_timestamp()", () => {
    expect(clockTimestamp().compile(db).sql).toBe("clock_timestamp()");
  });

  it("consumeAbuseControlEntry emits one parameterized conflict update", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const compiled = consumeAbuseControlEntry({
      scope: "agent.channel.chat.grant",
      subjectKey: "grant:one",
      limit: 3,
      windowMs: 60_000,
      blockMs: 60_000,
      now,
    }).compile(db);

    expect(compiled.sql).toContain("on conflict (scope, subject_key) do update");
    expect(compiled.sql).toContain("attempt_count = case");
    expect(compiled.sql).toContain("$3::timestamptz");
    expect(compiled.parameters).toContain(now);
    expect(compiled.parameters).toContain("agent.channel.chat.grant");
    expect(compiled.parameters).toContain("grant:one");
  });

  it("jsonbConcat emits the || merge with a jsonb-cast right operand", () => {
    const compiled = db
      .updateTable("agent_skills")
      .set({ config: jsonbConcat(sql.ref("config"), toJsonb({ a: 1 })) })
      .compile();
    expect(compiled.sql).toContain('"config" = "config" || $1::jsonb');
  });

  it("jsonbKeyText, jsonbSet, castText emit the expected fragments", () => {
    expect(jsonbKeyText(sql.ref("metadata_json"), "k").compile(db).sql).toContain('"metadata_json" ->> $1');
    expect(castText(sql.ref("id")).compile(db).sql).toBe('"id"::text');
    const setSql = jsonbSet(sql.ref("metadata_json"), ["suggestions"], toJsonb([])).compile(db).sql;
    expect(setSql).toContain("jsonb_set(coalesce(\"metadata_json\", '{}'::jsonb), '{suggestions}',");
  });

  it("anyOf emits a parameterized = ANY(...) with the array type cast", () => {
    const ids = ["a", "b"];
    const compiled = db
      .selectFrom("sessions")
      .select("id")
      .where(anyOf(sql.ref("user_id"), ids, "uuid[]"))
      .compile();

    expect(compiled.sql).toContain('= any($1::uuid[])');
    expect(compiled.parameters).toEqual([ids]);
  });

  it("containsAnyValueText searches the text for each value, case and whitespace aside, by strpos", () => {
    const compiled = db
      .selectFrom("messages")
      .select("id")
      .where((eb) => containsAnyValueText(eb.ref("content"), ["sore knee", "50%_off"]))
      .compile();

    expect(compiled.sql).toContain("from unnest($1::text[]) as value_text");
    expect(compiled.sql).toContain(`strpos(lower(regexp_replace("content", '\\s+', ' ', 'g')), lower(value_text)) > 0`);
    expect(compiled.parameters).toEqual([["sore knee", "50%_off"]]);
  });

  it("jsonbStringContainsAnyValueText reads every string leaf of the document and no key", () => {
    const compiled = db
      .selectFrom("audit_events")
      .select("id")
      .where((eb) => jsonbStringContainsAnyValueText(eb.ref("metadata_json"), ["sore knee"]))
      .compile();

    expect(compiled.sql).toContain(`jsonb_path_query("metadata_json", 'strict $.**') as leaf`);
    expect(compiled.sql).toContain("jsonb_typeof(leaf) = 'string'");
    expect(compiled.sql).toContain("regexp_replace(leaf #>> '{}'");
    expect(compiled.parameters).toEqual([["sore knee"]]);
  });

  it("optionalTimestampMatch skips the check (always true) when expected is undefined or null", () => {
    const undefinedCompiled = db
      .selectFrom("agent_skills")
      .select("id")
      .where((eb) => optionalTimestampMatch(eb.ref("updated_at"), undefined))
      .compile();
    expect(undefinedCompiled.sql).toContain("IS NULL OR date_trunc('milliseconds'");
    expect(undefinedCompiled.parameters[0]).toBeNull();

    const nullCompiled = db
      .selectFrom("agent_skills")
      .select("id")
      .where((eb) => optionalTimestampMatch(eb.ref("updated_at"), null))
      .compile();
    expect(nullCompiled.parameters[0]).toBeNull();
  });

  it("optionalTimestampMatch requires a millisecond-truncated match when expected is a Date", () => {
    const expected = new Date("2026-01-01T00:00:00.123Z");
    const compiled = db
      .updateTable("agent_skills")
      .set({ enabled: true })
      .where((eb) => optionalTimestampMatch(eb.ref("updated_at"), expected))
      .compile();

    expect(compiled.sql).toContain("date_trunc('milliseconds', \"updated_at\") = date_trunc('milliseconds'");
    expect(compiled.parameters).toContain(expected);
  });

  it("timestampMatchOrAbsent emits an always-false guard when expected is null", () => {
    const compiled = db
      .insertInto("agent_context_variables")
      .values({
        id: "00000000-0000-0000-0000-000000000000",
        agent_id: "00000000-0000-0000-0000-000000000001",
        variable_id: "00000000-0000-0000-0000-000000000002",
        source: "pushed",
        surfacing: "always",
      })
      .onConflict((oc) =>
        oc.columns(["agent_id", "variable_id"]).doUpdateSet({ enabled: true }).where((eb) => timestampMatchOrAbsent(eb.ref("updated_at"), null)),
      )
      .compile();

    expect(compiled.sql).toContain("where false");
  });

  it("timestampMatchOrAbsent emits a millisecond-truncated match when expected is a Date", () => {
    const expected = new Date("2026-01-01T00:00:00.456Z");
    const compiled = db
      .insertInto("agent_context_variables")
      .values({
        id: "00000000-0000-0000-0000-000000000000",
        agent_id: "00000000-0000-0000-0000-000000000001",
        variable_id: "00000000-0000-0000-0000-000000000002",
        source: "pushed",
        surfacing: "always",
      })
      .onConflict((oc) =>
        oc.columns(["agent_id", "variable_id"]).doUpdateSet({ enabled: true }).where((eb) => timestampMatchOrAbsent(eb.ref("updated_at"), expected)),
      )
      .compile();

    expect(compiled.sql).toContain("date_trunc('milliseconds', \"updated_at\") = date_trunc('milliseconds'");
    expect(compiled.parameters).toContain(expected);
  });

  it("isForeignKeyViolationOn matches a foreign key violation on the named constraint only", () => {
    const violation = { code: "23503", constraint: "agent_skills_slack_target_fk" };

    expect(isForeignKeyViolationOn(violation, "agent_skills_slack_target_fk")).toBe(true);
    expect(isForeignKeyViolationOn(violation, "agent_skills_webhook_target_fk")).toBe(false);
    expect(isForeignKeyViolationOn({ code: "23505", constraint: "agent_skills_slack_target_fk" }, "agent_skills_slack_target_fk")).toBe(false);
    expect(isForeignKeyViolationOn(new Error("boom"), "agent_skills_slack_target_fk")).toBe(false);
    expect(isForeignKeyViolationOn(null, "agent_skills_slack_target_fk")).toBe(false);
  });
});
