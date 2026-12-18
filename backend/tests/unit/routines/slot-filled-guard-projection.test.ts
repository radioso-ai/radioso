import { routineDefinitionDraftInputSchema } from "@radioso/routine-definition";
import { draftFromBlockDoc, routineToBlockDoc } from "@radioso/routine-document";
import { describe, expect, it } from "vitest";

import { compileRoutineDefinition, type RoutineDefinition } from "../../../src/modules/routines/public.js";
import { projectRoutineToPortableDocument } from "../../../src/modules/routines/portableDocument.js";

/**
 * A stored booking routine whose slot-filled rule names no field: it waits for the required fields
 * its step collects. The editor and Ray's text view show those fields, and saving from the editor
 * names them without changing what the compiled rule waits for.
 */
const now = new Date("2026-12-18T00:00:00.000Z");
const none = { outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null };
const draft = {
  name: "booking-request",
  enabled: true,
  activation: { triggerDescription: "The guest wants to book a room.", gateRef: null, priority: 0, reentryMode: "once_per_conversation" },
  slots: [
    { stableSlotId: "arrival_date", key: "arrival_date", type: "date", required: true, description: "Arrival date", ordinal: 0 },
    { stableSlotId: "guest_email", key: "guest_email", type: "email", required: true, description: "Email for the confirmation", ordinal: 1 },
    { stableSlotId: "requests", key: "requests", type: "text", required: false, description: "Special requests", ordinal: 2 },
  ],
  steps: [{
    stableStepId: "collect-booking-details",
    kind: "chat",
    instruction: "Ask for {{slot.arrival_date}}, {{slot.guest_email}} and any {{slot.requests}}.",
    toolRef: null,
    actionType: null,
    ordinal: 0,
    metadata: {},
  }],
  transitions: [
    { fromStep: "collect-booking-details", toRef: "front-desk", guardKind: "slot_filled", guardText: null, ...none, ordinal: 0 },
    { fromStep: "collect-booking-details", toRef: "done", guardKind: "default", guardText: null, ...none, ordinal: 1 },
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Thank the guest.", ordinal: 0 },
    { stableStepId: "front-desk", kind: "handoff", instruction: "Say the front desk confirms by email.", ordinal: 1 },
  ],
} satisfies Omit<RoutineDefinition, "id" | "agentId" | "lineageId" | "version" | "createdAt" | "updatedAt">;
const stored: RoutineDefinition = { ...draft, id: "routine_booking", agentId: "agent_1", lineageId: "lineage_1", version: 1, createdAt: now, updatedAt: now };

const slotFilledGuardOf = (definition: RoutineDefinition) =>
  compileRoutineDefinition(definition).transitions.find((transition) => transition.guard?.kind === "slot_filled")?.guard;

describe("a slot-filled rule that names no field, outside the runtime", () => {
  it("saves from the editor with its fields named and the same compiled rule", () => {
    const projected = routineToBlockDoc(draft);
    expect(projected).toMatchObject({ ok: true });
    if (!projected.ok) return;

    const saved: RoutineDefinition = { ...stored, ...routineDefinitionDraftInputSchema.parse(draftFromBlockDoc(projected.doc)) };

    expect(saved.transitions[0]).toMatchObject({ guardKind: "slot_filled", guardText: "{{slot.arrival_date}} {{slot.guest_email}}" });
    expect(slotFilledGuardOf(saved)).toEqual({ kind: "slot_filled", slots: ["arrival_date", "guest_email"] });
    expect(slotFilledGuardOf(saved)).toEqual(slotFilledGuardOf(stored));
  });

  it("reads in Ray's text view as the fields it waits for", () => {
    const projected = projectRoutineToPortableDocument(stored);

    expect(projected).toMatchObject({ ok: true });
    if (!projected.ok) return;
    expect(projected.envelope.content).toContain("[filled @arrival_date, @guest_email]");
  });
});
