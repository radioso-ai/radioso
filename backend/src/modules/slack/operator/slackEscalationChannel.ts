import type {
  SlackBindingRepositoryPort,
  SlackInstallationRepositoryPort,
  WorkspaceAccountLookup,
} from "../install/slackInstallationService.js";

export interface SlackEscalationLookups {
  installations: Pick<SlackInstallationRepositoryPort, "findByAccountId">;
  workspaceAccounts: WorkspaceAccountLookup;
  bindings: Pick<SlackBindingRepositoryPort, "findByInstallationId">;
}

type SlackEscalation =
  | { configured: true; accountId: string; installationId: string; channelId: string }
  | {
    configured: false;
    reason: "slack_workspace_not_linked" | "slack_not_installed" | "slack_escalation_channel_not_configured";
  };

/**
 * The Slack channel a workspace's hand-offs are posted to, where any teammate can take one over,
 * or why it has none. The one lookup behind both the post and what a waiting visitor is told.
 */
export const resolveSlackEscalation = async (
  lookups: SlackEscalationLookups,
  workspaceId: string,
): Promise<SlackEscalation> => {
  const accountId = await lookups.workspaceAccounts.getAccountId(workspaceId);
  if (!accountId) {
    return { configured: false, reason: "slack_workspace_not_linked" };
  }
  const installation = await lookups.installations.findByAccountId(accountId);
  if (!installation) {
    return { configured: false, reason: "slack_not_installed" };
  }
  const binding = await lookups.bindings.findByInstallationId(installation.id);
  return binding?.escalationChannelId
    ? { configured: true, accountId, installationId: installation.id, channelId: binding.escalationChannelId }
    : { configured: false, reason: "slack_escalation_channel_not_configured" };
};
