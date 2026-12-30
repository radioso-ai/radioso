// What a routine step's reply is written from: the step and its steering, the turn, and what the
// runner reports beside them — a re-ask, a stuck hand-off, or what the run did before its ending —
// and the host's port for the replies it grounds on retrieved evidence.
import type { RoutineContextRenderer, StagedContext, SteeringRule, TurnContext } from "./index.js";
import type { PendingRenderableTurn, RenderableTurn } from "./renderableTurn.js";
import type { RoutineStep, RoutineStepReask } from "./routineGraph.js";
import type { RoutineSkillOutcomeStatus, SkillOutputContract } from "./skillOutcome.js";

/** What a routine step's reply is written from. */
export interface RoutineStepReplyInput {
  step: RoutineStep;
  steering: SteeringRule[];
  turn: TurnContext;
  reask?: RoutineStepReask;
  /**
   * True when the runner ends the routine on `step` because the visitor stayed stuck on it
   * past the re-ask limit, and a person takes the conversation over (#1384). The reply tells
   * the visitor a person continues from here; it neither asks the step's question nor
   * follows its instruction, so `steering` is empty and `reask` absent.
   */
  stuckHandoff?: boolean;
  /** {@link RoutineContextRenderer.evidence} of the context variables the step references; absent when none carries any. */
  contextEvidence?: readonly string[];
  /**
   * What the run did before the ending `step` is (#1820). The runner sets it exactly when `step`
   * is a `terminal` the run reached; a chat step's reply and a stuck hand-off carry none.
   */
  ending?: RoutineEndingRun;
  /**
   * What the tool steps this turn ran before `step` returned, in the order they ran, one per step
   * (the latest when a step ran twice), each only when its skill declares an output contract
   * (#1883). A skill without one, such as an MCP tool, is not listed: its outcome reaches an ending
   * as `ending.skillOutcomes` alone. A tool step an earlier turn ran is not listed either; its
   * values reach a later step through the variables it assigned.
   */
  skillResults?: readonly RoutineStepSkillResult[];
  /** What the run and this message hold for slots marked sensitive; absent when neither holds any. */
  sensitive?: RoutineSensitiveContent;
}

/**
 * A tool step's result as a step reply reads it (#1883): its status, and only the outputs its
 * contract declares, which the reply renders as typed, described lines, never as raw JSON.
 */
export interface RoutineStepSkillResult {
  skillName: string;
  status: RoutineSkillOutcomeStatus;
  /** The outputs the contract declares that the skill returned; an absent one is not returned. */
  outputs: Record<string, unknown>;
  outputContract: SkillOutputContract;
}

/**
 * What a run did before its ending, as the runner recorded it (#1820). An ending's text is
 * written for the path its author meant the run to take, and the run may not have taken it: a
 * search before the ending can find nothing, and an ending can promise follow-up that nobody
 * outside the conversation is told about. Names and outcome statuses only, never a step's
 * outputs or the values the run holds.
 */
export interface RoutineEndingRun {
  /**
   * Whether the run passes its request to someone outside the conversation: the ending hands the
   * conversation to a person, notifies operators, or fires the completion export, or the run
   * emitted an action, passed an approval step, or ran a tool step that may act outside the
   * conversation. A tool step an earlier turn ran counts, since its outcome is not kept.
   */
  requestPassedOn: boolean;
  /**
   * The tool steps the run ran on the ending's turn, in order, with the status each reported:
   * `empty` from a search that found nothing, `failed` from a tool that could not run. A tool
   * step an earlier turn ran is not listed; the run's state keeps no step outcomes.
   */
  skillOutcomes: RoutineEndingSkillOutcome[];
}

export interface RoutineEndingSkillOutcome {
  skillName: string;
  status: RoutineSkillOutcomeStatus;
}

/** Renders a grounded answer for a routine step, or null when the step is not groundable. */
export interface RoutineGroundedAnswerRenderer {
  render(input: RoutineGroundedAnswerInput): Promise<RenderableTurn | null>;
  /**
   * Decides from the turn's staged context alone whether the step is groundable: null when
   * it is not, otherwise the grounded answer, generated only when asked.
   * `prepare(input)?.render()` produces what `render(input)` would. Optional.
   */
  prepare?(input: RoutineGroundedAnswerInput): PendingRenderableTurn | null;
  /**
   * Metadata the host puts on a step reply it did not ground, read from the staged context alone,
   * so it presents that reply the way it classifies the turn: an ending on a retrieval that found
   * nothing is the turn's retrieval miss (#1820). Optional; absent or undefined adds none.
   */
  stepReplyMetadata?(input: RoutineGroundedAnswerInput): Record<string, unknown> | undefined;
  /**
   * Searches the host's knowledge for a fact a chat step's reply needs and no source of the turn
   * gives. Null when nothing was searched (the search failed, or the lookup was withheld): the
   * step then gets its own reply. A search that fails resolves null; a rejection fails the turn,
   * so it is for cancellation. Optional: without it, a step reply is never asked whether it needs
   * a fact. Called at most once per reply.
   */
  lookUp?(input: RoutineStepLookupInput, lookup: RoutineStepLookup): Promise<RoutineStepLookupResult | null>;
}

/** The step as a lookup gets it: as a grounded answer does, with what the run holds for sensitive slots. */
export type RoutineStepLookupInput = RoutineGroundedAnswerInput & Pick<RoutineStepReplyInput, "sensitive">;

/** What a search for a step's fact came to; empty when it found nothing. */
export interface RoutineStepLookupResult {
  /** What was found, for the step's own reply to read when the grounded reply does not stand. */
  excerpts?: StagedContext;
  /**
   * The reply grounded on what was found. It resolves null, before any of its text, when that
   * turns out not to settle what was asked: something was found, about something else.
   */
  reply?: {
    render(): Promise<RenderableTurn | null>;
    stream?(): AsyncGenerator<string, RenderableTurn | null>;
  };
}

/** What a chat step's reply is told of sensitive slots, to keep their values out of a search. */
export interface RoutineSensitiveContent {
  /** The keys of the slots concerned. */
  slotKeys: readonly string[];
  /** The values the run holds for them, as text. */
  values: readonly string[];
  /**
   * Set when the visitor's latest message stated one or was asked for one: `kept`, the run holds
   * whatever it stated; `refused`, a value was kept out, for want of consent or because
   * it does not fit its slot, so `values` lacks it.
   */
  stated?: "kept" | "refused";
}

/**
 * Who needs the fact a lookup is for: `step`, the step instruction asks the reply to give it;
 * `visitor`, the visitor's latest message asks for it.
 */
export type RoutineStepLookupAskedBy = "step" | "visitor";

/**
 * A fact a step reply needs: the standalone search query for it, in the visitor's language. A
 * query that may carry a sensitive slot's value is not passed on: the lookup arrives `withheld`,
 * for the host to record, and it searches nothing.
 */
export type RoutineStepLookup =
  | { askedBy: RoutineStepLookupAskedBy; query: string; withheld?: false }
  | { askedBy: RoutineStepLookupAskedBy; withheld: true };

/**
 * `ending` is what the run did before an ending (#1820); with nothing retrieved, an ending is
 * not groundable, and with evidence its grounded answer is told the same facts.
 */
export type RoutineGroundedAnswerInput = Pick<RoutineStepReplyInput, "step" | "steering" | "turn" | "ending">;
