import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Database } from "../../src/shared/infra/database.js";
import { applyTestMigration, runTestMigrationsBefore } from "../support/databaseMigrations.js";

// Migration 293 gives the delivery log a webhook channel. Rows written before it are all email rows,
// so this pins the migration against a database that already holds some: each constraint must
// validate over them, they read as email, and the new shapes are enforced afterwards.
const integrationDatabaseUrl = process.env.INTEGRATION_DATABASE_URL;
const migrationFile = "293_notification_delivery_channels.sql";

const canReachIntegrationDatabase = async (databaseUrl?: string): Promise<boolean> => {
  if (!databaseUrl) return false;
  const database = new Database(databaseUrl);
  try {
    await database.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await database.close().catch(() => undefined);
  }
};

const isolatedDatabaseUrl = (baseUrl: string, databaseName: string): string => {
  const url = new URL(baseUrl);
  url.pathname = `/${databaseName}`;
  return url.toString();
};

const describeIfDatabase = (await canReachIntegrationDatabase(integrationDatabaseUrl)) ? describe : describe.skip;

describeIfDatabase("notification delivery channels migration (293)", () => {
  const isolatedName = `mig293_${randomUUID().replace(/-/g, "")}`;
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const conversationId = randomUUID();
  const existingRequestId = randomUUID();
  let admin: Database;
  let database: Database;

  const insert = (columns: string, values: unknown[]) => {
    const names = columns.split(",").map((name) => name.trim());
    return database.query(
      `INSERT INTO notification_deliveries (workspace_id, ${columns}) VALUES ($1, ${names.map((_, index) => `$${index + 2}`).join(", ")})`,
      [workspaceId, ...values],
    );
  };

  beforeAll(async () => {
    admin = new Database(integrationDatabaseUrl!);
    await admin.execute(`CREATE DATABASE "${isolatedName}"`);
    database = new Database(isolatedDatabaseUrl(integrationDatabaseUrl!, isolatedName));
    await runTestMigrationsBefore(database, migrationFile);
    await database.query("INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, 'Acme', $2, 'hash')", [accountId, `account-${accountId}@example.com`]);
    await database.query("INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, 'Acme workspace', $3)", [workspaceId, accountId, `acme-${randomUUID()}`]);
    await database.query("INSERT INTO conversations (id, workspace_id) VALUES ($1, $2)", [conversationId, workspaceId]);
    for (const [email, outcome] of [["a@example.com", "sent"], ["b@example.com", "skipped_unconfirmed"], ["c@example.com", "failed"]]) {
      await database.query(
        `INSERT INTO notification_deliveries (workspace_id, conversation_id, request_id, kind, recipient_email, outcome)
         VALUES ($1, $2, $3, 'handoff', $4, $5)`,
        [workspaceId, conversationId, existingRequestId, email, outcome],
      );
    }
    await applyTestMigration(database, migrationFile);
  }, 60_000);

  afterAll(async () => {
    await database?.close().catch(() => undefined);
    if (admin) {
      await admin.execute(`DROP DATABASE IF EXISTS "${isolatedName}" WITH (FORCE)`).catch(() => undefined);
      await admin.close().catch(() => undefined);
    }
  });

  it("keeps every existing row as an email row and validates every constraint", async () => {
    const rows = await database.query<{ channel: string; webhook_host: string | null; received_at: Date | null; recipient_email: string }>(
      "SELECT channel, webhook_host, received_at, recipient_email FROM notification_deliveries ORDER BY recipient_email",
    );
    expect(rows).toEqual([
      { channel: "email", webhook_host: null, received_at: null, recipient_email: "a@example.com" },
      { channel: "email", webhook_host: null, received_at: null, recipient_email: "b@example.com" },
      { channel: "email", webhook_host: null, received_at: null, recipient_email: "c@example.com" },
    ]);

    const constraints = await database.query<{ conname: string; convalidated: boolean }>(
      `SELECT conname, convalidated FROM pg_constraint
       WHERE conrelid = 'notification_deliveries'::regclass AND conname LIKE 'notification_deliveries_%_check' ORDER BY conname`,
    );
    expect(constraints.map((row) => row.conname)).toEqual(expect.arrayContaining([
      "notification_deliveries_channel_address_check",
      "notification_deliveries_channel_check",
      "notification_deliveries_conversation_check",
      "notification_deliveries_kind_check",
    ]));
    expect(constraints.every((row) => row.convalidated)).toBe(true);
  });

  it("keeps the email address unique per request", async () => {
    await expect(insert("conversation_id, request_id, kind, recipient_email, outcome", [conversationId, existingRequestId, "handoff", "a@example.com", "sent"])).rejects.toThrow();
  });

  it("takes a webhook row with a host and no address, once per request", async () => {
    const requestId = randomUUID();
    const columns = "conversation_id, request_id, kind, channel, webhook_host, outcome";
    await insert(columns, [conversationId, requestId, "handoff", "webhook", "hooks.example", "sent"]);
    await expect(insert(columns, [conversationId, requestId, "handoff", "webhook", "other.example", "failed"])).rejects.toThrow();
    // The same request may still carry email rows beside it.
    await insert("conversation_id, request_id, kind, recipient_email, outcome", [conversationId, requestId, "handoff", "a@example.com", "sent"]);
  });

  it("refuses a row whose channel and address disagree, or whose host is not a lowercase host", async () => {
    const columns = "conversation_id, request_id, kind, channel, recipient_email, webhook_host, outcome";
    const row = (overrides: unknown[]) => insert(columns, [conversationId, randomUUID(), "handoff", ...overrides, "sent"]);
    await expect(row(["webhook", null, null])).rejects.toThrow();
    await expect(row(["webhook", "a@example.com", "hooks.example"])).rejects.toThrow();
    await expect(row(["email", null, "hooks.example"])).rejects.toThrow();
    await expect(row(["email", null, null])).rejects.toThrow();
    await expect(row(["webhook", null, "Hooks.Example"])).rejects.toThrow();
    await expect(row(["webhook", null, "a".repeat(254)])).rejects.toThrow();
    await expect(row(["fax", "a@example.com", null])).rejects.toThrow();
  });

  it("lets only a test notice go without a conversation", async () => {
    await expect(insert("request_id, kind, recipient_email, outcome", [randomUUID(), "handoff", "a@example.com", "sent"])).rejects.toThrow();
    await insert("request_id, kind, recipient_email, outcome", [randomUUID(), "test", "tester@example.com", "sent"]);
  });
});
