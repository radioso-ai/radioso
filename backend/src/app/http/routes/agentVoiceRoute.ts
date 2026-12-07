import type { Router } from "express";

import type { AppDependencies } from "../../server/types.js";
import {
  requireRestAgentChannelCredential,
  type AgentChannelCredentialLocals,
} from "../middleware/requireAgentChannelCredential.js";
import {
  agentChannelVoiceRateLimiters,
  createAgentChannelSourceRateLimiter,
  type AgentChannelRateLimiterDependencies,
} from "../middleware/agentChannelRateLimiter.js";
import { onSuccessfulHttpResponse } from "../middleware/httpResponseCompletion.js";
import { registerOpenAiCompletionsRoute } from "../../../modules/voiceChannel/public.js";

type AgentVoiceRouteDependencies = AgentChannelRateLimiterDependencies
  & Pick<AppDependencies, "accessGrantService" | "agentRepository" | "logger" | "voiceTurns" | "voiceRuntimeCredentials">;

const grantOf = (locals: object) => (locals as AgentChannelCredentialLocals).agentChannelGrant;

/**
 * Mounts the voice vendor adapters behind the REST agent channel's credential: a voice runtime
 * holds an `agent-api` credential for one agent. Its turns spend the source budget every agent
 * channel request does. On the credential Radioso minted for the agent's maintained vendor agent,
 * they then spend the workspace's voice budget rather than the credential's, which every concurrent
 * call on it would share; any other credential keeps its agent chat budgets.
 */
export const registerAgentVoiceRoutes = (router: Router, dependencies: AgentVoiceRouteDependencies): void => {
  registerOpenAiCompletionsRoute(router, {
    turns: dependencies.voiceTurns,
    logger: dependencies.logger,
    admission: {
      handlers: [
        createAgentChannelSourceRateLimiter(dependencies),
        requireRestAgentChannelCredential(dependencies),
        ...agentChannelVoiceRateLimiters(dependencies, dependencies.voiceRuntimeCredentials),
      ],
      callerOf: (res) => {
        const grant = grantOf(res.locals);
        return { workspaceId: grant.workspaceId, agentId: grant.agentId };
      },
      onTurnAccepted: (res) => {
        const grant = grantOf(res.locals);
        onSuccessfulHttpResponse(res, () => dependencies.accessGrantService.recordAgentChannelChatSucceeded({ grant }));
      },
    },
  });
};
