import { Router, type Response } from "express";

import { badRequest, notFound } from "../../shared/domain/errors.js";
import {
  requireDashboardWorkspaceSession,
  type DashboardWorkspaceSessionDependencies,
} from "../../app/http/middleware/requireDashboardWorkspaceSession.js";
import { requireWorkspacePermission } from "../../app/http/middleware/requirePermission.js";
import {
  audiencePulseShareCreateRequestSchema,
  audiencePulseShareParamsSchema,
  type AudiencePulseShareOperatorPort,
  type AudiencePulseShareRecord,
  type AudiencePulseShareSummary,
} from "./contracts/share.js";

interface SessionLocals {
  accountId: string;
  userId: string;
  workspaceId: string;
}

export type AudiencePulseShareRouteDependencies = DashboardWorkspaceSessionDependencies;

const presentShare = (share: AudiencePulseShareRecord): AudiencePulseShareSummary => ({
  id: share.id,
  tokenHint: share.tokenHint,
  createdAt: share.createdAt.toISOString(),
  expiresAt: share.expiresAt.toISOString(),
  viewCount: share.viewCount,
  lastViewedAt: share.lastViewedAt?.toISOString() ?? null,
  reportPeriod: share.reportPeriod,
  reportGeneratedAt: share.reportGeneratedAt.toISOString(),
  summaryIncluded: share.summaryIncluded,
});

const sendError = (res: Response, status: number, code: string, message: string): void => {
  res.status(status).json({ error: { code, message } });
};

/** Operator routes for Audience Pulse share links. The secret leaves only in the create response. */
export const createAudiencePulseShareRoutes = (
  dependencies: AudiencePulseShareRouteDependencies,
  service: AudiencePulseShareOperatorPort,
): Router => {
  const router = Router();
  const dashboardSession = requireDashboardWorkspaceSession(dependencies);
  const qualityRead = requireWorkspacePermission(dependencies, "workspace.quality.read");
  const qualityManage = requireWorkspacePermission(dependencies, "workspace.quality.manage");

  router.post("/", dashboardSession, qualityManage, async (req, res, next) => {
    const controller = new AbortController();
    const abort = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.once("close", abort);
    try {
      const body = audiencePulseShareCreateRequestSchema.safeParse(req.body ?? {});
      if (!body.success) {
        next(badRequest("Invalid Audience Pulse share request", body.error.flatten()));
        return;
      }
      const { accountId, userId, workspaceId } = res.locals as SessionLocals;
      const result = await service.create({
        accountId,
        userId,
        workspaceId,
        expiresInDays: body.data.expiresInDays,
        signal: controller.signal,
      });
      switch (result.kind) {
        case "created":
          res.status(201).json({ token: result.token, share: presentShare(result.share) });
          return;
        case "not_generated":
          sendError(res, 404, "AUDIENCE_PULSE_NOT_GENERATED", "There is no saved Audience Pulse report to share");
          return;
        case "limit_reached":
          sendError(res, 409, "AUDIENCE_PULSE_SHARE_LIMIT_REACHED", "This workspace has the most live share links; revoke one first");
          return;
        case "report_outdated":
          sendError(res, 409, "AUDIENCE_PULSE_SHARE_REPORT_OUTDATED", "The saved report predates sharing; refresh it first");
          return;
      }
    } catch (error) {
      next(error);
    } finally {
      res.off("close", abort);
    }
  });

  router.get("/", dashboardSession, qualityRead, async (_req, res, next) => {
    try {
      const { workspaceId } = res.locals as SessionLocals;
      const shares = await service.list({ workspaceId });
      res.status(200).json({ shares: shares.map(presentShare) });
    } catch (error) {
      next(error);
    }
  });

  router.delete("/:shareId", dashboardSession, qualityManage, async (req, res, next) => {
    try {
      const params = audiencePulseShareParamsSchema.safeParse(req.params);
      if (!params.success) {
        next(badRequest("Invalid Audience Pulse share", params.error.flatten()));
        return;
      }
      const { accountId, userId, workspaceId } = res.locals as SessionLocals;
      const result = await service.revoke({ accountId, userId, workspaceId, shareId: params.data.shareId });
      if (result === "not_found") {
        next(notFound("Audience Pulse share was not found"));
        return;
      }
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
};
