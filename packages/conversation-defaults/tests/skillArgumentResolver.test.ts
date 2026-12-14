import { describe, expect, it } from "vitest";

import type { RoutineInputBinding } from "@radioso/conversation-contract";

import { resolveSkillArguments, resolveUntypedSkillArguments } from "../src/index.js";

describe("resolveSkillArguments", () => {
  it("records each argument's origin alongside its value", () => {
    const resolved = resolveSkillArguments(
      {
        intro: { kind: "literal", value: "<p>Thanks for writing in.</p>" },
        note: { kind: "variableRef", ref: "visitorNote" },
        page: { kind: "contextVariableRef", contextVariable: "page_title" },
      },
      { visitorNote: "<b>please call</b>" },
      { page_title: "Checkout" },
    );

    expect(resolved).toEqual({
      values: { intro: "<p>Thanks for writing in.</p>", note: "<b>please call</b>", page: "Checkout" },
      origins: { intro: "literal", note: "slot", page: "context" },
    });
  });

  it("marks a context argument the host verified as verified_context, and only that one", () => {
    const resolved = resolveSkillArguments(
      {
        email: { kind: "contextVariableRef", contextVariable: "customer_email" },
        page: { kind: "contextVariableRef", contextVariable: "page_title" },
        typed: { kind: "variableRef", ref: "customer_email" },
      },
      { customer_email: "typed@example.com" },
      { customer_email: "signed@example.com", page_title: "Orders" },
      new Set(["customer_email"]),
    );

    expect(resolved.origins).toEqual({ email: "verified_context", page: "context", typed: "slot" });
  });

  it("counts a routine variable a skill output fills as a slot, since extraction can write any variable name", () => {
    const resolved = resolveSkillArguments(
      { body: { kind: "variableRef", ref: "draftHtml" } },
      { draftHtml: "<p>Drafted by a tool</p>" },
    );

    expect(resolved.origins).toEqual({ body: "slot" });
  });

  it("omits a binding that resolves to undefined from both values and origins", () => {
    const resolved = resolveSkillArguments(
      {
        present: { kind: "variableRef", ref: "present" },
        missingSlot: { kind: "variableRef", ref: "missing" },
        undefinedSlot: { kind: "variableRef", ref: "undefinedValue" },
        missingContext: { kind: "contextVariableRef", contextVariable: "missing" },
      },
      { present: "yes", undefinedValue: undefined },
      {},
    );

    expect(resolved).toEqual({ values: { present: "yes" }, origins: { present: "slot" } });
  });

  describe("a binding that joins several slots (#1821)", () => {
    const query: RoutineInputBinding = { kind: "variableRefs", refs: ["style", "region", "property_type"] };

    it("joins the slots' values in order with one space, as a slot argument", () => {
      const resolved = resolveSkillArguments(
        { query },
        { style: "baroque", region: "Tuscany", property_type: "palazzo" },
      );

      expect(resolved).toEqual({ values: { query: "baroque Tuscany palazzo" }, origins: { query: "slot" } });
    });

    it("skips unfilled, blank and non-scalar slots, trims each value, and reads numbers, booleans and a picked card", () => {
      const resolved = resolveSkillArguments(
        { query: { kind: "variableRefs", refs: ["style", "region", "rooms", "garden", "notes", "listing", "missing"] } },
        {
          style: "  baroque  ",
          region: "   ",
          rooms: 4,
          garden: true,
          notes: ["not", "a", "scalar"],
          listing: { key: "villa-7", title: "Villa Sette" },
        },
      );

      expect(resolved.values).toEqual({ query: "baroque 4 true Villa Sette" });
    });

    it("omits the argument when every slot is empty, so the skill keeps its own default", () => {
      const resolved = resolveSkillArguments(
        { query },
        { style: "", region: undefined },
      );

      expect(resolved).toEqual({ values: {}, origins: {} });
    });
  });

  it("resolves no bindings to empty values and origins", () => {
    expect(resolveSkillArguments(undefined, { message: "hello" })).toEqual({ values: {}, origins: {} });
  });
});

describe("resolveUntypedSkillArguments", () => {
  it("passes every routine variable through as a slot", () => {
    expect(resolveUntypedSkillArguments({ email: "sam@example.com", note: "<i>hi</i>" })).toEqual({
      values: { email: "sam@example.com", note: "<i>hi</i>" },
      origins: { email: "slot", note: "slot" },
    });
  });

  it("passes a picked card as its title, and an approval decision as it is (#1763)", () => {
    const decision = { id: "approve" };
    expect(resolveUntypedSkillArguments({
      chosen_home: { key: "/results/1", title: "Villa Rosa", link: "https://homes.example/villa-rosa", fields: { id: "h-2" } },
      decision,
    }).values).toEqual({ chosen_home: "Villa Rosa", decision });
  });

  it("masks a sensitive slot, since no binding named it", () => {
    expect(resolveUntypedSkillArguments({ email: "sam@example.com", injury: "torn ligament" }, ["injury"])).toEqual({
      values: { email: "sam@example.com", injury: "[redacted]" },
      origins: { email: "slot", injury: "slot" },
    });
  });
});

describe("resolveSkillArguments with a sensitive slot", () => {
  it("passes the value a binding names, because the author bound that slot to the input", () => {
    expect(resolveSkillArguments(
      { details: { kind: "variableRef", ref: "injury" } },
      { injury: "torn ligament" },
    ).values).toEqual({ details: "torn ligament" });
  });
});
