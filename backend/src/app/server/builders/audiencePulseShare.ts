import type { Kysely } from "kysely";

import {
  AUDIENCE_PULSE_SHARE_CREATE_RATE_LIMIT,
  AudiencePulseRefreshRateLimiter,
  AudiencePulseShareService,
  ModelShareSummaryAuditGateway,
  type AudiencePulseShareBrandSource,
} from "../../../modules/audiencePulse/composition.js";
import { resolveAgentDisplayName } from "../../../modules/agents/public.js";
import type { AudiencePulsePort } from "../../../modules/audiencePulse/contracts.js";
import { AudiencePulseShareRepository } from "../../../db/repositories/audiencePulseShareRepository.js";
import type { AgentRepositoryPort } from "../../../db/repositories/agentRepository.js";
import { createRewriteTierStructuredInferenceFactory } from "../../../shared/infra/llm/contextualGateways.js";
import type { DB } from "../../../shared/infra/kysely/schema.js";

type AudiencePulseShareBuilderInput = {
  kysely: Kysely<DB>;
  audiencePulse: Pick<AudiencePulsePort, "read">;
  agentRepository: Pick<AgentRepositoryPort, "findDefaultByWorkspaceId">;
  llmCapabilityResolver: Parameters<typeof createRewriteTierStructuredInferenceFactory>[0]["resolver"];
  usageEventRecorder: Parameters<typeof createRewriteTierStructuredInferenceFactory>[1];
  auditService: ConstructorParameters<typeof AudiencePulseShareService>[0]["auditService"];
  telemetryService: ConstructorParameters<typeof AudiencePulseShareService>[0]["telemetryService"];
  logger: ConstructorParameters<typeof AudiencePulseShareService>[0]["logger"];
  abuseControlService: ConstructorParameters<typeof AudiencePulseRefreshRateLimiter>[0]["abuseControlService"];
};

/** A page is branded with the workspace's default agent: its name and, when it has one, its logo. */
const defaultAgentBrand = (
  agentRepository: AudiencePulseShareBuilderInput["agentRepository"],
): AudiencePulseShareBrandSource => ({
  async read(workspaceId) {
    const agent = await agentRepository.findDefaultByWorkspaceId(workspaceId);
    return agent
      ? { agentId: agent.id, name: resolveAgentDisplayName({ agentName: agent.name }), hasLogo: Boolean(agent.logo) }
      : null;
  },
});

/**
 * One assembly for share links. The saved report is read through the Pulse port, which a share
 * never refreshes; the one model call, the review of the summary, resolves the cheap rewrite tier
 * and threads the usage recorder.
 */
export const buildAudiencePulseShareService = (input: AudiencePulseShareBuilderInput): AudiencePulseShareService =>
  new AudiencePulseShareService({
    pulse: input.audiencePulse,
    store: new AudiencePulseShareRepository(input.kysely),
    summaryAudit: new ModelShareSummaryAuditGateway({
      inferenceFactory: createRewriteTierStructuredInferenceFactory(
        { resolver: input.llmCapabilityResolver },
        input.usageEventRecorder,
      ),
    }),
    brandSource: defaultAgentBrand(input.agentRepository),
    createRateLimit: new AudiencePulseRefreshRateLimiter({
      abuseControlService: input.abuseControlService,
      auditService: input.auditService,
      policy: AUDIENCE_PULSE_SHARE_CREATE_RATE_LIMIT,
    }),
    auditService: input.auditService,
    telemetryService: input.telemetryService,
    logger: input.logger,
  });
