import { describe, expect, it } from "vitest";

import { answerEvidence } from "../../../src/modules/chat/services/actionResults/earlierActionResults.js";
import { loadPromptTemplate } from "../../../src/shared/infra/prompts/promptLoader.js";

const BLOCK_TITLE = "Recorded action results";

describe("the coverage head on recorded action results (#2045)", () => {
  it("counts the block the answer's evidence renders, by the name it renders under", () => {
    const { prompt } = answerEvidence({
      resultsPrompt: "Results",
      prompt: "Results",
      actionResults: [{ skillName: "request_room", output: "reference", value: "VLM-4821" }],
    });

    expect(prompt).toContain(BLOCK_TITLE);
    expect(loadPromptTemplate("chat/answer-coverage-head.md")).toContain(`${BLOCK_TITLE}, when listed, count as Results and take no anchor.`);
  });

  it("keeps the conversation itself out of the evidence", () => {
    expect(loadPromptTemplate("chat/answer-coverage-head.md")).toMatch(/Conversation history,[^.]*are not evidence for this verdict\./);
  });

  it("does not decline a turn that has only recorded results", () => {
    expect(loadPromptTemplate("chat/answer-envelope.md")).toContain("or when there are no Results.");
  });
});
