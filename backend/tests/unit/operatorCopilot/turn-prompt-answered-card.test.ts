import { describe, expect, it } from "vitest";

import { buildCopilotTurnInput } from "../../../src/modules/operatorCopilot/turnPrompt.js";
import type { CopilotPageContext } from "../../../src/modules/operatorCopilot/contracts.js";

const page: CopilotPageContext = { view: "copilot", agentId: null, conversationId: null, selection: null, entities: [] };

describe("what a card-answer turn tells Ray about cards", () => {
  it("after the name answer names the one question still open, by its slot, and calls the answered card done", () => {
    const input = buildCopilotTurnInput(page, null, "Name: Milo", { cardType: "name", setupComplete: false, next: { cardType: "question", slot: "procedure", placement: "open_above" } });
    expect(input).toContain('"procedure"');
    expect(input).not.toContain("first_question");
    expect(input).toMatch(/card of type "name"[^.]*is done/u);
    expect(input).not.toMatch(/sources/iu);
  });

  it("with nothing asked next, points at no card at all", () => {
    const input = buildCopilotTurnInput(page, null, "Voice: Warm", { cardType: "voice", setupComplete: false, next: null });
    expect(input).toContain("No card is open now");
    expect(input).not.toContain("still open above");
    expect(input).not.toContain("shown with your reply");
    expect(input).not.toMatch(/sources/iu);
  });

  it("leads into a card shown with the reply by its slot, and never calls the answered one open", () => {
    const input = buildCopilotTurnInput(page, null, "Name: Milo", { cardType: "name", setupComplete: false, next: { cardType: "question", slot: "procedure", placement: "shown" } });
    expect(input).toContain('is shown with your reply');
    expect(input).toContain('"procedure"');
    expect(input).toMatch(/card of type "name"[^.]*is done/u);
  });
});
