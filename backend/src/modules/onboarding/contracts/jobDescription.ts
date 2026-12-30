import type { BackgroundJobRequest } from "../../../shared/background-jobs/index.js";
import type { ExactContentItem } from "../../../shared/domain/exactContent.js";
import type { SlotKey, SlotOrigin, SlotSourceRef, SlotStatus, SlotValue } from "./slots.js";

/**
 * The job description: the brief signed as one approval. Onboarding decides what it holds, which
 * items are drafts and which apply live, what the agent's instruction is, and when it is stale.
 * Composition reads the agent's state and runs the signing as one transaction.
 */

export type JobDescriptionItemKind = "name" | "ai_disclosure" | "instruction" | "greeting" | "language" | "rule" | "routine" | "notes" | "hand_off";

/** `draft` ships with Go live, `live` applies at signing, `fixed` is a product default signing writes nothing for. */
export type JobDescriptionLifecycle = "draft" | "live" | "fixed";

export interface JobDescriptionItem {
  readonly itemKey: string;
  readonly kind: JobDescriptionItemKind;
  readonly lifecycle: JobDescriptionLifecycle;
  /** The operator may untick it before signing. */
  readonly excludable: boolean;
  /** What the card shows for the item; null for an item the card words itself. */
  readonly line: string | null;
  /** Null for a product default. `assumed` when the operator skipped the choice and the brief chose. */
  readonly origin: SlotOrigin | null;
  readonly sourceRef: SlotSourceRef | null;
  /** The exact text signing writes, for the card's "show exact text". */
  readonly exactText: string | null;
  /** A rule or routine whose name the agent already has: signing leaves it out. */
  readonly nameTaken: boolean;
  /** On the hand-off item only: whether a test proved where notices go when the description was drafted. */
  readonly handOffTested?: boolean;
  /** On the hand-off item only: when that was checked, so the line stays true after a later edit. */
  readonly handOffCheckedAt?: string;
}

/** The proposal's payload: a snapshot of the brief at `briefVersion`. */
export interface JobDescriptionPayload {
  /** The assistant's name. */
  readonly name: string;
  /** What the assistant is for, in the operator's language. */
  readonly summary: string;
  /** Whether the agent is published: the card then lists the live items under "applies now". */
  /** `routineDrafted` is false when no routine was written, so the card says there is none for taking a message. */
  readonly presentation: { readonly agentPublished: boolean; readonly routineDrafted: boolean };
  readonly briefId: string;
  readonly briefVersion: number;
  readonly items: readonly JobDescriptionItem[];
}

/** What the job description still waits for before it can be proposed. */
export const jobDescriptionWaits = ["procedure", "assemble", "purpose_missing", "identity_options", "name"] as const;
export type JobDescriptionWait = (typeof jobDescriptionWaits)[number];

/**
 * What Ray does about the job description now: propose it, wait for what it waits for, leave the
 * proposal pending at its current version, propose it again only when asked once the operator
 * dismissed that version, or nothing while a card is open or the brief is signed.
 */
export const jobDescriptionNextSteps = ["propose", "wait", "proposed", "dismissed", "none"] as const;
export type JobDescriptionNext = (typeof jobDescriptionNextSteps)[number];

/** Ray's proposals of a brief's job description, as the brief reads them. */
export interface JobDescriptionProposals {
  /** Where the latest proposal of the job description in the brief's thread at this version token stands; null when there is none, or it ended otherwise. */
  stateAt(input: { workspaceId: string; conversationId: string; operatorUserId: string; briefId: string; versionToken: string }): Promise<"pending" | "dismissed" | null>;
}

export type JobDescriptionDraft =
  | { readonly state: "ready"; readonly payload: JobDescriptionPayload; readonly versionToken: string }
  | { readonly state: "not_ready"; readonly waitingFor: readonly JobDescriptionWait[] }
  | { readonly state: "signed" };

/** Which member of the version token moved, never its value. */
export const jobDescriptionStaleReasons = ["brief_changed", "agent_draft_changed", "agent_changed"] as const;
export type JobDescriptionStaleReason = (typeof jobDescriptionStaleReasons)[number];

/**
 * Why an apply did not sign: an item key the job description does not hold, one that cannot be
 * unticked, an agent that is gone, or a rule or routine name the agent took under the lock.
 */
export const jobDescriptionRefusals = ["unknown_item", "item_not_excludable", "agent_gone", "name_taken"] as const;
export type JobDescriptionRefusal = (typeof jobDescriptionRefusals)[number];

/** What the version token is made of, read together. */
export interface JobDescriptionMembers {
  readonly brief: { readonly id: string; readonly version: number; readonly agentLanguage: string | null };
  readonly agent: {
    /** Null while the agent has no draft. */
    readonly draftGeneration: number | null;
    readonly name: string;
    readonly updatedAt: Date;
    readonly directiveNames: readonly string[];
    readonly routineNames: readonly string[];
  };
}

/** The agent as the job description reads it: what signing would change, and the token's agent members. */
export interface JobDescriptionAgentState {
  readonly name: string;
  readonly assistantDefaultLocale: string | null;
  readonly published: boolean;
  readonly members: JobDescriptionMembers["agent"];
}

/** Where the agent's hand-off notices go, and whether a test proved it, as the draft shows them. */
export interface JobDescriptionHandOff {
  /** The addresses and the webhook's host, never the webhook's URL. */
  readonly places: readonly string[];
  readonly tested: boolean;
  readonly checkedAt: Date;
}

/** Read when a job description is drafted; the signing does not need it. */
export interface JobDescriptionHandOffReader {
  read(input: { workspaceId: string; agentId: string }): Promise<JobDescriptionHandOff>;
}

export interface JobDescriptionAgentFacts {
  read(input: { workspaceId: string; agentId: string }): Promise<JobDescriptionAgentState | null>;
}

type NeverListDirective = SlotValue<"never_list">["items"][number]["directive"];

/** Every write signing makes, after the unticked items are left out. */
export interface JobDescriptionWrites {
  /** Live. */
  readonly name: string;
  /** Live; null leaves the agent's locale as it is. */
  readonly assistantDefaultLocale: string | null;
  /** Draft: purpose, voice and the operator's adjustment, within the instruction's budget. */
  readonly customInstruction: string;
  /** Draft: the exact greeting in the visitors' language, valid for the agent's locale. */
  readonly greeting: ExactContentItem | null;
  /** Drafts, through the starter pack. */
  readonly directives: ReadonlyArray<{ readonly itemKey: string; readonly directive: NeverListDirective }>;
  readonly routine: { readonly itemKey: string; readonly draft: SlotValue<"routine">["draft"] } | null;
  /** The default agent's signed purpose, for the setup state's existing readers. */
  readonly setupPurpose: string;
  /** The slots signing writes: the assumed choices it settles and the unticked items it marks declined. */
  readonly slotWrites: ReadonlyArray<{ readonly key: SlotKey; readonly value: unknown; readonly origin: SlotOrigin; readonly status: SlotStatus }>;
}

export interface JobDescriptionSigning {
  readonly workspaceId: string;
  readonly agentId: string;
  readonly briefId: string;
  /** The brief's version the payload was built at; signing moves it on. */
  readonly expectedBriefVersion: number;
  readonly proposalId: string;
  readonly signedByUserId: string;
  readonly accountId: string;
  readonly writes: JobDescriptionWrites;
  /** Enqueued in the signing's transaction, so the notes are read only if the signing commits. */
  readonly notesJob: BackgroundJobRequest | null;
  /** Enqueued in the same transaction: the go-live card is posted into the thread only if the signing commits. */
  readonly goLiveJob: BackgroundJobRequest;
  /** The signed token compared with the members as the transaction reads them under the agent's lock. */
  readonly staleReason: (members: JobDescriptionMembers) => JobDescriptionStaleReason | null;
}

/** A follow-up that runs after the signing commits failed; the signing stands. */
export type JobDescriptionFollowUp = "side_effects_incomplete";

export type JobDescriptionSigned =
  | { readonly outcome: "signed"; readonly directiveIds: readonly string[]; readonly routineId: string | null; readonly followUp?: JobDescriptionFollowUp }
  | { readonly outcome: "stale"; readonly reason: JobDescriptionStaleReason }
  | { readonly outcome: "refused"; readonly reason: Extract<JobDescriptionRefusal, "name_taken"> };

/**
 * Signs the brief in one transaction that first takes the agent's draft lock: the rules and the
 * routine through the starter pack, the draft instruction and greeting, the live name and locale,
 * the brief marked signed, the setup purpose, and the notes job. Any failure rolls all of it back.
 */
export interface JobDescriptionUnitOfWork {
  sign(input: JobDescriptionSigning): Promise<JobDescriptionSigned>;
}

/** Writes the brief's side of a signing on the signing's own connection. */
export interface BriefSigning {
  /**
   * Marks the brief signed and moves its version on, only while it is still `expectedVersion`,
   * and writes the signing's slots without moving it again; false when the brief moved.
   */
  sign(input: {
    briefId: string;
    expectedVersion: number;
    signedByUserId: string;
    proposalId: string;
    slotWrites: JobDescriptionWrites["slotWrites"];
  }): Promise<boolean>;
}

export type JobDescriptionApplyResult =
  | { readonly outcome: "applied"; readonly appliedRef: JobDescriptionAppliedRef | JobDescriptionSignedAlreadyRef; readonly followUp?: JobDescriptionFollowUp }
  | { readonly outcome: "stale"; readonly reason: JobDescriptionStaleReason }
  | { readonly outcome: "refused"; readonly reason: JobDescriptionRefusal };

/**
 * A retried apply whose own proposal signed the brief already: the signing took effect, and what it
 * wrote is on the agent, so the retry reports it applied without knowing the rows it wrote.
 */
export interface JobDescriptionSignedAlreadyRef {
  readonly briefId: string;
  readonly agentId: string;
  readonly alreadySigned: true;
}

export interface JobDescriptionAppliedRef {
  readonly briefId: string;
  readonly agentId: string;
  readonly directiveIds: readonly string[];
  readonly routineId: string | null;
  readonly excludedItemKeys: readonly string[];
  readonly notesQueued: boolean;
}

/** The job description as Ray proposes and applies it. */
export interface OnboardingBundle {
  /** `forDisplay` is the propose and offer path: a ready draft then says where notices go. */
  draft(input: { workspaceId: string; briefId: string }, options?: { forDisplay?: boolean }): Promise<JobDescriptionDraft>;
  /** The token as the brief and the agent stand now; a proposal built at another token is stale. */
  versionToken(input: { workspaceId: string; briefId: string }): Promise<string>;
  apply(input: {
    workspaceId: string;
    briefId: string;
    versionToken: string;
    excludedItemKeys: readonly string[];
    proposalId: string;
    accountId: string;
    operatorUserId: string;
  }): Promise<JobDescriptionApplyResult>;
}
