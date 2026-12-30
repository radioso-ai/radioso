import type { ConversationRoutineSkillDispatcher, Routine, RoutineInputBinding, RoutineSkillResult, TurnContext } from "@radioso/conversation-contract";
import { describe, expect, it, vi } from "vitest";

import { createRoutineActionResults } from "../../../src/modules/routines/routineActionResults.js";

const routine: Routine = {
  id: "room-request",
  rootStepId: "ask",
  slots: [
    { id: "s1", key: "course", type: "text", required: true },
    { id: "s2", key: "iban", type: "text", required: false, sensitivity: "sensitive" },
    { id: "s3", key: "memberNumber", type: "number", required: false, sensitivity: "sensitive" },
  ],
  steps: [
    { id: "ask", kind: "chat" },
    { id: "send", kind: "skill", skillName: "request_room", outputAssignments: { refundAccount: "iban", reference: "course" } },
    { id: "check", kind: "skill", skillName: "check_room" },
    { id: "done", kind: "terminal", metadata: { terminalKind: "complete" } },
  ],
  transitions: [],
};

const turn: TurnContext = {
  agent: { id: "agent-1", name: "Assistant" },
  sessionId: "conversation-1",
  inputEvent: { id: "message-1", kind: "message", content: "A single room, please" },
  history: [],
  stagedContext: [],
  steering: [],
};

const dispatchThrough = async (
  result: RoutineSkillResult,
  { variables = {}, stepId = "send", skillName = "request_room", inputBindings, stagedContext = [] }: {
    variables?: Record<string, unknown>;
    stepId?: string;
    skillName?: string;
    inputBindings?: Record<string, RoutineInputBinding>;
    stagedContext?: TurnContext["stagedContext"];
  } = {},
) => {
  const results = createRoutineActionResults([routine]);
  const inner = { dispatch: vi.fn(async () => result), actsOutsideConversation: vi.fn(() => true) } satisfies ConversationRoutineSkillDispatcher;
  const dispatcher = results.collectFrom(inner);
  const input = {
    skillName,
    stepId,
    turn: { ...turn, stagedContext },
    ...(inputBindings ? { inputBindings } : {}),
    state: { sessionId: "conversation-1", routineId: routine.id, path: ["ask"], variables, status: "active" as const },
  };
  const returned = await dispatcher.dispatch(input);
  return { returned, inner, dispatcher, input, collected: results.collected() };
};

describe("what a routine's tool steps returned this turn", () => {
  it("is collected beside the dispatch, which it leaves unchanged", async () => {
    const result: RoutineSkillResult = { status: "completed", outputs: { reference: "VLM-4821" } };
    const { returned, inner, dispatcher, input, collected } = await dispatchThrough(result);

    expect(returned).toBe(result);
    expect(inner.dispatch).toHaveBeenCalledWith(input);
    expect(dispatcher.actsOutsideConversation?.("request_room")).toBe(true);
    expect(collected).toEqual([{ skillName: "request_room", output: "reference", value: "VLM-4821" }]);
  });

  it("leaves out a failed step's outputs", async () => {
    const { collected } = await dispatchThrough({ status: "failed", outputs: { reason: "timeout after 9000ms" } });
    expect(collected).toEqual([]);
  });

  it("leaves out a search of the workspace's documents, whose facts need a finding now", async () => {
    const { collected } = await dispatchThrough({
      status: "completed",
      outputs: { rewritten_query: "single room January 2028" },
      metadata: { __retrievalResult: { contexts: [] } },
    });
    expect(collected).toEqual([]);
  });

  it("leaves out an output the routine stores in a sensitive slot, under any name it comes back", async () => {
    const { collected } = await dispatchThrough({
      status: "completed",
      outputs: { reference: "VLM-4821", refundAccount: "IT60X0542811101", note: "Refund to IT60 X054 2811 101" },
    });
    expect(collected.map((result) => result.value)).toEqual(["VLM-4821"]);
  });

  it("leaves out an echo of a sensitive value the routine holds, reformatted, numeric or in part", async () => {
    const { collected } = await dispatchThrough({
      status: "completed",
      outputs: { reference: "VLM-4821", account: "it60-x054-2811-1101", member: "M-84213377", endingIn: "1101" },
    }, { variables: { iban: "IT60 X054 2811 1101", memberNumber: 84213377 }, stepId: "check", skillName: "check_room" });
    expect(collected.map((result) => result.value)).toEqual(["VLM-4821"]);
  });

  it("leaves out an output that states a sensitive value of a few letters, and keeps one that only happens to contain it", async () => {
    const { collected } = await dispatchThrough({
      status: "completed",
      outputs: { reference: "VLM-4821", desk: "HIV clinic, 2nd floor", archive: "ARCHIV-2203", seat: "Row 4, seat 12" },
    }, { variables: { iban: "HIV", memberNumber: 4 }, stepId: "check", skillName: "check_room" });
    expect(collected.map((result) => result.value)).toEqual(["VLM-4821", "ARCHIV-2203"]);
  });

  it("finds a short sensitive value in a script written without spaces", async () => {
    const { collected } = await dispatchThrough(
      { status: "completed", outputs: { reference: "VLM-4821", desk: "二楼哮喘门诊" } },
      { variables: { iban: "哮喘" }, stepId: "check", skillName: "check_room" },
    );
    expect(collected.map((result) => result.value)).toEqual(["VLM-4821"]);
  });

  it("leaves out an echo of what the visitor told the routine, which the action did not return", async () => {
    const { collected } = await dispatchThrough({
      status: "completed",
      outputs: { reference: "VLM-4821", course: "Meditation Teacher Training", startYear: 2028, guest: "dana whitfield" },
    }, {
      variables: { course: "the Meditation teacher-training, please", year: "2028", guest: { id: "g-1", title: "Dana Whitfield" } },
      stepId: "check",
    });
    expect(collected.map((result) => result.value)).toEqual(["VLM-4821"]);
  });

  it("leaves out an echo of a step's input that no slot holds: an authored value, or a context variable", async () => {
    const { collected } = await dispatchThrough({
      status: "completed",
      outputs: { reference: "VLM-4821", desk: "Front desk", membership: "Friends of the Centre" },
    }, {
      inputBindings: {
        desk: { kind: "literal", value: "Front desk" },
        membership: { kind: "contextVariableRef", contextVariable: "membership" },
      },
      stagedContext: [{ kind: "context_variable", id: "membership", source: "host", data: { kind: "variable", name: "membership", value: "Friends of the Centre" } }],
    });
    expect(collected.map((result) => result.value)).toEqual(["VLM-4821"]);
  });

  it("keeps the value the step itself puts in a slot", async () => {
    const { collected } = await dispatchThrough({ status: "completed", outputs: { reference: "VLM-4821" } }, { variables: { course: undefined } });
    expect(collected.map((result) => result.value)).toEqual(["VLM-4821"]);
  });

  it("leaves out a result whose name carries a sensitive value, whole or in part", async () => {
    const { collected } = await dispatchThrough({
      status: "completed",
      outputs: {
        reference: "VLM-4821",
        balances: { IT60X0542811101: "EUR 1,200.00", X0542811101: "EUR 90.00", total: "EUR 1,290.00" },
      },
    }, { variables: { iban: "IT60 X054 2811 101" }, stepId: "check" });
    expect(collected.map((result) => result.output)).toEqual(["reference", "balances.total"]);
  });

  it("leaves out a result under a sensitive value however its name writes it, or wraps it", async () => {
    const outputsUnder = async (outputs: Record<string, unknown>) =>
      (await dispatchThrough({ status: "completed", outputs }, { variables: { iban: "IT60 X054 2811 101" }, stepId: "check" })).collected;

    expect(await outputsUnder({ "it60 x054 2811 101": "EUR 1,200.00", "Booking Reference": "VLM-4821" })).toEqual([{ skillName: "request_room", value: "VLM-4821" }]);
    expect(await outputsUnder({ "account IT60.X054.2811.101": "EUR 1,200.00", ok: true })).toEqual([]);
    expect(await outputsUnder({ IT60X0542811101: { balance: "EUR 1,200.00" } })).toEqual([]);
  });

  it("leaves out a result whose path spells a sensitive value over its names", async () => {
    const { collected } = await dispatchThrough(
      { status: "completed", outputs: { Ann: { Lee: "Row 4, seat 12", row: "Row 9, seat 1" }, reference: "VLM-4821" } },
      { variables: { iban: "Ann Lee" }, stepId: "check" },
    );
    expect(collected.map((result) => result.value)).toEqual(["Row 9, seat 1", "VLM-4821"]);
  });

  it("keeps a result in a container whose name a sensitive value happens to hold", async () => {
    const { collected } = await dispatchThrough(
      { status: "completed", outputs: { result: { reference: "VLM-4821", ok: true } } },
      { variables: { iban: "waiting for a test result" }, stepId: "check" },
    );
    expect(collected.map((result) => result.output)).toEqual(["reference"]);
  });

  it("keeps an ordinary short name that a longer sensitive value happens to contain", async () => {
    const { collected } = await dispatchThrough(
      { status: "completed", outputs: { id: "VLM-4821" } },
      { variables: { iban: "Davide Rinaldi" }, stepId: "check" },
    );
    expect(collected.map((result) => result.output)).toEqual(["id"]);
  });
});
