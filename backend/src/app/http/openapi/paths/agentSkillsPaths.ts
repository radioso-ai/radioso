import { z } from "zod";
import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import type { OpenApiSchemas, OpenApiSecurity } from "../openApiRegistry.js";
import { contactDeliveryRoutes } from "../../../../shared/domain/contactDeliveryRoute.js";
import { noticeTestBodySchema } from "../../routes/agentSkillRoutes.js";

const AgentParams = z.object({ agentId: z.string().uuid() });
const AgentSkillParams = AgentParams.extend({ skillId: z.string().uuid() });
const InvocationModeSchema = z.enum(["default_answer", "routine_named", "agent_selectable"]);
const CapabilityIdSchema = z.enum(["retrieve", "mcp_tool", "email", "slack_post", "webhook_call", "notify", "api_request"]);

const AgentSkillTargetSchema = z.object({
  kind: z.string(),
  id: z.string().uuid().nullable(),
});

const AgentSkillCreateSchema = z.object({
  name: z.string(),
  capability: CapabilityIdSchema,
  target: AgentSkillTargetSchema,
  config: z.record(z.string(), z.unknown()).default({}),
  invocationMode: InvocationModeSchema.default("routine_named"),
  enabled: z.boolean().default(true),
});

const AgentSkillUpdateSchema = z.object({
  target: AgentSkillTargetSchema.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  replaceConfig: z.record(z.string(), z.unknown()).optional(),
  invocationMode: InvocationModeSchema.optional(),
  enabled: z.boolean().optional(),
});

const AgentSkillSchema = z.object({
  id: z.string().uuid(),
  workspaceId: z.string().uuid(),
  agentId: z.string().uuid(),
  name: z.string(),
  capability: CapabilityIdSchema,
  storedKind: z.string(),
  target: AgentSkillTargetSchema,
  config: z.record(z.string(), z.unknown()),
  invocationMode: InvocationModeSchema,
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const CapabilityTargetSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.string().optional(),
});

const CapabilitySettingsFieldUsageCapSchema = z.object({
  raisedByKey: z.string(),
  floor: z.number(),
  ceiling: z.number(),
  notice: z.string(),
});

const CapabilitySettingsFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(["boolean", "number", "text", "textarea", "select", "string_list", "source_scope", "metadata_rules"]),
  help: z.string().optional(),
  dependsOnKey: z.string().optional(),
  options: z.array(z.object({
    value: z.string(),
    label: z.string(),
  })).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  usageCap: CapabilitySettingsFieldUsageCapSchema.optional(),
  group: z.string().optional(),
  advanced: z.boolean().optional(),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

const CapabilitySchema = z.object({
  id: CapabilityIdSchema,
  storedKind: z.string(),
  targetKind: z.string(),
  requiresTarget: z.boolean(),
  inputSchema: z.union([
    z.object({ source: z.literal("discovered") }),
    z.object({ source: z.literal("static"), schema: z.record(z.string(), z.unknown()) }),
  ]),
  settingsFields: z.array(CapabilitySettingsFieldSchema),
  outcomeVocabulary: z.array(z.string()),
  supportedInvocationModes: z.array(InvocationModeSchema),
  defaultInvocationMode: InvocationModeSchema.optional(),
  executorAdapter: z.string(),
  targets: z.array(CapabilityTargetSchema),
  available: z.boolean(),
  unavailableReason: z.literal("no_connection").nullable(),
});

const NotificationRecipientSchema = z.object({
  email: z.string().email(),
  state: z.enum([
    "confirmed",
    "grandfathered",
    "waiting_for_confirmation",
    "revoked",
    "suppressed",
    "confirmation_not_required",
  ]),
});

const OperatorNoticeDestinationSchema = z.object({
  skillName: z.string().nullable().describe("The notify skill that sends the notice; null for the default destination."),
  via: z.enum(contactDeliveryRoutes)
    .describe("Which rule picked the recipients."),
  recipientEmails: z.array(z.string()),
  recipients: z.array(NotificationRecipientSchema)
    .describe("Recipient addresses with their effective confirmation or suppression state."),
  recipientsFromWorkspaceOwner: z.boolean()
    .describe("The emails are the workspace owner's because the route lists no recipients of its own."),
  webhookConfigured: z.boolean().describe("A webhook also receives the notice. Its URL is never returned."),
});

const OperatorNoticeDestinationsResponseSchema = z.object({
  default: OperatorNoticeDestinationSchema,
  skills: z.array(OperatorNoticeDestinationSchema),
  dailyEmailAllowance: z.object({
    limit: z.number().int().describe("Recipient emails the workspace may send per UTC day across contact and notice delivery."),
    sentToday: z.number().int().describe("Recipient emails sent so far today."),
    reachedToday: z.boolean().describe("The allowance is used up or has already stopped a send today; further emails wait until tomorrow (UTC), while webhooks still post."),
  }).nullable(),
});

const NoticeTestResultSchema = z.object({
  requestId: z.string().uuid().describe("This test's id; every row it leaves in the delivery log carries it."),
  deliveries: z.array(z.object({
    channel: z.enum(["email", "webhook"]),
    recipientEmail: z.string().nullable().describe("The address, normalized. Null on a webhook."),
    webhookHost: z.string().nullable().describe("The webhook URL's host, never the URL. Null on an email."),
    outcome: z.enum(["sent", "skipped_unconfirmed", "skipped_revoked", "skipped_suppressed", "skipped_cap", "not_dispatched", "failed"])
      .describe("What happened to this address or webhook. `not_dispatched`: the deployment records mail without sending it."),
  })),
  mailDispatched: z.boolean().describe("At least one copy left through a real mail transport."),
});

export const registerAgentSkillsPaths = (
  registry: OpenAPIRegistry,
  schemas: OpenApiSchemas,
  security: OpenApiSecurity,
) => {
  const sec = [{ [security.bearerAuthScheme.name]: [] }];
  const json = <T>(schema: T) => ({ "application/json": { schema } });
  const errorResponse = (description: string) => ({ description, content: json(schemas.ErrorResponseSchema) });
  const skillResponse = json(z.object({ skill: AgentSkillSchema }));
  const PlatformAnswerSkillSchema = z.object({
    owner: z.literal("platform"),
    name: z.string(),
    displayName: z.string(),
    description: z.string(),
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/agents/{agentId}/skill-capabilities",
    tags: ["Agent Skills"],
    summary: "List agent skill capabilities",
    operationId: "listAgentSkillCapabilities",
    security: sec,
    request: { params: AgentParams },
    responses: {
      200: { description: "Skill capabilities", content: json(z.object({ capabilities: z.array(CapabilitySchema) })) },
      401: errorResponse("Authentication required"),
      403: errorResponse("Agent read permission required"),
      404: errorResponse("Agent not found"),
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/agents/{agentId}/notification-recipient-confirmations/resend",
    tags: ["Agent Skills"],
    summary: "Resend recipient confirmation",
    description: "Resends confirmation to a configured notification recipient. Only workspace owners and admins can use this action, and every send counts against the workspace daily confirmation cap. An address is asked at most once a day, and never after it stops notifications.",
    operationId: "resendNotificationRecipientConfirmation",
    security: sec,
    request: {
      params: AgentParams,
      body: { required: true, content: json(z.object({ email: z.string().email().max(320) })) },
    },
    responses: {
      202: { description: "Confirmation send admitted or skipped", content: json(z.object({ sent: z.boolean() })) },
      400: errorResponse("Recipient is not configured for the agent"),
      401: errorResponse("Authentication required"),
      403: errorResponse("Owner or admin permission required"),
      404: errorResponse("Agent not found"),
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/agents/{agentId}/skills",
    tags: ["Agent Skills"],
    summary: "List agent skills",
    operationId: "listAgentSkills",
    security: sec,
    request: { params: AgentParams },
    responses: {
      200: { description: "Agent skills", content: json(z.object({
        skills: z.array(AgentSkillSchema),
        platformSkills: z.array(PlatformAnswerSkillSchema),
      })) },
      401: errorResponse("Authentication required"),
      403: errorResponse("Agent read permission required"),
      404: errorResponse("Agent not found"),
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/agents/{agentId}/skills/{skillId}/notification-recipients",
    tags: ["Agent Skills"],
    summary: "Show a notify skill's recipient states",
    description: "Each recipient address configured on one notify skill, whatever its invocation mode, with its confirmation or suppression state. A skill of another capability returns no recipients. Recipient emails are personal data, so this route accepts workspace sessions only.",
    operationId: "listNotifySkillRecipients",
    security: sec,
    request: { params: AgentParams.extend({ skillId: z.string().uuid() }) },
    responses: {
      200: { description: "Notify skill recipients", content: json(z.object({ recipients: z.array(NotificationRecipientSchema) })) },
      401: errorResponse("Authentication required"),
      403: errorResponse("Agent read permission required"),
      404: errorResponse("Agent or skill not found"),
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/agents/{agentId}/operator-notice-destinations",
    tags: ["Agent Skills"],
    summary: "Show where routine ending notices are sent",
    description: "Where a routine ending's Notify-the-team notice is sent: the default destination and each enabled, routine-named notify skill an ending can name. Recipient emails are personal data, so this route accepts workspace sessions only.",
    operationId: "listOperatorNoticeDestinations",
    security: sec,
    request: { params: AgentParams },
    responses: {
      200: { description: "Operator notice destinations", content: json(OperatorNoticeDestinationsResponseSchema) },
      401: errorResponse("Authentication required"),
      403: errorResponse("Agent read permission required"),
      404: errorResponse("Agent not found"),
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/agents/{agentId}/operator-notice-destinations/test",
    tags: ["Agent Skills"],
    summary: "Send a test notice to where hand-offs go",
    description: "Sends one test notice to the destination this agent's next hand-off would use, so a person can check that it arrives. Each address gets its own copy, which carries a link; opening the link and pressing its button records the copy as received. A test is recorded in the delivery log with kind `test`, posts to no Slack channel, never falls back to the workspace's administrators, and does not count against the plan's daily notice allowance. A workspace may send three tests per UTC day, and an agent five calls in ten minutes. The answer names recipient addresses, so this route accepts workspace sessions only.",
    operationId: "sendOperatorNoticeTest",
    security: sec,
    request: { params: AgentParams, body: { required: false, content: json(noticeTestBodySchema) } },
    responses: {
      200: { description: "The test notice was handled; each delivery says what happened to it", content: json(NoticeTestResultSchema) },
      401: errorResponse("Authentication required"),
      403: errorResponse("Agent manage permission required"),
      404: errorResponse("Agent not found"),
      409: errorResponse("`no_destination` (the agent has nowhere to send a hand-off notice) or `test_in_progress` (another test for the workspace is being sent)"),
      429: errorResponse("`test_notice_limit` (the workspace's three tests for today are used; `details.resetsAt` says when the next can go) or the route's rate limit"),
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/agents/{agentId}/skills",
    tags: ["Agent Skills"],
    summary: "Create an agent skill",
    operationId: "createAgentSkill",
    security: sec,
    request: { params: AgentParams, body: { required: true, content: json(AgentSkillCreateSchema) } },
    responses: {
      201: { description: "Agent skill", content: skillResponse },
      400: errorResponse("Invalid skill definition"),
      401: errorResponse("Authentication required"),
      403: errorResponse("Agent manage permission required"),
      404: errorResponse("Agent not found"),
      409: errorResponse("Skill name or default-answer already exists"),
    },
  });

  registry.registerPath({
    method: "patch",
    path: "/api/v1/agents/{agentId}/skills/{skillId}",
    tags: ["Agent Skills"],
    summary: "Update an agent skill",
    operationId: "updateAgentSkill",
    security: sec,
    request: { params: AgentSkillParams, body: { required: true, content: json(AgentSkillUpdateSchema) } },
    responses: {
      200: { description: "Agent skill", content: skillResponse },
      400: errorResponse("Invalid skill definition"),
      401: errorResponse("Authentication required"),
      403: errorResponse("Agent manage permission required"),
      404: errorResponse("Agent or skill not found"),
      409: errorResponse("Default-answer already exists"),
    },
  });

  registry.registerPath({
    method: "delete",
    path: "/api/v1/agents/{agentId}/skills/{skillId}",
    tags: ["Agent Skills"],
    summary: "Delete an agent skill",
    operationId: "deleteAgentSkill",
    security: sec,
    request: { params: AgentSkillParams },
    responses: {
      204: { description: "Deleted" },
      401: errorResponse("Authentication required"),
      403: errorResponse("Agent manage permission required"),
      404: errorResponse("Agent or skill not found"),
    },
  });
};
