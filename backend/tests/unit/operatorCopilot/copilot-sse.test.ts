import { describe, expect, it } from "vitest";

import {
  mapCopilotTraceEvent,
  outcomeFromTerminatedReason,
} from "../../../src/modules/operatorCopilot/public.js";

describe("operator copilot SSE trace mapping", () => {
  it("maps only safe trace data and never exposes tool inputs or outputs", () => {
    const event = mapCopilotTraceEvent(
      {
        kind: "tool_call_completed",
        stepIndex: 1,
        toolName: "conversation_transcript",
        callId: "call-1",
        output: { transcript: "private customer content" },
        resultTokens: 22,
        latencyMs: 8,
        at: 1,
      },
      new Map([["conversation_transcript", "Reading conversation transcript"]]),
    );

    expect(event).toEqual({
      event: "activity",
      data: { toolCallId: "call-1", tool: "Reading conversation transcript", stage: "completed" },
    });
    expect(JSON.stringify(event)).not.toContain("private customer content");
  });

  it("shows a call the tool refused as a failed step, though it completed", () => {
    expect(mapCopilotTraceEvent(
      { kind: "tool_call_completed", stepIndex: 0, toolName: "show_onboarding_card", callId: "call-2", output: { refused: { code: "card_not_allowed", reason: "The interview does not ask that card now." } }, resultTokens: 1, latencyMs: 1, at: 1 },
      new Map([["show_onboarding_card", "Showing a card"]]),
    )).toEqual({ event: "activity", data: { toolCallId: "call-2", tool: "Showing a card", stage: "failed" } });
  });

  it("streams no step's text, since the reply is the turn's final message, and maps budget terminations to the fixed outcome", () => {
    expect(mapCopilotTraceEvent(
      { kind: "model_message", stepIndex: 0, content: "Grounded answer", at: 1 },
      new Map(),
    )).toBeNull();
    expect(outcomeFromTerminatedReason("wall_time_exhausted")).toBe("budget_exhausted");
    expect(outcomeFromTerminatedReason("completed")).toBe("completed");
  });
});
