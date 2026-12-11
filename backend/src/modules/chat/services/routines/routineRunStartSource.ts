import type { ConversationRoutineActivator } from "@radioso/conversation-contract";

import type { RoutineRunStartSource } from "../../../../shared/domain/routineRun.js";
import { turnExecutionCapabilities, type TurnExecutionMode } from "../../../../shared/domain/turnExecutionMode.js";
import type { PendingClarificationResolution } from "../clarification/pendingClarificationResolver.js";

/** What of the turn's session says how a run it starts started. */
interface RunStartSession {
  executionMode?: TurnExecutionMode;
  routineInvocation?: unknown;
}

/** The source a run is recorded under, or none on a turn that keeps no bookkeeping (a safe-test probe). */
const recorded = (session: RunStartSession, source: RoutineRunStartSource): RoutineRunStartSource | undefined =>
  turnExecutionCapabilities(session.executionMode).turnBookkeeping === "record" ? source : undefined;

/**
 * The routine pass's activator, and the source of a run it starts (#2031): the activator of the
 * routine a pending clarification resolved to, which the visitor picked (`clarification_pick`), else
 * the routine provider's, which admits the routine a routine invocation named (`direct_invocation`)
 * or the one the visitor's message matched (`visitor_request`).
 */
export const routinePassActivation = (
  session: RunStartSession,
  resolution: PendingClarificationResolution | undefined,
  providerActivator: ConversationRoutineActivator,
): { activator: ConversationRoutineActivator; runStartSource?: RoutineRunStartSource } => {
  const [activator, source]: [ConversationRoutineActivator, RoutineRunStartSource] = resolution?.kind === "routine_activation"
    ? [resolution.activator, "clarification_pick"]
    : [providerActivator, session.routineInvocation ? "direct_invocation" : "visitor_request"];
  const runStartSource = recorded(session, source);
  return { activator, ...(runStartSource ? { runStartSource } : {}) };
};

/** The source of a run the coverage pass starts: after a no-answer. */
export const coveragePassRunStartSource = (session: RunStartSession): RoutineRunStartSource | undefined =>
  recorded(session, "no_answer");
