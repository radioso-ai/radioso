'use client'

import { useEffect, useMemo, useRef } from 'react'

import { useAuth } from '@/lib/auth-context'
import { decidePollRetry } from '@/lib/poll-retry-policy'

interface PollFailureTracker {
  /**
   * Records a failed read. Returns the delay before the next attempt, or null when the poll must
   * stop; a 401 also ends the session through the app's session-ended handling. Call it only for
   * a poll that is still live, so an unmounted poll never ends the session. A poll whose interval
   * changes as it runs passes the current one to back off from.
   */
  onFailure: (error: unknown, currentIntervalMs?: number) => number | null
  /** Records a good read (or a fresh start), so the next failure backs off from the interval. */
  onSuccess: () => void
}

/**
 * Owns the failure count and the expired-session hand-off for a polling loop, so each loop
 * only schedules around the delay it is given.
 */
export function usePollFailure(intervalMs: number, maxDelayMs?: number): PollFailureTracker {
  const { discardSession } = useAuth()
  const discardSessionRef = useRef(discardSession)
  useEffect(() => {
    discardSessionRef.current = discardSession
  }, [discardSession])

  const consecutiveFailures = useRef(0)

  return useMemo(() => {
    return {
      onFailure: (error: unknown, currentIntervalMs = intervalMs) => {
        consecutiveFailures.current += 1
        const decision = decidePollRetry({ error, consecutiveFailures: consecutiveFailures.current, intervalMs: currentIntervalMs, maxDelayMs })
        if (decision.action === 'retry') return decision.delayMs
        if (decision.reason === 'unauthenticated') discardSessionRef.current()
        return null
      },
      onSuccess: () => {
        consecutiveFailures.current = 0
      },
    }
  }, [intervalMs, maxDelayMs])
}
