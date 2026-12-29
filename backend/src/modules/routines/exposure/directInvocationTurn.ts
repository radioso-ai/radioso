import type {
  ConversationRoutineActivator,
  ConversationRoutineReentryGate,
  ConversationRoutineSlotCorrection,
  Routine,
  RoutineRegistration,
} from "@radioso/conversation-contract";

import type { RoutineActionResults } from "../routineActionResults.js";
import { createRoutineTurnReporter } from "../routineTurnReporter.js";
import type { RoutineTurnReporter } from "../turnReport.js";
import { createDirectInvocationActivator, type DirectInvocationOutcome } from "./directInvocationActivator.js";
import type { RoutineInvocation } from "./routineInvocationValidator.js";

// Both gates are silenced on an invocation turn: the engine consults them against
// the completed routine before the activator, and an unrelated completed routine
// could otherwise read the synthetic `toolName {json}` text through a model prompt
// and capture the turn. The direct-invocation activator alone decides.
const inertReentryGate: ConversationRoutineReentryGate = {
  decide: () => Promise.resolve({ kind: "suppress" }),
};
const inertSlotCorrection: ConversationRoutineSlotCorrection = {
  detect: () => Promise.resolve({ kind: "none", reason: "not_a_correction" }),
  confirm: () => Promise.reject(new Error("routine_slot_correction_inert_on_invocation")),
  rejectInvalid: () => Promise.reject(new Error("routine_slot_correction_inert_on_invocation")),
};

// The call's input is the start values of the run it starts, and the turn's message is only
// that call rendered as text. Read as a visitor's reply, the next-step selector took it for an
// authority claim, holding a step the input fills, and read values into it, such as a reason
// for a return the caller never gave, which carried the routine past the step that asks for
// it and into its tool step (#1563). On the turn the call starts a run, a slot holds only what
// the call's input gave it. Only this activator starts a run on a call turn (the reentry and
// slot-correction gates are inert), so the option scopes to that run; a routine already
// active when the call arrives never received its input and reads the call as a message.
const invocationRunnerOptions = { openingMessageStatesSlotValues: false } as const;

interface DirectInvocationTurnPorts {
  /** The routine the tool name resolved to among this turn's registrations; null when absent. */
  routine: Routine | null;
  activator: ConversationRoutineActivator;
  reentryGate: ConversationRoutineReentryGate;
  slotCorrection: ConversationRoutineSlotCorrection;
  /** The turn's routine runner options: the message that opens a run states no slot values. */
  runnerOptions: typeof invocationRunnerOptions;
  /** Reports the admitted state as usual and, when the activator declined, the completed routine it named. */
  reporter: RoutineTurnReporter;
}

/**
 * The routine ports a turn provider hands the engine when a tool call names the
 * routine to run. One producer for the pairing — activator, silenced gates, the
 * runner options, and a reporter that can still describe a declined completed
 * routine — so every provider (production, test app) admits an invocation the
 * same way. `onOutcome` fires once, after the activator decided, for observability.
 */
export const createDirectInvocationTurnPorts = (input: {
  registrations: readonly RoutineRegistration[];
  routines: readonly Routine[];
  invocation: RoutineInvocation;
  /** What the turn's tool steps are collected into, for the reporter; absent when the caller collects none. */
  actionResults?: Pick<RoutineActionResults, "collected">;
  onOutcome?: (outcome: DirectInvocationOutcome) => void;
}): DirectInvocationTurnPorts => {
  const directActivator = createDirectInvocationActivator(input.registrations, input.invocation);
  return {
    routine: directActivator.routine,
    activator: {
      activate: async (activationInput) => {
        const activation = await directActivator.activate(activationInput);
        const outcome = directActivator.outcome();
        if (outcome) {
          input.onOutcome?.(outcome);
        }
        return activation;
      },
    },
    reentryGate: inertReentryGate,
    slotCorrection: inertSlotCorrection,
    runnerOptions: invocationRunnerOptions,
    reporter: createRoutineTurnReporter(input.routines, {
      invocation: { toolName: input.invocation.toolName, outcome: () => directActivator.outcome() },
      actionResults: input.actionResults,
    }),
  };
};
