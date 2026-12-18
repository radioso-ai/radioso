import { collectedSlotsByStep, slotFilledGuardSlots, type RoutineValidationCode } from "@radioso/routine-definition";

import type { RoutineDefinition } from "./domain.js";

interface SlotFilledGuardDiagnostic {
  code: RoutineValidationCode;
  location: string;
  message: string;
}

/** What an operator-facing diagnostic says of the slot-filled guard rule every surface applies. */
export const safeSlotFilledGuardValidationMessages: Partial<Record<RoutineValidationCode, string>> = {
  slot_filled_guard_waits_for_nothing: "This slot-filled rule waits for fields, but its step collects no required field, so it never passes. Pick the fields it waits for.",
};

/** Each slot-filled guard leaving a step, with where it sits and the slots it waits for. */
const slotFilledGuards = (definition: RoutineDefinition) => {
  const stepIds = new Set(definition.steps.map((step) => step.stableStepId));
  return definition.transitions
    .filter((transition) => transition.guardKind === "slot_filled" && stepIds.has(transition.fromStep))
    .map((transition) => ({
      fromStep: transition.fromStep,
      location: `transition:${transition.fromStep}->${transition.toRef}`,
      waitsFor: slotFilledGuardSlots(definition, transition),
    }));
};

/**
 * The slot-filled guards that never pass, whatever the routine's run. A guard waits for the slots
 * it names, or for the required slots its step collects when it names none
 * (`slotFilledGuardSlots`); one that waits for no slot never passes.
 */
export const slotFilledGuardDiagnostics = (definition: RoutineDefinition): SlotFilledGuardDiagnostic[] =>
  slotFilledGuards(definition).filter((guard) => guard.waitsFor.length === 0).map((guard) => ({
    code: "slot_filled_guard_waits_for_nothing",
    location: guard.location,
    message: `slot-filled guard waits for nothing: the guard from "${guard.fromStep}" names no slot and its step collects no required slot, so it never passes. Name the slots it waits for as {{slot.key}} references in its guard text.`,
  }));

/**
 * The slot-filled guards waiting for a declared slot no step asks for and no tool step sets. That
 * judges a fresh draft only (`draftingChecks.ts`): a stored routine can have the slot filled from
 * the message that starts it or from the input of the tool call that invokes it.
 */
export const uncollectedSlotFilledGuardDiagnostics = (definition: RoutineDefinition): SlotFilledGuardDiagnostic[] => {
  const declared = new Set(definition.slots.map((slot) => slot.key));
  const filled = new Set([
    ...[...collectedSlotsByStep(definition.steps).values()].flat(),
    ...definition.steps.flatMap((step) => Object.values(step.metadata.outputAssignments ?? {})),
  ]);
  return slotFilledGuards(definition).flatMap((guard): SlotFilledGuardDiagnostic[] => {
    // An undeclared key is reported as `referenced_undeclared_slot` already.
    const notCollected = guard.waitsFor.filter((key) => declared.has(key) && !filled.has(key));
    return notCollected.length === 0 ? [] : [{
      code: "slot_filled_guard_slot_not_collected",
      location: guard.location,
      message: `slot-filled guard waits for a slot no step collects: the guard from "${guard.fromStep}" waits for ${notCollected.map((key) => `"${key}"`).join(", ")}, which no step asks for, so it never passes. Reference each one as {{slot.key}} in the instruction of the chat step that asks for it.`,
    }];
  });
};
