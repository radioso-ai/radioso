import { Router, type Router as ExpressRouter } from "express";
import { z } from "zod";

import { PLAN_CATALOG, findPlan } from "@radioso/plan-catalog";

import type { ApplicationRouteMount } from "../radiosoModuleTypes.js";
import { HttpError } from "../shared/httpError.js";
import { requireAccountSession } from "../shared/requireAccountSession.js";
import { createEeKysely } from "../db/eeSchema.js";
import { EnterpriseUsageLimitService } from "../usageLimits/usageLimitService.js";
import { currentPeriodStart } from "../usageLimits/period.js";
import type { BillingCustomerRepository, BillingCustomerRow } from "./billingCustomerRepository.js";
import { PostgresBillingCustomerRepository } from "./billingCustomerRepository.js";
import type { AutoTopUpRepository, AutoTopUpSettingsRow } from "./autoTopUpRepository.js";
import { PostgresAutoTopUpRepository } from "./autoTopUpRepository.js";
import { isAutoTopUpAvailable, isTopUpEligible, lookupKeyFor, upgradePlanIdFor } from "./planPricing.js";
import { topUpPackCheckoutKind, topUpPackLookupKey, type TopUpPackKind, type TopUpPackSales } from "./topUpPacks.js";
import { handleBillingWebhookEvent } from "./billingWebhookHandler.js";
import { StripeSignatureVerificationError, type StripeGateway } from "./stripeGateway.js";

export interface BillingConfig {
  configured: boolean;
  secretKey: string | null;
  webhookSecret: string | null;
  metadataKey: string;
}

type RouteDependencies = Parameters<ApplicationRouteMount["createRouter"]>[0];

// A route mount standing alone in a test gets no logger, so each method is
// optional at the call site; the shape itself is the host's, declared once.
type BillingLogger = Partial<NonNullable<RouteDependencies["logger"]>>;

const resolveLogger = (dependencies: RouteDependencies): BillingLogger => dependencies.logger ?? {};

// Every catalog plan id, not just self-serve ones: a request naming a real but non-self-serve
// plan (the free plan, or a future hand-sold tier) must reach the handler's 409 check below
// rather than being rejected as 400 malformed input.
const catalogPlanIds = PLAN_CATALOG.plans.map((plan) => plan.id) as [string, ...string[]];

/** Relative to the dashboard origin. `//host/path` is protocol-relative -- an open redirect --
 *  so a leading double slash is rejected even though it "starts with /". */
const isValidReturnPath = (value: string): boolean => value.startsWith("/") && !value.startsWith("//");

const returnPathSchema = z.string().trim().min(1).max(500).refine(isValidReturnPath, {
  message: "returnPath must be a relative path starting with a single /",
});

const checkoutSubscriptionBodySchema = z.object({
  plan: z.enum(catalogPlanIds),
  interval: z.enum(["month", "year"]),
  returnPath: returnPathSchema,
});

/** `pack: true` buys the conversation top-up pack; `"voice_minutes"` a voice-minute pack. */
const checkoutPackBodySchema = z.object({
  pack: z.union([z.literal(true), z.literal("voice_minutes")]),
  returnPath: returnPathSchema,
});

const checkoutBodySchema = z.union([checkoutSubscriptionBodySchema, checkoutPackBodySchema]);

const portalBodySchema = z.object({
  returnPath: returnPathSchema,
});

const autoTopUpBodySchema = z.object({
  pack: z.enum(["conversations", "voice_minutes"]).default("conversations"),
  enabled: z.boolean(),
  maxPacksPerMonth: z.number().int().min(1).max(PLAN_CATALOG.autoTopUp.maxPacksPerMonthLimit),
});

const parseRequest = <T>(schema: z.ZodType<T>, value: unknown, message: string): T => {
  const parsed = schema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  throw new HttpError(400, "bad_request", message, parsed.error.flatten());
};

const requireConfigured = (config: BillingConfig): void => {
  if (!config.configured) {
    throw new HttpError(503, "billing_not_configured", "Billing is not configured.");
  }
};

const buildReturnUrl = (appBaseUrl: string, returnPath: string, query: string): string =>
  `${appBaseUrl}${returnPath}${returnPath.includes("?") ? "&" : "?"}billing=${query}`;

interface BillingRouteOverrides {
  gateway?: StripeGateway;
  repository?: BillingCustomerRepository;
  autoTopUpRepositories?: Partial<Record<TopUpPackKind, AutoTopUpRepository>>;
  usageService?: Pick<
    EnterpriseUsageLimitService,
    "getAccountUsage" | "assignProfile" | "addCredits" | "addVoiceSeconds" | "reverseCreditGrant" | "reverseVoiceGrant"
  >;
}

/** The `autoTopUp` block on `GET /me`, also returned by `PUT /auto-top-up` so a caller sees the
 *  effect of its own write without a second round trip. */
const buildAutoTopUpSummary = async (
  autoTopUpRepository: AutoTopUpRepository,
  input: { accountId: string; available: boolean },
): Promise<{
  available: boolean;
  enabled: boolean;
  maxPacksPerMonth: number;
  maxPacksPerMonthLimit: number;
  packsThisPeriod: number;
  disabledReason: AutoTopUpSettingsRow["disabledReason"];
  disabledAt: string | null;
}> => {
  const [settings, packsThisPeriod] = await Promise.all([
    autoTopUpRepository.getSettings(input.accountId),
    autoTopUpRepository.countForPeriod(input.accountId, currentPeriodStart()),
  ]);
  return {
    available: input.available,
    enabled: settings?.enabled ?? false,
    maxPacksPerMonth: settings?.maxPacksPerMonth ?? PLAN_CATALOG.autoTopUp.defaultMaxPacksPerMonth,
    maxPacksPerMonthLimit: PLAN_CATALOG.autoTopUp.maxPacksPerMonthLimit,
    packsThisPeriod,
    disabledReason: settings?.disabledReason ?? null,
    disabledAt: settings?.disabledAt ? settings.disabledAt.toISOString() : null,
  };
};

const ensureCustomer = async (
  gateway: StripeGateway,
  repository: BillingCustomerRepository,
  input: { accountId: string; userEmail: string | null },
): Promise<BillingCustomerRow> => {
  const existing = await repository.findByAccount(input.accountId);
  if (existing) {
    return input.userEmail
      ? repository.upsertCustomer({
          accountId: input.accountId,
          stripeCustomerId: existing.stripeCustomerId,
          billingEmail: input.userEmail,
        })
      : existing;
  }
  const customer = await gateway.createCustomer({ email: input.userEmail ?? "", accountId: input.accountId });
  return repository.upsertCustomer({
    accountId: input.accountId,
    stripeCustomerId: customer.id,
    status: "none",
    billingEmail: input.userEmail,
  });
};

/**
 * `sales` says which packs this stack sells (no voice-minute pack where it runs no voice call on
 * Radioso's account), for the `/me` summary, auto top-up and checkout alike.
 */
export const createBillingRoutes = (
  dependencies: RouteDependencies,
  config: BillingConfig,
  sales: Pick<TopUpPackSales, "sells">,
  overrides: BillingRouteOverrides = {},
): ExpressRouter => {
  const router = Router();
  const logger = resolveLogger(dependencies);
  const appBaseUrl = (dependencies.env.APP_BASE_URL ?? "").replace(/\/+$/, "");

  if (!config.configured) {
    logger.warn?.({}, "EE billing is not configured (STRIPE_SECRET_KEY / STRIPE_WEBHOOK_SECRET missing); checkout, portal, and webhook routes will return 503.");
  }

  const repository =
    overrides.repository ?? new PostgresBillingCustomerRepository(createEeKysely(dependencies.connectorDb.pool));
  const autoTopUpRepositories: Record<TopUpPackKind, AutoTopUpRepository> = {
    conversations:
      overrides.autoTopUpRepositories?.conversations ??
      new PostgresAutoTopUpRepository(createEeKysely(dependencies.connectorDb.pool), "conversations"),
    voice_minutes:
      overrides.autoTopUpRepositories?.voice_minutes ??
      new PostgresAutoTopUpRepository(createEeKysely(dependencies.connectorDb.pool), "voice_minutes"),
  };
  const usageService = overrides.usageService ?? new EnterpriseUsageLimitService(dependencies.connectorDb);
  const gateway = overrides.gateway ?? null;

  /** Auto top-up for a pack: this stack sells the pack, and the plan and subscription allow it. */
  const autoTopUpAvailable = (
    subscription: Omit<Parameters<typeof isAutoTopUpAvailable>[0], "pack">,
    pack: TopUpPackKind,
  ): boolean => sales.sells(subscription.planId, pack) && isAutoTopUpAvailable({ ...subscription, pack });

  const requireGateway = (): StripeGateway => {
    requireConfigured(config);
    if (!gateway) {
      throw new HttpError(503, "billing_not_configured", "Billing is not configured.");
    }
    return gateway;
  };

  router.get("/me", requireAccountSession(dependencies), async (_req, res, next) => {
    try {
      const { accountId } = res.locals as { accountId: string };
      if (!config.configured) {
        res.status(200).json({ configured: false });
        return;
      }

      const usage = await usageService.getAccountUsage(accountId);
      const planId = usage.profile?.key ?? PLAN_CATALOG.defaultPlanId;
      const plan = findPlan(planId) ?? findPlan(PLAN_CATALOG.defaultPlanId)!;
      const row = await repository.findByAccount(accountId);
      const subscription = { planId, subscriptionStatus: row?.status ?? "none", hasSubscription: Boolean(row?.stripeSubscriptionId) };
      const autoTopUp = await buildAutoTopUpSummary(autoTopUpRepositories.conversations, {
        accountId,
        available: autoTopUpAvailable(subscription, "conversations"),
      });
      const voiceAutoTopUp = await buildAutoTopUpSummary(autoTopUpRepositories.voice_minutes, {
        accountId,
        available: autoTopUpAvailable(subscription, "voice_minutes"),
      });

      res.status(200).json({
        configured: true,
        planId: plan.id,
        planName: plan.name,
        status: row?.status ?? "none",
        hasCustomer: Boolean(row),
        interval: row?.interval ?? null,
        currentPeriodEnd: row?.currentPeriodEnd ? row.currentPeriodEnd.toISOString() : null,
        upgradePlanId: upgradePlanIdFor(plan.id),
        // Resolved against the account's real (possibly catalog-unknown) plan id, not the
        // display fallback above — a legacy or hand-assigned profile must read ineligible rather
        // than inheriting the free plan's display fallback.
        topUpAvailable: isTopUpEligible(planId),
        autoTopUp,
        // Voice minutes on Radioso's voice account: whether they are on sale to this plan here, and
        // their own auto top-up. The balance itself is on the usage summary (`monthlyVoice.balanceSeconds`).
        voiceMinutes: { available: sales.sells(planId, "voice_minutes"), autoTopUp: voiceAutoTopUp },
      });
    } catch (error) {
      next(error);
    }
  });

  router.put("/auto-top-up", requireAccountSession(dependencies), async (req, res, next) => {
    try {
      const body = parseRequest(autoTopUpBodySchema, req.body, "Invalid auto top-up payload");
      const { accountId, userId } = res.locals as { accountId: string; userId: string };

      const usage = await usageService.getAccountUsage(accountId);
      const planId = usage.profile?.key ?? PLAN_CATALOG.defaultPlanId;
      const row = await repository.findByAccount(accountId);
      const available = autoTopUpAvailable(
        { planId, subscriptionStatus: row?.status ?? "none", hasSubscription: Boolean(row?.stripeSubscriptionId) },
        body.pack,
      );
      // Turning it off always goes through, so an account left with it on after its plan or the
      // stack stopped selling the pack can still stop it.
      if (body.enabled && !available) {
        throw new HttpError(409, "auto_top_up_unavailable", "Auto top-up is not available for this account.");
      }

      const autoTopUpRepository = autoTopUpRepositories[body.pack];
      await autoTopUpRepository.upsertSettings({
        accountId,
        enabled: body.enabled,
        maxPacksPerMonth: body.maxPacksPerMonth,
        updatedByUserId: userId,
        // Enabling clears a prior payment-failure disable; disabling (an operator's own
        // opt-out) leaves any existing reason alone -- only the webhook sets it.
        ...(body.enabled ? { disabledReason: null, disabledAt: null } : {}),
      });
      await dependencies.auditService.record({
        accountId,
        workspaceId: null,
        eventType: "billing.auto_top_up_updated",
        eventStatus: "success",
        metadata: { pack: body.pack, enabled: body.enabled, maxPacksPerMonth: body.maxPacksPerMonth },
      });

      const autoTopUp = await buildAutoTopUpSummary(autoTopUpRepository, { accountId, available });
      res.status(200).json({ autoTopUp });
    } catch (error) {
      next(error);
    }
  });

  router.post("/checkout", requireAccountSession(dependencies), async (req, res, next) => {
    try {
      const activeGateway = requireGateway();
      const body = parseRequest(checkoutBodySchema, req.body, "Invalid checkout payload");
      const { accountId, userId } = res.locals as { accountId: string; userId: string };
      const user = await dependencies.userRepository.findById(userId);

      if ("pack" in body) {
        const pack: TopUpPackKind = body.pack === "voice_minutes" ? "voice_minutes" : "conversations";
        const usage = await usageService.getAccountUsage(accountId);
        const planId = usage.profile?.key ?? PLAN_CATALOG.defaultPlanId;
        if (!sales.sells(planId, pack)) {
          throw pack === "voice_minutes"
            ? new HttpError(409, "voice_minutes_unavailable", "Voice minutes are not on sale for this account.")
            : new HttpError(409, "top_up_unavailable", "Prepaid top-up packs are only available on a paid plan.");
        }

        const priceRef = await activeGateway.findPriceByLookupKey(topUpPackLookupKey(pack));
        if (!priceRef) {
          throw new HttpError(503, "billing_not_configured", "The pack's price is not configured in Stripe.");
        }
        const customer = await ensureCustomer(activeGateway, repository, {
          accountId,
          userEmail: user?.email ?? null,
        });
        const session = await activeGateway.createCheckoutSession({
          mode: "payment",
          customerId: customer.stripeCustomerId,
          clientReferenceId: accountId,
          lineItems: [{ price: priceRef.id, quantity: 1 }],
          // A pack takes no promotion code: a 100 % code would otherwise buy a pack for nothing.
          allowPromotionCodes: false,
          paymentMetadata: { accountId, kind: topUpPackCheckoutKind(pack) },
          successUrl: buildReturnUrl(appBaseUrl, body.returnPath, "success"),
          cancelUrl: buildReturnUrl(appBaseUrl, body.returnPath, "canceled"),
        });
        res.status(200).json({ url: session.url });
        return;
      }

      const plan = findPlan(body.plan);
      const lookupKey = lookupKeyFor(body.plan, body.interval);
      if (!plan?.stripe || !lookupKey) {
        throw new HttpError(409, "plan_not_self_serve", "This plan cannot be purchased through self-serve checkout.");
      }
      const existing = await repository.findByAccount(accountId);
      // Stripe's portal mutates the existing subscription with its configured
      // `always_invoice` proration. Checkout would create a second subscription.
      if (existing?.stripeSubscriptionId && (existing.status === "active" || existing.status === "past_due")) {
        const session = await activeGateway.createPortalSession({
          customerId: existing.stripeCustomerId,
          returnUrl: `${appBaseUrl}${body.returnPath}`,
        });
        res.status(200).json({ url: session.url, mode: "portal" });
        return;
      }
      const priceRef = await activeGateway.findPriceByLookupKey(lookupKey);
      if (!priceRef) {
        throw new HttpError(503, "billing_not_configured", "The plan price is not configured in Stripe.");
      }
      const customer = await ensureCustomer(activeGateway, repository, {
        accountId,
        userEmail: user?.email ?? null,
      });
      const session = await activeGateway.createCheckoutSession({
        mode: "subscription",
        customerId: customer.stripeCustomerId,
        clientReferenceId: accountId,
        lineItems: [{ price: priceRef.id, quantity: 1 }],
        allowPromotionCodes: true,
        subscriptionMetadata: { accountId },
        successUrl: buildReturnUrl(appBaseUrl, body.returnPath, "success"),
        cancelUrl: buildReturnUrl(appBaseUrl, body.returnPath, "canceled"),
      });
      res.status(200).json({ url: session.url });
    } catch (error) {
      next(error);
    }
  });

  router.post("/portal", requireAccountSession(dependencies), async (req, res, next) => {
    try {
      const activeGateway = requireGateway();
      const body = parseRequest(portalBodySchema, req.body, "Invalid portal payload");
      const { accountId } = res.locals as { accountId: string };

      const existing = await repository.findByAccount(accountId);
      if (!existing) {
        throw new HttpError(404, "no_billing_customer", "This account has no billing customer yet.");
      }

      const session = await activeGateway.createPortalSession({
        customerId: existing.stripeCustomerId,
        returnUrl: `${appBaseUrl}${body.returnPath}`,
      });
      res.status(200).json({ url: session.url });
    } catch (error) {
      next(error);
    }
  });

  router.post("/webhook", async (req, res, next) => {
    try {
      const activeGateway = requireGateway();
      const signature = req.header("stripe-signature");
      const rawBody = (req as typeof req & { rawBody?: Buffer }).rawBody;
      if (!signature || !rawBody) {
        logger.warn?.({ outcome: "invalid_signature" }, "billing webhook");
        throw new HttpError(400, "invalid_signature", "Missing Stripe-Signature header or request body.");
      }

      let event;
      try {
        event = await activeGateway.constructWebhookEvent(rawBody, signature);
      } catch (error) {
        if (error instanceof StripeSignatureVerificationError) {
          logger.warn?.({ outcome: "invalid_signature" }, "billing webhook");
          throw new HttpError(400, "invalid_signature", "Invalid Stripe webhook signature.");
        }
        throw error;
      }

      const result = await handleBillingWebhookEvent(event, {
        repository,
        usage: usageService,
        gateway: activeGateway,
        autoTopUps: autoTopUpRepositories,
        noticeMail: dependencies.noticeMail,
        accountAdministrators: dependencies.accountAdministrators,
        audit: dependencies.auditService,
        logger: {
          info: (entry, message) => logger.info?.(entry, message),
          warn: (entry, message) => logger.warn?.(entry, message),
        },
        appBaseUrl,
        metadataKey: config.metadataKey,
      });
      const subscriptionProductId = event.type === "checkout.session.completed" && "session" in event
        ? event.session.productId
        : event.type === "customer.subscription.updated" && "subscription" in event
          ? event.subscription.productId
          : null;
      const subscriptionProduct = result.outcome === "unmapped_price" && subscriptionProductId
        ? await activeGateway.getProduct(subscriptionProductId)
        : null;
      if (subscriptionProduct && Object.hasOwn(subscriptionProduct.metadata, config.metadataKey)) {
        // A revision without the new catalog entry must make Stripe retry after
        // rollout rather than acknowledge a price it cannot map.
        throw new HttpError(503, "billing_price_unmapped", "Subscription price is not mapped by this deployment.");
      }
      res.status(200).json({ received: true, outcome: result.outcome });
    } catch (error) {
      next(error);
    }
  });

  return router;
};
