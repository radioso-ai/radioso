import { describe, expect, it } from "vitest";

import type { RoutineDefinition } from "../../../src/modules/routines/domain.js";
import { validateRoutineDefinition } from "../../../src/modules/routines/validator.js";

// A booking request that collects the stay and ends at `ending`: the front desk's hand-off, or a
// completion that tells nobody.
const bookingEndingAt = (ending: "front_desk" | "confirmed"): RoutineDefinition => ({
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
    { fromStep: "collect", toRef: ending, guardKind: "default", guardText: null, ordinal: 0 },
  ],
  terminals: [
    { stableStepId: "confirmed", kind: "complete", instruction: "Say the booking request is noted.", ordinal: 0 },
    { stableStepId: "front_desk", kind: "handoff", instruction: "Say the front desk confirms by email.", operatorNotice: { subject: null, intro: null, replyToSlot: "guest_email" }, ordinal: 1 },
  ],
  createdAt: new Date("2026-12-18T00:00:00.000Z"),
  updatedAt: new Date("2026-12-18T00:00:00.000Z"),
});

const handOffRequired = { draftingChecks: { requiresHandOff: true } };

describe("the drafting check for a routine that must hand off", () => {
  it("reports a draft whose path ends at a completion instead of a hand-off", () => {
    expect(validateRoutineDefinition(bookingEndingAt("confirmed"), handOffRequired)).toEqual({
      ok: false,
      diagnostics: [{
        code: "missing_required_hand_off",
        location: "routine:booking-request",
        message: 'missing required hand-off: routine "booking-request" must end by handing off to a person, but no ending it reaches is a hand-off. End the path that finishes the procedure at a "handoff" terminal.',
      }],
    });
  });

  it("accepts a draft that reaches a hand-off", () => {
    expect(validateRoutineDefinition(bookingEndingAt("front_desk"), handOffRequired)).toEqual({ ok: true, diagnostics: [] });
  });

  // Which branch carries the procedure out is the meaning of its guard, which the check can't read:
  // the escalation leaves the same step as the path that completes. So any reachable hand-off passes.
  it("accepts a draft whose only hand-off is a conditional escalation beside a path that completes", () => {
    const escalatesOnRequest: RoutineDefinition = {
      ...bookingEndingAt("confirmed"),
      transitions: [
        { fromStep: "collect", toRef: "front_desk", guardKind: "llm", guardText: "The visitor asks for a person.", ordinal: 0 },
        { fromStep: "collect", toRef: "confirmed", guardKind: "default", guardText: null, ordinal: 1 },
      ],
    };

    expect(validateRoutineDefinition(escalatesOnRequest, handOffRequired)).toEqual({ ok: true, diagnostics: [] });
  });

  it("leaves a draft alone when nothing requires a hand-off", () => {
    expect(validateRoutineDefinition(bookingEndingAt("confirmed"), { draftingChecks: { requiresHandOff: false } })).toEqual({ ok: true, diagnostics: [] });
  });

  // A routine that completes is a routine like any other; only a draft is held to the requirement.
  it("never judges a stored routine on it", () => {
    expect(validateRoutineDefinition(bookingEndingAt("confirmed"))).toEqual({ ok: true, diagnostics: [] });
  });
});
