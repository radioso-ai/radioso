import { describe, expect, it } from "vitest";
import OpenAI from "openai";
import { ZodError } from "zod";

import { describeFailureCause } from "../../src/shared/infra/llm/failureCause.js";
import { ProviderRequestTimeoutError } from "../../src/shared/infra/llm/providerTimeouts.js";

/** Mirrors `RoutineActivationFailure`: a plain Error carrying the real failure as `.cause`. */
class WrappingFailure extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "RoutineActivationFailure";
  }
}

describe("describeFailureCause", () => {
  it("reads a planner timeout behind a wrapper as timeout, naming the bounded operation", () => {
    const wrapped = new WrappingFailure("Routine selection failed", new ProviderRequestTimeoutError("turn_planning", 12_000));
    expect(describeFailureCause(wrapped)).toEqual({
      reason: "timeout",
      errorType: "ProviderRequestTimeoutError",
      detail: "turn_planning timed out after 12000ms",
    });
  });

  it("reads a provider error behind a wrapper as provider_error without its message", () => {
    const providerError = new OpenAI.RateLimitError(429, { code: "rate_limit_exceeded" }, "prompt text leaked", new Headers());
    const described = describeFailureCause(new WrappingFailure("Routine selection failed", providerError));
    expect(described).toEqual({ reason: "provider_error", errorType: "RateLimitError" });
    expect(JSON.stringify(described)).not.toContain("prompt text leaked");
  });

  it("reads malformed output as invalid_response", () => {
    expect(describeFailureCause(new WrappingFailure("x", new SyntaxError("Unexpected token")))).toEqual({
      reason: "invalid_response",
      errorType: "SyntaxError",
    });
    expect(describeFailureCause(new WrappingFailure("x", new ZodError([])))).toMatchObject({ reason: "invalid_response" });
  });

  it("reads anything else as unknown, keeping only the class name", () => {
    expect(describeFailureCause(new WrappingFailure("x", new TypeError("user said hello")))).toEqual({
      reason: "unknown",
      errorType: "TypeError",
    });
  });

  it("describes an error with no cause by its own type", () => {
    expect(describeFailureCause(new WrappingFailure("Routine selection failed"))).toEqual({
      reason: "unknown",
      errorType: "RoutineActivationFailure",
    });
    expect(describeFailureCause("boom")).toEqual({ reason: "unknown", errorType: "string" });
  });
});
