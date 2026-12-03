import { causeChainNodes } from "./causeChain.js";
import { ProviderRequestTimeoutError } from "./providerTimeouts.js";

// What a call's own time running out is called by the platform (`AbortSignal.timeout`) and by the
// provider SDK's own request timeout. A plain `AbortError` and the SDK's user abort are a caller
// cancelling, not a timeout.
const TIMEOUT_ERROR_NAMES: ReadonlySet<string> = new Set(["TimeoutError", "APIConnectionTimeoutError"]);

/** Whether a model call failed because its time ran out, itself or as the cause of a wrapper. Judged by class, never by message. */
export const isModelCallTimeout = (error: unknown): boolean =>
  causeChainNodes(error).some(
    (node) =>
      node instanceof ProviderRequestTimeoutError
      || (node instanceof Error && (TIMEOUT_ERROR_NAMES.has(node.name) || TIMEOUT_ERROR_NAMES.has(node.constructor.name))),
  );

/** Whether a signal aborted because its time ran out (`AbortSignal.timeout`), whatever error the abort surfaced as. */
export const signalTimedOut = (signal: AbortSignal): boolean =>
  signal.aborted && signal.reason instanceof Error && signal.reason.name === "TimeoutError";
