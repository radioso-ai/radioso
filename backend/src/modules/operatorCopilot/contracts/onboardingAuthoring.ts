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
