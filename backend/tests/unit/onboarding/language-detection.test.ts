import { describe, expect, it, vi } from "vitest";

import type { OnboardingModelCalls } from "../../../src/modules/onboarding/contracts/reading.js";
import { createLanguageDetector } from "../../../src/modules/onboarding/languageDetection.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

const detectorAnswering = (answer: string | Error) => {
  const models = { complete: vi.fn<OnboardingModelCalls["complete"]>(async () => { if (answer instanceof Error) throw answer; return answer; }) };
  const logger = { warn: vi.fn() };
  return { models, logger, detector: createLanguageDetector(models, { logger }) };
};

const detect = (detector: ReturnType<typeof createLanguageDetector>) =>
  detector.detect({ workspaceId: WORKSPACE, agentId: AGENT, text: "Breakfast runs from seven to ten.", signal: new AbortController().signal });

describe("the brief's language detector", () => {
  it("asks for a BCP 47 tag through its schema and keeps the tag in its canonical form", async () => {
    const { models, detector } = detectorAnswering(JSON.stringify({ tag: "en-us" }));

    await expect(detect(detector)).resolves.toBe("en-US");
    expect(models.complete).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      operation: "language",
      schemaName: "onboarding_language",
      schema: expect.objectContaining({ required: ["tag"] }),
      prompt: expect.stringContaining("Breakfast runs from seven to ten."),
      maxOutputTokens: 128,
      reasoningEffort: "minimal",
    }));
  });

  it("logs why a detection failed by its reason alone, and answers null", async () => {
    const cases = [
      { answer: "not json", reason: "unparseable" },
      { answer: JSON.stringify({ language: "en" }), reason: "unparseable" },
      { answer: JSON.stringify({ tag: "English" }), reason: "not_a_tag" },
      { answer: new Error("provider down"), reason: "model_failed" },
    ];
    for (const { answer, reason } of cases) {
      const { detector, logger } = detectorAnswering(answer);

      await expect(detect(detector)).resolves.toBeNull();
      expect(logger.warn).toHaveBeenCalledWith({ workspaceId: WORKSPACE, agentId: AGENT, reason }, "onboarding_language_detection_failed");
    }
  });

  it("logs nothing when the model says it cannot tell", async () => {
    const { detector, logger } = detectorAnswering(JSON.stringify({ tag: null }));

    await expect(detect(detector)).resolves.toBeNull();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("answers null rather than storing anything that is no locale tag", async () => {
    for (const answer of [JSON.stringify({ tag: "English" }), JSON.stringify({ tag: null }), JSON.stringify({ tag: "x" }), "not json"]) {
      await expect(detect(detectorAnswering(answer).detector)).resolves.toBeNull();
    }
  });
});
