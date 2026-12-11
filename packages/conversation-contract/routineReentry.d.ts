// How a routine run starts in a conversation, and whether one that already ended starts again.
import type { RoutineState, TurnContext } from "./index.js";

/**
 * Structured decision for a completed routine whose reentry mode is `semantic` (issue #746):
 * - `suppress`: leave the completed routine suppressed (the safe default for any non-semantic
 *   routine the gate is asked about, and for an unrelated message).
 * - `resume_existing`: re-open the same instance, keeping its captured variables.
 * - `start_new`: run the routine again from scratch, discarding the prior captured variables.
 */
export type RoutineReentryDecision =
  | { kind: "suppress" }
  | { kind: "resume_existing" }
  | { kind: "start_new" };

/**
 * Host port that decides whether a completed `semantic`-reentry routine should re-activate.
 * The host owns routine resolution + the model-driven decision; it returns `suppress` (no
 * model call) for any routine that is not in semantic mode, so the gate is inert unless an
 * author opted into it.
 */
export interface ConversationRoutineReentryGate {
  decide(input: { turn: TurnContext; completedState: RoutineState }): Promise<RoutineReentryDecision>;
}

/**
 * How the engine began the run a save holds, when it began it this turn: the re-entry gate (a
 * `resume_existing` reopens the ended run under its execution id, a `start_new` runs it again under
 * a new one) or the activator (a new run). A save of the active run the turn loaded, or of an ended
 * run a correction changed, carries none. The host records runs from it (#2031).
 */
export type RoutineRunStart = "reentry_gate" | "activator";
