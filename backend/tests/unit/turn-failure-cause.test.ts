import { describe, expect, it } from "vitest";
import OpenAI from "openai";
import { ZodError } from "zod";

import { describeLlmFailureCause } from "../../src/shared/infra/llm/failureCause.js";
import { ProviderRequestTimeoutError } from "../../src/shared/infra/llm/providerTimeouts.js";

/** Mirrors `RoutineActivationFailure`: a plain Error carrying the real failure as `.cause`. */
class WrappingFailure extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "RoutineActivationFailure";
  }
}

describe("describeLlmFailureCause", () => {
  it("reads a planner timeout behind a wrapper as timeout, naming the bounded operation", () => {
    const wrapped = new WrappingFailure("Routine selection failed", new ProviderRequestTimeoutError("turn_planning", 12_000));
    expect(describeLlmFailureCause(wrapped)).toEqual({
      reason: "timeout",
      errorClass: "ProviderRequestTimeoutError",
      detail: "turn_planning timed out after 12000ms",
    });
  });

  it("reads a provider error behind a wrapper as provider_error without its message", () => {
    const providerError = new OpenAI.RateLimitError(429, { code: "rate_limit_exceeded" }, "prompt text leaked", new Headers());
    const described = describeLlmFailureCause(new WrappingFailure("Routine selection failed", providerError));
    expect(described).toEqual({ reason: "provider_error", errorClass: "RateLimitError" });
    expect(JSON.stringify(described)).not.toContain("prompt text leaked");
  });

  it("reads the SDK's own request timeout behind a wrapper as timeout, without a detail line", () => {
    const sdkTimeout = new OpenAI.APIConnectionTimeoutError({ message: "Request timed out." });
    expect(describeLlmFailureCause(new WrappingFailure("Routine selection failed", sdkTimeout))).toEqual({
      reason: "timeout",
      errorClass: "APIConnectionTimeoutError",
    });
  });

  it("reads an AbortSignal.timeout as timeout", () => {
    const abort = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    expect(describeLlmFailureCause(Object.assign(new Error("x"), { cause: abort }))).toMatchObject({ reason: "timeout" });
  });

  it("reads malformed output as invalid_response", () => {
    expect(describeLlmFailureCause(new WrappingFailure("x", new SyntaxError("Unexpected token")))).toEqual({
      reason: "invalid_response",
      errorClass: "SyntaxError",
    });
    expect(describeLlmFailureCause(new WrappingFailure("x", new ZodError([])))).toMatchObject({ reason: "invalid_response" });
  });

  it("reads anything else as unknown, keeping only the class name", () => {
    expect(describeLlmFailureCause(new WrappingFailure("x", new TypeError("user said hello")))).toEqual({
      reason: "unknown",
      errorClass: "TypeError",
    });
  });

  it("describes an error with no cause by its own type", () => {
    expect(describeLlmFailureCause(new WrappingFailure("Routine selection failed"))).toEqual({
      reason: "unknown",
      errorClass: "RoutineActivationFailure",
    });
    expect(describeLlmFailureCause("boom")).toEqual({ reason: "unknown", errorClass: "string" });
  });
});
