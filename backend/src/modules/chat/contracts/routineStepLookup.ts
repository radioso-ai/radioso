import type { RoutineStepLookup, RoutineStepLookupAskedBy } from "@radioso/conversation-contract";

/** The trace stage a routine turn records when its reply asked for a fact. */
export const ROUTINE_STEP_LOOKUP_STAGE_KIND = "routine_step_lookup";

/**
 * How a routine step's lookup ended: `found`, the reply is grounded on excerpts; `unsettled`, the
 * excerpts turned out not to answer what was asked; `empty`, the search ran and found nothing;
 * `failed`, it could not run; `withheld`, the query may have carried a sensitive value and
 * nothing was searched.
 */
export type RoutineStepLookupOutcome = "found" | "unsettled" | "empty" | "failed" | "withheld";

/** A lookup that is not withheld, so it searches. */
export type SearchingLookup = Extract<RoutineStepLookup, { query: string }>;

/** The usage scope of a lookup's search and answer: a reply can run one for each who asks. */
export const routineStepLookupUsageScope = (askedBy: RoutineStepLookupAskedBy): string => `${ROUTINE_STEP_LOOKUP_STAGE_KIND}:${askedBy}`;

/** What a turn keeps of a lookup: never the query, the excerpts, or any value. */
export interface RoutineStepLookupRecord {
  outcome: RoutineStepLookupOutcome;
  askedBy: RoutineStepLookupAskedBy;
  excerptCount: number;
  startedAt: string;
}
