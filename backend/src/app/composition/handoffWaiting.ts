import type { ActionRequestRepository } from "../../db/repositories/actionRequestRepository.js";
import { ConversationHandoffFollowUpReader } from "../../modules/chat/composition.js";
import type { UsageEventRecorder } from "../../shared/domain/usageEventRecorder.js";
import {
  PostgresWorkspaceAccountLookup,
  resolveSlackEscalation,
  SlackChannelBindingRepository,
  SlackInstallationRepository,
} from "../../modules/slack/public.js";
import type { Database } from "../../shared/infra/database.js";
import type { ModelInferencePipeline } from "../../shared/infra/llm/modelInferencePipeline.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import { LlmHandoffWaitingMessageGenerator } from "../../shared/services/handoffWaitingMessageGenerator.js";
import { buildContactDeliveryResolver } from "./contactDelivery.js";

/**
 * What a chat service needs to word the line a visitor gets while a conversation waits for a
 * person: the model that writes it, and the hand-off route that decides what it may promise.
 */
export const buildHandoffWaiting = (
  input: {
    database: Database;
    llmRegistry: { createRewriteInferencePipeline(recorder?: UsageEventRecorder): ModelInferencePipeline };
    usageEventRecorder?: UsageEventRecorder;
    metricsRegistry?: Pick<MetricsRegistry, "incrementCounter"> | null;
  },
  requests: ActionRequestRepository,
) => {
  const slack = {
    installations: new SlackInstallationRepository(input.database.kysely),
    workspaceAccounts: new PostgresWorkspaceAccountLookup(input.database.kysely),
    bindings: new SlackChannelBindingRepository(input.database.kysely),
  };
  return {
    handoffWaitingMessageGenerator: new LlmHandoffWaitingMessageGenerator(
      input.llmRegistry.createRewriteInferencePipeline(input.usageEventRecorder),
    ),
    handoffFollowUpReader: new ConversationHandoffFollowUpReader(
      requests,
      buildContactDeliveryResolver(input.database, input.metricsRegistry),
      { isConfigured: async (workspaceId) => (await resolveSlackEscalation(slack, workspaceId)).configured },
    ),
  };
};
