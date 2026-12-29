import type { MessageSource } from "@radioso/conversation-contract";
import { z } from "zod";

import type { UserMessageInputMetadata } from "./chatInputMetadata.js";
import type { GroundingDiagnosticSnapshot } from "./groundingDiagnostic.js";
import type { RecordedActionResult } from "./recordedActionResult.js";

export type MessageRole = "user" | "assistant" | "system";

/**
 * How much of a stored assistant reply the caller heard before speaking over it, counted in the
 * characters the channel spoke (the reply as speech text), not in the stored content. `partial`:
 * the caller cut the reply off while it was still being spoken, so only the sentences they heard
 * whole are stored, and `spokenCharacterCount` counts what reached the channel's runtime;
 * otherwise the reply finished and is stored whole.
 */
export const replyInterruptionSchema = z.object({
  heardCharacterCount: z.number().int().nonnegative(),
  spokenCharacterCount: z.number().int().nonnegative(),
  partial: z.boolean(),
});
export type ReplyInterruption = z.infer<typeof replyInterruptionSchema>;

/**
 * Where a teammate's reply stands on a conversation whose caller hears replies rather than reads
 * them, as readers see it: `pending` from the moment it is stored, `spoken` once a turn of the call
 * spoke it and the caller heard it to its end (`spokenAt`: when that turn ended), `skipped` when
 * it has no words a call can speak. A call speaks only when its caller does, so a reply waits for
 * the caller's next turn.
 */
export const operatorReplySpeechSchema = z.object({
  state: z.enum(["pending", "spoken", "skipped"]),
  spokenAt: z.string().datetime().optional(),
});
export type OperatorReplySpeech = z.infer<typeof operatorReplySpeechSchema>;

export interface MessageRecord {
  id: string;
  conversationId: string;
  workspaceId: string;
  role: MessageRole;
  content: string;
  source?: MessageSource;
  metadata?: Record<string, unknown>;
  inputMetadata?: UserMessageInputMetadata;
  skillName?: string;
  skillOutcome?: string;
  skillStatus?: string;
  /** Visitor-perceived time from request receipt through the final assistant answer, in milliseconds. */
  totalLatencyMs?: number;
  grounding?: GroundingDiagnosticSnapshot;
  /** On an assistant reply the caller spoke over: how much of it they heard. */
  interruption?: ReplyInterruption;
  /** On a teammate's reply to a caller: whether the call has spoken it yet. */
  speech?: OperatorReplySpeech;
  createdAt: Date;
}

export const deriveMessageSourceFromRole = (role: MessageRole): MessageSource => {
  switch (role) {
    case "user":
      return "customer";
    case "assistant":
      return "ai_agent";
    case "system":
      return "system";
  }
};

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
    /**
     * What the turn's skills returned that this reply tells the visitor (#2045). Written with the
     * reply and never on the record a read returns: a later answer asks for it by its own port.
     */
    actionResults?: readonly RecordedActionResult[];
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
