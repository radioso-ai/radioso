import { getApiErrorStatus } from '@/lib/api-error'

type PollRetryDecision =
  | { action: 'stop'; reason: 'unauthenticated' | 'forbidden' }
  | { action: 'retry'; delayMs: number }

const MAX_BACKOFF_MS = 30_000

interface PollRetryInput {
  error: unknown
  /** Failures in a row, this one included (at least 1). A success resets the count. */
  consecutiveFailures: number
  /** The poll's normal interval, which the first retry keeps. */
  intervalMs: number
  maxDelayMs?: number
}

const retryAfterMs = (error: unknown): number => {
  const seconds = error && typeof error === 'object' && 'responseRetryAfterSeconds' in error
    ? error.responseRetryAfterSeconds
    : undefined
  return typeof seconds === 'number' && seconds > 0 ? seconds * 1000 : 0
}

/**
 * Decides what a polling loop does after a failed read. A 401 or 403 never starts succeeding on
 * its own, so the loop stops (the caller hands a 401 to the session-expired handling); every
 * other failure retries with a delay that doubles per consecutive failure, and at least as long
 * as a `Retry-After` the server sent.
 */
export const decidePollRetry = ({
  error,
  consecutiveFailures,
  intervalMs,
  maxDelayMs = MAX_BACKOFF_MS,
}: PollRetryInput): PollRetryDecision => {
  const status = getApiErrorStatus(error)
  if (status === 401) return { action: 'stop', reason: 'unauthenticated' }
  if (status === 403) return { action: 'stop', reason: 'forbidden' }

  const exponent = Math.min(Math.max(consecutiveFailures - 1, 0), 16)
  const backoff = intervalMs * 2 ** exponent
  return { action: 'retry', delayMs: Math.min(maxDelayMs, Math.max(backoff, retryAfterMs(error))) }
}
