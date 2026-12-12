import { Router, type NextFunction, type Response } from "express";

import { badRequest, notFound } from "../../shared/domain/errors.js";
import {
  requireDashboardWorkspaceSession,
  type DashboardWorkspaceSessionDependencies,
} from "../../app/http/middleware/requireDashboardWorkspaceSession.js";
import { requireWorkspacePermission } from "../../app/http/middleware/requirePermission.js";
import {
  audiencePulseEvidenceAnchorRequestSchema,
  audiencePulseRoutineParamsSchema,
  audiencePulseRoutineStoppedRunsQuerySchema,
  audiencePulseTopicDraftRequestSchema,
  audiencePulseTopicParamsSchema,
  audiencePulseTopicQuestionsParamsSchema,
  audiencePulseTopicQuestionsQuerySchema,
  type AudiencePulsePort,
  type AudiencePulseTopicDraftLink,
} from "./contracts.js";

interface SessionLocals {
  accountId: string;
  userId: string;
  workspaceId: string;
}

/** Writes are idempotent: a repeated call that changes nothing still succeeds. */
const answerTopicWrite = (result: AudiencePulseTopicDraftLink, res: Response, next: NextFunction): void => {
  if (result === "topic_not_found") {
    next(notFound("Audience Pulse topic was not found"));
    return;
  }
  if (result === "document_not_found") {
    next(notFound("Document was not found"));
    return;
  }
  res.status(204).end();
};

export type AudiencePulseRouteDependencies = DashboardWorkspaceSessionDependencies;

export const createAudiencePulseRoutes = (
  dependencies: AudiencePulseRouteDependencies,
  service: AudiencePulsePort,
): Router => {
  const router = Router();
  const dashboardSession = requireDashboardWorkspaceSession(dependencies);
  const qualityRead = requireWorkspacePermission(dependencies, "workspace.quality.read");
  const historyRead = requireWorkspacePermission(dependencies, "workspace.history.read");
  const qualityManage = requireWorkspacePermission(dependencies, "workspace.quality.manage");
  const documentsManage = requireWorkspacePermission(dependencies, "workspace.documents.manage");

  // "Not for us": takes a topic out of the content queue; no count changes.
  for (const [method, action] of [["put", "dismissTopic"], ["delete", "restoreTopic"]] as const) {
    router[method]("/topics/:topicId/dismissal", dashboardSession, qualityManage, async (req, res, next) => {
      try {
        const params = audiencePulseTopicParamsSchema.safeParse(req.params);
        if (!params.success) {
          next(badRequest("Invalid Audience Pulse topic", params.error.flatten()));
          return;
        }
        const { accountId, userId, workspaceId } = res.locals as SessionLocals;
        answerTopicWrite(await service[action]({ accountId, userId, workspaceId, ...params.data }), res, next);
      } catch (error) {
        next(error);
      }
    });
  }

  // Writing Pulse state needs the Pulse permission; naming a document needs the documents one.
  router.post("/topics/:topicId/drafts", dashboardSession, qualityManage, documentsManage, async (req, res, next) => {
    try {
      const params = audiencePulseTopicParamsSchema.safeParse(req.params);
      const body = audiencePulseTopicDraftRequestSchema.safeParse(req.body ?? {});
      if (!params.success || !body.success) {
        next(badRequest("Invalid Audience Pulse draft link", (params.error ?? body.error)?.flatten()));
        return;
      }
      const { accountId, userId, workspaceId } = res.locals as SessionLocals;
      answerTopicWrite(
        await service.linkTopicDraft({ accountId, userId, workspaceId, ...params.data, ...body.data }),
        res,
        next,
      );
    } catch (error) {
      next(error);
    }
  });

  // Visitor question text, so the history permission rides beside the report's own.
  router.get("/topics/:topicId/questions", dashboardSession, qualityRead, historyRead, async (req, res, next) => {
    try {
      const params = audiencePulseTopicQuestionsParamsSchema.safeParse(req.params);
      const query = audiencePulseTopicQuestionsQuerySchema.safeParse(req.query);
      if (!params.success || !query.success) {
        next(badRequest("Invalid Audience Pulse topic question page", (params.error ?? query.error)?.flatten()));
        return;
      }
      const { accountId, userId, workspaceId } = res.locals as SessionLocals;
      const result = await service.listTopicQuestions({ accountId, userId, workspaceId, ...params.data, ...query.data });
      if (result.kind === "report_changed") {
        res.status(409).json({
          error: { code: "AUDIENCE_PULSE_REPORT_CHANGED", message: "The saved Audience Pulse report has changed" },
        });
        return;
      }
      if (result.kind === "topic_not_in_report") {
        res.status(404).json({
          error: { code: "AUDIENCE_PULSE_TOPIC_NOT_IN_REPORT", message: "The saved Audience Pulse report has no such topic" },
        });
        return;
      }
      if (result.kind === "report_predates_question_lists") {
        res.status(409).json({
          error: {
            code: "AUDIENCE_PULSE_REPORT_PREDATES_QUESTION_LISTS",
            message: "Refresh Audience Pulse to list every question in a topic",
          },
        });
        return;
      }
      res.status(200).json(result.page);
    } catch (error) {
      next(error);
    }
  });

  // The conversations a routine's runs stopped in, so the history permission rides beside the report's own.
  router.get("/routines/:routineId/stopped-runs", dashboardSession, qualityRead, historyRead, async (req, res, next) => {
    try {
      const params = audiencePulseRoutineParamsSchema.safeParse(req.params);
      const query = audiencePulseRoutineStoppedRunsQuerySchema.safeParse(req.query);
      if (!params.success || !query.success) {
        next(badRequest("Invalid Audience Pulse routine stopped-run page", (params.error ?? query.error)?.flatten()));
        return;
      }
      const { accountId, userId, workspaceId } = res.locals as SessionLocals;
      const result = await service.listRoutineStoppedRuns({ accountId, userId, workspaceId, ...params.data, ...query.data });
      if (result.kind === "report_changed") {
        res.status(409).json({
          error: { code: "AUDIENCE_PULSE_REPORT_CHANGED", message: "The saved Audience Pulse report has changed" },
        });
        return;
      }
      if (result.kind === "routine_not_in_report") {
        res.status(404).json({
          error: { code: "AUDIENCE_PULSE_ROUTINE_NOT_IN_REPORT", message: "The saved Audience Pulse report lists no such routine" },
        });
        return;
      }
      res.status(200).json(result.page);
    } catch (error) {
      next(error);
    }
  });

  router.get("/", dashboardSession, qualityRead, async (_req, res, next) => {
    try {
      const { accountId, userId, workspaceId } = res.locals as {
        accountId: string;
        userId: string;
        workspaceId: string;
      };
      res.status(200).json(await service.read({ accountId, userId, workspaceId }));
    } catch (error) {
      next(error);
    }
  });

  router.get("/refresh-status", dashboardSession, qualityRead, async (_req, res, next) => {
    try {
      const { accountId, userId, workspaceId } = res.locals as {
        accountId: string;
        userId: string;
        workspaceId: string;
      };
      res.status(200).json(await service.refreshStatus({ accountId, userId, workspaceId }));
    } catch (error) {
      next(error);
    }
  });

  router.post("/evidence-anchor", dashboardSession, historyRead, async (req, res, next) => {
    try {
      const body = audiencePulseEvidenceAnchorRequestSchema.safeParse(req.body ?? {});
      if (!body.success) {
        next(badRequest("Invalid Audience Pulse evidence anchor", body.error.flatten()));
        return;
      }
      const { accountId, userId, workspaceId } = res.locals as {
        accountId: string;
        userId: string;
        workspaceId: string;
      };
      const anchor = await service.readEvidenceAnchor({
        accountId,
        userId,
        workspaceId,
        ...body.data,
      });
      if (!anchor) {
        next(notFound("Audience Pulse evidence source was not found"));
        return;
      }
      res.status(200).json(anchor);
    } catch (error) {
      next(error);
    }
  });

  router.post("/", dashboardSession, qualityRead, async (req, res, next) => {
    const controller = new AbortController();
    const abort = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.once("aborted", abort);
    res.once("close", abort);
    try {
      const { accountId, userId, workspaceId } = res.locals as {
        accountId: string;
        userId: string;
        workspaceId: string;
      };
      const result = await service.refresh({ accountId, userId, workspaceId, signal: controller.signal });
      if (result.kind === "busy") {
        res.status(409).json({
          error: {
            code: "AUDIENCE_PULSE_REFRESH_IN_PROGRESS",
            message: "Audience Pulse refresh is already in progress",
          },
        });
        return;
      }
      if (result.kind === "usage_limited") {
        res.status(429).json({
          error: {
            code: "AUDIENCE_PULSE_USAGE_LIMITED",
            message: "Audience Pulse refresh capacity is currently exhausted",
          },
        });
        return;
      }
      res.status(200).json(result);
    } catch (error) {
      next(error);
    } finally {
      req.off("aborted", abort);
      res.off("close", abort);
    }
  });

  return router;
};
