import type { SelectedHistoryItem } from '@/components/dashboard/history/history-list'
import type { AudiencePulseQuestionAnchor } from '@/lib/api-audience-pulse'

/**
 * The conversation open over the report. `anchorMessageId` is the report's question it was opened
 * on, which keeps the thread as of that question; it is null for a conversation the operator moved
 * to from there, which reads as it does anywhere else: whole and live.
 */
export interface PulseDrawerConversation {
  conversationId: string
  anchorMessageId: string | null
}

export const openOnQuestion = (question: AudiencePulseQuestionAnchor): PulseDrawerConversation => ({
  conversationId: question.conversationId,
  anchorMessageId: question.messageId,
})

/** A routine run's conversation, whole and live: the run is not anchored on one of its messages. */
export const openOnConversation = (conversationId: string): PulseDrawerConversation => ({
  conversationId,
  anchorMessageId: null,
})

/**
 * Follows the drawer's own selection: clearing it closes the drawer, and another conversation (one
 * of the visitor's previous ones) replaces the open one without the question's anchor.
 */
export const followDrawerSelection = (
  current: PulseDrawerConversation | null,
  next: SelectedHistoryItem,
): PulseDrawerConversation | null => {
  if (next === null) return null
  if (next.kind !== 'chat' || next.id === current?.conversationId) return current
  return { conversationId: next.id, anchorMessageId: null }
}
