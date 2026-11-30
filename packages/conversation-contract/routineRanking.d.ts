// What a ranked-activation step reads about each candidate routine and returns for it.

/**
 * What the latest message asks of one ranked routine: `routine` when it asks for what the
 * routine does (to have it done or started), `information` when it only asks to learn something
 * about the routine's subject and asks for nothing the routine does.
 */
export type RoutineRankingAsk = "routine" | "information";

/** One ranked routine verdict, as the ranked-activation model step produces it. */
export interface RankedRoutineMatch {
  routineId: string;
  /**
   * The ranker's verdict on what the message asks of this routine. A ranking whose message only
   * asks for `information` never starts the routine, whatever its confidence; an absent verdict
   * leaves the decision to confidence alone.
   */
  asks?: RoutineRankingAsk;
  confidence: number;
  variables?: Record<string, unknown>;
}

/** One prepared candidate as a planner reads it: title, trigger, priority, and a "- key (type): description" line per slot activation may fill. */
export interface RoutineCandidateSummary {
  routineId: string;
  title: string;
  triggerSummary: string;
  priority: number;
  slotLines: readonly string[];
}
