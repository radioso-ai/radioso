import type { MessageSource } from "@radioso/conversation-contract";

import type { UserMessageInputMetadata } from "./chatInputMetadata.js";
import type { GroundingDiagnosticSnapshot } from "./groundingDiagnostic.js";
import type { MessageRecord, MessageRole, ReplyInterruption } from "./messageRecord.js";

export interface ConversationMessageSummary {
  messageCount: number;
  userMessageCount: number;
  assistantMessageCount: number;
  /** The words of the conversation's opening visitor message; null when none has words. */
  preview: string | null;
  /** The photos of the message the preview is read from; a conversation nobody wrote a word in previews as its first photo message. */
  previewPhotoCount: number;
}

export interface TailReadInput {
  /** The tail cursor's `createdAt` text, verbatim — see {@link MessageRepositoryPort.listSinceByConversationId}. */
  sinceCreatedAt?: string;
  sinceId?: string;
  /** The `markedAt` key of the tail cursor: when the newest marker it delivered was recorded. */
  sinceMarkedAt?: string;
  limit: number;
  redeliverMarkedReplies?: boolean;
}

export interface MessageRepositoryPort {
  findByIdAndWorkspaceId(workspaceId: string, messageId: string): Promise<MessageRecord | null>;
  listByConversationId(workspaceId: string, conversationId: string): Promise<MessageRecord[]>;
  /**
   * The newest `limit` messages, oldest first. `roles` filters before the limit, so a filtered-out
   * row never takes a place in the window. `answeredOnly` keeps the messages recorded no later than
   * the conversation's latest assistant message: a turn's reply is stored when the turn commits, so
   * the visitor message of a turn still running has none after it and is left out.
   */
  listRecentByConversationId(
    workspaceId: string,
    conversationId: string,
    limit: number,
    options?: { roles?: readonly MessageRole[]; answeredOnly?: boolean },
  ): Promise<MessageRecord[]>;
  /**
   * The newest `limit` messages recorded before the conversation's message `beforeMessageId` in
   * `(created_at, id)` order, oldest first. The boundary is that message's own `(created_at, id)`,
   * read by id at the store's full timestamp precision, and applies before the limit, so messages
   * recorded after it never take a place. A boundary that is not a message of the conversation has
   * nothing before it.
   */
  listBeforeByConversationId(
    workspaceId: string,
    conversationId: string,
    input: { beforeMessageId: string; limit: number },
  ): Promise<MessageRecord[]>;
  countByConversationId(workspaceId: string, conversationId: string): Promise<number>;
  listWindowByConversationId(
    workspaceId: string,
    conversationId: string,
    input: { limit: number; offset?: number; cursor?: string },
  ): Promise<{ messages: MessageRecord[]; total: number; nextCursor: string | null; hasMore: boolean }>;
  /**
   * The messages after the `(sinceCreatedAt, sinceId)` cursor, oldest first. `sinceCreatedAt` is
   * the cursor's `createdAt` text verbatim — full microsecond precision when the cursor was cut
   * from this repository, millisecond precision for an older cursor — compared against the
   * `created_at` column at that same precision; never convert it to a JS `Date` first, which
   * would round it down to milliseconds and let the newest row in a page match its own cursor
   * again on the next poll. With `redeliverMarkedReplies`, the read also returns, in the same
   * order, the conversation's assistant replies at or before the cursor whose marker (an
   * interruption, or a teammate's reply spoken to the caller) was recorded since the cursor's
   * message (and after `sinceMarkedAt`, the newest marker the cursor already delivered); the
   * returned cursor carries that newest marker as `markedAt`, so each marker arrives once.
   */
  listSinceByConversationId(
    workspaceId: string,
    conversationId: string,
    input: TailReadInput,
  ): Promise<{ messages: MessageRecord[]; latestCursor: string | null }>;
  summarizeByConversationIds(
    workspaceId: string,
    conversationIds: string[],
  ): Promise<Map<string, ConversationMessageSummary>>;
  create(input: {
    id?: string;
    conversationId: string;
    workspaceId: string;
    role: MessageRole;
    content: string;
    source?: MessageSource;
    operatorAccountId?: string;
    operatorUserId?: string;
    operatorDisplayName?: string;
    /** A teammate's reply the conversation's caller hears on their next turn: stored as pending speech. */
    pendingSpeech?: boolean;
    /**
     * A reply stored already cut short, such as the heard part of one cut off mid-stream: its
     * marker, kept where a later mark keeps one, so no later mark changes it.
     */
    interruption?: ReplyInterruption;
    inputMetadata?: UserMessageInputMetadata;
    metadata?: Record<string, unknown>;
    skillName?: string;
    skillOutcome?: string;
    skillStatus?: string;
    totalLatencyMs?: number;
    grounding?: GroundingDiagnosticSnapshot;
  }): Promise<MessageRecord>;
  /**
   * Deletes one user message of the conversation, for a turn whose input a newer request replaced
   * before it answered. Rows that reference the message follow their foreign keys: usage events
   * keep the spend with the link cleared; coverage assessments, facets and facet jobs go with it.
   * Resolves false when the conversation has no user message with that id.
   */
  deleteUserMessage(input: { workspaceId: string; conversationId: string; messageId: string }): Promise<boolean>;
}

/** What a stored message is created from. */
export type MessageCreateInput = Parameters<MessageRepositoryPort["create"]>[0];
