// What a ranked-activation step reads about each candidate routine, returns for it, and reports
// when it starts none.

import type { RoutineActivationDecisionMetadata } from "./index.js";

/**
 * What the latest message asks of one ranked routine: `routine` when running the routine is how
 * the user gets what they ask for (it does what they ask to have done or finds out what they ask),
 * `information` when they ask for a fact about the routine's subject that running it would not give.
 */
export type RoutineRankingAsk = "routine" | "information";

/** One ranked routine verdict, as the ranked-activation model step produces it. */
export interface RankedRoutineMatch {
  routineId: string;
  /**
   * The ranker's verdict on what the message asks of this routine. An `information` ranking never
   * starts the routine, whatever its confidence, and another routine starts only when it clears the
   * policy margin over the strongest such ranking above the floor; an absent verdict leaves the
   * decision to confidence alone.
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

/** Why an activator started nothing although a ranking cleared the floor. */
export type RoutineActivationDeclineReason = "information_ask";

/**
 * The activator's outcome when it starts nothing although a ranking cleared the floor: every
 * routine that did was held back because the message only asked about its subject. The metadata
 * carries a `none` decision, the reason, and the considered candidates, so the turn's trace says
 * which routine the message matched and why it did not start.
 */
export interface RoutineActivationDeclined {
  kind: "decline";
  decisionMetadata: RoutineActivationDecisionMetadata & { reason: RoutineActivationDeclineReason };
}

/**
 * A decline `attemptRoutine` reported for one turn, handed to the answer that turn gets.
 * `sessionId` and `inputEventId` name the turn, as on a routine yield.
 */
export interface RoutineTurnDecline {
  sessionId: string;
  /** Absent when the turn's input event carries no id; such a decline is never honored on hand-back. */
  inputEventId?: string;
  decisionMetadata: RoutineActivationDeclined["decisionMetadata"];
}
