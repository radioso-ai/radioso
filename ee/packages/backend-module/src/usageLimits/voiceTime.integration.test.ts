import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { UsageLimitDatabasePort } from "../radiosoModuleTypes.js";

// The catalog leaves a voice minute unpriced until it has a price; these cases price it, and the
// unpriced case puts it back, through this one switch.
const voicePrice = vi.hoisted((): { conversationsPerMinute: number | null } => ({ conversationsPerMinute: 0.5 }));

vi.mock("@radioso/plan-catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@radioso/plan-catalog")>();
  const countsAs = {
    ...actual.PLAN_CATALOG.countsAs,
    get voice_minute() {
      return voicePrice.conversationsPerMinute;
    },
  };
  return { ...actual, PLAN_CATALOG: { ...actual.PLAN_CATALOG, countsAs } };
});

const { EnterpriseUsageLimitService } = await import("./usageLimitService.js");
const { UsageLimitExceededError } = await import("./errors.js");
const { usageLimitMigrator } = await import("./usageLimitMigrator.js");
const { currentPeriodStart } = await import("./period.js");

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

  beforeEach(() => {
    voicePrice.conversationsPerMinute = 0.5;
  });

  /** An account and workspace; with a plan of `monthlyConversationLimit` unless it is null, or `withPlan` names an unlimited one. */
  const seedAccount = async (monthlyConversationLimit: number | null, options: { withPlan?: boolean } = {}): Promise<{ accountId: string; workspaceId: string }> => {
    const accountId = randomUUID();
    const workspaceId = randomUUID();
    await database.query(`INSERT INTO accounts (id, email) VALUES ($1, $2)`, [accountId, `voice-${accountId}@example.com`]);
    await database.query(
      `INSERT INTO workspaces (id, account_id, public_route_key) VALUES ($1, $2, $3)`,
      [workspaceId, accountId, `voice-route-${workspaceId}`],
    );
    if (monthlyConversationLimit !== null || options.withPlan) {
      const service = new EnterpriseUsageLimitService(database);
      const key = `it_voice_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      await service.upsertProfile({
        key,
        displayName: "Voice Integration Profile",
        monthlyAnswerLimit: null,
        storedDocumentLimit: null,
        monthlyConversationLimit,
      });
      await service.assignProfile(accountId, key);
    }
    return { accountId, workspaceId };
  };

  const claimedLevels = async (accountId: string): Promise<string[]> => {
    const rows = await database.query<{ level: string }>(
      `SELECT level FROM ee_usage_limit_alerts WHERE account_id = $1 AND period_start = $2::date ORDER BY level`,
      [accountId, currentPeriodStart()],
    );
    return rows.map((row) => row.level);
  };

  it("charges a platform call's seconds as conversation units at the voice minute's weight, rounding the running total up", async () => {
    const { accountId, workspaceId } = await seedAccount(10);
    const service = new EnterpriseUsageLimitService(database);

    await service.recordVoiceTime({ workspaceId, seconds: 60, vendorCredential: "platform" });
    await service.recordVoiceTime({ workspaceId, seconds: 30, vendorCredential: "platform" });

    const usage = await service.getAccountUsage(accountId);
    // Half a conversation a minute: 60 s is five tenths, 90 s rounds 7.5 tenths up to eight.
    expect(usage.monthlyConversations?.used).toBeCloseTo(0.8);
    expect(usage.monthlyConversations?.byKind.voice_minute).toBeCloseTo(0.8);
    expect(usage.monthlyVoice).toEqual({
      periodStart: currentPeriodStart(),
      resetAt: expect.any(String),
      seconds: 90,
      platformSeconds: 90,
    });
  });

  it("refuses a platform call's seconds once the allowance is spent, never borrowing like a customer conversation, and records none of them", async () => {
    const { accountId, workspaceId } = await seedAccount(1);
    const service = new EnterpriseUsageLimitService(database);

    await service.recordVoiceTime({ workspaceId, seconds: 120, vendorCredential: "platform" });
    // A customer conversation could borrow a tenth past the allowance; a call's minutes cannot.
    const refused = service.recordVoiceTime({ workspaceId, seconds: 12, vendorCredential: "platform" });
    await expect(refused).rejects.toBeInstanceOf(UsageLimitExceededError);
    await expect(refused).rejects.toMatchObject({ details: { resource: "monthly_conversations" } });

    const usage = await service.getAccountUsage(accountId);
    expect(usage.monthlyConversations?.used).toBe(1);
    // The seconds and their charge are one write: a refused charge leaves no seconds recorded and unbilled.
    expect(usage.monthlyVoice.platformSeconds).toBe(120);
    // The allowance alerts claim their levels as for every other kind.
    expect(await claimedLevels(accountId)).toEqual(expect.arrayContaining(["limit_reached", "nearing_limit"]));
  });

  it("records a workspace-key call's seconds without reading the plan, and never refuses them, even with the allowance spent", async () => {
    const { accountId, workspaceId } = await seedAccount(1);
    const service = new EnterpriseUsageLimitService(database);
    await service.reserveAnswer({ workspaceId, surface: "website_embed", usage: "conversation_reply", conversationId: randomUUID() });
    const profileReads = vi.spyOn(service as unknown as { findProfileForAccount: () => Promise<unknown> }, "findProfileForAccount");

    await expect(service.recordVoiceTime({ workspaceId, seconds: 600, vendorCredential: "workspace" })).resolves.toBeUndefined();
    expect(profileReads).not.toHaveBeenCalled();

    const usage = await service.getAccountUsage(accountId);
    expect(usage.monthlyConversations?.used).toBe(1);
    expect(usage.monthlyConversations?.byKind.voice_minute).toBe(0);
    expect(usage.monthlyVoice).toMatchObject({ seconds: 600, platformSeconds: 0 });
  });

  it("refuses a platform call while a voice minute has no price, and records none of its seconds", async () => {
    voicePrice.conversationsPerMinute = null;
    const { accountId, workspaceId } = await seedAccount(null);
    const service = new EnterpriseUsageLimitService(database);

    const refused = service.recordVoiceTime({ workspaceId, seconds: 45, vendorCredential: "platform" });
    await expect(refused).rejects.toBeInstanceOf(UsageLimitExceededError);
    await expect(refused).rejects.toMatchObject({ details: { resource: "monthly_voice_minutes" } });
    expect((await service.getAccountUsage(accountId)).monthlyVoice).toMatchObject({ seconds: 0, platformSeconds: 0 });
  });

  it("records a platform call on an account no conversation limit governs, with its price counted by kind", async () => {
    const { accountId, workspaceId } = await seedAccount(null);
    const service = new EnterpriseUsageLimitService(database);

    await service.recordVoiceTime({ workspaceId, seconds: 60, vendorCredential: "platform" });

    const kinds = await database.query<{ used_tenths: number }>(
      `SELECT used_tenths FROM ee_usage_limit_unit_kind_counters WHERE account_id = $1 AND kind = 'voice_minute'`,
      [accountId],
    );
    expect(kinds[0]?.used_tenths).toBe(5);
    expect((await service.getAccountUsage(accountId)).monthlyVoice).toMatchObject({ seconds: 60, platformSeconds: 60 });
  });

  it("reports no voice time for an account whose calls charged nothing this period", async () => {
    const { accountId, workspaceId } = await seedAccount(5);
    const service = new EnterpriseUsageLimitService(database);
    await service.recordVoiceTime({ workspaceId, seconds: 0, vendorCredential: "platform" });

    expect((await service.getAccountUsage(accountId)).monthlyVoice).toMatchObject({ seconds: 0, platformSeconds: 0 });
  });

  describe("the allowance a call on Radioso's account may spend", () => {
    it("is what the plan's allowance has left plus the prepaid credits, in tenths of a conversation", async () => {
      const { accountId, workspaceId } = await seedAccount(2);
      const service = new EnterpriseUsageLimitService(database);

      await expect(service.findVoiceAllowance(workspaceId)).resolves.toEqual({ spendableTenths: 20 });
      await service.recordVoiceTime({ workspaceId, seconds: 120, vendorCredential: "platform" });
      await expect(service.findVoiceAllowance(workspaceId)).resolves.toEqual({ spendableTenths: 10 });
      await service.addCredits({ accountId, conversations: 3, reference: `voice-allowance-${randomUUID()}` });
      await expect(service.findVoiceAllowance(workspaceId)).resolves.toEqual({ spendableTenths: 40 });
    });

    it("is none once the allowance is spent", async () => {
      const { workspaceId } = await seedAccount(1);
      const service = new EnterpriseUsageLimitService(database);
      await service.recordVoiceTime({ workspaceId, seconds: 120, vendorCredential: "platform" });

      await expect(service.findVoiceAllowance(workspaceId)).resolves.toEqual({ spendableTenths: 0 });
    });

    it("is unlimited on a plan no conversation limit governs, and absent for an account with no plan", async () => {
      const unlimited = await seedAccount(null, { withPlan: true });
      const noPlan = await seedAccount(null);
      const service = new EnterpriseUsageLimitService(database);

      await expect(service.findVoiceAllowance(unlimited.workspaceId)).resolves.toEqual({ spendableTenths: null });
      await expect(service.findVoiceAllowance(noPlan.workspaceId)).resolves.toBeNull();
      await expect(service.findVoiceAllowance(randomUUID())).resolves.toBeNull();
    });
  });
});
