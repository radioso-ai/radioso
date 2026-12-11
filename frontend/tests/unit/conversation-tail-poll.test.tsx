/* @vitest-environment jsdom */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const tailConversation = vi.hoisted(() => vi.fn())
const discardSession = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-hitl', () => ({ hitlApi: { tailConversation } }))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ discardSession }) }))

import { useConversationTail } from '@/hooks/use-conversation-tail'

const tail = { messages: [], cursor: 'c1', ownership: undefined, activity: undefined, activityCursor: null }
const httpError = (status: number) => Object.assign(new Error(`status ${status}`), { status, error: { code: 'HTTP_ERROR', message: 'x' } })

function Probe({ onNotFound }: { onNotFound?: () => void }) {
  useConversationTail({ conversationId: 'c', enabled: true, intervalMs: 1000, onNotFound })
  return null
}

describe('useConversationTail polling', () => {
  let container: HTMLDivElement
  let root: Root

  beforeAll(() => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const mountAndAdvance = async (ms: number, onNotFound?: () => void) => {
    await act(async () => {
      root.render(<Probe onNotFound={onNotFound} />)
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  it('stops polling and ends the session when the tail answers 401', async () => {
    tailConversation.mockRejectedValue(httpError(401))
    await mountAndAdvance(60_000)
    expect(tailConversation).toHaveBeenCalledTimes(1)
    expect(discardSession).toHaveBeenCalledTimes(1)
  })

  it('stops polling on 403 without ending the session', async () => {
    tailConversation.mockRejectedValue(httpError(403))
    await mountAndAdvance(60_000)
    expect(tailConversation).toHaveBeenCalledTimes(1)
    expect(discardSession).not.toHaveBeenCalled()
  })

  it('backs off across consecutive server failures', async () => {
    tailConversation.mockRejectedValue(httpError(503))
    await mountAndAdvance(0)
    expect(tailConversation).toHaveBeenCalledTimes(1)
    await advance(1000)
    expect(tailConversation).toHaveBeenCalledTimes(2)
    await advance(1999)
    expect(tailConversation).toHaveBeenCalledTimes(2)
    await advance(1)
    expect(tailConversation).toHaveBeenCalledTimes(3)
    await advance(3999)
    expect(tailConversation).toHaveBeenCalledTimes(3)
    await advance(1)
    expect(tailConversation).toHaveBeenCalledTimes(4)
    expect(discardSession).not.toHaveBeenCalled()
  })

  it('returns to the normal interval after a success', async () => {
    tailConversation
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValue(tail)
    await mountAndAdvance(0)
    await advance(1000)
    await advance(2000)
    expect(tailConversation).toHaveBeenCalledTimes(3)
    await advance(1000)
    expect(tailConversation).toHaveBeenCalledTimes(4)
    await advance(1000)
    expect(tailConversation).toHaveBeenCalledTimes(5)
  })

  it('caps the backoff at ten seconds so a live inbox catches up quickly', async () => {
    tailConversation.mockRejectedValue(httpError(503))
    await mountAndAdvance(0)
    await advance(1000 + 2000 + 4000 + 8000)
    expect(tailConversation).toHaveBeenCalledTimes(5)
    await advance(9999)
    expect(tailConversation).toHaveBeenCalledTimes(5)
    await advance(1)
    expect(tailConversation).toHaveBeenCalledTimes(6)
  })

  it('still stops and reports when the conversation is gone', async () => {
    const onNotFound = vi.fn()
    tailConversation.mockRejectedValue(Object.assign(httpError(404), { error: { code: 'not_found', message: 'x' } }))
    await mountAndAdvance(60_000, onNotFound)
    expect(tailConversation).toHaveBeenCalledTimes(1)
    expect(onNotFound).toHaveBeenCalledTimes(1)
    expect(discardSession).not.toHaveBeenCalled()
  })

  it('does not end the session when the poll was unmounted during an in-flight 401', async () => {
    let rejectTail: (error: unknown) => void = () => {}
    tailConversation.mockImplementation(() => new Promise((_, reject) => { rejectTail = reject }))
    await mountAndAdvance(0)
    expect(tailConversation).toHaveBeenCalledTimes(1)
    act(() => root.render(<div />))
    await act(async () => { rejectTail(httpError(401)) })
    await advance(60_000)
    expect(discardSession).not.toHaveBeenCalled()
    expect(tailConversation).toHaveBeenCalledTimes(1)
  })
})
