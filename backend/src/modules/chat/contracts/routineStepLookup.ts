import type { RoutineStepLookupAskedBy } from "@radioso/conversation-contract";

/** The trace stage a routine turn records when its reply asked for a fact. */
export const ROUTINE_STEP_LOOKUP_STAGE_KIND = "routine_step_lookup";

/**
 * How a routine step's lookup ended: `found`, the reply is grounded on excerpts; `unsettled`, the
 * excerpts turned out not to answer what was asked; `empty`, the search ran and found nothing;
 * `failed`, it could not run; `withheld`, the query may have carried a sensitive value and
 * nothing was searched.
 */
export type RoutineStepLookupOutcome = "found" | "unsettled" | "empty" | "failed" | "withheld";

/** What a turn keeps of its lookup: never the query, the excerpts, or any value. */
export interface RoutineStepLookupRecord {
  outcome: RoutineStepLookupOutcome;
  askedBy: RoutineStepLookupAskedBy;
  excerptCount: number;
  startedAt: string;
}
