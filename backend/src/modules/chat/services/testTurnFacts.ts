import { parseTestTurnCoverage, type TestTurnFacts, type TestTurnRoutineState } from "../../../shared/domain/testTurnFacts.js";
import type { GroundingVerdict } from "../../../shared/domain/groundingDiagnostic.js";
import type { TurnDeclineReason } from "../../../shared/domain/turnDeclineReason.js";
import type { ChatCitation } from "../contracts/answerTypes.js";
import { declineReasonOfSkillOutcome } from "./assistantTurnOutcomeTypes.js";
import type { ChatTurnAssemblyRoutineResult } from "./chatTurnAssembly.js";
import type { GroundingSummary } from "./groundingAssertions.js";
import type { CapturedRoutineTransition } from "./routines/deferredRoutineStore.js";
import type { TurnTraceEnvelope } from "./turnTraceEnvelope.js";

/**
 * What a replayed turn reports for its facts, beyond its answer, as enums only: where its routine
 * ended up, why it declined, and how well its evidence supported it. A routine's slot values never
 * leave the replay through this report. Server-only.
 */
export interface ReplayTurnReport {
  routineEnd?: "collecting" | "completed";
  declineReason?: TurnDeclineReason;
  /** The presented answer's verdict: system-composed declines carry it here and have no grounding summary. */
  grounding?: GroundingVerdict;
}

/**
 * A presented answer's part of the report: the decline its skill outcome stands for (none for an
 * answer), its grounding verdict, and the routine position the turn saved (none when it saved no
 * routine or cleared it).
 */
export const replayTurnReport = (
  presentation: { skillName: string; skillOutcome: string; grounding?: GroundingVerdict },
  routineStateTransition: CapturedRoutineTransition | null | undefined,
): ReplayTurnReport => {
  const declineReason = declineReasonOfSkillOutcome({ skillName: presentation.skillName, outcome: presentation.skillOutcome });
  const saved = routineStateTransition?.kind === "save" ? routineStateTransition.state.status : null;
  return {
    ...(saved ? { routineEnd: saved === "completed" ? "completed" as const : "collecting" as const } : {}),
    ...(declineReason ? { declineReason } : {}),
    ...(presentation.grounding ? { grounding: presentation.grounding } : {}),
  };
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
  return replayed.routineEnd ?? "none";
};

/**
 * The typed facts of a replayed turn: its coverage verdict, how well its evidence supported it,
 * why it declined, what became of its routine, and how many sources it cites. They come from what
 * the pipeline already produced and carry no text, so a caller reads them without parsing a reply.
 */
export const testTurnFactsOfReplay = (replayed: TestTurnReplaySource): TestTurnFacts => ({
  coverage: coverageOf(replayed.turnTrace),
  grounding: replayed.grounding ?? replayed.groundingSummary?.verdict ?? null,
  declineReason: replayed.groundingSummary?.declineReason ?? replayed.declineReason ?? null,
  routine: routineOf(replayed),
  citationCount: replayed.citations?.length ?? 0,
});
