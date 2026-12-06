export const EMBEDDING_REQUEST_TIMEOUT_MS = 60_000;

export class ProviderRequestTimeoutError extends Error {
  readonly operation: string;
  readonly timeoutMs: number;

  constructor(operation: string, timeoutMs: number, options?: { cause?: unknown }) {
    super(`${operation} timed out after ${timeoutMs}ms`, options);
    this.name = "ProviderRequestTimeoutError";
    this.operation = operation;
    this.timeoutMs = timeoutMs;
  }
}

export const isProviderRequestTimeoutError = (error: unknown): error is ProviderRequestTimeoutError =>
  error instanceof ProviderRequestTimeoutError;

/** What an aborted signal's waiter rejects with: the abort's own reason when it is an error. */
export const abortReasonOf = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new Error("aborted", { cause: signal.reason });

export const runProviderRequestWithTimeout = async <T>(
  operation: string,
  timeoutMs: number,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> => {
  const abortController = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      abortController.abort();
      reject(new ProviderRequestTimeoutError(operation, timeoutMs));
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      request(abortController.signal),
      timeoutPromise,
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
};
