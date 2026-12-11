import type { RoutineState } from "@radioso/conversation-contract";
import { describe, expect, it } from "vitest";

import type { CapturedRoutineTransition } from "../../../src/modules/chat/services/routines/deferredRoutineStore.js";
import { routineRunWrite } from "../../../src/modules/chat/services/routines/routineRunWrite.js";

const state = (overrides: Partial<RoutineState> = {}): RoutineState => ({
  sessionId: "conversation_1",
  routineId: "booking",
  executionId: "execution_1",
  path: ["ask_date"],
  variables: { date: "2026-12-24", email: "ada@guests.example" },
  status: "active",
  ...overrides,
});

const ending = (outcome: "complete" | "handoff" | "stuck" | "consent_declined") => ({
  routineId: "booking",
  executionId: "execution_1",
  outcome,
  values: { date: "2026-12-24" },
  sensitiveSlotKeys: [],
});

describe("routine run write (#2031)", () => {
  it("opens a run a save starts, with its start source and step path", () => {
    const transition: CapturedRoutineTransition = { kind: "save", state: state(), runStartSource: "visitor_request" };

    expect(routineRunWrite(transition)).toEqual({
      conversationId: "conversation_1",
      routineId: "booking",
      executionId: "execution_1",
      path: ["ask_date"],
      startSource: "visitor_request",
    });
  });

  it("moves an open run along its path, and holds step ids, never a slot value", () => {
    const write = routineRunWrite({ kind: "save", state: state({ path: ["ask_date", "ask_email"] }) });

    expect(write).toEqual({ conversationId: "conversation_1", routineId: "booking", executionId: "execution_1", path: ["ask_date", "ask_email"] });
    expect(JSON.stringify(write)).not.toContain("ada@guests.example");
  });

  it("closes a run with the outcome of the ending the save carries", () => {
    for (const outcome of ["complete", "handoff", "stuck", "consent_declined"] as const) {
      const transition: CapturedRoutineTransition = {
        kind: "save",
        state: state({ path: ["ask_date", "end"], status: "completed" }),
        ending: ending(outcome),
      };
      expect(routineRunWrite(transition)).toMatchObject({ path: ["ask_date", "end"], outcome });
    }
  });

  it("starts and closes a run that ends on the turn that starts it", () => {
    const transition: CapturedRoutineTransition = {
      kind: "save",
      state: state({ path: ["end"], status: "completed" }),
      runStartSource: "direct_invocation",
      ending: ending("handoff"),
    };

    expect(routineRunWrite(transition)).toMatchObject({ startSource: "direct_invocation", outcome: "handoff" });
  });

  it("closes a run whose routine the turn could not name with the kind its ending recorded", () => {
    for (const outcome of ["handoff", "action", "stuck", "consent_declined"] as const) {
      const ended = state({ status: "completed", metadata: { terminalKind: outcome } });
      expect(routineRunWrite({ kind: "save", state: ended })).toMatchObject({ outcome });
    }
  });

  it("closes a run whose routine the turn could not name, and whose ending recorded no known kind, as complete", () => {
    expect(routineRunWrite({ kind: "save", state: state({ status: "completed" }) })).toMatchObject({ outcome: "complete" });
    const unknown = state({ status: "completed", metadata: { terminalKind: "teleported" } });
    expect(routineRunWrite({ kind: "save", state: unknown })).toMatchObject({ outcome: "complete" });
  });

  it("moves a suspended run without closing it", () => {
    expect(routineRunWrite({ kind: "save", state: state({ status: "suspended" }) })).not.toHaveProperty("outcome");
  });

  it("records nothing for a clear, a state without an execution id, or no transition", () => {
    expect(routineRunWrite({ kind: "clear", sessionId: "conversation_1" })).toBeNull();
    expect(routineRunWrite({ kind: "save", state: state({ executionId: undefined }), runStartSource: "visitor_request" })).toBeNull();
    expect(routineRunWrite(null)).toBeNull();
    expect(routineRunWrite(undefined)).toBeNull();
  });
});
