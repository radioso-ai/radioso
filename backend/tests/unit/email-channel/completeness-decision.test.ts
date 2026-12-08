import { describe, expect, it } from "vitest";

import { decideCompleteness, type JudgedAsk } from "../../../src/modules/connectors/plugins/email/emailCompletenessDecision.js";

// What code makes of the completeness check's per-ask verdict (#1961, #1973). The model reports
// what each ask wants, whether the passages put a business step first, and what the reply does with
// it; whether the reply may go out is decided here.

const ask = (kind: JudgedAsk["kind"], reply: JudgedAsk["reply"], businessStepFirst = false): JudgedAsk => ({ kind, businessStepFirst, reply });

describe("decideCompleteness", () => {
  it("sends a reply that answers what a customer asked about a return they carry out themselves", () => {
    // "I'd like to return the teapot. How long do I have?" answered with the return window.
    expect(decideCompleteness([ask("self_service", "answers")])).toMatchObject({ completeness: "complete", unansweredAsks: 0 });
    expect(decideCompleteness([ask("self_service", "answers"), ask("question", "answers")])).toMatchObject({ completeness: "complete" });
  });

  it("holds a reply to a return the passages say the business must enable first, unless it says that was done", () => {
    // "How do I send the kettle back?" where customer care must issue a label first, answered with "write to us".
    expect(decideCompleteness([ask("self_service", "answers", true)])).toEqual({
      completeness: "not_answered",
      unansweredAsks: 1,
      asks: [{ kind: "self_service", businessStepFirst: true, reply: "answers", unmet: "business_action_not_done" }],
    });
    expect(decideCompleteness([ask("question", "answers", true)])).toMatchObject({ completeness: "not_answered", unansweredAsks: 1 });
    expect(decideCompleteness([ask("self_service", "done", true)])).toMatchObject({ completeness: "complete", unansweredAsks: 0 });
  });

  it.each(["cancel", "refund", "exchange"])("holds a reply to a %s request that only explains the policy or where to write", () => {
    expect(decideCompleteness([ask("business_action", "answers")])).toEqual({
      completeness: "not_answered",
      unansweredAsks: 1,
      asks: [{ kind: "business_action", businessStepFirst: false, reply: "answers", unmet: "business_action_not_done" }],
    });
  });

  it("meets a business action the reply says the business has done or will do", () => {
    expect(decideCompleteness([ask("business_action", "done")])).toMatchObject({ completeness: "complete", unansweredAsks: 0 });
  });

  it.each(["question", "self_service", "business_action"] as const)("holds a %s the reply does not answer", (kind) => {
    expect(decideCompleteness([ask(kind, "does_not_answer")])).toEqual({
      completeness: "not_answered",
      unansweredAsks: 1,
      asks: [{ kind, businessStepFirst: false, reply: "does_not_answer", unmet: "unanswered" }],
    });
  });

  it("is partial when some asks are met and some are not, counting the unmet ones", () => {
    const decision = decideCompleteness([ask("question", "answers"), ask("business_action", "answers"), ask("question", "does_not_answer")]);

    expect(decision).toMatchObject({ completeness: "partial", unansweredAsks: 2 });
    expect(decision.asks.map((judged) => judged.unmet)).toEqual([null, "business_action_not_done", "unanswered"]);
  });

  it("is complete when the customer asked nothing", () => {
    expect(decideCompleteness([])).toEqual({ completeness: "complete", unansweredAsks: 0, asks: [] });
  });
});
