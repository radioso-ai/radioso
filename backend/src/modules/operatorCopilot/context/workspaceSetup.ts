import { deriveSetupGuidance, type SetupGuidance } from "../../onboarding/public.js";
import { buildCopilotSetupOutcomeLink, copilotActionableSetupOutcomes } from "../dashboardLinks.js";
import {
  workspaceSetupStatePermissions,
  type CopilotWorkspaceSetupStatePort,
  type CopilotWorkspaceSetupSignals,
} from "../tools/workspaceSetupState.js";
import type { CopilotContextBlock, CopilotContextContributor, CopilotContextScope } from "./contributor.js";

/** What Ray needs to know about setup, derived from the five outcomes and nothing else. */
export type WorkspaceSetupGuidance = SetupGuidance;

/**
 * An untested hand-off steers setup only while setup is in progress: a workspace whose brief
 * completed setup (`done`), or that went live without one (`ineligible`), is never taken back into
 * setup because its owner-fallback destination was never tested. The other outcomes stay as before.
 */
const actionableOutcomesFor = (onboardingState: CopilotWorkspaceSetupSignals["setup"]["onboarding"]["state"]) =>
  onboardingState === "done" || onboardingState === "ineligible"
    ? copilotActionableSetupOutcomes.filter((outcome) => outcome !== "hand_off_tested")
    : copilotActionableSetupOutcomes;

export const deriveWorkspaceSetupGuidance = (summary: CopilotWorkspaceSetupSignals): WorkspaceSetupGuidance =>
  deriveSetupGuidance(summary.setup, {
    dismissed: summary.setup.dismissed,
    skippedOutcomes: summary.setup.skippedOutcomes,
    actionable: actionableOutcomesFor(summary.setup.onboarding.state),
    conversationsExist: summary.hasProductionConversation,
  });

/** What the empty state asks of the setup context; a narrower port than the contributor it is. */
export interface CopilotSetupGuidancePort {
  /** Null for an operator the summary would be withheld from, matching the tool's own permission. */
  guidance(scope: Pick<CopilotContextScope, "workspaceId" | "permissions">): Promise<WorkspaceSetupGuidance | null>;
}

const WORKSPACE_SETUP_CONTEXT_ID = "workspace_setup";

/** The block Ray reads: the guidance plus, for each next outcome, where the operator completes it. */
export const workspaceSetupContextBlock = (guidance: WorkspaceSetupGuidance, workspaceKey: string): CopilotContextBlock | null => {
  // Once setup is over and a conversation has happened there is nothing left for Ray to steer.
  if (guidance.phase === "open" && guidance.firstConversationHappened) return null;
  return {
    id: WORKSPACE_SETUP_CONTEXT_ID,
    data: {
      phase: guidance.phase,
      firstConversationHappened: guidance.firstConversationHappened,
      outcomes: guidance.outcomes,
      nextOutcomes: guidance.nextOutcomes.map((outcome) => ({ outcome, dashboardUrl: buildCopilotSetupOutcomeLink(workspaceKey, outcome) })),
    },
  };
};

/**
 * Feeds the workspace's setup state to Ray through the same port its `workspace_setup_state` tool
 * reads, so the tool, the per-turn context, and the empty state cannot disagree about what is done.
 */
export class WorkspaceSetupContext implements CopilotContextContributor, CopilotSetupGuidancePort {
  readonly id = WORKSPACE_SETUP_CONTEXT_ID;

  constructor(private readonly deps: { readonly workspaceSetupState: CopilotWorkspaceSetupStatePort }) {}

  async guidance(scope: Pick<CopilotContextScope, "workspaceId" | "permissions">): Promise<WorkspaceSetupGuidance | null> {
    if (!workspaceSetupStatePermissions.every((permission) => scope.permissions.has(permission))) return null;
    return deriveWorkspaceSetupGuidance(await this.deps.workspaceSetupState.getSetupSignals(scope.workspaceId));
  }

  async contribute(scope: CopilotContextScope): Promise<CopilotContextBlock | null> {
    // An onboarding thread reads the brief's own block instead: its plan is the setup the operator is in.
    if (scope.mode.mode === "onboarding") return null;
    const guidance = await this.guidance(scope);
    return guidance === null ? null : workspaceSetupContextBlock(guidance, scope.workspaceKey);
  }
}
