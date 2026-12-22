import { describe, expect, it } from "vitest";

import { turnWhyValues } from "../../../src/modules/onboarding/contracts/slots.js";
import { whyOfTurn } from "../../../src/modules/onboarding/domain/turnWhy.js";
import type { TestTurnFacts } from "../../../src/shared/domain/testTurnFacts.js";

const facts = (overrides: Partial<TestTurnFacts> = {}): TestTurnFacts => ({
  coverage: null, grounding: null, declineReason: null, routine: "none", citationCount: 0, ...overrides,
});

const covered = (coverage: "answered" | "partial" | "unanswered" | "unclear", reason: NonNullable<TestTurnFacts["coverage"]>["reason"]) => ({ coverage, reason });

describe("whyOfTurn", () => {
  // Each row of the spec's table, in the order the first match wins.
  it.each<[string, Partial<TestTurnFacts>, (typeof turnWhyValues)[number]]>([
    ["the model could not be reached", { declineReason: "generation_unavailable", grounding: "no_support" }, "failed"],
    ["a routine handed the conversation to a person", { routine: "handed_off" }, "handed_off"],
    ["a routine is collecting details", { routine: "collecting" }, "took_details"],
    ["the material contradicts itself", { coverage: covered("partial", "conflicting_evidence") }, "material_disagrees"],
    ["the model declined as out of scope", { declineReason: "out_of_scope", grounding: "no_support" }, "out_of_scope"],
    ["the coverage reports an intentional scope boundary", { coverage: covered("unanswered", "intentional_scope_boundary") }, "out_of_scope"],
    ["the request was ambiguous", { coverage: covered("unclear", "ambiguous_request") }, "unclear_question"],
    ["the coverage is unclear", { coverage: covered("unclear", "insufficient_evidence") }, "unclear_question"],
    ["nothing answered it", { coverage: covered("unanswered", "insufficient_evidence") }, "not_in_material"],
    ["the answer declined for a content gap", { declineReason: "content_gap" }, "not_in_material"],
    ["no evidence supported the answer", { grounding: "no_support" }, "not_in_material"],
    ["the material answers part of it", { coverage: covered("partial", "insufficient_evidence"), citationCount: 1 }, "partly_answered"],
    ["it answered and cites a source", { coverage: covered("answered", "sufficient_evidence"), grounding: "grounded", citationCount: 2 }, "answered"],
    ["it answered and cites nothing", { coverage: covered("answered", "sufficient_evidence"), grounding: "grounded", citationCount: 0 }, "answered_without_sources"],
    ["coverage was not assessed, and it cites a source", { grounding: "grounded", citationCount: 1 }, "answered"],
    ["coverage was not assessed, and it cites nothing", { grounding: "grounded" }, "answered_without_sources"],
  ])("%s", (_name, given, why) => {
    expect(whyOfTurn(facts(given), 99)).toBe(why);
  });

  it("puts a hand-off before a conflicting-evidence verdict, and a conflict before a scope boundary", () => {
    expect(whyOfTurn(facts({ routine: "handed_off", coverage: covered("partial", "conflicting_evidence") }), 0)).toBe("handed_off");
    expect(whyOfTurn(facts({ coverage: covered("partial", "conflicting_evidence"), declineReason: "out_of_scope" }), 0)).toBe("material_disagrees");
  });

  it("reads an entry stored before facts existed by its citations alone", () => {
    expect(whyOfTurn(null, 3)).toBe("answered");
    expect(whyOfTurn(null, 0)).toBe("answered_without_sources");
  });

  it("is closed: every value is one the card has a line for", () => {
    expect(turnWhyValues).toEqual([
      "failed", "handed_off", "took_details", "material_disagrees", "out_of_scope",
      "unclear_question", "not_in_material", "partly_answered", "answered", "answered_without_sources",
    ]);
  });
});
