import { describe, expect, it } from "vitest";

import { assertCandidateSnapshotIsRunnable, parseAgentRevisionSnapshot } from "../../../src/modules/agents/public.js";
import type { RoutineDefinition } from "../../../src/modules/routines/domain.js";
import { toSafeRoutineValidationDiagnostic, validateRoutineDefinition } from "../../../src/modules/routines/validator.js";

// A booking request: one step collects the stay, and a slot-filled rule hands it to the front desk.
const bookingWith = (guardText: string | null): RoutineDefinition => ({
  id: "def_booking",
  agentId: "agent_1",
  lineageId: "lineage_1",
  name: "booking-request",
  version: 1,
  enabled: true,
  activation: { triggerDescription: "The visitor wants to book a room.", gateRef: null, priority: 0, reentryMode: "once_per_conversation" },
  slots: [
    { stableSlotId: "arrival", key: "arrival", type: "date", required: true, description: "Arrival date", ordinal: 0 },
    { stableSlotId: "guest_email", key: "guest_email", type: "email", required: true, description: "Email", ordinal: 1 },
  ],
  steps: [
    { stableStepId: "collect", kind: "chat", instruction: "Ask for {{slot.arrival}} and {{slot.guest_email}}.", toolRef: null, ordinal: 0, metadata: {} },
  ],
  transitions: [
    { fromStep: "collect", toRef: "front_desk", guardKind: "slot_filled", guardText, ordinal: 0 },
  ],
  terminals: [
    { stableStepId: "front_desk", kind: "handoff", instruction: "Say the front desk confirms by email.", operatorNotice: { subject: null, intro: null, replyToSlot: "guest_email" }, ordinal: 0 },
  ],
  createdAt: new Date("2026-12-18T00:00:00.000Z"),
  updatedAt: new Date("2026-12-18T00:00:00.000Z"),
});

// The same routine with the guard on a step that collects no required field.
const optionalOnly = (guardText: string | null): RoutineDefinition => {
  const booking = bookingWith(guardText);
  return {
    ...booking,
    slots: [...booking.slots, { stableSlotId: "note", key: "note", type: "text", required: false, description: "Anything else", ordinal: 2 }],
    steps: [
      ...booking.steps,
      { stableStepId: "extras", kind: "chat", instruction: "Ask if there is anything else: {{slot.note}}.", toolRef: null, ordinal: 1, metadata: {} },
    ],
    transitions: [
      { fromStep: "collect", toRef: "extras", guardKind: "default", guardText: null, ordinal: 0 },
      { fromStep: "extras", toRef: "front_desk", guardKind: "slot_filled", guardText, ordinal: 1 },
    ],
  };
};

// The same routine with the stay asked for in prose: the rule names the fields, but no step's
// instruction references them, so no step collects them.
const collectedByNoStep = (guardText: string | null): RoutineDefinition => {
  const booking = bookingWith(guardText);
  return {
    ...booking,
    steps: [{ ...booking.steps[0], instruction: "Ask for the arrival date and an email address." }],
  };
};

// The same routine with the stay asked for over two steps, the rule on the second.
const collectedOverTwoSteps = (guardText: string | null): RoutineDefinition => {
  const booking = bookingWith(guardText);
  return {
    ...booking,
    steps: [
      { stableStepId: "ask_arrival", kind: "chat", instruction: "Ask for {{slot.arrival}}.", toolRef: null, ordinal: 0, metadata: {} },
      { stableStepId: "collect", kind: "chat", instruction: "Ask for {{slot.guest_email}}.", toolRef: null, ordinal: 1, metadata: {} },
    ],
    transitions: [
      { fromStep: "ask_arrival", toRef: "collect", guardKind: "default", guardText: null, ordinal: 0 },
      { fromStep: "collect", toRef: "front_desk", guardKind: "slot_filled", guardText, ordinal: 1 },
    ],
  };
};

const notCollected = {
  code: "slot_filled_guard_slot_not_collected",
  location: "transition:collect->front_desk",
  message: 'slot-filled guard waits for a slot no step collects: the guard from "collect" waits for "arrival", "guest_email", which no step asks for, so it never passes. Reference each one as {{slot.key}} in the instruction of the chat step that asks for it.',
};

const waitsForNothing = {
  code: "slot_filled_guard_waits_for_nothing",
  location: "transition:extras->front_desk",
  message: 'slot-filled guard waits for nothing: the guard from "extras" names no slot and its step collects no required slot, so it never passes. Name the slots it waits for as {{slot.key}} references in its guard text.',
};

describe("validateRoutineDefinition slot-filled guards", () => {
  // A guard that names no slot means every required slot its step collects.
  it.each([null, "", "when the visitor gave every detail"])("accepts a guard text %j that names no slot on a step that collects required ones", (guardText) => {
    expect(validateRoutineDefinition(bookingWith(guardText))).toEqual({ ok: true, diagnostics: [] });
  });

  it("accepts a slot-filled rule that names the slots it waits for", () => {
    expect(validateRoutineDefinition(bookingWith("{{slot.arrival}} {{slot.guest_email}}"))).toEqual({ ok: true, diagnostics: [] });
    expect(validateRoutineDefinition(optionalOnly("{{slot.note}}"))).toEqual({ ok: true, diagnostics: [] });
  });

  it.each([null, ""])("refuses a guard text %j that names no slot on a step that collects no required one: it never passes", (guardText) => {
    const result = validateRoutineDefinition(optionalOnly(guardText));

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual([waitsForNothing]);
  });

  it("tells an operator what to fix in a message safe to show", () => {
    expect(toSafeRoutineValidationDiagnostic(waitsForNothing).message)
      .toBe("This slot-filled rule waits for fields, but its step collects no required field, so it never passes. Pick the fields it waits for.");
  });

  it("accepts a slot-filled rule that waits for a slot an earlier step collects", () => {
    expect(validateRoutineDefinition(collectedOverTwoSteps("{{slot.arrival}} {{slot.guest_email}}"))).toEqual({ ok: true, diagnostics: [] });
    expect(validateRoutineDefinition(collectedOverTwoSteps(null))).toEqual({ ok: true, diagnostics: [] });
  });

  it("refuses a slot-filled rule that waits for slots no step collects: it never passes", () => {
    const result = validateRoutineDefinition(collectedByNoStep("{{slot.arrival}} {{slot.guest_email}}"));

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual([notCollected]);
  });

  it("tells an operator what to fix in a rule waiting for a field no step asks for", () => {
    expect(toSafeRoutineValidationDiagnostic(notCollected).message)
      .toBe("This slot-filled rule waits for a field that no step asks for, so it never passes. Ask for the field in a step, or take it out of the rule.");
  });

  // A revision published before the rule may hold one; it compiles to a guard that never passes, as it always has.
  it("accepts one on the compile path, so a published revision holding it keeps compiling", () => {
    expect(validateRoutineDefinition(optionalOnly(null), { acceptDeadSlotFilledGuards: true })).toEqual({ ok: true, diagnostics: [] });
    expect(validateRoutineDefinition(collectedByNoStep("{{slot.arrival}} {{slot.guest_email}}"), { acceptDeadSlotFilledGuards: true })).toEqual({ ok: true, diagnostics: [] });
  });
});

describe("the release gate and slot-filled guards", () => {
  const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const releasing = (routine: RoutineDefinition) => () => assertCandidateSnapshotIsRunnable(parseAgentRevisionSnapshot({
    customInstruction: "Answer guests warmly.",
    directives: [],
    routines: [{ ...routine, id: "11111111-1111-4111-8111-111111111111", agentId, lineageId: "22222222-2222-4222-8222-222222222222" }],
    contextVariableEnablements: [],
  }));

  it("releases a routine whose guard names no field on a step that collects required ones", () => {
    expect(releasing(bookingWith(null))).not.toThrow();
  });

  it("refuses one whose guard waits for nothing, with the message safe to show", () => {
    expect(releasing(optionalOnly(null))).toThrow(expect.objectContaining({
      details: expect.objectContaining({
        diagnostics: [expect.objectContaining({
          code: "slot_filled_guard_waits_for_nothing",
          location: "transition:extras->front_desk",
          message: "This slot-filled rule waits for fields, but its step collects no required field, so it never passes. Pick the fields it waits for.",
        })],
      }),
    }));
  });

  it("refuses one waiting for slots no step collects", () => {
    expect(releasing(collectedByNoStep("{{slot.arrival}} {{slot.guest_email}}"))).toThrow(expect.objectContaining({
      details: expect.objectContaining({
        diagnostics: [expect.objectContaining({ code: "slot_filled_guard_slot_not_collected", location: "transition:collect->front_desk" })],
      }),
    }));
  });
});
