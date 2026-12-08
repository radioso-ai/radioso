import { describe, expect, it, vi } from "vitest";

import type {
  ConversationModelGateway,
  ConversationRoutineStepRenderer,
  RoutineTraceStepEntry,
  RoutineState,
  TurnContext,
} from "@radioso/conversation-contract";
import { DefaultRoutineRunner } from "@radioso/conversation-engine";
import { RoutineNextStepSelector } from "@radioso/conversation-defaults";

import { compileRoutineDefinition } from "../../src/modules/routines/public.js";
import type { RoutineDefinition } from "../../src/modules/routines/public.js";

/**
 * Reproduces the authoring → compile → runtime slot-filling path that a no-code
 * routine takes: a plain sequential routine (bare `default` edges, the shape the
 * chip editor emits) whose chat steps each ask for a {{slot.x}}. This must run the
 * *real* compiler (so auto-gating fires) and the *real* next-step selector (the one
 * place variables are extracted), with the model scripted turn-by-turn the way it
 * would actually answer. If slot capture is broken, this is where it shows.
 */

const now = new Date("2026-06-16T00:00:00.000Z");

// A plain-sequential authored definition: every step→next edge is a bare `default`.
const authored: RoutineDefinition = {
  id: "routine:agent_1:contact:v1",
  agentId: "agent_1",
  lineageId: "lineage_1",
  version: 1,
  enabled: true,
  createdAt: now,
  updatedAt: now,
  name: "Contact us",
  activation: { triggerDescription: "the user wants to contact a human", gateRef: null, priority: 0, reentryMode: "once_per_conversation" },
  slots: [
    { stableSlotId: "slot_email", key: "email", type: "email", required: true, description: "Reachable email.", ordinal: 0 },
    { stableSlotId: "slot_message", key: "message", type: "text", required: true, description: "What to pass on.", ordinal: 1 },
  ],
  steps: [
    {
      stableStepId: "ask_email",
      kind: "chat",
      instruction: "Ask what email we can reach them at: {{slot.email}}",
      toolRef: null,
      actionType: null,
      ordinal: 0,
      metadata: {},
    },
    {
      stableStepId: "ask_message",
      kind: "chat",
      instruction: "Ask for the message they want to send: {{slot.message}}",
      toolRef: null,
      actionType: null,
      ordinal: 1,
      metadata: {},
    },
  ],
  transitions: [
    { fromStep: "ask_email", toRef: "ask_message", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null, ordinal: 0 },
    { fromStep: "ask_message", toRef: "done", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null, ordinal: 1 },
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Confirm we'll be in touch.", ordinal: 0 },
  ],
};

const echoRenderer: ConversationRoutineStepRenderer = {
  render: vi.fn(async ({ step, steering }) => ({ answer: `[${step.id}] ${steering[0]?.action ?? ""}`, metadata: {} })),
};

const turnWith = (content: string): TurnContext => ({
  agent: { id: "agent_1", name: "Assistant" },
  sessionId: "s1",
  inputEvent: { id: `in:${content}`, kind: "message", content },
  history: [],
  stagedContext: [],
  steering: [],
});

describe("routine slot filling (authoring → compile → runtime)", () => {
  it("auto-gates the sequential steps and captures each slot through the real selector", async () => {
    const compiled = compileRoutineDefinition(authored);

    // Sanity: the compiler must have promoted the bare default edges to selector-running
    // (llm) transitions. If it didn't, the runner would auto-advance without ever
    // extracting the slot — the original bug class.
    const askEmailEdge = compiled.transitions.find((t) => t.from === "ask_email");
    expect(askEmailEdge?.guard).toBeUndefined();
    expect(askEmailEdge?.condition).toContain("{{slot.email}}");

    // The model, scripted turn-by-turn exactly as it would answer.
    const scripted = [
      '{"claimsAuthority": false, "condition": null, "offTopic": false, "variables": {}}', // activation: no email yet → first ask
      '{"claimsAuthority": false, "condition": 1, "variables": {"email": "alex@example.com"}}', // user gives email
      '{"claimsAuthority": false, "condition": 1, "variables": {"message": "Please call me about pricing."}}', // user gives message
    ];
    let call = 0;
    const gateway: ConversationModelGateway = {
      complete: vi.fn(async () => ({ text: scripted[call++] ?? "{}" })),
    };
    const runner = new DefaultRoutineRunner(
      [compiled],
      new RoutineNextStepSelector(gateway),
      echoRenderer,
    );

    let state: RoutineState = { sessionId: "s1", routineId: compiled.id, path: [], variables: {}, status: "active" };

    // Turn 1 — activation, no email in the message yet → the selector runs and we stay.
    const t1 = await runner.resume({ turn: turnWith("I'd like to contact someone"), state, activationTurn: true });
    expect(gateway.complete).toHaveBeenCalledTimes(1); // proves the edge is selector-gated
    expect(t1.response.answer).toContain("ask_email");
    expect(t1.nextState?.variables).toEqual({});
    expect(t1.trace?.steps.map((s: RoutineTraceStepEntry) => `${s.stepId}:${s.event}`)).toEqual(["ask_email:rendered"]);
    state = t1.nextState!;

    // Turn 2 — user provides their email → captured and persisted, advance to ask_message.
    const t2 = await runner.resume({ turn: turnWith("alex@example.com"), state });
    expect(t2.nextState?.variables).toMatchObject({ email: "alex@example.com" });
    expect(t2.response.answer).toContain("ask_message");
    expect(t2.trace?.capturedSlotKeys).toEqual(["email"]);
    expect(t2.trace?.filledSlotKeys).toEqual(["email"]);
    state = t2.nextState!;

    // Turn 3 — user provides the message → both slots filled, routine completes.
    const t3 = await runner.resume({ turn: turnWith("Please call me about pricing."), state });
    expect(t3.nextState).toBeNull(); // terminal reached → state cleared
    expect(t3.trace?.capturedSlotKeys).toEqual(["message"]);
    expect(t3.trace?.filledSlotKeys).toEqual(expect.arrayContaining(["email", "message"]));
    expect(t3.trace?.terminalKind).toBe("complete");
  });

  it("fast-forwards a later satisfied compiler auto-gate without another selector call", async () => {
    const compiled = compileRoutineDefinition(authored);
    const askMessageEdge = compiled.transitions.find((transition) => transition.from === "ask_message");
    expect(askMessageEdge?.origin).toBe("compiler_slot_gate");
    const select = vi.fn(async () => ({
      nextStepId: "ask_message",
      variables: { email: "alex@example.com", message: "Please call me about pricing." },
    }));
    const runner = new DefaultRoutineRunner([compiled], { select }, echoRenderer);

    const result = await runner.resume({
      turn: turnWith("alex@example.com — please call me about pricing"),
      state: { sessionId: "s1", routineId: compiled.id, path: ["ask_email"], variables: {}, status: "active" },
    });

    expect(select).toHaveBeenCalledTimes(1);
    expect(result.nextState).toBeNull();
    expect(result.trace?.steps.map((step) => `${step.stepId}:${step.event}`)).toEqual([
      "ask_email:advanced",
      "ask_message:fast_forwarded",
      "done:rendered",
    ]);
  });

  it("drops a key activation hands the engine that the routine's schema does not declare (#1388)", async () => {
    // Mirrors what the turn planner / ranked activation produce: free-form field
    // names alongside a real slot value, read from the opening message before the
    // routine's own selector ever runs. `topic` names no declared slot.
    const compiled = compileRoutineDefinition(authored);
    const gateway: ConversationModelGateway = {
      complete: vi.fn(async () => ({
        text: '{"claimsAuthority": false, "condition": null, "offTopic": false, "variables": {}}',
      })),
    };
    const runner = new DefaultRoutineRunner([compiled], new RoutineNextStepSelector(gateway), echoRenderer);

    const result = await runner.resume({
      turn: turnWith("I'd like to contact someone about pricing, alex@example.com"),
      state: {
        sessionId: "s1",
        routineId: compiled.id,
        path: [],
        variables: { email: "alex@example.com", topic: "pricing" },
        status: "active",
      },
      activationTurn: true,
    });

    expect(result.nextState?.variables).toEqual({ email: "alex@example.com" });
  });

  it("captures a slot on a step that branches on it via a field guard (no llm edge)", async () => {
    // "Ask for budget, then route by budget in code." A natural authoring shape where
    // the slot is asked and branched on in the same step. Before the fix the selector
    // never ran (no llm edge), so the slot was dropped and the branch was dead.
    const branchDef: RoutineDefinition = {
      ...authored,
      id: "routine:agent_1:budget:v1",
      name: "Budget router",
      slots: [
        { stableSlotId: "slot_budget", key: "budget", type: "number", required: true, description: "Monthly budget.", ordinal: 0 },
      ],
      steps: [
        { stableStepId: "ask_budget", kind: "chat", instruction: "Ask their monthly budget: {{slot.budget}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
      ],
      transitions: [
        { fromStep: "ask_budget", toRef: "premium", guardKind: "field", guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: "budget", fieldOp: "gte", fieldValue: 1000, fieldValues: null, fieldUnit: null, ordinal: 0 },
        { fromStep: "ask_budget", toRef: "standard", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null, ordinal: 1 },
      ],
      terminals: [
        { stableStepId: "premium", kind: "complete", instruction: "Route to the premium team.", ordinal: 0 },
        { stableStepId: "standard", kind: "complete", instruction: "Route to standard support.", ordinal: 1 },
      ],
    };
    const compiled = compileRoutineDefinition(branchDef);
    const gateway: ConversationModelGateway = {
      complete: vi.fn(async () => ({ text: '{"claimsAuthority": false, "condition": null, "variables": {"budget": 5000}}' })),
    };
    const runner = new DefaultRoutineRunner([compiled], new RoutineNextStepSelector(gateway), echoRenderer);

    const r = await runner.resume({
      turn: turnWith("about 5000 a month"),
      state: { sessionId: "s1", routineId: compiled.id, path: ["ask_budget"], variables: {}, status: "active" },
    });

    expect(gateway.complete).toHaveBeenCalledTimes(1); // the selector ran for extraction
    expect(r.trace?.capturedSlotKeys).toEqual(["budget"]); // the slot WAS captured
    expect(r.response.answer).toContain("premium"); // and the field guard saw it → premium branch
    expect(r.nextState).toBeNull();
  });

  // #1931: the travel step asks for both days after the course's dates are held. "Arrivo il 30
  // ottobre e riparto a fine corso": the model names the held last day instead of a date, and the
  // departure is the date code computes from it.
  describe("a date given relative to a date the routine holds (#1931)", () => {
    const travelDef: RoutineDefinition = {
      ...authored,
      id: "routine:agent_1:travel:v1",
      name: "Travel days",
      slots: [
        { stableSlotId: "slot_course_start", key: "course_start", type: "date", required: true, description: "The first day of the course.", ordinal: 0 },
        { stableSlotId: "slot_course_end", key: "course_end", type: "date", required: true, description: "The last day of the course.", ordinal: 1 },
        { stableSlotId: "slot_arrival", key: "arrival", type: "date", required: true, description: "The day they arrive.", ordinal: 2 },
        { stableSlotId: "slot_departure", key: "departure", type: "date", required: true, description: "The day they leave.", ordinal: 3 },
      ],
      steps: [
        { stableStepId: "edition", kind: "chat", instruction: "Ask which days their course runs: {{slot.course_start}} to {{slot.course_end}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
        { stableStepId: "travel", kind: "chat", instruction: "Ask when they arrive and when they leave: {{slot.arrival}} {{slot.departure}}", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
      ],
      transitions: [
        { fromStep: "edition", toRef: "travel", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null, ordinal: 0 },
        { fromStep: "travel", toRef: "done", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null, ordinal: 1 },
      ],
      terminals: [
        { stableStepId: "done", kind: "complete", instruction: "Tell them their travel days are noted.", ordinal: 0 },
      ],
    };
    const onTravelStep: RoutineState = {
      sessionId: "s1",
      routineId: travelDef.id,
      path: ["edition", "travel"],
      variables: { course_start: "2027-10-30", course_end: "2027-11-01" },
      status: "active",
    };
    // The model judges the step answered: it returned a value, or a reference, for both slots.
    const answering = (departure: unknown, also: Record<string, unknown> = {}): ConversationModelGateway => ({
      complete: vi.fn(async () => ({
        text: JSON.stringify({ claimsAuthority: false, condition: 1, offTopic: false, variables: { ...also, arrival: "2027-10-30", departure } }),
      })),
    });
    const runOnTravelStep = (gateway: ConversationModelGateway) =>
      new DefaultRoutineRunner([compileRoutineDefinition(travelDef)], new RoutineNextStepSelector(gateway), echoRenderer, undefined, { includeSlotValues: true })
        .resume({ turn: turnWith("Arrivo il 30 ottobre e riparto a fine corso."), state: onTravelStep });

    it("fills the departure with the held course end and completes the routine", async () => {
      const result = await runOnTravelStep(answering({ anchor: "course_end", offsetDays: 0 }));

      expect(result.nextState).toBeNull();
      expect(result.trace?.terminalKind).toBe("complete");
      expect(result.trace?.capturedSlotKeys).toEqual(["arrival", "departure"]);
      expect(result.trace?.slotValues).toEqual(expect.arrayContaining([{ key: "departure", type: "date", value: "2027-11-01" }]));
      expect(result.trace?.steps[0]?.selection?.relativeDates).toEqual([{ key: "departure", outcome: "resolved" }]);
    });

    // "...e riparto a fine corso, che finisce il 3 novembre": the held course end and the
    // departure counted from it both take the date the visitor gives now.
    it("counts from the course end the same message corrects", async () => {
      const result = await runOnTravelStep(answering({ anchor: "course_end", offsetDays: 0 }, { course_end: "2027-11-03" }));

      expect(result.nextState).toBeNull();
      expect(result.trace?.slotValues).toEqual(expect.arrayContaining([
        { key: "course_end", type: "date", value: "2027-11-03" },
        { key: "departure", type: "date", value: "2027-11-03" },
      ]));
    });

    // The model judged the departure given, but the reference names a date the routine does
    // not hold: the departure stays empty and the step is asked again, never walked past.
    it("keeps the step and asks again when the reference does not resolve", async () => {
      const result = await runOnTravelStep(answering({ anchor: "course_middle", offsetDays: 2 }));

      expect(result.nextState?.path.at(-1)).toBe("travel");
      expect(result.nextState?.variables).toEqual({ course_start: "2027-10-30", course_end: "2027-11-01", arrival: "2027-10-30" });
      expect(result.trace?.steps[0]).toMatchObject({
        stepId: "travel",
        event: "reasked",
        rejectedSlots: [{ key: "departure", reason: "not_scalar" }],
        selection: { relativeDates: [{ key: "departure", outcome: "anchor_not_offered" }] },
      });
    });
  });

  it("renders (not skips) a later step that only interpolates an already-filled slot", async () => {
    // The "Thanks, cap" shape: step 1 collects {{slot.name}}, step 2 only *mentions* it.
    // Before the first-referencer fix, step 2 was flagged as collecting `name`, so once
    // `name` was filled the runner fast-forwarded (skipped) it and dropped its message.
    const redirectDef: RoutineDefinition = {
      ...authored,
      id: "routine:agent_1:thanks:v1",
      name: "Thanks, cap",
      slots: [
        { stableSlotId: "slot_name", key: "name", type: "text", required: true, description: "Their name.", ordinal: 0 },
      ],
      steps: [
        { stableStepId: "ack", kind: "chat", instruction: "Acknowledge and ask their name; record as {{slot.name}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
        { stableStepId: "redirect", kind: "chat", instruction: "Redirect to the main purpose and mention their {{slot.name}}", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
      ],
      transitions: [
        { fromStep: "ack", toRef: "redirect", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null, ordinal: 0 },
        { fromStep: "redirect", toRef: "done", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null, ordinal: 1 },
      ],
      terminals: [
        { stableStepId: "done", kind: "complete", instruction: "All set.", ordinal: 0 },
      ],
    };
    const compiled = compileRoutineDefinition(redirectDef);
    const gateway: ConversationModelGateway = {
      complete: vi.fn(async () => ({ text: '{"claimsAuthority": false, "condition": 1, "variables": {"name": "Joe"}}' })),
    };
    const runner = new DefaultRoutineRunner([compiled], new RoutineNextStepSelector(gateway), echoRenderer);

    // On the name-giving turn, resuming at the acknowledgement step.
    const r = await runner.resume({
      turn: turnWith("Joe"),
      state: { sessionId: "s1", routineId: compiled.id, path: ["ack"], variables: {}, status: "active" },
    });

    const events = r.trace?.steps.map((s: RoutineTraceStepEntry) => `${s.stepId}:${s.event}`);
    expect(events).toContain("ack:advanced"); // captured name, advanced
    expect(events).toContain("redirect:rendered"); // the redirection message is delivered
    expect(events).not.toContain("redirect:fast_forwarded"); // NOT skipped
    expect(r.trace?.capturedSlotKeys).toEqual(["name"]);
    expect(r.trace?.landedStepId).toBe("redirect");
    expect(r.nextState).not.toBeNull(); // routine parked at redirect, not completed yet
    expect(r.nextState?.path.at(-1)).toBe("redirect");
  });
});
