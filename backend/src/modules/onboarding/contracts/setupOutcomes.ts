/**
 * The five outcomes that replace the six setup steps, and the ports that read them. Every consumer
 * of setup (the workspace summary, the setup-state route, Ray's context) reads `SetupOutcomesReader`;
 * the facts behind it come from `SetupOutcomeFactsStore` and `HandOffDestinationPort`, which
 * composition implements over Postgres and the contact-delivery resolver.
 */
export const setupOutcomeIds = [
  "job_description_signed",
  "material_read",
  "hand_off_tested",
  "live",
  "first_conversation",
] as const;
export type SetupOutcomeId = (typeof setupOutcomeIds)[number];

export const setupOutcomeStates = ["todo", "in_progress", "done"] as const;
export type SetupOutcomeState = (typeof setupOutcomeStates)[number];

export const setupOutcomeDetailKinds = [
  "drafting", "reading", "processing_file", "limited_by_plan", "crawl_failed", "nothing_readable",
  "no_hand_off", "destination_only", "notice_sent", "mail_not_sent", "notice_refused",
  "no_public_door", "unconfirmed", "by_operator", "by_visitor",
] as const satisfies ReadonlyArray<SetupOutcomeDetail["kind"]>;

/** What an outcome currently looks like, as a typed value; the wording is the reader's to write. */
export type SetupOutcomeDetail =
  | { readonly kind: "drafting" }
  | { readonly kind: "reading"; readonly pagesReady: number; readonly pagesKnown: number }
  | { readonly kind: "processing_file"; readonly documentId: string }
  | { readonly kind: "limited_by_plan" }
  /** A site's crawl could not start, and nothing else was read. */
  | { readonly kind: "crawl_failed" }
  | { readonly kind: "nothing_readable" }
  | { readonly kind: "no_hand_off" }
  | { readonly kind: "destination_only" }
  | { readonly kind: "notice_sent" }
  | { readonly kind: "mail_not_sent" }
  | { readonly kind: "notice_refused" }
  | { readonly kind: "no_public_door" }
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "by_operator" }
  | { readonly kind: "by_visitor" };

export interface SetupOutcome {
  readonly id: SetupOutcomeId;
  readonly state: SetupOutcomeState;
  readonly detail: SetupOutcomeDetail | null;
}

/** `eligible` and `open` show the onboarding view; `done` and `ineligible` do not. */
export type OnboardingState = "eligible" | "open" | "done" | "ineligible";

export interface SetupOutcomesSnapshot {
  /** The agent the outcomes describe: the open brief's agent, else the default agent, else none. */
  readonly agentId: string | null;
  readonly briefId: string | null;
  readonly onboardingState: OnboardingState;
  /** Whether the workspace has any production conversation: what licenses talking about real conversations. */
  readonly hasProductionConversation: boolean;
  /** Always the five outcomes, in flow order. */
  readonly outcomes: ReadonlyArray<SetupOutcome>;
}

/** What a consumer asks of setup: the outcomes of a workspace, derived from what the server observed. */
export interface SetupOutcomesReader {
  read(input: { readonly workspaceId: string; readonly dismissed: boolean }): Promise<SetupOutcomesSnapshot>;
}

/** The latest delivery an agent's production conversations produced, as the notice's outcome. */
export type HandOffDeliveryOutcome = "sent" | "not_dispatched" | "refused";

/** The `notification_deliveries` kinds a hand-off produces; every read of a hand-off's notice filters on them. */
export const HAND_OFF_DELIVERY_KINDS = ["handoff", "contact_request"];

/** Whether an agent is published, and whether a public door (the hosted link or the website embed) is switched on. */
export interface LiveSurface {
  readonly published: boolean;
  readonly hasPublicDoor: boolean;
}

/** One agent's live surface, read on its own: what setup's `live` outcome and the go-live card both ask. */
export interface AgentLiveSurface {
  read(input: { workspaceId: string; agentId: string }): Promise<LiveSurface>;
}

export interface SetupBriefFacts {
  readonly id: string;
  readonly signed: boolean;
  readonly setupCompleted: boolean;
  readonly settledSlotCount: number;
  readonly firstConversationBy: "operator" | "visitor" | null;
}

/** What the material read depends on: the documents and the crawl of the sources in scope. */
export interface SetupMaterialFacts {
  /** A brief's own sources when the agent has a brief with sources, else every source in the workspace. */
  readonly scope: "brief" | "workspace";
  readonly sourceCount: number;
  readonly hasReadyDocument: boolean;
  readonly hasFailedDocument: boolean;
  /** A document that is still being read, if any. */
  readonly unfinishedDocumentId: string | null;
  readonly crawl: { readonly pagesReady: number; readonly pagesKnown: number } | null;
  /** "I'll tell you myself": the notes slot is settled. */
  readonly tellMyselfSettled: boolean;
  /** A site the brief was given whose crawl has not started yet, while it waits for the first question. */
  readonly websiteAwaitingCrawl: boolean;
  /** The plan left no room to crawl a brief's site, or cut its crawl short. */
  readonly limitedByPlan: boolean;
  /** A brief's site whose crawl start gave up. */
  readonly crawlStartFailed: boolean;
}

export interface SetupOutcomeFacts {
  readonly agentId: string | null;
  readonly brief: SetupBriefFacts | null;
  readonly material: SetupMaterialFacts;
  /** The stored outcome of the latest hand-off delivery of a production conversation, as the table holds it; the domain reads it. */
  readonly latestHandOffDelivery: string | null;
  readonly live: LiveSurface;
  readonly workspaceHasPublishedAgent: boolean;
  /** A production conversation on a visitor channel that got a reply from the agent itself. */
  readonly hasFirstConversation: boolean;
  /** Any production conversation in the workspace on any channel, operator tests and Ray probes excluded. */
  readonly hasProductionConversation: boolean;
}

/** The rows setup is read from. Every read is scoped to the workspace and, where it names one, the agent. */
export interface SetupOutcomeFactsStore {
  read(workspaceId: string): Promise<SetupOutcomeFacts>;
}

/** Whether a hand-off would reach someone, asked of the resolver that delivers notices. */
export interface HandOffDestinationPort {
  hasDestination(input: { readonly workspaceId: string; readonly agentId: string }): Promise<boolean>;
}
