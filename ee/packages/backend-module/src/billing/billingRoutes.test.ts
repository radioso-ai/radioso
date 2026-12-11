import express from "express";
import pg from "pg";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PLAN_CATALOG } from "@radioso/plan-catalog";

import type { ApplicationRouteMount } from "../radiosoModuleTypes.js";
import { HttpError } from "../shared/httpError.js";
import type { BillingCustomerPatch, BillingCustomerRepository, BillingCustomerRow } from "./billingCustomerRepository.js";
import type { AutoTopUpRepository, AutoTopUpSettingsPatch, AutoTopUpSettingsRow } from "./autoTopUpRepository.js";
import { createBillingRoutes, type BillingConfig } from "./billingRoutes.js";
import { topUpPackSales } from "./topUpPacks.js";
import type { StripeGateway, StripeWebhookEvent } from "./stripeGateway.js";
import { StripeSignatureVerificationError } from "./stripeGateway.js";

type RouteDependencies = Parameters<ApplicationRouteMount["createRouter"]>[0];

// Auth/config tests never issue a query; a pool pointed at an unreachable address is fine because
// it's never connected. Mirrors `usageLimitRoutes.test.ts`.
const inertPool = new pg.Pool({ connectionString: "postgres://unused:unused@127.0.0.1:1/unused" });

const sessionAccountId = "11111111-1111-1111-1111-111111111111";
const sessionUserId = "22222222-2222-2222-2222-222222222222";

class FakeBillingCustomerRepository implements BillingCustomerRepository {
  rows = new Map<string, BillingCustomerRow>();

  async findByAccount(accountId: string): Promise<BillingCustomerRow | null> {
    return this.rows.get(accountId) ?? null;
  }

  async findByStripeCustomer(stripeCustomerId: string): Promise<BillingCustomerRow | null> {
    for (const row of this.rows.values()) {
      if (row.stripeCustomerId === stripeCustomerId) return row;
    }
    return null;
  }

  async upsertCustomer(patch: BillingCustomerPatch): Promise<BillingCustomerRow> {
    const hasOwn = (key: keyof BillingCustomerPatch): boolean =>
      Object.prototype.hasOwnProperty.call(patch, key);
    const existing = this.rows.get(patch.accountId);
    const now = new Date();
    const row: BillingCustomerRow = {
      accountId: patch.accountId,
      stripeCustomerId: patch.stripeCustomerId,
      stripeSubscriptionId: hasOwn("stripeSubscriptionId")
        ? patch.stripeSubscriptionId ?? null
        : existing?.stripeSubscriptionId ?? null,
      priceId: hasOwn("priceId") ? patch.priceId ?? null : existing?.priceId ?? null,
      interval: hasOwn("interval") ? patch.interval ?? null : existing?.interval ?? null,
      status: hasOwn("status") ? patch.status ?? "none" : existing?.status ?? "none",
      billingEmail: hasOwn("billingEmail") ? patch.billingEmail ?? null : existing?.billingEmail ?? null,
      currentPeriodEnd: hasOwn("currentPeriodEnd")
        ? patch.currentPeriodEnd ?? null
        : existing?.currentPeriodEnd ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.rows.set(patch.accountId, row);
    return row;
  }

  async markEventProcessed(): Promise<boolean> {
    return true;
  }

  async withTransaction<T>(callback: (tx: BillingCustomerRepository) => Promise<T>): Promise<T> {
    return callback(this);
  }
}

class FakeAutoTopUpRepository implements AutoTopUpRepository {
  settings = new Map<string, AutoTopUpSettingsRow>();
  counts = new Map<string, number>();

  async getSettings(accountId: string): Promise<AutoTopUpSettingsRow | null> {
    return this.settings.get(accountId) ?? null;
  }

  async upsertSettings(patch: AutoTopUpSettingsPatch): Promise<AutoTopUpSettingsRow> {
    const hasOwn = (key: keyof AutoTopUpSettingsPatch): boolean =>
      Object.prototype.hasOwnProperty.call(patch, key);
    const existing = this.settings.get(patch.accountId);
    const row: AutoTopUpSettingsRow = {
      accountId: patch.accountId,
      enabled: hasOwn("enabled") ? patch.enabled! : existing?.enabled ?? false,
      maxPacksPerMonth: hasOwn("maxPacksPerMonth") ? patch.maxPacksPerMonth! : existing?.maxPacksPerMonth ?? 1,
      disabledReason: hasOwn("disabledReason") ? patch.disabledReason ?? null : existing?.disabledReason ?? null,
      disabledAt: hasOwn("disabledAt") ? patch.disabledAt ?? null : existing?.disabledAt ?? null,
      updatedByUserId: hasOwn("updatedByUserId") ? patch.updatedByUserId ?? null : existing?.updatedByUserId ?? null,
      updatedAt: new Date(),
    };
    this.settings.set(patch.accountId, row);
    return row;
  }

  async listEnabledAccountIds(): Promise<string[]> {
    return [...this.settings.values()].filter((row) => row.enabled).map((row) => row.accountId);
  }

  async countForPeriod(accountId: string): Promise<number> {
    return this.counts.get(accountId) ?? 0;
  }

  async getPaidPackRevision(): Promise<number> {
    return 0;
  }

  async claimPending(): Promise<string | null> {
    return null;
  }

  async claimStalePending(): Promise<Array<{ id: string; accountId: string; stripeInvoiceId: string | null }>> {
    return [];
  }

  async listExpiredPending(): Promise<Array<{ id: string; accountId: string; stripeInvoiceId: string | null }>> {
    return [];
  }

  async findById(): Promise<null> {
    return null;
  }

  async markInvoiceCreated(): Promise<void> {}

  async markFailed(): Promise<boolean> {
    return false;
  }

  async markPaid(): Promise<void> {}

  async disable(input: { accountId: string; reason: "payment_failed" }): Promise<void> {
    const existing = this.settings.get(input.accountId);
    this.settings.set(input.accountId, {
      accountId: input.accountId,
      enabled: false,
      maxPacksPerMonth: existing?.maxPacksPerMonth ?? 1,
      disabledReason: input.reason,
      disabledAt: new Date(),
      updatedByUserId: existing?.updatedByUserId ?? null,
      updatedAt: new Date(),
    });
  }
}

const createFakeGateway = (overrides: Partial<StripeGateway> = {}): StripeGateway => ({
  findPriceByLookupKey: vi.fn(async (key: string) => ({ id: `price_${key}`, lookupKey: key, productId: `prod_${key}` })),
  getProduct: vi.fn(async (id: string) => ({ id, metadata: {} })),
  createCustomer: vi.fn(async () => ({ id: "cus_new" })),
  createCheckoutSession: vi.fn(async () => ({ url: "https://checkout.stripe.com/session/123" })),
  createPortalSession: vi.fn(async () => ({ url: "https://billing.stripe.com/portal/123" })),
  constructWebhookEvent: vi.fn(async (): Promise<StripeWebhookEvent> => {
    throw new Error("not stubbed");
  }),
  createTopUpInvoiceDraft: vi.fn(async () => ({ invoiceId: "in_new" })),
  chargeTopUpInvoice: vi.fn(async () => ({ status: "paid" as const })),
  voidInvoice: vi.fn(async () => undefined),
  isInvoicePaid: vi.fn(async () => false),
  ...overrides,
});

const createDependencies = (
  database: RouteDependencies["connectorDb"],
  options: { auditRecord?: ReturnType<typeof vi.fn>; userEmail?: string | null } = {},
): RouteDependencies => ({
  connectorDb: database,
  env: {
    SESSION_COOKIE_NAME: "radioso_session",
    APP_BASE_URL: "https://app.example.com",
  },
  apiPrincipalRouteInventory: {
    markAuthenticator<T>(handler: T) {
      return handler;
    },
    markRouteMount<T>(router: T) {
      return router;
    },
  },
  auditService: {
    record: options.auditRecord ?? vi.fn(async () => undefined),
  },
  authService: {
    async authenticateSession(token: string) {
      if (token !== "valid-session") {
        throw new HttpError(401, "unauthorized", "Unauthorized");
      }
      return { accountId: sessionAccountId, userId: sessionUserId, sessionId: "session-1" };
    },
    async authenticateApiToken() {
      throw new Error("API tokens are not used by billing routes");
    },
  },
  accountAccessService: {
    async requireActiveMembership() {},
    async requirePermission() {},
  },
  workspaceSessionService: {
    async resolve() {
      throw new Error("Workspace sessions are not used by billing routes");
    },
  },
  userRepository: {
    async findById() {
      return options.userEmail === undefined ? { email: "owner@example.com" } : options.userEmail === null ? null : { email: options.userEmail };
    },
  },
  workspaceRepository: {
    async findByAnonymousChatToken() {
      return null;
    },
  },
  mailService: {
    send: vi.fn(async () => undefined),
  },
  noticeMail: {
    send: vi.fn(async () => ({ dispatched: true })),
  },
  accountAdministrators: {
    list: vi.fn(async () => [{ email: "owner@example.com", displayName: "Owner" }]),
  },
} as unknown as RouteDependencies);

const createApp = (
  config: BillingConfig,
  overrides: {
    gateway?: StripeGateway;
    repository?: BillingCustomerRepository;
    autoTopUpRepository?: AutoTopUpRepository;
    voiceAutoTopUpRepository?: AutoTopUpRepository;
    dependencyOptions?: Parameters<typeof createDependencies>[1];
    /** Whether the stack runs voice calls on Radioso's own account, so sells voice minutes; true by default. */
    voicePlatformOffered?: boolean;
    /** The account's assigned usage-limit profile key. `null` (the default) mirrors an
     *  unassigned account, which `getAccountUsage` reports with `profile: null`, and the
     *  routes resolve to the catalog's default plan (comet). */
    profileKey?: string | null;
  } = {},
) => {
  const dependencies = createDependencies(inertPool as unknown as RouteDependencies["connectorDb"], overrides.dependencyOptions);
  const profileKey = overrides.profileKey ?? null;
  const app = express();
  app.use(express.json());
  // The real app captures the raw body ahead of route mounts (`createApp.ts`'s
  // `captureRequestBody`); this test app fakes the same field so the webhook route's
  // `req.rawBody` read has something to find.
  app.use((req, _res, next) => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(JSON.stringify(req.body ?? {}));
    next();
  });
  app.use((req, _res, next) => {
    const cookieHeader = req.header("cookie") ?? "";
    req.cookies = Object.fromEntries(
      cookieHeader
        .split(";")
        .map((part) => part.trim().split("="))
        .filter((parts): parts is [string, string] => parts.length === 2 && Boolean(parts[0])),
    );
    next();
  });
  app.use(
    "/api/v1/ee/billing",
    createBillingRoutes(dependencies, config, topUpPackSales({ offered: overrides.voicePlatformOffered ?? true }), {
      gateway: overrides.gateway,
      repository: overrides.repository ?? new FakeBillingCustomerRepository(),
      autoTopUpRepositories: {
        conversations: overrides.autoTopUpRepository ?? new FakeAutoTopUpRepository(),
        voice_minutes: overrides.voiceAutoTopUpRepository ?? new FakeAutoTopUpRepository(),
      },
      usageService: {
        async getAccountUsage() {
          return {
            accountId: sessionAccountId,
            profile: profileKey === null ? null : { key: profileKey },
          } as never;
        },
        async assignProfile() {
          return {} as never;
        },
        async addCredits() {
          return { credits: 0, applied: true };
        },
        async addVoiceSeconds() {
          return { balanceSeconds: 0, applied: true };
        },
        async reverseCreditGrant() {
          return { found: false as const };
        },
        async reverseVoiceGrant() {
          return { found: false as const };
        },
      },
    }),
  );
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const payload = error as { statusCode?: number; code?: string; message?: string };
    res.status(payload.statusCode ?? 500).json({
      error: { code: payload.code ?? "internal_error", message: payload.message ?? "Internal error" },
    });
  });
  return app;
};

const unconfiguredConfig: BillingConfig = {
  configured: false,
  secretKey: null,
  webhookSecret: null,
  metadataKey: "plan",
};

const configuredConfig: BillingConfig = {
  configured: true,
  secretKey: "sk_test_123",
  webhookSecret: "whsec_123",
  metadataKey: "plan",
};

const withSessionCookie = (req: request.Test) => req.set("Cookie", "radioso_session=valid-session");

describe("GET /api/v1/ee/billing/me", () => {
  it("returns configured:false without touching the gateway when unconfigured", async () => {
    const response = await withSessionCookie(
      request(createApp(unconfiguredConfig)).get("/api/v1/ee/billing/me"),
    ).expect(200);

    expect(response.body).toEqual({ configured: false });
  });

  it("returns the default plan and hasCustomer:false for a comet account with no row", async () => {
    const response = await withSessionCookie(
      request(createApp(configuredConfig)).get("/api/v1/ee/billing/me"),
    ).expect(200);

    expect(response.body).toEqual(
      expect.objectContaining({
        configured: true,
        planId: PLAN_CATALOG.defaultPlanId,
        status: "none",
        hasCustomer: false,
        interval: null,
        currentPeriodEnd: null,
      }),
    );
  });

  it("requires a session", async () => {
    await request(createApp(configuredConfig)).get("/api/v1/ee/billing/me").expect(401);
  });

  it("reports topUpAvailable:false for a comet (free plan) account (CFO-approved 2026-09-15)", async () => {
    const response = await withSessionCookie(
      request(createApp(configuredConfig)).get("/api/v1/ee/billing/me"),
    ).expect(200);

    expect(response.body).toEqual(expect.objectContaining({ topUpAvailable: false }));
  });

  it("reports topUpAvailable:true for a satellite (paid plan) account", async () => {
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { profileKey: "satellite" })).get("/api/v1/ee/billing/me"),
    ).expect(200);

    expect(response.body).toEqual(expect.objectContaining({ topUpAvailable: true }));
  });

  it("reports topUpAvailable:false for an account on a plan the catalog does not recognize (legacy/hand-assigned)", async () => {
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { profileKey: "starter_100" })).get("/api/v1/ee/billing/me"),
    ).expect(200);

    expect(response.body).toEqual(expect.objectContaining({ topUpAvailable: false }));
  });

  it("reports autoTopUp.available:false with the catalog default cap for a comet account with no settings row", async () => {
    const response = await withSessionCookie(
      request(createApp(configuredConfig)).get("/api/v1/ee/billing/me"),
    ).expect(200);

    expect(response.body.autoTopUp).toEqual({
      available: false,
      enabled: false,
      maxPacksPerMonth: PLAN_CATALOG.autoTopUp.defaultMaxPacksPerMonth,
      maxPacksPerMonthLimit: PLAN_CATALOG.autoTopUp.maxPacksPerMonthLimit,
      packsThisPeriod: 0,
      disabledReason: null,
      disabledAt: null,
    });
  });

  it("reports autoTopUp.available:true for a satellite account with an active subscription", async () => {
    const repository = new FakeBillingCustomerRepository();
    repository.rows.set(sessionAccountId, {
      accountId: sessionAccountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      priceId: null,
      interval: null,
      status: "active",
      billingEmail: null,
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const response = await withSessionCookie(
      request(createApp(configuredConfig, { repository, profileKey: "satellite" })).get("/api/v1/ee/billing/me"),
    ).expect(200);

    expect(response.body.autoTopUp.available).toBe(true);
  });

  it("reflects an enabled setting's cap and a recorded pack count", async () => {
    const repository = new FakeBillingCustomerRepository();
    repository.rows.set(sessionAccountId, {
      accountId: sessionAccountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      priceId: null,
      interval: null,
      status: "active",
      billingEmail: null,
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const autoTopUpRepository = new FakeAutoTopUpRepository();
    await autoTopUpRepository.upsertSettings({ accountId: sessionAccountId, enabled: true, maxPacksPerMonth: 5 });
    autoTopUpRepository.counts.set(sessionAccountId, 2);

    const response = await withSessionCookie(
      request(createApp(configuredConfig, { repository, autoTopUpRepository, profileKey: "satellite" })).get(
        "/api/v1/ee/billing/me",
      ),
    ).expect(200);

    expect(response.body.autoTopUp).toEqual(
      expect.objectContaining({ enabled: true, maxPacksPerMonth: 5, packsThisPeriod: 2 }),
    );
  });
});

describe("PUT /api/v1/ee/billing/auto-top-up", () => {
  const activeRepository = (): FakeBillingCustomerRepository => {
    const repository = new FakeBillingCustomerRepository();
    repository.rows.set(sessionAccountId, {
      accountId: sessionAccountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      priceId: null,
      interval: null,
      status: "active",
      billingEmail: null,
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return repository;
  };

  it("requires a session", async () => {
    await request(createApp(configuredConfig))
      .put("/api/v1/ee/billing/auto-top-up")
      .send({ enabled: true, maxPacksPerMonth: 3 })
      .expect(401);
  });

  it("rejects maxPacksPerMonth outside 1..limit", async () => {
    const repository = activeRepository();
    await withSessionCookie(
      request(createApp(configuredConfig, { repository, profileKey: "satellite" }))
        .put("/api/v1/ee/billing/auto-top-up")
        .send({ enabled: true, maxPacksPerMonth: 0 }),
    ).expect(400);

    await withSessionCookie(
      request(createApp(configuredConfig, { repository, profileKey: "satellite" }))
        .put("/api/v1/ee/billing/auto-top-up")
        .send({ enabled: true, maxPacksPerMonth: PLAN_CATALOG.autoTopUp.maxPacksPerMonthLimit + 1 }),
    ).expect(400);
  });

  it("returns 409 auto_top_up_unavailable for a comet (free plan) account", async () => {
    const repository = activeRepository();
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { repository }))
        .put("/api/v1/ee/billing/auto-top-up")
        .send({ enabled: true, maxPacksPerMonth: 3 }),
    ).expect(409);

    expect(response.body.error.code).toBe("auto_top_up_unavailable");
  });

  it("returns 409 auto_top_up_unavailable without an active subscription", async () => {
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { profileKey: "satellite" }))
        .put("/api/v1/ee/billing/auto-top-up")
        .send({ enabled: true, maxPacksPerMonth: 3 }),
    ).expect(409);

    expect(response.body.error.code).toBe("auto_top_up_unavailable");
  });

  it("enables auto top-up, records the audit event, and returns the updated summary", async () => {
    const repository = activeRepository();
    const auditRecord = vi.fn(async () => undefined);
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { repository, profileKey: "satellite", dependencyOptions: { auditRecord } }))
        .put("/api/v1/ee/billing/auto-top-up")
        .send({ enabled: true, maxPacksPerMonth: 4 }),
    ).expect(200);

    expect(response.body.autoTopUp).toEqual(
      expect.objectContaining({ enabled: true, maxPacksPerMonth: 4, disabledReason: null, disabledAt: null }),
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: sessionAccountId,
        eventType: "billing.auto_top_up_updated",
        eventStatus: "success",
        metadata: { pack: "conversations", enabled: true, maxPacksPerMonth: 4 },
      }),
    );
  });

  it("enabling clears a prior payment-failure disabled reason", async () => {
    const repository = activeRepository();
    const autoTopUpRepository = new FakeAutoTopUpRepository();
    await autoTopUpRepository.upsertSettings({ accountId: sessionAccountId, enabled: true, maxPacksPerMonth: 3 });
    await autoTopUpRepository.disable({ accountId: sessionAccountId, reason: "payment_failed" });

    const response = await withSessionCookie(
      request(createApp(configuredConfig, { repository, autoTopUpRepository, profileKey: "satellite" }))
        .put("/api/v1/ee/billing/auto-top-up")
        .send({ enabled: true, maxPacksPerMonth: 3 }),
    ).expect(200);

    expect(response.body.autoTopUp.disabledReason).toBeNull();
    expect(response.body.autoTopUp.disabledAt).toBeNull();
  });
});

describe("POST /api/v1/ee/billing/checkout", () => {
  it.each(["planet"])("uses the subscription portal for an active subscriber selecting %s", async (plan) => {
    const repository = new FakeBillingCustomerRepository();
    const gateway = createFakeGateway();
    repository.rows.set(sessionAccountId, {
      accountId: sessionAccountId, stripeCustomerId: "cus_active", stripeSubscriptionId: "sub_active", priceId: "price_old",
      interval: "month", status: "active", billingEmail: null, currentPeriodEnd: null, createdAt: new Date(), updatedAt: new Date(),
    });
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { gateway, repository }))
        .post("/api/v1/ee/billing/checkout")
        .send({ plan, interval: "month", returnPath: "/billing" }),
    );
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ mode: "portal" });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
    expect(gateway.createPortalSession).toHaveBeenCalledWith({ customerId: "cus_active", returnUrl: "https://app.example.com/billing" });
  });
  it("returns 503 when billing is unconfigured", async () => {
    await withSessionCookie(
      request(createApp(unconfiguredConfig))
        .post("/api/v1/ee/billing/checkout")
        .send({ plan: "satellite", interval: "month", returnPath: "/usage" }),
    ).expect(503);
  });

  it("rejects a returnPath that is not a relative path", async () => {
    await withSessionCookie(
      request(createApp(configuredConfig, { gateway: createFakeGateway() }))
        .post("/api/v1/ee/billing/checkout")
        .send({ plan: "satellite", interval: "month", returnPath: "//evil.example.com" }),
    ).expect(400);
  });

  it("rejects a plan id the catalog does not recognize at all", async () => {
    await withSessionCookie(
      request(createApp(configuredConfig, { gateway: createFakeGateway() }))
        .post("/api/v1/ee/billing/checkout")
        .send({ plan: "not-a-plan", interval: "month", returnPath: "/usage" }),
    ).expect(400);
  });

  it("returns 409 plan_not_self_serve for a real catalog plan with no Stripe pricing", async () => {
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { gateway: createFakeGateway() }))
        .post("/api/v1/ee/billing/checkout")
        .send({ plan: PLAN_CATALOG.defaultPlanId, interval: "month", returnPath: "/usage" }),
    ).expect(409);

    expect(response.body.error.code).toBe("plan_not_self_serve");
  });

  it("returns a checkout URL for a self-serve subscription plan", async () => {
    const gateway = createFakeGateway();
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { gateway }))
        .post("/api/v1/ee/billing/checkout")
        .send({ plan: "satellite", interval: "month", returnPath: "/usage" }),
    ).expect(200);

    expect(response.body).toEqual({ url: "https://checkout.stripe.com/session/123" });
    expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "subscription", clientReferenceId: sessionAccountId, allowPromotionCodes: true }),
    );
  });

  it("returns a checkout URL for the top-up pack on a paid plan", async () => {
    const gateway = createFakeGateway();
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { gateway, profileKey: "satellite" }))
        .post("/api/v1/ee/billing/checkout")
        .send({ pack: true, returnPath: "/usage" }),
    ).expect(200);

    expect(response.body).toEqual({ url: "https://checkout.stripe.com/session/123" });
    expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
      // A pack takes no promotion code: a 100 % code would otherwise grant a free pack. Its `kind`
      // is how the webhook later recognises the session as a pack.
      expect.objectContaining({
        mode: "payment",
        allowPromotionCodes: false,
        paymentMetadata: expect.objectContaining({ kind: "topup" }),
      }),
    );
  });

  it("returns 409 top_up_unavailable for a pack on a comet (free plan) account, without touching Stripe (CFO-approved 2026-09-15)", async () => {
    const gateway = createFakeGateway();
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { gateway }))
        .post("/api/v1/ee/billing/checkout")
        .send({ pack: true, returnPath: "/usage" }),
    ).expect(409);

    expect(response.body.error.code).toBe("top_up_unavailable");
    expect(gateway.findPriceByLookupKey).not.toHaveBeenCalled();
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  it("returns 409 top_up_unavailable for a pack on an account whose plan the catalog does not recognize", async () => {
    const gateway = createFakeGateway();
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { gateway, profileKey: "starter_100" }))
        .post("/api/v1/ee/billing/checkout")
        .send({ pack: true, returnPath: "/usage" }),
    ).expect(409);

    expect(response.body.error.code).toBe("top_up_unavailable");
    expect(gateway.findPriceByLookupKey).not.toHaveBeenCalled();
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });
});

describe("voice minutes on Radioso's voice account", () => {
  const activeRepository = (): FakeBillingCustomerRepository => {
    const repository = new FakeBillingCustomerRepository();
    repository.rows.set(sessionAccountId, {
      accountId: sessionAccountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      priceId: null,
      interval: null,
      status: "active",
      billingEmail: null,
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return repository;
  };

  it("reports whether the plan sells voice minutes and the voice auto top-up apart from the conversation one", async () => {
    const voiceAutoTopUpRepository = new FakeAutoTopUpRepository();
    await voiceAutoTopUpRepository.upsertSettings({ accountId: sessionAccountId, enabled: true, maxPacksPerMonth: 2 });

    const paid = await withSessionCookie(
      request(createApp(configuredConfig, { repository: activeRepository(), voiceAutoTopUpRepository, profileKey: "satellite" })).get("/api/v1/ee/billing/me"),
    ).expect(200);
    const free = await withSessionCookie(request(createApp(configuredConfig, { repository: activeRepository() })).get("/api/v1/ee/billing/me")).expect(200);

    expect(paid.body.voiceMinutes).toEqual({
      available: true,
      autoTopUp: expect.objectContaining({ available: true, enabled: true, maxPacksPerMonth: 2 }),
    });
    expect(paid.body.autoTopUp).toEqual(expect.objectContaining({ enabled: false }));
    expect(free.body.voiceMinutes).toEqual({ available: false, autoTopUp: expect.objectContaining({ available: false, enabled: false }) });
  });

  it("turns voice auto top-up on without touching the conversation setting, and refuses it on the free plan", async () => {
    const autoTopUpRepository = new FakeAutoTopUpRepository();
    const voiceAutoTopUpRepository = new FakeAutoTopUpRepository();
    const auditRecord = vi.fn(async () => undefined);

    const response = await withSessionCookie(
      request(createApp(configuredConfig, { repository: activeRepository(), autoTopUpRepository, voiceAutoTopUpRepository, profileKey: "planet", dependencyOptions: { auditRecord } }))
        .put("/api/v1/ee/billing/auto-top-up")
        .send({ pack: "voice_minutes", enabled: true, maxPacksPerMonth: 2 }),
    ).expect(200);
    const refused = await withSessionCookie(
      request(createApp(configuredConfig, { repository: activeRepository() }))
        .put("/api/v1/ee/billing/auto-top-up")
        .send({ pack: "voice_minutes", enabled: true, maxPacksPerMonth: 2 }),
    ).expect(409);

    expect(response.body.autoTopUp).toEqual(expect.objectContaining({ enabled: true, maxPacksPerMonth: 2 }));
    expect(await voiceAutoTopUpRepository.getSettings(sessionAccountId)).toEqual(expect.objectContaining({ enabled: true }));
    expect(await autoTopUpRepository.getSettings(sessionAccountId)).toBeNull();
    expect(auditRecord).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "billing.auto_top_up_updated",
      metadata: { pack: "voice_minutes", enabled: true, maxPacksPerMonth: 2 },
    }));
    expect(refused.body.error.code).toBe("auto_top_up_unavailable");
  });

  it("opens a one-time checkout for a voice pack on a paid plan", async () => {
    const gateway = createFakeGateway();
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { gateway, profileKey: "satellite" }))
        .post("/api/v1/ee/billing/checkout")
        .send({ pack: "voice_minutes", returnPath: "/usage" }),
    ).expect(200);

    expect(response.body).toEqual({ url: "https://checkout.stripe.com/session/123" });
    expect(gateway.findPriceByLookupKey).toHaveBeenCalledWith(PLAN_CATALOG.voiceMinutes.stripeLookupKey);
    expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
      // No promotion code on a voice pack either: a 100 % code would buy minutes for nothing.
      expect.objectContaining({
        mode: "payment",
        allowPromotionCodes: false,
        paymentMetadata: { accountId: sessionAccountId, kind: "voice_minutes" },
      }),
    );
  });

  it("sells no voice pack on the free plan, without touching Stripe", async () => {
    const gateway = createFakeGateway();
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { gateway }))
        .post("/api/v1/ee/billing/checkout")
        .send({ pack: "voice_minutes", returnPath: "/usage" }),
    ).expect(409);

    expect(response.body.error.code).toBe("voice_minutes_unavailable");
    expect(gateway.findPriceByLookupKey).not.toHaveBeenCalled();
  });

  describe("on a stack that runs no voice call on Radioso's account", () => {
    const onStack = (overrides: Parameters<typeof createApp>[1] = {}) =>
      createApp(configuredConfig, { repository: activeRepository(), profileKey: "planet", voicePlatformOffered: false, ...overrides });

    it("reports voice minutes and their auto top-up as unavailable on a paid plan, and still sells conversation packs", async () => {
      const response = await withSessionCookie(request(onStack()).get("/api/v1/ee/billing/me")).expect(200);

      expect(response.body.voiceMinutes).toEqual({ available: false, autoTopUp: expect.objectContaining({ available: false }) });
      expect(response.body.topUpAvailable).toBe(true);
      expect(response.body.autoTopUp).toEqual(expect.objectContaining({ available: true }));
    });

    it("refuses a voice pack checkout without touching Stripe", async () => {
      const gateway = createFakeGateway();
      const response = await withSessionCookie(
        request(onStack({ gateway })).post("/api/v1/ee/billing/checkout").send({ pack: "voice_minutes", returnPath: "/usage" }),
      ).expect(409);

      expect(response.body.error.code).toBe("voice_minutes_unavailable");
      expect(gateway.findPriceByLookupKey).not.toHaveBeenCalled();
      expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
    });

    it("refuses to turn voice auto top-up on, and writes nothing", async () => {
      const voiceAutoTopUpRepository = new FakeAutoTopUpRepository();
      const response = await withSessionCookie(
        request(onStack({ voiceAutoTopUpRepository }))
          .put("/api/v1/ee/billing/auto-top-up")
          .send({ pack: "voice_minutes", enabled: true, maxPacksPerMonth: 2 }),
      ).expect(409);

      expect(response.body.error.code).toBe("auto_top_up_unavailable");
      expect(await voiceAutoTopUpRepository.getSettings(sessionAccountId)).toBeNull();
    });

    it("still turns voice auto top-up off, so an account left with it on can stop it", async () => {
      const voiceAutoTopUpRepository = new FakeAutoTopUpRepository();
      await voiceAutoTopUpRepository.upsertSettings({ accountId: sessionAccountId, enabled: true, maxPacksPerMonth: 2 });

      const response = await withSessionCookie(
        request(onStack({ voiceAutoTopUpRepository }))
          .put("/api/v1/ee/billing/auto-top-up")
          .send({ pack: "voice_minutes", enabled: false, maxPacksPerMonth: 2 }),
      ).expect(200);

      expect(response.body.autoTopUp).toEqual(expect.objectContaining({ available: false, enabled: false }));
      expect(await voiceAutoTopUpRepository.getSettings(sessionAccountId)).toEqual(expect.objectContaining({ enabled: false }));
    });
  });
});

describe("POST /api/v1/ee/billing/portal", () => {
  it("returns 503 when billing is unconfigured", async () => {
    await withSessionCookie(
      request(createApp(unconfiguredConfig)).post("/api/v1/ee/billing/portal").send({ returnPath: "/usage" }),
    ).expect(503);
  });

  it("returns 404 no_billing_customer when the account has never checked out", async () => {
    const response = await withSessionCookie(
      request(createApp(configuredConfig, { gateway: createFakeGateway() }))
        .post("/api/v1/ee/billing/portal")
        .send({ returnPath: "/usage" }),
    ).expect(404);

    expect(response.body.error.code).toBe("no_billing_customer");
  });

  it("returns a portal URL for an account with a billing customer", async () => {
    const repository = new FakeBillingCustomerRepository();
    repository.rows.set(sessionAccountId, {
      accountId: sessionAccountId,
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
      priceId: null,
      interval: null,
      status: "active",
      billingEmail: "owner@example.com",
      currentPeriodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const gateway = createFakeGateway();

    const response = await withSessionCookie(
      request(createApp(configuredConfig, { gateway, repository }))
        .post("/api/v1/ee/billing/portal")
        .send({ returnPath: "/usage" }),
    ).expect(200);

    expect(response.body).toEqual({ url: "https://billing.stripe.com/portal/123" });
    expect(gateway.createPortalSession).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: "cus_1", returnUrl: "https://app.example.com/usage" }),
    );
  });
});

describe("POST /api/v1/ee/billing/webhook", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 503 when billing is unconfigured", async () => {
    await request(createApp(unconfiguredConfig)).post("/api/v1/ee/billing/webhook").send({}).expect(503);
  });

  it("returns 400 invalid_signature when the signature header is missing", async () => {
    await request(createApp(configuredConfig, { gateway: createFakeGateway() }))
      .post("/api/v1/ee/billing/webhook")
      .send({})
      .expect(400);
  });

  it("returns 400 invalid_signature when the gateway rejects the signature", async () => {
    const gateway = createFakeGateway({
      constructWebhookEvent: vi.fn(async () => {
        throw new StripeSignatureVerificationError();
      }),
    });

    const response = await request(createApp(configuredConfig, { gateway }))
      .post("/api/v1/ee/billing/webhook")
      .set("stripe-signature", "t=1,v1=bad")
      .send({ id: "evt_1" })
      .expect(400);

    expect(response.body.error.code).toBe("invalid_signature");
  });

  it("returns 200 with the outcome for a recognized event", async () => {
    const event: StripeWebhookEvent = { id: "evt_1", type: "payment_intent.succeeded" };
    const gateway = createFakeGateway({
      constructWebhookEvent: vi.fn(async () => event),
    });

    const response = await request(createApp(configuredConfig, { gateway }))
      .post("/api/v1/ee/billing/webhook")
      .set("stripe-signature", "t=1,v1=good")
      .send({ id: "evt_1" })
      .expect(200);

    expect(response.body).toEqual({ received: true, outcome: "ignored" });
  });

  it("returns 503 for an unknown Radioso plan so Stripe retries after rollout", async () => {
    const event: StripeWebhookEvent = {
      id: "evt_future_plan",
      type: "checkout.session.completed",
      session: {
        id: "cs_future_plan",
        mode: "subscription",
        customerId: "cus_1",
        clientReferenceId: sessionAccountId,
        subscriptionId: "sub_future_plan",
        priceId: "price_future_plan",
        priceLookupKey: "future_plan_month",
        productId: "prod_future_plan",
        interval: "month",
        currentPeriodEnd: null,
        paymentStatus: "paid",
        metadata: {},
        payment: null,
      },
    };
    const gateway = createFakeGateway({
      constructWebhookEvent: vi.fn(async () => event),
      getProduct: vi.fn(async (id: string) => ({ id, metadata: { plan: "future_plan" } })),
    });

    const response = await request(createApp(configuredConfig, { gateway }))
      .post("/api/v1/ee/billing/webhook")
      .set("stripe-signature", "t=1,v1=good")
      .send({ id: event.id })
      .expect(503);

    expect(response.body.error.code).toBe("billing_price_unmapped");
  });

  it("acknowledges an unmapped subscription product without Radioso plan metadata", async () => {
    const event: StripeWebhookEvent = {
      id: "evt_foreign_product",
      type: "checkout.session.completed",
      session: {
        id: "cs_foreign_product",
        mode: "subscription",
        customerId: "cus_1",
        clientReferenceId: sessionAccountId,
        subscriptionId: "sub_foreign_product",
        priceId: "price_foreign_product",
        priceLookupKey: null,
        productId: "prod_foreign_product",
        interval: "month",
        currentPeriodEnd: null,
        paymentStatus: "paid",
        metadata: {},
        payment: null,
      },
    };
    const gateway = createFakeGateway({
      constructWebhookEvent: vi.fn(async () => event),
      getProduct: vi.fn(async (id: string) => ({ id, metadata: {} })),
    });

    const response = await request(createApp(configuredConfig, { gateway }))
      .post("/api/v1/ee/billing/webhook")
      .set("stripe-signature", "t=1,v1=good")
      .send({ id: event.id })
      .expect(200);

    expect(response.body).toEqual({ received: true, outcome: "unmapped_price" });
  });
});
