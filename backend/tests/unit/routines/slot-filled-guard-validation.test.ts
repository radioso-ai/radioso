import { describe, expect, it } from "vitest";

import type { RoutineDefinition } from "../../../src/modules/routines/domain.js";
import { validateRoutineDefinition } from "../../../src/modules/routines/validator.js";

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

const missingSlots = {
  code: "structured_guard_missing_parameter",
  location: "transition:collect->front_desk",
  message: 'structured guard missing parameter: slot-filled guard from "collect" must name the slots it waits for as {{slot.key}} references in its guard text.',
};

describe("validateRoutineDefinition slot-filled guards", () => {
  it.each([null, "", "when the visitor gave every detail"])("refuses a slot-filled rule whose guard text %j names no slot", (guardText) => {
    const result = validateRoutineDefinition(bookingWith(guardText));

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual([missingSlots]);
  });

  it("accepts a slot-filled rule that names the slots it waits for", () => {
    expect(validateRoutineDefinition(bookingWith("{{slot.arrival}} {{slot.guest_email}}"))).toEqual({ ok: true, diagnostics: [] });
  });

  // A revision published before the rule may hold one; the compiler reads it as waiting for its
  // step's slots, so the compile path accepts it and the revision keeps serving.
  it("accepts one on the compile path, which reads it as waiting for its step's slots", () => {
    expect(validateRoutineDefinition(bookingWith(null), { acceptUnnamedSlotFilledGuards: true })).toEqual({ ok: true, diagnostics: [] });
  });
});
