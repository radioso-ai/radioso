/** A usage-limit profile (a plan's caps) as the service reads and writes it, and its row mapping. */

export interface UsageLimitProfile {
  key: string;
  displayName: string;
  monthlyAnswerLimit: number | null;
  storedDocumentLimit: number | null;
  storedIndexedByteLimit: number | null;
  monthlyIndexedByteLimit: number | null;
  /** When set, the account is metered in conversations (see `usageWeight`)
   *  and `monthlyAnswerLimit` is ignored. */
  monthlyConversationLimit: number | null;
  /** A customer conversation is charged once per this many replies. */
  repliesPerConversation: number;
  /** Public chat messages per minute across all of one workspace's visitors. Null keeps the
   *  deployment's own workspace budget, not unlimited. */
  publicChatMessagesPerMinute: number | null;
  createdAt: string;
  updatedAt: string;
}

const toNullableNumber = (value: unknown): number | null => {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  return null;
};

export const mapProfile = (row: {
  key: string;
  display_name: string;
  monthly_answer_limit: number | null;
  stored_document_limit: number | null;
  stored_indexed_byte_limit: number | string | null;
  monthly_indexed_byte_limit: number | string | null;
  monthly_conversation_limit: number | null;
  replies_per_conversation: number;
  public_chat_messages_per_minute: number | null;
  created_at: Date;
  updated_at: Date;
}): UsageLimitProfile => ({
  key: row.key,
  displayName: row.display_name,
  monthlyAnswerLimit: row.monthly_answer_limit,
  storedDocumentLimit: row.stored_document_limit,
  storedIndexedByteLimit: toNullableNumber(row.stored_indexed_byte_limit),
  monthlyIndexedByteLimit: toNullableNumber(row.monthly_indexed_byte_limit),
  monthlyConversationLimit: row.monthly_conversation_limit,
  repliesPerConversation: row.replies_per_conversation,
  publicChatMessagesPerMinute: row.public_chat_messages_per_minute,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});
