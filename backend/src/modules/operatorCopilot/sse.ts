import type { AgentTraceEvent, TerminatedReason } from "../../shared/agent-runtime/index.js";
import type { CopilotEntityReference, CopilotSseEvent, CopilotTurnOutcome } from "./contracts.js";
import { copilotToolRefusalOf } from "./toolRefusal.js";

const budgetTerminationReasons = new Set<TerminatedReason>([
  "step_budget_exhausted",
  "token_budget_exhausted",
  "wall_time_exhausted",
]);

export const outcomeFromTerminatedReason = (reason: TerminatedReason): CopilotTurnOutcome => {
  if (reason === "completed") {
    return "completed";
  }
  return budgetTerminationReasons.has(reason) ? "budget_exhausted" : "failed";
};

export const mapCopilotTraceEvent = (
  trace: AgentTraceEvent,
  labels: ReadonlyMap<string, string>,
  entitiesByToolCall: ReadonlyMap<string, CopilotEntityReference> = new Map(),
): CopilotSseEvent | null => {
  // No step's text streams: a step that calls tools owes no text, and a model that writes some
  // anyway repeats it in the next step. The reply is the turn's final message, streamed once.
  switch (trace.kind) {
    case "tool_call_invoked":
      return activity(trace.callId, trace.toolName, "started", labels, entitiesByToolCall.get(trace.callId));
    case "tool_call_completed":
      // A refused call completed as a result Ray reads, but did not do what the operator sees it named for.
      return activity(trace.callId, trace.toolName, copilotToolRefusalOf(trace.output) ? "failed" : "completed", labels, entitiesByToolCall.get(trace.callId));
    case "tool_call_failed":
    case "tool_call_rejected":
      return activity(trace.callId, trace.toolName, "failed", labels, entitiesByToolCall.get(trace.callId));
    default:
      return null;
  }
};

const activity = (
  toolCallId: string,
  toolName: string,
  stage: "started" | "completed" | "failed",
  labels: ReadonlyMap<string, string>,
  entity?: CopilotEntityReference,
): CopilotSseEvent => ({
  event: "activity",
  data: { toolCallId, tool: labels.get(toolName) ?? "Operator capability", stage, ...(entity ? { entity } : {}) },
});
