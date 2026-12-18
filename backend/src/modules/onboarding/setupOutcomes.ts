import {
  setupOutcomeIds,
  type HandOffDestinationPort,
  type OnboardingState,
  type SetupOutcome,
  type SetupOutcomeDetail,
  type SetupOutcomeFacts,
  type SetupOutcomeFactsStore,
  type SetupOutcomeId,
  type SetupOutcomesReader,
  type SetupOutcomesSnapshot,
} from "./contracts/setupOutcomes.js";
import { handOffDeliveryOutcomeOf } from "./domain/handOffDelivery.js";

const jobDescriptionSigned = (facts: SetupOutcomeFacts): SetupOutcome => {
  const { brief } = facts;
  if (brief?.signed) return { id: "job_description_signed", state: "done", detail: null };
  if (brief !== null && brief.settledSlotCount > 0) return { id: "job_description_signed", state: "in_progress", detail: { kind: "drafting" } };
  return { id: "job_description_signed", state: "todo", detail: null };
};

const materialRead = ({ material }: SetupOutcomeFacts): SetupOutcome => {
  if (material.crawl !== null) {
    return { id: "material_read", state: "in_progress", detail: { kind: "reading", pagesReady: material.crawl.pagesReady, pagesKnown: material.crawl.pagesKnown } };
  }
  if (material.websiteAwaitingCrawl) {
    return { id: "material_read", state: "in_progress", detail: { kind: "reading", pagesReady: 0, pagesKnown: 0 } };
  }
  if (material.unfinishedDocumentId !== null) {
    return { id: "material_read", state: "in_progress", detail: { kind: "processing_file", documentId: material.unfinishedDocumentId } };
  }
  if (material.hasReadyDocument || material.tellMyselfSettled) return { id: "material_read", state: "done", detail: null };
  if (material.limitedByPlan) return { id: "material_read", state: "in_progress", detail: { kind: "limited_by_plan" } };
  if (material.crawlStartFailed) return { id: "material_read", state: "in_progress", detail: { kind: "crawl_failed" } };
  if (material.hasFailedDocument || material.sourceCount > 0) return { id: "material_read", state: "in_progress", detail: { kind: "nothing_readable" } };
  return { id: "material_read", state: "todo", detail: null };
};

/**
 * A destination alone is not a test: the outcome stays in progress whatever the delivery says, and
 * only the receipt a later release records can turn it green. The delivery's outcome is reported as
 * it happened, so an operator on the `log` mail driver hears "recorded, not sent" instead of silence.
 */
const handOffTested = (facts: SetupOutcomeFacts, hasDestination: boolean): SetupOutcome => {
  if (!hasDestination) return { id: "hand_off_tested", state: "todo", detail: { kind: "no_hand_off" } };
  if (facts.latestHandOffDelivery === null) return { id: "hand_off_tested", state: "in_progress", detail: { kind: "destination_only" } };
  switch (handOffDeliveryOutcomeOf(facts.latestHandOffDelivery)) {
    case "sent": return { id: "hand_off_tested", state: "in_progress", detail: { kind: "notice_sent" } };
    case "not_dispatched": return { id: "hand_off_tested", state: "in_progress", detail: { kind: "mail_not_sent" } };
    case "refused": return { id: "hand_off_tested", state: "in_progress", detail: { kind: "notice_refused" } };
  }
};

const live = ({ live: surface }: SetupOutcomeFacts): SetupOutcome =>
  surface.published
    ? { id: "live", state: "done", detail: surface.hasPublicDoor ? null : { kind: "no_public_door" } }
    : { id: "live", state: "todo", detail: null };

const firstConversation = ({ hasFirstConversation, brief }: SetupOutcomeFacts): SetupOutcome => {
  if (!hasFirstConversation) return { id: "first_conversation", state: "todo", detail: null };
  const kind = brief?.firstConversationBy === "operator" ? "by_operator" : brief?.firstConversationBy === "visitor" ? "by_visitor" : "unconfirmed";
  return { id: "first_conversation", state: "done", detail: { kind } };
};

/** The five outcomes, in flow order, from the facts of one agent. */
export const deriveSetupOutcomes = (facts: SetupOutcomeFacts, hasHandOffDestination: boolean): SetupOutcome[] =>
  facts.agentId === null
    ? setupOutcomeIds.map((id) => ({ id, state: "todo" as const, detail: id === "hand_off_tested" ? { kind: "no_hand_off" as const } : null }))
    : [jobDescriptionSigned(facts), materialRead(facts), handOffTested(facts, hasHandOffDestination), live(facts), firstConversation(facts)];

/**
 * A workspace is `eligible` when it has no brief, has not dismissed setup, has no published agent
 * and has no conversation the first-conversation rule counts. A brief makes it `open` until the
 * operator has confirmed the first conversation, or `ineligible` once the operator dismissed setup:
 * a dismissal holds with a brief in progress, so the operator can always leave.
 */
const deriveOnboardingState = (facts: SetupOutcomeFacts, dismissed: boolean): OnboardingState => {
  if (facts.brief !== null) return facts.brief.setupCompleted ? "done" : dismissed ? "ineligible" : "open";
  return !dismissed && !facts.workspaceHasPublishedAgent && !facts.hasFirstConversation ? "eligible" : "ineligible";
};

export class SetupOutcomesService implements SetupOutcomesReader {
  constructor(private readonly deps: { readonly facts: SetupOutcomeFactsStore; readonly handOff: HandOffDestinationPort }) {}

  async read(input: { readonly workspaceId: string; readonly dismissed: boolean }): Promise<SetupOutcomesSnapshot> {
    const facts = await this.deps.facts.read(input.workspaceId);
    const hasDestination = facts.agentId === null ? false : await this.deps.handOff.hasDestination({ workspaceId: input.workspaceId, agentId: facts.agentId });
    return {
      agentId: facts.agentId,
      briefId: facts.brief?.id ?? null,
      onboardingState: deriveOnboardingState(facts, input.dismissed),
      hasProductionConversation: facts.hasProductionConversation,
      outcomes: deriveSetupOutcomes(facts, hasDestination),
    };
  }
}

const LEGACY_STEP_OUTCOMES: Readonly<Record<string, SetupOutcomeId>> = {
  purpose: "job_description_signed",
  documents: "material_read",
  conversation: "first_conversation",
  notify_destination: "hand_off_tested",
};

/** The outcomes an operator's skips of the six old steps stand for; `credential` stands for none. */
export const legacySkippedOutcomes = (skippedSteps: ReadonlyArray<string>): SetupOutcomeId[] =>
  setupOutcomeIds.filter((id) => skippedSteps.some((step) => LEGACY_STEP_OUTCOMES[step] === id));

export type SetupOutcomeStatus = "done" | "in_progress" | "skipped" | "todo";

/**
 * What an operator-facing assistant needs about setup, derived from the outcomes and nothing else.
 * `phase` is `setup` while an operator can still complete an outcome from a dashboard surface and
 * has not dismissed setup; once it is `open`, suggestions move to the open-ended tail.
 */
export interface SetupGuidance {
  readonly phase: "setup" | "open";
  /**
   * The only thing that licenses talking about what visitors asked or how the agent answered. It
   * is wider than the first-conversation outcome: any production conversation, on any channel.
   */
  readonly firstConversationHappened: boolean;
  readonly outcomes: ReadonlyArray<{ readonly outcome: SetupOutcomeId; readonly status: SetupOutcomeStatus; readonly detail: SetupOutcomeDetail | null }>;
  /** Open outcomes the caller can send an operator to complete, in flow order. */
  readonly nextOutcomes: ReadonlyArray<SetupOutcomeId>;
}

const NEXT_OUTCOME_LIMIT = 3;

/**
 * `actionable` is the caller's own knowledge of which outcomes have a surface that completes them;
 * an outcome without one never holds setup open, so a workspace is not stuck in setup on a step
 * nobody can take.
 */
export const deriveSetupGuidance = (
  snapshot: Pick<SetupOutcomesSnapshot, "outcomes">,
  options: { readonly dismissed: boolean; readonly skippedOutcomes: ReadonlyArray<SetupOutcomeId>; readonly actionable: ReadonlyArray<SetupOutcomeId>; readonly conversationsExist: boolean },
): SetupGuidance => {
  const outcomes = snapshot.outcomes.map(({ id, state, detail }) => ({
    outcome: id,
    detail,
    // An outcome outranks a skip: one the operator skipped and later completed is done.
    status: state === "done" ? "done" as const : options.skippedOutcomes.includes(id) ? "skipped" as const : state === "in_progress" ? "in_progress" as const : "todo" as const,
  }));
  const completable = outcomes
    .filter((entry) => (entry.status === "todo" || entry.status === "in_progress") && options.actionable.includes(entry.outcome))
    .map((entry) => entry.outcome);
  const phase = !options.dismissed && completable.length > 0 ? "setup" : "open";
  return {
    phase,
    firstConversationHappened: options.conversationsExist,
    outcomes,
    nextOutcomes: phase === "setup" ? completable.slice(0, NEXT_OUTCOME_LIMIT) : [],
  };
};
