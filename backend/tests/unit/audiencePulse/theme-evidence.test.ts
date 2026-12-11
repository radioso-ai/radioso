import { describe, expect, it } from "vitest";

import { hydrateThemeEvidence } from "../../../src/modules/audiencePulse/services/themeEvidence.js";
import type { AudiencePulseAnswerStatus } from "../../../src/modules/audiencePulse/domain/answerStatus.js";

const assessment = (
  coverage: "partial" | "unanswered",
  reason: "insufficient_evidence" | "ambiguous_request",
) => ({ availability: "assessed", coverage, reason, schemaVersion: 1, producer: "answer_head" }) as const;

const source = (id: string) => ({
  evidenceId: id,
  conversationId: `00000000-0000-4000-8000-00000000000${id}`,
  messageId: `00000000-0000-4000-8000-0000000001${id}0`,
  question: `Question ${id}`,
  questionPhotoCount: 0,
});

describe("hydrateThemeEvidence", () => {
  it("flags each example by the rule behind the bar's no-answer part, whatever its status says", () => {
    const statuses: Record<string, AudiencePulseAnswerStatus> = { 1: "partial", 2: "unanswered", 3: "answered" };
    const { evidence } = hydrateThemeEvidence(
      ["1", "2", "3"],
      source,
      (id) => statuses[id],
      { 1: assessment("partial", "insufficient_evidence"), 2: assessment("unanswered", "ambiguous_request") },
    );

    expect(evidence.map((example) => [example.answerStatus, example.contentGapEligible])).toEqual([
      ["partial", true],
      ["unanswered", false],
      ["answered", false],
    ]);
  });
});
