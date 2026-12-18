'use client'

import { useEffect, useRef } from 'react'

import { useAuth } from '@/lib/auth-context'
import { nextPollDelay } from '@/lib/poll-retry-policy'

/** Every 3 s while the screen waits on something and the tab is visible, every 15 s otherwise. */
const ACTIVE_MS = 3_000
const IDLE_MS = 15_000
const MAX_BACKOFF_MS = 60_000

const tabVisible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden'

/**
 * Runs `read` on a loop while `enabled`: at the fast cadence while `waiting`, at the slow one
 * otherwise, at once when the tab comes back into view or the window regains focus, and with a
 * doubling back-off after a failure. A 401 or 403 stops the loop; a 401 also ends the session.
 * `read` may change on every render: the loop always calls the latest one.
 */
export function usePolledRead({ enabled, waiting, read }: { enabled: boolean; waiting: boolean; read: () => Promise<void> }): void {
  const { discardSession } = useAuth()
  const readRef = useRef(read)
  const waitingRef = useRef(waiting)
  const discardSessionRef = useRef(discardSession)
  const rescheduleRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    readRef.current = read
    waitingRef.current = waiting
    discardSessionRef.current = discardSession
  })

  useEffect(() => {
    if (!enabled) return
    let live = true
    let inFlight = false
    let failures = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    const cadence = () => ({ waiting: waitingRef.current, visible: tabVisible(), activeMs: ACTIVE_MS, idleMs: IDLE_MS, maxDelayMs: MAX_BACKOFF_MS })
    const schedule = (failure: { error: unknown; consecutiveFailures: number } | null) => {
      if (timer) clearTimeout(timer)
      const decision = nextPollDelay(cadence(), failure)
      if (decision.action === 'retry') {
        timer = setTimeout(run, decision.delayMs)
      } else if (decision.reason === 'unauthenticated') {
        discardSessionRef.current()
      }
    }
    function run() {
      if (!live || inFlight) return
      inFlight = true
      readRef.current()
        .then(() => {
          failures = 0
          if (live) schedule(null)
        })
        .catch((error: unknown) => {
          failures += 1
          if (live) schedule({ error, consecutiveFailures: failures })
        })
        .finally(() => { inFlight = false })
    }
    const wake = () => { if (tabVisible()) run() }

    rescheduleRef.current = () => { if (!inFlight) schedule(null) }
    schedule(null)
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      live = false
      rescheduleRef.current = null
      if (timer) clearTimeout(timer)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [enabled])

  // Waiting on something new moves the next read up to the fast cadence.
  useEffect(() => {
    if (waiting) rescheduleRef.current?.()
  }, [waiting])
}
