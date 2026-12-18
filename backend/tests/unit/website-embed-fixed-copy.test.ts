import { describe, expect, it } from "vitest";

import { normalizeWebsiteEmbedSurfaceSettings } from "../../src/modules/agents/domain.js";
import { validateWebsiteEmbedSettings } from "../../src/modules/settings/domain/websiteEmbedSettings.js";
import { withoutFixedEmbedCopy } from "../../src/shared/domain/websiteEmbed.js";

/** The AI chip and the disclaimer are a guarantee to visitors, so no operator wording replaces them. */
describe("fixed embed copy", () => {
  const pack = { startPrompt: "Ask away", publicChatAiLabel: "Bot", publicChatDisclaimerTemplate: "{name} is a person." };

  it("drops the AI label and the disclaimer and keeps the rest", () => {
    expect(withoutFixedEmbedCopy(pack)).toEqual({ startPrompt: "Ask away" });
  });

  it("drops them from an agent's copy packs and expert overrides, on write and on read alike", () => {
    const settings = normalizeWebsiteEmbedSurfaceSettings({ enabled: false, copy: { de: pack }, expertOverrides: pack });
    expect(settings.copy).toEqual({ de: { startPrompt: "Ask away" } });
    expect(settings.expertOverrides).toEqual({ startPrompt: "Ask away" });
  });

  it("drops them from the workspace's embed settings", () => {
    const settings = validateWebsiteEmbedSettings({ websiteEmbedCopy: { default: pack }, websiteEmbedExpertOverrides: pack });
    expect(settings.websiteEmbedCopy).toEqual({ default: { startPrompt: "Ask away" } });
    expect(settings.websiteEmbedExpertOverrides).toEqual({ startPrompt: "Ask away" });
  });
});
