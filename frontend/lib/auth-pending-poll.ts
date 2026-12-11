import { getApiErrorRetryAfterSeconds } from './api-error'

const DEFAULT_TRANSIENT_BACKOFF_MS = 12_000

export const pendingRegistrationPollDelayMs = (error: unknown): number => {
  const retryAfterSeconds = getApiErrorRetryAfterSeconds(error)
  return retryAfterSeconds === undefined ? DEFAULT_TRANSIENT_BACKOFF_MS : retryAfterSeconds * 1_000
}
