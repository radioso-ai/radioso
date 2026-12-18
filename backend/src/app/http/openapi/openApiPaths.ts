import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import type { OpenApiSchemas, OpenApiSecurity } from "./openApiRegistry.js";
import { registerSystemPaths } from "./paths/systemPaths.js";
import {
  registerAssistantAuthenticatedChatPaths,
  registerAssistantFeedbackPaths,
  registerAssistantPublicChatPaths,
  registerAssistantSessionPaths,
} from "./paths/assistantPaths.js";
import { registerAuthPaths } from "./paths/authPaths.js";
import { registerAccountManagementPaths, registerAccountSessionPaths } from "./paths/accountPaths.js";
import { registerWorkspacePaths } from "./paths/workspacePaths.js";
import { registerSettingsPaths } from "./paths/settingsPaths.js";
import { registerApiConnectionsPaths } from "./paths/apiConnectionsPaths.js";
import { registerAgentsPaths } from "./paths/agentsPaths.js";
import { registerRetrievalAnswerPaths, registerRetrievalSearchPaths } from "./paths/retrievalPaths.js";
import { registerSkillsPaths } from "./paths/skillsPaths.js";
import { registerExternalSkillsPaths } from "./paths/externalSkillsPaths.js";
import { registerOauthConnectionPaths } from "./paths/oauthConnectionPaths.js";
import { registerCustomerEmailPaths } from "./paths/customerEmailPaths.js";
import { registerSlackPaths } from "./paths/slackPaths.js";
import { registerEmailChannelPaths } from "./paths/emailChannelPaths.js";
import { registerWebhookSkillsPaths } from "./paths/webhookSkillsPaths.js";
import { registerSlackSkillsPaths } from "./paths/slackSkillsPaths.js";
import { registerAgentSkillsPaths } from "./paths/agentSkillsPaths.js";
import { registerAgentWizardPaths } from "./paths/agentWizardPaths.js";
import { registerDocumentsPaths } from "./paths/documentsPaths.js";
import { registerDocumentChunksPaths } from "./paths/documentChunksPaths.js";
import { registerDocumentViewPaths } from "./paths/documentViewPaths.js";
import { registerWebsiteRecrawlPaths } from "./paths/websiteRecrawlPaths.js";
import { registerHistoryPaths } from "./paths/historyPaths.js";
import { registerHistoryAttributePaths } from "./paths/historyAttributePaths.js";
import { registerHistoryConsentPaths } from "./paths/historyConsentPaths.js";
import { registerHistoryContactPaths } from "./paths/historyContactPaths.js";
import { registerPrivacyPaths } from "./paths/privacyPaths.js";
import { registerConversationActivityPaths } from "./paths/conversationActivityPaths.js";
import { registerConversationOwnershipPaths } from "./paths/conversationOwnershipPaths.js";
import { registerConversationRecordingPaths } from "./paths/conversationRecordingPaths.js";
import { registerVisitorImagePaths } from "./paths/visitorImagePaths.js";
import { registerAccountVoiceRecordingPaths } from "./paths/accountVoiceRecordingPaths.js";
import { registerAgentVoiceConnectionPaths } from "./paths/agentVoiceConnectionPaths.js";
import { registerDeliveryFailurePaths } from "./paths/deliveryFailurePaths.js";
import { registerNotificationDeliveryPaths } from "./paths/notificationDeliveryPaths.js";
import { registerHeldReplyPaths } from "./paths/heldReplyPaths.js";
import { registerDecisionPaths } from "./paths/decisionPaths.js";
import { registerConnectorsPaths } from "./paths/connectorsPaths.js";
import { registerQualityPaths } from "./paths/qualityPaths.js";
import { registerEvalPaths } from "./paths/evalPaths.js";
import { registerAgentDiscoveryPaths } from "./paths/agentDiscoveryPaths.js";
import { registerMcpConversePaths } from "./paths/mcpConversePaths.js";
import { registerContextVariablePaths } from "./paths/contextVariablePaths.js";
import { registerAudiencePulsePaths } from "./paths/audiencePulsePaths.js";
import { registerCopilotPaths } from "./paths/copilotPaths.js";
import { registerOnboardingPaths } from "./paths/onboardingPaths.js";
import { registerWorkspaceEventsPaths } from "./paths/workspaceEventsPaths.js";
import { registerWorkspaceEventLogPaths } from "./paths/workspaceEventLogPaths.js";
import { registerWorkspaceEventSubscriptionPaths } from "./paths/workspaceEventSubscriptionPaths.js";
import { registerApiAccessPaths } from "./paths/apiAccessPaths.js";
import { registerOperatorMcpPaths } from "./paths/operatorMcpPaths.js";
import { registerTestExecutionPaths } from "./paths/testExecutionPaths.js";
import { registerReplyImagePaths } from "./paths/replyImagePaths.js";

export const registerOpenApiPaths = (
  registry: OpenAPIRegistry,
  schemas: OpenApiSchemas,
  security: OpenApiSecurity,
) => {
  registerSystemPaths(registry, schemas, security);
  registerAssistantSessionPaths(registry, schemas, security);
  registerAuthPaths(registry, schemas, security);
  registerAccountManagementPaths(registry, schemas, security);
  registerAccountSessionPaths(registry, schemas, security);
  registerApiAccessPaths(registry, schemas, security);
  registerOperatorMcpPaths(registry, schemas, security);
  registerWorkspacePaths(registry, schemas, security);
  registerSettingsPaths(registry, schemas, security);
  registerApiConnectionsPaths(registry, schemas, security);
  registerAgentsPaths(registry, schemas, security);
  registerAgentVoiceConnectionPaths(registry, schemas, security);
  registerAgentWizardPaths(registry, schemas, security);
  registerContextVariablePaths(registry, schemas, security);
  registerRetrievalSearchPaths(registry, schemas, security);
  registerSkillsPaths(registry, schemas, security);
  registerExternalSkillsPaths(registry, schemas, security);
  registerOauthConnectionPaths(registry, schemas, security);
  registerCustomerEmailPaths(registry, schemas, security);
  registerSlackPaths(registry, schemas, security);
  registerEmailChannelPaths(registry, schemas, security);
  registerWebhookSkillsPaths(registry, schemas, security);
  registerSlackSkillsPaths(registry, schemas, security);
  registerAgentSkillsPaths(registry, schemas, security);
  registerNotificationDeliveryPaths(registry, schemas, security);
  const eventLog = registerWorkspaceEventLogPaths(registry, schemas, security);
  registerWorkspaceEventSubscriptionPaths(registry, schemas, security, eventLog.WorkspaceEventSchema);
  registerRetrievalAnswerPaths(registry, schemas, security);
  registerDocumentsPaths(registry, schemas, security);
  registerWebsiteRecrawlPaths(registry, schemas, security);
  registerDocumentChunksPaths(registry, schemas, security);
  registerDocumentViewPaths(registry, schemas, security);
  registerAssistantAuthenticatedChatPaths(registry, schemas, security);
  registerAssistantFeedbackPaths(registry, schemas, security);
  registerHistoryPaths(registry, schemas, security);
  registerHistoryConsentPaths(registry, schemas, security);
  registerHistoryAttributePaths(registry, schemas, security);
  registerHistoryContactPaths(registry, schemas, security);
  registerPrivacyPaths(registry, schemas, security);
  registerConversationActivityPaths(registry, schemas, security);
  registerConversationOwnershipPaths(registry, schemas, security);
  registerConversationRecordingPaths(registry, schemas, security);
  registerVisitorImagePaths(registry, schemas, security);
  registerAccountVoiceRecordingPaths(registry, schemas, security);

  registerDeliveryFailurePaths(registry, schemas, security);
  registerHeldReplyPaths(registry, schemas, security);
  registerDecisionPaths(registry, schemas, security);
  registerConnectorsPaths(registry, schemas, security);
  registerQualityPaths(registry, schemas, security);
  registerAudiencePulsePaths(registry, schemas, security);
  registerCopilotPaths(registry, schemas, security);
  registerOnboardingPaths(registry, schemas, security);
  const evalSchemas = registerEvalPaths(registry, schemas, security);
  registerTestExecutionPaths(registry, security, evalSchemas.EvalSnapshotSchema, schemas);
  registerMcpConversePaths(registry, schemas, security);
  registerAgentDiscoveryPaths(registry, schemas);
  registerAssistantPublicChatPaths(registry, schemas, security);
  registerReplyImagePaths(registry, schemas);
  registerWorkspaceEventsPaths(registry, schemas, security);
};
