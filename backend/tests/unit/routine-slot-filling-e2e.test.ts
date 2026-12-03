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

  // #1931: "riparto a fine corso" gives the departure only against the course's dates, which the
  // routine already holds and the conversation never repeats. Given the held slots' keys alone,
  // the selector had nothing to resolve it with, and the departure stayed empty.
  it("gives the selector the values the routine holds, so a date given relative to one is captured", async () => {
    const courseDef: RoutineDefinition = {
      ...authored,
      id: "routine:agent_1:course-stay:v1",
      name: "Book a course stay",
      slots: [
        { stableSlotId: "slot_edition", key: "edition", type: "text", required: true, description: "The course edition, by its dates.", ordinal: 0 },
        { stableSlotId: "slot_arrival", key: "arrival", type: "date", required: true, description: "The day the visitor arrives.", ordinal: 1 },
        { stableSlotId: "slot_departure", key: "departure", type: "date", required: true, description: "The day the visitor leaves.", ordinal: 2 },
      ],
      steps: [
        { stableStepId: "edition", kind: "chat", instruction: "Ask which edition they want: {{slot.edition}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
        { stableStepId: "stay", kind: "chat", instruction: "Ask on which day they arrive and on which day they leave: {{slot.arrival}} {{slot.departure}}", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
      ],
      transitions: [
        { fromStep: "edition", toRef: "stay", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null, ordinal: 0 },
        { fromStep: "stay", toRef: "done", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null, ordinal: 1 },
      ],
    };
    const compiled = compileRoutineDefinition(courseDef);
    // Stands in for the model: "when the course ends" resolves only against the course's dates.
    const gateway: ConversationModelGateway = {
      complete: vi.fn(async ({ systemPrompt }) => ({
        text: systemPrompt?.includes("2026-10-30/2026-11-01")
          ? '{"variables": {"arrival": "2026-10-30", "departure": "2026-11-01"}, "claimsAuthority": false, "condition": 1, "offTopic": false}'
          : '{"variables": {"arrival": "2026-10-30"}, "claimsAuthority": false, "condition": null, "offTopic": false}',
      })),
    };
    const runner = new DefaultRoutineRunner([compiled], new RoutineNextStepSelector(gateway), echoRenderer);

    const result = await runner.resume({
      turn: {
        ...turnWith("Arrivo il 30 ottobre e riparto a fine corso."),
        history: [
          { role: "user", content: "Vorrei l'edizione d'autunno." },
          { role: "assistant", content: "Perfetto! In che giorno arrivi e in che giorno riparti?" },
        ],
      },
      state: { sessionId: "s1", routineId: compiled.id, path: ["edition", "stay"], variables: { edition: "2026-10-30/2026-11-01" }, status: "active" },
    });

    expect(result.trace?.capturedSlotKeys).toEqual(["arrival", "departure"]);
    expect(result.terminal?.kind).toBe("complete");
    expect(result.endedVariables).toMatchObject({ arrival: "2026-10-30", departure: "2026-11-01" });
  });

  // #1931 review: the selector reads a held value cut to a bound, its whitespace collapsed. A "yes"
  // to a read-back that returns that copy must leave the visitor's own long message as it was.
  it("keeps a long held message when a confirmation echoes back the copy the selector was shown", async () => {
    const message = `Please call me about pricing.\n${"We have twelve sites and want one contract for all of them. ".repeat(8)}`;
    const compiled = compileRoutineDefinition(authored);
    const gateway: ConversationModelGateway = {
      complete: vi.fn(async ({ systemPrompt }) => {
        const shown = /- message: (".*")$/mu.exec(systemPrompt ?? "")?.[1] ?? '""';
        return { text: `{"variables": {"message": ${shown}}, "claimsAuthority": false, "condition": 1, "offTopic": false}` };
      }),
    };
    const runner = new DefaultRoutineRunner([compiled], new RoutineNextStepSelector(gateway), echoRenderer);

    const result = await runner.resume({
      turn: turnWith("Sì, va bene così"),
      state: { sessionId: "s1", routineId: compiled.id, path: ["ask_email", "ask_message"], variables: { email: "alex@example.com", message }, status: "active" },
    });

    expect(vi.mocked(gateway.complete).mock.calls[0]?.[0].systemPrompt).toContain("…\"");
    expect(result.trace?.replacedSlotKeys).toBeUndefined();
    expect(result.endedVariables).toMatchObject({ message });
  });

  // #1931 review: on the turn that starts a routine, the values it holds are the activation's
  // reading of this same message; the selector reads it again and may correct one.
  it("asks the selector to keep held values only on turns after the one that starts the routine", async () => {
    const compiled = compileRoutineDefinition(authored);
    const gateway: ConversationModelGateway = {
      complete: vi.fn(async () => ({ text: '{"variables": {}, "claimsAuthority": false, "condition": null, "offTopic": false}' })),
    };
    const runner = new DefaultRoutineRunner([compiled], new RoutineNextStepSelector(gateway), echoRenderer);
    const state: RoutineState = { sessionId: "s1", routineId: compiled.id, path: [], variables: { email: "alex@example.com" }, status: "active" };

    const prompts = () => vi.mocked(gateway.complete).mock.calls.map(([request]) => request.systemPrompt ?? "");
    const opening = await runner.resume({ turn: turnWith("alex@example.com, please call me"), state, activationTurn: true });
    const openingPrompts = prompts();
    await runner.resume({ turn: turnWith("Not sure yet"), state: opening.nextState! });
    const laterPrompts = prompts().slice(openingPrompts.length);

    expect(openingPrompts.length).toBeGreaterThan(0);
    expect(laterPrompts.length).toBeGreaterThan(0);
    for (const prompt of openingPrompts) {
      expect(prompt).toContain('- email: "alex@example.com"');
      expect(prompt).not.toContain("Return a held slot only when");
    }
    for (const prompt of laterPrompts) {
      expect(prompt).toContain("Return a held slot only when");
    }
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
