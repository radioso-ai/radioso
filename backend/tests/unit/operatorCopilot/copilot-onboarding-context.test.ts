import { describe, expect, it, vi } from "vitest";

import { OnboardingContext } from "../../../src/modules/operatorCopilot/context/onboarding.js";
import type { CopilotTurnMode } from "../../../src/modules/operatorCopilot/contracts/onboardingAuthoring.js";

const onboardingMode: CopilotTurnMode = { mode: "onboarding", briefId: "brief-1", threadIds: ["conversation-1"] };

const scope = (mode: CopilotTurnMode, permissions: string[] = ["workspace.agents.read"]) => ({
  workspaceId: "workspace-1",
  workspaceKey: "acme",
  permissions: new Set(permissions),
  conversationId: "conversation-1",
  mode,
});

describe("the onboarding context block", () => {
  it("hands Ray the brief its thread is bound to, as the onboarding module shaped it", async () => {
    const context = vi.fn(async () => ({ briefId: "brief-1", openCard: { cardType: "question", slot: "first_question" } }));
    const block = await new OnboardingContext({ onboarding: { context } }).contribute(scope(onboardingMode));
    expect(context).toHaveBeenCalledWith({ workspaceId: "workspace-1", briefId: "brief-1" });
    expect(block).toEqual({ id: "onboarding", data: { briefId: "brief-1", openCard: { cardType: "question", slot: "first_question" } } });
  });

  it("has nothing to say in the default mode", async () => {
    const context = vi.fn(async () => ({ briefId: "brief-1" }));
    expect(await new OnboardingContext({ onboarding: { context } }).contribute(scope({ mode: "default" }))).toBeNull();
    expect(context).not.toHaveBeenCalled();
  });

  it("withholds the brief from an operator who could not read it over HTTP", async () => {
    const context = vi.fn(async () => ({ briefId: "brief-1" }));
    expect(await new OnboardingContext({ onboarding: { context } }).contribute(scope(onboardingMode, ["workspace.summary.read"]))).toBeNull();
    expect(context).not.toHaveBeenCalled();
  });

  it("contributes nothing for a brief that is gone", async () => {
    expect(await new OnboardingContext({ onboarding: { context: async () => null } }).contribute(scope(onboardingMode))).toBeNull();
  });
});
