import { collectedSlotsByStep, slotFilledGuardSlots, type RoutineValidationCode } from "@radioso/routine-definition";

import type { RoutineDefinition } from "./domain.js";

interface SlotFilledGuardDiagnostic {
  code: RoutineValidationCode;
  location: string;
  message: string;
}

/** What an operator-facing diagnostic says of each slot-filled guard rule. */
export const safeSlotFilledGuardValidationMessages: Partial<Record<RoutineValidationCode, string>> = {
  slot_filled_guard_waits_for_nothing: "This slot-filled rule waits for fields, but its step collects no required field, so it never passes. Pick the fields it waits for.",
  slot_filled_guard_slot_not_collected: "This slot-filled rule waits for a field that no step asks for, so it never passes. Ask for the field in a step, or take it out of the rule.",
};

/**
 * The slot-filled guards that never pass. A guard waits for the slots it names, or for the required
 * slots its step collects when it names none (`slotFilledGuardSlots`). It never passes when that is
 * no slot, or when it waits for a declared slot that no step asks for and no tool step sets: the
 * runtime reads a slot only on the step that collects it, so the routine stays where it is.
 */
export const slotFilledGuardDiagnostics = (definition: RoutineDefinition): SlotFilledGuardDiagnostic[] => {
  const stepIds = new Set(definition.steps.map((step) => step.stableStepId));
  const declared = new Set(definition.slots.map((slot) => slot.key));
  const filled = new Set([
    ...[...collectedSlotsByStep(definition.steps).values()].flat(),
    ...definition.steps.flatMap((step) => Object.values(step.metadata.outputAssignments ?? {})),
  ]);
  return definition.transitions.flatMap((transition): SlotFilledGuardDiagnostic[] => {
    if (transition.guardKind !== "slot_filled" || !stepIds.has(transition.fromStep)) {
      return [];
    }
    const location = `transition:${transition.fromStep}->${transition.toRef}`;
    const waitsFor = slotFilledGuardSlots(definition, transition);
    if (waitsFor.length === 0) {
      return [{
        code: "slot_filled_guard_waits_for_nothing",
        location,
        message: `slot-filled guard waits for nothing: the guard from "${transition.fromStep}" names no slot and its step collects no required slot, so it never passes. Name the slots it waits for as {{slot.key}} references in its guard text.`,
      }];
    }
    // An undeclared key is reported as `referenced_undeclared_slot` already.
    const notCollected = waitsFor.filter((key) => declared.has(key) && !filled.has(key));
    return notCollected.length === 0 ? [] : [{
      code: "slot_filled_guard_slot_not_collected",
      location,
      message: `slot-filled guard waits for a slot no step collects: the guard from "${transition.fromStep}" waits for ${notCollected.map((key) => `"${key}"`).join(", ")}, which no step asks for, so it never passes. Reference each one as {{slot.key}} in the instruction of the chat step that asks for it.`,
    }];
  });
};
