import type { JobDescriptionNext, JobDescriptionPayload, JobDescriptionWait, OnboardingBundle, rayAnswerSlots, showableCardTypes } from "../../onboarding/public.js";
import type { CopilotContextContributor } from "../context/contributor.js";
import type { CopilotCardRegistry } from "../messageCards.js";
import type { CopilotThreadStore } from "../threadStore.js";

/**
 * The ports Ray's onboarding mode reads through. The onboarding module owns the brief and decides
 * what it holds; composition implements these over its public service, so the copilot knows a
 * brief only by id and the context it is handed. The slot and card names are the brief's own.
 */

/** What a turn's conversation is for, decided before the model runs. */
export type CopilotTurnMode =
  | { readonly mode: "default" }
  | {
      readonly mode: "onboarding";
      readonly briefId: string;
    };

/** Decides a turn's mode from the conversation it runs in: onboarding when an open brief is bound to it and to this operator. */
export interface CopilotTurnModePort {
  modeFor(input: { workspaceId: string; operatorUserId: string; conversationId: string }): Promise<CopilotTurnMode>;
  /**
   * The onboarding turns the workspace has used against its plan's cap: Ray's operator turns
   * across its onboarding threads, and the turns onboarding ran on the draft. The same number
   * the probes are refused by.
   */
  onboardingTurnsUsed(input: { workspaceId: string }): Promise<number>;
}

/**
 * The brief as Ray reads it on every onboarding turn: trusted runtime data the onboarding module
 * shapes (its slots, sources, open card and the cards that may follow). Null when the brief is gone.
 */
export interface CopilotOnboardingContextPort {
  context(input: { workspaceId: string; briefId: string }): Promise<Readonly<Record<string, unknown>> | null>;
}

/** The onboarding thread a tool call runs in; the brief is the one bound to it, never one the model names. */
export interface CopilotOnboardingThread {
  readonly workspaceId: string;
  readonly operatorUserId: string;
  readonly conversationId: string;
}

type CopilotBriefSource =
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "text"; readonly text: string; readonly title?: string }
  | { readonly kind: "tell_myself" };

type CopilotBriefAnswerSlot = (typeof rayAnswerSlots)[number];

/** An answer to one of the brief's questions, a skip of it, or the operator's verdict on the first answer. */
export type CopilotBriefAnswer =
  | { readonly slot: Exclude<CopilotBriefAnswerSlot, "first_answer">; readonly text: string }
  | { readonly slot: Exclude<CopilotBriefAnswerSlot, "first_answer">; readonly skip: true }
  | { readonly slot: "first_answer"; readonly verdict: "right" | "not_quite"; readonly correction?: string };

/** A card Ray asks the brief to show; the brief decides what it holds, a question card's question included. */
type CopilotOnboardingCard = (typeof showableCardTypes)[number];

/** A card the brief's interview may show next. */
interface CopilotOnboardingCardChoice {
  readonly card: string;
  readonly slot?: string;
}

/** The job description of the thread's brief, ready to propose, or what it still waits for. */
export type CopilotJobDescriptionDraft =
  | { readonly state: "ready"; readonly briefId: string; readonly payload: JobDescriptionPayload; readonly versionToken: string }
  | { readonly state: "not_ready"; readonly waitingFor: readonly JobDescriptionWait[] };

/** What the job description proposal reads and applies through: its token as the brief stands, and the signing. */
export type CopilotOnboardingBundlePort = Pick<OnboardingBundle, "versionToken" | "apply">;

/**
 * What Ray's onboarding tools ask of the brief. Each call names the thread, and the brief's owner
 * finds the brief bound to it and applies its own rules: which sources it takes, which slots are
 * open, and which cards its plan allows.
 */
export interface CopilotOnboardingPort {
  /** A source the brief already holds comes back as it is, with `alreadyOnBrief`. */
  addSource(thread: CopilotOnboardingThread, source: CopilotBriefSource): Promise<{ readonly sourceId: string; readonly kind: string; readonly state: string; readonly alreadyOnBrief: boolean }>;
  recordAnswer(
    thread: CopilotOnboardingThread,
    answer: CopilotBriefAnswer,
  ): Promise<{
    readonly slot: string;
    readonly status: string;
    readonly origin: string;
    readonly nextCards: readonly CopilotOnboardingCardChoice[];
    readonly openCard: CopilotOnboardingCardChoice | null;
    readonly jobDescription: { readonly next: JobDescriptionNext };
  }>;
  /** The type and reference of the card row to create, once the plan allows the card; a refusal otherwise. */
  cardFor(thread: CopilotOnboardingThread, card: CopilotOnboardingCard): Promise<{ readonly cardType: string; readonly cardRef: Readonly<Record<string, unknown>> }>;
  /** The job description to propose; a refusal once the brief is signed. */
  jobDescription(thread: CopilotOnboardingThread): Promise<CopilotJobDescriptionDraft>;
}

/**
 * Everything the onboarding mode brings to Ray, as one object composition builds once: the card
 * types its tools and posts show, which turns run in it, the brief block those turns read, and the
 * ports its own tools call. The catalog builds the tools from `tools`, so they are governed and
 * reviewed with every other tool; the turn loop and the proactive job read the rest. The job
 * description's proposal adapter is not the mode's: it is registered with the first-party ones.
 */
export interface CopilotModeContribution {
  readonly cards: CopilotCardRegistry;
  readonly modes: CopilotTurnModePort;
  readonly context: CopilotContextContributor;
  readonly tools: {
    readonly onboarding: CopilotOnboardingPort;
    /** Where a shown card's row lives until the turn's message carries it, and where an open one is found again. */
    readonly onboardingCards: Pick<CopilotThreadStore, "createCard" | "listCards">;
  };
}
