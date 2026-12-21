import {
  setupOutcomeIds,
  type HandOffDestination,
  type HandOffDestinationPort,
  type HandOffTarget,
  type OnboardingState,
  type SetupOutcome,
  type SetupOutcomeDetail,
  type SetupOutcomeFacts,
  type SetupOutcomeFactsStore,
  type SetupOutcomeId,
  type SetupOutcomesReader,
  type SetupOutcomesSnapshot,
} from "./contracts/setupOutcomes.js";
import { handOffDeliveryOf } from "./domain/handOffDelivery.js";

const NO_DESTINATION: HandOffDestination = { emails: [], emailsFromOwner: false, webhookHost: null, changedAt: null, via: "none" };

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

const outcomeOf = (state: SetupOutcome["state"], detail: SetupOutcomeDetail): SetupOutcome => ({ id: "hand_off_tested", state, detail });

const handOffTargetOf = ({ emails, emailsFromOwner, webhookHost }: HandOffDestination): HandOffTarget => {
  if (emails.length === 0) return "webhook";
  const mail = emailsFromOwner ? "owner" : "recipients";
  return webhookHost === null ? mail : `${mail}_and_webhook`;
};

const sameAddress = (left: string, right: string): boolean => left.trim().toLowerCase() === right.trim().toLowerCase();

/**
 * The first row that matches wins. A destination alone is not a test: only a receipt or a webhook
 * that answered turns the outcome done, and both are tied to where hand-offs go now, so a changed
 * destination drops the proof. A notice's outcome is reported as it happened, so an operator on the
 * `log` mail driver hears "recorded, not sent" instead of silence.
 */
const handOffTested = (facts: SetupOutcomeFacts, destination: HandOffDestination, inboxChoice: boolean): SetupOutcome => {
  const hasDestination = destination.emails.length > 0 || destination.webhookHost !== null;
  if (!hasDestination && !inboxChoice) return outcomeOf("todo", { kind: "no_hand_off" });
  const { receivedEmails, webhookDelivered, latestNotice } = facts.handOff;
  if (receivedEmails.some((received) => destination.emails.some((address) => sameAddress(address, received)))) {
    return outcomeOf("done", { kind: "received" });
  }
  const { webhookHost, changedAt } = destination;
  if (webhookHost !== null && webhookDelivered.some((delivered) => delivered.host === webhookHost && (changedAt === null || delivered.at > changedAt))) {
    return outcomeOf("done", { kind: "webhook_delivered" });
  }
  if (inboxChoice) return outcomeOf("in_progress", { kind: "inbox_only" });
  if (latestNotice === null) return outcomeOf("in_progress", { kind: "destination_only", to: handOffTargetOf(destination) });
  const notice = handOffDeliveryOf(latestNotice.outcome);
  switch (notice.outcome) {
    case "sent": return outcomeOf("in_progress", { kind: "notice_sent" });
    case "not_dispatched": return outcomeOf("in_progress", { kind: "mail_not_sent" });
    case "refused": return outcomeOf("in_progress", { kind: "notice_refused", reason: notice.reason });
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

/**
 * The five outcomes, in flow order, from the facts of one agent. `inboxChoice` is the brief's
 * "I'll watch the Inbox" answer; nothing reads it yet, so every caller leaves it false.
 */
export const deriveSetupOutcomes = (facts: SetupOutcomeFacts, destination: HandOffDestination, options: { readonly inboxChoice?: boolean } = {}): SetupOutcome[] =>
  facts.agentId === null
    ? setupOutcomeIds.map((id) => ({ id, state: "todo" as const, detail: id === "hand_off_tested" ? { kind: "no_hand_off" as const } : null }))
    : [jobDescriptionSigned(facts), materialRead(facts), handOffTested(facts, destination, options.inboxChoice ?? false), live(facts), firstConversation(facts)];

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
    // One description serves both the delivery-log read and the rule.
    const described = new Map<string, Promise<HandOffDestination>>();
    const destinationOf = (agentId: string): Promise<HandOffDestination> => {
      const known = described.get(agentId) ?? this.deps.handOff.describe({ workspaceId: input.workspaceId, agentId });
      described.set(agentId, known);
      return known;
    };
    const facts = await this.deps.facts.read(input.workspaceId, destinationOf);
    const destination = facts.agentId === null ? NO_DESTINATION : await destinationOf(facts.agentId);
    return {
      agentId: facts.agentId,
      briefId: facts.brief?.id ?? null,
      onboardingState: deriveOnboardingState(facts, input.dismissed),
      hasProductionConversation: facts.hasProductionConversation,
      outcomes: deriveSetupOutcomes(facts, destination),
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
  options: {
    readonly dismissed: boolean;
    readonly skippedOutcomes: ReadonlyArray<SetupOutcomeId>;
    readonly actionable: ReadonlyArray<SetupOutcomeId>;
    readonly conversationsExist: boolean;
    /** Where the workspace's onboarding stands; a workspace whose setup is over is never taken back into it for the hand-off test. */
    readonly onboardingState: OnboardingState;
  },
): SetupGuidance => {
  const outcomes = snapshot.outcomes.map(({ id, state, detail }) => ({
    outcome: id,
    detail,
    // An outcome outranks a skip: one the operator skipped and later completed is done.
    // The Inbox choice is a choice, not a proof: it is reported as skipped so it never holds setup open.
    status: state === "done" ? "done" as const : options.skippedOutcomes.includes(id) || detail?.kind === "inbox_only" ? "skipped" as const : state === "in_progress" ? "in_progress" as const : "todo" as const,
  }));
  // An untested hand-off steers setup only while setup is in progress: a workspace whose brief
  // completed setup (`done`), or that went live without one (`ineligible`), keeps its owner-fallback
  // destination untested without being reopened. The other outcomes stay as they were.
  const setupOver = options.onboardingState === "done" || options.onboardingState === "ineligible";
  const completable = outcomes
    .filter((entry) => (entry.status === "todo" || entry.status === "in_progress") && options.actionable.includes(entry.outcome) && !(setupOver && entry.outcome === "hand_off_tested"))
    .map((entry) => entry.outcome);
  const phase = !options.dismissed && completable.length > 0 ? "setup" : "open";
  return {
    phase,
    firstConversationHappened: options.conversationsExist,
    outcomes,
    nextOutcomes: phase === "setup" ? completable.slice(0, NEXT_OUTCOME_LIMIT) : [],
  };
};
