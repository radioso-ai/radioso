import type { RoutineEventOutcome } from "./workspaceEventLog.js";

/**
 * How a routine run started (#2031): the routine pass matched the visitor's message
 * (`visitor_request`), the coverage pass started it after a no-answer (`no_answer`), the visitor
 * picked it from a "which of these" question (`clarification_pick`), or the caller named it
 * (`direct_invocation`).
 */
export type RoutineRunStartSource = "visitor_request" | "no_answer" | "clarification_pick" | "direct_invocation";

/**
 * How a run ended: its ending's outcome, or `abandoned` when its state went while it was still open.
 * `abandoned` is provisional: a later save of the same run reopens it or closes it with its ending.
 */
export type RoutineRunOutcome = RoutineEventOutcome | "abandoned";

/** What closed a run: its ending, the retention sweep, another run's state replacing its row, or a turn clearing the row. */
export type RoutineRunCloser = "ending" | "sweep" | "replacement" | "clear";

/** What one saved routine state records of its run: the step ids it walked, never a slot value. */
export interface RoutineRunWrite {
  conversationId: string;
  routineId: string;
  executionId: string;
  path: readonly string[];
  /** How the run started, when this save starts it or reopens it. */
  startSource?: RoutineRunStartSource;
  /** The run's outcome, when this save ends it. */
  outcome?: RoutineEventOutcome;
}

/** Runs closed together, by outcome and what closed them. */
export interface RoutineRunClose {
  outcome: RoutineRunOutcome;
  closedBy: RoutineRunCloser;
  count: number;
}

/** Told of runs closed once their closing committed; counts only, never an id or a value. */
export interface RoutineRunCloseObserver {
  closed(close: RoutineRunClose): void;
}
