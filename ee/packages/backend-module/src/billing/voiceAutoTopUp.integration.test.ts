import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PLAN_CATALOG } from "@radioso/plan-catalog";

import { createEeKysely } from "../db/eeSchema.js";
import type { UsageLimitDatabasePort } from "../radiosoModuleTypes.js";
import { EnterpriseUsageLimitService } from "../usageLimits/usageLimitService.js";
import { usageLimitMigrator } from "../usageLimits/usageLimitMigrator.js";
import { VOICE_AUTO_TOP_UP_BELOW_SECONDS } from "../usageLimits/voiceBalance.js";
import { billingMigrator } from "./billingMigrator.js";
import { PostgresBillingCustomerRepository } from "./billingCustomerRepository.js";
import { PostgresAutoTopUpRepository } from "./autoTopUpRepository.js";
import { AutoTopUpDispatcher } from "./autoTopUpDispatcher.js";
import { handleBillingWebhookEvent } from "./billingWebhookHandler.js";
import { StripeDefinitiveChargeError, type StripeGateway } from "./stripeGateway.js";
import { EnterpriseVoicePlatformPolicy } from "../platformVoice/voicePlatformPolicy.js";
import { topUpPackSales } from "./topUpPacks.js";
import { voiceMinuteTopUpsOnLowBalance } from "./voiceMinuteTopUps.js";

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

const PACK_SECONDS = PLAN_CATALOG.voiceMinutes.packMinutes * 60;

describeIfDatabase("voice-minute auto top-up", () => {
  let pool: pg.Pool;
  let database: PgDatabase;
  const schema = `ee_voice_auto_top_up_test_${randomUUID().replace(/-/g, "")}`;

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
    await database.query(`CREATE TABLE accounts (id UUID PRIMARY KEY, email TEXT NOT NULL DEFAULT 'voice@example.com')`);
    await database.query(`
      CREATE TABLE workspaces (
        id UUID PRIMARY KEY,
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        public_route_key TEXT NOT NULL DEFAULT 'route'
      )
    `);
    await database.query(`
      CREATE TABLE documents (
        id UUID PRIMARY KEY,
        workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        content_size_bytes BIGINT,
        external_document_id TEXT,
        source_kind TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await database.query(`
      CREATE TABLE messages (
        id UUID PRIMARY KEY,
        workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await usageLimitMigrator.migrate(database);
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

  /** A subscribed account on `planId` with voice auto top-up on, holding `balanceSeconds` of voice minutes. */
  const seedAccount = async (input: { planId: "satellite" | "planet" | "comet"; balanceSeconds: number; maxPacksPerMonth?: number }): Promise<string> => {
    const accountId = randomUUID();
    await database.query(`INSERT INTO accounts (id) VALUES ($1)`, [accountId]);
    const usage = new EnterpriseUsageLimitService(database);
    await usage.assignProfile(accountId, input.planId);
    if (input.balanceSeconds > 0) {
      await usage.addVoiceSeconds({ accountId, seconds: input.balanceSeconds, reference: `seed-${accountId}`, source: "staff" });
    }
    await new PostgresBillingCustomerRepository(createEeKysely(pool)).upsertCustomer({
      accountId,
      stripeCustomerId: `cus_${accountId}`,
      stripeSubscriptionId: `sub_${accountId}`,
      status: "active",
    });
    await new PostgresAutoTopUpRepository(createEeKysely(pool), "voice_minutes").upsertSettings({
      accountId,
      enabled: true,
      maxPacksPerMonth: input.maxPacksPerMonth ?? 2,
    });
    return accountId;
  };

  const fakeGateway = (): Pick<StripeGateway, "findPriceByLookupKey" | "createTopUpInvoiceDraft" | "chargeTopUpInvoice" | "voidInvoice" | "isInvoicePaid"> => ({
    findPriceByLookupKey: vi.fn(async (key: string) => ({ id: `price_${key}`, lookupKey: key, productId: "prod_pack" })),
    createTopUpInvoiceDraft: vi.fn(async () => ({ invoiceId: `in_${randomUUID()}` })),
    chargeTopUpInvoice: vi.fn(async () => ({ status: "paid" as const })),
    voidInvoice: vi.fn(async () => undefined),
    isInvoicePaid: vi.fn(async () => false),
  });

  const dispatcherWith = (gateway: ReturnType<typeof fakeGateway>) => {
    const audit = { record: vi.fn(async () => undefined) };
    const logger = { warn: vi.fn() };
    const dispatcher = new AutoTopUpDispatcher({ database, pack: "voice_minutes", gateway, audit, logger });
    return { dispatcher, audit, logger };
  };

  const workspaceOf = async (accountId: string): Promise<string> => {
    const workspaceId = randomUUID();
    await database.query(`INSERT INTO workspaces (id, account_id) VALUES ($1, $2)`, [workspaceId, accountId]);
    return workspaceId;
  };

  const balanceOf = async (accountId: string): Promise<number> =>
    (await new EnterpriseUsageLimitService(database).getAccountUsage(accountId)).monthlyVoice.balanceSeconds;

  it("buys one voice pack once the balance runs under the threshold, as seconds on the balance", async () => {
    const accountId = await seedAccount({ planId: "satellite", balanceSeconds: VOICE_AUTO_TOP_UP_BELOW_SECONDS - 1 });
    const gateway = fakeGateway();
    const { dispatcher, audit } = dispatcherWith(gateway);

    await dispatcher.run();
    await dispatcher.run();

    expect(gateway.createTopUpInvoiceDraft).toHaveBeenCalledOnce();
    expect(gateway.createTopUpInvoiceDraft).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ radioso_kind: "auto_top_up", radioso_pack: "voice_minutes", account_id: accountId }),
    }));
    expect(gateway.findPriceByLookupKey).toHaveBeenCalledWith(PLAN_CATALOG.voiceMinutes.stripeLookupKey);
    expect(await balanceOf(accountId)).toBe(VOICE_AUTO_TOP_UP_BELOW_SECONDS - 1 + PACK_SECONDS);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      accountId,
      eventType: "billing.auto_top_up_paid",
      metadata: expect.objectContaining({ pack: "voice_minutes", voiceMinutes: PLAN_CATALOG.voiceMinutes.packMinutes }),
    }));
    // The conversation allowance is untouched: voice minutes are their own product.
    expect((await new EnterpriseUsageLimitService(database).getAccountUsage(accountId)).monthlyConversations?.credits).toBe(0);
  });

  it("buys nothing while the balance has headroom", async () => {
    await seedAccount({ planId: "satellite", balanceSeconds: VOICE_AUTO_TOP_UP_BELOW_SECONDS });
    const gateway = fakeGateway();

    await dispatcherWith(gateway).dispatcher.run();

    expect(gateway.createTopUpInvoiceDraft).not.toHaveBeenCalled();
  });

  it("never buys past the monthly cap the account chose", async () => {
    const accountId = await seedAccount({ planId: "planet", balanceSeconds: 0, maxPacksPerMonth: 1 });
    const gateway = fakeGateway();
    const { dispatcher } = dispatcherWith(gateway);

    await dispatcher.run();
    await database.query(`UPDATE ee_usage_limit_voice_balances SET balance_seconds = 0 WHERE account_id = $1`, [accountId]);
    await dispatcher.run();

    expect(gateway.createTopUpInvoiceDraft).toHaveBeenCalledOnce();
    expect(await balanceOf(accountId)).toBe(0);
  });

  it("buys no voice pack on a plan that does not sell voice minutes", async () => {
    await seedAccount({ planId: "comet", balanceSeconds: 0 });
    const gateway = fakeGateway();

    await dispatcherWith(gateway).dispatcher.run();

    expect(gateway.createTopUpInvoiceDraft).not.toHaveBeenCalled();
  });

  it("buys nothing on a readiness or call-start read of a low balance, and one pack once a call's debit leaves it low", async () => {
    const accountId = await seedAccount({ planId: "satellite", balanceSeconds: 90 });
    const workspaceId = await workspaceOf(accountId);
    const gateway = fakeGateway();
    const audit = { record: vi.fn(async () => undefined) };
    const logger = { warn: vi.fn() };
    const usage = new EnterpriseUsageLimitService(database, {
      voiceBalanceLow: voiceMinuteTopUpsOnLowBalance({ database, gateway, audit, logger }, topUpPackSales({ offered: true })),
    });
    const policy = new EnterpriseVoicePlatformPolicy(usage, topUpPackSales({ offered: true }));

    await expect(policy.mayUsePlatformVoice({ workspaceId })).resolves.toBe(true);
    await expect(policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(true);
    await expect(usage.findVoiceBalance(workspaceId)).resolves.toMatchObject({ balanceSeconds: 90 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(gateway.createTopUpInvoiceDraft).not.toHaveBeenCalled();

    await usage.recordVoiceTime({ workspaceId, seconds: 20, vendorCredential: "platform" });

    await vi.waitFor(async () => expect(await balanceOf(accountId)).toBe(70 + PACK_SECONDS));
    expect(gateway.createTopUpInvoiceDraft).toHaveBeenCalledOnce();
  });

  it("names the voice pack on what it audits and logs when a voice charge is declined", async () => {
    const accountId = await seedAccount({ planId: "satellite", balanceSeconds: 0 });
    const gateway = fakeGateway();
    gateway.chargeTopUpInvoice = vi.fn(async () => {
      throw new StripeDefinitiveChargeError("Your card was declined.", "card_declined");
    });
    const { dispatcher, audit, logger } = dispatcherWith(gateway);

    await dispatcher.topUpAccount(accountId);

    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      accountId,
      eventType: "billing.auto_top_up_invoice_error",
      metadata: expect.objectContaining({ pack: "voice_minutes", errorCode: "card_declined", definitive: true }),
    }));
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ accountId, pack: "voice_minutes" }), expect.any(String));
  });

  it("buys once when a call's debit asks for a top-up while the sweep runs", async () => {
    const accountId = await seedAccount({ planId: "satellite", balanceSeconds: 30 });
    const gateway = fakeGateway();
    const { dispatcher } = dispatcherWith(gateway);

    await Promise.all([dispatcher.topUpAccount(accountId), dispatcher.topUpAccount(accountId), dispatcher.run()]);

    expect(gateway.createTopUpInvoiceDraft).toHaveBeenCalledOnce();
    expect(await balanceOf(accountId)).toBe(30 + PACK_SECONDS);
  });

  it("turns voice auto top-up off when an auto-bought pack is refunded, so the next sweep buys nothing back", async () => {
    const accountId = await seedAccount({ planId: "satellite", balanceSeconds: VOICE_AUTO_TOP_UP_BELOW_SECONDS - 1, maxPacksPerMonth: 3 });
    const gateway = fakeGateway();
    const { dispatcher } = dispatcherWith(gateway);
    await dispatcher.run();
    const { invoiceId } = await vi.mocked(gateway.createTopUpInvoiceDraft).mock.results[0].value;

    const autoTopUps = (pack: "conversations" | "voice_minutes") => new PostgresAutoTopUpRepository(createEeKysely(pool), pack);
    const audit = { record: vi.fn(async () => undefined) };
    const refund = await handleBillingWebhookEvent(
      {
        id: `evt_${randomUUID()}`,
        type: "charge.refunded",
        charge: {
          id: "ch_voice_auto",
          amount: 5_000,
          amountRefunded: 5_000,
          amountDisputed: 0,
          purchase: {
            kind: "invoice",
            invoice: {
              id: invoiceId,
              customerId: `cus_${accountId}`,
              metadata: { radioso_kind: "auto_top_up", radioso_pack: "voice_minutes", account_id: accountId },
              hostedInvoiceUrl: null,
            },
          },
        },
      },
      {
        repository: new PostgresBillingCustomerRepository(createEeKysely(pool)),
        usage: new EnterpriseUsageLimitService(database),
        gateway: { getProduct: vi.fn(async () => null), voidInvoice: vi.fn(async () => undefined) },
        autoTopUps: { conversations: autoTopUps("conversations"), voice_minutes: autoTopUps("voice_minutes") },
        noticeMail: { send: vi.fn(async () => ({ dispatched: true })) },
        accountAdministrators: { list: vi.fn(async () => []) },
        audit,
        logger: { info: vi.fn(), warn: vi.fn() },
        appBaseUrl: "https://app.example.com",
      },
    );
    await dispatcher.run();

    expect(refund.outcome).toBe("pack_reversed");
    expect(await balanceOf(accountId)).toBe(VOICE_AUTO_TOP_UP_BELOW_SECONDS - 1);
    expect(await autoTopUps("voice_minutes").getSettings(accountId)).toMatchObject({ enabled: false, disabledReason: "payment_refunded" });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({
      accountId,
      eventType: "billing.auto_top_up_disabled",
      metadata: expect.objectContaining({ pack: "voice_minutes", reason: "payment_refunded" }),
    }));
    expect(gateway.createTopUpInvoiceDraft).toHaveBeenCalledOnce();
  });
});
