/**
 * The five outcomes that replace the six setup steps, and the ports that read them. Every consumer
 * of setup (the workspace summary, the setup-state route, Ray's context) reads `SetupOutcomesReader`;
 * the facts behind it come from `SetupOutcomeFactsStore` and `HandOffDestinationPort`, which
 * composition implements over Postgres and the contact-delivery resolver.
 */
import type { ContactDeliveryRoute } from "../../../shared/domain/contactDeliveryRoute.js";

export const setupOutcomeIds = [
  "job_description_signed",
  "material_read",
  "hand_off_tested",
  "live",
  "first_conversation",
] as const;
export type SetupOutcomeId = (typeof setupOutcomeIds)[number];

/** Why a notice was not sent: the delivery's own refusal outcomes, as stored. */
export const noticeRefusalReasons = ["skipped_unconfirmed", "skipped_revoked", "skipped_suppressed", "skipped_cap", "failed"] as const;
export type NoticeRefusalReason = (typeof noticeRefusalReasons)[number];

export const setupOutcomeStates = ["todo", "in_progress", "done"] as const;
export type SetupOutcomeState = (typeof setupOutcomeStates)[number];

export const setupOutcomeDetailKinds = [
  "drafting", "reading", "processing_file", "limited_by_plan", "crawl_failed", "nothing_readable",
  "no_hand_off", "destination_only", "notice_sent", "mail_not_sent", "notice_refused", "received", "webhook_delivered", "inbox_only",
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
  /** A destination exists and no notice has gone to it; `to` says where notices go, so the wording is true for a webhook-only agent too. */
  | { readonly kind: "destination_only"; readonly to: HandOffTarget }
  | { readonly kind: "notice_sent" }
  | { readonly kind: "mail_not_sent" }
  /** A notice was refused or failed; `reason` is the delivery's own outcome, absent on a snapshot older than the field. */
  | { readonly kind: "notice_refused"; readonly reason?: NoticeRefusalReason }
  /** A test copy to an address in the current destination was opened and confirmed. */
  | { readonly kind: "received" }
  /** The current webhook answered a notice, so the notice was delivered; nobody confirmed reading it. */
  | { readonly kind: "webhook_delivered" }
  /** The operator chose to watch the Inbox: a choice, not a proof. */
  | { readonly kind: "inbox_only" }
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

/** The kinds that prove or report where a hand-off goes: a visitor's hand-off and the operator's own test notice. */
export const HAND_OFF_NOTICE_KINDS = [...HAND_OFF_DELIVERY_KINDS, "test"];

/** The channel a delivery row records: a mail address or a webhook host. */
export type NoticeChannel = "email" | "webhook";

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

/**
 * The delivery log read for one agent, across both channels. Production rows are those of a
 * production conversation; test notices have no conversation. Bounded reads, newest first.
 */
export interface HandOffProofFacts {
  /** Addresses a test copy was confirmed at (at most 25, newest first), lowercased. */
  readonly receivedEmails: ReadonlyArray<string>;
  /**
   * Webhook notices the current host answered after the destination last changed (at most 10,
   * newest first). `at` is when the notice was created, or for a real notice the earlier of that
   * and the release its conversation was pinned to being published: a release published before
   * the change posts through the skill as it was then.
   */
  readonly webhookDelivered: ReadonlyArray<{ readonly host: string; readonly at: Date }>;
  /** The latest test or production notice to the current destination: its stored outcome, as the table holds it, and its channel. */
  readonly latestNotice: { readonly outcome: string; readonly channel: NoticeChannel } | null;
}

export interface SetupOutcomeFacts {
  readonly agentId: string | null;
  readonly brief: SetupBriefFacts | null;
  readonly material: SetupMaterialFacts;
  /** What the delivery log says about where this agent's hand-offs go and whether they got there. */
  readonly handOff: HandOffProofFacts;
  readonly live: LiveSurface;
  readonly workspaceHasPublishedAgent: boolean;
  /** A production conversation on a visitor channel that got a reply from the agent itself. */
  readonly hasFirstConversation: boolean;
  /** Any production conversation in the workspace on any channel, operator tests and Ray probes excluded. */
  readonly hasProductionConversation: boolean;
}

/** The rows setup is read from. Every read is scoped to the workspace and, where it names one, the agent. */
export interface SetupOutcomeFactsStore {
  /**
   * `destinationOf` says where the setup agent's hand-offs go now, once the store has found the
   * agent: the delivery log is read only for that destination, so a notice sent elsewhere before
   * the destination changed is neither proof nor the latest notice.
   */
  read(workspaceId: string, destinationOf: (agentId: string) => Promise<HandOffDestination>): Promise<SetupOutcomeFacts>;
}

/**
 * Where notices go, as the plan words it: mail to the workspace owner (the fallback when no
 * recipients are set) or to the recipients the operator set, with the webhook alongside when one
 * is set; a webhook alone when no address would take the mail.
 */
export const handOffTargets = ["owner", "owner_and_webhook", "recipients", "recipients_and_webhook", "webhook"] as const;
export type HandOffTarget = (typeof handOffTargets)[number];

/** Where an agent's hand-offs go right now, asked of the resolver that delivers notices. */
export interface HandOffDestination {
  readonly emails: ReadonlyArray<string>;
  /** The addresses are the workspace owner's because no recipients were set; a webhook alone leaves them so. */
  readonly emailsFromOwner: boolean;
  /** The webhook's host alone: the URL is the webhook's signing secret and never leaves composition. */
  readonly webhookHost: string | null;
  /** When the skill that resolves the destination last changed; null when the owner fallback or the agent's setting resolves it. */
  readonly changedAt: Date | null;
  readonly via: ContactDeliveryRoute;
}

/** Whether a hand-off would reach someone, and where, asked of the resolver that delivers notices. */
export interface HandOffDestinationPort {
  describe(input: { readonly workspaceId: string; readonly agentId: string }): Promise<HandOffDestination>;
}
