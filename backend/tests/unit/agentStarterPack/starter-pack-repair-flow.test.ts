import { describe, expect, it, vi } from "vitest";

import { StarterPackDraftService, type StarterPackDraftServiceOptions } from "../../../src/modules/agentStarterPack/public.js";
import type { FallbackRoutineText } from "../../../src/modules/agentStarterPack/fallbackRoutine.js";
import { collectedSlotsByStep } from "@radioso/routine-definition";

import { RoutineDraftAssistService, validateRoutineDefinition } from "../../../src/modules/routines/public.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const agentId = "22222222-2222-4222-8222-222222222222";

const draftOf = (instruction: string, extra: Record<string, unknown> = {}) => ({
  name: "change-booking",
  activation: { triggerDescription: "The visitor wants to change a booking.", gateRef: null, priority: 0 },
  slots: [{ stableSlotId: "slot_date", key: "date", type: "text", required: true, description: "New date", ordinal: 0 }],
  steps: [{ stableStepId: "ask", kind: "chat", instruction, toolRef: null, actionType: null, ordinal: 0, metadata: {} }],
  transitions: [{ fromStep: "ask", toRef: "done", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, ordinal: 0 }],
  terminals: [{ stableStepId: "done", kind: "complete", instruction: "Confirm {{slot.date}}.", ordinal: 0 }],
  ...extra,
});
const valid = JSON.stringify({ draft: draftOf("Ask for {{slot.date}}.") });
// The declared slot is never used by a step, so the validator reports it.
const invalid = JSON.stringify({ draft: draftOf("Ask for the new date.", { terminals: [{ stableStepId: "done", kind: "complete", instruction: "Confirm.", ordinal: 0 }] }) });

const text: FallbackRoutineText = {
  name: "nachricht-aufnehmen",
  procedure: "Frage nach dem Anliegen und der E-Mail-Adresse und gib die Nachricht an das Team weiter.",
  triggerDescription: "Der Besucher möchte dem Team eine Nachricht hinterlassen.",
  requestDescription: "Das Anliegen",
  contactDescription: "Die E-Mail-Adresse",
  askRequest: "Frage nach dem Anliegen.",
  askContact: "Frage nach der E-Mail-Adresse.",
  closing: "Sage, dass die Nachricht weitergegeben wird.",
  noticeSubject: "Neue Nachricht",
  noticeIntro: "Ein Besucher braucht Hilfe.",
};

const world = (routineAnswers: string[], fallback: FallbackRoutineText | null = text) => {
  const answers = [...routineAnswers];
  const routineModel = { complete: vi.fn(async () => answers.shift() ?? "") };
  const agent = { id: agentId, name: "Front desk", customInstruction: null, greetingInstruction: null };
  const drafter = new RoutineDraftAssistService({
    repository: { findByIdAndWorkspaceId: vi.fn(async () => agent) } as never,
    textGenerationClient: routineModel,
    actionCatalog: [],
    logger: { info: vi.fn(), warn: vi.fn() } as never,
  });
  const write = vi.fn(async () => fallback);
  const options: StarterPackDraftServiceOptions = {
    agents: { findByIdAndWorkspaceId: vi.fn(async () => agent) },
    directives: { list: vi.fn(async () => []) },
    routines: { list: vi.fn(async () => []), findCreateConflict: vi.fn(async () => null) },
    routineDrafter: drafter,
    fallbackText: { write },
    chatReadiness: { assertChatConfigured: vi.fn(async () => undefined) },
    logger: { info: vi.fn(), warn: vi.fn() },
    generator: {
      generate: vi.fn(async () => ({
        directives: [{ name: "no-prices", condition: { kind: "always" as const }, action: "Never quote prices." }],
        routine: { name: "change-booking", procedure: "Ask for the new date and confirm it." },
        outputLanguage: "German",
      })),
    },
  };
  return { service: new StarterPackDraftService(options), drafter, routineModel, write };
};

describe("the routine draft's model calls, through the real drafter", () => {
  it("makes one call for a draft that validates, and reports drafted", async () => {
    const { service, routineModel, write } = world([valid]);

    const result = await service.draft(workspaceId, agentId, "Change bookings.");

    expect(result.routineOrigin).toBe("drafted");
    expect(routineModel.complete).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
  });

  it("makes two calls when the drafter's own retry produces the valid draft, and reports repaired", async () => {
    const { service, routineModel } = world([invalid, valid]);

    const result = await service.draft(workspaceId, agentId, "Change bookings.");

    expect(result.routineOrigin).toBe("repaired");
    expect(routineModel.complete).toHaveBeenCalledTimes(2);
  });

  it("stops at two calls when neither draft validates, and falls back", async () => {
    const { service, routineModel, write } = world([invalid, invalid]);

    const result = await service.draft(workspaceId, agentId, "Change bookings.");

    expect(result.routineOrigin).toBe("fallback");
    expect(routineModel.complete).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("falls back after the drafter's two parse attempts without a third blind retry, never reporting repaired", async () => {
    const { service, routineModel } = world(["not json", "still not json"]);

    const result = await service.draft(workspaceId, agentId, "Change bookings.");

    expect(result.routineOrigin).toBe("fallback");
    expect(routineModel.complete).toHaveBeenCalledTimes(2);
  });

  it("returns a fallback the real validator accepts, named and described by the model's text", async () => {
    const { service } = world([invalid, invalid]);

    const result = await service.draft(workspaceId, agentId, "Change bookings.");

    const routine = result.items.find((item) => item.kind === "routine");
    expect(routine).toMatchObject({ procedure: text.procedure, routine: { name: text.name } });
    const definition = { ...(routine as { routine: object }).routine, id: "r", agentId, lineageId: "l", version: 1, createdAt: new Date(), updatedAt: new Date() };
    expect(validateRoutineDefinition(definition as never)).toEqual({ ok: true, diagnostics: [] });
    expect((routine as { validation: unknown }).validation).toEqual({ ok: true, diagnostics: [] });
  });

  // The repair writes a slot-filled rule to the ending but leaves its fields out.
  const slotFilledTo = (fromStep: string) => ({ fromStep, toRef: "done", guardKind: "slot_filled", guardText: null, outcomeStatus: null, counterLimit: null, ordinal: 0 });

  it("repairs with a slot-filled rule that waits for the fields its step collects, though the draft named none", async () => {
    const repairedWithUnnamedRule = JSON.stringify({ draft: draftOf("Ask for {{slot.date}}.", { transitions: [slotFilledTo("ask")] }) });
    const { service, write } = world([invalid, repairedWithUnnamedRule]);

    const result = await service.draft(workspaceId, agentId, "Change bookings.");

    expect(result.routineOrigin).toBe("repaired");
    expect(write).not.toHaveBeenCalled();
    const routine = result.items.find((item) => item.kind === "routine");
    expect(routine).toMatchObject({
      routine: { transitions: [{ fromStep: "ask", toRef: "done", guardKind: "slot_filled", guardText: "{{slot.date}}" }] },
      validation: { ok: true, diagnostics: [] },
    });
  });

  it("falls back when the repair's slot-filled rule leaves a step that collects nothing to wait for", async () => {
    const repairedWithDeadRule = JSON.stringify({ draft: draftOf("Ask for {{slot.date}}.", {
      steps: [
        { stableStepId: "ask", kind: "chat", instruction: "Ask for {{slot.date}}.", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
        { stableStepId: "confirm", kind: "chat", instruction: "Confirm the change.", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
      ],
      transitions: [
        { fromStep: "ask", toRef: "confirm", guardKind: "default", guardText: null, outcomeStatus: null, counterLimit: null, ordinal: 0 },
        slotFilledTo("confirm"),
      ],
    }) });
    const { service, write } = world([invalid, repairedWithDeadRule]);

    const result = await service.draft(workspaceId, agentId, "Change bookings.");

    expect(result.routineOrigin).toBe("fallback");
    expect(write).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an undeclared slot reference", { askRequest: "Ask about {{slot.name}}." }],
    ["a reference that moves email collection into step one", { askRequest: "Ask for {{slot.contact_email}}." }],
    ["template syntax in the notice", { noticeIntro: "Hello {{slot.request}}" }],
    ["a stray closing brace pair", { closing: "Done }} really" }],
    ["template syntax in the name", { name: "{{slot.request}}" }],
  ])("refuses fallback text with %s: the draft is a 422, or has no routine when optional", async (_label, hostile) => {
    const poisoned = { ...text, ...hostile };
    await expect(world([invalid, invalid], poisoned).service.draft(workspaceId, agentId, "Change bookings."))
      .rejects.toMatchObject({ statusCode: 422, code: "invalid_starter_pack_draft" });

    const optional = await world([invalid, invalid], poisoned).service.draft(workspaceId, agentId, "Change bookings.", { brief: { routineOptional: true } });
    expect(optional.routineOrigin).toBeNull();
    expect(optional.items.every((item) => item.kind === "directive")).toBe(true);
  });
});

describe("an onboarding booking procedure, through the real drafter", () => {
  const procedure = "To book a room, the guest should email the front desk at desk@stillwater.example. Collect arrival date, nights, guests and their email, then hand it to the front desk at that address.";
  const none = { outcomeStatus: null, counterLimit: null };
  const slot = (key: string, type: string, ordinal: number) => ({ stableSlotId: key, key, type, required: true, description: key, ordinal });
  // The draft a real-stack run produced: its rule names the four fields, but its step asks for them
  // in prose, so no step collects them and the rule never passes.
  const bookingDraft = (instruction: string) => JSON.stringify({ draft: {
    name: "change-booking",
    activation: { triggerDescription: "A guest wants to book a room.", gateRef: null, priority: 0 },
    slots: [slot("arrival_date", "date", 0), slot("nights", "number", 1), slot("guests", "number", 2), slot("guest_email", "email", 3)],
    steps: [{ stableStepId: "collect-booking-details", kind: "chat", instruction, toolRef: null, actionType: null, ordinal: 0, metadata: {} }],
    transitions: [{ fromStep: "collect-booking-details", toRef: "send-to-front-desk", guardKind: "slot_filled", guardText: "{{slot.arrival_date}} {{slot.nights}} {{slot.guests}} {{slot.guest_email}}", ...none, ordinal: 0 }],
    terminals: [{ stableStepId: "send-to-front-desk", kind: "handoff", instruction: "Say the front desk checks availability and confirms by email.", operatorNotice: { subject: "Booking request", intro: null, replyToSlot: "guest_email" }, ordinal: 0 }],
  } });
  const asksInProse = bookingDraft("Ask the guest for their arrival date, the number of nights, the number of guests and their email address.");
  const asksBySlot = bookingDraft("Ask the guest for {{slot.arrival_date}}, {{slot.nights}}, {{slot.guests}} and {{slot.guest_email}}.");
  const brief = { procedure, routineOptional: true };

  it("sends the run's draft to the repair, naming the fields no step asks for", async () => {
    const { service, routineModel } = world([asksInProse, asksBySlot]);

    await service.draft(workspaceId, agentId, "Take room bookings.", { brief });

    expect(routineModel.complete).toHaveBeenCalledTimes(2);
    const repairPrompt = (routineModel.complete.mock.calls as unknown as Array<[{ prompt: string }]>)[1]?.[0].prompt ?? "";
    expect(repairPrompt).toContain('the guard from "collect-booking-details" waits for "arrival_date", "nights", "guests", "guest_email", which no step asks for');
  });

  it("keeps a repair whose step asks for the fields its rule waits for", async () => {
    const { service, write } = world([asksInProse, asksBySlot]);

    const result = await service.draft(workspaceId, agentId, "Take room bookings.", { brief });

    expect(result.routineOrigin).toBe("repaired");
    expect(write).not.toHaveBeenCalled();
    const routine = result.items.find((item) => item.kind === "routine") as { routine: { steps: Parameters<typeof collectedSlotsByStep>[0] } } | undefined;
    expect(Object.fromEntries(collectedSlotsByStep(routine?.routine.steps ?? []))).toEqual({
      "collect-booking-details": ["arrival_date", "nights", "guests", "guest_email"],
    });
  });

  // The editor's draft assist and Ray's proposals show the drafter's validation, which a saved or
  // published routine would get: the drafting finding stays out of it.
  it("keeps the finding out of the validation the editor and Ray show", async () => {
    const { drafter } = world([asksInProse, asksInProse]);

    const result = await drafter.draft(workspaceId, agentId, { prose: procedure });

    expect(result.validation).toEqual({ ok: true, diagnostics: [] });
    expect(result.draftingDiagnostics.map((diagnostic) => diagnostic.code)).toEqual(["slot_filled_guard_slot_not_collected"]);
  });

  it("falls back to taking a message when the repair still asks in prose", async () => {
    const { service, write } = world([asksInProse, asksInProse]);

    const result = await service.draft(workspaceId, agentId, "Take room bookings.", { brief });

    expect(result.routineOrigin).toBe("fallback");
    expect(write).toHaveBeenCalledTimes(1);
    const routine = result.items.find((item) => item.kind === "routine");
    expect(routine).toMatchObject({ routine: { name: text.name }, validation: { ok: true, diagnostics: [] } });
  });
});
