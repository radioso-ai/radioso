import { z } from "zod";

import { badRequest } from "../../../shared/domain/errors.js";
import type { CopilotToolDescriptor, CopilotToolInvocationContext } from "../contracts.js";
import { boundPayload, MAX_ARRAY_ITEMS } from "../payloadCompaction.js";
import type { CopilotAgentSkillsAgentPort } from "./agentSkills.js";
import { describeNamedAgent, entity } from "./shared.js";

const DEFAULT_LIMIT = 25;
// A page larger than the result keeps would have its tail cut while the cursor moved past it.
const MAX_LIMIT = MAX_ARRAY_ITEMS;

const outcomeSchema = z.enum([
  "sent",
  "skipped_unconfirmed",
  "skipped_revoked",
  "skipped_suppressed",
  "skipped_cap",
  "not_dispatched",
  "failed",
]);

const inputSchema = z.object({
  agentId: z.string().uuid().optional(),
  agentName: z.string().trim().min(1).max(160).optional(),
  outcome: outcomeSchema.optional(),
  cursor: z.string().min(1).max(2_000).optional(),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
}).strict();

const outputSchema = z.object({
  items: z.array(z.object({
    id: z.string().uuid(),
    agentId: z.string().uuid().nullable(),
    conversationId: z.string().uuid().nullable(),
    kind: z.enum(["contact_request", "approval", "handoff", "completion", "test"]),
    channel: z.enum(["email", "webhook"]),
    recipientEmail: z.string().nullable(),
    webhookHost: z.string().nullable(),
    outcome: outcomeSchema,
    receivedAt: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })),
  nextCursor: z.string().nullable(),
});

export interface CopilotNotificationDeliveriesPort {
  list(workspaceId: string, query: {
    agentId?: string;
    outcome?: z.infer<typeof outcomeSchema>;
    cursor?: string;
    limit: number;
  }): Promise<{
    items: ReadonlyArray<Omit<z.infer<typeof outputSchema>["items"][number], "createdAt" | "updatedAt" | "receivedAt"> & { createdAt: Date; updatedAt: Date; receivedAt: Date | null }>;
    nextCursor: string | null;
  }>;
}

export interface NotificationDeliveriesCopilotToolDependencies {
  readonly agentService: CopilotAgentSkillsAgentPort;
  readonly notificationDeliveries: CopilotNotificationDeliveriesPort;
}

const DESCRIPTION = "Read what happened to each address and to the webhook of each notice (contact requests, approvals, routine-ending hand-offs and completions, and tests), newest first. When none of a notice's addresses could receive it and it went to the workspace's owners and admins instead, each of them appears as a sent item with the same conversation, kind and time as the skipped address; nothing else marks those items. Each item gives the time, the kind, the conversation, the channel and an outcome. An email item names the recipient email and its outcome is one of: sent, skipped_unconfirmed (the address has not confirmed), skipped_revoked (its owner stopped notifications), skipped_suppressed (an earlier mail bounced or was reported as spam), skipped_cap (a daily or per-conversation limit), not_dispatched (this deployment records mail without sending it), or failed. A webhook item (channel webhook) names the webhook's host, never its URL, and its outcome is sent (the webhook answered) or failed. A test notice (kind test, sent by send_test_notice or the settings page) has no conversation, and its email item's receivedAt is the time its recipient confirmed it arrived through the link in the copy; null means not confirmed (yet). Narrow it to one agent with agentId or agentName (the current agent when one is selected, else the whole workspace), or to one outcome. Pass nextCursor back as cursor for the next page. To fix a skipped_unconfirmed address, the operator resends the confirmation from the agent's recent notifications.";

/**
 * The agent a call narrows to: its id, the agent a name matches, or the selected agent, in that
 * order; null only when the call names none and none is selected, which reads the whole workspace.
 * Ray resolves a name before the tool runs, but Operator MCP does not, so the tool resolves it too,
 * and a name that matches nothing, or several agents, is an error rather than an unfiltered list.
 */
const scopedAgentId = async (
  deps: NotificationDeliveriesCopilotToolDependencies,
  context: CopilotToolInvocationContext,
  input: { agentId?: string; agentName?: string },
): Promise<string | undefined> => {
  const agentLookup = deps.agentService.listExisting ? { listExisting: deps.agentService.listExisting } : undefined;
  const described = await describeNamedAgent(input, context, agentLookup);
  if (described === null) return undefined;
  if (!("kind" in described)) return described.id;
  if (described.kind === "resolved") return described.entity.id;
  throw badRequest(described.kind === "ambiguous"
    ? "Several agents have that name. Pass agentId."
    : "No agent has that name. Pass agentId or a name that matches one agent.");
};

// Recipient emails are the team's own addresses, shown to the operator who asks so it is never a
// mystery whether a notice reached them. Message content and request ids stay out.
export const createNotificationDeliveriesCopilotTools = (
  deps: NotificationDeliveriesCopilotToolDependencies,
): ReadonlyArray<CopilotToolDescriptor> => [
  {
    name: "list_notification_deliveries", shape: "read", verificationCost: () => 0, uiLabel: "Reading recent notifications", contributingModule: "agentSkills", dashboardSubject: { type: "agent" }, requiredPermissions: ["workspace.agents.read"],
    description: DESCRIPTION,
    inputSchema, outputSchema,
    createTool: (context) => ({
      name: "list_notification_deliveries", description: DESCRIPTION, inputSchema, outputSchema,
      invoke: async ({ agentId, agentName, outcome, cursor, limit }) => {
        const narrowedTo = await scopedAgentId(deps, context, { agentId, agentName });
        if (narrowedTo) await deps.agentService.get(context.workspaceId, narrowedTo);
        const page = await deps.notificationDeliveries.list(context.workspaceId, {
          agentId: narrowedTo,
          outcome,
          cursor,
          limit: limit ?? DEFAULT_LIMIT,
        });
        return boundPayload({
          items: page.items.map((item) => ({ ...item, receivedAt: item.receivedAt?.toISOString() ?? null, createdAt: item.createdAt.toISOString(), updatedAt: item.updatedAt.toISOString() })),
          nextCursor: page.nextCursor,
        });
      },
    }),
    describeEntity: (input, context) => {
      const parsed = input as { agentId?: string; agentName?: string };
      const agentLookup = deps.agentService.listExisting ? { listExisting: deps.agentService.listExisting } : undefined;
      return parsed.agentName ? describeNamedAgent(parsed, context, agentLookup) : entity("agent", parsed.agentId ?? context?.pageContext.agentId);
    },
  },
];
