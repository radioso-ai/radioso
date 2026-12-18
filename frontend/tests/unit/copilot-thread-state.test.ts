import { describe, expect, it } from 'vitest'

import type { CopilotConversationDetail, CopilotMessageCard } from '@/lib/api-copilot'
import { initialCopilotSessionState, type CopilotSessionState } from '@/lib/copilot-context'
import {
  beginTurn,
  cardReceipts,
  failTurn,
  finishTurn,
  headChanged,
  turnFailureKind,
  withCard,
  withChunk,
  withConversationDetail,
} from '@/lib/copilot/thread-state'

const turn = { operatorId: 'operator-1', assistantId: 'copilot-1' }
const createdAt = '2026-12-18T10:00:00.000Z'
const ready: CopilotSessionState = {
  ...initialCopilotSessionState,
  isLoading: false,
  availability: { available: true, reason: 'ok', canManage: true },
  selectedConversationId: '8a3f1c52-0000-4000-8000-000000000001',
  input: 'half-typed note',
}

const sourcesCard = (overrides: Partial<CopilotMessageCard> = {}): CopilotMessageCard => ({
  cardId: 'c0a80001-0000-4000-8000-000000000001',
  cardType: 'sources',
  data: { given: [] },
  answeredAt: null,
  answerMessageId: null,
  ...overrides,
})

const detail = (messages: CopilotConversationDetail['messages'], status: 'idle' | 'running' = 'idle'): CopilotConversationDetail => ({
  id: '8a3f1c52-0000-4000-8000-000000000001',
  title: null,
  status,
  createdAt,
  updatedAt: createdAt,
  messages,
})

const apiError = (status: number, code?: string) => ({ status, error: { code: code ?? 'HTTP_ERROR', message: 'refused' } })

describe('Ray thread state', () => {
  it('sends a typed turn: both messages appear, the composer empties, and the thread is busy', () => {
    const next = beginTurn(ready, { ...turn, message: 'What is left?', createdAt })
    expect(next.messages.map((message) => [message.id, message.role])).toEqual([['operator-1', 'operator'], ['copilot-1', 'copilot']])
    expect(next.input).toBe('')
    expect(next.isRunning).toBe(true)
    expect(next.conversationBusy).toBe(true)
  })

  it('sends a card click without losing what the operator was typing, and marks it as the card\'s receipt', () => {
    const next = beginTurn(ready, { ...turn, message: 'Read stillwater.example', createdAt, answersCardId: 'card-1' })
    expect(next.input).toBe('half-typed note')
    expect(cardReceipts(next.messages).get('card-1')?.id).toBe('operator-1')
  })

  it('streams a card and words into the answer, then settles the turn', () => {
    const started = beginTurn(ready, { ...turn, message: 'Hello', createdAt })
    const streamed = withChunk(withCard(started, 'copilot-1', sourcesCard()), 'copilot-1', 'Send me your site.')
    const answer = finishTurn(streamed, 'copilot-1', { answer: '', outcome: 'completed' }).messages[1]
    expect(answer).toMatchObject({ role: 'copilot', content: 'Send me your site.', streaming: false, cards: [sourcesCard()] })
  })

  it('replaces a card the stream sends twice instead of showing it twice', () => {
    const started = beginTurn(ready, { ...turn, message: 'Hello', createdAt })
    const twice = withCard(withCard(started, 'copilot-1', sourcesCard()), 'copilot-1', sourcesCard({ data: { given: [{ kind: 'website' }] } }))
    const answer = twice.messages[1]
    expect(answer.role === 'copilot' ? answer.cards : null).toEqual([sourcesCard({ data: { given: [{ kind: 'website' }] } })])
  })

  it('tells a refused card click from a busy conversation by its code', () => {
    expect(turnFailureKind(apiError(409, 'card_already_answered'))).toBe('card_refused')
    expect(turnFailureKind(apiError(409, 'card_stale'))).toBe('card_refused')
    expect(turnFailureKind(apiError(400, 'invalid_card_answer'))).toBe('card_refused')
    expect(turnFailureKind(apiError(409))).toBe('busy')
    expect(turnFailureKind(apiError(503))).toBe('no_llm')
    expect(turnFailureKind(apiError(500))).toBe('failed')
  })

  it('drops a refused click and leaves the thread free to answer again', () => {
    const started = beginTurn(ready, { ...turn, message: 'Read stillwater.example', createdAt, answersCardId: 'card-1' })
    const refused = failTurn(started, turn, { kind: 'card_refused', error: 'That card no longer takes an answer.', failedContent: '' })
    expect(refused.messages).toEqual([])
    expect(refused).toMatchObject({ isRunning: false, conversationBusy: false, error: 'That card no longer takes an answer.' })
  })

  it('keeps a turn that failed while running, marked failed', () => {
    const started = withChunk(beginTurn(ready, { ...turn, message: 'Hello', createdAt }), 'copilot-1', 'Half')
    const failed = failTurn(started, turn, { kind: 'failed', error: 'Turn failed', failedContent: 'Nothing streamed' })
    expect(failed.messages[1]).toMatchObject({ content: 'Half', outcome: 'failed', streaming: false })
  })

  it('turns off the thread when no model is connected', () => {
    const started = beginTurn(ready, { ...turn, message: 'Hello', createdAt })
    const off = failTurn(started, turn, { kind: 'no_llm', error: null, failedContent: '' })
    expect(off.availability).toEqual({ available: false, reason: 'no_llm_capability', canManage: true })
    expect(off.messages).toEqual([])
  })

  it('reads a newer server message, or a change in running, as a changed head', () => {
    const read = withConversationDetail(ready, detail([{ id: 'm-1', role: 'operator', content: 'Hi', createdAt }]))
    expect(headChanged(read, { latestMessageId: 'm-1', status: 'idle' })).toBe(false)
    expect(headChanged(read, { latestMessageId: 'm-2', status: 'idle' })).toBe(true)
    expect(headChanged(read, { latestMessageId: 'm-1', status: 'running' })).toBe(true)
  })

  it('names the receipt the server attached to a card', () => {
    const read = withConversationDetail(ready, detail([
      { id: 'm-1', role: 'copilot', content: '', createdAt, outcome: 'completed', activity: [], proposals: [], cards: [sourcesCard({ answeredAt: createdAt, answerMessageId: 'm-2' })] },
      { id: 'm-2', role: 'operator', content: 'Files uploaded: 2', createdAt },
    ]))
    expect(cardReceipts(read.messages).get(sourcesCard().cardId)?.content).toBe('Files uploaded: 2')
  })

  it('reads a conversation from a server that predates cards as having none', () => {
    const read = withConversationDetail(ready, detail([{ id: 'm-1', role: 'copilot', content: 'Hi', createdAt, outcome: 'completed', activity: [], proposals: [] }], 'running'))
    const message = read.messages[0]
    expect(message.role === 'copilot' ? message.cards : null).toEqual([])
    expect(read.conversationBusy).toBe(true)
  })
})
