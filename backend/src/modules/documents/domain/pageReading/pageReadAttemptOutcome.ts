/** How one attempt to read a page ended, as a bounded metric label. */
export type PageReadAttemptOutcome = "read" | "timed_out" | "failed";

/**
 * Error names a request's own timeout or abort surfaces under: the platform's `AbortSignal.timeout`
 * and abort errors, and the provider SDK's connection-timeout and user-abort errors.
 */
const TIMEOUT_ERROR_NAMES: ReadonlySet<string> = new Set([
  "TimeoutError",
  "AbortError",
  "APIConnectionTimeoutError",
  "APIUserAbortError",
]);

/** `timed_out` for an abort or timeout error, `failed` for any other; judged by class name, never by message. */
export const failedPageReadOutcome = (error: unknown): Exclude<PageReadAttemptOutcome, "read"> => {
  if (!(error instanceof Error)) return "failed";
  return TIMEOUT_ERROR_NAMES.has(error.name) || TIMEOUT_ERROR_NAMES.has(error.constructor.name) ? "timed_out" : "failed";
};
