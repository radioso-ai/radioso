import { Router, type Request, type RequestHandler, type Response } from "express";
import { z } from "zod";

import type { AppDependencies } from "../../server/types.js";
import { answerableSlotKeys, answerTextMaxLength, type AddSourceInput, type AnswerableSlotKey, type BriefAnswerInput } from "../../../modules/onboarding/public.js";
import { badRequest, forbidden } from "../../../shared/domain/errors.js";
import { requireWorkspacePermission } from "../middleware/requirePermission.js";
import { requireWorkspaceSession, type WorkspaceSessionDependencies } from "../middleware/requireWorkspaceSession.js";
import { validateBody } from "../middleware/validate.js";

type OnboardingRouteDependencies = WorkspaceSessionDependencies & Pick<AppDependencies, "onboardingService" | "abuseControlService">;

/** Pasted text is a document; above this it belongs in an uploaded file. */
const PASTED_TEXT_MAX_CHARS = 20_000;
const FILES_PER_REQUEST = 10;

/** The open brief syncs while something moves; one operator's tabs share this budget. */
const ONBOARDING_SYNC_RATE_LIMIT = { scope: "onboarding.sync", limit: 40, windowMs: 60_000, blockMs: 30_000 } as const;

export const startOnboardingBriefSchema = z.object({
  agentId: z.string().uuid().optional().describe("The agent to set up; the workspace's default agent when omitted."),
  operatorLanguage: z.string().trim().min(2).max(35).optional().describe("The BCP 47 tag of the language the operator writes in."),
}).strict();

export const addOnboardingSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("website"), url: z.string().trim().min(1).max(2048) }).strict(),
  z.object({ kind: z.literal("file"), documentIds: z.array(z.string().uuid()).min(1).max(FILES_PER_REQUEST) }).strict(),
  z.object({ kind: z.literal("text"), text: z.string().trim().min(1).max(PASTED_TEXT_MAX_CHARS), title: z.string().trim().min(1).max(200).optional() }).strict(),
  z.object({ kind: z.literal("tell_myself") }).strict(),
]);

/** An answer as long as its slot stores, the limit read from the slot's own schema. */
const answerSchema = <K extends AnswerableSlotKey>(slot: K) =>
  z.object({ slot: z.literal(slot), text: z.string().trim().min(1).max(answerTextMaxLength(slot)) }).strict();

export const recordOnboardingAnswerSchema = z.union([
  answerSchema("first_question"),
  answerSchema("procedure"),
  answerSchema("notes"),
  z.object({ slot: z.enum(answerableSlotKeys), skip: z.literal(true) }).strict(),
]);

export const syncOnboardingBriefSchema = z.object({}).strict();

const briefIdSchema = z.string().uuid();

const briefIdOf = (req: Request): string => {
  const parsed = briefIdSchema.safeParse(req.params.briefId);
  if (!parsed.success) throw badRequest("Invalid briefId");
  return parsed.data;
};

const localsOf = (res: Response) => res.locals as { workspaceId: string; userId?: string };

/** A brief is bound to the teammate who starts it, so only a signed-in teammate starts one. */
const operatorOf = (res: Response): string => {
  const { userId } = localsOf(res);
  if (!userId) throw forbidden("A signed-in teammate starts an onboarding brief");
  return userId;
};

const handle = (work: (req: Request, res: Response) => Promise<void>): RequestHandler =>
  (req, res, next) => {
    work(req, res).catch(next);
  };

/**
 * The onboarding brief: start it, give it material, answer its questions, and sync it with what
 * the workers have read. Session-only (apiPrincipalRoutePolicy.ts); the reading runs in the
 * onboarding background jobs.
 */
export const createOnboardingRoutes = (dependencies: OnboardingRouteDependencies): Router => {
  const router = Router();
  const workspaceSession = requireWorkspaceSession(dependencies);
  const agentsRead = requireWorkspacePermission(dependencies, "workspace.agents.read");
  const agentsManage = requireWorkspacePermission(dependencies, "workspace.agents.manage");
  const documentsManage = requireWorkspacePermission(dependencies, "workspace.documents.manage");
  const onboarding = dependencies.onboardingService;

  router.post("/briefs", workspaceSession, agentsManage, validateBody(startOnboardingBriefSchema), handle(async (req, res) => {
    const body = req.body as z.infer<typeof startOnboardingBriefSchema>;
    const { created, brief } = await onboarding.startBrief({
      workspaceId: localsOf(res).workspaceId,
      operatorUserId: operatorOf(res),
      agentId: body.agentId ?? null,
      operatorLanguage: body.operatorLanguage ?? null,
    });
    res.status(created ? 201 : 200).json({ brief });
  }));

  router.get("/briefs/:briefId", workspaceSession, agentsRead, handle(async (req, res) => {
    res.json({ brief: await onboarding.getBrief({ workspaceId: localsOf(res).workspaceId, briefId: briefIdOf(req) }) });
  }));

  router.post("/briefs/:briefId/sources", workspaceSession, agentsManage, documentsManage, validateBody(addOnboardingSourceSchema), handle(async (req, res) => {
    const result = await onboarding.addSource({ workspaceId: localsOf(res).workspaceId, briefId: briefIdOf(req), source: req.body as AddSourceInput });
    res.status(201).json(result);
  }));

  router.post("/briefs/:briefId/answers", workspaceSession, agentsManage, validateBody(recordOnboardingAnswerSchema), handle(async (req, res) => {
    res.json({ brief: await onboarding.recordAnswer({ workspaceId: localsOf(res).workspaceId, briefId: briefIdOf(req), answer: req.body as BriefAnswerInput }) });
  }));

  router.post("/briefs/:briefId/sync", workspaceSession, agentsManage, validateBody(syncOnboardingBriefSchema), handle(async (req, res) => {
    const { workspaceId, userId } = localsOf(res);
    const briefId = briefIdOf(req);
    await dependencies.abuseControlService.enforce({ ...ONBOARDING_SYNC_RATE_LIMIT, subjectKey: `${workspaceId}:user:${userId ?? "api"}` });
    res.json({ brief: await onboarding.sync({ workspaceId, briefId }) });
  }));

  return router;
};
