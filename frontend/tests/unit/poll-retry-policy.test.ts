import { describe, expect, it } from 'vitest'

import { decidePollRetry, nextPollDelay } from '@/lib/poll-retry-policy'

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

  it('does not let the cap shorten a Retry-After', () => {
    expect(decidePollRetry({ error: httpError(429, 120), consecutiveFailures: 1, intervalMs: 1000 }))
      .toEqual({ action: 'retry', delayMs: 120_000 })
  })

  it('never retries sooner than the loop interval, even above the cap', () => {
    expect(decidePollRetry({ error: httpError(503), consecutiveFailures: 1, intervalMs: 45_000 }))
      .toEqual({ action: 'retry', delayMs: 45_000 })
  })

  it('applies a caller-supplied cap to the backoff', () => {
    expect(decidePollRetry({ error: httpError(503), consecutiveFailures: 6, intervalMs: 1000, maxDelayMs: 10_000 }))
      .toEqual({ action: 'retry', delayMs: 10_000 })
  })
})

describe('nextPollDelay', () => {
  const cadence = { activeMs: 3_000, idleMs: 15_000, maxDelayMs: 60_000 }

  it('reads every 3 s while the screen waits on something and the tab is visible', () => {
    expect(nextPollDelay({ ...cadence, waiting: true, visible: true }, null)).toEqual({ action: 'retry', delayMs: 3_000 })
  })

  it('slows to 15 s when nothing is awaited or the tab is hidden', () => {
    expect(nextPollDelay({ ...cadence, waiting: false, visible: true }, null)).toEqual({ action: 'retry', delayMs: 15_000 })
    expect(nextPollDelay({ ...cadence, waiting: true, visible: false }, null)).toEqual({ action: 'retry', delayMs: 15_000 })
  })

  it('backs off from the cadence after failures and caps at a minute', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7].map((consecutiveFailures) => {
      const decision = nextPollDelay({ ...cadence, waiting: true, visible: true }, { error: httpError(503), consecutiveFailures })
      return decision.action === 'retry' ? decision.delayMs : null
    })
    expect(delays).toEqual([3_000, 6_000, 12_000, 24_000, 48_000, 60_000, 60_000])
  })

  it('honours a rate limit that asks for longer than the cadence', () => {
    expect(nextPollDelay({ ...cadence, waiting: true, visible: true }, { error: httpError(429, 20), consecutiveFailures: 1 }))
      .toEqual({ action: 'retry', delayMs: 20_000 })
  })

  it('stops when the session ended', () => {
    expect(nextPollDelay({ ...cadence, waiting: true, visible: true }, { error: httpError(401), consecutiveFailures: 1 }))
      .toEqual({ action: 'stop', reason: 'unauthenticated' })
  })
})
