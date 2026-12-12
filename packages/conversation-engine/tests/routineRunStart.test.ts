import { describe, expect, it, vi } from "vitest";

import type {
  AttemptRoutineInput,
  ConversationRoutineStore,
  RoutineReentryDecision,
  RoutineState,
} from "@radioso/conversation-contract";

import { DefaultConversationEngine } from "../src/index.js";

// How a saved run began (#2031): the engine alone knows whether the state it saves came from the
// active state it loaded, the re-entry gate, or the activator, and says so on the save.

const completed: RoutineState = {
  sessionId: "session_1",
  routineId: "booking",
  executionId: "11111111-1111-4111-8111-111111111111",
  path: ["ask_date", "done"],
  variables: { date: "2026-12-24" },
  status: "completed",
};

const active: RoutineState = {
  sessionId: "session_1",
  routineId: "booking",
  executionId: "22222222-2222-4222-8222-222222222222",
  path: ["ask_date"],
  variables: {},
  status: "active",
};

const buildInput = (input: {
  active?: RoutineState | null;
  completed?: RoutineState[];
  reentry?: RoutineReentryDecision;
  activates?: boolean;
}): { request: AttemptRoutineInput; save: ReturnType<typeof vi.fn> } => {
  const save = vi.fn<ConversationRoutineStore["save"]>(async () => {});
  const request: AttemptRoutineInput = {
    agent: { id: "agent_1", name: "Assistant" },
    sessionId: "session_1",
    inputEvent: { id: "input_1", kind: "message", content: "I'd like to book" },
    stores: { loadHistory: vi.fn(async () => []), appendEvent: vi.fn(async () => {}) },
    routineStore: {
      loadActive: vi.fn(async () => input.active ?? null),
      loadCompleted: vi.fn(async () => input.completed ?? []),
      save,
      clear: vi.fn(async () => {}),
    },
    routineRunner: {
      resume: vi.fn(async ({ state }: { state: RoutineState }) => ({
        response: { answer: "Which date?" },
        nextState: { ...state, path: [...state.path, "ask_date"] },
      })),
    },
    ...(input.reentry ? { routineReentryGate: { decide: vi.fn(async () => input.reentry!) } } : {}),
    ...(input.activates ? { routineActivator: { activate: vi.fn(async () => ({ kind: "activate" as const, routineId: "booking" })) } } : {}),
  };
  return { request, save };
};

describe("routine run start reported on the save", () => {
  it("says an activator started the run it saves", async () => {
    const { request, save } = buildInput({ activates: true });

    await new DefaultConversationEngine().attemptRoutine(request);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]?.[1]).toBe("activator");
  });

  it("says the re-entry gate started a run it reopens", async () => {
    const { request, save } = buildInput({ completed: [completed], reentry: { kind: "resume_existing" } });

    await new DefaultConversationEngine().attemptRoutine(request);

    expect(save.mock.calls[0]?.[0]).toMatchObject({ executionId: completed.executionId, status: "active" });
    expect(save.mock.calls[0]?.[1]).toBe("reentry_gate");
  });

  it("says the re-entry gate started a run it starts again", async () => {
    const { request, save } = buildInput({ completed: [completed], reentry: { kind: "start_new" } });

    await new DefaultConversationEngine().attemptRoutine(request);

    expect(save.mock.calls[0]?.[0].executionId).not.toBe(completed.executionId);
    expect(save.mock.calls[0]?.[1]).toBe("reentry_gate");
  });

  it("says nothing of a start when it resumes the active run", async () => {
    const { request, save } = buildInput({ active, activates: true });

    await new DefaultConversationEngine().attemptRoutine(request);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]?.[1]).toBeUndefined();
  });
});
