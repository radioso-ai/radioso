import { describe, expect, it } from 'vitest'

import { decidePollRetry } from '@/lib/poll-retry-policy'

const httpError = (status: number, responseRetryAfterSeconds?: number) => ({ status, responseRetryAfterSeconds })

describe('decidePollRetry', () => {
  it('stops and hands off when the session has expired', () => {
    expect(decidePollRetry({ error: httpError(401), consecutiveFailures: 1, intervalMs: 1000 }))
      .toEqual({ action: 'stop', reason: 'unauthenticated' })
  })

  it('stops without a hand-off when the caller is forbidden', () => {
    expect(decidePollRetry({ error: httpError(403), consecutiveFailures: 1, intervalMs: 1000 }))
      .toEqual({ action: 'stop', reason: 'forbidden' })
  })

  it('doubles the delay with each consecutive failure and caps it', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7, 8, 20].map((consecutiveFailures) => {
      const decision = decidePollRetry({ error: httpError(503), consecutiveFailures, intervalMs: 1000 })
      return decision.action === 'retry' ? decision.delayMs : null
    })
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000])
  })

  it('treats network failures as retryable', () => {
    expect(decidePollRetry({ error: new TypeError('Failed to fetch'), consecutiveFailures: 2, intervalMs: 1000 }))
      .toEqual({ action: 'retry', delayMs: 2000 })
  })

  it('waits at least as long as a 429 Retry-After asks', () => {
    expect(decidePollRetry({ error: httpError(429, 10), consecutiveFailures: 1, intervalMs: 1000 }))
      .toEqual({ action: 'retry', delayMs: 10_000 })
  })

  it('keeps the longer backoff when Retry-After is shorter', () => {
    expect(decidePollRetry({ error: httpError(429, 1), consecutiveFailures: 3, intervalMs: 1000 }))
      .toEqual({ action: 'retry', delayMs: 4000 })
  })
})
