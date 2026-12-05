/** How long to wait before reopening the stream until the server sends a `retry:` of its own. */
const DEFAULT_REOPEN_DELAY_MS = 2_500

/** Whether the visitor can see the page, and a way to hear when they come back to it. */
export interface PageVisibility {
  isHidden(): boolean
  /** Calls `listener` each time the page comes into view; returns the unsubscribe. */
  onShown(listener: () => void): () => void
}

const documentVisibility: PageVisibility = {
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

interface ConversationEventStreamOptions {
  /** Opens the stream and settles when it ends. `onRetry` takes each `retry:` delay the server sends. */
  open(signal: AbortSignal, onRetry: (delayMs: number) => void): Promise<void>
  /** Whether a failed stream means the conversation is gone, so reopening cannot help. */
  isGone(error: unknown): boolean
  onGone(): void
  page?: PageVisibility
}

/**
 * Keeps a visitor's conversation event stream open while the visitor can see the page. The server
 * ends each stream after a few minutes; the next one opens after the delay the server asked for,
 * or, when the tab is in the background by then, as soon as the visitor comes back to it. Every new
 * stream starts with `ready`, which reads the tail, so nothing stored in between is lost.
 */
export function keepConversationEventStream(options: ConversationEventStreamOptions) {
  const page = options.page ?? documentVisibility
  let stopped = false
  let reopenDelayMs = DEFAULT_REOPEN_DELAY_MS
  let stream: AbortController | null = null
  let reopenTimer: number | null = null
  let stopWaitingForPage: (() => void) | null = null

  const reopenLater = () => {
    reopenTimer = window.setTimeout(() => {
      reopenTimer = null
      open()
    }, reopenDelayMs)
  }

  const openWhenShown = () => {
    stopWaitingForPage ??= page.onShown(() => {
      stopWaitingForPage?.()
      stopWaitingForPage = null
      open()
    })
  }

  function open() {
    if (stopped) {
      return
    }
    if (page.isHidden()) {
      openWhenShown()
      return
    }
    const current = new AbortController()
    stream = current
    options
      .open(current.signal, (delayMs) => {
        reopenDelayMs = delayMs
      })
      .then(
        () => {
          if (!stopped) {
            reopenLater()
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
          reopenLater()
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
      stopWaitingForPage?.()
      stopWaitingForPage = null
    },
  }
}
