import type { RoutineNextStepDecision, RoutineNextStepSelectInput } from "@radioso/conversation-contract";

/**
 * The selector's input for one read of this turn's message. On the activation turn no chat step
 * has been asked, so a read judging one is told the message is the request that started the
 * routine. A tool step's read judges the tool's result and is left as it is.
 */
export const openingRead = <T extends RoutineNextStepSelectInput>(selectInput: T, activationTurn: boolean | undefined): T =>
  activationTurn && selectInput.currentStep.kind === "chat" ? { ...selectInput, openingMessage: true } : selectInput;

/**
 * A step the opening message does not answer takes no exit the model chose: the step stays, so it
 * moves on only by its structure or is asked, with the values read kept. A model that reports the
 * step unanswered can still pick one of its exits (a request for a person read as cancelling the
 * contact request), so the hold lives here rather than in the prompt.
 */
export const unansweredStepStays = (read: RoutineNextStepSelectInput, decision: RoutineNextStepDecision): RoutineNextStepDecision =>
  read.openingMessage && decision.answersStep === false ? { ...decision, nextStepId: read.currentStep.id } : decision;
