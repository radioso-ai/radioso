import { describe, expect, it, vi } from "vitest";

import { DefaultConversationEngine } from "../src/index.js";
import type {
  ConversationRoutineActivator,
  ConversationTraceStage,
  ProcessTurnInput,
  RoutineTurnDecline,
} from "@radioso/conversation-contract";

// A price question the booking routine's ranking matched, held back because the message only
// asked about the course (#1927).
const declineMetadata: RoutineTurnDecline["decisionMetadata"] = {
  consideredCandidates: [
    { id: "book-course", label: "Book a course", confidence: 0.87, payload: { routineId: "book-course" } },
  ],
  decision: { kind: "none" },
  reason: "information_ask",
};

const decliningActivator = (): ConversationRoutineActivator => ({
  activate: vi.fn(async () => ({ kind: "decline" as const, decisionMetadata: declineMetadata })),
});

const createInput = (overrides: Partial<ProcessTurnInput> = {}): ProcessTurnInput => ({
  agent: { id: "agent_1", name: "Assistant" },
  sessionId: "session_1",
  inputEvent: { id: "input_1", kind: "message", content: "How much is the mountain yoga course?" },
  skills: [{ name: "retrieval.answer", outcomeKinds: ["generic"] }],
  directives: [],
  stores: {
    loadHistory: vi.fn(async () => []),
    appendEvent: vi.fn(async () => {}),
  },
  modelGateway: { complete: vi.fn() },
  directiveMatcher: { match: vi.fn(async () => []) },
  selector: {
    select: vi.fn(async () => ({ selected: [{ skillName: "retrieval.answer" }], reason: "test" })),
  },
  dispatcher: {
    dispatch: vi.fn(async ({ skill, turn }) => ({
      kind: "generic",
      skillName: skill.name,
      outcome: { status: "completed" as const, answer: "The course costs 345 euros." },
      stagedContext: [],
      steering: turn.steering,
      trace: { traceId: "skill", startedAt: new Date(0).toISOString(), stages: [] },
    })),
  },
  composer: {
    compose: vi.fn(async ({ outcomes }) => ({ answer: outcomes[0]?.outcome.answer ?? "" })),
  },
  routineStore: {
    loadActive: vi.fn(async () => null),
    save: vi.fn(async () => {}),
    clear: vi.fn(async () => {}),
  },
  routineRunner: { resume: vi.fn() },
  ...overrides,
});

const activationStage = (stages: ConversationTraceStage[]) =>
  stages.find((entry) => entry.kind === "clarification" && entry.outputs?.surface === "routine_activation");

const expectedDeclineStage = {
  status: "skipped",
  outputs: {
    surface: "routine_activation",
    decision: "none",
    reason: "information_ask",
    candidates: [{ id: "book-course", label: "Book a course", confidence: 0.87 }],
  },
};

describe("routine activation that declines a routine the message only asked about", () => {
  it("claims nothing and tells the host which routine it held back and why", async () => {
    const declined = vi.fn();
    const input = createInput({ routineActivator: decliningActivator() });

    const result = await new DefaultConversationEngine().attemptRoutine({
      ...input,
      routineYieldSink: { yielded: vi.fn(), declined },
    });

    expect(result).toBeNull();
    expect(declined).toHaveBeenCalledExactlyOnceWith({
      sessionId: "session_1",
      inputEventId: "input_1",
      decisionMetadata: declineMetadata,
    } satisfies RoutineTurnDecline);
    expect(input.routineRunner!.resume).not.toHaveBeenCalled();
  });

  it("records the decline of its own routine attempt on the turn it then answers", async () => {
    const result = await new DefaultConversationEngine().processTurn(
      createInput({ routineActivator: decliningActivator() }),
    );

    expect(result.response.answer).toBe("The course costs 345 euros.");
    expect(activationStage(result.trace.stages)).toMatchObject(expectedDeclineStage);
  });

  it("records a decline the host already took on this turn", async () => {
    const result = await new DefaultConversationEngine().processTurn(createInput({
      routineDecline: { sessionId: "session_1", inputEventId: "input_1", decisionMetadata: declineMetadata },
    }));

    expect(activationStage(result.trace.stages)).toMatchObject(expectedDeclineStage);
  });

  it.each([
    { sessionId: "session_other" },
    { inputEventId: "input_earlier" },
    { inputEventId: undefined },
  ])("ignores a decline taken on another turn (%o)", async (mismatch) => {
    const result = await new DefaultConversationEngine().processTurn(createInput({
      routineDecline: { sessionId: "session_1", inputEventId: "input_1", decisionMetadata: declineMetadata, ...mismatch },
    }));

    expect(activationStage(result.trace.stages)).toBeUndefined();
  });
});
