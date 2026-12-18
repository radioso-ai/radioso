import { getApiErrorRetryAfterSeconds, getApiErrorStatus } from '@/lib/api-error'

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
  // The cap bounds the backoff only: a server's Retry-After and the loop's own interval are floors.
  const retryAfterMs = (getApiErrorRetryAfterSeconds(error) ?? 0) * 1000
  return { action: 'retry', delayMs: Math.max(Math.min(maxDelayMs, backoff), retryAfterMs, intervalMs) }
}

interface PollCadence {
  /** The screen waits on something the poll will bring: a reading in progress, a message expected. */
  waiting: boolean
  visible: boolean
  activeMs: number
  idleMs: number
}

/** A poll's interval: fast while the screen waits on something and the tab is visible, slow otherwise. */
export const pollCadenceMs = ({ waiting, visible, activeMs, idleMs }: PollCadence): number =>
  waiting && visible ? activeMs : idleMs

/**
 * The delay before a poll's next read: its cadence after a good read, and after a failed one the
 * doubling back-off from that cadence, or a stop when the failure never clears on its own.
 */
export const nextPollDelay = (
  cadence: PollCadence & { maxDelayMs?: number },
  failure: { error: unknown; consecutiveFailures: number } | null,
): PollRetryDecision => {
  const intervalMs = pollCadenceMs(cadence)
  if (!failure) return { action: 'retry', delayMs: intervalMs }
  return decidePollRetry({ ...failure, intervalMs, maxDelayMs: cadence.maxDelayMs })
}
