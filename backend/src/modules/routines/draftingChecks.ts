import type { RoutineValidationCode } from "@radioso/routine-definition";

import type { RoutineDefinition } from "./domain.js";
import { reachableNodeIds } from "./routineReachability.js";
import { uncollectedSlotFilledGuardDiagnostics } from "./slotFilledGuardValidation.js";

/**
 * The checks the routine drafter runs on a fresh draft, beyond validation. They judge whether a
 * draft does what it was asked for, which a stored routine is never held to: a draft that fails one
 * goes to the drafter's repair, and a caller may replace it.
 */
export interface RoutineDraftingChecks {
  /** The draft must end by handing off to a person: its caller's procedure says when one is needed. */
  readonly requiresHandOff: boolean;
}

interface DraftingCheckDiagnostic {
  code: RoutineValidationCode;
  location: string;
  message: string;
}

/** The codes only the drafting checks report: never in a stored routine's validation. */
const draftingCheckCodes: ReadonlySet<RoutineValidationCode> = new Set([
  "slot_filled_guard_slot_not_collected",
  "missing_required_hand_off",
]);

export const isDraftingCheckDiagnostic = (diagnostic: { readonly code: RoutineValidationCode }): boolean =>
  draftingCheckCodes.has(diagnostic.code);

/** A hand-off is a `handoff` terminal: the ending that passes the conversation to the team and notifies them. */
const missingHandOffDiagnostics = (definition: RoutineDefinition): DraftingCheckDiagnostic[] => {
  const reachable = reachableNodeIds(definition);
  const handsOff = definition.terminals.some((terminal) => terminal.kind === "handoff" && reachable.has(terminal.stableStepId));
  return handsOff ? [] : [{
    code: "missing_required_hand_off",
    location: `routine:${definition.name}`,
    message: `missing required hand-off: routine "${definition.name}" must end by handing off to a person, but no ending it reaches is a hand-off. End the path that finishes the procedure at a "handoff" terminal.`,
  }];
};

export const draftingCheckDiagnostics = (definition: RoutineDefinition, checks: RoutineDraftingChecks): DraftingCheckDiagnostic[] => [
  ...uncollectedSlotFilledGuardDiagnostics(definition),
  ...(checks.requiresHandOff ? missingHandOffDiagnostics(definition) : []),
];
