import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { UsageLimitDatabasePort } from "../radiosoModuleTypes.js";
import { EnterpriseUsageLimitService } from "../usageLimits/usageLimitService.js";
import { usageLimitMigrator } from "../usageLimits/usageLimitMigrator.js";
import { VoiceRunOutNotifier } from "./voiceRunOutNotifier.js";

const integrationDatabaseUrl = process.env.INTEGRATION_DATABASE_URL;

const canReachIntegrationDatabase = async (databaseUrl?: string): Promise<boolean> => {
  if (!databaseUrl) {
    return false;
  }
  const pool = new pg.Pool({ connectionString: databaseUrl });
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await pool.end().catch(() => undefined);
  }
};

class PgDatabase implements UsageLimitDatabasePort {
  constructor(readonly pool: pg.Pool) {}

  async query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]> {
    const result = await this.pool.query(text, params);
    return result.rows as T[];
  }
}

const describeIfDatabase = (await canReachIntegrationDatabase(integrationDatabaseUrl)) ? describe : describe.skip;

describeIfDatabase("the voice-minutes-ran-out notice", () => {
  let pool: pg.Pool;
  let database: PgDatabase;
  const schema = `ee_voice_run_out_test_${randomUUID().replace(/-/g, "")}`;

  beforeAll(async () => {
    const admin = new pg.Pool({ connectionString: integrationDatabaseUrl! });
    try {
      await admin.query(`CREATE SCHEMA "${schema}"`);
    } finally {
      await admin.end().catch(() => undefined);
    }
    pool = new pg.Pool({ connectionString: integrationDatabaseUrl!, options: `-c search_path=${schema}` });
    database = new PgDatabase(pool);
    await database.query(`CREATE TABLE users (id UUID PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL)`);
    await database.query(`CREATE TABLE accounts (id UUID PRIMARY KEY)`);
    await database.query(`
      CREATE TABLE workspaces (
        id UUID PRIMARY KEY,
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE
      )
    `);
    await usageLimitMigrator.migrate(database);
  });

  afterAll(async () => {
    await pool.end();
    const admin = new pg.Pool({ connectionString: integrationDatabaseUrl! });
    try {
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await admin.end().catch(() => undefined);
    }
  });

  const seedAccount = async (balanceSeconds: number): Promise<{ accountId: string; workspaceId: string }> => {
    const accountId = randomUUID();
    const workspaceId = randomUUID();
    await database.query(`INSERT INTO accounts (id) VALUES ($1)`, [accountId]);
    await database.query(`INSERT INTO workspaces (id, account_id) VALUES ($1, $2)`, [workspaceId, accountId]);
    await new EnterpriseUsageLimitService(database).addVoiceSeconds({ accountId, seconds: balanceSeconds, reference: `seed-${accountId}`, source: "purchase" });
    return { accountId, workspaceId };
  };

  const notifierWith = (administrators: Array<{ email: string; displayName: string }>) => {
    const noticeMail = { send: vi.fn(async () => ({ dispatched: true })) };
    const audit = { record: vi.fn(async () => undefined) };
    const notifier = new VoiceRunOutNotifier({
      database,
      noticeMail,
      accountAdministrators: { list: vi.fn(async () => administrators) },
      audit,
      appBaseUrl: "https://app.example.com",
      logger: { warn: vi.fn() },
    });
    return { notifier, noticeMail, audit };
  };

  it("emails the owners and admins once when the balance runs out, and again only after a grant re-arms it", async () => {
    const { accountId, workspaceId } = await seedAccount(100);
    const usage = new EnterpriseUsageLimitService(database);
    const { notifier, noticeMail, audit } = notifierWith([
      { email: "owner@example.com", displayName: "Owner" },
      { email: "admin@example.com", displayName: "Admin" },
    ]);

    await usage.recordVoiceTime({ workspaceId, seconds: 50, vendorCredential: "platform" });
    await notifier.run();
    await notifier.run();

    expect(noticeMail.send).toHaveBeenCalledTimes(2);
    expect(noticeMail.send).toHaveBeenCalledWith(expect.objectContaining({
      to: "owner@example.com",
      subject: "Voice minutes ran out",
      kind: "billing_notice",
      idempotencyKey: expect.stringMatching(/^voice_run_out:/),
    }));
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      accountId,
      eventType: "billing.voice_minutes_ran_out_notice",
      eventStatus: "success",
      metadata: { recipientCount: 2, dispatchedCount: 2 },
    }));

    await usage.addVoiceSeconds({ accountId, seconds: 15_000, reference: `top-up-${accountId}`, source: "purchase" });
    await usage.recordVoiceTime({ workspaceId, seconds: 14_995, vendorCredential: "platform" });
    await notifier.run();

    expect(noticeMail.send).toHaveBeenCalledTimes(4);
  });

  it("sends nothing for a balance that has not run out, or that a grant refilled before the sweep", async () => {
    const healthy = await seedAccount(15_000);
    const refilled = await seedAccount(70);
    const usage = new EnterpriseUsageLimitService(database);
    await usage.recordVoiceTime({ workspaceId: healthy.workspaceId, seconds: 60, vendorCredential: "platform" });
    await usage.recordVoiceTime({ workspaceId: refilled.workspaceId, seconds: 20, vendorCredential: "platform" });
    await usage.addVoiceSeconds({ accountId: refilled.accountId, seconds: 15_000, reference: `auto-${refilled.accountId}`, source: "auto_top_up" });
    const { notifier, noticeMail } = notifierWith([{ email: "owner@example.com", displayName: "Owner" }]);

    await notifier.run();

    expect(noticeMail.send).not.toHaveBeenCalled();
  });

  it("keeps the run-out claimed when the account has no one to tell, and logs a failed send without retrying it", async () => {
    const { workspaceId } = await seedAccount(61);
    await new EnterpriseUsageLimitService(database).recordVoiceTime({ workspaceId, seconds: 30, vendorCredential: "platform" });
    const quiet = notifierWith([]);
    await quiet.notifier.run();
    expect(quiet.noticeMail.send).not.toHaveBeenCalled();

    const second = await seedAccount(61);
    await new EnterpriseUsageLimitService(database).recordVoiceTime({ workspaceId: second.workspaceId, seconds: 30, vendorCredential: "platform" });
    const failing = notifierWith([{ email: "owner@example.com", displayName: "Owner" }]);
    failing.noticeMail.send.mockRejectedValueOnce(new Error("provider down"));
    await failing.notifier.run();
    await failing.notifier.run();

    expect(failing.noticeMail.send).toHaveBeenCalledOnce();
    expect(failing.audit.record).toHaveBeenCalledWith(expect.objectContaining({ eventStatus: "failure", metadata: { recipientCount: 1, dispatchedCount: 0 } }));
  });
});
