import { describe, expect, it } from "vitest";

import { createWithholdCommitmentCheck } from "../../src/modules/directives/public.js";
import type { AnswerReviewInference, AnswerReviewModelRequest } from "../../src/shared/domain/answerSideChannel.js";
import type { WithholdCommitment } from "../../src/shared/domain/directiveWithholdReview.js";

const prices: WithholdCommitment = { ruleId: "d1", directive: "prices-from-the-course-page", commitment: "Leave the plan price out", withholdsOnly: true };
const staffNames: WithholdCommitment = { ruleId: "d3", directive: "no-staff-names", commitment: "Name no staff member", withholdsOnly: true };

const replying = (reply: string | (() => Promise<string>)) => {
  const requests: AnswerReviewModelRequest[] = [];
  const inference: AnswerReviewInference = {
    async complete(request) {
      requests.push(request);
      return typeof reply === "string" ? reply : reply();
    },
  };
  return { inference, requests };
};

const verdicts = (entries: Array<{ rule: string; kept: boolean }>) => JSON.stringify({ verdicts: entries });

describe("createWithholdCommitmentCheck", () => {
  const check = createWithholdCommitmentCheck();

  it("asks one strict-schema call with the answer and only the withhold commitments, and returns the broken rule ids", async () => {
    const { inference, requests } = replying(verdicts([{ rule: "d1", kept: false }, { rule: "d3", kept: true }]));

    await expect(check.verdicts({
      answer: "The Pro plan is 49 a month.",
      commitments: [prices, staffNames],
      inference,
    })).resolves.toEqual({ kind: "verdicts", brokenRuleIds: ["d1"] });

    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.prompt).toContain("The Pro plan is 49 a month.");
    expect(request?.prompt).toContain("[d1] Leave the plan price out");
    expect(request?.prompt).toContain("[d3] Name no staff member");
    expect(request?.responseFormat).toMatchObject({
      type: "json_schema",
      strict: true,
      schema: {
        required: ["verdicts"],
        properties: {
          verdicts: {
            type: "array",
            items: { required: ["rule", "kept"], properties: { rule: { type: "string" }, kept: { type: "boolean" } } },
          },
        },
      },
    });
  });

  it("accepts a rule id written with its brackets", async () => {
    const { inference } = replying(verdicts([{ rule: "[d1]", kept: true }]));

    await expect(check.verdicts({ answer: "See the pricing page.", commitments: [prices], inference }))
      .resolves.toEqual({ kind: "verdicts", brokenRuleIds: [] });
  });

  it.each([
    ["is not JSON", "kept", "invalid_output"],
    ["misses the schema", JSON.stringify({ verdict: [] }), "invalid_output"],
    ["leaves a commitment without a verdict", verdicts([{ rule: "d1", kept: true }]), "verdict_mismatch"],
    ["judges a rule it was not given", verdicts([{ rule: "d1", kept: true }, { rule: "d3", kept: true }, { rule: "d9", kept: false }]), "verdict_mismatch"],
    ["judges one commitment twice", verdicts([{ rule: "d1", kept: true }, { rule: "d1", kept: false }, { rule: "d3", kept: true }]), "verdict_mismatch"],
  ])("fails, rather than guessing, when the reply %s", async (_label, reply, failure) => {
    const { inference } = replying(reply);

    await expect(check.verdicts({ answer: "anything", commitments: [prices, staffNames], inference }))
      .resolves.toEqual({ kind: "failed", failure });
  });

  it("fails on a provider error, and rethrows when the turn was aborted", async () => {
    const { inference } = replying(async () => {
      throw new Error("provider down");
    });
    await expect(check.verdicts({ answer: "anything", commitments: [prices], inference }))
      .resolves.toEqual({ kind: "failed", failure: "provider_error" });

    const controller = new AbortController();
    controller.abort(new Error("turn aborted"));
    await expect(check.verdicts({ answer: "anything", commitments: [prices], inference, signal: controller.signal }))
      .rejects.toThrow("provider down");
  });

  it("names exactly the broken commitments in the revision instruction", () => {
    const instruction = check.revisionInstruction([prices]);

    expect(instruction).toContain("Leave the plan price out");
    expect(instruction).not.toContain("Name no staff member");
  });
});
