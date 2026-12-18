import { describe, expect, it } from "vitest";

import {
  collectSlotKeys,
  collectedSlotsByStep,
  slotFilledGuardSlots,
  slotFilledGuardText,
  slotsHoldingStep,
  type SlotCollectionStep,
} from "../src/index.js";

const step = (
  stableStepId: string,
  ordinal: number,
  instruction: string,
  kind: SlotCollectionStep["kind"] = "chat",
): SlotCollectionStep => ({ stableStepId, ordinal, instruction, kind });

describe("collectSlotKeys", () => {
  it("returns the distinct references in first-seen order", () => {
    expect(collectSlotKeys("Hi {{slot.name}}, order {{ slot.order_number }} for {{slot.name}}?"))
      .toEqual(["name", "order_number"]);
  });

  it("ignores text that is not a slot reference", () => {
    expect(collectSlotKeys("Nothing here. {{notaslot.x}} {{slot.}}")).toEqual([]);
  });
});

describe("collectedSlotsByStep", () => {
  it("gives a slot to the first chat step that references it, in ordinal order", () => {
    const collected = collectedSlotsByStep([
      step("ask_email", 1, "What is your email? {{slot.email}}"),
      step("greet", 0, "Hello {{slot.name}}"),
    ]);
    expect(collected.get("greet")).toEqual(["name"]);
    expect(collected.get("ask_email")).toEqual(["email"]);
  });

  it("treats a later reference as a use, not a re-collection", () => {
    const collected = collectedSlotsByStep([
      step("ask_name", 0, "Your name? {{slot.name}}"),
      step("sign_off", 1, "Talk soon, {{slot.name}}"),
    ]);
    expect(collected.get("ask_name")).toEqual(["name"]);
    expect(collected.has("sign_off")).toBe(false);
  });

  it("only chat steps collect — a tool step interpolating a slot does not own it", () => {
    const collected = collectedSlotsByStep([
      step("lookup", 0, "Look up {{slot.order_number}}", "tool"),
      step("ask_order", 1, "Order number? {{slot.order_number}}"),
    ]);
    expect(collected.has("lookup")).toBe(false);
    expect(collected.get("ask_order")).toEqual(["order_number"]);
  });

  it("never collects a variable a tool step's outputs set: a step that names it only reads it", () => {
    const lookup: SlotCollectionStep = {
      ...step("lookup", 1, "Look up the customer.", "tool"),
      metadata: { outputAssignments: { first_name: "first_name", city: "home_city" } },
    };
    const collected = collectedSlotsByStep([
      step("ask_number", 0, "Customer number? {{slot.customer_id}}"),
      lookup,
      step("confirm", 2, "Is {{slot.first_name}} from {{slot.home_city}} right? {{slot.confirmed}}"),
    ]);
    expect(collected.get("ask_number")).toEqual(["customer_id"]);
    expect(collected.get("confirm")).toEqual(["confirmed"]);
  });

  it("omits steps that collect nothing", () => {
    const collected = collectedSlotsByStep([step("say_hi", 0, "Hello there")]);
    expect(collected.size).toBe(0);
  });

  it("does not mutate the caller's step order", () => {
    const steps = [step("b", 1, "{{slot.two}}"), step("a", 0, "{{slot.one}}")];
    collectedSlotsByStep(steps);
    expect(steps.map((entry) => entry.stableStepId)).toEqual(["b", "a"]);
  });
});

describe("slotsHoldingStep", () => {
  const slots = [
    { key: "arrival", required: true },
    { key: "nights", required: true },
    { key: "note", required: false },
  ];

  it("is the step's required slots: an optional one never holds it", () => {
    expect(slotsHoldingStep(["arrival", "note", "nights"], slots)).toEqual(["arrival", "nights"]);
  });

  it("is every slot the step collects when it collects only optional ones", () => {
    expect(slotsHoldingStep(["note"], slots)).toEqual(["note"]);
  });

  it("is empty for a step that collects nothing", () => {
    expect(slotsHoldingStep([], slots)).toEqual([]);
  });
});

describe("slotFilledGuardSlots", () => {
  const definition = {
    slots: [
      { key: "arrival", required: true },
      { key: "guests", required: true },
      { key: "note", required: false },
    ],
    steps: [
      step("collect", 0, "Ask for {{slot.arrival}}, {{slot.guests}} and anything else: {{slot.note}}"),
      step("lookup", 1, "Check the dates.", "tool"),
    ],
  };

  it("is the slots the guard names", () => {
    expect(slotFilledGuardSlots(definition, { fromStep: "collect", guardText: "{{slot.guests}}" })).toEqual(["guests"]);
  });

  it.each([null, "", "   "])("is the required slots its step collects when the guard text %j names none", (guardText) => {
    expect(slotFilledGuardSlots(definition, { fromStep: "collect", guardText })).toEqual(["arrival", "guests"]);
  });

  it("reads the step's slots, never the guard's words", () => {
    expect(slotFilledGuardSlots(definition, { fromStep: "collect", guardText: "when the guests and arrival are given" }))
      .toEqual(["arrival", "guests"]);
  });

  it("is empty when the guard names none and its step collects nothing", () => {
    expect(slotFilledGuardSlots(definition, { fromStep: "lookup", guardText: null })).toEqual([]);
  });

  it("is empty when the guard names none and its step collects only optional slots", () => {
    const optionalOnly = { ...definition, steps: [step("collect", 0, "Anything else? {{slot.note}}")] };
    expect(slotFilledGuardSlots(optionalOnly, { fromStep: "collect", guardText: null })).toEqual([]);
  });
});

describe("slotFilledGuardText", () => {
  it("names each slot as a reference that reads back as the same slots", () => {
    const text = slotFilledGuardText(["arrival", "guests"]);
    expect(text).toBe("{{slot.arrival}} {{slot.guests}}");
    expect(collectSlotKeys(text)).toEqual(["arrival", "guests"]);
  });
});
