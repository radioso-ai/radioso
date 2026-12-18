import type { RoutineValidationCode } from "@radioso/routine-definition";

import type { RoutineDefinition } from "./domain.js";
import { uncollectedSlotFilledGuardDiagnostics } from "./slotFilledGuardValidation.js";

interface DraftingCheckDiagnostic {
  code: RoutineValidationCode;
  location: string;
  message: string;
}

/** The codes only the drafting checks report: never in a stored routine's validation. */
const draftingCheckCodes: ReadonlySet<RoutineValidationCode> = new Set(["slot_filled_guard_slot_not_collected"]);

export const isDraftingCheckDiagnostic = (diagnostic: { readonly code: RoutineValidationCode }): boolean =>
  draftingCheckCodes.has(diagnostic.code);

/**
 * The checks the routine drafter runs on a fresh draft, beyond validation. They judge whether a
 * draft does what it was asked for, which a stored routine is never held to: a draft that fails one
 * goes to the drafter's repair, and a caller may replace it.
 */
export const draftingCheckDiagnostics = (definition: RoutineDefinition): DraftingCheckDiagnostic[] => [
  ...uncollectedSlotFilledGuardDiagnostics(definition),
];
