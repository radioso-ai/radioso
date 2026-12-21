import type { OnboardingState } from "../../src/modules/onboarding/public.js";
import type { CopilotWorkspaceSetupSignals } from "../../src/modules/operatorCopilot/tools/workspaceSetupState.js";
import {
  SetupOutcomesService,
  deriveSetupOutcomes,
  type HandOffDeliveryOutcome,
  type HandOffDestination,
  type SetupOutcomesReader,
  type SetupOutcomeFacts,
  type SetupOutcomeId,
} from "../../src/modules/onboarding/public.js";

export const SETUP_FIXTURE_AGENT_ID = "44444444-4444-4444-8444-444444444444";
const SETUP_FIXTURE_OWNER = "owner@stillwater.example";

const destinationOf = (fixture: SetupFixture): HandOffDestination => fixture.handOffDestination
  ? { emails: [SETUP_FIXTURE_OWNER], emailsFromOwner: true, webhookHost: null, changedAt: null, via: "workspace_owner" }
  : { emails: [], emailsFromOwner: false, webhookHost: null, changedAt: null, via: "none" };

export interface SetupFixture {
  signed?: boolean;
  readyDocuments?: boolean;
  /** Whether a hand-off would reach someone (the owner fallback counts). */
  handOffDestination?: boolean;
  handOffDelivery?: HandOffDeliveryOutcome | null;
  /** A test copy to the destination was confirmed: the hand-off is tested. */
  handOffReceived?: boolean;
  published?: boolean;
  firstConversation?: boolean;
  /** Production conversations on any channel; defaults to whether a first conversation happened. */
  conversationsExist?: boolean;
  dismissed?: boolean;
  /** Overrides the derived onboarding state, for a workspace whose brief is open or whose setup was completed. */
  onboardingState?: OnboardingState;
  skippedOutcomes?: SetupOutcomeId[];
  hasDirectivesOrRoutines?: boolean;
  hasCredential?: boolean;
  purpose?: string | null;
}

/** The facts of a workspace where nothing has happened, with the named outcomes made true. */
export const setupFacts = (fixture: SetupFixture = {}): SetupOutcomeFacts => ({
  agentId: SETUP_FIXTURE_AGENT_ID,
  brief: fixture.signed ? { id: "99999999-9999-4999-8999-999999999999", signed: true, setupCompleted: false, settledSlotCount: 0, firstConversationBy: null } : null,
  material: {
    scope: "workspace", sourceCount: 0, hasReadyDocument: fixture.readyDocuments ?? false, hasFailedDocument: false,
    unfinishedDocumentId: null, crawl: null, tellMyselfSettled: false, websiteAwaitingCrawl: false, limitedByPlan: false, crawlStartFailed: false,
  },
  handOff: {
    receivedEmails: fixture.handOffReceived ? [SETUP_FIXTURE_OWNER] : [],
    webhookDelivered: [],
    latestNotice: fixture.handOffDelivery ? { outcome: fixture.handOffDelivery, channel: "email" } : null,
  },
  live: { published: fixture.published ?? false, hasPublicDoor: true },
  workspaceHasPublishedAgent: fixture.published ?? false,
  hasFirstConversation: fixture.firstConversation ?? false,
  hasProductionConversation: fixture.conversationsExist ?? fixture.firstConversation ?? false,
});

/** The setup signals Ray and the workspace summary read, built from the real outcome derivation. */
export const setupSignals = (fixture: SetupFixture = {}): CopilotWorkspaceSetupSignals => {
  const facts = setupFacts(fixture);
  const outcomes = deriveSetupOutcomes(facts, destinationOf(fixture));
  const firstConversation = fixture.firstConversation ?? false;
  return {
    hasReadyDocuments: fixture.readyDocuments ?? false,
    hasCompletedChat: firstConversation,
    hasProductionConversation: facts.hasProductionConversation,
    setup: {
      purpose: fixture.purpose ?? null,
      dismissed: fixture.dismissed ?? false,
      skippedSteps: [],
      skippedOutcomes: fixture.skippedOutcomes ?? [],
      shouldShowFirstRun: !(fixture.dismissed ?? false) && !facts.workspaceHasPublishedAgent && !firstConversation,
      hasDirectivesOrRoutines: fixture.hasDirectivesOrRoutines ?? false,
      hasNotifyDestination: fixture.handOffDestination ?? false,
      hasNotifyDeliveryConfirmed: fixture.handOffDelivery === "sent",
      hasCredential: fixture.hasCredential ?? false,
      agentId: SETUP_FIXTURE_AGENT_ID,
      outcomes,
      onboarding: {
        state: fixture.onboardingState ?? (!(fixture.dismissed ?? false) && !facts.workspaceHasPublishedAgent && !firstConversation ? "eligible" : "ineligible"),
        briefId: facts.brief?.id ?? null,
      },
    },
  };
};

/** A `SetupOutcomesReader` over fixed facts, built on the real derivation. */
export const fixedSetupOutcomes = (fixture: SetupFixture = {}): SetupOutcomesReader =>
  new SetupOutcomesService({
    facts: { read: async () => setupFacts(fixture) },
    handOff: { describe: async () => destinationOf(fixture) },
  });
