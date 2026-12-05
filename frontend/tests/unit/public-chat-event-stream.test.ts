/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { keepConversationEventStream, type PageVisibility } from '@/lib/public-chat-event-stream'

// The server ends a visitor's event stream every few minutes and says when to come back. A tab the
// visitor is looking at comes back, so a teammate's reply still arrives live; a tab in the
// background stops there and comes back when the visitor does, instead of reopening all day.

const fakePage = (hidden = false) => {
  let isHidden = hidden
  const listeners = new Set<() => void>()
  const page: PageVisibility = {
    isHidden: () => isHidden,
    onShown(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    page,
    hide() {
      isHidden = true
    },
    show() {
      isHidden = false
      for (const listener of [...listeners]) listener()
    },
    watchers: () => listeners.size,
  }
}

/** A stream the test ends: with the server's `retry:` hint, without one, or by failing. */
const controllableStreams = () => {
  const opened: Array<{
    signal: AbortSignal
    end(retryMs?: number): void
    fail(error: unknown): void
  }> = []
  const open = vi.fn((signal: AbortSignal, onRetry: (delayMs: number) => void) =>
    new Promise<void>((resolve, reject) => {
      opened.push({
        signal,
        end(retryMs) {
          if (retryMs !== undefined) onRetry(retryMs)
          resolve()
        },
        fail: reject,
      })
    }))
  return { open, opened, latest: () => opened.at(-1)! }
}

describe('keeping a visitor conversation event stream open', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reopens a stream the server ended once the delay the server asked for has passed', async () => {
    const streams = controllableStreams()
    const keeper = keepConversationEventStream({ open: streams.open, isGone: () => false, onGone: vi.fn(), page: fakePage().page })
    expect(streams.open).toHaveBeenCalledTimes(1)

    streams.latest().end(1_000)
    await vi.advanceTimersByTimeAsync(999)
    expect(streams.open).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(streams.open).toHaveBeenCalledTimes(2)

    keeper.stop()
  })

  it('stops reopening while the tab is in the background, and reopens as soon as the visitor returns', async () => {
    const streams = controllableStreams()
    const tab = fakePage()
    const keeper = keepConversationEventStream({ open: streams.open, isGone: () => false, onGone: vi.fn(), page: tab.page })

    tab.hide()
    streams.latest().end(2_500)
    await vi.advanceTimersByTimeAsync(21 * 60 * 60_000)
    expect(streams.open).toHaveBeenCalledTimes(1)

    tab.show()
    expect(streams.open).toHaveBeenCalledTimes(2)
    expect(streams.latest().signal.aborted).toBe(false)

    keeper.stop()
  })

  it('keeps the open stream through a brief switch to another tab', async () => {
    const streams = controllableStreams()
    const tab = fakePage()
    const keeper = keepConversationEventStream({ open: streams.open, isGone: () => false, onGone: vi.fn(), page: tab.page })

    tab.hide()
    await vi.advanceTimersByTimeAsync(30_000)
    tab.show()

    expect(streams.open).toHaveBeenCalledTimes(1)
    expect(streams.latest().signal.aborted).toBe(false)
    keeper.stop()
  })

  it('opens the first stream when a tab that loaded in the background is shown', async () => {
    const streams = controllableStreams()
    const tab = fakePage(true)
    const keeper = keepConversationEventStream({ open: streams.open, isGone: () => false, onGone: vi.fn(), page: tab.page })
    expect(streams.open).not.toHaveBeenCalled()

    tab.show()
    expect(streams.open).toHaveBeenCalledTimes(1)
    keeper.stop()
  })

  it('reopens a stream that failed, unless the conversation is gone', async () => {
    const gone = new Error('gone')
    const onGone = vi.fn()
    const streams = controllableStreams()
    const keeper = keepConversationEventStream({
      open: streams.open,
      isGone: (error) => error === gone,
      onGone,
      page: fakePage().page,
    })

    streams.latest().fail(new Error('network'))
    await vi.advanceTimersByTimeAsync(2_500)
    expect(streams.open).toHaveBeenCalledTimes(2)

    streams.latest().fail(gone)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onGone).toHaveBeenCalledOnce()
    expect(streams.open).toHaveBeenCalledTimes(2)
    keeper.stop()
  })

  it('closes the stream and reopens nothing once the visitor leaves the conversation', async () => {
    const streams = controllableStreams()
    const tab = fakePage()
    const keeper = keepConversationEventStream({ open: streams.open, isGone: () => false, onGone: vi.fn(), page: tab.page })
    const first = streams.latest()

    keeper.stop()
    expect(first.signal.aborted).toBe(true)
    first.fail(new DOMException('aborted', 'AbortError'))
    await vi.advanceTimersByTimeAsync(60_000)
    tab.show()

    expect(streams.open).toHaveBeenCalledTimes(1)
    expect(tab.watchers()).toBe(0)
  })
})
