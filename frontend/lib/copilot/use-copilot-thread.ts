'use client'

import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef } from 'react'

import { usePolledRead } from '@/hooks/use-polled-read'
import { copilotApi, type CopilotCardAnswer, type CopilotPageContext } from '@/lib/api-copilot'
import { getApiErrorMessage } from '@/lib/api-error'
import type { CopilotSessionState } from '@/lib/copilot-context'
import {
  beginTurn,
  failTurn,
  finishTurn,
  headChanged,
  turnFailureKind,
  withActivity,
  withCard,
  withChunk,
  withConversationDetail,
  withOutcome,
  withProposal,
} from './thread-state'

/** The words a thread shows when a read or a turn goes wrong; a surface may give its own. */
interface CopilotThreadCopy {
  loadFailed: string
  busy: string
  turnFailed: string
  /** Stands in for an answer that never streamed a word before its turn failed. */
  turnFailedContent: string
  cardRefused: string
  cardInvalid: string
}

const DEFAULT_COPY: CopilotThreadCopy = {
  loadFailed: 'Could not load this Ray conversation.',
  busy: 'This conversation is already running. Input is disabled until it finishes.',
  turnFailed: "Ray couldn't finish that turn.",
  turnFailedContent: "Ray couldn't complete this turn.",
  cardRefused: 'That card no longer takes an answer.',
  cardInvalid: "That answer doesn't fit this card. Check it and send it again.",
}

interface CopilotThreadOptions {
  state: CopilotSessionState
  setState: Dispatch<SetStateAction<CopilotSessionState>>
  /** The page context a turn sends, built when the turn is sent. */
  pageContext: () => CopilotPageContext
  /**
   * Reads the conversation's head on a loop, so a message Ray writes on its own appears; faster
   * while `waiting`. No polling without it.
   */
  headPolling?: { waiting: boolean } | null
  /** Re-reads the conversation list after each turn, for a surface that shows it. */
  listConversations?: boolean
  copy?: Partial<CopilotThreadCopy>
  /** A surface's own words for an error, such as a usage limit; null leaves the thread's. */
  describeError?: (error: unknown) => string | null
  /** Called once a turn has finished or failed and the thread has been read again. */
  onTurnSettled?: () => void
}

/**
 * One Ray thread's behaviour over a state the caller owns: reading conversations, sending and
 * streaming a turn, answering a card, and polling the head. The Ray panel and page keep their
 * state in the copilot context; the onboarding thread keeps its own.
 */
export function useCopilotThread(options: CopilotThreadOptions) {
  const { state, setState, headPolling } = options
  const copy = { ...DEFAULT_COPY, ...options.copy }
  const { loadFailed } = copy
  // What a send checks, read when it is sent: a second click before the next render must not send
  // the same turn twice, and a send must see the conversation as it is, not as it was rendered.
  const stateRef = useRef(state)
  const sendingRef = useRef(false)
  useEffect(() => {
    stateRef.current = state
  })

  const loadConversations = useCallback(async () => {
    const response = await copilotApi.listConversations()
    setState((current) => ({ ...current, conversations: response.conversations }))
    return response.conversations
  }, [setState])

  const loadConversation = useCallback(async (conversationId: string) => {
    setState((current) => ({ ...current, isLoadingConversation: true, error: null }))
    try {
      const detail = await copilotApi.getConversation(conversationId)
      setState((current) => withConversationDetail(current, detail))
    } catch (loadError) {
      setState((current) => ({ ...current, error: getApiErrorMessage(loadError, loadFailed), isLoadingConversation: false }))
    }
  }, [loadFailed, setState])

  /** Reads the conversation again without showing it loading; a turn started meanwhile keeps the thread. */
  const refreshConversation = useCallback(async (conversationId: string) => {
    const detail = await copilotApi.getConversation(conversationId)
    setState((current) => (current.isRunning || current.selectedConversationId !== conversationId ? current : withConversationDetail(current, detail)))
  }, [setState])

  /** Sends a turn: typed text, or a card's answer with the words its receipt shows. A retry sends the same pair again. */
  const submit = async ({ message, cardAnswer }: { message: string; cardAnswer?: CopilotCardAnswer }): Promise<void> => {
    const trimmed = message.trim()
    const latest = stateRef.current
    const conversationId = latest.selectedConversationId
    if (!trimmed || sendingRef.current || latest.isRunning || latest.conversationBusy || latest.availability?.available !== true) return
    if (cardAnswer && !conversationId) return
    sendingRef.current = true

    const now = Date.now()
    const turn = { operatorId: `operator-${now}`, assistantId: `copilot-${now}`, message: trimmed, ...(cardAnswer ? { cardAnswer } : {}) }
    setState((current) => beginTurn(current, { ...turn, createdAt: new Date(now).toISOString() }))

    try {
      const result = await copilotApi.streamTurn({
        conversationId,
        message: trimmed,
        pageContext: options.pageContext(),
        ...(cardAnswer ? { cardAnswer } : {}),
      }, {
        onConversation: (event) => setState((current) => ({ ...current, selectedConversationId: event.conversationId })),
        onActivity: (event) => setState((current) => withActivity(current, turn.assistantId, event)),
        onProposal: (event) => setState((current) => withProposal(current, turn.assistantId, event)),
        onCard: (card) => setState((current) => withCard(current, turn.assistantId, card)),
        onChunk: (chunk) => setState((current) => withChunk(current, turn.assistantId, chunk.text)),
        onOutcome: (outcome) => setState((current) => withOutcome(current, turn.assistantId, outcome.status)),
      })
      setState((current) => finishTurn(current, turn.assistantId, result))
      if (result.conversationId) {
        await loadConversation(result.conversationId)
      } else {
        setState((current) => ({ ...current, conversationBusy: false }))
      }
      if (options.listConversations) await loadConversations()
    } catch (turnError) {
      const kind = turnFailureKind(turnError)
      const fallback = kind === 'busy' ? copy.busy
        : kind === 'card_refused' ? copy.cardRefused
          : kind === 'card_invalid' ? copy.cardInvalid
            : getApiErrorMessage(turnError, copy.turnFailed)
      const error = kind === 'no_llm' ? null : options.describeError?.(turnError) ?? fallback
      setState((current) => failTurn(current, turn, { kind, error, failedContent: copy.turnFailedContent }))
      // A refused click leaves the card as the server now presents it, answered or gone.
      if (kind === 'card_refused' && conversationId) await refreshConversation(conversationId).catch(() => undefined)
    } finally {
      sendingRef.current = false
      setState((current) => ({ ...current, isRunning: false }))
      options.onTurnSettled?.()
    }
  }

  const answerCard = (cardId: string, answer: Record<string, unknown>, label: string): Promise<void> =>
    submit({ message: label, cardAnswer: { cardId, answer } })

  const polledConversationId = state.selectedConversationId
  usePolledRead({
    enabled: Boolean(headPolling) && polledConversationId !== null && state.availability?.available === true,
    waiting: headPolling?.waiting === true || state.conversationBusy,
    read: async () => {
      if (!polledConversationId || sendingRef.current || stateRef.current.isLoadingConversation) return
      const head = await copilotApi.getConversationHead(polledConversationId)
      if (headChanged(stateRef.current, head)) await refreshConversation(polledConversationId)
    },
  })

  return { loadConversations, loadConversation, refreshConversation, submit, answerCard }
}
