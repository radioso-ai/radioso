import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";

import type { AppDependencies } from "../../server/types.js";
import {
  createAgentRevisionRoutes,
  type AgentRevisionRouteDependencies,
} from "./agentRevisionRoutes.js";
import { presentRevisionState } from "./agentRevisionPresenters.js";
import { registerAgentChannelChatRoute } from "./agentChannelChatRoute.js";
import { registerAgentChannelImageRoute } from "./agentChannelImageRoute.js";
import { registerAgentVoiceRoutes } from "./agentVoiceRoute.js";
import { registerAgentVoiceConnectionRoutes } from "./agentVoiceConnectionRoutes.js";
import { errorClassOf } from "../../../shared/observability/errorClass.js";
import { acceptWorkspaceIdFromQuery } from "../middleware/acceptWorkspaceIdFromQuery.js";
import { requireWorkspaceSession } from "../middleware/requireWorkspaceSession.js";
import { holdsWorkspacePermission, requireWorkspacePermission } from "../middleware/requirePermission.js";
import { requireSurfaceExtension } from "../shared/requireSurfaceExtension.js";
import { validateBody } from "../middleware/validate.js";
import { requireApiAccessCsrf } from "../middleware/requireApiAccessCsrf.js";
import {
  agentChannelCredentialIssueSchema,
  agentChannelCredentialListQuerySchema,
  agentChannelCredentialParamsSchema,
} from "../schemas/agentChannelSchemas.js";
import { AppError, badRequest, forbidden, notFound } from "../../../shared/domain/errors.js";
import { recipientEmailChangeMetadata } from "../../../shared/domain/recipientEmailAudit.js";
import {
  isMachinePrincipal,
  rejectMachineLaunchSurfaceInput,
  type MachineAwareRoutePrincipal,
} from "../shared/machinePublicSurfacePolicy.js";
import {
  agentInputFieldSchemas,
  authoredDirectiveInputSchema,
  directiveAuthorDraftInputSchema,
} from "../../../modules/agents/public.js";
import {
  routineDefinitionDraftInputSchema,
  routineDefinitionDraftUpdateInputSchema,
  routineDraftAssistRequestSchema,
} from "../../../modules/routines/public.js";
import { describePublicAccessChange, type AgentSettingsResource } from "../../../modules/agents/public.js";
import {
  STARTER_PACK_APPLY_RATE_LIMIT,
  STARTER_PACK_DRAFT_RATE_LIMIT,
  starterPackApplyRequestSchema,
  starterPackDraftRequestSchema,
  starterPackRateLimitSubjectKey,
  type StarterPackApplyRequest,
} from "../../../modules/agentStarterPack/public.js";
import { answerCoverageCriteriaSchema } from "../../../modules/answerCoverage/public.js";
import { builtInAnswerDirectiveViews } from "../../../modules/directives/public.js";
import {
  ASSISTANT_LOGO_MIME_TYPES,
  createAssistantLogoUploadHandler,
  sendAssistantLogo,
} from "../shared/assistantIdentity.js";
import { resolvePublicLaunchLifecycle } from "../../../modules/accessGrants/public.js";
import type { AccessGrant, AccessGrantSecret } from "../../../modules/accessGrants/domain.js";
import type { AccessGrantLifecycleActor } from "../../../modules/accessGrants/services/accessGrantService.js";
import { patchSchemaOf } from "../../../shared/domain/patchSchema.js";

const agentParamsSchema = z.object({
  agentId: z.string().uuid(),
});

const agentDirectiveParamsSchema = z.object({
  agentId: z.string().uuid(),
  directiveId: z.string().uuid(),
});

const agentRoutineParamsSchema = z.object({
  agentId: z.string().uuid(),
  routineId: z.string().uuid(),
});

const authoredDirectiveBodySchema = authoredDirectiveInputSchema.omit({ routes: true });
const authoredDirectivePatchBodySchema = patchSchemaOf(authoredDirectiveBodySchema).extend({
  coverageCriteria: z.union([answerCoverageCriteriaSchema, z.null()]).optional(),
}).strict();
const routineDefinitionBodySchema = routineDefinitionDraftInputSchema;
// Taking a routine out of service is a one-field decision made from a list row, which does not
// hold the authored graph. Requiring the full draft to flip the flag would force the caller to
// resend steps it never read — and rewrite them on the way through.
const routineEnabledPatchSchema = z.object({ enabled: z.boolean() }).strict();
// The full-body PATCH variant must NOT default `enabled` (or `activation.reentryMode`, or any
// `completionExport` field) the way the create schema does. `validateBody`
// (../middleware/validate.js) replaces `req.body` with the parsed result, defaults included,
// before the route handler or `RoutineDefinitionService.updateDraft`'s omission-preserving
// merge ever sees it — so a create-oriented default here would silently re-enable a routine an
// operator disabled, or reset a reentry mode/completion export field, on the very next content
// edit that never mentions it. Issue: enabled-reset bug, HTTP layer (round 2), and one level
// deeper into `activation`/`completionExport` (round 2, item 7).
const routineDefinitionPatchBodySchema = z.union([routineEnabledPatchSchema, routineDefinitionDraftUpdateInputSchema]);

export const agentBodySchema = z.object({
  name: agentInputFieldSchemas.name.optional(),
  internalName: agentInputFieldSchemas.internalName.optional(),
  customInstruction: agentInputFieldSchemas.customInstruction.optional(),
  suggestedQuestionsEnabled: agentInputFieldSchemas.suggestedQuestionsEnabled.optional(),
  assistantLinkUtmEnabled: agentInputFieldSchemas.assistantLinkUtmEnabled.optional(),
  citationDisplayEnabled: agentInputFieldSchemas.citationDisplayEnabled.optional(),
  contactRequestsEnabled: agentInputFieldSchemas.contactRequestsEnabled.optional(),
  webhookExportsEnabled: agentInputFieldSchemas.webhookExportsEnabled.optional(),
  handoffOnRetrievalMiss: agentInputFieldSchemas.handoffOnRetrievalMiss.optional(),
  visitorImagesEnabled: agentInputFieldSchemas.visitorImagesEnabled.optional(),
  replyCardsEnabled: agentInputFieldSchemas.replyCardsEnabled.optional(),
  contactRequestDelivery: agentInputFieldSchemas.contactRequestDelivery.optional(),
  theme: agentInputFieldSchemas.theme.optional(),
  branding: agentInputFieldSchemas.branding.optional(),
  retrievalEnabled: agentInputFieldSchemas.retrievalEnabled.optional(),
  sourceScope: agentInputFieldSchemas.sourceScope.optional(),
  publicDescription: agentInputFieldSchemas.publicDescription.optional(),
  agentCardEnabled: agentInputFieldSchemas.agentCardEnabled.optional(),
  publicAgentAccessEnabled: agentInputFieldSchemas.publicAgentAccessEnabled.optional(),
  walkInConversationsPerHour: agentInputFieldSchemas.walkInConversationsPerHour.optional(),
  greetingInstruction: agentInputFieldSchemas.greetingInstruction.optional(),
  assistantDefaultLocale: agentInputFieldSchemas.assistantDefaultLocale.optional(),
  proactiveGreetingEnabled: agentInputFieldSchemas.proactiveGreetingEnabled.optional(),
  // Optional with no default: `validateBody` replaces the body with this parse, and a default
  // would reset the stored block on every save that leaves it out.
  voice: agentInputFieldSchemas.voice.optional(),
  mechanicsReplies: agentInputFieldSchemas.mechanicsReplies.optional(),
  chatModelOverride: agentInputFieldSchemas.chatModelOverride.optional(),
  skillSettings: agentInputFieldSchemas.skillSettings.optional(),
  surfaceSettings: agentInputFieldSchemas.surfaceSettings.omit({ extensions: true }).optional(),
});

type AgentRouteDependencies = AgentRevisionRouteDependencies & Pick<AppDependencies, "accountAccessService" | "accessGrantService" | "agentRepository" | "agentService" | "agentToolCatalog" | "assistantChatService" | "conversationRepository" | "authoredDirectiveService" | "directiveAuthorService" | "skillAuthoringCatalog" | "routineDefinitionService" | "routineDraftAssistService" | "starterPackDraftService" | "starterPackApplyService" | "agentSurfaceExtensions" | "documentStorage" | "logger" | "metricsRegistry" | "visitorGeoResolver" | "abuseControlService" | "auditService" | "voiceTurns" | "voiceSessionAvailability" | "voiceRuntimeConnections" | "voiceRuntimeCredentials" | "visitorImages" | "visitorImageAvailability" | "chatModelImageReading">;

const proposedAgentRecipientEmails = (body: unknown): string[] | null => {
  if (!body || typeof body !== "object" || Array.isArray(body)
    || !Object.hasOwn(body, "contactRequestDelivery")) return null;
  const delivery = (body as { contactRequestDelivery?: unknown }).contactRequestDelivery;
  if (!delivery || typeof delivery !== "object" || Array.isArray(delivery)) return [];
  const recipients = (delivery as { recipientEmails?: unknown }).recipientEmails;
  return Array.isArray(recipients)
    ? recipients.filter((recipient): recipient is string => typeof recipient === "string")
    : [];
};

const channelForAudience = (audience: "mcp" | "rest") =>
  audience === "mcp" ? "mcp-converse" as const : "agent-api" as const;

const audienceForChannel = (channel: AccessGrant["channel"]): "mcp" | "rest" | null => {
  if (channel === "mcp-converse") return "mcp";
  if (channel === "agent-api") return "rest";
  return null;
};

const encodeCredentialCursor = (cursor: { createdAt: string; id: string }): string =>
  Buffer.from(JSON.stringify({ createdAt: cursor.createdAt, id: cursor.id }), "utf8").toString("base64url");

const decodeCredentialCursor = (value: string | undefined): { createdAt: string; id: string } | undefined => {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as { createdAt?: unknown; id?: unknown };
    if (typeof parsed.createdAt !== "string" || typeof parsed.id !== "string" || !parsed.id || !z.string().uuid().safeParse(parsed.id).success) throw new Error("invalid cursor");
    if (!/^\d{4}-\d{2}-\d{2}(?:T| )\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/.test(parsed.createdAt)) throw new Error("invalid cursor");
    const createdAt = new Date(parsed.createdAt);
    if (!Number.isFinite(createdAt.getTime())) throw new Error("invalid cursor");
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    throw badRequest("Invalid credential pagination cursor");
  }
};

const presentAgentChannelCredential = (grant: AccessGrant) => ({
  id: grant.id,
  audience: audienceForChannel(grant.channel),
  label: grant.label,
  prefix: grant.tokenPrefix,
  status: grant.revokedAt
    ? "revoked"
    : !grant.enabled
      ? "disabled"
      : grant.expiresAt && grant.expiresAt.getTime() <= Date.now()
        ? "expired"
        : "active",
  createdAt: grant.createdAt.toISOString(),
  expiresAt: grant.expiresAt ? grant.expiresAt.toISOString() : null,
  lastUsedAt: grant.lastUsedAt ? grant.lastUsedAt.toISOString() : null,
  revokedAt: grant.revokedAt ? grant.revokedAt.toISOString() : null,
});

const presentAgentChannelCredentialSecret = ({ grant, token }: AccessGrantSecret) => ({
  credential: presentAgentChannelCredential(grant),
  secret: token,
});

type AgentRoutePrincipal = MachineAwareRoutePrincipal;

const lifecycleActor = (locals: {
  userId?: string;
  authPrincipal?: AgentRoutePrincipal;
}): AccessGrantLifecycleActor | null => {
  if (locals.userId) return { kind: "user", id: locals.userId };
  if (locals.authPrincipal?.type === "personal_api_credential" && typeof (locals.authPrincipal as { userId?: unknown }).userId === "string") {
    return { kind: "user", id: (locals.authPrincipal as { userId: string }).userId };
  }
  if (locals.authPrincipal?.type === "service_account_credential" && typeof (locals.authPrincipal as { serviceAccountId?: unknown }).serviceAccountId === "string") {
    return { kind: "service", id: (locals.authPrincipal as { serviceAccountId: string }).serviceAccountId };
  }
  return null;
};

/**
 * Machine credentials may author ordinary agent configuration, but public-launch
 * credentials are interactive-only. Keep the resource shape useful while making
 * the launch secrets unavailable to bearer clients.
 */
const presentAgentForPrincipal = (agent: AgentSettingsResource, principal: AgentRoutePrincipal) => {
  if (!isMachinePrincipal(principal)) return agent;
  const { token: _anonymousChatToken, ...anonymousChat } = agent.surfaceSettings.anonymousChat;
  const { token: _websiteEmbedToken, ...websiteEmbed } = agent.surfaceSettings.websiteEmbed;
  const extensions = agent.surfaceSettings.extensions;
  const extensionWebsiteEmbed = extensions?.websiteEmbed;
  const safeExtensions = extensionWebsiteEmbed && typeof extensionWebsiteEmbed === "object" && !Array.isArray(extensionWebsiteEmbed)
    ? {
      ...extensions,
      websiteEmbed: (() => {
        const { token: _token, ...safeWebsiteEmbed } = extensionWebsiteEmbed as Record<string, unknown>;
        return safeWebsiteEmbed;
      })(),
    }
    : extensions;
  return {
    ...agent,
    surfaceSettings: {
      ...agent.surfaceSettings,
      anonymousChat,
      websiteEmbed,
      ...(safeExtensions ? { extensions: safeExtensions } : {}),
    },
  };
};

const assertAgentExists = async (
  dependencies: Pick<AgentRouteDependencies, "agentRepository">,
  workspaceId: string,
  agentId: string,
) => {
  const agent = await dependencies.agentRepository.findByIdAndWorkspaceId(agentId, workspaceId);
  if (!agent) {
    throw notFound("Agent not found");
  }
};

const resolveAgentChannelCredential = async (
  dependencies: Pick<AgentRouteDependencies, "accessGrantService">,
  workspaceId: string,
  agentId: string,
  credentialId: string,
): Promise<AccessGrant> => {
  const grant = await dependencies.accessGrantService.findGrantById(credentialId);
  if (
    !grant ||
    grant.workspaceId !== workspaceId ||
    grant.agentId !== agentId ||
    grant.principalKind !== "agent-api" ||
    audienceForChannel(grant.channel) === null
  ) {
    throw notFound("Agent channel credential not found");
  }
  return grant;
};

export const createAgentRoutes = (dependencies: AgentRouteDependencies): Router => {
  const router = Router();
  const workspaceSession = requireWorkspaceSession(dependencies);
  const agentRead = requireWorkspacePermission(dependencies, "workspace.agents.read");
  const agentManage = requireWorkspacePermission(dependencies, "workspace.agents.manage");
  const runUploadSingle = createAssistantLogoUploadHandler();
  router.use(createAgentRevisionRoutes(dependencies));

  router.get("/", workspaceSession, agentRead, async (_req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const { authPrincipal } = res.locals as { authPrincipal?: AgentRoutePrincipal };
      const agents = await dependencies.agentService.list(workspaceId);
      res.status(200).json({ agents: agents.map((agent) => presentAgentForPrincipal(agent, authPrincipal)) });
    } catch (error) {
      next(error);
    }
  });

  router.post("/", workspaceSession, agentManage, validateBody(agentBodySchema), async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const { authPrincipal } = res.locals as { authPrincipal?: AgentRoutePrincipal };
      rejectMachineLaunchSurfaceInput(authPrincipal, req.body);
      const recipientEmails = proposedAgentRecipientEmails(req.body);
      if (recipientEmails && recipientEmails.length > 0
        && !await holdsWorkspacePermission(dependencies, res, "workspace.notification_recipients.manage")) {
        throw forbidden("Only workspace owners and admins can change notification recipients");
      }
      const agent = await dependencies.agentService.create(workspaceId, req.body);
      res.status(201).json(presentAgentForPrincipal(agent, authPrincipal));
    } catch (error) {
      next(error);
    }
  });

  registerAgentChannelChatRoute(router, dependencies);
  registerAgentChannelImageRoute(router, dependencies);
  registerAgentVoiceRoutes(router, dependencies);
  registerAgentVoiceConnectionRoutes(router, dependencies);

  router.get("/:agentId", workspaceSession, agentRead, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const { authPrincipal } = res.locals as { authPrincipal?: AgentRoutePrincipal };
      const parsed = agentParamsSchema.parse(req.params);
      const agent = await dependencies.agentService.get(workspaceId, parsed.agentId);
      // Dashboard sessions see whether the agent's voice is ready for calls and what is missing;
      // machine credentials read the configuration alone. A credential store that cannot be read
      // leaves readiness out rather than failing the agent's page.
      const voiceCallReadiness = isMachinePrincipal(authPrincipal)
        ? null
        : await dependencies.voiceSessionAvailability.readiness({ workspaceId, agentId: agent.id, voice: agent.voice }).catch((error: unknown) => {
          dependencies.logger.warn(
            { workspaceId, agentId: parsed.agentId, errorClass: errorClassOf(error) },
            "Voice call readiness could not be read",
          );
          return null;
        });
      res.status(200).json({
        ...presentAgentForPrincipal(agent, authPrincipal),
        chatModelReadsImages: await dependencies.chatModelImageReading.readsImages(agent),
        ...(voiceCallReadiness ? { voiceCallReadiness } : {}),
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:agentId/channels/lifecycle", workspaceSession, agentRead, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentParamsSchema.parse(req.params);
      const agent = await dependencies.agentRepository.findByIdAndWorkspaceId(parsed.agentId, workspaceId);
      if (!agent) {
        throw notFound("Agent not found");
      }

      const [anonymousChat, websiteEmbed] = await Promise.all([
        resolvePublicLaunchLifecycle(agent.surfaceSettings.anonymousChat.token, dependencies.accessGrantService),
        resolvePublicLaunchLifecycle(agent.surfaceSettings.websiteEmbed.token, dependencies.accessGrantService),
      ]);

      res.status(200).json({ anonymousChat, websiteEmbed });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/:agentId/channel-credentials",
    workspaceSession,
    requireApiAccessCsrf,
    agentManage,
    validateBody(agentChannelCredentialIssueSchema),
    async (req, res, next) => {
      try {
        const { workspaceId, accountId, userId, authPrincipal } = res.locals as { workspaceId: string; accountId?: string; userId?: string; authPrincipal?: AgentRoutePrincipal };
        const parsed = agentParamsSchema.parse(req.params);
        await assertAgentExists(dependencies, workspaceId, parsed.agentId);
        const secret = await dependencies.accessGrantService.issueGrant({
          agentId: parsed.agentId,
          workspaceId,
          accountId,
          actor: lifecycleActor({ userId, authPrincipal }),
          principalKind: "agent-api",
          channel: channelForAudience(req.body.audience),
          originConstraint: { mode: "allow-all", origins: [] },
          label: req.body.label,
          expiresAt: req.body.expiresAt,
        });
        res.status(201).json(presentAgentChannelCredentialSecret(secret));
      } catch (error) {
        next(error);
      }
    },
  );

  router.get("/:agentId/channel-credentials", workspaceSession, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentParamsSchema.parse(req.params);
      const query = agentChannelCredentialListQuerySchema.parse(req.query);
      await assertAgentExists(dependencies, workspaceId, parsed.agentId);
      const page = await dependencies.accessGrantService.listAgentGrants(parsed.agentId, {
        workspaceId,
        principalKind: "agent-api",
        channel: query.audience ? channelForAudience(query.audience) : undefined,
        limit: query.limit,
        cursor: decodeCredentialCursor(query.cursor),
      });
      const credentials = page.grants.map(presentAgentChannelCredential);
      res.status(200).json({ credentials, nextCursor: page.nextCursor ? encodeCredentialCursor(page.nextCursor) : null });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:agentId/channel-credentials/:credentialId/rotate", workspaceSession, requireApiAccessCsrf, agentManage, async (req, res, next) => {
    try {
      const { workspaceId, accountId, userId, authPrincipal } = res.locals as { workspaceId: string; accountId?: string; userId?: string; authPrincipal?: AgentRoutePrincipal };
      const parsed = agentChannelCredentialParamsSchema.parse(req.params);
      await assertAgentExists(dependencies, workspaceId, parsed.agentId);
      await resolveAgentChannelCredential(dependencies, workspaceId, parsed.agentId, parsed.credentialId);
      const secret = await dependencies.accessGrantService.rotateGrant({
        grantId: parsed.credentialId,
        accountId,
        actor: lifecycleActor({ userId, authPrincipal }),
        reason: "agent_channel_credential_rotate",
      });
      res.status(200).json(presentAgentChannelCredentialSecret(secret));
    } catch (error) {
      next(error);
    }
  });

  router.post("/:agentId/channel-credentials/:credentialId/revoke", workspaceSession, requireApiAccessCsrf, agentManage, async (req, res, next) => {
    try {
      const { workspaceId, accountId, userId, authPrincipal } = res.locals as { workspaceId: string; accountId?: string; userId?: string; authPrincipal?: AgentRoutePrincipal };
      const parsed = agentChannelCredentialParamsSchema.parse(req.params);
      await assertAgentExists(dependencies, workspaceId, parsed.agentId);
      await resolveAgentChannelCredential(dependencies, workspaceId, parsed.agentId, parsed.credentialId);
      await dependencies.accessGrantService.revokeGrant({
        grantId: parsed.credentialId,
        accountId,
        actor: lifecycleActor({ userId, authPrincipal }),
        reason: "agent_channel_credential_revoke",
      });
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.get("/:agentId/directives", workspaceSession, agentRead, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentParamsSchema.parse(req.params);
      const directives = await dependencies.authoredDirectiveService.list(workspaceId, parsed.agentId);
      res.status(200).json({ directives, builtIns: builtInAnswerDirectiveViews });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/:agentId/directives/draft",
    workspaceSession,
    agentManage,
    validateBody(directiveAuthorDraftInputSchema),
    async (req, res, next) => {
      try {
        const { workspaceId } = res.locals as { workspaceId: string };
        const parsed = agentParamsSchema.parse(req.params);
        const result = await dependencies.directiveAuthorService.draft(workspaceId, parsed.agentId, req.body);
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // Drafts only: returns suggested directives and one routine for review; nothing is saved.
  router.post(
    "/:agentId/starter-pack/draft",
    workspaceSession,
    agentManage,
    validateBody(starterPackDraftRequestSchema),
    async (req, res, next) => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      req.on("aborted", abort);
      res.on("close", () => {
        if (!res.writableEnded) abort();
      });
      try {
        const { workspaceId } = res.locals as { workspaceId: string };
        const params = agentParamsSchema.safeParse(req.params);
        if (!params.success) {
          throw badRequest("Invalid agent id", params.error.flatten());
        }
        const body = req.body as { purpose: string };
        // The budget is spent only once the agent exists and a chat model is configured.
        const result = await dependencies.starterPackDraftService.draft(
          workspaceId,
          params.data.agentId,
          body.purpose,
          {
            signal: controller.signal,
            beforeModelCalls: async () => {
              await dependencies.abuseControlService.enforce({
                ...STARTER_PACK_DRAFT_RATE_LIMIT,
                subjectKey: starterPackRateLimitSubjectKey(res.locals),
              });
            },
          },
        );
        if (res.writableEnded || controller.signal.aborted) {
          return;
        }
        res.status(200).json(result);
      } catch (error) {
        // The client went away: nobody reads an answer, and an abort is not a failure to report.
        // Any other failure is still the operator's to see, by class only.
        if (res.writableEnded || controller.signal.aborted) {
          if (!(error instanceof AppError) && !(error instanceof Error && error.name === "AbortError")) {
            dependencies.logger.warn(
              { workspaceId: (res.locals as { workspaceId?: string }).workspaceId, agentId: req.params.agentId, err: error instanceof Error ? error.name : "unknown" },
              "starter_pack_draft_failed_after_disconnect",
            );
          }
          return;
        }
        next(error);
      } finally {
        req.off("aborted", abort);
      }
    },
  );

  // Creates exactly the selected items, all or nothing. 201 when it created them; 200 when the
  // same idempotency key was already applied and the stored result is returned unchanged.
  router.post(
    "/:agentId/starter-pack/apply",
    workspaceSession,
    agentManage,
    validateBody(starterPackApplyRequestSchema),
    async (req, res, next) => {
      try {
        const { workspaceId, accountId } = res.locals as { workspaceId: string; accountId?: string };
        const params = agentParamsSchema.safeParse(req.params);
        if (!params.success) {
          throw badRequest("Invalid agent id", params.error.flatten());
        }
        // A replay of a completed apply, or a pack refused for its names, spends no budget.
        const result = await dependencies.starterPackApplyService.apply(
          workspaceId,
          params.data.agentId,
          { accountId: accountId ?? null },
          req.body as StarterPackApplyRequest,
          {
            beforeModelCalls: async () => {
              await dependencies.abuseControlService.enforce({
                ...STARTER_PACK_APPLY_RATE_LIMIT,
                subjectKey: starterPackRateLimitSubjectKey(res.locals),
              });
            },
          },
        );
        res.status(result.replayed ? 200 : 201).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:agentId/directives",
    workspaceSession,
    agentManage,
    validateBody(authoredDirectiveBodySchema),
    async (req, res, next) => {
      try {
        const { workspaceId } = res.locals as { workspaceId: string };
        const parsed = agentParamsSchema.parse(req.params);
        const result = await dependencies.authoredDirectiveService.create(workspaceId, parsed.agentId, req.body);
        res.status(201).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:agentId/directives/:directiveId",
    workspaceSession,
    agentManage,
    validateBody(authoredDirectivePatchBodySchema),
    async (req, res, next) => {
      try {
        const { workspaceId } = res.locals as { workspaceId: string };
        const parsed = agentDirectiveParamsSchema.parse(req.params);
        const result = await dependencies.authoredDirectiveService.update(
          workspaceId,
          parsed.agentId,
          parsed.directiveId,
          req.body,
        );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.delete("/:agentId/directives/:directiveId", workspaceSession, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentDirectiveParamsSchema.parse(req.params);
      await dependencies.authoredDirectiveService.delete(workspaceId, parsed.agentId, parsed.directiveId);
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.get("/:agentId/routine-skill-catalog", workspaceSession, agentRead, async (req, res, next) => {
    try {
      const { workspaceId, accountId, userId } = res.locals as {
        workspaceId: string;
        accountId?: string;
        userId?: string;
      };
      const parsed = agentParamsSchema.parse(req.params);
      const agent = await dependencies.agentRepository.findByIdAndWorkspaceId(parsed.agentId, workspaceId);
      if (!agent) {
        throw notFound("Agent not found");
      }
      const skills = await dependencies.skillAuthoringCatalog.listForAgent({
        workspaceId,
        agentId: parsed.agentId,
        ...(accountId ? { accountId } : {}),
        ...(userId ? { userId } : {}),
      });
      res.status(200).json({ skills });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:agentId/routines", workspaceSession, agentRead, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentParamsSchema.parse(req.params);
      const routines = await dependencies.routineDefinitionService.list(workspaceId, parsed.agentId);
      res.status(200).json({ routines });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:agentId/routines/:routineId", workspaceSession, agentRead, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentRoutineParamsSchema.parse(req.params);
      const routine = await dependencies.routineDefinitionService.get(workspaceId, parsed.agentId, parsed.routineId);
      res.status(200).json({ routine });
    } catch (error) {
      next(error);
    }
  });

  router.post(
    "/:agentId/routines/draft-assist",
    workspaceSession,
    agentManage,
    validateBody(routineDraftAssistRequestSchema),
    async (req, res, next) => {
      try {
        const { workspaceId } = res.locals as { workspaceId: string };
        const parsed = agentParamsSchema.parse(req.params);
        const { draft, validation } = await dependencies.routineDraftAssistService.draft(workspaceId, parsed.agentId, req.body);
        res.status(200).json({ draft, validation });
      } catch (error) {
        next(error);
      }
    },
  );

  router.post(
    "/:agentId/routines",
    workspaceSession,
    agentManage,
    validateBody(routineDefinitionBodySchema),
    async (req, res, next) => {
      try {
        const { workspaceId } = res.locals as { workspaceId: string };
        const parsed = agentParamsSchema.parse(req.params);
        const result = await dependencies.routineDefinitionService.createDraft(workspaceId, parsed.agentId, req.body);
        res.status(201).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.patch(
    "/:agentId/routines/:routineId",
    workspaceSession,
    agentManage,
    validateBody(routineDefinitionPatchBodySchema),
    async (req, res, next) => {
      try {
        const { workspaceId } = res.locals as { workspaceId: string };
        const parsed = agentRoutineParamsSchema.parse(req.params);
        const enabledOnly = routineEnabledPatchSchema.safeParse(req.body);
        const result = enabledOnly.success
          ? await dependencies.routineDefinitionService.setEnabled(
              workspaceId,
              parsed.agentId,
              parsed.routineId,
              enabledOnly.data.enabled,
            )
          : await dependencies.routineDefinitionService.updateDraft(
              workspaceId,
              parsed.agentId,
              parsed.routineId,
              req.body,
            );
        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.post("/:agentId/routines/:routineId/validate", workspaceSession, agentRead, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentRoutineParamsSchema.parse(req.params);
      const validation = await dependencies.routineDefinitionService.validate(
        workspaceId,
        parsed.agentId,
        { id: parsed.routineId },
      );
      res.status(200).json({ validation });
    } catch (error) {
      next(error);
    }
  });

  router.delete("/:agentId/routines/:routineId", workspaceSession, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentRoutineParamsSchema.parse(req.params);
      await dependencies.routineDefinitionService.deleteDraft(workspaceId, parsed.agentId, parsed.routineId);
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.put("/:agentId", workspaceSession, agentManage, validateBody(agentBodySchema), async (req, res, next) => {
    try {
      const { workspaceId, accountId } = res.locals as { workspaceId: string; accountId?: string };
      const { authPrincipal } = res.locals as { authPrincipal?: AgentRoutePrincipal };
      const parsed = agentParamsSchema.parse(req.params);
      const current = await dependencies.agentService.resolve(workspaceId, parsed.agentId);
      rejectMachineLaunchSurfaceInput(authPrincipal, req.body);
      const recipientEmails = proposedAgentRecipientEmails(req.body);
      if (recipientEmails
        && recipientEmailChangeMetadata(current.contactRequestDelivery.recipientEmails, recipientEmails)
        && !await holdsWorkspacePermission(dependencies, res, "workspace.notification_recipients.manage")) {
        throw forbidden("Only workspace owners and admins can change notification recipients");
      }
      const { customInstruction, ...liveChanges } = req.body;
      let agent = await dependencies.agentService.get(workspaceId, parsed.agentId);
      if (Object.keys(liveChanges).length > 0) {
        agent = await dependencies.agentService.update(
          workspaceId,
          parsed.agentId,
          dependencies.agentService.withRotatedTokens(current, liveChanges),
        );
        const publicAccessChange = describePublicAccessChange(current, agent);
        if (publicAccessChange) {
          await dependencies.auditService.record({
            accountId: accountId ?? null,
            workspaceId,
            eventType: "agent.public_access.changed",
            eventStatus: "success",
            metadata: { agentId: parsed.agentId, ...publicAccessChange },
          });
        }
        const voiceCallsOffered = { before: current.surfaceSettings.websiteEmbed.voiceCallsOffered, after: agent.surfaceSettings.websiteEmbed.voiceCallsOffered };
        if (voiceCallsOffered.before !== voiceCallsOffered.after) {
          await dependencies.auditService.record({
            accountId: accountId ?? null,
            workspaceId,
            eventType: "website_embed.voice_calls_offered.changed",
            eventStatus: "success",
            metadata: { agentId: parsed.agentId, before: voiceCallsOffered.before, after: voiceCallsOffered.after },
          });
        }
      }
      if (customInstruction !== undefined) {
        agent = await dependencies.agentService.update(workspaceId, parsed.agentId, { customInstruction });
      }
      res.status(200).json({
        ...presentAgentForPrincipal(agent, authPrincipal),
        chatModelReadsImages: await dependencies.chatModelImageReading.readsImages(agent),
        ...(customInstruction === undefined
          ? {}
          : { revisionState: presentRevisionState(await dependencies.agentRevisionService.state(workspaceId, parsed.agentId), true) }),
      });
    } catch (error) {
      next(error);
    }
  });

  // The dashboard renders the logo in an `<img>`, which cannot carry the workspace header.
  router.get("/:agentId/assistant-logo", acceptWorkspaceIdFromQuery, workspaceSession, agentRead, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentParamsSchema.parse(req.params);
      const agent = await dependencies.agentRepository.findByIdAndWorkspaceId(parsed.agentId, workspaceId);
      if (!agent?.logo) {
        throw notFound("Not found");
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

  router.post("/:agentId/assistant-logo", workspaceSession, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentParamsSchema.parse(req.params);
      const current = await dependencies.agentService.resolve(workspaceId, parsed.agentId);
      await runUploadSingle(req, res);
      if (!req.file) {
        throw badRequest("Logo file is required");
      }
      if (!ASSISTANT_LOGO_MIME_TYPES.has(req.file.mimetype)) {
        throw badRequest("Assistant logo must be a PNG, JPEG, WebP, or GIF image");
      }

      const stored = await dependencies.documentStorage.upload({
        workspaceId,
        documentId: `assistant-logo-${parsed.agentId}-${randomUUID()}`,
        filename: req.file.originalname || "assistant-logo",
        mimeType: req.file.mimetype,
        buffer: req.file.buffer,
      });
      const uploadedLogo = {
        bucket: stored.bucket,
        objectPath: stored.objectPath,
        generation: stored.generation ?? null,
        mimeType: req.file.mimetype,
        filename: req.file.originalname || "assistant-logo",
        sizeBytes: stored.sizeBytes,
      };
      const agent = await dependencies.agentService.update(workspaceId, parsed.agentId, {
        logo: uploadedLogo,
      }).catch(async (error: unknown) => {
        await dependencies.documentStorage.delete({
          bucket: uploadedLogo.bucket,
          objectPath: uploadedLogo.objectPath,
          generation: uploadedLogo.generation,
        }).catch((cleanupError: unknown) => {
          dependencies.logger.warn({ err: cleanupError, workspaceId, agentId: parsed.agentId }, "Failed to clean up orphaned assistant logo upload");
        });
        throw error;
      });
      const previousLogo = current.logo;
      if (previousLogo) {
        await dependencies.documentStorage.delete({
          bucket: previousLogo.bucket,
          objectPath: previousLogo.objectPath,
          generation: previousLogo.generation ?? null,
        }).catch((error: unknown) => {
          dependencies.logger.warn({ err: error, workspaceId, agentId: parsed.agentId }, "Failed to delete replaced assistant logo");
        });
      }
      res.status(200).json(agent);
    } catch (error) {
      next(error);
    }
  });

  router.delete("/:agentId/assistant-logo", workspaceSession, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentParamsSchema.parse(req.params);
      const current = await dependencies.agentService.resolve(workspaceId, parsed.agentId);
      const agent = await dependencies.agentService.update(workspaceId, parsed.agentId, {
        logo: null,
      });
      const previousLogo = current.logo;
      if (previousLogo) {
        await dependencies.documentStorage.delete({
          bucket: previousLogo.bucket,
          objectPath: previousLogo.objectPath,
          generation: previousLogo.generation ?? null,
        }).catch((error: unknown) => {
          dependencies.logger.warn({ err: error, workspaceId, agentId: parsed.agentId }, "Failed to delete removed assistant logo");
        });
      }
      res.status(200).json(agent);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:agentId/anonymous-chat-token/rotate", workspaceSession, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentParamsSchema.parse(req.params);
      const current = await dependencies.agentService.resolve(workspaceId, parsed.agentId);
      const agent = await dependencies.agentService.update(
        workspaceId,
        parsed.agentId,
        dependencies.agentService.withRotatedTokens(current, { rotateAnonymousChatToken: true }),
      );
      res.status(200).json(agent);
    } catch (error) {
      next(error);
    }
  });

  router.post("/:agentId/website-embed-token/rotate", requireSurfaceExtension(dependencies.agentSurfaceExtensions, "websiteEmbed"), workspaceSession, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentParamsSchema.parse(req.params);
      const current = await dependencies.agentService.resolve(workspaceId, parsed.agentId);
      const agent = await dependencies.agentService.update(
        workspaceId,
        parsed.agentId,
        dependencies.agentService.withRotatedTokens(current, { rotateWebsiteEmbedToken: true }),
      );
      res.status(200).json(agent);
    } catch (error) {
      next(error);
    }
  });

  router.delete(
    "/:agentId",
    workspaceSession,
    requireWorkspacePermission(dependencies, "workspace.agents.delete", (_req, res) => String(res.locals.workspaceId ?? "")),
    async (req, res, next) => {
      try {
        const { workspaceId } = res.locals as { workspaceId: string };
        const parsed = agentParamsSchema.parse(req.params);
        await dependencies.agentService.delete(workspaceId, parsed.agentId);
        res.status(204).end();
      } catch (error) {
        next(error);
      }
    },
  );

  router.post("/:agentId/default", workspaceSession, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const parsed = agentParamsSchema.parse(req.params);
      const agent = await dependencies.agentService.setDefault(workspaceId, parsed.agentId);
      res.status(200).json(agent);
    } catch (error) {
      next(error);
    }
  });

  return router;
};
