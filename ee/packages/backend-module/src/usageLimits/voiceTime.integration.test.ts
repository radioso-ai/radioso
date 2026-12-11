import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { UsageLimitDatabasePort } from "../radiosoModuleTypes.js";
import { EnterpriseUsageLimitService } from "./usageLimitService.js";
import { UsageLimitExceededError } from "./errors.js";
import { usageLimitMigrator } from "./usageLimitMigrator.js";
import { currentPeriodStart } from "./period.js";
import { VOICE_AUTO_TOP_UP_BELOW_SECONDS } from "./voiceBalance.js";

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

/** The base tables the migrator references and `getAccountUsage` reads beside the usage-limit tables. */
const createMinimalBaseSchema = async (database: UsageLimitDatabasePort): Promise<void> => {
  await database.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await database.query(`
    CREATE TABLE IF NOT EXISTS accounts (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'Integration Account',
      email TEXT NOT NULL DEFAULT 'integration@example.com',
      password_hash TEXT NOT NULL DEFAULT 'hash',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await database.query(`
    CREATE TABLE IF NOT EXISTS workspaces (
      id UUID PRIMARY KEY,
      account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      name TEXT NOT NULL DEFAULT 'Integration Workspace',
      public_route_key TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await database.query(`
    CREATE TABLE IF NOT EXISTS documents (
      id UUID PRIMARY KEY,
      workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      content_size_bytes BIGINT,
      external_document_id TEXT,
      source_kind TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await database.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id UUID PRIMARY KEY,
      workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
};

describeIfDatabase("EE voice time metering integration", () => {
  let pool: pg.Pool;
  let database: PgDatabase;
  const schema = `ee_voice_test_${randomUUID().replace(/-/g, "")}`;

  beforeAll(async () => {
    const admin = new pg.Pool({ connectionString: integrationDatabaseUrl! });
    try {
      await admin.query(`CREATE SCHEMA "${schema}"`);
    } finally {
      await admin.end().catch(() => undefined);
    }
    pool = new pg.Pool({ connectionString: integrationDatabaseUrl!, options: `-c search_path=${schema}` });
    database = new PgDatabase(pool);
    await createMinimalBaseSchema(database);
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

  /** An account and workspace, on the catalog plan `planKey` unless it is null. */
  const seedAccount = async (planKey: string | null = "satellite"): Promise<{ accountId: string; workspaceId: string }> => {
    const accountId = randomUUID();
    const workspaceId = randomUUID();
    await database.query(`INSERT INTO accounts (id, email) VALUES ($1, $2)`, [accountId, `voice-${accountId}@example.com`]);
    await database.query(
      `INSERT INTO workspaces (id, account_id, public_route_key) VALUES ($1, $2, $3)`,
      [workspaceId, accountId, `voice-route-${workspaceId}`],
    );
    if (planKey) await new EnterpriseUsageLimitService(database).assignProfile(accountId, planKey);
    return { accountId, workspaceId };
  };

  const grant = (service: InstanceType<typeof EnterpriseUsageLimitService>, accountId: string, seconds: number) =>
    service.addVoiceSeconds({ accountId, seconds, reference: `grant-${randomUUID()}`, source: "purchase" });

  const ranOutAt = async (accountId: string): Promise<Date | null | undefined> => {
    const rows = await database.query<{ ran_out_at: Date | null }>(
      `SELECT ran_out_at FROM ee_usage_limit_voice_balances WHERE account_id = $1`,
      [accountId],
    );
    return rows[0]?.ran_out_at;
  };

  it("debits a platform call's seconds from the prepaid balance as it records them, spending no conversation units", async () => {
    const { accountId, workspaceId } = await seedAccount();
    const service = new EnterpriseUsageLimitService(database);
    await grant(service, accountId, 600);

    await service.recordVoiceTime({ workspaceId, seconds: 60, vendorCredential: "platform" });
    await service.recordVoiceTime({ workspaceId, seconds: 30, vendorCredential: "platform" });

    const usage = await service.getAccountUsage(accountId);
    expect(usage.monthlyConversations?.used).toBe(0);
    expect(usage.monthlyVoice).toEqual({
      periodStart: currentPeriodStart(),
      resetAt: expect.any(String),
      seconds: 90,
      platformSeconds: 90,
      balanceSeconds: 510,
    });
  });

  it("spends what is left on a platform turn the balance can't cover, records those seconds, and refuses the turn", async () => {
    const { accountId, workspaceId } = await seedAccount();
    const service = new EnterpriseUsageLimitService(database);
    await grant(service, accountId, 60);

    const refused = service.recordVoiceTime({ workspaceId, seconds: 61, vendorCredential: "platform" });
    await expect(refused).rejects.toBeInstanceOf(UsageLimitExceededError);
    await expect(refused).rejects.toMatchObject({ details: { resource: "voice_minutes", limit: 60, used: 61, profileKey: "satellite" } });

    expect((await service.getAccountUsage(accountId)).monthlyVoice).toMatchObject({ seconds: 60, platformSeconds: 60, balanceSeconds: 0 });
    expect(await ranOutAt(accountId)).toBeInstanceOf(Date);
  });

  it("refuses every later turn of a call once its balance is spent, and no new call can start on it", async () => {
    const { accountId, workspaceId } = await seedAccount();
    const service = new EnterpriseUsageLimitService(database);
    await grant(service, accountId, 100);

    await service.recordVoiceTime({ workspaceId, seconds: 30, vendorCredential: "platform" });
    await expect(service.recordVoiceTime({ workspaceId, seconds: 120, vendorCredential: "platform" })).rejects.toBeInstanceOf(UsageLimitExceededError);
    for (const seconds of [10, 5, 1]) {
      await expect(service.recordVoiceTime({ workspaceId, seconds, vendorCredential: "platform" })).rejects.toMatchObject({
        details: { resource: "voice_minutes", limit: 0, used: seconds },
      });
    }

    expect((await service.getAccountUsage(accountId)).monthlyVoice).toMatchObject({ seconds: 100, platformSeconds: 100, balanceSeconds: 0 });
    await expect(service.findVoiceBalance(workspaceId)).resolves.toEqual({ accountId, balanceSeconds: 0 });
  });

  it("refuses a platform turn on an account that never bought voice minutes", async () => {
    const { accountId, workspaceId } = await seedAccount("comet");
    const service = new EnterpriseUsageLimitService(database);

    await expect(service.recordVoiceTime({ workspaceId, seconds: 5, vendorCredential: "platform" })).rejects.toMatchObject({
      details: { resource: "voice_minutes", limit: 0 },
    });
    expect((await service.getAccountUsage(accountId)).monthlyVoice).toMatchObject({ platformSeconds: 0, balanceSeconds: 0 });
  });

  it("records a workspace-key call's seconds without reading the plan or the balance, and never refuses them", async () => {
    const { accountId, workspaceId } = await seedAccount("comet");
    const service = new EnterpriseUsageLimitService(database);
    const profileReads = vi.spyOn(service as unknown as { findProfileForAccount: () => Promise<unknown> }, "findProfileForAccount");

    await expect(service.recordVoiceTime({ workspaceId, seconds: 600, vendorCredential: "workspace" })).resolves.toBeUndefined();
    expect(profileReads).not.toHaveBeenCalled();

    expect((await service.getAccountUsage(accountId)).monthlyVoice).toMatchObject({ seconds: 600, platformSeconds: 0, balanceSeconds: 0 });
  });

  it("grants seconds once per reference, so a replayed purchase adds nothing", async () => {
    const { accountId } = await seedAccount();
    const service = new EnterpriseUsageLimitService(database);
    const reference = `evt_${randomUUID()}`;

    await expect(service.addVoiceSeconds({ accountId, seconds: 15_000, reference, source: "purchase" })).resolves.toEqual({ balanceSeconds: 15_000, applied: true });
    await expect(service.addVoiceSeconds({ accountId, seconds: 15_000, reference, source: "purchase" })).resolves.toEqual({ balanceSeconds: 15_000, applied: false });
    await expect(service.addVoiceSeconds({ accountId: randomUUID(), seconds: 60, reference, source: "staff" })).rejects.toThrow();
    await expect(service.addVoiceSeconds({ accountId, seconds: 0, reference: "zero", source: "staff" })).rejects.toThrow();
  });

  it("marks the balance run out once it can no longer start a call, and a grant re-arms it", async () => {
    const { accountId, workspaceId } = await seedAccount();
    const service = new EnterpriseUsageLimitService(database);
    await grant(service, accountId, 120);

    await service.recordVoiceTime({ workspaceId, seconds: 50, vendorCredential: "platform" });
    expect(await ranOutAt(accountId)).toBeNull();
    await service.recordVoiceTime({ workspaceId, seconds: 20, vendorCredential: "platform" });
    const first = await ranOutAt(accountId);
    expect(first).toBeInstanceOf(Date);
    // Later turns on the same run-out, the one that spends the rest included, leave the first mark in place.
    await service.recordVoiceTime({ workspaceId, seconds: 10, vendorCredential: "platform" });
    await expect(service.recordVoiceTime({ workspaceId, seconds: 45, vendorCredential: "platform" })).rejects.toBeInstanceOf(UsageLimitExceededError);
    expect(await ranOutAt(accountId)).toEqual(first);

    await grant(service, accountId, 15_000);
    expect(await ranOutAt(accountId)).toBeNull();
  });

  it("tells the balance-low listener when a platform debit leaves the balance under the auto top-up threshold, and only then", async () => {
    const { accountId, workspaceId } = await seedAccount();
    const voiceBalanceLow = vi.fn();
    const service = new EnterpriseUsageLimitService(database, { voiceBalanceLow: { voiceBalanceLow } });
    await grant(service, accountId, VOICE_AUTO_TOP_UP_BELOW_SECONDS + 100);

    await service.recordVoiceTime({ workspaceId, seconds: 100, vendorCredential: "platform" });
    await service.recordVoiceTime({ workspaceId, seconds: 600, vendorCredential: "workspace" });
    expect(voiceBalanceLow).not.toHaveBeenCalled();

    await service.recordVoiceTime({ workspaceId, seconds: 1, vendorCredential: "platform" });
    expect(voiceBalanceLow).toHaveBeenCalledExactlyOnceWith(accountId);

    // The debit that spends the rest is a debit too; a refused turn with nothing left to spend asks nothing.
    await expect(service.recordVoiceTime({ workspaceId, seconds: VOICE_AUTO_TOP_UP_BELOW_SECONDS, vendorCredential: "platform" })).rejects.toBeInstanceOf(UsageLimitExceededError);
    await expect(service.recordVoiceTime({ workspaceId, seconds: 5, vendorCredential: "platform" })).rejects.toBeInstanceOf(UsageLimitExceededError);
    expect(voiceBalanceLow).toHaveBeenCalledTimes(2);
  });

  it("finds the prepaid balance a workspace's calls spend from", async () => {
    const { accountId, workspaceId } = await seedAccount();
    const service = new EnterpriseUsageLimitService(database);

    await expect(service.findVoiceBalance(workspaceId)).resolves.toEqual({ accountId, balanceSeconds: 0 });
    await grant(service, accountId, 90);
    await expect(service.findVoiceBalance(workspaceId)).resolves.toEqual({ accountId, balanceSeconds: 90 });
    await expect(service.findVoiceBalance(randomUUID())).resolves.toBeNull();
  });

  describe("reversing a refunded or disputed voice pack", () => {
    const grantAs = (service: InstanceType<typeof EnterpriseUsageLimitService>, accountId: string, reference: string, seconds: number) =>
      service.addVoiceSeconds({ accountId, seconds, reference, source: "purchase" });

    it("takes back what is left of the refunded pack, newer packs holding the balance first, and marks a balance it empties run out", async () => {
      const { accountId, workspaceId } = await seedAccount();
      const service = new EnterpriseUsageLimitService(database);
      await grantAs(service, accountId, "checkout_session:cs_older", 600);
      await grantAs(service, accountId, "checkout_session:cs_newer", 600);
      await service.recordVoiceTime({ workspaceId, seconds: 900, vendorCredential: "platform" });

      // 300 s are left, all of them the newer pack's; the older one is spent.
      await expect(service.reverseVoiceGrant({ accountId, reference: "checkout_session:cs_older", share: 1 })).resolves.toEqual({
        found: true,
        reversedSeconds: 0,
        unrecoverableSeconds: 600,
      });
      await expect(service.reverseVoiceGrant({ accountId, reference: "checkout_session:cs_newer", share: 1 })).resolves.toEqual({
        found: true,
        reversedSeconds: 300,
        unrecoverableSeconds: 300,
      });

      expect((await service.getAccountUsage(accountId)).monthlyVoice?.balanceSeconds).toBe(0);
      expect(await ranOutAt(accountId)).toBeInstanceOf(Date);
    });

    it("reports only what each refund adds, so a repeated or covered share takes nothing", async () => {
      const { accountId, workspaceId } = await seedAccount();
      const service = new EnterpriseUsageLimitService(database);
      await grantAs(service, accountId, "auto_top_up:in_voice", 600);
      await service.recordVoiceTime({ workspaceId, seconds: 400, vendorCredential: "platform" });

      const reverse = (share: number) => service.reverseVoiceGrant({ accountId, reference: "auto_top_up:in_voice", share });
      await expect(reverse(0.5)).resolves.toEqual({ found: true, reversedSeconds: 200, unrecoverableSeconds: 100 });
      await expect(reverse(1)).resolves.toEqual({ found: true, reversedSeconds: 0, unrecoverableSeconds: 300 });
      await expect(reverse(1)).resolves.toEqual({ found: true, reversedSeconds: 0, unrecoverableSeconds: 0 });
      expect((await service.getAccountUsage(accountId)).monthlyVoice?.balanceSeconds).toBe(0);
    });

    it("leaves the balance alone for a pack it holds no grant for", async () => {
      const { accountId } = await seedAccount();
      const service = new EnterpriseUsageLimitService(database);
      await grantAs(service, accountId, "checkout_session:cs_kept", 600);

      await expect(service.reverseVoiceGrant({ accountId, reference: "checkout_session:cs_unknown", share: 1 })).resolves.toEqual({ found: false });
      expect((await service.getAccountUsage(accountId)).monthlyVoice?.balanceSeconds).toBe(600);
    });
  });
});
