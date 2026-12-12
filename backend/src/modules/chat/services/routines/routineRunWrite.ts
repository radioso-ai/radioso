import type { RoutineState } from "@radioso/conversation-contract";

import type { RoutineRunWrite } from "../../../../shared/domain/routineRun.js";
import { ROUTINE_EVENT_OUTCOMES, type RoutineEventOutcome } from "../../../../shared/domain/workspaceEventLog.js";
import type { CapturedRoutineTransition } from "./deferredRoutineStore.js";

/** The kind an ended state's ending recorded in `metadata`, for a run whose routine the turn could not name. */
const recordedOutcome = (state: RoutineState): RoutineEventOutcome =>
  ROUTINE_EVENT_OUTCOMES.find((outcome) => outcome === state.metadata?.terminalKind) ?? "complete";

/**
 * What a turn's captured routine-state transition records of its run (#2031): its step path, how
 * it started when the save starts it, and its outcome when the save ends it, taken from the ending
 * the save carries, or, for a run whose routine the turn could not name, from the kind its ending
 * recorded in the state's `metadata` (`complete` when it recorded none). Nothing for a clear or a
 * state without an execution id.
 */
export const routineRunWrite = (transition: CapturedRoutineTransition | null | undefined): RoutineRunWrite | null => {
  if (transition?.kind !== "save") {
    return null;
  }
  const { state, runStartSource, ending } = transition;
  const { executionId } = state;
  if (!executionId) {
    return null;
  }
  return {
    conversationId: state.sessionId,
    routineId: state.routineId,
    executionId,
    path: state.path,
    ...(runStartSource ? { startSource: runStartSource } : {}),
    ...(state.status === "completed" ? { outcome: ending?.outcome ?? recordedOutcome(state) } : {}),
  };
};
