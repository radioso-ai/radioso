import { describe, expect, it, vi } from "vitest";

import type { OnboardingModelCalls } from "../../../src/modules/onboarding/contracts/reading.js";
import { createLanguageDetector } from "../../../src/modules/onboarding/languageDetection.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

const detectorAnswering = (answer: string) => {
  const models = { complete: vi.fn<OnboardingModelCalls["complete"]>(async () => answer) };
  return { models, detector: createLanguageDetector(models) };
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
    }));
  });

  it("answers null rather than storing anything that is no locale tag", async () => {
    for (const answer of [JSON.stringify({ tag: "English" }), JSON.stringify({ tag: null }), JSON.stringify({ tag: "x" }), "not json"]) {
      await expect(detect(detectorAnswering(answer).detector)).resolves.toBeNull();
    }
  });
});
