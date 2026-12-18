import { z } from "zod";

import { badRequest } from "../../../shared/domain/errors.js";
import type { CopilotToolDescriptor, CopilotToolInvocationContext } from "../contracts.js";
import type { CopilotAgentSkillsAgentPort } from "./agentSkills.js";
import { describeNamedAgent, entity, requiredPageAgent } from "./shared.js";

const noticeTestInputSchema = z.object({
  agentId: z.string().uuid().optional(),
  agentName: z.string().trim().min(1).max(160).optional(),
  skillName: z.string().trim().min(1).max(120).nullable().optional(),
}).strict();

const noticeTestOutputSchema = z.object({
  requestId: z.string().uuid(),
  deliveries: z.array(z.object({
    channel: z.enum(["email", "webhook"]),
    recipientEmail: z.string().nullable(),
    webhookHost: z.string().nullable(),
    outcome: z.enum(["sent", "skipped_unconfirmed", "skipped_revoked", "skipped_suppressed", "skipped_cap", "not_dispatched", "failed"]),
  })),
  mailDispatched: z.boolean(),
});

type NoticeTestInput = z.infer<typeof noticeTestInputSchema>;
type NoticeTestOutput = z.infer<typeof noticeTestOutputSchema>;

/**
 * Sends the test notice the dashboard's route sends. It answers the route's result, or throws the
 * route's typed refusals (`no_destination`, `test_notice_limit`), so a surface cannot read a refusal
 * as a send.
 */
export interface CopilotNoticeTestPort {
  send(input: {
    workspaceId: string;
    agentId: string;
    skillName: string | null;
    accountId: string | null;
    actorUserId: string | null;
  }): Promise<NoticeTestOutput>;
}

export interface NoticeTestCopilotToolDependencies {
  readonly agentService: CopilotAgentSkillsAgentPort;
  readonly noticeTests: CopilotNoticeTestPort;
}

const DESCRIPTION = "Send a test notice to where this agent's next hand-off would go, so the operator can check that it arrives. Each address gets its own copy with a link to confirm it arrived, and a webhook gets a signed test post. Say what was sent, never that it arrived: an address's copy counts as received only once its recipient opens the link and confirms, which list_notification_deliveries shows as receivedAt. Each delivery gives the channel (email or webhook), the address or the webhook's host (never its URL), and an outcome: sent, skipped_unconfirmed (the address has not confirmed, so nothing was sent to it), skipped_revoked, skipped_suppressed, not_dispatched (this deployment records mail without sending it, so `mailDispatched` is false), or failed. A test posts to no Slack channel, never falls back to the workspace's administrators, and does not count against the plan's notice allowance. It fails with no_destination when the agent has nowhere to send a hand-off, with test_in_progress when another test for the workspace is still being sent (try again shortly), and with test_notice_limit once the workspace has sent its three tests for the UTC day (the error names when the next can go). Pass skillName to test a named notify skill's destination; leave it out to test the default one.";

const agentOf = async (
  deps: NoticeTestCopilotToolDependencies,
  context: CopilotToolInvocationContext,
  input: NoticeTestInput,
): Promise<string> => {
  if (input.agentId) return input.agentId;
  if (input.agentName) {
    const agentLookup = deps.agentService.listExisting ? { listExisting: deps.agentService.listExisting } : undefined;
    const described = await describeNamedAgent({ agentName: input.agentName }, context, agentLookup);
    if (described && "kind" in described && described.kind === "resolved" && described.entity.id) return described.entity.id;
    throw badRequest(described && "kind" in described && described.kind === "ambiguous"
      ? "Several agents have that name. Pass agentId."
      : "No agent has that name. Pass agentId or a name that matches one agent.");
  }
  return requiredPageAgent(context.pageContext.agentId);
};

// A thin act: schema, guard (workspace.agents.manage, as the route), and a mapping onto the service.
export const createNoticeTestCopilotTools = (
  deps: NoticeTestCopilotToolDependencies,
): ReadonlyArray<CopilotToolDescriptor<NoticeTestInput, NoticeTestOutput>> => [
  {
    name: "send_test_notice",
    shape: "act",
    verificationCost: () => 0,
    uiLabel: "Sending a test notice",
    contributingModule: "operatorNotifications",
    dashboardSubject: { type: "agent" },
    requiredPermissions: ["workspace.agents.manage"],
    description: DESCRIPTION,
    inputSchema: noticeTestInputSchema,
    outputSchema: noticeTestOutputSchema,
    createTool: (context) => ({
      name: "send_test_notice",
      description: DESCRIPTION,
      inputSchema: noticeTestInputSchema,
      outputSchema: noticeTestOutputSchema,
      invoke: async (input) => {
        const agentId = await agentOf(deps, context, input);
        await deps.agentService.get(context.workspaceId, agentId);
        return deps.noticeTests.send({
          workspaceId: context.workspaceId,
          agentId,
          skillName: input.skillName ?? null,
          accountId: context.accountId,
          actorUserId: context.operatorUserId,
        });
      },
    }),
    describeEntity: (input, context) => {
      const agentLookup = deps.agentService.listExisting ? { listExisting: deps.agentService.listExisting } : undefined;
      return input.agentName ? describeNamedAgent(input, context, agentLookup) : entity("agent", input.agentId ?? context?.pageContext.agentId);
    },
  },
];
