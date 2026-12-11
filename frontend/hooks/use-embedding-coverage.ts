'use client'

import { useEffect, useState } from 'react'

import { usePollFailure } from '@/hooks/use-poll-failure'
import { settingsApi } from '@/lib/api'
import type { EmbeddingCoverage } from '@/lib/api-types'

const DEFAULT_POLL_INTERVAL_MS = 20_000

/**
 * Refreshes canonical embedding coverage while indexing may still be moving.
 * Failed supplementary reads stay hidden, but retry with a growing delay because a
 * transient outage must not permanently remove operator visibility. A 401 (the session
 * ended) or 403 stops the poll, and a 401 hands off to the session-ended handling.
 */
export function useEmbeddingCoverage(
  embeddingModel: string,
  intervalMs = DEFAULT_POLL_INTERVAL_MS,
): EmbeddingCoverage | null {
  const pollFailure = usePollFailure(intervalMs)
  const [coverage, setCoverage] = useState<EmbeddingCoverage | null>(null)

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined

    pollFailure.onSuccess()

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
        pollFailure.onSuccess()
        if (next.missingChunks > 0) scheduleNext(intervalMs)
      } catch (error) {
        if (!active) return
        setCoverage(null)
        const delayMs = pollFailure.onFailure(error)
        if (delayMs !== null) scheduleNext(delayMs)
      }
    }

    void poll()
    return () => {
      active = false
      if (timer) clearTimeout(timer)
    }
  }, [embeddingModel, intervalMs, pollFailure])

  return coverage
}
