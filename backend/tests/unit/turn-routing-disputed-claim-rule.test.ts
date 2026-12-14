import { describe, expect, it } from "vitest";

import { loadPromptTemplate } from "../../src/shared/infra/prompts/promptLoader.js";

// The fused planner and the staged router and interpreter it falls back to must route the same
// turn the same way, so each carries the rule as one identical line.
const routingPrompts = ["chat/turn-planning.md", "chat/turn-interpretation.md", "chat/turn-router.md"];

const disputedClaimRule = (template: string) =>
  template.split("\n").find((line) => line.startsWith("A message that disputes"));

describe("disputed earlier claim routing rule", () => {
  it("routes a challenge to an earlier claim to retrieval, never as an identity question", () => {
    const rule = disputedClaimRule(loadPromptTemplate("chat/turn-planning.md"));

    expect(rule).toContain("something you said earlier");
    expect(rule).toContain("not about you: route: retrieval with isIdentityQuestion false");
  });

  it("gives every routing prompt the same rule", () => {
    const rules = routingPrompts.map((path) => disputedClaimRule(loadPromptTemplate(path)));

    expect(rules[0]).toBeDefined();
    expect(new Set(rules).size).toBe(1);
  });
});
