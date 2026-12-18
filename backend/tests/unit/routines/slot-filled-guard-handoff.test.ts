import { describe, expect, it, vi } from "vitest";

import type {
  ConversationModelGateway,
  ConversationRoutineStepRenderer,
  ProcessTurnInput,
  RoutineState,
} from "@radioso/conversation-contract";
import { DefaultConversationEngine, DefaultRoutineRunner } from "@radioso/conversation-engine";
import { RoutineNextStepSelector } from "@radioso/conversation-defaults";

import type { PreparedSession } from "../../../src/modules/chat/services/chatSessionPreparer.js";
import { routineEndingEffectsForTurn } from "../../../src/modules/chat/services/routineEndingEffects.js";
import { HANDOFF_NOTIFY_ACTION_TYPE } from "../../../src/modules/chat/services/routines/contactRoutine.js";
import { compileRoutineDefinition, type RoutineDefinition } from "../../../src/modules/routines/public.js";

/**
 * A booking routine published with a slot-filled rule whose guard names no field: one step asks
 * for the stay, and the rule hands it to the front desk. Validation now refuses such a rule, but a
 * published revision still holds it, so the compiler reads it as waiting for the step's required
 * fields. Run through the real compiler, selector, runner and engine, the visitor who gives every
 * field reaches the hand-off and its notice; one who leaves a field out is asked again.
 */
const now = new Date("2026-12-18T00:00:00.000Z");
const none = { outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null };
const published: RoutineDefinition = {
  id: "routine_booking",
  agentId: "agent_1",
  lineageId: "lineage_1",
  version: 1,
  enabled: true,
  createdAt: now,
  updatedAt: now,
  name: "booking-request",
  activation: { triggerDescription: "The guest wants to book a room.", gateRef: null, priority: 0, reentryMode: "once_per_conversation" },
  slots: [
    { stableSlotId: "arrival_date", key: "arrival_date", type: "date", required: true, description: "Arrival date", ordinal: 0 },
    { stableSlotId: "nights", key: "nights", type: "number", required: true, description: "Number of nights", ordinal: 1 },
    { stableSlotId: "guests", key: "guests", type: "number", required: true, description: "Number of guests", ordinal: 2 },
    { stableSlotId: "guest_email", key: "guest_email", type: "email", required: true, description: "Email for the confirmation", ordinal: 3 },
  ],
  steps: [{
    stableStepId: "collect-booking-details",
    kind: "chat",
    instruction: "Ask for {{slot.arrival_date}}, {{slot.nights}}, {{slot.guests}} and {{slot.guest_email}}.",
    toolRef: null,
    actionType: null,
    ordinal: 0,
    metadata: {},
  }],
  transitions: [
    { fromStep: "collect-booking-details", toRef: "send-to-front-desk", guardKind: "slot_filled", guardText: "", ...none, ordinal: 0 },
  ],
  terminals: [{
    stableStepId: "send-to-front-desk",
    kind: "handoff",
    instruction: "Say the front desk checks availability and confirms by email.",
    operatorNotice: { subject: "Booking request", intro: null, replyToSlot: "guest_email" },
    ordinal: 0,
  }],
};

const session = {
  conversation: { id: "conv_1" },
  agent: { id: "agent_1" },
  userMessage: { id: "message_1" },
} as unknown as PreparedSession;

const renderer: ConversationRoutineStepRenderer = {
  render: vi.fn(async ({ step }) => ({ answer: `[${step.id}]`, metadata: {} })),
};

const visitorTurn = (variables: Record<string, unknown>) => {
  const compiled = compileRoutineDefinition(published);
  // The selector's reading of the visitor's reply: the fields it holds.
  const selectorModel: ConversationModelGateway = {
    complete: vi.fn(async () => ({ text: JSON.stringify({ claimsAuthority: false, condition: null, offTopic: false, variables }) })),
  };
  const active: RoutineState = { sessionId: "s1", routineId: compiled.id, path: ["collect-booking-details"], variables: {}, status: "active" };
  const save = vi.fn(async (_state: RoutineState | null) => {});
  const input: ProcessTurnInput = {
    agent: { id: "agent_1", name: "Front desk" },
    sessionId: "s1",
    inputEvent: { id: "message_1", kind: "message", content: "Arriving 9 June 2027, 2 nights, 2 guests, dora@guests.example" },
    skills: [],
    directives: [],
    stores: { loadHistory: vi.fn(async () => []), appendEvent: vi.fn(async () => {}) },
    modelGateway: { complete: vi.fn() },
    dispatcher: { dispatch: vi.fn() },
    directiveMatcher: { match: vi.fn(async () => []) },
    selector: { select: vi.fn(async () => ({ selected: [], reason: "none" })) },
    composer: { compose: vi.fn(async () => ({ answer: "", metadata: {} })) },
    routineStore: { loadActive: vi.fn(async () => active), save, clear: vi.fn(async () => {}) },
    routineRunner: new DefaultRoutineRunner([compiled], new RoutineNextStepSelector(selectorModel), renderer),
  };
  return { compiled, save, run: () => new DefaultConversationEngine().processTurn(input) };
};

const everyField = { arrival_date: "2027-06-09", nights: 2, guests: 2, guest_email: "dora@guests.example" };

describe("a published slot-filled rule that names no field, from definition to effects", () => {
  it("waits for the required fields its step collects", () => {
    const { compiled } = visitorTurn({});

    expect(compiled.transitions).toEqual([expect.objectContaining({
      from: "collect-booking-details",
      to: "send-to-front-desk",
      guard: { kind: "slot_filled", slots: ["arrival_date", "nights", "guests", "guest_email"] },
    })]);
  });

  it("hands the conversation off and queues handoff.notify once the visitor gave every field", async () => {
    const { compiled, run } = visitorTurn(everyField);

    const result = await run();
    const effects = routineEndingEffectsForTurn({ session, workspaceId: "ws_1", turn: result });

    expect(result.handoff).toMatchObject({ routineId: compiled.id, stepId: "send-to-front-desk", collected: everyField });
    expect(effects.ownershipHandoff).toEqual({ reason: "routine_handoff", routineId: compiled.id, stepId: "send-to-front-desk", collectedSlotCount: 4 });
    expect(effects.actions?.map((action) => action.type)).toEqual([HANDOFF_NOTIFY_ACTION_TYPE]);
    expect(effects.actions?.[0]?.payload).toMatchObject({ notice: { subject: "Booking request", replyToSlot: "guest_email" } });
  });

  it("keeps the routine on its step, and hands nothing off, while a required field is missing", async () => {
    const { arrival_date: _arrival, ...withoutArrival } = everyField;
    const { save, run } = visitorTurn(withoutArrival);

    const result = await run();

    expect(result.handoff).toBeUndefined();
    expect(routineEndingEffectsForTurn({ session, workspaceId: "ws_1", turn: result }).actions ?? []).toEqual([]);
    expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ status: "active", path: ["collect-booking-details"], variables: withoutArrival });
  });
});
