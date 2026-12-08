import { describe, expect, it } from "vitest";

import type { DirectiveWithholdCheckSummary } from "@radioso/conversation-contract";
import type { AnswerReviewInference } from "../../src/shared/domain/answerSideChannel.js";
import {
  createWithholdReview,
  type DirectiveWithholdCheck,
  type WithholdCheckFailure,
  type WithholdCommitment,
  type WithholdReviewFailure,
  type WithholdVerdicts,
} from "../../src/shared/domain/directiveWithholdReview.js";

// Also asks for something: the course page and reception.
const prices: WithholdCommitment = {
  ruleId: "d1",
  directive: "prices-from-the-course-page",
  commitment: "Leave the price out; point to the course page",
  withholdsOnly: false,
};
const staffNames: WithholdCommitment = { ruleId: "d3", directive: "no-staff-names", commitment: "Name no staff member", withholdsOnly: true };

const inference: AnswerReviewInference = { complete: async () => "unused" };

/** A check that answers each call from the next verdict in line, and records what it was asked. */
const scriptedCheck = (...verdicts: WithholdVerdicts[]) => {
  const answers: string[] = [];
  const revised: WithholdCommitment[][] = [];
  const check: DirectiveWithholdCheck = {
    async verdicts(input) {
      answers.push(input.answer);
      const next = verdicts.shift();
      if (!next) {
        throw new Error("unexpected check");
      }
      return next;
    },
    revisionInstruction(broken) {
      revised.push([...broken]);
      return `REVISE: ${broken.map((commitment) => commitment.ruleId).join(",")}`;
    },
  };
  return { check, answers, revised };
};

const kept: WithholdVerdicts = { kind: "verdicts", brokenRuleIds: [] };
const broke = (...ruleIds: string[]): WithholdVerdicts => ({ kind: "verdicts", brokenRuleIds: ruleIds });
const failed = (failure: WithholdCheckFailure): WithholdVerdicts => ({ kind: "failed", failure });

const reviewWith = (check: DirectiveWithholdCheck, commitments: WithholdCommitment[] = [prices, staffNames]) => {
  const outcomes: Array<{ summary: DirectiveWithholdCheckSummary; failure?: WithholdReviewFailure }> = [];
  let clock = 1_000;
  const review = createWithholdReview({
    commitments,
    check,
    inference,
    onOutcome: (summary, failure) => outcomes.push({ summary, ...(failure ? { failure } : {}) }),
    now: () => {
      clock += 40;
      return clock;
    },
  });
  return { review, outcomes };
};

describe("createWithholdReview", () => {
  it("passes an answer that keeps every commitment, and confirms only the directives that just withhold", async () => {
    const { check, answers } = scriptedCheck(kept);
    const { review, outcomes } = reviewWith(check);

    await expect(review.check("See the course page for current prices.")).resolves.toEqual({ kind: "pass" });
    expect(review.conclude()).toEqual({
      withholdCheck: {
        outcome: "kept",
        checkedDirectives: ["prices-from-the-course-page", "no-staff-names"],
        brokenDirectives: [],
        // The price rule also asks for the course page, which this check never reads.
        keptDirectives: ["no-staff-names"],
        latencyMs: 40,
      },
    });
    expect(answers).toEqual(["See the course page for current prices."]);
    expect(outcomes).toHaveLength(1);
  });

  it("asks for one revision naming only the broken commitments, and concludes regenerated_kept when the regeneration keeps them", async () => {
    const { check, revised } = scriptedCheck(broke("d1"), kept);
    const { review } = reviewWith(check);

    await expect(review.check("The Pro plan is 49 a month.")).resolves.toEqual({ kind: "revise", instruction: "REVISE: d1" });
    expect(revised).toEqual([[prices]]);
    await expect(review.check("See the pricing page for the Pro plan.")).resolves.toEqual({ kind: "pass" });
    expect(review.conclude()).toMatchObject({
      withholdCheck: { outcome: "regenerated_kept", brokenDirectives: [], keptDirectives: ["no-staff-names"] },
    });
  });

  it("concludes regenerated_broken, naming the directives the regeneration still breaks, and never asks twice", async () => {
    const { check, revised } = scriptedCheck(broke("d1", "d3"), broke("d3"));
    const { review } = reviewWith(check);

    await review.check("first draft");
    // The second check's finding ships whatever it is: the review never asks for a second revision.
    await expect(review.check("second draft")).resolves.toEqual({ kind: "pass" });
    expect(revised).toHaveLength(1);
    expect(review.conclude()).toMatchObject({
      withholdCheck: { outcome: "regenerated_broken", brokenDirectives: ["no-staff-names"], keptDirectives: [] },
    });
  });

  it.each([
    ["error", "regeneration_error"],
    ["empty", "regeneration_empty"],
  ] as const)("concludes regeneration_failed on the first answer's verdicts when the regeneration came back %s", async (reason, failure) => {
    const { check } = scriptedCheck(broke("d1"));
    const { review, outcomes } = reviewWith(check);

    await review.check("first draft");
    review.revisionFailed(reason);

    expect(review.conclude()).toMatchObject({
      withholdCheck: {
        outcome: "regeneration_failed",
        brokenDirectives: ["prices-from-the-course-page"],
        keptDirectives: ["no-staff-names"],
      },
    });
    expect(outcomes).toEqual([{ summary: expect.objectContaining({ outcome: "regeneration_failed" }), failure }]);
  });

  it("passes the answer on a failed first check and concludes check_failed, reporting why to the observer only", async () => {
    const { check } = scriptedCheck(failed("verdict_mismatch"));
    const { review, outcomes } = reviewWith(check);

    await expect(review.check("The Pro plan is 49 a month.")).resolves.toEqual({ kind: "pass" });
    const patch = review.conclude();

    expect(patch).toMatchObject({ withholdCheck: { outcome: "check_failed", brokenDirectives: [], keptDirectives: [] } });
    expect(JSON.stringify(patch)).not.toContain("verdict_mismatch");
    expect(outcomes).toEqual([{ summary: expect.objectContaining({ outcome: "check_failed" }), failure: "verdict_mismatch" }]);
  });

  it("concludes regenerated_check_failed, confirming nothing, when the regeneration's check fails", async () => {
    const { check } = scriptedCheck(broke("d1"), failed("provider_error"));
    const { review, outcomes } = reviewWith(check);

    await review.check("first draft");
    await review.check("second draft");

    expect(review.conclude()).toMatchObject({
      withholdCheck: { outcome: "regenerated_check_failed", brokenDirectives: [], keptDirectives: [] },
    });
    expect(outcomes[0]?.failure).toBe("provider_error");
  });

  it("reports once, carries no answer or commitment text, and concludes with nothing when it never checked", async () => {
    const { check } = scriptedCheck(broke("d1"), kept);
    const { review, outcomes } = reviewWith(check);

    await review.check("The Pro plan is 49 a month.");
    await review.check("See the pricing page.");
    const patch = review.conclude();
    review.conclude();

    expect(outcomes).toHaveLength(1);
    expect(JSON.stringify(patch)).not.toMatch(/49|pricing page|Leave the price out/);
    expect(reviewWith(scriptedCheck().check).review.conclude()).toEqual({});
  });
});
