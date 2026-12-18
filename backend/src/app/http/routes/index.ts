import { Router } from "express";

import { readBuildIdentity } from "../../config/buildIdentity.js";
import type { AppDependencies } from "../../server/types.js";
import { createAccountRoutes } from "./accountRoutes.js";
import { createAccountUserRoutes } from "./accountUserRoutes.js";
import { createAccountVoiceRecordingRoutes } from "./accountVoiceRecordingRoutes.js";
import { createAuthRoutes } from "./authRoutes.js";
import { createConversationActivityRoutes } from "./conversationActivityRoutes.js";
import { createConversationOwnershipRoutes } from "./conversationOwnershipRoutes.js";
import { createConversationImageRoutes } from "./conversationImageRoutes.js";
import { createConversationRecordingRoutes } from "./conversationRecordingRoutes.js";
import { createDeliveryFailureRoutes } from "./deliveryFailureRoutes.js";
import { createNotificationDeliveryRoutes } from "./notificationDeliveryRoutes.js";
import { createHeldReplyRoutes } from "./heldReplyRoutes.js";
import { createContextVariableRoutes } from "./contextVariableRoutes.js";
import { createDecisionRoutes } from "./decisionRoutes.js";
import { createDecisionsQueryRoutes } from "./decisionsQueryRoutes.js";
import { createAssistantRoutes } from "./assistantRoutes.js";
import { createAgentRoutes } from "./agentRoutes.js";
import { createAgentExternalSkillsRoutes } from "./agentExternalSkillsRoutes.js";
import { createAgentBundleRoutes } from "./agentBundleRoutes.js";
import { createAgentPublicIdentityRoutes } from "./agentPublicIdentityRoutes.js";
import { createDocumentRoutes } from "./documentRoutes.js";
import { createHistoryAttributeRoutes } from "./historyAttributeRoutes.js";
import { createHistoryRoutes } from "./historyRoutes.js";
import { createMetricsRoutes } from "./metricsRoutes.js";
import { createObservabilityRoutes } from "./observabilityRoutes.js";
import { createPrivacyRoutes } from "./privacyRoutes.js";
import { createSettingsRoutes } from "./settingsRoutes.js";
import { createSettingsCredentialsRoutes } from "./settingsCredentialsRoutes.js";
import { createSettingsLlmModelsRoutes } from "./settingsLlmModelsRoutes.js";
import { createSettingsWebhookDestinationRoutes } from "./settingsWebhookDestinationRoutes.js";
import { createSettingsApiConnectionRoutes } from "./settingsApiConnectionRoutes.js";
import { createWorkspaceRoutes } from "./workspaceRoutes.js";
import { createWorkspaceEventRoutes } from "./workspaceEventLogRoutes.js";
import { createWorkspaceEventSubscriptionRoutes } from "./workspaceEventSubscriptionRoutes.js";
import { createOauthConnectionRoutes } from "./oauthConnectionRoutes.js";
import { createCustomerEmailConnectionRoutes } from "./customerEmailConnectionRoutes.js";
import { createSlackConnectionRoutes } from "./slackConnectionRoutes.js";
import { createEmailChannelRoutes } from "./emailChannelRoutes.js";
import { createEmailSkillRoutes } from "./emailSkillRoutes.js";
import { createWebhookSkillRoutes } from "./webhookSkillRoutes.js";
import { createSlackSkillRoutes } from "./slackSkillRoutes.js";
import { createAgentSkillRoutes } from "./agentSkillRoutes.js";
import { createEmailSkillActivityRoutes } from "./emailSkillActivityRoutes.js";
import { createRetrievalRoutes } from "./retrievalRoutes.js";
import { createConnectorRoutes } from "../../../modules/connectors/http/connectorRoutes.js";
import { createPublicChatRoutes } from "./publicChatRoutes.js";
import { REPLY_IMAGE_ROUTE_PATH } from "./replyImageAddress.js";
import { createReplyImageRoutes } from "./replyImageRoutes.js";
import { createSkillRoutes } from "./skillRoutes.js";
import { createEvalRoutes } from "../../../modules/eval/composition.js";
import { createCopilotRoutes } from "../../../modules/operatorCopilot/routes.js";
import { createOnboardingRoutes } from "./onboardingRoutes.js";
import { createApiAccessRoutes } from "./apiAccessRoutes.js";
import { createOperatorMcpSetupRoutes } from "../../../modules/operatorMcpSetup/routes.js";
import { createOperatorMcpDashboardRoutes } from "../../../modules/operatorMcpAuthorization/dashboardRoutes.js";
import { createAgentDiscoveryRoutes } from "../../../modules/agentDiscovery/public.js";
import { createOperatorMcpDiscoveryRoutes, createOperatorMcpOauthRoutes } from "../../../modules/operatorMcpAuthorization/routes.js";
import { createOperatorMcpInternalRoutes } from "../../../modules/operatorCopilot/mcpRoutes.js";
import { createTestChatImageRoutes } from "./testChatImageRoutes.js";
import { createTestExecutionRoutes } from "./testExecutionRoutes.js";
import { createTestChatVoiceSessionRoutes } from "./testChatVoiceSessionRoute.js";
import { createNotificationRecipientConfirmationRoutes } from "./notificationRecipientConfirmationRoutes.js";
import { createNoticeReceiptRoutes } from "./noticeReceiptRoutes.js";
import { createNotificationDeliveryWebhookRoutes } from "./notificationDeliveryWebhookRoutes.js";

type ApiRouteMount = {
  path: string;
  createRouter: (dependencies: AppDependencies) => Router;
};

/**
 * The public API's mount table. The route-policy contract inspects every router here
 * and every application contribution, then discovers authentication structurally.
 */
export const createApiRouteMounts = (_dependencies: AppDependencies): readonly ApiRouteMount[] => [
  { path: "/.well-known", createRouter: createOperatorMcpDiscoveryRoutes },
  { path: "/.well-known", createRouter: createAgentDiscoveryRoutes },
  { path: "/api/v1/auth", createRouter: createAuthRoutes },
  { path: "/api/v1", createRouter: createNotificationRecipientConfirmationRoutes },
  { path: "/api/v1", createRouter: createNoticeReceiptRoutes },
  { path: "/api/connectors/email", createRouter: createNotificationDeliveryWebhookRoutes },
  { path: "/api/v1/account", createRouter: createAccountRoutes },
  { path: "/api/v1/account", createRouter: createAccountUserRoutes },
  { path: "/api/v1/account", createRouter: createAccountVoiceRecordingRoutes },
  { path: "/api/v1/account", createRouter: createApiAccessRoutes },
  { path: "/api/v1", createRouter: createOperatorMcpSetupRoutes },
  { path: "/api/v1", createRouter: createOperatorMcpDashboardRoutes },
  { path: "/api/v1/operator-mcp/oauth", createRouter: createOperatorMcpOauthRoutes },
  { path: "/api/v1/internal/operator-copilot/mcp", createRouter: createOperatorMcpInternalRoutes },
  { path: "/api/v1/workspace/events", createRouter: createWorkspaceEventRoutes },
  { path: "/api/v1/workspace/event-subscriptions", createRouter: createWorkspaceEventSubscriptionRoutes },
  { path: "/api/v1/workspace", createRouter: createWorkspaceRoutes },
  { path: "/api/v1", createRouter: createOauthConnectionRoutes },
  { path: "/api/v1", createRouter: createCustomerEmailConnectionRoutes },
  { path: "/api/v1", createRouter: createSlackConnectionRoutes },
  { path: "/api/v1", createRouter: createEmailChannelRoutes },
  { path: "/api/v1", createRouter: createEmailSkillActivityRoutes },
  { path: "/api/v1/agents", createRouter: createAgentRoutes },
  {
    path: "/api/v1/agents",
    createRouter: (appDependencies) => createTestExecutionRoutes({
      ...appDependencies,
      evalSnapshotService: appDependencies.evalSnapshotService,
    }),
  },
  { path: "/api/v1/agents", createRouter: createTestChatVoiceSessionRoutes },
  { path: "/api/v1/agents", createRouter: createTestChatImageRoutes },
  { path: "/api/v1", createRouter: createContextVariableRoutes },
  { path: "/api/v1/agents", createRouter: createDecisionRoutes },
  { path: "/api/v1/decisions", createRouter: createDecisionsQueryRoutes },
  { path: "/api/v1/agents", createRouter: createAgentBundleRoutes },
  { path: "/api/v1/agents", createRouter: createAgentPublicIdentityRoutes },
  { path: "/api/v1/agents", createRouter: createAgentExternalSkillsRoutes },
  { path: "/api/v1/agents", createRouter: createEmailSkillRoutes },
  { path: "/api/v1/agents", createRouter: createWebhookSkillRoutes },
  { path: "/api/v1/agents", createRouter: createSlackSkillRoutes },
  { path: "/api/v1/agents", createRouter: createAgentSkillRoutes },
  { path: "/api/v1/assistant", createRouter: createAssistantRoutes },
  { path: "/api/v1/copilot", createRouter: createCopilotRoutes },
  { path: "/api/v1/onboarding", createRouter: createOnboardingRoutes },
  { path: "/api/v1/conversations", createRouter: createConversationActivityRoutes },
  { path: "/api/v1/conversations", createRouter: createConversationOwnershipRoutes },
  { path: "/api/v1/conversations", createRouter: createConversationRecordingRoutes },
  { path: "/api/v1/conversations", createRouter: createConversationImageRoutes },
  { path: "/api/v1/delivery-failures", createRouter: createDeliveryFailureRoutes },
  { path: "/api/v1/notification-deliveries", createRouter: createNotificationDeliveryRoutes },
  { path: "/api/v1", createRouter: createHeldReplyRoutes },
  { path: "/api/v1/history", createRouter: createHistoryRoutes },
  { path: "/api/v1/history", createRouter: createHistoryAttributeRoutes },
  { path: "/api/v1/observability", createRouter: createObservabilityRoutes },
  { path: "/api/v1/privacy", createRouter: createPrivacyRoutes },
  { path: "/api/v1/retrieval", createRouter: createRetrievalRoutes },
  { path: "/api/v1/skills", createRouter: createSkillRoutes },
  { path: "/api/v1/settings", createRouter: createSettingsRoutes },
  { path: "/api/v1/settings/credentials", createRouter: createSettingsCredentialsRoutes },
  { path: "/api/v1/settings/llm-models", createRouter: createSettingsLlmModelsRoutes },
  { path: "/api/v1/settings/webhook-destinations", createRouter: createSettingsWebhookDestinationRoutes },
  { path: "/api/v1/settings/api-connections", createRouter: createSettingsApiConnectionRoutes },
  { path: "/api/v1/connectors", createRouter: createConnectorRoutes },
  { path: "/api/v1/document", createRouter: createDocumentRoutes },
  {
    path: "/api/v1/evals",
    createRouter: (appDependencies) => createEvalRoutes({
      ...appDependencies,
      snapshotService: appDependencies.evalSnapshotService,
      messageCaseService: appDependencies.evalMessageCaseService,
      caseService: appDependencies.evalCaseService,
      runService: appDependencies.evalRunService,
      revisionEvalRunService: appDependencies.revisionEvalRunService,
      suiteService: appDependencies.evalSuiteService,
      logger: appDependencies.logger,
    }),
  },
  { path: "/api/v1/public/chat", createRouter: createPublicChatRoutes },
  { path: REPLY_IMAGE_ROUTE_PATH, createRouter: createReplyImageRoutes },
];

export const createApiRouter = (dependencies: AppDependencies): Router => {
  const router = Router();

  router.get("/health", (_req, res) => {
    res.status(200).json({ status: "ok", ...readBuildIdentity(dependencies.env) });
  });
  if (dependencies.env.METRICS_ENABLED) {
    if (!dependencies.metricsRegistry || !dependencies.env.METRICS_AUTH_TOKEN) {
      throw new Error("Metrics exposure requires a registry and METRICS_AUTH_TOKEN");
    }

    router.use(
      dependencies.env.METRICS_PATH,
      createMetricsRoutes(dependencies.metricsRegistry, dependencies.env.METRICS_AUTH_TOKEN),
    );
  }
  for (const mount of createApiRouteMounts(dependencies)) {
    router.use(mount.path, mount.createRouter(dependencies));
  }
  for (const mount of dependencies.applicationRouteMounts) {
    router.use(mount.path, mount.createRouter(dependencies));
  }
  router.use("/api/connectors", dependencies.connectorRegistry.getRouter());

  return router;
};
