import { Router, type RequestHandler } from "express";

import { notFound } from "../../../shared/domain/errors.js";
import {
  AUDIENCE_PULSE_SHARE_TOKEN_PATTERN,
  type AudiencePulseSharePublicPort,
} from "../../../modules/audiencePulse/contracts/share.js";
import type { AppDependencies } from "../../server/types.js";
import { createPreAuthSourceRateLimiter } from "../middleware/preAuthSourceRateLimiter.js";
import { sendAssistantLogo } from "../shared/assistantIdentity.js";

const PUBLIC_AUDIENCE_PULSE_SHARE_READ_RATE_LIMIT = { limit: 120, windowMs: 60_000 } as const;

type PublicAudiencePulseShareRouteDependencies = Pick<
  AppDependencies,
  "abuseControlService" | "agentRepository" | "documentStorage"
>;

/** A shared link is a capability: it must not be indexed, cached by a shared cache, or leaked in a Referer. */
const privateSharedPage: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
};

/**
 * Unauthenticated reads of a shared Audience Pulse report. The token alone selects the share, and
 * a malformed, unknown, expired or revoked one answers the same 404, so a caller learns nothing
 * about which links ever existed. Each source's reads are budgeted before any lookup.
 */
export const createPublicAudiencePulseShareRoutes = (
  dependencies: PublicAudiencePulseShareRouteDependencies,
  shares: AudiencePulseSharePublicPort,
): Router => {
  const router = Router();
  router.use(privateSharedPage);
  router.use(createPreAuthSourceRateLimiter({
    service: dependencies.abuseControlService,
    scope: "public.audience_pulse_share.read",
    ...PUBLIC_AUDIENCE_PULSE_SHARE_READ_RATE_LIMIT,
  }));

  const tokenOf = (value: unknown): string | null =>
    typeof value === "string" && AUDIENCE_PULSE_SHARE_TOKEN_PATTERN.test(value) ? value : null;

  router.get("/:token", async (req, res, next) => {
    try {
      const token = tokenOf(req.params.token);
      // Only a real reader counts as a view: the page's preview image asks with `preview=true`.
      const found = token ? await shares.read({ token, countView: req.query.preview !== "true" }) : null;
      if (!found) {
        next(notFound("Not found"));
        return;
      }
      res.status(200).json({
        sharedAt: found.sharedAt.toISOString(),
        expiresAt: found.expiresAt.toISOString(),
        report: found.report,
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:token/logo", async (req, res, next) => {
    try {
      const token = tokenOf(req.params.token);
      const owner = token ? await shares.readLogoOwner({ token }) : null;
      const agent = owner
        ? await dependencies.agentRepository.findByIdAndWorkspaceId(owner.agentId, owner.workspaceId)
        : null;
      if (!agent?.logo) {
        next(notFound("Not found"));
        return;
      }
      await sendAssistantLogo({
        res,
        logo: agent.logo,
        documentStorage: dependencies.documentStorage,
        cacheControl: "private, max-age=300",
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
};
