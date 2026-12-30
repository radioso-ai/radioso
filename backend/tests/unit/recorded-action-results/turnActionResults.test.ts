import { describe, expect, it, vi } from "vitest";

import { actionResultsForTurn, withActionResults } from "../../../src/modules/chat/services/actionResults/turnActionResults.js";
import type { ChatRoutineTurnReporter } from "../../../src/modules/chat/contracts/routineTurnState.js";
import type { RecordedActionResult } from "../../../src/shared/domain/recordedActionResult.js";

const result = (value: string, skillName = "request_room"): RecordedActionResult => ({ skillName, output: "reference", value });

const reporter = (results: RecordedActionResult[], sensitiveHeld: string[] = []): ChatRoutineTurnReporter => ({
  describe: () => null,
  describeDeclined: () => null,
  describeInvocation: () => null,
  describeRoutineName: () => null,
  sensitiveSlotKeysHeld: () => sensitiveHeld,
  sensitiveSlotKeysAwaited: () => [],
  actionResults: () => results,
});

const saved = { kind: "save" as const, state: { sessionId: "c", routineId: "r", path: [], variables: {}, status: "active" as const } };

describe("what a finished turn records of its action results", () => {
  it("is what the routine's steps and the bound skill returned, where the reply states it", () => {
    expect(actionResultsForTurn({
      presentation: { answer: "Sent: VLM-4821. Your ticket is TCK-9001.", actionResults: [result("TCK-9001", "open_ticket"), result("INT-7777")] },
      routineReporter: reporter([result("VLM-4821"), result("VLM-0000")]),
      routineStateTransition: saved,
    })).toEqual([result("VLM-4821"), result("TCK-9001", "open_ticket")]);
  });

  it("leaves a bound skill's results out of a turn that carries a sensitive slot, and keeps the routine's own", () => {
    expect(actionResultsForTurn({
      presentation: { answer: "Sent: VLM-4821. Account IT60X054.", actionResults: [result("IT60X054", "check_account")] },
      routineReporter: reporter([result("VLM-4821")], ["iban"]),
      routineStateTransition: saved,
    })).toEqual([result("VLM-4821")]);
  });

  it("is nothing on a turn that ran no skill", () => {
    expect(actionResultsForTurn({ presentation: { answer: "The course runs in January." } })).toEqual([]);
  });

  it("goes on the reply it was told in, and leaves a reply that told none unchanged", () => {
    const presented = { assistantMessage: { conversationId: "c", workspaceId: "w", role: "assistant" as const, content: "Sent: VLM-4821." } };
    const routineReporter = reporter([result("VLM-4821")]);

    expect(withActionResults(presented, { presentation: { answer: "Sent: VLM-4821." }, routineReporter }).assistantMessage)
      .toEqual({ ...presented.assistantMessage, actionResults: [result("VLM-4821")] });
    expect(withActionResults(presented, { presentation: { answer: "Sent." }, routineReporter: vi.mocked(routineReporter) })).toBe(presented);
  });
});
