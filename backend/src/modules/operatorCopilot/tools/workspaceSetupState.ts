import { z } from "zod";

import { handOffTargets, noticeRefusalReasons, setupOutcomeDetailKinds, setupOutcomeIds, type OnboardingState, type SetupOutcome } from "../../onboarding/contracts/setupOutcomes.js";
import type { CopilotToolDescriptor } from "../contracts.js";

/** The setup facts Ray reads: outcomes the server observed, never a count of what the workspace holds. */
export interface CopilotWorkspaceSetupSignals {
  hasReadyDocuments: boolean;
  hasCompletedChat: boolean;
  /** Any production conversation on any channel: what licenses Ray to talk about conversations. */
  hasProductionConversation: boolean;
  setup: {
    purpose: string | null; dismissed: boolean; skippedSteps: readonly string[]; skippedOutcomes: readonly SetupOutcome["id"][];
    shouldShowFirstRun: boolean; hasDirectivesOrRoutines: boolean; hasNotifyDestination: boolean;
    hasNotifyDeliveryConfirmed: boolean; hasCredential: boolean;
    agentId: string | null;
    outcomes: ReadonlyArray<SetupOutcome>;
    onboarding: { readonly state: OnboardingState; readonly briefId: string | null };
  };
}

/**
 * Narrow on purpose: the tool, the per-turn context, and the empty state all read through it, and
 * the context reads it on every Ray turn, so an implementation answers with existence checks
 * rather than the counts the workspace summary endpoint reports.
 */
export interface CopilotWorkspaceSetupStatePort {
  getSetupSignals(workspaceId: string): Promise<CopilotWorkspaceSetupSignals>;
}

/** The permission the tool and the setup context Ray receives on every turn are both held to. */
export const workspaceSetupStatePermissions = ["workspace.summary.read"] as const;

const outcomeSchema = z.object({
  id: z.enum(setupOutcomeIds),
  state: z.enum(["todo", "in_progress", "done"]),
  detail: z.object({
    kind: z.enum(setupOutcomeDetailKinds), pagesReady: z.number().int().optional(), pagesKnown: z.number().int().optional(), documentId: z.string().optional(), reason: z.enum(noticeRefusalReasons).optional(), to: z.enum(handOffTargets).optional(),
  }).strict().nullable(),
}).strict();

const outputSchema = z.object({
  purpose: z.string().nullable(), dismissed: z.boolean(), shouldShowFirstRun: z.boolean(),
  agentId: z.string().nullable(),
  onboarding: z.object({ state: z.enum(["eligible", "open", "done", "ineligible"]), briefId: z.string().nullable() }).strict(),
  outcomes: z.array(outcomeSchema), skippedOutcomes: z.array(z.enum(setupOutcomeIds)),
  // Computed from the outcomes and kept so structured clients that read the six steps keep working.
  skippedSteps: z.array(z.string()), notifyDestinationConfigured: z.boolean(), notifyDeliveryConfirmed: z.boolean(),
  documentsReady: z.boolean(), firstConversationHappened: z.boolean(),
  directivesOrRoutinesExist: z.boolean(), credentialExists: z.boolean(),
}).strict();

const description = "Read the workspace setup outcomes: job description signed, reading finished, hand-off tested, live, and first conversation, each with a state (todo, in_progress, done) and a typed detail. Each outcome reports something the server observed, not whether someone visited a page; hand-off tested is done only when a test copy to an address in the current destination was received, or the current webhook answered a notice after the destination last changed (detail received or webhook_delivered); a destination alone, a notice sent but not confirmed, or a notice recorded but not sent stays in_progress. While setup is open, a dashboard Ray turn already receives this state as trusted context, so it calls this tool only to re-check after the operator says they changed something and asks it to look again. Any other client calls it to learn what still needs configuring.";

export const createWorkspaceSetupStateCopilotTools = (deps: { workspaceSetupState: CopilotWorkspaceSetupStatePort }): ReadonlyArray<CopilotToolDescriptor> => [{
  name: "workspace_setup_state", shape: "read", verificationCost: () => 0, uiLabel: "Reading workspace setup state", contributingModule: "workspace", dashboardSubject: { type: "workspace_settings" }, requiredPermissions: workspaceSetupStatePermissions,
  description, inputSchema: z.object({}).strict(), outputSchema,
  createTool: (context) => ({ name: "workspace_setup_state", description, inputSchema: z.object({}).strict(), outputSchema, invoke: async () => {
    const summary = await deps.workspaceSetupState.getSetupSignals(context.workspaceId);
    return {
      purpose: summary.setup.purpose,
      dismissed: summary.setup.dismissed,
      shouldShowFirstRun: summary.setup.shouldShowFirstRun,
      agentId: summary.setup.agentId,
      onboarding: summary.setup.onboarding,
      outcomes: summary.setup.outcomes,
      skippedOutcomes: summary.setup.skippedOutcomes,
      documentsReady: summary.hasReadyDocuments,
      firstConversationHappened: summary.hasProductionConversation,
      skippedSteps: [...summary.setup.skippedSteps],
      notifyDestinationConfigured: summary.setup.hasNotifyDestination,
      notifyDeliveryConfirmed: summary.setup.hasNotifyDeliveryConfirmed,
      directivesOrRoutinesExist: summary.setup.hasDirectivesOrRoutines,
      credentialExists: summary.setup.hasCredential,
    };
  } }),
}];
