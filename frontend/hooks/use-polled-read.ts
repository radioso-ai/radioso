'use client'

import { useEffect, useRef } from 'react'

import { usePollFailure } from '@/hooks/use-poll-failure'
import { pollCadenceMs } from '@/lib/poll-retry-policy'

/** Every 3 s while the screen waits on something and the tab is visible, every 15 s otherwise. */
const ACTIVE_MS = 3_000
const IDLE_MS = 15_000
const MAX_BACKOFF_MS = 60_000

const tabVisible = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden'

/**
 * Runs `read` on a loop while `enabled`: at the fast cadence while `waiting`, at the slow one
 * otherwise, and at once when the tab comes back into view or the window regains focus. After a
 * failure it backs off, doubling from the current cadence, and neither focus nor a new wait cuts
 * the back-off short. A 401 or 403 stops the loop for good; a 401 also ends the session.
 * `read` may change on every render: the loop always calls the latest one.
 */
export function usePolledRead({ enabled, waiting, read }: { enabled: boolean; waiting: boolean; read: () => Promise<void> }): void {
  const pollFailure = usePollFailure(ACTIVE_MS, MAX_BACKOFF_MS)
  const readRef = useRef(read)
  const waitingRef = useRef(waiting)
  const rescheduleRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    readRef.current = read
    waitingRef.current = waiting
  })

  useEffect(() => {
    if (!enabled) return
    let live = true
    let inFlight = false
    let backingOff = false
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const cadenceMs = () => pollCadenceMs({ waiting: waitingRef.current, visible: tabVisible(), activeMs: ACTIVE_MS, idleMs: IDLE_MS })
    const schedule = (delayMs: number) => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(run, delayMs)
    }
    function run() {
      if (!live || stopped || inFlight) return
      inFlight = true
      readRef.current()
        .then(() => {
          if (!live) return
          pollFailure.onSuccess()
          backingOff = false
          schedule(cadenceMs())
        })
        .catch((error: unknown) => {
          if (!live) return
          const delayMs = pollFailure.onFailure(error, cadenceMs())
          if (delayMs === null) {
            stopped = true
            return
          }
          backingOff = true
          schedule(delayMs)
        })
        .finally(() => { inFlight = false })
    }
    const ready = () => live && !stopped && !backingOff && !inFlight
    const wake = () => { if (ready() && tabVisible()) run() }

    rescheduleRef.current = () => { if (ready()) schedule(cadenceMs()) }
    pollFailure.onSuccess()
    schedule(cadenceMs())
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => {
      live = false
      rescheduleRef.current = null
      if (timer) clearTimeout(timer)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [enabled, pollFailure])

  // Waiting on something new moves the next read up to the fast cadence.
  useEffect(() => {
    if (waiting) rescheduleRef.current?.()
  }, [waiting])
}
