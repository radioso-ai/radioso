import type { CopilotConversation } from "./service.js";

/** A row of `copilot_message_cards`: the card, the message it rides on, and whether it was answered. */
export interface CopilotStoredCard {
  readonly id: string;
  readonly workspaceId: string;
  readonly conversationId: string;
  /** Null until the turn that showed the card persists its message. */
  readonly messageId: string | null;
  readonly cardType: string;
  readonly cardRef: Readonly<Record<string, unknown>>;
  readonly answeredAt: Date | null;
  readonly answerMessageId: string | null;
  readonly createdAt: Date;
}

/** What a thread's open view polls: the newest message and whether a turn is running. */
export interface CopilotThreadHead {
  readonly latestMessageId: string | null;
  readonly status: CopilotConversation["status"];
}

/** Where a server-written message stands before it is written: read so a rerun or a busy thread costs no model call. */
export type CopilotPostState = "posted" | "conversation_gone" | "turn_running" | "open";

/** A message the server writes into a thread outside a turn, with what it carries. */
export interface CopilotPostedMessage {
  readonly workspaceId: string;
  readonly conversationId: string;
  /** Derived from the event it reports, so a rerun of the same post finds the first one. */
  readonly messageId: string;
  /** May be empty: the card or proposal it carries then speaks for it. */
  readonly content: string;
  readonly attach?:
    | { readonly card: { readonly cardId: string; readonly cardType: string; readonly cardRef: Readonly<Record<string, unknown>> } }
    | { readonly proposal: { readonly proposalId: string } };
  /** `wait` writes nothing while a turn runs on the thread; `post` writes anyway, for a message that must not be lost. */
  readonly whileTurnRuns: "wait" | "post";
}

/**
 * Reads and writes on Ray's threads beyond a turn's own messages: the cards its messages carry,
 * the head an open view polls, and the operator turns the onboarding turn cap counts. Kept apart from
 * `CopilotRepositoryPort` so the turn loop's own store stays the narrow port its many test doubles
 * implement.
 */
export interface CopilotThreadStore {
  /** The operator messages in these conversations of the workspace: one per turn the operator took. */
  countOperatorMessages(input: { workspaceId: string; conversationIds: readonly string[] }): Promise<number>;
  /** Null for a conversation that is not this operator's. */
  head(input: { workspaceId: string; operatorUserId: string; conversationId: string }): Promise<CopilotThreadHead | null>;
  createCard(input: { workspaceId: string; conversationId: string; cardType: string; cardRef: Readonly<Record<string, unknown>> }): Promise<CopilotStoredCard>;
  /** Attaches cards a turn showed to the message it persisted; a card already on a message keeps it. */
  attachCardsToMessage(input: { workspaceId: string; conversationId: string; cardIds: readonly string[]; messageId: string }): Promise<void>;
  findCard(input: { workspaceId: string; conversationId: string; cardId: string }): Promise<CopilotStoredCard | null>;
  /** The conversation's cards, oldest first. */
  listCards(input: { workspaceId: string; conversationId: string }): Promise<ReadonlyArray<CopilotStoredCard>>;
  /** Marks the card answered once its owner holds an answer; a card already marked keeps its time. */
  markCardAnswered(input: { workspaceId: string; cardId: string; answeredAt: Date }): Promise<void>;
  recordCardAnswerMessage(input: { workspaceId: string; cardId: string; answerMessageId: string }): Promise<void>;
  postState(input: { workspaceId: string; conversationId: string; messageId: string }): Promise<CopilotPostState>;
  /**
   * Writes a completed Ray message and its card or proposal in one transaction that holds the
   * conversation row, so a turn cannot start halfway through it; no turn lock is taken. `duplicate`
   * when a message with this id is already there, or the proposal it carries is already on another
   * message, which keeps it; `turn_running` when the thread is mid-turn and the post waits.
   */
  postMessage(input: CopilotPostedMessage): Promise<"posted" | "duplicate" | "conversation_gone" | "turn_running">;
}
