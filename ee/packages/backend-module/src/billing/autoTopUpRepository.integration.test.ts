import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createEeKysely } from "../db/eeSchema.js";
import type { UsageLimitDatabasePort } from "../radiosoModuleTypes.js";
import { billingMigrator } from "./billingMigrator.js";
import { PostgresAutoTopUpRepository } from "./autoTopUpRepository.js";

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

const hasReachableIntegrationDatabase = await canReachIntegrationDatabase(integrationDatabaseUrl);
const describeIfDatabase = hasReachableIntegrationDatabase ? describe : describe.skip;

describeIfDatabase("EE auto top-up repository + migrator integration", () => {
  let pool: pg.Pool;
  let database: PgDatabase;
  // Isolated schema per run, mirroring `billingCustomerRepository.integration.test.ts`, so this
  // suite never collides with -- or leaves rows behind for -- any other integration test file
  // sharing the same database.
  const schema = `ee_auto_top_up_test_${randomUUID().replace(/-/g, "")}`;

  beforeAll(async () => {
    const admin = new pg.Pool({ connectionString: integrationDatabaseUrl! });
    try {
      await admin.query(`CREATE SCHEMA "${schema}"`);
    } finally {
      await admin.end().catch(() => undefined);
    }
    pool = new pg.Pool({
      connectionString: integrationDatabaseUrl!,
      options: `-c search_path=${schema}`,
    });
    database = new PgDatabase(pool);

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

    await billingMigrator.migrate(database);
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

  // Several tests below assert exact row sets (`toEqual([...])`); a row left `pending` by one
  // test (e.g. the window-expiry cases, which never resolve the row) would otherwise leak into
  // the next test's query against the same schema.
  afterEach(async () => {
    await database.query(`TRUNCATE ee_billing_auto_top_up_settings, ee_billing_auto_top_ups`);
  });

  const seedAccount = async (): Promise<string> => {
    const accountId = randomUUID();
    await database.query(`INSERT INTO accounts (id, name, email) VALUES ($1, $2, $3)`, [
      accountId,
      "Auto Top-Up Integration Account",
      `auto-top-up-${accountId}@example.com`,
    ]);
    return accountId;
  };

  const periodStart = "2026-10-01";

  const claimPending = async (
    repository: PostgresAutoTopUpRepository,
    input: Omit<Parameters<PostgresAutoTopUpRepository["claimPending"]>[0], "paidPackRevision">,
  ): Promise<string | null> =>
    repository.claimPending({
      ...input,
      paidPackRevision: await repository.getPaidPackRevision(input.accountId),
    });

  const insertFailedAt = async (accountId: string, createdAt: Date): Promise<void> => {
    await database.query(
      `INSERT INTO ee_billing_auto_top_ups (id, account_id, period_start, status, failure_code, created_at)
       VALUES ($1, $2, $3::date, 'failed', 'gateway_error', $4)`,
      [randomUUID(), accountId, periodStart, createdAt],
    );
  };

  it("migrating twice is a no-op and leaves exactly the expected tables", async () => {
    await expect(billingMigrator.migrate(database)).resolves.toBeUndefined();
    const tables = await database.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name LIKE 'ee_billing_%'`,
      [schema],
    );
    expect(tables.map((row) => row.table_name).sort()).toEqual([
      "ee_billing_auto_top_up_settings",
      "ee_billing_auto_top_ups",
      "ee_billing_customers",
      "ee_billing_processed_events",
    ]);
  });

  it("upgrades tables from before packs: every existing row buys conversations, and a voice row fits beside it", async () => {
    const legacy = `ee_auto_top_up_legacy_${randomUUID().replace(/-/g, "")}`;
    const legacyPool = new pg.Pool({ connectionString: integrationDatabaseUrl!, options: `-c search_path=${legacy}` });
    const legacyDatabase = new PgDatabase(legacyPool);
    try {
      await legacyDatabase.query(`CREATE SCHEMA "${legacy}"`);
      await legacyDatabase.query(`CREATE TABLE accounts (id UUID PRIMARY KEY)`);
      await legacyDatabase.query(`
        CREATE TABLE ee_billing_auto_top_up_settings (
          account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
          enabled BOOLEAN NOT NULL DEFAULT false,
          max_packs_per_month INTEGER NOT NULL,
          disabled_reason TEXT,
          disabled_at TIMESTAMPTZ,
          updated_by_user_id UUID,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await legacyDatabase.query(`
        CREATE TABLE ee_billing_auto_top_ups (
          id UUID PRIMARY KEY,
          account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
          period_start DATE NOT NULL,
          status TEXT NOT NULL,
          stripe_invoice_id TEXT,
          failure_code TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      const accountId = randomUUID();
      await legacyDatabase.query(`INSERT INTO accounts (id) VALUES ($1)`, [accountId]);
      await legacyDatabase.query(`INSERT INTO ee_billing_auto_top_up_settings (account_id, enabled, max_packs_per_month) VALUES ($1, true, 2)`, [accountId]);
      await legacyDatabase.query(`INSERT INTO ee_billing_auto_top_ups (id, account_id, period_start, status) VALUES ($1, $2, $3::date, 'pending')`, [randomUUID(), accountId, periodStart]);

      await billingMigrator.migrate(legacyDatabase);
      await billingMigrator.migrate(legacyDatabase);

      const conversations = new PostgresAutoTopUpRepository(createEeKysely(legacyPool), "conversations");
      const voice = new PostgresAutoTopUpRepository(createEeKysely(legacyPool), "voice_minutes");
      expect(await conversations.getSettings(accountId)).toMatchObject({ enabled: true, maxPacksPerMonth: 2 });
      expect(await conversations.countForPeriod(accountId, periodStart)).toBe(1);
      await voice.upsertSettings({ accountId, enabled: true, maxPacksPerMonth: 1 });
      expect(await voice.getSettings(accountId)).toMatchObject({ enabled: true, maxPacksPerMonth: 1 });
      await expect(claimPending(voice, { accountId, periodStart, maxPacksPerMonth: 1, cooldownMs: 0 })).resolves.not.toBeNull();
    } finally {
      await legacyPool.end();
      const admin = new pg.Pool({ connectionString: integrationDatabaseUrl! });
      await admin.query(`DROP SCHEMA IF EXISTS "${legacy}" CASCADE`).finally(() => admin.end());
    }
  });

  it("keeps each pack's settings, in-flight claim, monthly cap, and re-drive apart", async () => {
    const accountId = await seedAccount();
    const conversations = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    const voice = new PostgresAutoTopUpRepository(createEeKysely(pool), "voice_minutes");
    await conversations.upsertSettings({ accountId, enabled: true, maxPacksPerMonth: 1 });
    await voice.upsertSettings({ accountId, enabled: false, maxPacksPerMonth: 3 });

    expect(await conversations.getSettings(accountId)).toMatchObject({ enabled: true, maxPacksPerMonth: 1 });
    expect(await voice.getSettings(accountId)).toMatchObject({ enabled: false, maxPacksPerMonth: 3 });
    expect(await conversations.listEnabledAccountIds({ after: null, limit: 10 })).toEqual([accountId]);
    expect(await voice.listEnabledAccountIds({ after: null, limit: 10 })).toEqual([]);

    const conversationClaim = await claimPending(conversations, { accountId, periodStart, maxPacksPerMonth: 1, cooldownMs: 0 });
    const voiceClaim = await claimPending(voice, { accountId, periodStart, maxPacksPerMonth: 1, cooldownMs: 0 });
    expect(conversationClaim).not.toBeNull();
    expect(voiceClaim).not.toBeNull();
    await voice.markPaid(voiceClaim!);
    expect(await voice.getPaidPackRevision(accountId)).toBe(1);
    expect(await conversations.getPaidPackRevision(accountId)).toBe(0);
    expect(await voice.countForPeriod(accountId, periodStart)).toBe(1);
    await expect(claimPending(voice, { accountId, periodStart, maxPacksPerMonth: 1, cooldownMs: 0 })).resolves.toBeNull();

    await voice.disable({ accountId, reason: "payment_failed" });
    expect((await conversations.getSettings(accountId))?.enabled).toBe(true);

    await database.query(`UPDATE ee_billing_auto_top_ups SET updated_at = now() - interval '1 hour'`);
    await expect(voice.claimStalePending({ leaseMs: 60_000, maxAgeMs: 86_400_000, limit: 10 })).resolves.toEqual([]);
    expect((await conversations.claimStalePending({ leaseMs: 60_000, maxAgeMs: 86_400_000, limit: 10 })).map((row) => row.id)).toEqual([conversationClaim]);
    await database.query(`UPDATE ee_billing_auto_top_ups SET created_at = now() - interval '2 days'`);
    await expect(voice.listExpiredPending({ maxAgeMs: 86_400_000, limit: 10 })).resolves.toEqual([]);
    expect((await conversations.listExpiredPending({ maxAgeMs: 86_400_000, limit: 10 })).map((row) => row.id)).toEqual([conversationClaim]);
  });

  it("upsertSettings inserts, then patches only the fields explicitly named", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");

    const created = await repository.upsertSettings({ accountId, enabled: true, maxPacksPerMonth: 3 });
    expect(created.enabled).toBe(true);
    expect(created.maxPacksPerMonth).toBe(3);
    expect(created.disabledReason).toBeNull();

    await repository.disable({ accountId, reason: "payment_failed" });
    const afterFailure = await repository.getSettings(accountId);
    expect(afterFailure?.enabled).toBe(false);
    expect(afterFailure?.disabledReason).toBe("payment_failed");
    expect(afterFailure?.disabledAt).not.toBeNull();
    // disable() must not touch the cap -- a re-enable should see the same value the operator set.
    expect(afterFailure?.maxPacksPerMonth).toBe(3);

    // Re-enabling clears disabledReason/disabledAt, matching the route's own contract, without
    // the caller having to re-send maxPacksPerMonth.
    const reEnabled = await repository.upsertSettings({ accountId, enabled: true, disabledReason: null, disabledAt: null });
    expect(reEnabled.enabled).toBe(true);
    expect(reEnabled.disabledReason).toBeNull();
    expect(reEnabled.disabledAt).toBeNull();
    expect(reEnabled.maxPacksPerMonth).toBe(3);

    await repository.disable({ accountId, reason: "payment_disputed" });
    expect(await repository.getSettings(accountId)).toMatchObject({ enabled: false, disabledReason: "payment_disputed" });
  });

  it("getSettings returns null for an account with no row", async () => {
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    expect(await repository.getSettings(randomUUID())).toBeNull();
  });

  it("listEnabledAccountIds returns only enabled accounts, bounded by limit", async () => {
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    const enabledA = await seedAccount();
    const enabledB = await seedAccount();
    const disabled = await seedAccount();
    await repository.upsertSettings({ accountId: enabledA, enabled: true, maxPacksPerMonth: 3 });
    await repository.upsertSettings({ accountId: enabledB, enabled: true, maxPacksPerMonth: 3 });
    await repository.upsertSettings({ accountId: disabled, enabled: false, maxPacksPerMonth: 3 });

    const ids = await repository.listEnabledAccountIds({ after: null, limit: 1000 });
    expect(ids).toContain(enabledA);
    expect(ids).toContain(enabledB);
    expect(ids).not.toContain(disabled);

    const bounded = await repository.listEnabledAccountIds({ after: null, limit: 0 });
    expect(bounded).toHaveLength(0);
  });

  it("listEnabledAccountIds pages through every enabled account with a keyset cursor, in a stable order", async () => {
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    const accountIds: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      const accountId = await seedAccount();
      await repository.upsertSettings({ accountId, enabled: true, maxPacksPerMonth: 3 });
      accountIds.push(accountId);
    }

    const seen: string[] = [];
    let after: string | null = null;
    for (;;) {
      const page = await repository.listEnabledAccountIds({ after, limit: 7 });
      if (page.length === 0) break;
      seen.push(...page);
      after = page[page.length - 1];
      if (page.length < 7) break;
    }

    for (const accountId of accountIds) {
      expect(seen).toContain(accountId);
    }
    // No account ever repeats across pages, and the full page count matches every account the
    // cursor walked past -- a page is never re-served once its cursor has advanced beyond it.
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("countForPeriod counts pending and paid rows, not failed, scoped to the period", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    await insertFailedAt(accountId, new Date());

    expect(await repository.countForPeriod(accountId, periodStart)).toBe(0);

    const claimed = await claimPending(repository, {
      accountId,
      periodStart,
      maxPacksPerMonth: 5,
      cooldownMs: 0,
    });
    expect(claimed).not.toBeNull();
    expect(await repository.countForPeriod(accountId, periodStart)).toBe(1);

    await repository.markPaid(claimed!);
    expect(await repository.countForPeriod(accountId, periodStart)).toBe(1);
  });

  it("claimPending returns null when a pending row already exists (the pending guard)", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");

    const first = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
    expect(first).not.toBeNull();

    const second = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
    expect(second).toBeNull();
  });

  it("claimPending rejects usage eligibility captured before another pack settled", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    const paidPackRevision = await repository.getPaidPackRevision(accountId);
    const first = await repository.claimPending({
      accountId,
      periodStart,
      maxPacksPerMonth: 5,
      cooldownMs: 0,
      paidPackRevision,
    });
    await repository.markPaid(first!);

    const staleClaim = await repository.claimPending({
      accountId,
      periodStart,
      maxPacksPerMonth: 5,
      cooldownMs: 0,
      paidPackRevision,
    });

    expect(await repository.getPaidPackRevision(accountId)).toBe(paidPackRevision + 1);
    expect(staleClaim).toBeNull();
  });

  it("claimPending returns null once pending+paid rows reach the monthly cap", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");

    const first = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 1, cooldownMs: 0 });
    expect(first).not.toBeNull();
    await repository.markPaid(first!);

    const second = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 1, cooldownMs: 0 });
    expect(second).toBeNull();
  });

  it("claimPending returns null inside the failure cooldown, and an id once it elapses", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    await insertFailedAt(accountId, new Date());

    const withinCooldown = await claimPending(repository, {
      accountId,
      periodStart,
      maxPacksPerMonth: 5,
      cooldownMs: 60 * 60_000,
    });
    expect(withinCooldown).toBeNull();

    const afterCooldown = await claimPending(repository, {
      accountId,
      periodStart,
      maxPacksPerMonth: 5,
      cooldownMs: 0,
    });
    expect(afterCooldown).not.toBeNull();
  });

  it("never lets two concurrent claims for the same account both succeed", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");

    const [first, second] = await Promise.all([
      claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 }),
      claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 }),
    ]);

    const claimed = [first, second].filter((value): value is string => value !== null);
    expect(claimed).toHaveLength(1);
  });

  it("markInvoiceCreated, markFailed, and findById round-trip the row", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    const id = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
    expect(id).not.toBeNull();

    await repository.markInvoiceCreated({ id: id!, stripeInvoiceId: `in_${id}` });
    const afterInvoice = await repository.findById(id!);
    expect(afterInvoice?.stripeInvoiceId).toBe(`in_${id}`);
    expect(afterInvoice?.status).toBe("pending");

    const changed = await repository.markFailed({ id: id!, failureCode: "card_declined" });
    expect(changed).toBe(true);
    const afterFailure = await repository.findById(id!);
    expect(afterFailure?.status).toBe("failed");
    expect(afterFailure?.failureCode).toBe("card_declined");
  });

  it("markFailed on an already-paid or already-failed row returns false and changes nothing", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    const paidId = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
    await repository.markPaid(paidId!);

    expect(await repository.markFailed({ id: paidId!, failureCode: "card_declined" })).toBe(false);
    expect((await repository.findById(paidId!))?.status).toBe("paid");

    const failedId = await claimPending(repository, { accountId: await seedAccount(), periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
    await repository.markFailed({ id: failedId!, failureCode: "first_code" });
    expect(await repository.markFailed({ id: failedId!, failureCode: "second_code" })).toBe(false);
    expect((await repository.findById(failedId!))?.failureCode).toBe("first_code");
  });

  it("markPaid transitions a failed row to paid -- a retried charge can still succeed", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    const id = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
    await repository.markFailed({ id: id!, failureCode: "card_declined" });

    await repository.markPaid(id!);

    expect((await repository.findById(id!))?.status).toBe("paid");
    // Counts toward the monthly cap once resolved to paid, even though it was failed a moment ago.
    expect(await repository.countForPeriod(accountId, periodStart)).toBe(1);
  });

  it("markPaid on an already-paid row is a no-op", async () => {
    const accountId = await seedAccount();
    const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
    const id = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
    await repository.markPaid(id!);

    await expect(repository.markPaid(id!)).resolves.toBeUndefined();
    expect((await repository.findById(id!))?.status).toBe("paid");
  });

  describe("claimStalePending", () => {
    const ageRow = async (id: string, age: string, column: "updated_at" | "created_at" = "updated_at"): Promise<void> => {
      await database.query(`UPDATE ee_billing_auto_top_ups SET ${column} = now() - interval '${age}' WHERE id = $1`, [id]);
    };

    const DAY_MS = 24 * 60 * 60_000;

    it("claims a pending row whose updated_at is older than the lease, and bumps it immediately", async () => {
      const accountId = await seedAccount();
      const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
      const id = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
      await repository.markInvoiceCreated({ id: id!, stripeInvoiceId: "in_stale_1" });
      await ageRow(id!, "10 minutes");

      const claimed = await repository.claimStalePending({ leaseMs: 5 * 60_000, maxAgeMs: DAY_MS, limit: 10 });

      expect(claimed).toEqual([{ id, accountId, stripeInvoiceId: "in_stale_1" }]);
      // Immediately re-running must not claim it again -- updated_at was just bumped to now().
      const second = await repository.claimStalePending({ leaseMs: 5 * 60_000, maxAgeMs: DAY_MS, limit: 10 });
      expect(second).toEqual([]);
    });

    it("does not claim a pending row still inside the lease", async () => {
      const accountId = await seedAccount();
      const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
      await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });

      const claimed = await repository.claimStalePending({ leaseMs: 5 * 60_000, maxAgeMs: DAY_MS, limit: 10 });

      expect(claimed).toEqual([]);
    });

    it("never lets two concurrent claims take the same stale row", async () => {
      const accountId = await seedAccount();
      const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
      const id = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
      await ageRow(id!, "10 minutes");

      const [first, second] = await Promise.all([
        repository.claimStalePending({ leaseMs: 5 * 60_000, maxAgeMs: DAY_MS, limit: 10 }),
        repository.claimStalePending({ leaseMs: 5 * 60_000, maxAgeMs: DAY_MS, limit: 10 }),
      ]);

      const claimed = [...first, ...second];
      expect(claimed).toHaveLength(1);
      expect(claimed[0].id).toBe(id);
    });

    it("does not claim a paid or failed row", async () => {
      const accountId = await seedAccount();
      const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
      const id = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
      await repository.markPaid(id!);
      await ageRow(id!, "10 minutes");

      expect(await repository.claimStalePending({ leaseMs: 5 * 60_000, maxAgeMs: DAY_MS, limit: 10 })).toEqual([]);
    });

    it("excludes a row older than maxAgeMs since creation, even if its lease has also expired", async () => {
      const accountId = await seedAccount();
      const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
      const id = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
      await ageRow(id!, "21 hours", "created_at");
      await ageRow(id!, "21 hours", "updated_at");

      expect(await repository.claimStalePending({ leaseMs: 5 * 60_000, maxAgeMs: 20 * 60 * 60_000, limit: 10 })).toEqual([]);
    });
  });

  describe("listExpiredPending", () => {
    const ageCreatedAt = async (id: string, age: string): Promise<void> => {
      await database.query(`UPDATE ee_billing_auto_top_ups SET created_at = now() - interval '${age}' WHERE id = $1`, [id]);
    };

    it("lists a pending row older than maxAgeMs since creation", async () => {
      const accountId = await seedAccount();
      const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
      const id = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
      await repository.markInvoiceCreated({ id: id!, stripeInvoiceId: "in_expired_1" });
      await ageCreatedAt(id!, "21 hours");

      const expired = await repository.listExpiredPending({ maxAgeMs: 20 * 60 * 60_000, limit: 10 });

      expect(expired).toEqual([{ id, accountId, stripeInvoiceId: "in_expired_1" }]);
    });

    it("does not list a pending row still inside the window", async () => {
      const accountId = await seedAccount();
      const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
      await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });

      expect(await repository.listExpiredPending({ maxAgeMs: 20 * 60 * 60_000, limit: 10 })).toEqual([]);
    });

    it("does not list a paid or failed row", async () => {
      const accountId = await seedAccount();
      const repository = new PostgresAutoTopUpRepository(createEeKysely(pool), "conversations");
      const id = await claimPending(repository, { accountId, periodStart, maxPacksPerMonth: 5, cooldownMs: 0 });
      await repository.markPaid(id!);
      await ageCreatedAt(id!, "21 hours");

      expect(await repository.listExpiredPending({ maxAgeMs: 20 * 60 * 60_000, limit: 10 })).toEqual([]);
    });
  });
});
