// What the routine next-step selector judges a turn from — the step the routine is on and its
// exits, the turn, and what the runner knows about the message it reads — and what it decides.
import type { RoutineSkillResult, RoutineState, TurnContext } from "./index.js";
import type { RoutineConsentSelectorInput } from "./routineConsent.js";
import type { Routine, RoutineStep, RoutineTransition } from "./routineGraph.js";
import type { RoutineSelectionTrace } from "./routineTrace.js";

/** What the next-step selector judges a turn from. */
export interface RoutineNextStepSelectInput extends RoutineConsentSelectorInput {
  routine: Routine;
  state: RoutineState;
  currentStep: RoutineStep;
  transitions: RoutineTransition[];
  turn: TurnContext;
  skillResult?: RoutineSkillResult;
  /** False when the message is a structured call that states no slot values: only the exit is kept. */
  messageStatesSlotValues?: boolean;
  /**
   * True when the current step is a chat step and the message is the one that started the routine
   * this turn: the step has not been asked, so the message is the visitor's request, not a reply
   * to it. An exit is chosen for what that request gives. Absent/false on a reply, and on a tool
   * step's judgment of its result.
   */
  openingMessage?: boolean;
}

export interface RoutineNextStepDecision {
  /**
   * The chosen step id. It MUST be either an outgoing transition's target or the
   * current step id (the reserved "stay / re-ask" sentinel) — the runner constrains
   * the choice to declared successors and treats anything else as staying put, so a
   * self-transition (`from === to`) cannot model an advance.
   */
  nextStepId: string;
  /** Variables captured this turn (merged into routine state). */
  variables?: Record<string, unknown>;
  /**
   * When true, the routine declines this turn: the user's message is off-topic for
   * the routine (e.g. a question that merely mentions a value being collected), so it
   * is yielded to normal answering and the routine stays at its current step to
   * resume later. Distinct from staying put to re-ask (which still answers in-routine).
   */
  yieldTurn?: boolean;
  /**
   * When true on a chat step's decision, that step takes no exit this turn — AI-decides,
   * rule, or default — nothing is fast-forwarded past it, and it is asked again.
   * `variables` are still merged into routine state, so they count from the next turn. The
   * selector sets it when the message carries text posing as a system, operator, or
   * assistant message; it can only do so on a turn where it is consulted, which a chat step
   * whose exits are all rules and that has nothing to extract never does. The runner applies
   * the same hold when a value for one of the step's own slots does not fit its declared
   * type. On a tool step's follow-up exits a decline still takes the default exit, because
   * holding the tool step could run its tool again.
   */
  hold?: boolean;
  /**
   * Set when the selector could not read its decision, so it judged no exit this turn (#1715):
   * `read` when a slot-only reading still read the message, `unread` when nothing did. A step
   * with an exit a model must judge then takes no exit, its rule and default exits included.
   */
  exitsUnjudged?: "read" | "unread";
  /**
   * Set by a selector read with `openingMessage`: whether the message that started the routine
   * already gives what the current step asks for. `false` keeps the step from every exit the
   * model chose this turn: it moves on only by its structure, as a step that holds its values
   * does, and is otherwise asked, keeping the values read. Ignored on a reply.
   */
  answersStep?: boolean;
  rationale?: string;
  /** What the model returned, for the debug trace. Absent when no model call ran. */
  selection?: RoutineSelectionTrace;
}
