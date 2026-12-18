import { describe, expect, it } from "vitest";

import { assertCandidateSnapshotIsRunnable, parseAgentRevisionSnapshot } from "../../../src/modules/agents/public.js";
import type { RoutineDefinition } from "../../../src/modules/routines/domain.js";
import { RoutineDefinitionService } from "../../../src/modules/routines/service.js";
import { validateRoutineDefinition } from "../../../src/modules/routines/validator.js";
import { InMemoryRoutineDefinitionRepository } from "../../support/fakes.js";

/**
 * Routines whose slot-filled rule waits for a field no step asks for, and that work: activation
 * fills any declared field the opening message gives (`routineRegistry` in conversation-defaults),
 * and a tool call or routine return that invokes an exposed routine starts it with its input as the
 * fields (`turnProvider`). The release gate and serving accept them; only the drafting checks, which
 * judge a fresh draft, report the field.
 */
const workspaceId = "33333333-3333-4333-8333-333333333333";
const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const now = new Date("2026-12-18T00:00:00.000Z");

const waitingOn = (key: string, overrides: Partial<RoutineDefinition>): RoutineDefinition => ({
  id: "11111111-1111-4111-8111-111111111111",
  agentId,
  lineageId: "22222222-2222-4222-8222-222222222222",
  version: 1,
  enabled: true,
  createdAt: now,
  updatedAt: now,
  name: "front-desk-request",
  activation: { triggerDescription: "The visitor asks the front desk for something.", gateRef: null, priority: 0, reentryMode: "once_per_conversation" },
  slots: [{ stableSlotId: key, key, type: "text", required: true, description: key, ordinal: 0 }],
  steps: [{ stableStepId: "acknowledge", kind: "chat", instruction: "Say the front desk will look into it.", toolRef: null, ordinal: 0, metadata: {} }],
  transitions: [{ fromStep: "acknowledge", toRef: "front_desk", guardKind: "slot_filled", guardText: `{{slot.${key}}}`, ordinal: 0 }],
  terminals: [{ stableStepId: "front_desk", kind: "handoff", instruction: "Say the front desk takes it from here.", ordinal: 0 }],
  ...overrides,
});

// The opening message names the room ("Is the family room free in June?"), and activation fills it.
const seededByActivation = waitingOn("room_type", { name: "room-request" });
// A tool call starts the routine with the order number as its input.
const seededByInvocation = waitingOn("order_number", {
  name: "order-follow-up",
  exposure: { enabled: true, toolName: "order_follow_up", description: "Hand an order question to the front desk." },
});

const releasing = (routine: RoutineDefinition) => () => assertCandidateSnapshotIsRunnable(parseAgentRevisionSnapshot({
  customInstruction: "Answer guests warmly.",
  directives: [],
  routines: [routine],
  contextVariableEnablements: [],
}));

const serving = new RoutineDefinitionService({
  agentRepository: { findByIdAndWorkspaceId: async () => ({ assistantDefaultLocale: null }) },
  repository: new InMemoryRoutineDefinitionRepository(),
});

describe.each([
  ["the opening message", seededByActivation],
  ["an invocation's input", seededByInvocation],
])("a slot-filled rule waiting for a field %s fills", (_source, routine) => {
  it("is released", () => {
    expect(releasing(routine)).not.toThrow();
  });

  it("is served", async () => {
    const served = await serving.validateManyForServing(workspaceId, [routine]);

    expect(served.get(routine.id)).toEqual({ ok: true, diagnostics: [] });
  });

  it("is reported by the drafting checks only", () => {
    expect(validateRoutineDefinition(routine, { draftingChecks: { requiresHandOff: false } }).diagnostics.map((diagnostic) => diagnostic.code))
      .toEqual(["slot_filled_guard_slot_not_collected"]);
  });
});
