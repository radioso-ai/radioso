/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createChatVisibility, keepConversationEventStream, type ChatVisibility } from '@/lib/public-chat-event-stream'

// The server ends a visitor's event stream every few minutes and says when to come back. A chat the
// visitor can see comes back, so a teammate's reply still arrives live; a chat out of view (a tab in
// the background, or a closed embed panel) stops there and comes back when the visitor does,
// instead of reopening all day.

const fakePage = (hidden = false) => {
  let isHidden = hidden
  const listeners = new Set<() => void>()
  const page: ChatVisibility = {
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

/** A stream the test runs: it sends `ready` and `retry:`, ends cleanly, or fails. */
const controllableStreams = () => {
  const opened: Array<{
    signal: AbortSignal
    ready(): void
    end(retryMs?: number): void
    fail(error: unknown): void
  }> = []
  const open = vi.fn((signal: AbortSignal, stream: { retry: (delayMs: number) => void; ready: () => void }) =>
    new Promise<void>((resolve, reject) => {
      opened.push({
        signal,
        ready: stream.ready,
        end(retryMs) {
          if (retryMs !== undefined) stream.retry(retryMs)
          resolve()
        },
        fail: reject,
      })
    }))
  return { open, opened, latest: () => opened.at(-1)! }
}

const keep = (streams: ReturnType<typeof controllableStreams>, visibility: ChatVisibility, extra: { isGone?: (error: unknown) => boolean; onGone?: () => void } = {}) =>
  keepConversationEventStream({
    open: streams.open,
    isGone: extra.isGone ?? (() => false),
    onGone: extra.onGone ?? vi.fn(),
    visibility,
    random: () => 1,
  })

describe('keeping a visitor conversation event stream open', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reopens a stream the server ended once the delay the server asked for has passed', async () => {
    const streams = controllableStreams()
    const keeper = keep(streams, fakePage().page)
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
    const keeper = keep(streams, tab.page)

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
    const keeper = keep(streams, tab.page)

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
    const keeper = keep(streams, tab.page)
    expect(streams.open).not.toHaveBeenCalled()

    tab.show()
    expect(streams.open).toHaveBeenCalledTimes(1)
    keeper.stop()
  })

  it('reopens a stream that failed, unless the conversation is gone', async () => {
    const gone = new Error('gone')
    const onGone = vi.fn()
    const streams = controllableStreams()
    const keeper = keep(streams, fakePage().page, { isGone: (error) => error === gone, onGone })

    streams.latest().fail(new Error('network'))
    await vi.advanceTimersByTimeAsync(2_500)
    expect(streams.open).toHaveBeenCalledTimes(2)

    streams.latest().fail(gone)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(onGone).toHaveBeenCalledOnce()
    expect(streams.open).toHaveBeenCalledTimes(2)
    keeper.stop()
  })

  it('waits longer after each failed reopen, up to a minute, and starts over once a stream is up', async () => {
    const streams = controllableStreams()
    const keeper = keep(streams, fakePage().page)
    const waitsBeforeReopening = async (failures: number) => {
      const waits: number[] = []
      for (let index = 0; index < failures; index += 1) {
        const opensBefore = streams.open.mock.calls.length
        streams.latest().fail(new Error('Service unavailable'))
        let waited = 0
        while (streams.open.mock.calls.length === opensBefore) {
          await vi.advanceTimersByTimeAsync(500)
          waited += 500
        }
        waits.push(waited)
      }
      return waits
    }

    expect(await waitsBeforeReopening(7)).toEqual([2_500, 5_000, 10_000, 20_000, 40_000, 60_000, 60_000])

    streams.latest().ready()
    expect(await waitsBeforeReopening(1)).toEqual([2_500])
    keeper.stop()
  })

  it('closes the stream and reopens nothing once the visitor leaves the conversation', async () => {
    const streams = controllableStreams()
    const tab = fakePage()
    const keeper = keep(streams, tab.page)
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

describe('an embed chat whose panel the visitor closed', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('stops reopening while the panel is closed on a page still in view, and reopens when the panel opens', async () => {
    const streams = controllableStreams()
    const hostPage = fakePage()
    const chat = createChatVisibility(true, hostPage.page)
    const keeper = keep(streams, chat.visibility)

    chat.setPanelOpen(false)
    streams.latest().end(2_500)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(streams.open).toHaveBeenCalledTimes(1)

    chat.setPanelOpen(true)
    expect(streams.open).toHaveBeenCalledTimes(2)
    keeper.stop()
  })

  it('waits for both the page and the panel before opening', async () => {
    const streams = controllableStreams()
    const hostPage = fakePage(true)
    const chat = createChatVisibility(false, hostPage.page)
    const keeper = keep(streams, chat.visibility)

    hostPage.show()
    expect(streams.open).not.toHaveBeenCalled()
    hostPage.hide()
    chat.setPanelOpen(true)
    expect(streams.open).not.toHaveBeenCalled()

    hostPage.show()
    expect(streams.open).toHaveBeenCalledTimes(1)
    keeper.stop()
  })
})
