import { Router, type RequestHandler, type Response } from "express";
import { z } from "zod";

import type { Env } from "../../app/config/env.js";
import { requireWorkspaceSession } from "../../app/http/middleware/requireWorkspaceSession.js";
import type { WorkspaceSessionDependencies } from "../../app/http/middleware/requireWorkspaceSession.js";
import { requireSession } from "../../app/http/middleware/requireSession.js";
import { requireWorkspacePermission } from "../../app/http/middleware/requirePermission.js";
import { requireApiAccessCsrf } from "../../app/http/middleware/requireApiAccessCsrf.js";
import { requireJsonContentType } from "../../app/http/middleware/requireJsonContentType.js";
import { createRateLimitMiddleware, type RateLimitAbuseControlPort, type RateLimitAuditPort } from "../../app/http/middleware/rateLimit.js";
import { validateBody, validateQuery } from "../../app/http/middleware/validate.js";
import { forbidden, notFound } from "../../shared/domain/errors.js";
import { MAX_COPILOT_PROPOSAL_EXCLUDED_ITEMS, type CopilotStoredProposalTargetType } from "./contracts.js";
import type { CopilotProposalTargetTypeSet } from "./proposalContribution.js";
import { summarizeProposalEvidence } from "./proposalEvidence.js";
import type { ChatReadiness } from "../../shared/infra/llm/chatReadiness.js";
import { copilotTurnRequestSchema, type CopilotConversation, type CopilotMessage, type CopilotSseEvent, type CopilotToolDescriptor, CopilotAuthorizationError, CopilotConflictError, CopilotNotFoundError } from "./public.js";
import type { AccountPermission } from "../account/public.js";
import type { OperatorCopilotService } from "./public.js";
import { hasAllCopilotToolPermissions } from "./catalog.js";
import { presentReviewedOperationSnapshot, reviewCodeFor, splitStoredReview } from "./reviewedOperation.js";
import type { CopilotEmptyStateService } from "./services/emptyStateService.js";
import { workspaceSetupStatePermissions } from "./tools/workspaceSetupState.js";

/**
 * These routes are the dashboard panel and nothing else — they reject bearer auth and require a
 * workspace session. A second transport declares its own surface rather than reusing this one.
 */
const DASHBOARD_SURFACE = "dashboard" as const;

const conversationParamsSchema = z.object({ conversationId: z.string().uuid() });
/** A locale tag is a language the operator's browser reports; anything else would be prompt text. */
const emptyStateQuerySchema = z.object({ locale: z.string().max(35).regex(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/u).optional() }).strict();
const proposalParamsSchema = z.object({ proposalId: z.string().uuid() });
const approveProposalSchema = z.object({ reviewDigest: z.string().min(1).max(200) }).strict();
const dismissProposalSchema = z.object({ reason: z.literal("declined").optional() }).strict();
/** The items the operator unticked on the card, by the keys its payload names; no body applies the card as shown. */
const applyProposalSchema = z.object({ excludedItemKeys: z.array(z.string().min(1).max(100)).max(MAX_COPILOT_PROPOSAL_EXCLUDED_ITEMS).optional() }).strict().optional();
/**
 * The permissions this module knows a turn needs beyond what the assembled catalog declares:
 * `workspace_triage` gates individual digest sections on permissions no descriptor requires, and a
 * permission the route never resolves reports its section as unauthorized on every turn. The rest
 * of the per-turn set is derived from the catalog itself, so a contributed tool cannot ship dead
 * for want of an entry here — see `copilotResolvableToolPermissions`.
 */
export const copilotToolPermissions = ["workspace.agents.read", "workspace.agents.manage", "workspace.chat.use", "workspace.history.read", "workspace.documents.read", "workspace.documents.manage", "workspace.retrieval.query", "workspace.quality.read", "workspace.settings.read", "workspace.conversation.takeover"] as const;

/**
 * Every permission a turn resolves: this module's section-gating baseline plus whatever the
 * assembled catalog's descriptors require. Deriving the second half is what lets an application
 * module contribute a tool without also editing a list in this file.
 */
export const copilotResolvableToolPermissions = (
  catalog: ReadonlyArray<Pick<CopilotToolDescriptor, "requiredPermissions">>,
): ReadonlyArray<AccountPermission> => [...new Set<AccountPermission>([
  ...copilotToolPermissions,
  ...catalog.flatMap((descriptor) => descriptor.requiredPermissions),
])];

interface CopilotRouteDependencies extends WorkspaceSessionDependencies {
  env: Env;
  abuseControlService: RateLimitAbuseControlPort;
  auditService: RateLimitAuditPort;
  accountAccessService: WorkspaceSessionDependencies["accountAccessService"] & {
    hasPermission(input: {
      accountId: string;
      userId: string;
      principal: { type: "session_user"; userId: string };
      workspaceId: string;
      permission: AccountPermission;
    }): Promise<boolean>;
  };
  /** Whether the chat pipeline Ray's turns and empty state run on resolves for the workspace. */
  chatReadiness: Pick<ChatReadiness, "isChatConfigured">;
  operatorCopilotService: OperatorCopilotService;
  copilotEmptyStateService: Pick<CopilotEmptyStateService, "get">;
  /** Read only for its permission declarations; the turn itself runs against the service's catalog. */
  copilotToolCatalog: ReadonlyArray<Pick<CopilotToolDescriptor, "requiredPermissions">>;
  /** The deployment's assembled target types, for which cards an operator may apply. */
  copilotProposalTargetTypes: Pick<CopilotProposalTargetTypeSet, "targetTypes" | "permissionsFor">;
}

export const createCopilotRoutes = (dependencies: CopilotRouteDependencies): Router => {
  const router = Router();
  const workspaceSession = requireWorkspaceSession(dependencies);
  const proposalSession = requireSession(dependencies);
  const agentRead = requireWorkspacePermission(dependencies, "workspace.agents.read");
  const sessionOnly = rejectBearer();
  const rateLimitTurn = copilotOperatorRateLimiter(dependencies, { scope: "api.copilot_turn", route: "POST /api/v1/copilot/turns" });
  const rateLimitEmptyState = copilotOperatorRateLimiter(dependencies, { scope: "api.copilot_empty_state", route: "GET /api/v1/copilot/empty-state" });
  const resolvableToolPermissions = copilotResolvableToolPermissions(dependencies.copilotToolCatalog);
  const proposalWorkspace: RequestHandler = async (req, res, next) => {
    try {
      const { proposalId } = proposalParamsSchema.parse(req.params);
      const { accountId, userId } = res.locals as { accountId: string; userId: string };
      const resolved = await dependencies.operatorCopilotService.resolveProposalWorkspaceForSession({
        accountId,
        operatorUserId: userId,
        proposalId,
      });
      if (!resolved) throw notFound("Copilot proposal not found");
      if (resolved.kind === "other_account") {
        res.status(409).json({ error: {
          code: "proposal_account_mismatch",
          message: "This proposal belongs to another account.",
          details: { accountId: resolved.accountId, accountName: resolved.accountName, workspaceId: resolved.workspaceId },
        } });
        return;
      }
      res.locals.workspaceId = resolved.workspaceId;
      next();
    } catch (error) { next(error); }
  };

  // A proposal handoff opens outside the workspace dashboard shell. Resolve its workspace from
  // the authenticated operator and stored proposal before checking workspace permission; browser
  // state is neither authority nor a reliable locator for a fresh or differently scoped session.
  router.get("/proposals/:proposalId", proposalSession, proposalWorkspace, async (req, res, next) => {
    try {
      const { workspaceId, accountId, userId } = sessionLocals(res);
      const { proposalId } = proposalParamsSchema.parse(req.params);
      const result = await dependencies.operatorCopilotService.getProposal({ workspaceId, accountId, operatorUserId: userId, proposalId });
      if (!result) throw notFound("Copilot proposal not found");
      const client = result.proposal.reviewDigest
        ? await dependencies.operatorCopilotService.describeReviewedProposalClient({ workspaceId, operatorUserId: userId, proposal: result.proposal })
        : null;
      const stored = splitStoredReview(result.proposal.reviewSnapshot);
      res.status(200).json({
        id: result.proposal.id,
        workspaceId,
        targetType: result.proposal.targetType,
        targetRef: result.proposal.targetRef,
        target: { type: result.proposal.targetType, ref: result.proposal.targetRef },
        targetLabel: result.preview.targetLabel,
        status: result.proposal.status,
        preview: result.preview,
        currentVersionMatches: result.currentVersionMatches,
        reason: result.proposal.reason ?? null,
        appliedRef: result.proposal.appliedRef,
        evidence: result.proposal.evidence ? summarizeProposalEvidence(result.proposal.evidence) : undefined,
        evidenceCases: result.proposal.evidence?.cases ?? null,
        reviewedOperation: result.proposal.reviewDigest && result.proposal.confirmationRequirement && result.proposal.changeEffect ? {
          requirement: result.proposal.confirmationRequirement,
          effect: result.proposal.changeEffect,
          reviewDigest: result.proposal.reviewDigest,
          reviewCode: reviewCodeFor(result.proposal.reviewDigest),
          expiresAt: result.proposal.expiresAt?.toISOString() ?? null,
          approvedAt: result.proposal.approvedAt?.toISOString() ?? null,
          clientName: client?.clientName ?? null,
          summary: stored.presentation?.summary ?? null,
          reach: stored.presentation?.reach ?? false,
          affectedAgents: stored.presentation?.affectedAgents ?? { agents: [], truncated: false },
          review: presentReviewedOperationSnapshot(stored.review)?.visible ?? stored.review,
        } : null,
      });
    } catch (error) { if (error instanceof CopilotAuthorizationError) { next(notFound("Copilot proposal not found")); return; } next(error); }
  });
  router.post("/proposals/:proposalId/approve", proposalSession, sessionOnly, proposalWorkspace, requireApiAccessCsrf, requireJsonContentType, validateBody(approveProposalSchema), async (req, res, next) => {
    try {
      const { workspaceId, accountId, userId } = sessionLocals(res);
      const { proposalId } = proposalParamsSchema.parse(req.params);
      const result = await dependencies.operatorCopilotService.approveReviewedProposal({ workspaceId, accountId, operatorUserId: userId, proposalId, reviewDigest: req.body.reviewDigest });
      if (result.status === "not_found") throw notFound("Copilot proposal not found");
      res.status(200).json(result);
    } catch (error) { if (error instanceof CopilotAuthorizationError) { next(notFound("Copilot proposal not found")); return; } next(error); }
  });
  router.use(workspaceSession, sessionOnly, agentRead);

  router.get("/availability", async (_req, res, next) => {
    try { res.status(200).json(await availability(dependencies, res)); } catch (error) { next(error); }
  });
  // The empty panel's greeting and chips. Needs a chat model like a turn does, so an unconfigured
  // workspace gets the same 503 and the dashboard keeps showing "Connect an LLM".
  router.get("/empty-state", rateLimitEmptyState, validateQuery(emptyStateQuerySchema), async (req, res, next) => {
    try {
      const { workspaceId, accountId, userId, principal } = sessionLocals(res);
      if (!(await dependencies.chatReadiness.isChatConfigured(workspaceId))) { res.status(503).json({ reason: "no_llm_capability" }); return; }
      const { locale } = req.query as z.infer<typeof emptyStateQuerySchema>;
      const permissions = new Set<string>();
      for (const permission of workspaceSetupStatePermissions) if (await dependencies.accountAccessService.hasPermission({ accountId, userId, principal, workspaceId, permission })) permissions.add(permission);
      res.status(200).json(await dependencies.copilotEmptyStateService.get({ workspaceId, accountId, permissions, locale: locale ?? null }));
    } catch (error) { next(error); }
  });
  router.get("/conversations", async (_req, res, next) => {
    try { const { workspaceId, userId } = sessionLocals(res); res.status(200).json({ conversations: await dependencies.operatorCopilotService.list(workspaceId, userId) }); } catch (error) { next(error); }
  });
  router.get("/conversations/:conversationId", async (req, res, next) => {
    try { const { workspaceId, userId } = sessionLocals(res); const { conversationId } = conversationParamsSchema.parse(req.params); const result = await dependencies.operatorCopilotService.get(workspaceId, userId, conversationId); if (!result) throw notFound("Copilot conversation not found"); res.status(200).json(presentConversation(result)); } catch (error) { next(error); }
  });
  router.get("/conversations/:conversationId/head", async (req, res, next) => {
    try { const { workspaceId, userId } = sessionLocals(res); const { conversationId } = conversationParamsSchema.parse(req.params); const head = await dependencies.operatorCopilotService.head(workspaceId, userId, conversationId); if (!head) throw notFound("Copilot conversation not found"); res.status(200).json(head); } catch (error) { next(error); }
  });
  router.delete("/conversations/:conversationId", async (req, res, next) => {
    try { const { workspaceId, userId } = sessionLocals(res); const { conversationId } = conversationParamsSchema.parse(req.params); const deleted = await dependencies.operatorCopilotService.delete(workspaceId, userId, conversationId); if (!deleted) throw notFound("Copilot conversation not found"); res.status(204).end(); } catch (error) { next(error); }
  });
  // No permission middleware here on purpose: what an operator must hold to apply a proposal depends
  // on what that proposal changes, and only the stored row says which domain that is. The service
  // reads it and authorizes against its target type's permissions, answering 403 the same way.
  router.post("/proposals/:proposalId/apply", validateBody(applyProposalSchema), async (req, res, next) => {
    try {
      const { workspaceId, accountId, userId } = sessionLocals(res);
      const { proposalId } = proposalParamsSchema.parse(req.params);
      const excludedItemKeys = (req.body as z.infer<typeof applyProposalSchema>)?.excludedItemKeys;
      res.status(200).json(await dependencies.operatorCopilotService.applyProposal({ workspaceId, accountId, operatorUserId: userId, surface: DASHBOARD_SURFACE, proposalId, ...(excludedItemKeys ? { excludedItemKeys } : {}) }));
    } catch (error) {
      if (error instanceof CopilotAuthorizationError) { next(forbidden()); return; }
      if (error instanceof CopilotConflictError) { res.status(409).json({ code: "conflict" }); return; }
      if (error instanceof CopilotNotFoundError) { next(notFound("Copilot proposal not found")); return; }
      next(error);
    }
  });
  // Decline on the standalone approval page reuses this route (Finding: it must carry the same
  // CSRF/JSON-only protections as Approve, since both are cookie-session POSTs a forged cross-site
  // form could otherwise replay). Every frontend caller — the dashboard proposal card and the
  // approval page's Decline button — sends the CSRF header and a JSON body.
  router.post("/proposals/:proposalId/dismiss", requireApiAccessCsrf, requireJsonContentType, async (req, res, next) => {
    try {
      const { workspaceId, accountId, userId } = sessionLocals(res);
      const { proposalId } = proposalParamsSchema.parse(req.params);
      const reason = req.body === undefined ? undefined : dismissProposalSchema.parse(req.body).reason;
      res.status(200).json(await dependencies.operatorCopilotService.dismissProposal({ workspaceId, accountId, operatorUserId: userId, surface: DASHBOARD_SURFACE, proposalId, reason }));
    } catch (error) {
      if (error instanceof CopilotConflictError) { res.status(409).json({ code: "conflict" }); return; }
      if (error instanceof CopilotNotFoundError) { next(notFound("Copilot proposal not found")); return; }
      next(error);
    }
  });
  router.post("/turns", rateLimitTurn, validateBody(copilotTurnRequestSchema), async (req, res, next) => {
    try {
      if (!(await availability(dependencies, res)).available) { res.status(503).json({ reason: "no_llm_capability" }); return; }
      const { workspaceId, accountId, userId, principal } = sessionLocals(res);
      const resolvedPermissions = new Set<string>();
      for (const permission of resolvableToolPermissions) if (await dependencies.accountAccessService.hasPermission({ accountId, userId, principal, workspaceId, permission })) resolvedPermissions.add(permission);
      const permissions = new Set(resolvableToolPermissions.filter((permission) =>
        hasAllCopilotToolPermissions([permission], resolvedPermissions)));
      await sendCopilotSse(res, dependencies.operatorCopilotService.runTurn({ workspaceId, accountId, operatorUserId: userId, surface: DASHBOARD_SURFACE, conversationId: req.body.conversationId, message: req.body.message, pageContext: req.body.pageContext, permissions, ...(req.body.cardAnswer ? { cardAnswer: req.body.cardAnswer } : {}) }));
    } catch (error) {
      // A turn's only conflict is a conversation already running one; the card and brief refusals
      // carry their own codes, so this one names itself for the client to tell them apart.
      if (error instanceof CopilotConflictError) { res.status(409).json({ error: { code: "turn_in_progress", message: "Ray is still answering in this conversation." } }); return; }
      if (error instanceof CopilotNotFoundError) { next(notFound("Copilot conversation not found")); return; }
      next(error);
    }
  });
  return router;
};

/**
 * Keyed to the operator, not to the account.
 *
 * The dashboard's own limiter buckets a browser session by account and workspace, which is right
 * for a surface a person types into. A Ray turn is a loop the operator starts and a model runs, so
 * an account-wide bucket would let one runaway session refuse every colleague in the workspace.
 * The operator-scoped key matches how Ray's expensive tools already spend their budget, and gives
 * a Ray turn its own scope rather than competing with the operator's assistant and retrieval work.
 */
const copilotOperatorRateLimiter = (dependencies: CopilotRouteDependencies, route: { scope: string; route: string }): RequestHandler =>
  createRateLimitMiddleware({
    service: dependencies.abuseControlService,
    auditService: dependencies.auditService,
    scope: route.scope,
    limit: dependencies.env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS,
    windowMs: dependencies.env.EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS,
    resolveSubjectKey: (_req, res) => {
      const locals = res.locals as { accountId?: string; workspaceId?: string; userId?: string };
      if (!locals.accountId || !locals.workspaceId || !locals.userId) return null;
      return `account:${locals.accountId}:workspace:${locals.workspaceId}:operator:${locals.userId}`;
    },
    resolveAuditContext: (_req, res) => {
      const locals = res.locals as { accountId?: string; workspaceId?: string; userId?: string };
      return {
        accountId: locals.accountId ?? null,
        workspaceId: locals.workspaceId ?? null,
        metadata: { principalType: "operator_copilot", operatorUserId: locals.userId, route: route.route },
      };
    },
  });

const rejectBearer = (): RequestHandler => (_req, res, next) => { if (res.locals.authMode === "bearer") { next(forbidden()); return; } next(); };
const sessionLocals = (res: Response): { workspaceId: string; accountId: string; userId: string; principal: { type: "session_user"; userId: string } } => {
  const locals = res.locals as { workspaceId: string; accountId: string; userId: string; authPrincipal: { type: "session_user"; userId: string } };
  return { workspaceId: locals.workspaceId, accountId: locals.accountId, userId: locals.userId, principal: locals.authPrincipal };
};
/**
 * Which proposals this operator can apply, not whether they can apply proposals. Applying writes to
 * the domain the proposal targets, so a document manager and an agent manager can each apply some
 * cards and not others; one workspace-wide flag would either hide Apply from someone entitled to it
 * or offer it where the server will refuse.
 */
const applyableProposalTargets = async (
  dependencies: Pick<CopilotRouteDependencies, "accountAccessService" | "copilotProposalTargetTypes">,
  res: Response,
): Promise<CopilotStoredProposalTargetType[]> => {
  const { workspaceId, accountId, userId, principal } = sessionLocals(res);
  const held = new Map<string, boolean>();
  const holds = async (permission: AccountPermission): Promise<boolean> => {
    const cached = held.get(permission);
    if (cached !== undefined) return cached;
    const allowed = await dependencies.accountAccessService.hasPermission({ accountId, userId, principal, workspaceId, permission });
    held.set(permission, allowed);
    return allowed;
  };
  const targetTypes = dependencies.copilotProposalTargetTypes;
  const targets: CopilotStoredProposalTargetType[] = [];
  for (const targetType of targetTypes.targetTypes) {
    const permissions = targetTypes.permissionsFor(targetType).manage;
    const allowed = await Promise.all(permissions.map((permission) => holds(permission)));
    if (allowed.every(Boolean)) targets.push(targetType);
  }
  return targets;
};

const availability = async (dependencies: Pick<CopilotRouteDependencies, "accountAccessService" | "chatReadiness" | "copilotProposalTargetTypes">, res: Response): Promise<{ available: boolean; reason: "ok" | "no_llm_capability"; canManage: boolean; applyableProposalTargets: CopilotStoredProposalTargetType[] }> => {
  const { workspaceId, accountId, userId, principal } = sessionLocals(res);
  const canManage = await dependencies.accountAccessService.hasPermission({ accountId, userId, principal, workspaceId, permission: "workspace.agents.manage" });
  const targets = await applyableProposalTargets(dependencies, res);
  // The same check the workspace summary's `llmConfigured` and the starter pack make.
  return await dependencies.chatReadiness.isChatConfigured(workspaceId)
    ? { available: true, reason: "ok", canManage, applyableProposalTargets: targets }
    : { available: false, reason: "no_llm_capability", canManage, applyableProposalTargets: targets };
};
const presentConversation = (result: { conversation: CopilotConversation; messages: ReadonlyArray<CopilotMessage> }): unknown => ({ id: result.conversation.id, title: result.conversation.title, status: result.conversation.status, messages: result.messages.map((message) => ({ id: message.id, role: message.role, content: message.content, createdAt: message.createdAt.toISOString(), ...(message.role === "copilot" ? { outcome: message.outcome, activity: message.activity ?? [], proposals: message.proposals ?? [], cards: message.cards ?? [] } : {}) })) });
const sendCopilotSse = async (res: Response, events: AsyncIterable<CopilotSseEvent>): Promise<void> => {
  const iterator = events[Symbol.asyncIterator]();
  const first = await iterator.next();
  res.status(200).setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  for (let next = first; !next.done; next = await iterator.next()) {
    if (!res.writableEnded) res.write(`event: ${next.value.event}\ndata: ${JSON.stringify(next.value.data)}\n\n`);
  }
  if (!res.writableEnded) res.end();
};
