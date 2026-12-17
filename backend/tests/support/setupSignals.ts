import type { CopilotWorkspaceSetupSignals } from "../../src/modules/operatorCopilot/tools/workspaceSetupState.js";
import {
  SetupOutcomesService,
  deriveSetupOutcomes,
  type HandOffDeliveryOutcome,
  type SetupOutcomesReader,
  type SetupOutcomeFacts,
  type SetupOutcomeId,
} from "../../src/modules/onboarding/public.js";

export const SETUP_FIXTURE_AGENT_ID = "44444444-4444-4444-8444-444444444444";

export interface SetupFixture {
  signed?: boolean;
  readyDocuments?: boolean;
  /** Whether a hand-off would reach someone (the owner fallback counts). */
  handOffDestination?: boolean;
  handOffDelivery?: HandOffDeliveryOutcome | null;
  published?: boolean;
  firstConversation?: boolean;
  dismissed?: boolean;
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
    scope: "workspace", sourceCount: 0, readyDocuments: fixture.readyDocuments ? 1 : 0, failedDocuments: 0,
    unfinishedDocumentId: null, crawl: null, tellMyselfSettled: false,
  },
  latestHandOffDelivery: fixture.handOffDelivery ?? null,
  live: { published: fixture.published ?? false, hasPublicDoor: true },
  workspaceHasPublishedAgent: fixture.published ?? false,
  hasFirstConversation: fixture.firstConversation ?? false,
});

/** The setup signals Ray and the workspace summary read, built from the real outcome derivation. */
export const setupSignals = (fixture: SetupFixture = {}): CopilotWorkspaceSetupSignals => {
  const facts = setupFacts(fixture);
  const outcomes = deriveSetupOutcomes(facts, fixture.handOffDestination ?? false);
  const firstConversation = fixture.firstConversation ?? false;
  return {
    hasReadyDocuments: fixture.readyDocuments ?? false,
    hasCompletedChat: firstConversation,
    setup: {
      purpose: fixture.purpose ?? null,
      dismissed: fixture.dismissed ?? false,
      skippedOutcomes: fixture.skippedOutcomes ?? [],
      shouldShowFirstRun: !(fixture.dismissed ?? false) && !facts.workspaceHasPublishedAgent && !firstConversation,
      hasDirectivesOrRoutines: fixture.hasDirectivesOrRoutines ?? false,
      hasCredential: fixture.hasCredential ?? false,
      agentId: SETUP_FIXTURE_AGENT_ID,
      outcomes,
      onboarding: {
        state: !(fixture.dismissed ?? false) && !facts.workspaceHasPublishedAgent && !firstConversation ? "eligible" : "ineligible",
        briefId: facts.brief?.id ?? null,
      },
    },
  };
};

/** A `SetupOutcomesReader` over fixed facts, built on the real derivation. */
export const fixedSetupOutcomes = (fixture: SetupFixture = {}): SetupOutcomesReader =>
  new SetupOutcomesService({
    facts: { read: async () => setupFacts(fixture) },
    handOff: { hasDestination: async () => fixture.handOffDestination ?? false },
  });
