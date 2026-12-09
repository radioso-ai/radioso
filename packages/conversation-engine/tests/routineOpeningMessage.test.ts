import { describe, expect, it, vi } from "vitest";

import { DefaultRoutineRunner } from "../src/routineRunner.js";
import type {
  ConversationRoutineNextStepSelector,
  ConversationRoutineStepRenderer,
  Routine,
  RoutineNextStepSelectInput,
  RoutineState,
  TurnContext,
} from "@radioso/conversation-contract";

/**
 * The message that starts a routine is the visitor's request for it, not a reply to the first
 * step, which nobody has asked yet. The selector is told so on every chat step's read of that
 * message, and reports whether the message answers the step. Judged as a reply, "Can I talk to a
 * human?" took the email step's cancel exit, and the run ended before asking anything; told it was
 * the opening message, gpt-5.4-mini still chose that exit in most samples. A step the opening
 * message does not answer therefore takes no exit the model chose: it is asked.
 */

const DECLINE = "the user declined, cancelled, refused, or said they no longer want to continue the contact request";

// The contact routine's shape: each chat step has an AI-decides cancel exit beside its forward exit.
const contact: Routine = {
  id: "contact",
  rootStepId: "ask_email",
  steps: [
    { id: "ask_email", kind: "chat", action: "Ask the user for the email address where they can be reached." },
    { id: "ask_message", kind: "chat", action: "Ask the user for the message they would like to send." },
    { id: "send", kind: "action", actionType: "contact.send" },
    { id: "done", kind: "terminal", action: "Confirm their request was sent." },
    { id: "cancelled", kind: "terminal", action: "Acknowledge that the contact request was cancelled." },
  ],
  transitions: [
    { from: "ask_email", to: "cancelled", condition: DECLINE },
    { from: "ask_email", to: "ask_message", condition: "the user provided a valid email address and did not decline or cancel the contact request" },
    { from: "ask_message", to: "cancelled", condition: DECLINE },
    { from: "ask_message", to: "send", condition: "the user provided the message they want to send" },
    { from: "send", to: "done", condition: "the contact request was emitted" },
  ],
};

const turnSaying = (content: string): TurnContext => ({
  agent: { id: "agent_1", name: "Assistant" },
  sessionId: "session_1",
  inputEvent: { id: "in_1", kind: "message", content },
  history: [],
  stagedContext: [],
  steering: [],
});

const started = (path: string[] = []): RoutineState => ({
  sessionId: "session_1",
  routineId: "contact",
  path,
  variables: {},
  status: "active",
});

const renderer = (): ConversationRoutineStepRenderer => ({
  render: vi.fn(async ({ step }) => ({ answer: `[${step.id}]` })),
});

// Stands in for the model behind the selector, as it read the contact routine live: a request for
// a person, which gives no email, takes the cancel exit, told the message started the routine or
// not. Told so, it also reports whether the message answers the step. An email moves the email
// step on.
const modelLikeSelector = (): ConversationRoutineNextStepSelector & { select: ReturnType<typeof vi.fn> } => ({
  select: vi.fn(async ({ currentStep, turn, openingMessage }: RoutineNextStepSelectInput) => {
    const email = /\S+@\S+\.\w+/u.exec(turn.inputEvent.content)?.[0];
    const answers = currentStep.id === "ask_email" && email !== undefined;
    const reported = openingMessage ? { answersStep: answers } : {};
    return answers ? { nextStepId: "ask_message", variables: { email }, ...reported } : { nextStepId: "cancelled", ...reported };
  }),
});

describe("DefaultRoutineRunner on the message that starts a routine", () => {
  it("asks the first step when the opening message asks for what the routine does", async () => {
    const select = modelLikeSelector();
    const render = renderer();
    const runner = new DefaultRoutineRunner([contact], select, render);

    const result = await runner.resume({ turn: turnSaying("Can I talk to a human?"), state: started(), activationTurn: true });

    expect(result.trace?.landedStepId).toBe("ask_email");
    expect(result.trace?.terminalKind).toBeUndefined();
    expect(result.terminal).toBeUndefined();
    expect(result.nextState).toMatchObject({ routineId: "contact", status: "active" });
    expect(result.response.answer).toBe("[ask_email]");
    expect(result.trace?.steps).toEqual([
      { stepId: "ask_email", kind: "chat", event: "rendered", viaSelector: true, readOpeningMessage: true },
    ]);
  });

  it("tells the selector the message started the routine", async () => {
    const select = modelLikeSelector();
    const runner = new DefaultRoutineRunner([contact], select, renderer());

    await runner.resume({ turn: turnSaying("I would like to speak to a person, please."), state: started(), activationTurn: true });

    expect(select.select).toHaveBeenCalledWith(expect.objectContaining({ currentStep: expect.objectContaining({ id: "ask_email" }), openingMessage: true }));
  });

  it("still moves past the first step when the opening message already gives what it asks", async () => {
    const select = modelLikeSelector();
    const runner = new DefaultRoutineRunner([contact], select, renderer());

    const result = await runner.resume({
      turn: turnSaying("Please have someone contact me, my email is sam@visitor.example"),
      state: started(),
      activationTurn: true,
    });

    expect(result.trace?.landedStepId).toBe("ask_message");
    expect(result.nextState).toMatchObject({ path: ["ask_message"], variables: { email: "sam@visitor.example" } });
  });

  it("reads every later message as the reply to the step it answers", async () => {
    const select = modelLikeSelector();
    const runner = new DefaultRoutineRunner([contact], select, renderer());

    const result = await runner.resume({ turn: turnSaying("Actually, never mind."), state: started(["ask_message"]) });

    expect(select.select).toHaveBeenCalledWith(expect.not.objectContaining({ openingMessage: expect.anything() }));
    expect(result.trace?.landedStepId).toBe("cancelled");
    expect(result.nextState).toBeNull();
  });

  it("takes the exit a reply chose whatever the selector says about answering", async () => {
    const select = vi.fn(async () => ({ nextStepId: "cancelled", answersStep: false }));
    const runner = new DefaultRoutineRunner([contact], { select }, renderer());

    const result = await runner.resume({ turn: turnSaying("Actually, never mind."), state: started(["ask_email"]) });

    expect(result.trace?.landedStepId).toBe("cancelled");
  });

  it("takes the branch the opening message chooses when it answers the first step", async () => {
    const booking: Routine = {
      id: "contact",
      rootStepId: "ask_intent",
      steps: [
        { id: "ask_intent", kind: "chat", action: "Ask whether they want to make a new booking or cancel an existing one." },
        { id: "ask_dates", kind: "chat", action: "Ask for the dates." },
        { id: "ask_reference", kind: "chat", action: "Ask for the booking reference." },
        { id: "ended", kind: "terminal", action: "Say goodbye." },
      ],
      transitions: [
        { from: "ask_intent", to: "ask_dates", condition: "the user wants to make a new booking" },
        { from: "ask_intent", to: "ask_reference", condition: "the user wants to cancel an existing booking" },
        { from: "ask_intent", to: "ended", condition: "the user no longer wants help with a booking" },
      ],
    };
    const select = vi.fn(async () => ({ nextStepId: "ask_reference", answersStep: true }));
    const runner = new DefaultRoutineRunner([booking], { select }, renderer());

    const result = await runner.resume({ turn: turnSaying("I want to cancel my booking"), state: started(), activationTurn: true });

    expect(result.trace?.landedStepId).toBe("ask_reference");
  });

  it("keeps the values the opening message gives on a step it does not answer", async () => {
    const intake: Routine = {
      id: "contact",
      rootStepId: "ask_contact",
      slots: [
        { id: "slot_name", key: "name", type: "text", required: true },
        { id: "slot_email", key: "email", type: "email", required: true },
      ],
      steps: [
        { id: "ask_contact", kind: "chat", action: "Ask for {{slot.name}} and {{slot.email}}.", metadata: { collectsSlots: ["name", "email"] } },
        { id: "done", kind: "terminal", action: "Confirm." },
        { id: "cancelled", kind: "terminal", action: "Acknowledge the cancellation." },
      ],
      transitions: [
        { from: "ask_contact", to: "cancelled", condition: DECLINE },
        { from: "ask_contact", to: "done", condition: "", guard: { kind: "default" } },
      ],
    };
    const select = vi.fn(async () => ({ nextStepId: "cancelled", variables: { name: "Sam" }, answersStep: false }));
    const runner = new DefaultRoutineRunner([intake], { select }, renderer());

    const result = await runner.resume({ turn: turnSaying("I'm Sam, can someone call me back?"), state: started(), activationTurn: true });

    expect(result.trace?.landedStepId).toBe("ask_contact");
    expect(result.nextState).toMatchObject({ status: "active", variables: { name: "Sam" } });
  });

  it("tells a step read for the opening message further down the routine that it started the routine too", async () => {
    const intake: Routine = {
      id: "contact",
      rootStepId: "ask_name",
      slots: [
        { id: "slot_name", key: "name", type: "text", required: true },
        { id: "slot_email", key: "email", type: "email", required: true },
      ],
      steps: [
        { id: "ask_name", kind: "chat", action: "Ask for {{slot.name}}.", metadata: { collectsSlots: ["name"] } },
        { id: "ask_email", kind: "chat", action: "Ask for {{slot.email}}.", metadata: { collectsSlots: ["email"] } },
        { id: "done", kind: "terminal", action: "Confirm." },
        { id: "cancelled", kind: "terminal", action: "Acknowledge the cancellation." },
      ],
      transitions: [
        { from: "ask_name", to: "ask_email", condition: "", guard: { kind: "default" } },
        { from: "ask_email", to: "cancelled", condition: DECLINE },
        { from: "ask_email", to: "done", condition: "", guard: { kind: "default" } },
      ],
    };
    const select = vi.fn(async ({ currentStep, openingMessage }: RoutineNextStepSelectInput) =>
      currentStep.id === "ask_name"
        ? { nextStepId: "ask_email", variables: { name: "Sam" } }
        : { nextStepId: openingMessage ? currentStep.id : "cancelled" });
    const runner = new DefaultRoutineRunner([intake], { select }, renderer());

    const result = await runner.resume({ turn: turnSaying("I'm Sam and I'd like someone to call me back."), state: started(), activationTurn: true });

    expect(select).toHaveBeenCalledTimes(2);
    expect(select.mock.calls.map(([call]) => [call.currentStep.id, call.openingMessage])).toEqual([
      ["ask_name", true],
      ["ask_email", true],
    ]);
    expect(result.trace?.landedStepId).toBe("ask_email");
  });

  // A tool step's exits judge what the tool returned, not the visitor's message, so that call is
  // a reading of the result like on any turn. The chat step the tool lands on was never asked.
  it("leaves a tool step's judgment of its result unmarked, and marks the chat step the tool lands on", async () => {
    const searchFirst: Routine = {
      id: "contact",
      rootStepId: "search",
      slots: [{ id: "slot_email", key: "email", type: "email", required: true }],
      steps: [
        { id: "search", kind: "skill", skillName: "retrieval.context" },
        { id: "ask_email", kind: "chat", action: "Ask for {{slot.email}}.", metadata: { collectsSlots: ["email"] } },
        { id: "nothing", kind: "terminal", action: "Say nothing matched." },
        { id: "done", kind: "terminal", action: "Confirm." },
      ],
      transitions: [
        { from: "search", to: "ask_email", condition: "the search found results" },
        { from: "search", to: "nothing", condition: "the search found nothing" },
        { from: "ask_email", to: "done", condition: "", guard: { kind: "default" } },
      ],
    };
    const select = vi.fn(async ({ currentStep }: RoutineNextStepSelectInput) =>
      ({ nextStepId: currentStep.id === "search" ? "ask_email" : currentStep.id }));
    const dispatcher = { dispatch: vi.fn(async () => ({ status: "completed" as const, outputs: { results: 2 } })) };
    const runner = new DefaultRoutineRunner([searchFirst], { select }, renderer(), dispatcher);

    const result = await runner.resume({ turn: turnSaying("Can someone help me with my order?"), state: started(), activationTurn: true });

    expect(select.mock.calls.map(([call]) => [call.currentStep.id, call.openingMessage])).toEqual([
      ["search", undefined],
      ["ask_email", true],
    ]);
    expect(result.trace?.landedStepId).toBe("ask_email");
  });
});
