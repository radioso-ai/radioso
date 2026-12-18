import { describe, expect, it, vi } from "vitest";

import type { AnswerUsageKind } from "../radiosoModuleTypes.js";

// `usageWeight()` must price every kind off `PLAN_CATALOG.countsAs`, the
// single source of truth documented in `@radioso/plan-catalog`'s README and
// PR #1253. This module is mocked to a fixture that differs from the real
// catalog on purpose: if `usageWeight()` ever regresses back to numbers it
// reimplements by hand (as it did before this test existed), the assertions
// below — derived from this same fixture, never from a copy-pasted literal —
// stop matching and the test fails, even though the *real* catalog's numbers
// would still coincidentally match a hand-kept-in-sync implementation.
const countsAsFixture = {
  conversation: 2,
  copilot: 3,
  test_run: 0.4,
  pulse_report: 7,
  page_read: 0.3,
  onboarding: 0,
  other: 0,
};

vi.mock("@radioso/plan-catalog", () => ({
  PLAN_CATALOG: { countsAs: countsAsFixture },
  findPlan: () => undefined,
}));

const { PLAN_CATALOG } = await import("@radioso/plan-catalog");
const { usageWeight, USAGE_KINDS } = await import("./usageWeight.js");
const { TENTHS_PER_CONVERSATION } = await import("./conversationUsageLevel.js");

describe("usageWeight", () => {
  it("never charges the widget greeting", () => {
    expect(usageWeight("greeting")).toBeNull();
  });

  it("never charges a turn of a call on Radioso's vendor account: prepaid voice minutes pay for the call", () => {
    expect(usageWeight("voice_call_turn")).toBeNull();
  });

  it("derives every mapped kind's tenths from PLAN_CATALOG.countsAs, not a hardcoded literal", () => {
    const cases: Array<{ usage: AnswerUsageKind; kind: Exclude<keyof typeof countsAsFixture, "other">; perConversationBlock: boolean }> = [
      { usage: "copilot_turn", kind: "copilot", perConversationBlock: false },
      { usage: "test_run", kind: "test_run", perConversationBlock: false },
      { usage: "pulse_report", kind: "pulse_report", perConversationBlock: false },
      { usage: "page_read", kind: "page_read", perConversationBlock: false },
      // Standalone answers over the API: each call is its own conversation.
      { usage: "standalone_answer", kind: "conversation", perConversationBlock: false },
      // Every customer channel: website_embed, anonymous, slack, whatsapp, agent_api, mcp, assistant.
      { usage: "conversation_reply", kind: "conversation", perConversationBlock: true },
    ];

    for (const { usage, kind, perConversationBlock } of cases) {
      const weight = usageWeight(usage);
      expect(weight).not.toBeNull();
      expect(weight).toEqual({
        kind,
        tenths: PLAN_CATALOG.countsAs[kind] * TENTHS_PER_CONVERSATION,
        perConversationBlock,
      });
    }
  });
});

describe("usageWeight onboarding", () => {
  it("never charges an onboarding turn: onboarding counts as no conversations, and its turn cap bounds it", () => {
    expect(PLAN_CATALOG.countsAs.onboarding).toBe(0);
    expect(usageWeight("onboarding")).toBeNull();
  });
});

describe("usageWeight page_read", () => {
  it("weighs a page read at 0.3 of a conversation, in tenths", () => {
    expect(usageWeight("page_read")?.tenths).toBe(0.3 * TENTHS_PER_CONVERSATION);
  });
});

describe("USAGE_KINDS", () => {
  it("mirrors PLAN_CATALOG.countsAs, minus the reserved `other` kind and the free `onboarding` kind", () => {
    expect(new Set(USAGE_KINDS)).toEqual(new Set(["conversation", "copilot", "test_run", "pulse_report", "page_read"]));
    expect(USAGE_KINDS).not.toContain("other");
    expect(USAGE_KINDS).not.toContain("onboarding");
  });
});
