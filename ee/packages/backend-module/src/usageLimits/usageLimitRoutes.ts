import { createHash, timingSafeEqual } from "node:crypto";

import { Router, type RequestHandler } from "express";
import { z } from "zod";

import type { ApplicationRouteMount, UsageLimitDatabasePort } from "../radiosoModuleTypes.js";
import { HttpError } from "../shared/httpError.js";
import { createRateLimitMiddleware } from "../shared/rateLimit.js";
import { requireAccountSession } from "../shared/requireAccountSession.js";
import { EnterpriseOrganizationCreationGuard } from "../orgCreation/organizationCreationGuard.js";
import { EnterpriseUsageLimitService } from "./usageLimitService.js";
import { normalizePeriodStart } from "./period.js";

type RouteDependencies = Parameters<ApplicationRouteMount["createRouter"]>[0];

// Well above what operator scripts send, and it bounds guessing at the bearer token.
const ADMIN_RATE_LIMIT_PER_MINUTE = 120;

const profileKeySchema = z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]$/);
const accountIdSchema = z.string().uuid();
const userIdSchema = z.string().uuid();
const nullableLimitSchema = z.number().int().min(0).nullable();
const nullableByteLimitSchema = z
  .union([z.number().int().min(0), z.null()])
  .optional();

const profileBodySchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  monthlyAnswerLimit: nullableLimitSchema,
  storedDocumentLimit: nullableLimitSchema,
  storedIndexedByteLimit: nullableByteLimitSchema,
  monthlyIndexedByteLimit: nullableByteLimitSchema,
  monthlyConversationLimit: nullableLimitSchema.optional(),
  repliesPerConversation: z.number().int().min(1).max(1000).optional(),
  publicChatMessagesPerMinute: z.number().int().min(1).max(1_000_000).nullable().optional(),
});

const creditsBodySchema = z.object({
  conversations: z.number().int().min(1).max(100000),
  reference: z.string().trim().min(1).max(200),
});

const voiceSecondsBodySchema = z.object({
  seconds: z.number().int().min(1).max(6_000_000),
  reference: z.string().trim().min(1).max(200),
  source: z.enum(["staff", "refund"]).default("staff"),
});

const assignmentBodySchema = z.object({
  profileKey: profileKeySchema.nullable(),
});

const orgCreationOverrideBodySchema = z.object({
  monthlyLimit: nullableLimitSchema,
});

const usageQuerySchema = z.object({
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
});

const parseRequest = <T>(schema: z.ZodType<T>, value: unknown, message: string): T => {
  const parsed = schema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }

  throw new HttpError(400, "bad_request", message, parsed.error.flatten());
};

const sha256 = (value: string): Buffer => createHash("sha256").update(value).digest();

// Hashing first gives timingSafeEqual the equal lengths it requires and hides the token's length.
const tokensMatch = (presented: string, expected: string): boolean =>
  timingSafeEqual(sha256(presented), sha256(expected));

const requireAdminToken = (
  inventory?: Pick<RouteDependencies["apiPrincipalRouteInventory"], "markAuthenticator">,
): RequestHandler => {
  const handler: RequestHandler = (req, res, next) => {
    const expectedToken = process.env.EE_USAGE_ADMIN_TOKEN;
    if (!expectedToken) {
      res.status(503).json({
        error: {
          code: "service_unavailable",
          message: "EE usage limit admin API is not configured.",
          details: { missingEnv: "EE_USAGE_ADMIN_TOKEN" },
        },
      });
      return;
    }

    const authorization = req.header("authorization");
    const bearerToken = authorization?.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length).trim()
      : null;
    if (bearerToken === null || !tokensMatch(bearerToken, expectedToken)) {
      res.status(401).json({
        error: {
          code: "unauthorized",
          message: "Unauthorized",
        },
      });
      return;
    }

    next();
  };
  return inventory?.markAuthenticator(handler, "session_only") ?? handler;
};

const isRouteDependencies = (
  input: RouteDependencies | UsageLimitDatabasePort,
): input is RouteDependencies =>
  "connectorDb" in input && "authService" in input && "accountAccessService" in input;

export const createUsageLimitRoutes = (input: RouteDependencies | UsageLimitDatabasePort): Router => {
  const router = Router();
  const database = isRouteDependencies(input) ? input.connectorDb : input;
  const service = new EnterpriseUsageLimitService(database);
  const organizationCreationGuard = new EnterpriseOrganizationCreationGuard(database);
  const auditService = isRouteDependencies(input) ? input.auditService : undefined;

  if (isRouteDependencies(input)) {
    router.get("/me", requireAccountSession(input), async (req, res, next) => {
      try {
        const query = parseRequest(usageQuerySchema, req.query, "Invalid usage query");
        const { accountId } = res.locals as { accountId: string };
        const usage = await service.getAccountUsage(accountId, normalizePeriodStart(query.period));
        res.status(200).json(usage);
      } catch (error) {
        next(error);
      }
    });
  }

  if (isRouteDependencies(input)) {
    router.use(createRateLimitMiddleware({
      service: input.abuseControlService,
      auditService: input.auditService,
      scope: "ee.usage_limits.admin",
      limit: ADMIN_RATE_LIMIT_PER_MINUTE,
      windowMs: 60_000,
      resolveSubjectKey: (req, res) => `source:${input.requestSource.digest(req, res)}`,
    }));
  }

  router.use(requireAdminToken(isRouteDependencies(input) ? input.apiPrincipalRouteInventory : undefined));

  router.get("/profiles", async (_req, res, next) => {
    try {
      res.status(200).json({ profiles: await service.listProfiles() });
    } catch (error) {
      next(error);
    }
  });

  router.put("/profiles/:profileKey", async (req, res, next) => {
    try {
      const profileKey = parseRequest(profileKeySchema, req.params.profileKey, "Invalid profile key");
      const body = parseRequest(profileBodySchema, req.body, "Invalid profile payload");
      // The service treats a key's mere presence on this object as "the caller named this
      // field" (omitted = preserve, explicit null = clear). A key set to `undefined` still
      // counts as present in JS, so each optional field is spread in only when the request
      // body actually carried it — never assigned unconditionally with a `?? null` fallback.
      const profile = await service.upsertProfile({
        key: profileKey,
        displayName: body.displayName,
        monthlyAnswerLimit: body.monthlyAnswerLimit,
        storedDocumentLimit: body.storedDocumentLimit,
        ...(Object.prototype.hasOwnProperty.call(body, "storedIndexedByteLimit")
          ? { storedIndexedByteLimit: body.storedIndexedByteLimit ?? null }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(body, "monthlyIndexedByteLimit")
          ? { monthlyIndexedByteLimit: body.monthlyIndexedByteLimit ?? null }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(body, "monthlyConversationLimit")
          ? { monthlyConversationLimit: body.monthlyConversationLimit }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(body, "repliesPerConversation")
          ? { repliesPerConversation: body.repliesPerConversation }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(body, "publicChatMessagesPerMinute")
          ? { publicChatMessagesPerMinute: body.publicChatMessagesPerMinute ?? null }
          : {}),
      });
      res.status(200).json({ profile });
    } catch (error) {
      next(error);
    }
  });

  router.put("/accounts/:accountId", async (req, res, next) => {
    try {
      const accountId = parseRequest(accountIdSchema, req.params.accountId, "Invalid account id");
      const body = parseRequest(assignmentBodySchema, req.body, "Invalid assignment payload");
      const usage = await service.assignProfile(accountId, body.profileKey);
      res.status(200).json(usage);
    } catch (error) {
      next(error);
    }
  });

  // Prepaid top-up. The Stripe webhook and the operator console both land here.
  // `reference` (a Stripe event id or any caller-unique string) makes the grant
  // idempotent: replaying the same reference returns `applied: false` instead
  // of crediting the account twice.
  router.post("/accounts/:accountId/credits", async (req, res, next) => {
    try {
      const accountId = parseRequest(accountIdSchema, req.params.accountId, "Invalid account id");
      const body = parseRequest(creditsBodySchema, req.body, "Invalid credits payload");
      const result = await service.addCredits({
        accountId,
        conversations: body.conversations,
        reference: body.reference,
      });
      await auditService?.record({
        accountId,
        workspaceId: null,
        eventType: "usage_limits.credits_added",
        eventStatus: "success",
        metadata: {
          conversations: body.conversations,
          reference: body.reference,
          applied: result.applied,
          credits: result.credits,
        },
      });
      const usage = await service.getAccountUsage(accountId);
      res.status(200).json({ ...result, usage });
    } catch (error) {
      next(error);
    }
  });

  // Voice minutes on Radioso's voice account, in seconds, granted by staff: a goodwill grant or
  // a refund. Idempotent on `reference`, like the credits route above.
  router.post("/accounts/:accountId/voice-seconds", async (req, res, next) => {
    try {
      const accountId = parseRequest(accountIdSchema, req.params.accountId, "Invalid account id");
      const body = parseRequest(voiceSecondsBodySchema, req.body, "Invalid voice seconds payload");
      const result = await service.addVoiceSeconds({ accountId, ...body });
      await auditService?.record({
        accountId,
        workspaceId: null,
        eventType: "usage_limits.voice_seconds_added",
        eventStatus: "success",
        metadata: { seconds: body.seconds, source: body.source, reference: body.reference, ...result },
      });
      const usage = await service.getAccountUsage(accountId);
      res.status(200).json({ ...result, usage });
    } catch (error) {
      next(error);
    }
  });

  router.get("/accounts/:accountId/usage", async (req, res, next) => {
    try {
      const accountId = parseRequest(accountIdSchema, req.params.accountId, "Invalid account id");
      const query = parseRequest(usageQuerySchema, req.query, "Invalid usage query");
      const usage = await service.getAccountUsage(accountId, normalizePeriodStart(query.period));
      res.status(200).json(usage);
    } catch (error) {
      next(error);
    }
  });

  router.get("/org-creation/users/:userId", async (req, res, next) => {
    try {
      const userId = parseRequest(userIdSchema, req.params.userId, "Invalid user id");
      res.status(200).json({ override: await organizationCreationGuard.getOverride(userId) });
    } catch (error) {
      next(error);
    }
  });

  router.put("/org-creation/users/:userId", async (req, res, next) => {
    try {
      const userId = parseRequest(userIdSchema, req.params.userId, "Invalid user id");
      const body = parseRequest(orgCreationOverrideBodySchema, req.body, "Invalid organization creation override payload");
      const override = await organizationCreationGuard.upsertOverride({
        userId,
        monthlyLimit: body.monthlyLimit,
      });
      res.status(200).json({ override });
    } catch (error) {
      next(error);
    }
  });

  router.delete("/org-creation/users/:userId", async (req, res, next) => {
    try {
      const userId = parseRequest(userIdSchema, req.params.userId, "Invalid user id");
      await organizationCreationGuard.deleteOverride(userId);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
};
