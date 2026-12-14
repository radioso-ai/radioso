import { describe, expect, it } from "vitest";

import { agentSkillToAuthoringDescriptor } from "../../../src/modules/skills/authoringDescriptor.js";
import { apiRequestCapability } from "../../../src/modules/skills/capabilities/apiRequest.js";

import { toSafeRoutineValidationDiagnostic, validateRoutineDefinition } from "../../../src/modules/routines/validator.js";
import type { RoutineDefinition } from "../../../src/modules/routines/domain.js";
import type { SkillAuthoringDescriptor } from "../../../src/modules/skills/public.js";

const definitionWithTool = (toolRef: string | null): RoutineDefinition => ({
  id: "def_1",
  agentId: "agent_1",
  lineageId: "lineage_1",
  name: "lookup",
  version: 1,
  enabled: true,
  activation: {
    triggerDescription: "Look up an account.",
    gateRef: null,
    priority: 10,
    reentryMode: "once_per_conversation",
  },
  slots: [],
  steps: [
    { stableStepId: "lookup", kind: "tool", instruction: "Look up the account.", toolRef, ordinal: 0, metadata: {} },
  ],
  transitions: [
    { fromStep: "lookup", toRef: "done", guardKind: "default", guardText: null, ordinal: 0 },
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Done.", ordinal: 0 },
  ],
  createdAt: new Date("2026-06-09T00:00:00.000Z"),
  updatedAt: new Date("2026-06-09T00:00:00.000Z"),
});

const descriptor = (
  skillName: string,
  inputs: SkillAuthoringDescriptor["inputs"],
): SkillAuthoringDescriptor => ({
  skillName,
  displayName: skillName,
  category: "external_mcp",
  inputs,
  outcomes: [{
    name: "completed",
    displayName: "Completed",
    status: "completed",
  }],
  hasDataOutputs: false,
  outputs: [],
});

const descriptors = (...items: SkillAuthoringDescriptor[]): ReadonlyMap<string, SkillAuthoringDescriptor> =>
  new Map(items.map((item) => [item.skillName, item]));

const definitionWithSteps = (
  steps: RoutineDefinition["steps"],
  transitions: RoutineDefinition["transitions"],
  slots: RoutineDefinition["slots"] = [],
): RoutineDefinition => ({
  ...definitionWithTool("placeholder"),
  slots,
  steps,
  transitions,
});

describe("validateRoutineDefinition authoring catalog context", () => {
  it("flags a tool step whose toolRef is absent from the optional authoring catalog skill set", () => {
    const result = validateRoutineDefinition(definitionWithTool("crm_lookup"), {
      availableSkillNames: new Set(["retrieval.answer"]),
    });

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toContainEqual({
      code: "unknown_skill",
      location: "step:lookup",
      message: 'unknown skill: tool step "lookup" references "crm_lookup", but that skill is not available to this agent.',
    });
  });

  it("derives unknown-skill validation from descriptor map keys when only descriptors are supplied", () => {
    const result = validateRoutineDefinition(definitionWithTool("crm_lookup"), {
      skillDescriptors: descriptors(descriptor("retrieval.answer", [])),
    });

    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "unknown_skill",
      location: "step:lookup",
    }));
  });

  it("keeps legacy validator callers catalog-agnostic when no skill set is supplied", () => {
    expect(validateRoutineDefinition(definitionWithTool("crm_lookup"))).toEqual({
      ok: true,
      diagnostics: [],
    });
  });

  it("lists available step ids when a transition targets an unknown node", () => {
    const result = validateRoutineDefinition(definitionWithSteps([
      { stableStepId: "check_eligibility", kind: "chat", instruction: "Check.", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
      { stableStepId: "lookup", kind: "chat", instruction: "Lookup.", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
    ], [
      { fromStep: "check_eligibility", toRef: "lookup", guardKind: "default", guardText: null, ordinal: 0 },
      { fromStep: "lookup", toRef: "check_elig", guardKind: "llm", guardText: "Needs another check.", ordinal: 1 },
    ]));

    expect(result.diagnostics).toContainEqual({
      code: "dangling_step_reference",
      location: "transition:lookup->check_elig",
      message: 'dangling step reference: transition points to unknown step or terminal "check_elig" - steps in this routine: check_eligibility, lookup.',
    });
  });

  it("caps available step ids in dangling transition diagnostics", () => {
    const steps = Array.from({ length: 12 }, (_, index) => ({
      stableStepId: `step_${index + 1}`,
      kind: "chat" as const,
      instruction: `Step ${index + 1}.`,
      toolRef: null,
      actionType: null,
      ordinal: index,
      metadata: {},
    }));
    const transitions = steps.slice(0, -1).map((step, index) => ({
      fromStep: step.stableStepId,
      toRef: steps[index + 1].stableStepId,
      guardKind: "default" as const,
      guardText: null,
      ordinal: index,
    }));

    const result = validateRoutineDefinition(definitionWithSteps(steps, [
      ...transitions,
      { fromStep: "missing_start", toRef: "done", guardKind: "default", guardText: null, ordinal: transitions.length },
    ]));

    expect(result.diagnostics).toContainEqual({
      code: "dangling_step_reference",
      location: "transition:missing_start->done",
      message: 'dangling step reference: transition starts at unknown step "missing_start" - steps in this routine: step_1, step_2, step_3, step_4, step_5, step_6, step_7, step_8, step_9, step_10.',
    });
  });

  it("flags a required variable binding that is not guaranteed across all branches", () => {
    const result = validateRoutineDefinition(definitionWithSteps([
      { stableStepId: "start", kind: "chat", instruction: "Start.", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
      {
        stableStepId: "collect_email",
        kind: "chat",
        instruction: "Ask for {{slot.email}}.",
        toolRef: null,
        actionType: null,
        ordinal: 1,
        metadata: {},
      },
      { stableStepId: "skip_email", kind: "chat", instruction: "Skip.", toolRef: null, actionType: null, ordinal: 2, metadata: {} },
      {
        stableStepId: "send",
        kind: "tool",
        instruction: "Send.",
        toolRef: "mailer.send",
        actionType: null,
        ordinal: 3,
        metadata: {
          inputBindings: {
            email: { kind: "variableRef", ref: "email" },
          },
        },
      },
    ], [
      { fromStep: "start", toRef: "collect_email", guardKind: "default", guardText: null, ordinal: 0 },
      { fromStep: "start", toRef: "skip_email", guardKind: "default", guardText: null, ordinal: 1 },
      { fromStep: "collect_email", toRef: "send", guardKind: "default", guardText: null, ordinal: 2 },
      { fromStep: "skip_email", toRef: "send", guardKind: "default", guardText: null, ordinal: 3 },
      { fromStep: "send", toRef: "done", guardKind: "default", guardText: null, ordinal: 4 },
    ], [
      { stableSlotId: "slot_email", key: "email", type: "email", required: true, description: null, ordinal: 0 },
    ]), {
      skillDescriptors: descriptors(descriptor("mailer.send", [{ key: "email", type: "email", required: true }])),
    });

    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "unsatisfiable_required_input",
      location: "step:send.inputBindings.email",
    }));
  });

  it("accepts a required variable binding when the variable is guaranteed before the fork", () => {
    const result = validateRoutineDefinition(definitionWithSteps([
      {
        stableStepId: "collect_email",
        kind: "chat",
        instruction: "Ask for {{slot.email}}.",
        toolRef: null,
        actionType: null,
        ordinal: 0,
        metadata: {},
      },
      { stableStepId: "left", kind: "chat", instruction: "Left.", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
      { stableStepId: "right", kind: "chat", instruction: "Right.", toolRef: null, actionType: null, ordinal: 2, metadata: {} },
      {
        stableStepId: "send",
        kind: "tool",
        instruction: "Send.",
        toolRef: "mailer.send",
        actionType: null,
        ordinal: 3,
        metadata: {
          inputBindings: {
            email: { kind: "variableRef", ref: "email" },
          },
        },
      },
    ], [
      { fromStep: "collect_email", toRef: "left", guardKind: "default", guardText: null, ordinal: 0 },
      { fromStep: "collect_email", toRef: "right", guardKind: "default", guardText: null, ordinal: 1 },
      { fromStep: "left", toRef: "send", guardKind: "default", guardText: null, ordinal: 2 },
      { fromStep: "right", toRef: "send", guardKind: "default", guardText: null, ordinal: 3 },
      { fromStep: "send", toRef: "done", guardKind: "default", guardText: null, ordinal: 4 },
    ], [
      { stableSlotId: "slot_email", key: "email", type: "email", required: true, description: null, ordinal: 0 },
    ]), {
      skillDescriptors: descriptors(descriptor("mailer.send", [{ key: "email", type: "email", required: true }])),
    });

    expect(result).toEqual({ ok: true, diagnostics: [] });
  });

  describe("an input that joins several slots (#1821)", () => {
    const slots: RoutineDefinition["slots"] = [
      { stableSlotId: "slot_style", key: "style", type: "text", required: true, description: null, ordinal: 0 },
      { stableSlotId: "slot_region", key: "region", type: "text", required: false, description: null, ordinal: 1 },
      { stableSlotId: "slot_rooms", key: "rooms", type: "number", required: false, description: null, ordinal: 2 },
    ];
    const searchStep = (ordinal: number, refs: string[]): RoutineDefinition["steps"][number] => ({
      stableStepId: "search",
      kind: "tool",
      instruction: "Search the catalogue.",
      toolRef: "catalogue.search",
      actionType: null,
      ordinal,
      metadata: { inputBindings: { query: { kind: "variableRefs", refs } } },
    });
    const validate = (
      steps: RoutineDefinition["steps"],
      transitions: RoutineDefinition["transitions"],
      inputType: "text" | "number" | "email" | "date" = "text",
      extraSlots: RoutineDefinition["slots"] = [],
    ) =>
      validateRoutineDefinition(definitionWithSteps(steps, transitions, [...slots, ...extraSlots]), {
        skillDescriptors: descriptors(descriptor("catalogue.search", [{ key: "query", type: inputType, required: true }])),
      });
    const collectThenSearch = (refs: string[], inputType: "text" | "number" | "email" | "date" = "text", extraSlots: RoutineDefinition["slots"] = []) => validate([
      { stableStepId: "collect", kind: "chat", instruction: "Ask for {{slot.style}}, then {{slot.region}} and {{slot.rooms}} if they come up.", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
      searchStep(1, refs),
    ], [
      { fromStep: "collect", toRef: "search", guardKind: "default", guardText: null, ordinal: 0 },
      { fromStep: "search", toRef: "done", guardKind: "default", guardText: null, ordinal: 1 },
    ], inputType, extraSlots);

    it("accepts text and number slots on a required text input once one of them is guaranteed", () => {
      expect(collectThenSearch(["style", "region", "rooms"])).toEqual({ ok: true, diagnostics: [] });
    });

    it("flags an unknown slot and a picked card, each on its own", () => {
      const pick = { stableSlotId: "slot_pick", key: "pick", type: "item" as const, required: false, description: null, ordinal: 3 };
      const atQuery = collectThenSearch(["style", "typo", "pick"], "text", [pick]).diagnostics
        .filter((diagnostic) => diagnostic.location === "step:search.inputBindings.query");
      expect(atQuery).toEqual([
        expect.objectContaining({ code: "unknown_variable_ref", location: "step:search.inputBindings.query", message: expect.stringContaining("\"typo\"") }),
        expect.objectContaining({ code: "input_type_mismatch", location: "step:search.inputBindings.query", message: expect.stringContaining("\"pick\"") }),
      ]);
    });

    it.each(["number", "email", "date"] as const)("flags a %s input, which a joined line of text cannot fill", (inputType) => {
      expect(collectThenSearch(["style", "region"], inputType).diagnostics).toContainEqual(
        expect.objectContaining({ code: "input_type_mismatch", location: "step:search.inputBindings.query" }),
      );
    });

    it("flags a required input when none of its slots is guaranteed before the step", () => {
      const result = validate([searchStep(0, ["style", "region"])], [
        { fromStep: "search", toRef: "done", guardKind: "default", guardText: null, ordinal: 0 },
      ]);

      expect(result.diagnostics).toContainEqual(expect.objectContaining({
        code: "unsatisfiable_required_input",
        location: "step:search.inputBindings.query",
      }));
    });
  });

  describe("slot types a skill input takes", () => {
    const slots = [
      { stableSlotId: "slot_count", key: "count", type: "number" as const, required: false, description: null, ordinal: 0 },
      { stableSlotId: "slot_gift", key: "gift", type: "boolean" as const, required: false, description: null, ordinal: 1 },
      { stableSlotId: "slot_pick", key: "pick", type: "item" as const, required: false, description: null, ordinal: 2 },
    ];
    const bindingsTo = (ref: string, keys: string[]) =>
      Object.fromEntries(keys.map((key) => [key, { kind: "variableRef" as const, ref }]));
    const mismatchedInputs = (category: SkillAuthoringDescriptor["category"], bindings: Record<string, { kind: "variableRef"; ref: string }>) =>
      validateRoutineDefinition({
        ...definitionWithTool("order.lookup"),
        slots,
        steps: [{ ...definitionWithTool("order.lookup").steps[0], metadata: { inputBindings: bindings } }],
      }, {
        skillDescriptors: descriptors({
          ...descriptor("order.lookup", Object.keys(bindings).map((key) => ({
            key,
            type: key.startsWith("placed") ? "date" as const : "text" as const,
            required: false,
          }))),
          category,
        }),
      }).diagnostics.filter((diagnostic) => diagnostic.code === "input_type_mismatch").map((diagnostic) => diagnostic.location);

    it("lets an API request text input take a number or boolean slot, which its executor coerces", () => {
      expect(mismatchedInputs("api_request", { ...bindingsTo("count", ["note"]), ...bindingsTo("gift", ["label"]) })).toEqual([]);
    });

    it("refuses a boolean slot into a date input, and an item slot into any typed input", () => {
      expect(mismatchedInputs("api_request", { ...bindingsTo("gift", ["placed"]), ...bindingsTo("pick", ["note"]) }))
        .toEqual(["step:lookup.inputBindings.placed", "step:lookup.inputBindings.note"]);
    });

    it.each(["external_mcp", "webhook", "customer_email"] as const)("keeps a %s text input to text, email and date slots", (category) => {
      expect(mismatchedInputs(category, { ...bindingsTo("count", ["note"]), ...bindingsTo("pick", ["label"]) }))
        .toEqual(["step:lookup.inputBindings.note", "step:lookup.inputBindings.label"]);
    });
  });

  it("accepts the documented order_status API request skill bound to a slot and a verified context variable", () => {
    const docsExample = agentSkillToAuthoringDescriptor({
      id: "skill-1",
      agentId: "agent-1",
      workspaceId: "workspace-1",
      skillName: "order_status",
      kind: "api_request",
      invocationMode: "routine_named",
      enabled: true,
      targetType: "api_connection",
      targetId: "33333333-3333-4333-8333-333333333333",
      config: {
        method: "GET",
        path: "/orders/{order_number}",
        exposedParams: {
          order_number: { type: "text", description: "The order number" },
          email: { type: "email", verifiedOnly: true },
        },
        outputs: { status: { path: "status", type: "text", description: "Order status", required: true } },
      },
      createdAt: new Date("2026-11-21T00:00:00.000Z"),
      updatedAt: new Date("2026-11-21T00:00:00.000Z"),
    }, apiRequestCapability);
    const result = validateRoutineDefinition(definitionWithSteps([
      { stableStepId: "ask", kind: "chat", instruction: "Ask for {{slot.order_number}}.", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
      {
        stableStepId: "lookup",
        kind: "tool",
        instruction: "Look up the order.",
        toolRef: "order_status",
        actionType: null,
        ordinal: 1,
        metadata: {
          inputBindings: {
            order_number: { kind: "variableRef", ref: "order_number" },
            email: { kind: "contextVariableRef", contextVariable: "customer_email" },
          },
        },
      },
    ], [
      { fromStep: "ask", toRef: "lookup", guardKind: "default", guardText: null, ordinal: 0 },
      { fromStep: "lookup", toRef: "done", guardKind: "default", guardText: null, ordinal: 1 },
    ], [
      { stableSlotId: "slot_order", key: "order_number", type: "text", required: true, description: null, ordinal: 0 },
    ]), {
      skillDescriptors: descriptors(docsExample),
      availableContextVariables: new Map([["customer_email", { valueType: "string" }]]),
    });

    expect(docsExample.inputs.map((input) => [input.key, input.required])).toEqual([["order_number", true], ["email", true]]);
    expect(result).toEqual({ ok: true, diagnostics: [] });
  });

  it("flags literal type mismatches and enum values outside the descriptor allow-list", () => {
    const result = validateRoutineDefinition({
      ...definitionWithTool("order.lookup"),
      steps: [{
        ...definitionWithTool("order.lookup").steps[0],
        metadata: {
          inputBindings: {
            retryCount: { kind: "literal", value: "three" },
            status: { kind: "literal", value: "archived" },
          },
        },
      }],
    }, {
      skillDescriptors: descriptors(descriptor("order.lookup", [
        { key: "retryCount", type: "number", required: false },
        { key: "status", type: "enum", required: false, enumValues: ["open", "closed"] },
      ])),
    });

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "input_type_mismatch", location: "step:lookup.inputBindings.retryCount" }),
      expect.objectContaining({ code: "input_type_mismatch", location: "step:lookup.inputBindings.status" }),
    ]));
  });

  it("flags input binding keys that are not declared by the skill descriptor", () => {
    const result = validateRoutineDefinition({
      ...definitionWithTool("order.lookup"),
      steps: [{
        ...definitionWithTool("order.lookup").steps[0],
        metadata: {
          inputBindings: {
            extra: { kind: "literal", value: "unused" },
          },
        },
      }],
    }, {
      skillDescriptors: descriptors(descriptor("order.lookup", [
        { key: "orderId", type: "text", required: false },
      ])),
    });

    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "unknown_input_binding",
      location: "step:lookup.inputBindings.extra",
    }));
  });

  it("flags an optional input bound to a variable that no slot or output assignment declares", () => {
    const result = validateRoutineDefinition({
      ...definitionWithTool("order.lookup"),
      steps: [{
        ...definitionWithTool("order.lookup").steps[0],
        metadata: {
          inputBindings: {
            orderId: { kind: "variableRef", ref: "typoVariable" },
          },
        },
      }],
    }, {
      skillDescriptors: descriptors(descriptor("order.lookup", [
        { key: "orderId", type: "text", required: false },
      ])),
    });

    // An optional binding to a non-existent variable would otherwise be silently dropped
    // at dispatch; the unknown reference must be flagged at validate time.
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "unknown_variable_ref",
      location: "step:lookup.inputBindings.orderId",
    }));
  });

  it("reports a required input bound to an unknown variable only as an unknown reference, not also as unsatisfiable", () => {
    const result = validateRoutineDefinition({
      ...definitionWithTool("order.lookup"),
      steps: [{
        ...definitionWithTool("order.lookup").steps[0],
        metadata: {
          inputBindings: {
            orderId: { kind: "variableRef", ref: "typoVariable" },
          },
        },
      }],
    }, {
      skillDescriptors: descriptors(descriptor("order.lookup", [
        { key: "orderId", type: "text", required: true },
      ])),
    });

    const orderIdDiagnostics = result.diagnostics.filter(
      (diagnostic) => diagnostic.location === "step:lookup.inputBindings.orderId",
    );
    expect(orderIdDiagnostics).toEqual([
      expect.objectContaining({ code: "unknown_variable_ref" }),
    ]);
  });

  it("flags an unknown context variable when the optional context catalog is supplied", () => {
    const result = validateRoutineDefinition({
      ...definitionWithTool("order.lookup"),
      steps: [{
        ...definitionWithTool("order.lookup").steps[0],
        metadata: {
          inputBindings: {
            cart: { kind: "contextVariableRef", contextVariable: "missing_cart" },
          },
        },
      }],
    }, {
      skillDescriptors: descriptors(descriptor("order.lookup", [
        { key: "cart", type: "text", required: false },
      ])),
      availableContextVariables: new Map([["cart", { valueType: "json" }]]),
    });

    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "unknown_context_variable",
      location: "step:lookup.inputBindings.cart",
    }));
  });

  it("flags a step instruction that references a context variable the agent does not have", () => {
    const definition = definitionWithTool(null);
    const result = validateRoutineDefinition({
      ...definition,
      steps: [{
        ...definition.steps[0],
        kind: "chat",
        toolRef: null,
        instruction: "{{context.page_context}} Confirm the program, or use {{context.missing_cart}}.",
      }],
    }, {
      availableContextVariables: new Map([["page_context", { valueType: "json" }]]),
    });

    expect(result.diagnostics).toEqual([expect.objectContaining({
      code: "unknown_context_variable",
      location: "step:lookup.instruction",
      message: expect.stringContaining("missing_cart"),
    })]);
  });

  it("skips context-variable existence validation when no context catalog is supplied", () => {
    const result = validateRoutineDefinition({
      ...definitionWithTool("order.lookup"),
      steps: [{
        ...definitionWithTool("order.lookup").steps[0],
        metadata: {
          inputBindings: {
            cart: { kind: "contextVariableRef", contextVariable: "cart" },
          },
        },
      }],
    }, {
      skillDescriptors: descriptors(descriptor("order.lookup", [
        { key: "cart", type: "text", required: false },
      ])),
    });

    expect(result.diagnostics.find((diagnostic) => diagnostic.code === "unknown_context_variable")).toBeUndefined();
  });

  it("validates context-variable type compatibility", () => {
    const result = validateRoutineDefinition({
      ...definitionWithTool("order.lookup"),
      steps: [{
        ...definitionWithTool("order.lookup").steps[0],
        metadata: {
          inputBindings: {
            jsonToString: { kind: "contextVariableRef", contextVariable: "cart" },
            stringToEnum: { kind: "contextVariableRef", contextVariable: "customer_note" },
            stringToNumber: { kind: "contextVariableRef", contextVariable: "customer_note" },
            enumToText: { kind: "contextVariableRef", contextVariable: "topic" },
            enumToEnum: { kind: "contextVariableRef", contextVariable: "topic" },
            enumToDate: { kind: "contextVariableRef", contextVariable: "topic" },
          },
        },
      }],
    }, {
      skillDescriptors: descriptors(descriptor("order.lookup", [
        { key: "jsonToString", type: "text", required: false },
        { key: "stringToEnum", type: "enum", required: false, enumValues: ["vip", "standard"] },
        { key: "stringToNumber", type: "number", required: false },
        { key: "enumToText", type: "text", required: false },
        { key: "enumToEnum", type: "enum", required: false, enumValues: ["billing", "shipping"] },
        { key: "enumToDate", type: "date", required: false },
      ])),
      availableContextVariables: new Map([
        ["cart", { valueType: "json" }],
        ["customer_note", { valueType: "string" }],
        ["topic", { valueType: "enum" }],
      ]),
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "input_type_mismatch",
        location: "step:lookup.inputBindings.stringToNumber",
      }),
      expect.objectContaining({
        code: "input_type_mismatch",
        location: "step:lookup.inputBindings.enumToDate",
      }),
    ]);
  });

  it("binds a boolean, number or date attribute only to an input of its own kind, a date to text too", () => {
    const inputs = [
      { key: "flagToBoolean", type: "boolean" as const },
      { key: "flagToText", type: "text" as const },
      { key: "countToNumber", type: "number" as const },
      { key: "countToText", type: "text" as const },
      { key: "dayToDate", type: "date" as const },
      { key: "dayToText", type: "text" as const },
      { key: "dayToNumber", type: "number" as const },
    ];
    const variableOf: Record<string, string> = { flag: "vip", count: "party_size", day: "arrival" };
    const result = validateRoutineDefinition({
      ...definitionWithTool("order.lookup"),
      steps: [{
        ...definitionWithTool("order.lookup").steps[0],
        metadata: {
          inputBindings: Object.fromEntries(inputs.map((input) => [
            input.key,
            { kind: "contextVariableRef", contextVariable: variableOf[input.key.split("To")[0]] },
          ])),
        },
      }],
    }, {
      skillDescriptors: descriptors(descriptor("order.lookup", inputs.map((input) => ({ ...input, required: false })))),
      availableContextVariables: new Map([
        ["vip", { valueType: "boolean" }],
        ["party_size", { valueType: "number" }],
        ["arrival", { valueType: "date" }],
      ]),
    });

    expect(result.diagnostics.map((diagnostic) => diagnostic.location)).toEqual([
      "step:lookup.inputBindings.flagToText",
      "step:lookup.inputBindings.countToText",
      "step:lookup.inputBindings.dayToNumber",
    ]);
  });

  it("refuses a Choice attribute bound to a choice input that does not accept every one of its keys", () => {
    const bound = (enumValues: string[]) => validateRoutineDefinition({
      ...definitionWithTool("order.lookup"),
      steps: [{
        ...definitionWithTool("order.lookup").steps[0],
        metadata: { inputBindings: { topic: { kind: "contextVariableRef", contextVariable: "topic" } } },
      }],
    }, {
      skillDescriptors: descriptors(descriptor("order.lookup", [{ key: "topic", type: "enum", required: false, enumValues }])),
      // `returns` is archived: a value that already holds it keeps it, so the input must accept it too.
      availableContextVariables: new Map([["topic", { valueType: "enum", optionKeys: ["billing", "shipping", "returns"] }]]),
    });

    expect(bound(["billing", "shipping"]).diagnostics).toEqual([
      expect.objectContaining({
        code: "context_variable_option_not_accepted",
        location: "step:lookup.inputBindings.topic",
        message: expect.stringContaining("\"returns\""),
      }),
    ]);
    expect(bound(["billing", "shipping", "returns", "other"]).diagnostics).toEqual([]);
  });

  it("does not treat a required contextVariableRef as guaranteed on entry", () => {
    const result = validateRoutineDefinition({
      ...definitionWithTool("order.lookup"),
      steps: [{
        ...definitionWithTool("order.lookup").steps[0],
        metadata: {
          inputBindings: {
            cart: { kind: "contextVariableRef", contextVariable: "cart" },
          },
        },
      }],
    }, {
      skillDescriptors: descriptors(descriptor("order.lookup", [
        { key: "cart", type: "text", required: true },
      ])),
      availableContextVariables: new Map([["cart", { valueType: "json" }]]),
    });

    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: "unsatisfiable_required_input",
      location: "step:lookup.inputBindings.cart",
    }));
  });

  it("flags output-assignment target names that collide with slot keys or other output targets", () => {
    const result = validateRoutineDefinition(definitionWithSteps([
      {
        stableStepId: "first",
        kind: "tool",
        instruction: "First.",
        toolRef: "first.skill",
        actionType: null,
        ordinal: 0,
        metadata: { outputAssignments: { id: "email", status: "shared_status" } },
      },
      {
        stableStepId: "second",
        kind: "tool",
        instruction: "Second.",
        toolRef: "second.skill",
        actionType: null,
        ordinal: 1,
        metadata: { outputAssignments: { status: "shared_status" } },
      },
    ], [
      { fromStep: "first", toRef: "second", guardKind: "default", guardText: null, ordinal: 0 },
      { fromStep: "second", toRef: "done", guardKind: "default", guardText: null, ordinal: 1 },
    ], [
      { stableSlotId: "slot_email", key: "email", type: "email", required: true, description: null, ordinal: 0 },
    ]));

    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "variable_name_collision", location: "step:first.outputAssignments.id" }),
      expect.objectContaining({ code: "variable_name_collision", location: "step:first.outputAssignments.status" }),
      expect.objectContaining({ code: "variable_name_collision", location: "step:second.outputAssignments.status" }),
    ]));
  });
});

describe("validateRoutineDefinition node id uniqueness", () => {
  it("flags an id shared by a step and a terminal", () => {
    const definition: RoutineDefinition = {
      ...definitionWithTool("crm_lookup"),
      steps: [
        { stableStepId: "resolve", kind: "chat", instruction: "Resolve it.", toolRef: null, ordinal: 0, metadata: {} },
      ],
      transitions: [
        { fromStep: "resolve", toRef: "done", guardKind: "default", guardText: null, ordinal: 0 },
      ],
      terminals: [
        { stableStepId: "done", kind: "complete", instruction: "Done.", ordinal: 0 },
        { stableStepId: "resolve", kind: "complete", instruction: "Also done.", ordinal: 1 },
      ],
    };

    const result = validateRoutineDefinition(definition, { availableSkillNames: new Set(["crm_lookup"]) });

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "node_id_collision", location: "node:resolve" }),
    ]));
  });

  it("flags a named completion whose id collides with the handoff terminal", () => {
    const definition: RoutineDefinition = {
      ...definitionWithTool("crm_lookup"),
      steps: [
        { stableStepId: "check", kind: "chat", instruction: "Check it.", toolRef: null, ordinal: 0, metadata: {} },
      ],
      transitions: [
        { fromStep: "check", toRef: "done", guardKind: "default", guardText: null, ordinal: 0 },
        { fromStep: "check", toRef: "handoff", guardKind: "llm", guardText: "if stuck", ordinal: 1 },
      ],
      terminals: [
        { stableStepId: "done", kind: "complete", instruction: "Done.", ordinal: 0 },
        { stableStepId: "handoff", kind: "handoff", instruction: "Escalating.", ordinal: 1 },
        { stableStepId: "handoff", kind: "complete", instruction: "Named ending that collides.", ordinal: 2 },
      ],
    };

    const result = validateRoutineDefinition(definition, { availableSkillNames: new Set(["crm_lookup"]) });

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "node_id_collision", location: "node:handoff" }),
    ]));
  });
});

describe("validateRoutineDefinition declared-but-unused slots", () => {
  it("flags a declared slot once its only reference is removed from a step instruction", () => {
    const definition: RoutineDefinition = {
      ...definitionWithTool(null),
      slots: [{ stableSlotId: "slot_phone", key: "phone", type: "text", required: false, description: "Phone number", ordinal: 0 }],
      steps: [
        // The operator's edit: the step no longer mentions {{slot.phone}} anywhere.
        { stableStepId: "lookup", kind: "chat", instruction: "Ask for the account details.", toolRef: null, ordinal: 0, metadata: {} },
      ],
    };

    const result = validateRoutineDefinition(definition);

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "declared_unused_slot", location: "slot:phone" }),
    ]));
  });
});

describe("validateRoutineDefinition operator notice references", () => {
  const bookingRoutine = (operatorNotice: RoutineDefinition["terminals"][number]["operatorNotice"]): RoutineDefinition => ({
    ...definitionWithTool(null),
    slots: [{ stableSlotId: "slot_name", key: "name", type: "text", required: true, description: null, ordinal: 0 }],
    steps: [
      { stableStepId: "lookup", kind: "chat", instruction: "Ask for {{slot.name}}.", toolRef: null, ordinal: 0, metadata: {} },
    ],
    terminals: [
      { stableStepId: "done", kind: "complete", instruction: "Done.", ...(operatorNotice ? { operatorNotice } : {}), ordinal: 0 },
    ],
  });

  it("accepts notice text that references declared slots", () => {
    const result = validateRoutineDefinition(bookingRoutine({ subject: "Booking: {{slot.name}}", intro: "Guest {{ slot.name }} booked." }));

    expect(result.diagnostics).toEqual([]);
  });

  it("flags an undeclared slot in the subject or intro at the notice field it appears in", () => {
    const result = validateRoutineDefinition(bookingRoutine({ subject: "Booking: {{slot.room}}", intro: "Arrives {{slot.arrival}}." }));

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "referenced_undeclared_slot", location: "step:done.operatorNotice.subject" }),
      expect.objectContaining({ code: "referenced_undeclared_slot", location: "step:done.operatorNotice.intro" }),
    ]));
  });

  it("treats a malformed token as plain text, the way instruction validation does", () => {
    const result = validateRoutineDefinition(bookingRoutine({ subject: "Booking {{slot.}} {{slot name}}", intro: "{{slot.name" }));

    expect(result.diagnostics).toEqual([]);
  });
});

describe("validateRoutineDefinition operator notice reply-to", () => {
  // A gift booking collects two addresses, and a text field keyed `email` that holds no address.
  const giftRoutine = (replyToSlot: string): RoutineDefinition => ({
    ...definitionWithTool(null),
    slots: [
      { stableSlotId: "slot_buyer", key: "buyer_email", type: "email", required: true, description: null, ordinal: 0 },
      { stableSlotId: "slot_recipient", key: "recipient_email", type: "email", required: true, description: null, ordinal: 1 },
      { stableSlotId: "slot_email", key: "email", type: "text", required: false, description: null, ordinal: 2 },
    ],
    steps: [
      { stableStepId: "ask", kind: "chat", instruction: "Ask for {{slot.buyer_email}}, {{slot.recipient_email}} and {{slot.email}}.", toolRef: null, ordinal: 0, metadata: {} },
    ],
    transitions: [{ fromStep: "ask", toRef: "done", guardKind: "default", guardText: null, ordinal: 0 }],
    terminals: [
      { stableStepId: "done", kind: "complete", instruction: null, operatorNotice: { subject: null, intro: null, replyToSlot }, ordinal: 0 },
    ],
  });

  it("accepts a reply-to that names any of the routine's email fields, the second one included", () => {
    expect(validateRoutineDefinition(giftRoutine("recipient_email")).diagnostics).toEqual([]);
    expect(validateRoutineDefinition(giftRoutine("buyer_email")).diagnostics).toEqual([]);
  });

  it("refuses a text field as the reply-to, even one keyed email, and says to pick an email field", () => {
    const result = validateRoutineDefinition(giftRoutine("email"));

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "operator_notice_reply_to_slot_invalid", location: "step:done.operatorNotice.replyToSlot" }),
    ]);
    expect(result.diagnostics[0].message).toContain("\"email\"");
    expect(result.diagnostics[0].message).toContain("email field");
  });

  it("refuses a reply-to that names a field the routine does not declare, with its own message", () => {
    const undeclared = validateRoutineDefinition(giftRoutine("guest_email"));
    const notEmail = validateRoutineDefinition(giftRoutine("email"));

    expect(undeclared.diagnostics).toEqual([
      expect.objectContaining({ code: "operator_notice_reply_to_slot_invalid", location: "step:done.operatorNotice.replyToSlot" }),
    ]);
    expect(undeclared.diagnostics[0].message).toContain("guest_email");
    expect(undeclared.diagnostics[0].message).not.toEqual(notEmail.diagnostics[0].message);
  });

  it("refuses a sensitive email field as the reply-to, since its address never leaves the conversation", () => {
    const routine = giftRoutine("recipient_email");
    const result = validateRoutineDefinition({
      ...routine,
      slots: routine.slots.map((slot) => slot.key === "recipient_email" ? { ...slot, sensitivity: "sensitive" as const } : slot),
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "operator_notice_reply_to_slot_invalid", location: "step:done.operatorNotice.replyToSlot" }),
    ]);
    expect(result.diagnostics[0].message).toContain("sensitive");
  });

  it("counts the reply-to as a use of its field", () => {
    const routine = giftRoutine("recipient_email");
    const result = validateRoutineDefinition({
      ...routine,
      steps: [{ ...routine.steps[0], instruction: "Ask for {{slot.buyer_email}} and {{slot.email}}." }],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it("names the rule in the safe diagnostic an external caller sees", () => {
    const safe = toSafeRoutineValidationDiagnostic({ code: "operator_notice_reply_to_slot_invalid", location: "step:done.operatorNotice.replyToSlot" });

    expect(safe.message).not.toBe("The routine structure is not valid for serving.");
  });
});

describe("validateRoutineDefinition operator notice skill", () => {
  const notifySkill = (skillName: string): SkillAuthoringDescriptor => ({ ...descriptor(skillName, []), category: "notify" });
  const routineNamingSkill = (
    kind: "complete" | "handoff",
    skillName: string,
  ): RoutineDefinition => ({
    ...definitionWithTool(null),
    steps: [{ stableStepId: "ask", kind: "chat", instruction: "Ask what they need.", toolRef: null, ordinal: 0, metadata: {} }],
    transitions: [{ fromStep: "ask", toRef: "done", guardKind: "default", guardText: null, ordinal: 0 }],
    terminals: [{ stableStepId: "done", kind, instruction: null, operatorNotice: { subject: null, intro: null, skillName }, ordinal: 0 }],
  });

  it("accepts a notice sent with one of the agent's notify skills", () => {
    const result = validateRoutineDefinition(routineNamingSkill("handoff", "notify_bookings"), {
      skillDescriptors: descriptors(notifySkill("notify_bookings")),
    });

    expect(result.diagnostics).toEqual([]);
  });

  it("flags a notice sent with a skill the agent does not have as a notify skill", () => {
    const result = validateRoutineDefinition(routineNamingSkill("complete", "notify_bookings"), {
      skillDescriptors: descriptors(notifySkill("contact_human")),
    });

    expect(result.ok).toBe(false);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: "operator_notice_skill_unavailable", location: "step:done.operatorNotice.skillName" }),
    ]);
    expect(result.diagnostics[0].message).toContain("notify_bookings");
  });

  it("flags a notice sent with a skill that is not a notify skill, with its own message", () => {
    const missing = validateRoutineDefinition(routineNamingSkill("handoff", "order.lookup"), { skillDescriptors: descriptors() });
    const wrongKind = validateRoutineDefinition(routineNamingSkill("handoff", "order.lookup"), {
      skillDescriptors: descriptors(descriptor("order.lookup", [])),
    });

    expect(wrongKind.diagnostics).toEqual([
      expect.objectContaining({ code: "operator_notice_skill_unavailable", location: "step:done.operatorNotice.skillName" }),
    ]);
    expect(wrongKind.diagnostics[0].message).not.toEqual(missing.diagnostics[0].message);
  });

  it("reports nothing without the agent's skill catalog, so a pinned revision still compiles", () => {
    expect(validateRoutineDefinition(routineNamingSkill("handoff", "notify_bookings")).diagnostics).toEqual([]);
  });

  it("names the rule in the safe diagnostic an external caller sees", () => {
    const safe = toSafeRoutineValidationDiagnostic({ code: "operator_notice_skill_unavailable", location: "step:done.operatorNotice.skillName" });

    expect(safe.message).not.toBe("The routine structure is not valid for serving.");
  });
});

describe("toSafeRoutineValidationDiagnostic", () => {
  it("names the rule and the slot for a declared-but-unused slot, not a generic fallback", () => {
    // Issue #1371: the operator got a bare `invalid_arguments` with no way to tell which rule
    // fired or which slot it named. `location` already carries the slot key safely (it is a
    // structural identifier, not authored free text), so the safe message should too.
    const safe = toSafeRoutineValidationDiagnostic({ code: "declared_unused_slot", location: "slot:phone" });

    expect(safe.code).toBe("declared_unused_slot");
    expect(safe.location).toBe("slot:phone");
    expect(safe.message).toMatch(/phone/);
    expect(safe.message).not.toBe("The routine structure is not valid for serving.");
  });

  it("still falls back to the generic message for a code with no dedicated mapping", () => {
    const safe = toSafeRoutineValidationDiagnostic({ code: "unreachable_step", location: "step:foo" });

    expect(safe.message).toBe("The routine structure is not valid for serving.");
  });
});
