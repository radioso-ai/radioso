import { getApiErrorCode, getApiErrorStatus } from '@/lib/api-error'
import type {
  CopilotActivityEvent,
  CopilotCardAnswer,
  CopilotConversationDetail,
  CopilotConversationHead,
  CopilotMessageCard,
  CopilotOperatorMessage,
  CopilotOutcomeStatus,
  CopilotProposalEvent,
  CopilotProposalSummary,
} from '@/lib/api-copilot'
import type { CopilotLocalMessage, CopilotSessionState } from '@/lib/copilot-context'

/**
 * The state transitions of one Ray thread: a conversation read, a turn sent and streamed, a turn
 * refused, and the head read that says whether the thread changed on the server. Pure, so the Ray
 * panel, the Ray page and the onboarding thread move their state the same way.
 */

type ThreadState = CopilotSessionState
type CopilotLocalAnswer = Extract<CopilotLocalMessage, { role: 'copilot' }>

/** A turn sent and not yet read back: its two messages' local ids, what it said, and the card answer it carried. */
interface PendingTurn {
  operatorId: string
  assistantId: string
  message: string
  cardAnswer?: CopilotCardAnswer
}

const messagesFromDetail = (detail: CopilotConversationDetail): CopilotLocalMessage[] => detail.messages.map((message) => (
  message.role === 'copilot' ? { ...message, proposals: message.proposals ?? [], cards: message.cards ?? [] } : message
))

export const withConversationDetail = (state: ThreadState, detail: CopilotConversationDetail): ThreadState => ({
  ...state,
  selectedConversationId: detail.id,
  messages: messagesFromDetail(detail),
  conversationBusy: detail.status === 'running',
  isLoadingConversation: false,
})

export const beginTurn = (
  state: ThreadState,
  turn: PendingTurn & { createdAt: string },
): ThreadState => {
  const operatorMessage: CopilotLocalMessage = {
    id: turn.operatorId,
    role: 'operator',
    content: turn.message,
    createdAt: turn.createdAt,
    ...(turn.cardAnswer ? { cardAnswer: turn.cardAnswer } : {}),
  }
  const assistantMessage: CopilotLocalMessage = {
    id: turn.assistantId,
    role: 'copilot',
    content: '',
    createdAt: turn.createdAt,
    outcome: 'completed',
    activity: [],
    proposals: [],
    cards: [],
    streaming: true,
    liveActivity: [],
  }
  return {
    ...state,
    messages: [...state.messages, operatorMessage, assistantMessage],
    // A click on a card leaves whatever the operator was typing in the composer.
    input: turn.cardAnswer ? state.input : '',
    selection: null,
    error: null,
    isRunning: true,
    conversationBusy: true,
  }
}

const updateAnswer = (state: ThreadState, assistantId: string, update: (message: CopilotLocalAnswer) => CopilotLocalAnswer): ThreadState => ({
  ...state,
  messages: state.messages.map((message) => (message.id === assistantId && message.role === 'copilot' ? update(message) : message)),
})

export const withActivity = (state: ThreadState, assistantId: string, event: CopilotActivityEvent): ThreadState =>
  updateAnswer(state, assistantId, (message) => ({ ...message, liveActivity: [...(message.liveActivity ?? []), event] }))

const proposalFromEvent = (event: CopilotProposalEvent): CopilotProposalSummary => ({
  id: event.proposalId,
  targetType: event.targetType,
  targetLabel: event.targetLabel,
  summary: event.summary,
  status: 'pending',
  ...(event.evidence ? { evidence: event.evidence } : {}),
  ...(event.removal ? { removal: true } : {}),
  ...(event.reach ? { reach: true } : {}),
  ...(event.presentation ? { presentation: event.presentation } : {}),
})

export const withProposal = (state: ThreadState, assistantId: string, event: CopilotProposalEvent): ThreadState => {
  const proposal = proposalFromEvent(event)
  return updateAnswer(state, assistantId, (message) => ({
    ...message,
    proposals: [...(message.proposals ?? []).filter((item) => item.id !== proposal.id), proposal],
  }))
}

export const withCard = (state: ThreadState, assistantId: string, card: CopilotMessageCard): ThreadState =>
  updateAnswer(state, assistantId, (message) => ({
    ...message,
    cards: [...(message.cards ?? []).filter((item) => item.cardId !== card.cardId), card],
  }))

export const withChunk = (state: ThreadState, assistantId: string, text: string): ThreadState =>
  updateAnswer(state, assistantId, (message) => ({ ...message, content: `${message.content}${text}` }))

export const withOutcome = (state: ThreadState, assistantId: string, outcome: CopilotOutcomeStatus): ThreadState =>
  updateAnswer(state, assistantId, (message) => ({ ...message, outcome }))

export const finishTurn = (
  state: ThreadState,
  assistantId: string,
  result: { answer: string; outcome: CopilotOutcomeStatus | null },
): ThreadState => ({
  ...updateAnswer(state, assistantId, (message) => ({
    ...message,
    content: result.answer || message.content,
    outcome: result.outcome ?? message.outcome,
    streaming: false,
  })),
  isRunning: false,
})

/**
 * Why a turn did not finish. Every kind but `failed` is a refusal the server sent before the stream
 * began, so the turn did not run: the conversation is still running one (`busy`), no model is
 * connected, the card no longer takes the click, the answer does not fit the card, or another
 * refusal whose message the server words. `failed` broke after the stream began.
 */
type TurnFailureKind = 'busy' | 'no_llm' | 'card_refused' | 'card_invalid' | 'refused' | 'failed'

const CARD_REFUSAL_CODES = new Set(['card_already_answered', 'card_stale', 'card_not_found'])

export const turnFailureKind = (error: unknown): TurnFailureKind => {
  const status = getApiErrorStatus(error)
  if (status === undefined) return 'failed'
  const code = getApiErrorCode(error)
  if (code && CARD_REFUSAL_CODES.has(code)) return 'card_refused'
  if (code === 'invalid_card_answer') return 'card_invalid'
  if (code === 'turn_in_progress') return 'busy'
  if (status === 503) return 'no_llm'
  return 'refused'
}

/**
 * A turn that did not run leaves no trace but its error: its messages and a card's receipt go, and
 * a typed message goes back to an empty composer. One that failed while running keeps what
 * streamed, marked failed, and its card answer for a retry. `failedContent` stands in for an
 * answer that never streamed a word.
 */
export const failTurn = (
  state: ThreadState,
  turn: PendingTurn,
  failure: { kind: TurnFailureKind; error: string | null; failedContent: string },
): ThreadState => {
  const withoutTurn = state.messages.filter((message) => message.id !== turn.assistantId && message.id !== turn.operatorId)
  if (failure.kind === 'no_llm') {
    return {
      ...state,
      availability: { available: false, reason: 'no_llm_capability', canManage: state.availability?.canManage === true },
      messages: withoutTurn,
      conversationBusy: false,
      isRunning: false,
    }
  }
  if (failure.kind !== 'failed') {
    return {
      ...state,
      error: failure.error,
      messages: withoutTurn,
      input: turn.cardAnswer || state.input ? state.input : turn.message,
      conversationBusy: failure.kind === 'busy',
      isRunning: false,
    }
  }
  return {
    ...updateAnswer(state, turn.assistantId, (message) => ({
      ...message,
      content: message.content || failure.failedContent,
      outcome: 'failed',
      streaming: false,
    })),
    error: failure.error,
    conversationBusy: false,
    isRunning: false,
  }
}

/** True when the server holds a message the thread has not read, or the conversation started or stopped running. */
export const headChanged = (state: ThreadState, head: CopilotConversationHead): boolean => {
  const latestRead = state.messages.at(-1)?.id ?? null
  return head.latestMessageId !== latestRead || (head.status === 'running') !== state.conversationBusy
}

/** The shape the shared chat scroll manager follows: who spoke, and whether the reply is still streaming. */
export const scrollMessagesOf = (messages: readonly CopilotLocalMessage[]) => messages.map((message) => ({
  id: message.id,
  role: message.role === 'operator' ? 'user' as const : 'assistant' as const,
  status: message.role === 'copilot' && message.streaming ? 'streaming' as const : 'complete' as const,
}))

/**
 * The operator messages that answered a card, by card: the server names them on the card, and a
 * click not yet read back names its card itself. The thread shows them under their card instead
 * of as turns of their own.
 */
export const cardReceipts = (messages: readonly CopilotLocalMessage[]): Map<string, CopilotOperatorMessage> => {
  const operatorMessages = new Map<string, CopilotOperatorMessage>()
  const receipts = new Map<string, CopilotOperatorMessage>()
  for (const message of messages) {
    if (message.role !== 'operator') continue
    operatorMessages.set(message.id, message)
    if (message.cardAnswer) receipts.set(message.cardAnswer.cardId, message)
  }
  for (const message of messages) {
    if (message.role !== 'copilot') continue
    for (const card of message.cards ?? []) {
      const receipt = card.answerMessageId ? operatorMessages.get(card.answerMessageId) : undefined
      if (receipt) receipts.set(card.cardId, receipt)
    }
  }
  return receipts
}
