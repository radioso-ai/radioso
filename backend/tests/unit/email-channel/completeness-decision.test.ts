import { describe, expect, it } from "vitest";

import { decideCompleteness, type JudgedAsk } from "../../../src/modules/connectors/plugins/email/emailCompletenessDecision.js";

// What code makes of the completeness check's per-ask verdict (#1961, #1973). The model reports
// what each ask wants, whether a business step comes first, and whether the reply answers it;
// whether the reply may go out is decided here. A review turn runs no skill with an outward
// effect, and an automatic reply flags no teammate, so no reply meets an ask that needs the
// business: such an ask always holds the reply for a person.

const ask = (kind: JudgedAsk["kind"], reply: JudgedAsk["reply"], businessStepFirst = false): JudgedAsk => ({ kind, businessStepFirst, reply });

describe("decideCompleteness", () => {
  it("sends a reply that answers what a customer asked about a return they carry out themselves", () => {
    // "I'd like to return the teapot. How long do I have?" answered with the return window.
    expect(decideCompleteness([ask("self_service", "answers")])).toMatchObject({ completeness: "complete", unansweredAsks: 0 });
    expect(decideCompleteness([ask("self_service", "answers"), ask("question", "answers")])).toMatchObject({ completeness: "complete" });
  });

  it.each(["self_service", "question"] as const)("holds a reply to a %s the business must enable first, however the reply answers it", (kind) => {
    // "How do I send the kettle back?" where customer care must issue a label first, answered with "write to us".
    expect(decideCompleteness([ask(kind, "answers", true)])).toEqual({
      completeness: "not_answered",
      unansweredAsks: 1,
      asks: [{ kind, businessStepFirst: true, reply: "answers", unmet: "needs_business" }],
    });
  });

  it.each(["cancel", "refund", "exchange"])("holds a reply to a %s request, whatever the reply says about it", () => {
    expect(decideCompleteness([ask("business_action", "answers")])).toEqual({
      completeness: "not_answered",
      unansweredAsks: 1,
      asks: [{ kind: "business_action", businessStepFirst: false, reply: "answers", unmet: "needs_business" }],
    });
  });

  it("holds a cancel wish beside a question the reply answers", () => {
    // "I'd like to cancel order #48219. Will the refund go back to my card?"
    expect(decideCompleteness([ask("business_action", "answers"), ask("question", "answers")])).toMatchObject({
      completeness: "partial",
      unansweredAsks: 1,
    });
  });

  it("names an ask that needs the business as such even when the reply leaves it out", () => {
    expect(decideCompleteness([ask("business_action", "does_not_answer")]).asks[0]?.unmet).toBe("needs_business");
  });

  it.each(["question", "self_service"] as const)("holds a %s the reply does not answer", (kind) => {
    expect(decideCompleteness([ask(kind, "does_not_answer")])).toEqual({
      completeness: "not_answered",
      unansweredAsks: 1,
      asks: [{ kind, businessStepFirst: false, reply: "does_not_answer", unmet: "unanswered" }],
    });
  });

  it("is partial when some asks are met and some are not, counting the unmet ones", () => {
    const decision = decideCompleteness([ask("question", "answers"), ask("business_action", "answers"), ask("question", "does_not_answer")]);

    expect(decision).toMatchObject({ completeness: "partial", unansweredAsks: 2 });
    expect(decision.asks.map((judged) => judged.unmet)).toEqual([null, "needs_business", "unanswered"]);
  });

  it("is complete when the customer asked nothing", () => {
    expect(decideCompleteness([])).toEqual({ completeness: "complete", unansweredAsks: 0, asks: [] });
  });
});
