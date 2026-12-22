import { parseTestTurnCoverage, type TestTurnFacts, type TestTurnRoutineState } from "../../../shared/domain/testTurnFacts.js";
import type { TurnDeclineReason } from "../../../shared/domain/turnDeclineReason.js";
import type { ChatCitation } from "../contracts/answerTypes.js";
import { declineReasonOfSkillOutcome } from "./assistantTurnOutcomeTypes.js";
import type { ChatTurnAssemblyRoutineResult } from "./chatTurnAssembly.js";
import type { GroundingSummary } from "./groundingAssertions.js";
import type { CapturedRoutineTransition } from "./routines/deferredRoutineStore.js";
import type { TurnTraceEnvelope } from "./turnTraceEnvelope.js";

/**
 * What a replayed turn reports for its facts, beyond its answer: the routine position it saved or
 * cleared, and why it declined when its grounding summary does not say. Server-only.
 */
export interface ReplayTurnReport {
  routineStateTransition?: CapturedRoutineTransition | null;
  declineReason?: TurnDeclineReason;
}

/** A presented answer's part of the report: the decline its skill outcome stands for, none for an answer. */
export const replayTurnReport = (
  presentation: { skillName: string; skillOutcome: string },
  routineStateTransition: CapturedRoutineTransition | null | undefined,
): ReplayTurnReport => {
  const declineReason = declineReasonOfSkillOutcome({ skillName: presentation.skillName, outcome: presentation.skillOutcome });
  return { ...(routineStateTransition ? { routineStateTransition } : {}), ...(declineReason ? { declineReason } : {}) };
};

/** What a replayed turn reports about how it went; every part is optional, since a turn reports only what it ran. */
type TestTurnReplaySource = ReplayTurnReport & {
  citations?: readonly ChatCitation[];
  groundingSummary?: GroundingSummary;
  turnTrace?: TurnTraceEnvelope;
  handoff?: ChatTurnAssemblyRoutineResult["handoff"];
};

/**
 * The coverage verdict of the turn's first assessed `answer_coverage_head` stage. A second report
 * in one turn leaves a stage with no availability, and a verdict that could not be assessed holds
 * no coverage: both are skipped.
 */
const coverageOf = (turnTrace: TestTurnReplaySource["turnTrace"]): TestTurnFacts["coverage"] => {
  for (const stage of turnTrace?.spine.stages ?? []) {
    if (stage.kind === "answer_coverage_head" && stage.outputs?.availability === "assessed") {
      return parseTestTurnCoverage(stage.outputs);
    }
  }
  return null;
};

const routineOf = (replayed: TestTurnReplaySource): TestTurnRoutineState => {
  if (replayed.handoff) return "handed_off";
  const transition = replayed.routineStateTransition;
  if (transition?.kind !== "save") return "none";
  return transition.state.status === "completed" ? "completed" : "collecting";
};

/**
 * The typed facts of a replayed turn: its coverage verdict, how well its evidence supported it,
 * why it declined, what became of its routine, and how many sources it cites. They come from what
 * the pipeline already produced and carry no text, so a caller reads them without parsing a reply.
 */
export const testTurnFactsOfReplay = (replayed: TestTurnReplaySource): TestTurnFacts => ({
  coverage: coverageOf(replayed.turnTrace),
  grounding: replayed.groundingSummary?.verdict ?? null,
  declineReason: replayed.groundingSummary?.declineReason ?? replayed.declineReason ?? null,
  routine: routineOf(replayed),
  citationCount: replayed.citations?.length ?? 0,
});
