export * from "@radioso/routine-definition";
// Resolving an authored input binding (literal / routine variable / turn context
// variable) into skill arguments is shared with every host that embeds the
// conversation engine, so it is owned by conversation-defaults and enters the
// backend through this barrel rather than per call site.
export { resolveSkillArguments, resolveUntypedSkillArguments } from "@radioso/conversation-defaults";
// What the next-step selector reports for each completion it reads; the routine telemetry
// observer is written against it.
export type { RoutineSelectorCompletionObserver } from "@radioso/conversation-defaults";
// What each ranked routine decision's rankings asked (#1927); the ranking telemetry is written against it.
export type { RoutineRankingObserver } from "@radioso/conversation-defaults";
// When a slot-collection step has nothing left to ask is the runner's rule; status
// reporting reads it here so "waiting for input" and the runner's skip never disagree.
export { collectedSlotsForStep, declaredSlotVariables, isSlotCollectionStepSatisfied, sensitiveSlotKeys } from "@radioso/conversation-engine";
// How an ended run ended, read from its path when the store kept no metadata (the Postgres one).
export { endedRunTerminalKind } from "@radioso/conversation-engine";
// What a routine pick did on a turn (#1763); the routine telemetry observer is written against it.
export type { RoutineItemPickObserver } from "@radioso/conversation-engine";
