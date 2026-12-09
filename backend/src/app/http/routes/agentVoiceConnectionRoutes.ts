import type { Router } from "express";
import { z } from "zod";

import type { AppDependencies } from "../../server/types.js";
import { AppError } from "../../../shared/domain/errors.js";
import {
  VoiceRuntimeConnectionError,
  type VoiceRuntimeConnectionActor,
  type VoiceRuntimeConnectionFailure,
} from "../../../modules/voiceChannel/public.js";
import { requireApiAccessCsrf } from "../middleware/requireApiAccessCsrf.js";
import { requireWorkspacePermission } from "../middleware/requirePermission.js";
import { requireWorkspaceSession } from "../middleware/requireWorkspaceSession.js";
import { validateBody } from "../middleware/validate.js";

type AgentVoiceConnectionRouteDependencies = Parameters<typeof requireWorkspaceSession>[0]
  & Parameters<typeof requireWorkspacePermission>[0]
  & Pick<AppDependencies, "voiceRuntimeConnections">;

const agentParamsSchema = z.object({ agentId: z.string().uuid() });
const voiceChannelSwitchSchema = z.object({ enabled: z.boolean() }).strict();

/**
 * Each way a Connect can fail, as the answer the Voice card reads. The code is the contract; the
 * card writes its own words for each.
 */
const FAILURE_ANSWERS: Readonly<Record<VoiceRuntimeConnectionFailure, { status: number; code: string; message: string }>> = {
  agent_not_found: { status: 404, code: "not_found", message: "Agent not found" },
  connection_busy: {
    status: 409,
    code: "voice_connection_busy",
    message: "Another Connect or Disconnect of this agent's voice runtime is running; try again when it finishes",
  },
  connection_unavailable: {
    status: 503,
    code: "voice_connection_unavailable",
    message: "This deployment's APP_BASE_URL is unset or not reachable from the public internet, so a voice vendor cannot reach it",
  },
  vendor_key_missing: { status: 409, code: "voice_vendor_key_missing", message: "Store the voice vendor's API key under Settings → Providers first" },
  vendor_key_unreadable: {
    status: 409,
    code: "voice_vendor_key_unreadable",
    message: "The stored voice vendor key cannot be decrypted; enter it again under Settings → Providers",
  },
  vendor_key_rejected: { status: 422, code: "voice_vendor_key_rejected", message: "The voice vendor does not accept the stored API key" },
  vendor_key_lacks_agents_permission: {
    status: 422,
    code: "voice_vendor_key_lacks_agents_permission",
    message: "The stored API key may not manage the voice vendor's agents",
  },
  vendor_unreachable: { status: 503, code: "voice_vendor_unreachable", message: "The voice vendor did not answer; try again" },
  vendor_failed: { status: 502, code: "voice_vendor_failed", message: "The voice vendor would not set up the agent" },
  platform_unavailable: {
    status: 409,
    code: "voice_platform_unavailable",
    message: "This workspace's plan no longer includes voice on Radioso's account; check Plan & usage",
  },
};

const answerFor = (error: unknown): unknown => {
  if (!(error instanceof VoiceRuntimeConnectionError)) return error;
  const answer = FAILURE_ANSWERS[error.reason];
  return new AppError(answer.status, answer.code, answer.message);
};

const actorOf = (locals: { accountId?: string; userId?: string }): VoiceRuntimeConnectionActor => ({
  accountId: locals.accountId ?? null,
  userId: locals.userId ?? null,
});

/**
 * The agent's managed voice runtime, for the Voice card: its status, Connect (create or repair the
 * vendor agent Radioso maintains, and bind it), Disconnect, and the voice channel switch, which
 * connects first when it turns voice on with no runtime bound. Dashboard sessions only, with the
 * agent manage permission: Connect issues an access grant and Disconnect revokes one.
 */
export const registerAgentVoiceConnectionRoutes = (router: Router, dependencies: AgentVoiceConnectionRouteDependencies): void => {
  const workspaceSession = requireWorkspaceSession(dependencies);
  const agentManage = requireWorkspacePermission(dependencies, "workspace.agents.manage");
  const path = "/:agentId/voice/connection";

  router.get(path, workspaceSession, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const { agentId } = agentParamsSchema.parse(req.params);
      res.status(200).json(await dependencies.voiceRuntimeConnections.status({ workspaceId, agentId }));
    } catch (error) {
      next(answerFor(error));
    }
  });

  router.post(path, workspaceSession, requireApiAccessCsrf, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const { agentId } = agentParamsSchema.parse(req.params);
      const actor = actorOf(res.locals as { accountId?: string; userId?: string });
      res.status(200).json(await dependencies.voiceRuntimeConnections.connect({ workspaceId, agentId, actor }));
    } catch (error) {
      next(answerFor(error));
    }
  });

  router.put("/:agentId/voice/channel", workspaceSession, requireApiAccessCsrf, agentManage, validateBody(voiceChannelSwitchSchema), async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const { agentId } = agentParamsSchema.parse(req.params);
      const { enabled } = req.body as z.infer<typeof voiceChannelSwitchSchema>;
      const actor = actorOf(res.locals as { accountId?: string; userId?: string });
      res.status(200).json(await dependencies.voiceRuntimeConnections.switchChannel({ workspaceId, agentId, actor, enabled }));
    } catch (error) {
      next(answerFor(error));
    }
  });

  router.delete(path, workspaceSession, requireApiAccessCsrf, agentManage, async (req, res, next) => {
    try {
      const { workspaceId } = res.locals as { workspaceId: string };
      const { agentId } = agentParamsSchema.parse(req.params);
      const actor = actorOf(res.locals as { accountId?: string; userId?: string });
      res.status(200).json(await dependencies.voiceRuntimeConnections.disconnect({ workspaceId, agentId, actor }));
    } catch (error) {
      next(answerFor(error));
    }
  });
};
