import type {
  AttemptRoutineInput,
  ConversationEvent,
  ConversationMessage,
  ConversationProgressPhase,
  ConversationTrace,
  ConversationTraceStage,
  ProcessTurnInput,
  ProcessTurnResult,
  ProcessTurnStreamInput,
  RenderableTurn,
  ConversationSkillInputResolution,
  AwaitingSkillInput,
  RoutineActionRequest,
  RoutineHostEffects,
  RoutineTurnDecline,
  RoutineTurnYield,
  SelectionDecision,
  TurnOutcome,
} from "@radioso/conversation-contract";

import { clarificationStage } from "./clarification.js";

export const reportProgress = (
  input: ProcessTurnInput | ProcessTurnStreamInput | AttemptRoutineInput,
  phase: ConversationProgressPhase,
): void => {
  if ("progress" in input) {
    input.progress?.report({ phase });
  }
};

const nowIso = (): string => new Date().toISOString();

export const stage = (
  input: Omit<ConversationTraceStage, "startedAt" | "completedAt">,
): ConversationTraceStage => {
  const timestamp = nowIso();
  return {
    ...input,
    startedAt: timestamp,
    completedAt: timestamp,
  };
};

export const timedStage = (
  startedAtMs: number,
  completedAtMs: number,
  input: Omit<ConversationTraceStage, "startedAt" | "completedAt">,
): ConversationTraceStage => ({
  ...input,
  startedAt: new Date(startedAtMs).toISOString(),
  completedAt: new Date(completedAtMs).toISOString(),
});

const HISTORY_TAIL_LIMIT = 12;

export const createTrace = (
  stages: ConversationTraceStage[],
  links?: ConversationTrace["links"],
): ConversationTrace => {
  const startedAt = stages[0]?.startedAt ?? nowIso();
  return {
    traceId: `conversation-turn-${startedAt}`,
    startedAt,
    completedAt: stages.at(-1)?.completedAt ?? startedAt,
    stages,
    ...(links && links.length > 0 ? { links } : {}),
  };
};

export const createInputEvent = (input: AttemptRoutineInput): ConversationEvent => ({
  id: input.inputEvent.id,
  sessionId: input.sessionId,
  kind: input.inputEvent.kind,
  role: "user",
  content: input.inputEvent.content,
  metadata: input.inputEvent.metadata,
  createdAt: nowIso(),
});

export const createResponseEvent = (sessionId: string, response: RenderableTurn): ConversationEvent => ({
  id: `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  sessionId,
  kind: "assistant.response",
  role: "assistant",
  content: response.answer,
  metadata: response.metadata,
  createdAt: nowIso(),
});

export const skillInputResolutionStage = (input: {
  skillName: string;
  resolution: ConversationSkillInputResolution;
  startedAtMs?: number;
  completedAtMs?: number;
}): ConversationTraceStage => {
  const traceInput = {
    id: `skill-input:${input.skillName}`,
    kind: "skill_input_resolution" as const,
    status: input.resolution.kind === "ready"
      ? "applied" as const
      : input.resolution.kind === "needs_input" ? "rejected" as const : "failed" as const,
    outputs: {
      skillName: input.skillName,
      fields: input.resolution.fields.map((field) => ({
        name: field.name,
        provenance: field.provenance,
        status: field.status,
        ...(field.reason ? { reason: field.reason } : {}),
      })),
      ...(input.resolution.kind === "failed" ? { failureCode: input.resolution.code } : {}),
    },
  };
  return input.startedAtMs === undefined || input.completedAtMs === undefined
    ? stage(traceInput)
    : timedStage(input.startedAtMs, input.completedAtMs, traceInput);
};

const historyReferences = (history: ConversationMessage[]): Record<string, unknown>[] =>
  history.slice(-HISTORY_TAIL_LIMIT).map((entry, index, slice) => ({
    index: history.length - slice.length + index,
    role: entry.role,
    messageId: entry.id,
    contentLength: entry.content?.length ?? 0,
    createdAt: entry.createdAt,
  }));

export const historyGatherStage = (history: ConversationMessage[]): ConversationTraceStage => stage({
  id: "gather",
  kind: "gather",
  status: "applied",
  outputs: {
    historyCount: history.length,
    history: historyReferences(history),
  },
});

/**
 * The active routine declined the turn and stays parked. Ids and slot keys only: the
 * pending step's instruction can carry captured values, so it never reaches the trace.
 */
export const routineYieldStage = (routineYield: RoutineTurnYield): ConversationTraceStage => stage({
  id: `routine_yield:${routineYield.routineId}`,
  kind: "routine_yield",
  status: "skipped",
  outputs: {
    routineId: routineYield.routineId,
    ...(routineYield.executionId ? { executionId: routineYield.executionId } : {}),
    ...(routineYield.pendingStep
      ? {
          stepId: routineYield.pendingStep.stepId,
          missingSlotKeys: routineYield.pendingStep.missingSlotKeys,
        }
      : {}),
  },
});

/**
 * Routine activation that started nothing although a ranking cleared the floor, recorded on the
 * turn it left to the answer as the routine-activation decision: `none`, its reason, and the
 * routines it held back by id, label, and confidence.
 */
export const routineDeclineStage = (decline: RoutineTurnDecline): ConversationTraceStage => clarificationStage({
  surface: "routine_activation",
  decision: decline.decisionMetadata.decision,
  consideredCandidates: decline.decisionMetadata.consideredCandidates,
  reason: decline.decisionMetadata.reason,
});

export const createProcessTurnResult = (input: {
  sessionId: string;
  events: ConversationEvent[];
  decision: SelectionDecision;
  outcomes: TurnOutcome[];
  response: RenderableTurn;
  trace: ConversationTrace;
  actions?: RoutineActionRequest[];
  handoff?: ProcessTurnResult["handoff"];
  operatorNotice?: ProcessTurnResult["operatorNotice"];
  routineExecution?: ProcessTurnResult["routineExecution"];
  routineClarificationRoutineIds?: ProcessTurnResult["routineClarificationRoutineIds"];
  hostEffects?: RoutineHostEffects;
  skillsWithExternalEffects?: string[];
  awaitingSkillInput?: AwaitingSkillInput[];
}): ProcessTurnResult => ({
  sessionId: input.sessionId,
  events: input.events,
  decision: input.decision,
  outcomes: input.outcomes,
  response: input.response,
  trace: input.trace,
  ...(input.actions && input.actions.length > 0 ? { actions: input.actions } : {}),
  ...(input.handoff ? { handoff: input.handoff } : {}),
  ...(input.operatorNotice ? { operatorNotice: input.operatorNotice } : {}),
  ...(input.routineExecution ? { routineExecution: input.routineExecution } : {}),
  ...(input.routineClarificationRoutineIds && input.routineClarificationRoutineIds.length > 0
    ? { routineClarificationRoutineIds: input.routineClarificationRoutineIds }
    : {}),
  ...(input.hostEffects ? { hostEffects: input.hostEffects } : {}),
  ...(input.skillsWithExternalEffects && input.skillsWithExternalEffects.length > 0 ? { skillsWithExternalEffects: input.skillsWithExternalEffects } : {}),
  ...(input.awaitingSkillInput && input.awaitingSkillInput.length > 0
    ? { awaitingSkillInput: input.awaitingSkillInput }
    : {}),
});
