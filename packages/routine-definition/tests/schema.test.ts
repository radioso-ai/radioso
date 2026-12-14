import { describe, expect, it } from "vitest";

import {
  collectContextVariableRefs,
  endingNotifiesOperators,
  endingSendsCollectedValues,
  mapRoutineOperatorNoticeText,
  ROUTINE_DEFINITION_LIMITS,
  routineAdvisories,
  routineDefinitionDraftEditingInputSchema,
  routineDefinitionDraftUpdateInputSchema,
  routineDefinitionSchema,
  routineExposureSchema,
  routineExposureToolNamePattern,
  routineIdentifierPattern,
  routineDefinitionDraftInputSchema,
  routineGuardProvenance,
  routineInputBindingSchema,
  routineValidationCodes,
  routineSlotSchema,
  routineSlotSensitivities,
  routineStepSchema,
  routineTerminalSchema,
  routineTransitionSchema,
} from "../src/index.js";

const validSlot = {
  stableSlotId: "email",
  key: "email",
  type: "email",
  required: true,
  description: "Customer email",
  ordinal: 0,
} as const;

const validStep = {
  stableStepId: "lookup",
  kind: "tool",
  instruction: "Look up the order",
  toolRef: "order_lookup",
  actionType: null,
  captureKey: null,
  ordinal: 0,
  metadata: {
    inputBindings: {
      email: { kind: "variableRef", ref: "email" },
      locale: { kind: "contextVariableRef", contextVariable: "page_locale" },
    },
    outputAssignments: { status: "order_status" },
    mode: "typed",
  },
} as const;

const validTerminal = {
  stableStepId: "done",
  kind: "complete",
  instruction: null,
  ordinal: 0,
} as const;

describe("routine definition schemas", () => {
  it("validates optional activation coverage criteria while preserving legacy activation", () => {
    const base = {
      name: "Coverage follow-up",
      activation: { triggerDescription: "When evidence is incomplete", gateRef: null, priority: 0 },
      slots: [], steps: [{ stableStepId: "ask", kind: "chat", instruction: "Ask a follow-up.", toolRef: null, actionType: null, captureKey: null, ordinal: 0, metadata: {} }],
      transitions: [], terminals: [validTerminal],
    };
    expect(routineDefinitionDraftInputSchema.parse({
      ...base,
      activation: { ...base.activation, coverageCriteria: { coverage: ["unanswered"], reasons: ["insufficient_evidence"] } },
    }).activation.coverageCriteria).toEqual({ coverage: ["unanswered"], reasons: ["insufficient_evidence"] });
    expect(routineDefinitionDraftInputSchema.parse(base).activation.coverageCriteria).toBeUndefined();
    expect(routineDefinitionDraftInputSchema.safeParse({ ...base, activation: { ...base.activation, coverageCriteria: { coverage: [] } } }).success).toBe(false);
  });

  it("rejects duplicate or incompatible coverage criteria so authoring matches runtime validation", () => {
    const base = {
      name: "Coverage follow-up",
      activation: { triggerDescription: "When evidence is incomplete", gateRef: null, priority: 0 },
      slots: [], steps: [{ stableStepId: "ask", kind: "chat", instruction: "Ask a follow-up.", toolRef: null, actionType: null, captureKey: null, ordinal: 0, metadata: {} }],
      transitions: [], terminals: [validTerminal],
    };

    expect(routineDefinitionDraftInputSchema.safeParse({
      ...base,
      activation: { ...base.activation, coverageCriteria: { coverage: ["unanswered", "unanswered"] } },
    }).success).toBe(false);
    expect(routineDefinitionDraftInputSchema.safeParse({
      ...base,
      activation: { ...base.activation, coverageCriteria: { coverage: ["unclear"], reasons: ["insufficient_evidence"] } },
    }).success).toBe(false);
    expect(routineDefinitionDraftInputSchema.safeParse({
      ...base,
      activation: { ...base.activation, coverageCriteria: { coverage: ["unanswered"], reasons: ["insufficient_evidence", "insufficient_evidence"] } },
    }).success).toBe(false);
  });
  it("exports the validation-code vocabulary used by routine hosts", () => {
    expect(routineValidationCodes).toContain("unknown_context_variable");
    expect(routineValidationCodes).toContain("node_id_collision");
  });

  it("exports the stable identifier grammar used by route ids", () => {
    expect(routineIdentifierPattern.test("ineligible-case")).toBe(true);
    expect(routineIdentifierPattern.test("v2.flow-check")).toBe(true);
    expect(routineIdentifierPattern.test("-bad")).toBe(false);
  });

  it("accepts a complete draft input with context variable bindings", () => {
    const result = routineDefinitionDraftInputSchema.safeParse({
      name: "Order support",
      activation: {
        triggerDescription: "When a customer asks about an order",
        gateRef: null,
        priority: 0,
        reentryMode: "once_per_conversation",
      },
      slots: [validSlot],
      steps: [validStep],
      transitions: [{
        fromStep: "lookup",
        toRef: "done",
        guardKind: "outcome",
        guardText: null,
        outcomeStatus: "success",
        counterLimit: null,
        ordinal: 0,
      }],
      terminals: [validTerminal],
      completionExport: {
        enabled: true,
        triggerKinds: ["complete"],
        destinationRef: "crm.case",
      },
    });

    expect(result.success).toBe(true);
  });

  it("accepts mid-edit drafts without weakening persistence validation", () => {
    const baseDraft = {
      name: "Order support",
      activation: { triggerDescription: "When a customer asks about an order", gateRef: null, priority: 0 },
      slots: [],
      transitions: [],
      terminals: [validTerminal],
    };
    const midEditDrafts = [
      {
        ...baseDraft,
        steps: [{ stableStepId: "chat", kind: "chat", instruction: "", toolRef: null, actionType: null, captureKey: null, options: [], ordinal: 0, metadata: {} }],
      },
      {
        ...baseDraft,
        activation: { ...baseDraft.activation, triggerDescription: "" },
        steps: [validStep],
      },
      {
        ...baseDraft,
        steps: [{ stableStepId: "approve", kind: "approval", instruction: "Approve the refund", toolRef: null, actionType: null, captureKey: null, options: [], ordinal: 0, metadata: {} }],
      },
      {
        ...baseDraft,
        steps: [{ stableStepId: "select-tool", kind: "tool", instruction: "Look up the order", toolRef: null, actionType: null, captureKey: null, options: [], ordinal: 0, metadata: {} }],
      },
    ];

    for (const draft of midEditDrafts) {
      expect(routineDefinitionDraftEditingInputSchema.safeParse(draft).success).toBe(true);
      expect(routineDefinitionDraftInputSchema.safeParse(draft).success).toBe(false);
    }
  });

  it("accepts empty optional content fields only in the editing schema", () => {
    const baseDraft = {
      name: "Order support",
      activation: { triggerDescription: "When a customer asks about an order", gateRef: null, priority: 0 },
      slots: [],
      steps: [validStep],
      transitions: [],
      terminals: [validTerminal],
    };
    const emptyFieldDrafts = [
      {
        field: "terminals[].instruction",
        draft: { ...baseDraft, terminals: [{ ...validTerminal, instruction: "" }] },
      },
      {
        field: "transitions[].guardText",
        draft: {
          ...baseDraft,
          transitions: [{ fromStep: "lookup", toRef: "done", guardKind: "default", guardText: "", outcomeStatus: null, counterLimit: null, ordinal: 0 }],
        },
      },
      {
        field: "transitions[].outcomeStatus",
        draft: {
          ...baseDraft,
          transitions: [{ fromStep: "lookup", toRef: "done", guardKind: "outcome", guardText: null, outcomeStatus: "", counterLimit: null, ordinal: 0 }],
        },
      },
      {
        field: "slots[].description",
        draft: { ...baseDraft, slots: [{ ...validSlot, description: "" }] },
      },
      {
        field: "steps[].options[].description",
        draft: {
          ...baseDraft,
          steps: [{
            stableStepId: "approve",
            kind: "approval",
            instruction: "Approve the refund",
            toolRef: null,
            actionType: null,
            captureKey: "decision",
            options: [{ id: "yes", label: "Yes", description: "" }, { id: "no", label: "No", description: null }],
            ordinal: 0,
            metadata: {},
          }],
        },
      },
    ];

    for (const { field, draft } of emptyFieldDrafts) {
      expect(routineDefinitionDraftEditingInputSchema.safeParse(draft).success, field).toBe(true);
      expect(routineDefinitionDraftInputSchema.safeParse(draft).success, field).toBe(false);
    }
  });

  it("rejects invalid slot keys", () => {
    expect(routineSlotSchema.safeParse({ ...validSlot, key: "bad-key" }).success).toBe(false);
  });

  it("keeps a slot's save target, an attribute name and a scope, and reads an absent one as none", () => {
    const saveTo = { contextVariable: "party_size", scope: "conversation" };
    expect(routineSlotSchema.parse({ ...validSlot, saveTo }).saveTo).toEqual(saveTo);
    expect(routineSlotSchema.parse({ ...validSlot, saveTo: { ...saveTo, scope: "person" } }).saveTo?.scope).toBe("person");
    expect("saveTo" in routineSlotSchema.parse(validSlot)).toBe(false);
    expect(routineSlotSchema.safeParse({ ...validSlot, saveTo: { ...saveTo, scope: "session" } }).success).toBe(false);
    // Any name an attribute may have, 1 to 120 characters, as its definition allows.
    expect(routineSlotSchema.parse({ ...validSlot, saveTo: { contextVariable: "Party size", scope: "conversation" } }).saveTo?.contextVariable).toBe("Party size");
    expect(routineSlotSchema.parse({ ...validSlot, saveTo: { contextVariable: "n".repeat(120), scope: "conversation" } }).saveTo?.contextVariable).toHaveLength(120);
    expect(routineSlotSchema.safeParse({ ...validSlot, saveTo: { contextVariable: "n".repeat(121), scope: "conversation" } }).success).toBe(false);
    expect(routineSlotSchema.safeParse({ ...validSlot, saveTo: { contextVariable: "", scope: "conversation" } }).success).toBe(false);
    expect(routineSlotSchema.safeParse({ ...validSlot, saveTo: { contextVariable: "party_size" } }).success).toBe(false);
    expect(routineSlotSchema.safeParse({ ...validSlot, saveTo: { ...saveTo, extra: true } }).success).toBe(false);
  });

  it("keeps a slot's authored sensitivity and reads an absent one as unset, not defaulted", () => {
    expect(routineSlotSchema.parse({ ...validSlot, sensitivity: "sensitive" }).sensitivity).toBe("sensitive");
    expect(routineSlotSchema.parse({ ...validSlot, sensitivity: "normal" }).sensitivity).toBe("normal");
    // Absent stays absent, so existing slots and published snapshots parse to the same shape.
    expect("sensitivity" in routineSlotSchema.parse(validSlot)).toBe(false);
    expect(routineSlotSchema.safeParse({ ...validSlot, sensitivity: "secret" }).success).toBe(false);
    expect(routineSlotSensitivities).toEqual(["normal", "sensitive"]);
  });

  it("rejects approval steps without choices", () => {
    expect(routineStepSchema.safeParse({
      stableStepId: "approve",
      kind: "approval",
      instruction: "Approve the refund",
      toolRef: null,
      actionType: null,
      captureKey: "decision",
      options: [{ id: "yes", label: "Yes", description: null }],
      ordinal: 0,
      metadata: {},
    }).success).toBe(false);
  });

  it("rejects malformed context variable bindings", () => {
    expect(routineInputBindingSchema.safeParse({
      kind: "contextVariableRef",
      contextVariable: "bad key",
    }).success).toBe(false);
  });

  it("accepts a binding that joins several slots, and only two up to the limit of well-formed keys (#1821)", () => {
    expect(routineInputBindingSchema.safeParse({
      kind: "variableRefs",
      refs: ["style", "region", "property_type"],
    }).success).toBe(true);
    // One slot is a `variableRef`.
    expect(routineInputBindingSchema.safeParse({ kind: "variableRefs", refs: ["style"] }).success).toBe(false);
    expect(routineInputBindingSchema.safeParse({
      kind: "variableRefs",
      refs: Array.from({ length: ROUTINE_DEFINITION_LIMITS.joinedSlotRefs + 1 }, (_, index) => `slot_${index}`),
    }).success).toBe(false);
    expect(routineInputBindingSchema.safeParse({ kind: "variableRefs", refs: ["style", "bad key"] }).success).toBe(false);
    expect(routineInputBindingSchema.safeParse({ kind: "variableRefs", refs: ["style", "region"], ref: "style" }).success).toBe(false);
    expect(routineInputBindingSchema.safeParse({ kind: "variableRefs", refs: ["style", "region", "style"] }).success).toBe(false);
  });

  it("rejects incomplete field guards", () => {
    expect(routineTransitionSchema.safeParse({
      fromStep: "lookup",
      toRef: "done",
      guardKind: "field",
      guardText: null,
      outcomeStatus: null,
      counterLimit: null,
      fieldRef: "status",
      fieldOp: "unknown",
      ordinal: 0,
    }).success).toBe(false);
  });

  it("rejects invalid terminal kinds", () => {
    expect(routineTerminalSchema.safeParse({ ...validTerminal, kind: "pause" }).success).toBe(false);
  });

  it("classifies guard provenance", () => {
    expect(routineGuardProvenance("llm")).toBe("judgment");
    expect(routineGuardProvenance("field")).toBe("exact");
  });
});

describe("collectContextVariableRefs", () => {
  it("extracts distinct {{context.<name>}} references in first-seen order", () => {
    expect(collectContextVariableRefs(
      "If {{context.page_context}} names a program, confirm it; else ask. Also {{ context.cart }} and {{context.page_context}}.",
    )).toEqual(["page_context", "cart"]);
  });

  it("returns an empty list when the instruction references no context variable", () => {
    expect(collectContextVariableRefs("Ask for {{slot.name}}.")).toEqual([]);
  });
});

describe("routine exposure", () => {
  const draft = {
    name: "Start a return",
    activation: { triggerDescription: "A customer wants to return an order", gateRef: null, priority: 0 },
    slots: [],
    steps: [{ stableStepId: "ask", kind: "chat", instruction: "Ask for the order number.", toolRef: null, actionType: null, captureKey: null, ordinal: 0, metadata: {} }],
    transitions: [],
    terminals: [validTerminal],
  };

  it("names the tool-name grammar every exposure host validates against", () => {
    for (const accepted of ["start_return", "a1", "request_callback", `a${"b".repeat(62)}`]) {
      expect(routineExposureToolNamePattern.test(accepted), accepted).toBe(true);
    }
    for (const rejected of ["", "a", "Start_return", "1start", "start-return", "start return", "_start", `a${"b".repeat(63)}`]) {
      expect(routineExposureToolNamePattern.test(rejected), rejected).toBe(false);
    }
  });

  it("is optional on every routine schema: an absent block reads back absent", () => {
    expect(routineDefinitionDraftInputSchema.parse(draft).exposure).toBeUndefined();
    expect(routineDefinitionDraftEditingInputSchema.parse(draft).exposure).toBeUndefined();
    expect(routineDefinitionDraftUpdateInputSchema.parse(draft).exposure).toBeUndefined();
    expect(routineDefinitionSchema.parse({
      ...draft, id: "r1", agentId: "a1", lineageId: "l1", version: 1, createdAt: new Date(), updatedAt: new Date(),
    }).exposure).toBeUndefined();
  });

  it("carries the block through the draft, editing, and definition schemas", () => {
    const exposure = { enabled: true, toolName: "start_return", description: "Start a return for an order." };
    expect(routineDefinitionDraftInputSchema.parse({ ...draft, exposure }).exposure).toEqual(exposure);
    expect(routineDefinitionDraftEditingInputSchema.parse({ ...draft, exposure }).exposure).toEqual(exposure);
    expect(routineDefinitionSchema.parse({
      ...draft, exposure, id: "r1", agentId: "a1", lineageId: "l1", version: 1, createdAt: new Date(), updatedAt: new Date(),
    }).exposure).toEqual(exposure);
  });

  it("holds a half-typed name in every schema so the validator can diagnose it rather than the request failing", () => {
    // A draft may carry an invalid tool name the same way it may carry an unreachable step: the
    // routine validator reports it as a diagnostic and publish refuses it. The schema only
    // bounds the shape.
    const exposure = { enabled: true, toolName: "Start return", description: "" };
    expect(routineExposureSchema.parse(exposure)).toEqual(exposure);
    expect(routineDefinitionDraftInputSchema.parse({ ...draft, exposure }).exposure).toEqual(exposure);
  });

  it("trims and bounds the tool name and description", () => {
    expect(routineExposureSchema.parse({ enabled: false, toolName: "  start_return ", description: "  Start a return.  " }))
      .toEqual({ enabled: false, toolName: "start_return", description: "Start a return." });
    expect(routineExposureSchema.safeParse({ enabled: true, toolName: "a".repeat(ROUTINE_DEFINITION_LIMITS.exposureToolName + 1), description: "" }).success).toBe(false);
    expect(routineExposureSchema.safeParse({ enabled: true, toolName: "start_return", description: "d".repeat(ROUTINE_DEFINITION_LIMITS.exposureDescription + 1) }).success).toBe(false);
    expect(routineExposureSchema.safeParse({ enabled: true, toolName: "start_return" }).success).toBe(false);
    expect(routineExposureSchema.safeParse({ toolName: "start_return", description: "" }).success).toBe(false);
    expect(routineExposureSchema.safeParse({ enabled: true, toolName: "start_return", description: "", extra: 1 }).success).toBe(false);
  });

  it("keeps the update schema free of exposure defaults so an omitted block carries the stored one forward", () => {
    const parsed = routineDefinitionDraftUpdateInputSchema.parse({ ...draft, name: "Renamed" });
    expect("exposure" in parsed && parsed.exposure !== undefined).toBe(false);
  });

  it("exports the exposure validation codes routine hosts report", () => {
    for (const code of [
      "exposure_tool_name_invalid",
      "exposure_tool_name_reserved",
      "exposure_tool_name_duplicate",
      "exposure_tool_name_changed",
      "exposure_requires_ungated_activation",
    ]) {
      expect(routineValidationCodes).toContain(code);
    }
  });
});


describe("routine ending operator notice", () => {
  const draft = {
    name: "Book accommodation",
    activation: { triggerDescription: "A guest wants to book a stay", gateRef: null, priority: 0 },
    slots: [],
    steps: [{ stableStepId: "ask", kind: "chat", instruction: "Ask for the dates.", toolRef: null, actionType: null, captureKey: null, ordinal: 0, metadata: {} }],
    transitions: [],
  };

  it("accepts a notice on both ending kinds and reads an empty notice back as default text", () => {
    for (const kind of ["complete", "handoff"] as const) {
      expect(routineTerminalSchema.parse({ ...validTerminal, kind, operatorNotice: { subject: " New booking: {{slot.name}} ", intro: "Please confirm." } }).operatorNotice)
        .toEqual({ subject: "New booking: {{slot.name}}", intro: "Please confirm." });
      expect(routineTerminalSchema.parse({ ...validTerminal, kind, operatorNotice: {} }).operatorNotice)
        .toEqual({ subject: null, intro: null });
    }
  });

  it("is optional: an ending without a notice reads back without one", () => {
    const parsed = routineDefinitionDraftInputSchema.parse({ ...draft, terminals: [validTerminal] });
    expect("operatorNotice" in parsed.terminals[0]).toBe(false);
  });

  it("carries the notice through the draft, editing, and definition schemas", () => {
    const terminal = { ...validTerminal, operatorNotice: { subject: "Booking", intro: null } };
    expect(routineDefinitionDraftInputSchema.parse({ ...draft, terminals: [terminal] }).terminals[0].operatorNotice)
      .toEqual({ subject: "Booking", intro: null });
    expect(routineDefinitionDraftEditingInputSchema.parse({ ...draft, terminals: [terminal] }).terminals[0].operatorNotice)
      .toEqual({ subject: "Booking", intro: null });
    expect(routineDefinitionSchema.parse({
      ...draft, terminals: [terminal], id: "r1", agentId: "a1", lineageId: "l1", version: 1, createdAt: new Date(), updatedAt: new Date(),
    }).terminals[0].operatorNotice).toEqual({ subject: "Booking", intro: null });
  });

  it("holds empty notice text only while editing", () => {
    const terminal = { ...validTerminal, operatorNotice: { subject: "", intro: "" } };
    expect(routineDefinitionDraftEditingInputSchema.safeParse({ ...draft, terminals: [terminal] }).success).toBe(true);
    expect(routineDefinitionDraftInputSchema.safeParse({ ...draft, terminals: [terminal] }).success).toBe(false);
  });

  it("bounds the notice text and rejects unknown notice fields", () => {
    expect(routineTerminalSchema.safeParse({ ...validTerminal, operatorNotice: { subject: "s".repeat(ROUTINE_DEFINITION_LIMITS.operatorNoticeSubject) } }).success).toBe(true);
    expect(routineTerminalSchema.safeParse({ ...validTerminal, operatorNotice: { subject: "s".repeat(ROUTINE_DEFINITION_LIMITS.operatorNoticeSubject + 1) } }).success).toBe(false);
    expect(routineTerminalSchema.safeParse({ ...validTerminal, operatorNotice: { intro: "i".repeat(ROUTINE_DEFINITION_LIMITS.operatorNoticeIntro) } }).success).toBe(true);
    expect(routineTerminalSchema.safeParse({ ...validTerminal, operatorNotice: { intro: "i".repeat(ROUTINE_DEFINITION_LIMITS.operatorNoticeIntro + 1) } }).success).toBe(false);
    expect(routineTerminalSchema.safeParse({ ...validTerminal, operatorNotice: { subject: "Booking", body: "x" } }).success).toBe(false);
  });

  it("names the notify skill that sends the notice, and an absent name means the default destination", () => {
    expect(routineTerminalSchema.parse({ ...validTerminal, operatorNotice: { skillName: " notify_bookings " } }).operatorNotice)
      .toEqual({ subject: null, intro: null, skillName: "notify_bookings" });
    const withoutSkill = routineTerminalSchema.parse({ ...validTerminal, operatorNotice: { subject: "Booking" } }).operatorNotice;
    expect(withoutSkill).toEqual({ subject: "Booking", intro: null });
    expect(withoutSkill && "skillName" in withoutSkill).toBe(false);
    const terminal = { ...validTerminal, operatorNotice: { subject: "Booking", intro: null, skillName: "notify_bookings" } };
    expect(routineDefinitionDraftEditingInputSchema.parse({ ...draft, terminals: [terminal] }).terminals[0].operatorNotice?.skillName)
      .toBe("notify_bookings");
    expect(routineDefinitionDraftInputSchema.parse({ ...draft, terminals: [terminal] }).terminals[0].operatorNotice?.skillName)
      .toBe("notify_bookings");
  });

  it("rejects an empty, null, overlong, or malformed notify skill name", () => {
    for (const skillName of ["", "   ", null, "s".repeat(ROUTINE_DEFINITION_LIMITS.toolRef + 1), ":default", "Notify_Bookings", "1notify", "notify-bookings"]) {
      expect(routineTerminalSchema.safeParse({ ...validTerminal, operatorNotice: { skillName } }).success).toBe(false);
    }
    expect(routineTerminalSchema.safeParse({ ...validTerminal, operatorNotice: { skillName: "s".repeat(ROUTINE_DEFINITION_LIMITS.toolRef) } }).success)
      .toBe(true);
  });

  it("maps only the notice text, keeping the notify skill that sends it", () => {
    expect(mapRoutineOperatorNoticeText({ subject: "a", intro: null, skillName: "notify_bookings" }, (text) => text?.toUpperCase() ?? ""))
      .toEqual({ subject: "A", intro: "", skillName: "notify_bookings" });
    const withoutSkill = mapRoutineOperatorNoticeText({ subject: null, intro: "b" }, (text) => text);
    expect(withoutSkill).toEqual({ subject: null, intro: "b" });
    expect("skillName" in withoutSkill).toBe(false);
  });

  it("exports the code routine hosts report for a notice routed through an unavailable skill", () => {
    expect(routineValidationCodes).toContain("operator_notice_skill_unavailable");
  });

  it("names the field whose collected address replies go to, and an absent name means no reply-to", () => {
    expect(routineTerminalSchema.parse({ ...validTerminal, operatorNotice: { replyToSlot: " guest_email " } }).operatorNotice)
      .toEqual({ subject: null, intro: null, replyToSlot: "guest_email" });
    const withoutReplyTo = routineTerminalSchema.parse({ ...validTerminal, operatorNotice: { subject: "Booking" } }).operatorNotice;
    expect(withoutReplyTo && "replyToSlot" in withoutReplyTo).toBe(false);
    const terminal = { ...validTerminal, operatorNotice: { subject: "Booking", intro: null, replyToSlot: "guest_email" } };
    expect(routineDefinitionDraftEditingInputSchema.parse({ ...draft, terminals: [terminal] }).terminals[0].operatorNotice?.replyToSlot)
      .toBe("guest_email");
    expect(routineDefinitionDraftInputSchema.parse({ ...draft, terminals: [terminal] }).terminals[0].operatorNotice?.replyToSlot)
      .toBe("guest_email");
  });

  it("rejects an empty, null, overlong, or malformed reply-to field key", () => {
    for (const replyToSlot of ["", "   ", null, "s".repeat(ROUTINE_DEFINITION_LIMITS.slotKey + 1), "{{slot.email}}", "guest-email", "1email", "guest.email"]) {
      expect(routineTerminalSchema.safeParse({ ...validTerminal, operatorNotice: { replyToSlot } }).success).toBe(false);
    }
    expect(routineTerminalSchema.safeParse({ ...validTerminal, operatorNotice: { replyToSlot: "s".repeat(ROUTINE_DEFINITION_LIMITS.slotKey) } }).success)
      .toBe(true);
  });

  it("maps only the notice text, keeping the field replies go to", () => {
    expect(mapRoutineOperatorNoticeText({ subject: "a", intro: null, skillName: "notify_bookings", replyToSlot: "guest_email" }, (text) => text ?? ""))
      .toEqual({ subject: "a", intro: "", skillName: "notify_bookings", replyToSlot: "guest_email" });
  });

  it("exports the code routine hosts report for a reply-to that names no email field", () => {
    expect(routineValidationCodes).toContain("operator_notice_reply_to_slot_invalid");
  });

  it("decides which endings notify operators: every hand-off, and a completion only when it carries a notice", () => {
    expect(endingNotifiesOperators({ kind: "handoff" })).toBe(true);
    expect(endingNotifiesOperators({ kind: "handoff", operatorNotice: { subject: null, intro: null } })).toBe(true);
    expect(endingNotifiesOperators({ kind: "complete" })).toBe(false);
    expect(endingNotifiesOperators({ kind: "complete", operatorNotice: { subject: null, intro: null } })).toBe(true);
  });
});

describe("routineAdvisories", () => {
  const emailSlots = [{ key: "guest_email", type: "email" as const }];

  it("flags a hand-off ending with no notice when the routine has an email slot", () => {
    expect(routineAdvisories({ slots: emailSlots, terminals: [{ stableStepId: "end_handoff", kind: "handoff" }] })).toEqual([
      { code: "operator_notice_reply_to_unset", location: "step:end_handoff.operatorNotice.replyToSlot", stableStepId: "end_handoff" },
    ]);
  });

  it("reports nothing for a completion with no operator notice, because it does not notify", () => {
    expect(routineAdvisories({ slots: emailSlots, terminals: [{ stableStepId: "end_complete", kind: "complete" }] })).toEqual([]);
  });

  it("flags a completion that carries a notice but no reply-to, when the routine has an email slot", () => {
    expect(routineAdvisories({
      slots: emailSlots,
      terminals: [{ stableStepId: "end_complete", kind: "complete", operatorNotice: { subject: null, intro: null } }],
    })).toEqual([
      { code: "operator_notice_reply_to_unset", location: "step:end_complete.operatorNotice.replyToSlot", stableStepId: "end_complete" },
    ]);
  });

  it("reports nothing once a reply-to slot is set, hand-off or completion", () => {
    expect(routineAdvisories({
      slots: emailSlots,
      terminals: [
        { stableStepId: "end_handoff", kind: "handoff", operatorNotice: { replyToSlot: "guest_email" } },
        { stableStepId: "end_complete", kind: "complete", operatorNotice: { subject: null, intro: null, replyToSlot: "guest_email" } },
      ],
    })).toEqual([]);
  });

  it("reports nothing when the routine's only email slot is sensitive, since it cannot be a reply-to", () => {
    expect(routineAdvisories({
      slots: [{ key: "guest_email", type: "email" as const, sensitivity: "sensitive" as const }],
      terminals: [{ stableStepId: "end_handoff", kind: "handoff" }],
    })).toEqual([]);
  });

  it("flags a sensitive field a skill step with no input bindings sends as [redacted], when skill inputs are known (#1543)", () => {
    const definition = {
      slots: [{ key: "injury", type: "text" as const, sensitivity: "sensitive" as const }, { key: "email", type: "text" as const }],
      steps: [
        { stableStepId: "send", kind: "tool" as const, toolRef: "post_case", metadata: {} },
        { stableStepId: "bound", kind: "tool" as const, toolRef: "post_case", metadata: { inputBindings: { injury: { kind: "variableRef", ref: "injury" } } } },
      ],
      terminals: [],
    };

    expect(routineAdvisories(definition, { skillInputKeys: { post_case: ["injury", "email"] } })).toEqual([{
      code: "sensitive_slot_unbound_skill_input",
      location: "step:send.inputBindings.injury",
      stableStepId: "send",
      slotKey: "injury",
      skillName: "post_case",
    }]);
    // Without the skill catalog there is nothing to compare the step against.
    expect(routineAdvisories(definition)).toEqual([]);
  });

  it("reports nothing when the routine declares no email slot", () => {
    expect(routineAdvisories({
      slots: [{ key: "guest_name", type: "text" as const }],
      terminals: [{ stableStepId: "end_handoff", kind: "handoff" }],
    })).toEqual([]);
  });

  it("flags two notifying endings with no reply-to, in terminal order", () => {
    expect(routineAdvisories({
      slots: emailSlots,
      terminals: [
        { stableStepId: "end_a", kind: "handoff" },
        { stableStepId: "end_b", kind: "complete", operatorNotice: { subject: null, intro: null } },
      ],
    })).toEqual([
      { code: "operator_notice_reply_to_unset", location: "step:end_a.operatorNotice.replyToSlot", stableStepId: "end_a" },
      { code: "operator_notice_reply_to_unset", location: "step:end_b.operatorNotice.replyToSlot", stableStepId: "end_b" },
    ]);
  });
});

describe("mutable_slot_not_correctable advisory (#1714)", () => {
  const slots = [
    { key: "arrival", type: "date" as const, mutable: true },
    { key: "departure", type: "date" as const, mutable: true },
    { key: "guest_name", type: "text" as const },
  ];
  const chat = (stableStepId: string, ordinal: number) => ({ stableStepId, kind: "chat" as const, ordinal });
  const edge = (fromStep: string, toRef: string) => ({ fromStep, toRef });
  const notified = { stableStepId: "requested", kind: "complete" as const, operatorNotice: { subject: "New stay request", intro: null } };
  const quiet = { stableStepId: "just_looking", kind: "complete" as const };
  const notCorrectable = (key: string) => ({ code: "mutable_slot_not_correctable", location: `slot:${key}.mutable`, slotKey: key });
  const bothDates = [notCorrectable("arrival"), notCorrectable("departure")];
  // A quiet ending a run can reach also tells no one (#1820).
  const quietTellsNoOne = { code: "ending_tells_no_one", location: "step:just_looking.operatorNotice", stableStepId: "just_looking" };

  it("flags every editable field when each ending of the routine notifies the team", () => {
    expect(routineAdvisories({
      slots,
      steps: [chat("dates", 0)],
      transitions: [edge("dates", "requested")],
      terminals: [notified],
    })).toEqual(bothDates);
  });

  it("reports nothing while some way through ends without sending what it collected", () => {
    expect(routineAdvisories({
      slots,
      steps: [chat("dates", 0)],
      transitions: [edge("dates", "requested"), edge("dates", "just_looking")],
      terminals: [notified, quiet],
    })).toEqual([quietTellsNoOne]);
  });

  it("flags the fields when the only quiet ending lies past a tool, action, or approval step", () => {
    for (const kind of ["tool", "action", "approval"] as const) {
      expect(routineAdvisories({
        slots,
        steps: [chat("dates", 0), { stableStepId: "lookup", kind, ordinal: 1 }],
        transitions: [edge("dates", "lookup"), edge("lookup", "just_looking")],
        terminals: [quiet],
      })).toEqual(bothDates);
    }
  });

  it("counts a hand-off, and an ending the completion export fires on, as sending", () => {
    const definition = {
      slots,
      steps: [chat("dates", 0)],
      transitions: [edge("dates", "just_looking")],
      terminals: [quiet],
    };
    const exportOn = (triggerKinds: Array<"complete" | "handoff">) => ({ enabled: true, triggerKinds, destinationRef: "crm" });

    expect(routineAdvisories({ ...definition, terminals: [{ stableStepId: "just_looking", kind: "handoff" as const }] })).toEqual(bothDates);
    expect(routineAdvisories({ ...definition, completionExport: exportOn(["complete"]) })).toEqual(bothDates);
    expect(routineAdvisories({ ...definition, completionExport: exportOn(["handoff"]) })).toEqual([quietTellsNoOne]);
    // The export the routine runs with, when the caller knows it, decides over the definition's.
    expect(routineAdvisories(definition, { completionExport: exportOn(["complete"]) })).toEqual(bothDates);
    expect(routineAdvisories({ ...definition, completionExport: exportOn(["complete"]) }, { completionExport: null })).toEqual([quietTellsNoOne]);
  });

  it("reports nothing without editable fields, or without the routine's steps and exits to judge", () => {
    expect(routineAdvisories({
      slots: [{ key: "guest_name", type: "text" as const }],
      steps: [chat("dates", 0)],
      transitions: [edge("dates", "requested")],
      terminals: [notified],
    })).toEqual([]);
    expect(routineAdvisories({ slots, terminals: [notified] })).toEqual([]);
  });
});

// A finish that nothing passes the request on from tells no one, so its reply promises no
// follow-up (#1820): an ending written "the team will be in touch" needs a notice.
describe("ending_tells_no_one advisory (#1820)", () => {
  const chat = (stableStepId: string, ordinal: number) => ({ stableStepId, kind: "chat" as const, ordinal });
  const edge = (fromStep: string, toRef: string) => ({ fromStep, toRef });
  const tellsNoOne = (stableStepId: string) => ({ code: "ending_tells_no_one", location: `step:${stableStepId}.operatorNotice`, stableStepId });
  const quiet = (stableStepId: string) => ({ stableStepId, kind: "complete" as const });

  it("flags each finish reachable with nothing passing the request on, in terminal order", () => {
    expect(routineAdvisories({
      slots: [],
      steps: [chat("brief", 0)],
      transitions: [edge("brief", "thanks"), edge("brief", "scout")],
      terminals: [quiet("scout"), quiet("thanks")],
    })).toEqual([tellsNoOne("scout"), tellsNoOne("thanks")]);
  });

  it("leaves out an ending that notifies, hands off, or exports, and one no quiet path reaches", () => {
    expect(routineAdvisories({
      slots: [],
      steps: [chat("brief", 0), { stableStepId: "send_lead", kind: "tool" as const, ordinal: 1 }],
      transitions: [edge("brief", "noticed"), edge("brief", "person"), edge("brief", "send_lead"), edge("send_lead", "after_lead")],
      terminals: [
        { stableStepId: "noticed", kind: "complete" as const, operatorNotice: { subject: null, intro: null } },
        { stableStepId: "person", kind: "handoff" as const },
        quiet("after_lead"),
      ],
    })).toEqual([]);
    expect(routineAdvisories({
      slots: [],
      steps: [chat("brief", 0)],
      transitions: [edge("brief", "exported")],
      terminals: [quiet("exported")],
      completionExport: { enabled: true, triggerKinds: ["complete"], destinationRef: "crm" },
    })).toEqual([]);
  });

  it("reports nothing without the routine's steps and exits to judge", () => {
    expect(routineAdvisories({ slots: [], terminals: [quiet("thanks")] })).toEqual([]);
  });

  // The issue's own shape: a search, then a finish. A search reads the agent's documents and passes
  // nothing on, so the finish after it tells no one, once the caller says which skills only read.
  describe("past a tool step", () => {
    const searchThenFinish = (toolRef: string, kind: "tool" | "action" | "approval" = "tool") => ({
      slots: [{ key: "arrival", type: "date" as const, mutable: true }],
      steps: [chat("brief", 0), { stableStepId: "search", kind, toolRef, ordinal: 1 }],
      transitions: [edge("brief", "search"), edge("search", "scout")],
      terminals: [quiet("scout")],
    });
    const mutableNotCorrectable = { code: "mutable_slot_not_correctable", location: "slot:arrival.mutable", slotKey: "arrival" };

    it("flags a finish past a search the caller names as one that only reads", () => {
      expect(routineAdvisories(searchThenFinish("search_listings"), { retrievalSkillNames: ["search_listings"] })).toEqual([
        // A search still counts as sending for a correction after the run ends (#1714).
        mutableNotCorrectable,
        tellsNoOne("scout"),
      ]);
    });

    it("leaves a finish past any other tool step, an action, or an approval unflagged, and every tool step without the names", () => {
      expect(routineAdvisories(searchThenFinish("create_ticket"), { retrievalSkillNames: ["search_listings"] })).toEqual([mutableNotCorrectable]);
      expect(routineAdvisories(searchThenFinish("search_listings", "action"), { retrievalSkillNames: ["search_listings"] })).toEqual([mutableNotCorrectable]);
      expect(routineAdvisories(searchThenFinish("search_listings", "approval"), { retrievalSkillNames: ["search_listings"] })).toEqual([mutableNotCorrectable]);
      expect(routineAdvisories(searchThenFinish("search_listings"))).toEqual([mutableNotCorrectable]);
    });
  });
});

describe("endingSendsCollectedValues", () => {
  it("is true for an ending that notifies operators, and for one the completion export fires on", () => {
    const exportTo = (destinationRef: string, enabled = true) => ({ enabled, triggerKinds: ["complete" as const], destinationRef });
    expect(endingSendsCollectedValues({ kind: "handoff" })).toBe(true);
    expect(endingSendsCollectedValues({ kind: "complete", operatorNotice: {} })).toBe(true);
    expect(endingSendsCollectedValues({ kind: "complete" })).toBe(false);
    expect(endingSendsCollectedValues({ kind: "complete" }, exportTo("crm"))).toBe(true);
    expect(endingSendsCollectedValues({ kind: "complete" }, exportTo(" "))).toBe(false);
    expect(endingSendsCollectedValues({ kind: "complete" }, exportTo("crm", false))).toBe(false);
  });
});
