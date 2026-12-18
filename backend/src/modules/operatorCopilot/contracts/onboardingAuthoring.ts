/**
 * The ports Ray's onboarding mode reads through. The onboarding module owns the brief and decides
 * what it holds; composition implements these over its public service, so the copilot knows a
 * brief only by id and the context it is handed.
 */

/** What a turn's conversation is for, decided before the model runs. */
export type CopilotTurnMode =
  | { readonly mode: "default" }
  | {
      readonly mode: "onboarding";
      readonly briefId: string;
      /**
       * Every Ray conversation one of the workspace's onboarding briefs is bound to, this one
       * included. The onboarding turn cap counts the operator turns across all of them.
       */
      readonly threadIds: readonly string[];
    };

/** Decides a turn's mode from the conversation it runs in: onboarding when an open brief is bound to it and to this operator. */
export interface CopilotTurnModePort {
  modeFor(input: { workspaceId: string; operatorUserId: string; conversationId: string }): Promise<CopilotTurnMode>;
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

export type CopilotBriefSource =
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "text"; readonly text: string; readonly title?: string }
  | { readonly kind: "tell_myself" };

export const copilotBriefAnswerSlots = ["first_question", "procedure", "notes", "voice_adjustment", "correction"] as const;
export type CopilotBriefAnswerSlot = (typeof copilotBriefAnswerSlots)[number];

export const copilotOnboardingCards = ["question", "voice", "name", "never_list", "go_live"] as const;
export type CopilotOnboardingCard = (typeof copilotOnboardingCards)[number];

/** A card the brief's interview may show next. */
export interface CopilotOnboardingCardChoice {
  readonly card: string;
  readonly slot?: string;
}

/**
 * What Ray's onboarding tools ask of the brief. Each call names the thread, and the brief's owner
 * finds the brief bound to it and applies its own rules: which sources it takes, which slots are
 * open, and which cards its plan allows.
 */
export interface CopilotOnboardingPort {
  addSource(thread: CopilotOnboardingThread, source: CopilotBriefSource): Promise<{ readonly sourceId: string; readonly kind: string; readonly state: string }>;
  recordAnswer(
    thread: CopilotOnboardingThread,
    answer: { readonly slot: CopilotBriefAnswerSlot; readonly text: string } | { readonly slot: CopilotBriefAnswerSlot; readonly skip: true },
  ): Promise<{ readonly slot: string; readonly status: string; readonly origin: string; readonly nextCards: readonly CopilotOnboardingCardChoice[] }>;
  /** The type and reference of the card row to create, once the plan allows the card; a refusal otherwise. */
  cardFor(thread: CopilotOnboardingThread, card: { readonly card: CopilotOnboardingCard; readonly slot?: string }): Promise<{ readonly cardType: string; readonly cardRef: Readonly<Record<string, unknown>> }>;
}
