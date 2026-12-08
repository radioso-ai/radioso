import { ZodError } from "zod";

import { errorClassOf } from "../../observability/errorClass.js";
import { causeChainNodes } from "./causeChain.js";
import { classifyLlmProviderFailure } from "./llmProviderFailureClassification.js";
import { isModelCallTimeout } from "./modelCallTimeout.js";
import { ProviderRequestTimeoutError } from "./providerTimeouts.js";

/** Bounded, low-cardinality reason an LLM-backed turn failed, read from its `.cause` chain. */
type LlmFailureCauseReason = "timeout" | "provider_error" | "invalid_response" | "unknown";

interface LlmFailureCause {
  readonly reason: LlmFailureCauseReason;
  /** Class of the innermost error in the chain (`errorClassOf`). Never a message. */
  readonly errorClass: string;
  /**
   * Only for a `ProviderRequestTimeoutError`: which bounded call timed out and after how long,
   * built from its own fields, so it carries no prompt, completion or user content.
   */
  readonly detail?: string;
}

/**
 * Explains why a turn-level wrapper such as `RoutineActivationFailure` (whose own message names
 * only the phase) failed, for logs, traces and eval reports. Reads error classes only, never
 * message text.
 */
export const describeLlmFailureCause = (error: unknown): LlmFailureCause => {
  const nodes = causeChainNodes(error);
  const errorClass = errorClassOf(nodes[nodes.length - 1]);

  if (isModelCallTimeout(error)) {
    const bounded = nodes.find((node): node is ProviderRequestTimeoutError => node instanceof ProviderRequestTimeoutError);
    return {
      reason: "timeout",
      errorClass,
      ...(bounded ? { detail: `${bounded.operation} timed out after ${bounded.timeoutMs}ms` } : {}),
    };
  }
  if (classifyLlmProviderFailure(error)) {
    return { reason: "provider_error", errorClass };
  }
  if (nodes.some((node) => node instanceof SyntaxError || node instanceof ZodError)) {
    return { reason: "invalid_response", errorClass };
  }
  return { reason: "unknown", errorClass };
};

/** `message (cause: reason, ErrorClass[: detail])` — one line safe to show in a report. */
export const describeErrorWithCause = (error: Error): string => {
  if (error.cause === undefined) {
    return error.message;
  }
  const cause = describeLlmFailureCause(error);
  return `${error.message} (cause: ${cause.reason}, ${cause.errorClass}${cause.detail ? `: ${cause.detail}` : ""})`;
};
