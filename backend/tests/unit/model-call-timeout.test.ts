import OpenAI from "openai";
import { describe, expect, it } from "vitest";

import { isModelCallTimeout } from "../../src/shared/infra/llm/modelCallTimeout.js";
import { ProviderRequestTimeoutError } from "../../src/shared/infra/llm/providerTimeouts.js";

describe("isModelCallTimeout", () => {
  it("counts a direct timeout, whichever layer raised it", () => {
    expect(isModelCallTimeout(new DOMException("timed out", "TimeoutError"))).toBe(true);
    expect(isModelCallTimeout(new ProviderRequestTimeoutError("OpenAI request", 60_000))).toBe(true);
    expect(isModelCallTimeout(new OpenAI.APIConnectionTimeoutError())).toBe(true);
  });

  it("counts a timeout a wrapper carries as its cause", () => {
    expect(isModelCallTimeout(new Error("page read failed", { cause: new DOMException("t", "TimeoutError") }))).toBe(true);
    expect(isModelCallTimeout(new Error("outer", { cause: new Error("inner", { cause: new ProviderRequestTimeoutError("op", 1) }) }))).toBe(true);
  });

  it("does not count an abort that is not a timeout, nor any other failure", () => {
    expect(isModelCallTimeout(new DOMException("aborted", "AbortError"))).toBe(false);
    expect(isModelCallTimeout(new OpenAI.APIUserAbortError())).toBe(false);
    expect(isModelCallTimeout(new Error("provider_unavailable"))).toBe(false);
    expect(isModelCallTimeout("timeout")).toBe(false);
    expect(isModelCallTimeout(undefined)).toBe(false);
  });
});
