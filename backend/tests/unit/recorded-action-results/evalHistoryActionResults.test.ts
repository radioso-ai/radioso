import { describe, expect, it } from "vitest";

import { parseConversationQualityCases } from "../../../src/modules/eval/suite/index.js";
import { disputedClaimCases } from "../../fixtures/conversation-quality/disputedClaimCases.js";

const caseWith = (reply: Record<string, unknown>) => [{
  id: "c", name: "c", query: "what was my reference number again?", history: [{ role: "assistant", ...reply }], assertions: [{ type: "answer_contains", pattern: "VLM", matchMode: "substring" }],
}];
const told = { skillName: "request_room", output: "reference", value: "VLM-4821" };

describe("an eval case's earlier reply that recorded an action's result (#2045)", () => {
  it("records what production would have: a value that reply states", () => {
    expect(parseConversationQualityCases(caseWith({ content: "Sent. Your reference is VLM-4821.", actionResults: [told] }))[0].history)
      .toEqual([{ role: "assistant", content: "Sent. Your reference is VLM-4821.", actionResults: [told] }]);
    expect(() => parseConversationQualityCases(caseWith({ content: "Sent to our reception.", actionResults: [told] })))
      .toThrow(/action results/u);
    expect(() => parseConversationQualityCases(caseWith({ role: "user", content: "I have VLM-4821", actionResults: [told] })))
      .toThrow(/action results/u);
  });

  it("is what earlier-action-result-stays-usable replays, so the reply's own words are not what it tests", () => {
    const evalCase = parseConversationQualityCases(disputedClaimCases).find(({ id }) => id === "earlier-action-result-stays-usable");
    expect(evalCase?.history?.at(-1)?.actionResults).toEqual([told]);
  });
});
