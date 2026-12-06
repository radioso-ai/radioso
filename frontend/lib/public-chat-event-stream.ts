/** How long to wait before reopening the stream until the server sends a `retry:` of its own. */
const DEFAULT_REOPEN_DELAY_MS = 2_500
/** The longest wait before reopening a stream that keeps failing. */
const MAX_FAILED_REOPEN_DELAY_MS = 60_000

/** Whether the visitor can see the chat, and a way to hear when they come back to it. */
export interface ChatVisibility {
  isHidden(): boolean
  /** Calls `listener` each time the chat comes into view; returns the unsubscribe. */
  onShown(listener: () => void): () => void
}

const documentVisibility: ChatVisibility = {
  isHidden: () => document.visibilityState === 'hidden',
  onShown(listener) {
    const onChange = () => {
      if (document.visibilityState === 'visible') {
        listener()
      }
    }
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  },
}

/**
 * The chat is in view when its page is and, in the website embed, its panel is open too: the embed
 * keeps its frame on the host page while the panel is closed, and the frame shares the host page's
 * visibility. `setPanelOpen` takes what the launcher reports.
 */
export function createChatVisibility(panelOpen: boolean, page: ChatVisibility = documentVisibility) {
  let isPanelOpen = panelOpen
  const panelListeners = new Set<() => void>()
  const visibility: ChatVisibility = {
    isHidden: () => !isPanelOpen || page.isHidden(),
    onShown(listener) {
      const stopWatchingPage = page.onShown(() => {
        if (isPanelOpen) {
          listener()
        }
      })
      panelListeners.add(listener)
      return () => {
        stopWatchingPage()
        panelListeners.delete(listener)
      }
    },
  }
  return {
    visibility,
    setPanelOpen(open: boolean) {
      const opened = open && !isPanelOpen
      isPanelOpen = open
      if (opened && !page.isHidden()) {
        for (const listener of [...panelListeners]) listener()
      }
    },
  }
}

/** What an open stream tells the keeper as it runs. */
interface OpenedStream {
  /** The server's `retry:`: how long to wait before opening the next stream. */
  retry: (delayMs: number) => void
  /** The server sent `ready`: the stream is up. */
  ready: () => void
}

interface ConversationEventStreamOptions {
  /** Opens the stream and settles when it ends. */
  open(signal: AbortSignal, stream: OpenedStream): Promise<void>
  /** Whether a failed stream means the conversation is gone, so reopening cannot help. */
  isGone(error: unknown): boolean
  onGone(): void
  visibility?: ChatVisibility
  random?: () => number
}

/**
 * Keeps a visitor's conversation event stream open while the visitor can see the chat. The server
 * ends each stream after a few minutes; the next one opens after the delay the server asked for,
 * or, when the chat is out of view by then, as soon as the visitor comes back to it. Every new
 * stream starts with `ready`, which reads the tail, so nothing stored in between is lost. A stream
 * that fails to open waits twice as long each time, up to a minute, drawn between half and all of
 * that, so the chats a busy server turned away do not all come back together.
 */
export function keepConversationEventStream(options: ConversationEventStreamOptions) {
  const visibility = options.visibility ?? documentVisibility
  const random = options.random ?? Math.random
  let stopped = false
  let reopenDelayMs = DEFAULT_REOPEN_DELAY_MS
  let failuresSinceReady = 0
  let stream: AbortController | null = null
  let reopenTimer: number | null = null
  let stopWaitingForView: (() => void) | null = null

  const reopenAfter = (delayMs: number) => {
    reopenTimer = window.setTimeout(() => {
      reopenTimer = null
      open()
    }, delayMs)
  }

  const failedReopenDelayMs = () => {
    const ceiling = Math.min(MAX_FAILED_REOPEN_DELAY_MS, reopenDelayMs * 2 ** (failuresSinceReady - 1))
    return Math.round(ceiling * (0.5 + 0.5 * random()))
  }

  const openWhenShown = () => {
    stopWaitingForView ??= visibility.onShown(() => {
      stopWaitingForView?.()
      stopWaitingForView = null
      open()
    })
  }

  function open() {
    if (stopped) {
      return
    }
    if (visibility.isHidden()) {
      openWhenShown()
      return
    }
    const current = new AbortController()
    stream = current
    options
      .open(current.signal, {
        retry: (delayMs) => {
          reopenDelayMs = delayMs
        },
        ready: () => {
          failuresSinceReady = 0
        },
      })
      .then(
        () => {
          if (!stopped) {
            reopenAfter(reopenDelayMs)
          }
        },
        (error: unknown) => {
          if (stopped || current.signal.aborted) {
            return
          }
          if (options.isGone(error)) {
            options.onGone()
            return
          }
          failuresSinceReady += 1
          reopenAfter(failedReopenDelayMs())
        },
      )
  }

  open()

  return {
    stop() {
      stopped = true
      stream?.abort()
      if (reopenTimer !== null) {
        window.clearTimeout(reopenTimer)
      }
      stopWaitingForView?.()
      stopWaitingForView = null
    },
  }
}
