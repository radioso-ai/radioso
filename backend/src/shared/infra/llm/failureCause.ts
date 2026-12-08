import { ZodError } from "zod";

import { causeChainNodes } from "./causeChain.js";
import { classifyLlmProviderFailure } from "./llmProviderFailureClassification.js";
import { isProviderRequestTimeoutError } from "./providerTimeouts.js";

/** Bounded, low-cardinality reason a turn-level failure happened, read from its `.cause` chain. */
export type FailureCauseReason = "timeout" | "provider_error" | "invalid_response" | "unknown";

export interface FailureCause {
  readonly reason: FailureCauseReason;
  /** Class name of the innermost error in the chain. Never a message. */
  readonly errorType: string;
  /**
   * Only for a timeout: which bounded call timed out and after how long. That message is built
   * from an operation name and a duration, so it carries no prompt, completion or user content.
   */
  readonly detail?: string;
}

// SDK error subclasses (OpenAI's) leave `.name` as "Error"; their class name is the useful label.
const errorTypeOf = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return typeof error;
  }
  return error.name === "Error" ? error.constructor.name : error.name;
};

/**
 * Explains why a turn-level wrapper such as `RoutineActivationFailure` (whose own message names
 * only the phase) failed, for logs, traces and eval reports. Reads error types and classes only,
 * never message text, except the timeout's operation-and-duration line.
 */
export const describeFailureCause = (error: unknown): FailureCause => {
  const nodes = causeChainNodes(error);
  const innermost = nodes[nodes.length - 1];
  const errorType = errorTypeOf(innermost);

  const timeout = nodes.find(isProviderRequestTimeoutError);
  if (timeout) {
    return { reason: "timeout", errorType: timeout.name, detail: timeout.message };
  }
  if (classifyLlmProviderFailure(error)) {
    return { reason: "provider_error", errorType };
  }
  if (nodes.some((node) => node instanceof SyntaxError || node instanceof ZodError)) {
    return { reason: "invalid_response", errorType };
  }
  return { reason: "unknown", errorType };
};

/** `message (cause: reason, ErrorType[: detail])` — one line safe to show in a report. */
export const describeErrorWithCause = (error: Error): string => {
  const cause = describeFailureCause(error);
  if (error.cause === undefined) {
    return error.message;
  }
  return `${error.message} (cause: ${cause.reason}, ${cause.errorType}${cause.detail ? `: ${cause.detail}` : ""})`;
};
