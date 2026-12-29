import type { ConversationTrace } from "@radioso/conversation-contract";

import type { MessageCreateInput } from "../../../../shared/domain/messageRecord.js";
import { statedActionResults, type RecordedActionResult } from "../../../../shared/domain/recordedActionResult.js";
import type { ChatRoutineTurnReporter } from "../../contracts/routineTurnState.js";
import type { ChatPresentedAnswer } from "../chatAnswerPresenter.js";
import type { CapturedRoutineTransition } from "../routines/deferredRoutineStore.js";
import { sensitiveSlotKeysForTurn } from "../routines/sensitiveTurnMarker.js";

/** The parts of a finished turn its recorded action results are read from. */
interface ActionResultTurn {
  presentation: Pick<ChatPresentedAnswer, "answer" | "actionResults">;
  routineReporter?: ChatRoutineTurnReporter;
  routineStateTransition?: CapturedRoutineTransition | null;
  engineTrace?: ConversationTrace;
}

/**
 * What the turn's reply told the visitor of its skills' results (#2045): the values its routine
 * steps returned, then those of the bound skill it answers for, each only when the reply states it.
 * The routine leaves its sensitive slots' values out itself. A bound skill knows no slots, so on a
 * turn that carries one, whose value its input may have held, its results are not recorded.
 */
export const actionResultsForTurn = (turn: ActionResultTurn): RecordedActionResult[] => {
  const ofRoutine = turn.routineReporter?.actionResults() ?? [];
  const ofSkill = sensitiveSlotKeysForTurn(turn).length === 0 ? turn.presentation.actionResults ?? [] : [];
  return statedActionResults([...ofRoutine, ...ofSkill], turn.presentation.answer);
};

/** The turn's presentation with its reply keeping those results; unchanged when it tells none. */
export const withActionResults = <TPresentation extends { assistantMessage: MessageCreateInput }>(
  presented: TPresentation,
  turn: ActionResultTurn,
): TPresentation => {
  const actionResults = actionResultsForTurn(turn);
  return actionResults.length === 0
    ? presented
    : { ...presented, assistantMessage: { ...presented.assistantMessage, actionResults } };
};
