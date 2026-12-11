'use client'

import { useEffect, useRef, useState } from 'react'

import { settingsApi } from '@/lib/api'
import type { EmbeddingCoverage } from '@/lib/api-types'
import { useAuth } from '@/lib/auth-context'
import { decidePollRetry } from '@/lib/poll-retry-policy'

const DEFAULT_POLL_INTERVAL_MS = 20_000

/**
 * Refreshes canonical embedding coverage while indexing may still be moving.
 * Failed supplementary reads stay hidden, but retry because a transient outage
 * must not permanently remove operator visibility.
 */
export function useEmbeddingCoverage(
  embeddingModel: string,
  intervalMs = DEFAULT_POLL_INTERVAL_MS,
): EmbeddingCoverage | null {
  const { discardSession } = useAuth()
  const discardSessionRef = useRef(discardSession)
  useEffect(() => {
    discardSessionRef.current = discardSession
  }, [discardSession])
  const [coverage, setCoverage] = useState<EmbeddingCoverage | null>(null)

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined

    let consecutiveFailures = 0

    const scheduleNext = (delayMs: number) => {
      if (active) {
        timer = setTimeout(() => void poll(), delayMs)
      }
    }

    const poll = async () => {
      try {
        const next = await settingsApi.getEmbeddingCoverage()
        if (!active) return
        setCoverage(next)
        consecutiveFailures = 0
        if (next.missingChunks > 0) scheduleNext(intervalMs)
      } catch (error) {
        if (!active) return
        setCoverage(null)
        consecutiveFailures += 1
        const decision = decidePollRetry({ error, consecutiveFailures, intervalMs })
        if (decision.action === 'stop') {
          if (decision.reason === 'unauthenticated') discardSessionRef.current()
          return
        }
        scheduleNext(decision.delayMs)
      }
    }

    void poll()
    return () => {
      active = false
      if (timer) clearTimeout(timer)
    }
  }, [embeddingModel, intervalMs])

  return coverage
}
