import { z } from "zod";

import type { RoutineDefinition } from "./domain.js";
import { collectContextVariableRefs, presentBindingOf, routineExposureToolNamePattern, routineValidationCodes, type RoutineValidationCode } from "@radioso/routine-definition";
import type { SkillAuthoringDescriptor, SkillAuthoringInput } from "../skills/public.js";
import type { AvailableContextVariable, ContextVariableValueType } from "../context-variables/public.js";
import { consentDiagnostics, safeConsentValidationMessages } from "./consentValidation.js";
import { presentBindingDiagnostics, safePresentBindingValidationMessages } from "./presentBindingValidation.js";
import { safeSaveTargetValidationMessages, saveTargetDiagnostics } from "./saveTargetValidation.js";
import { safeSlotFilledGuardValidationMessages, slotFilledGuardDiagnostics } from "./slotFilledGuardValidation.js";
import { draftingCheckDiagnostics, type RoutineDraftingChecks } from "./draftingChecks.js";
import { reservedRoutineToolNames } from "./exposure/reservedToolNames.js";
import { analyzeGuaranteedVariablesOnEntry } from "./variablePopulation.js";
import { reachableNodeIds } from "./routineReachability.js";

export { routineValidationCodes, type RoutineValidationCode };

type AssignmentEntry = { stepId: string; outputKey: string; target: string };

/**
 * Whether a skill step's output is a list, by the step and output name, from the skill catalog.
 * Without a catalog nothing is known to be a list, as on the compile path.
 */
const listOutputReader = (
  steps: ReadonlyArray<RoutineDefinition["steps"][number]>,
  skillDescriptors: ReadonlyMap<string, SkillAuthoringDescriptor> | undefined,
): ((entry: AssignmentEntry) => boolean) => {
  const toolRefByStep = new Map(steps.map((step) => [step.stableStepId, step.toolRef]));
  return (entry) => {
    const toolRef = toolRefByStep.get(entry.stepId);
    const output = toolRef ? skillDescriptors?.get(toolRef)?.outputs.find((candidate) => candidate.name === entry.outputKey) : undefined;
    return output?.type === "list";
  };
};

/**
 * A step or ending that writes `{{slot.<name>}}` for a variable only a skill step's outputs set
 * reads it as text once that step has run. Like a required input bound to a variable not yet set
 * (`unsatisfiable_required_input`), a reference no way to the node guarantees renders empty; a
 * list renders as nothing a visitor can read, and is shown as cards or checked in a rule instead.
 */
const assignedVariableReferenceDiagnostics = (
  nodes: ReadonlyArray<{ stableStepId: string; instruction: string | null }>,
  assignments: readonly AssignmentEntry[],
  context: {
    slotKeys: ReadonlySet<string>;
    guaranteedVariablesOnEntry: ReadonlyMap<string, ReadonlySet<string>>;
    listOutputsOf: (entry: AssignmentEntry) => boolean;
  },
): RoutineValidationDiagnostic[] => {
  const assignedOnly = new Set(assignments.map((entry) => entry.target).filter((name) => !context.slotKeys.has(name)));
  const lists = new Set(assignments.filter(context.listOutputsOf).map((entry) => entry.target));
  return nodes.flatMap((node) => {
    const location = `step:${node.stableStepId}.instruction`;
    const guaranteed = context.guaranteedVariablesOnEntry.get(node.stableStepId) ?? new Set<string>();
    return [...new Set(collectSlotReferences(node.instruction))].filter((key) => assignedOnly.has(key)).flatMap((key) => [
      ...(lists.has(key)
        ? [{
            code: "referenced_list_variable" as const,
            location,
            message: `referenced list variable: "${node.stableStepId}" writes "${key}", which a skill step sets from a list, into its text; show it as cards or check it in a rule.`,
          }]
        : []),
      ...(guaranteed.has(key)
        ? []
        : [{
            code: "referenced_variable_not_guaranteed" as const,
            location,
            message: `referenced variable not guaranteed: "${node.stableStepId}" writes "${key}" into its text, but not every way to it runs the skill step that sets it first.`,
          }]),
    ]);
  });
};

const formatKnownStepList = (stepIds: ReadonlySet<string>): string => {
  const ids = [...stepIds].slice(0, 10);
  return ids.length > 0 ? ids.join(", ") : "none";
};

export interface RoutineValidationDiagnostic {
  code: RoutineValidationCode;
  location: string;
  message: string;
}

interface SafeRoutineValidationDiagnostic {
  readonly code: string;
  readonly location: string;
  readonly message: string;
}

const DECLARED_UNUSED_SLOT_LOCATION_PREFIX = "slot:";

/**
 * A slot key is an author-chosen identifier (`slotKeyPattern`: `[A-Za-z_][A-Za-z0-9_]*`, bounded
 * length) -- schema-shaped, not authored free text -- and this diagnostic's `location` already
 * carries it unfiltered. Naming it in the message too means a caller that renders only the message
 * (not the structured `location`) still learns which slot to fix, instead of just that some
 * unspecified slot failed.
 */
const declaredUnusedSlotMessage = (location: string): string => {
  const key = location.startsWith(DECLARED_UNUSED_SLOT_LOCATION_PREFIX) ? location.slice(DECLARED_UNUSED_SLOT_LOCATION_PREFIX.length) : null;
  return key
    ? `Slot "${key}" is declared but not referenced by any step or terminal instruction. Reference it as {{slot.${key}}} where it belongs, or remove the slot declaration.`
    : "A declared slot is not referenced by any step or terminal instruction.";
};

const safeRoutineValidationMessages: Partial<Record<RoutineValidationCode, string | ((location: string) => string)>> = {
  node_id_collision: "A step or terminal identifier is used more than once.",
  missing_terminal: "The routine needs at least one terminal.",
  declared_unused_slot: declaredUnusedSlotMessage,
  operator_notice_skill_unavailable: "An ending's operator notice is sent with a skill that is not one of this agent's enabled notify skills.",
  operator_notice_reply_to_slot_invalid: "An ending's operator notice sends replies to a field that is not one of this routine's email fields, or to one marked sensitive.",
  context_variable_option_not_accepted: "A Choice attribute is bound to a skill input that does not accept every one of its option keys.",
  ...safeConsentValidationMessages,
  ...safePresentBindingValidationMessages,
  ...safeSaveTargetValidationMessages,
  ...safeSlotFilledGuardValidationMessages,
};

const replyToSlotInvalidMessage = (
  endingId: string,
  replyToSlot: string,
  replySlot: RoutineDefinition["slots"][number] | undefined,
): string => {
  const prefix = `operator notice reply-to invalid: ending "${endingId}" sends replies to "${replyToSlot}"`;
  if (!replySlot) {
    return `${prefix}, which this routine does not collect. Choose one of its email fields, or no reply-to.`;
  }
  if (replySlot.type !== "email") {
    return `${prefix}, which is a ${replySlot.type} field. Choose an email field, or no reply-to.`;
  }
  return `${prefix}, which is marked sensitive, so its address never leaves the conversation. Choose an email field that is not sensitive, or no reply-to.`;
};

/** External diagnostic DTO: preserves only structural location, never authored validation text. */
export const toSafeRoutineValidationDiagnostic = (diagnostic: { readonly code: string; readonly location: string }): SafeRoutineValidationDiagnostic => {
  const location = diagnostic.location.slice(0, 240);
  const entry = safeRoutineValidationMessages[diagnostic.code as RoutineValidationCode];
  const message = typeof entry === "function" ? entry(location) : entry ?? "The routine structure is not valid for serving.";
  return { code: diagnostic.code, location, message };
};

export interface RoutineValidationResult {
  ok: boolean;
  diagnostics: RoutineValidationDiagnostic[];
}

/** A `RoutineValidationResult` as the authoring endpoints return it, for a caller that stores or replays one. */
export const routineValidationResultSchema = z.object({
  ok: z.boolean(),
  diagnostics: z.array(z.object({
    code: z.enum(routineValidationCodes),
    location: z.string(),
    message: z.string(),
  })),
}) satisfies z.ZodType<RoutineValidationResult>;

export interface RoutineValidationContext {
  availableSkillNames?: ReadonlySet<string>;
  skillDescriptors?: ReadonlyMap<string, SkillAuthoringDescriptor>;
  availableContextVariables?: ReadonlyMap<string, AvailableContextVariable>;
  /**
   * The attributes a slot's save target (#1884) is checked against when they are not
   * `availableContextVariables`: the publish gate passes the candidate's own, so a release never
   * saves to an attribute it does not keep, without re-running the other context-variable rules.
   */
  saveTargetAttributes?: ReadonlyMap<string, AvailableContextVariable>;
  /**
   * The agent's default language. The consent rules (#1544) run only when it is given: authoring
   * and the publish gate pass it, the compile path does not, so a published revision always
   * compiles.
   */
  agentDefaultLocale?: string;
  /**
   * Set by the compile path only. Everywhere else a `slot_filled` guard that waits for nothing (it
   * names no slot and its step collects no required one) is a diagnostic, so a draft is repaired and
   * a release refused. A revision published before that rule may still hold one; it compiles to a
   * guard that never passes, as it always has.
   */
  acceptDeadSlotFilledGuards?: boolean;
  /**
   * Set by the routine drafter only. Also runs the checks that judge a fresh draft but not a stored
   * routine (`draftingChecks.ts`): a `slot_filled` guard waiting for a slot no step asks for, which
   * a stored routine can have filled from the message that starts it or from an invocation's input,
   * and, when the draft was asked to, an ending that hands off. The release gate, serving and the
   * editor never set this.
   */
  draftingChecks?: RoutineDraftingChecks;
}

const slotReferencePattern = /\{\{\s*slot\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/gu;

const collectSlotReferences = (text: string | null | undefined): string[] =>
  text
    ? [...text.matchAll(slotReferencePattern)].map((match) => match[1]).filter(Boolean)
    : [];

const metadataAttemptLimit = (metadata: Record<string, unknown>): number | null =>
  typeof metadata.attemptLimit === "number" && Number.isInteger(metadata.attemptLimit) && metadata.attemptLimit > 0
    ? metadata.attemptLimit
    : null;

const isBackEdge = (
  transition: RoutineDefinition["transitions"][number],
  stepOrdinalById: ReadonlyMap<string, number>,
): boolean => {
  const fromOrdinal = stepOrdinalById.get(transition.fromStep);
  const toOrdinal = stepOrdinalById.get(transition.toRef);
  return fromOrdinal !== undefined && toOrdinal !== undefined && toOrdinal <= fromOrdinal;
};

// A field guard's operator must fit the variable's type: relative-date ops need a date,
// numeric comparisons need a number, boolean checks need a boolean. The rest apply to any
// scalar; an item (#1763) is only present or absent.
const isFieldOpCompatible = (op: string, slotType: string): boolean => {
  if (slotType === "item") return op === "is_present" || op === "is_absent";
  if (op === "older_than" || op === "within") return slotType === "date";
  if (op === "gt" || op === "gte" || op === "lt" || op === "lte") return slotType === "number";
  if (op === "is_true" || op === "is_false") return slotType === "boolean";
  return true;
};

const expectedRuntimeType = (inputType: SkillAuthoringInput["type"]): "string" | "number" | "boolean" => {
  if (inputType === "number") return "number";
  if (inputType === "boolean") return "boolean";
  return "string";
};

/**
 * The skill kinds whose executor coerces each input to its declared type and fails closed: a value
 * that does not fit settles `invalid_input`, a missing one `missing_input` or `unverified`, and
 * nothing is sent. Their text inputs take any scalar slot, and a required input bound to a context
 * variable is checked when the skill runs rather than refused when the routine is saved.
 */
const coercingSkillCategories: ReadonlySet<SkillAuthoringDescriptor["category"]> = new Set(["api_request"]);

const isSlotTypeCompatibleWithInput = (
  slotType: RoutineDefinition["slots"][number]["type"],
  inputType: SkillAuthoringInput["type"],
  category: SkillAuthoringDescriptor["category"],
): boolean => {
  // A picked card is never a typed input's value.
  if (slotType === "item") return false;
  if (inputType === "text" && coercingSkillCategories.has(category)) return true;
  if (inputType === "number") return slotType === "number";
  if (inputType === "boolean") return slotType === "boolean";
  return slotType === "text" || slotType === "email" || slotType === "date";
};

const isContextVariableTypeCompatibleWithInput = (
  valueType: ContextVariableValueType,
  inputType: SkillAuthoringInput["type"],
): boolean => {
  switch (valueType) {
    case "json":
      return true;
    // An enum value is an option key: text, or a choice from an enum input.
    case "enum":
      return inputType === "text" || inputType === "enum";
    case "boolean":
    case "number":
      return inputType === valueType;
    // An ISO calendar date is also text.
    case "date":
      return inputType === "date" || inputType === "text";
    case "string":
      return inputType === "text" || inputType === "email" || inputType === "date" || inputType === "enum";
  }
};

/**
 * The keys of an enum variable that a choice input bound to it does not accept. Every key counts,
 * archived ones too, because a value that already holds an archived key keeps it.
 */
const optionKeysOutsideInput = (variable: AvailableContextVariable, input: SkillAuthoringInput): string[] => {
  if (variable.valueType !== "enum" || input.type !== "enum" || !input.enumValues) return [];
  const accepted = new Set(input.enumValues);
  return (variable.optionKeys ?? []).filter((key) => !accepted.has(key));
};

const parsePositiveInteger = (value: string | null): number | null => {
  if (!value) {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 && String(parsed) === value.trim() ? parsed : null;
};

// The ONLY decision path resume populates is `<captureKey>.id` (the chosen option id);
// resume writes `{ id, payload }` under the capture key, so any other `<captureKey>.*`
// ref (e.g. a typo'd `.foo`) resolves to undefined and the branch can never fire. Exempt
// only the exact `.id` ref from the declared-variable check; everything else stays unknown.
const approvalDecisionRef = (captureKey: string): string => `${captureKey}.id`;

const isApprovalDecisionFieldRef = (
  transition: RoutineDefinition["transitions"][number],
  stepById: ReadonlyMap<string, RoutineDefinition["steps"][number]>,
): boolean => {
  const fromStep = stepById.get(transition.fromStep);
  return fromStep?.kind === "approval" &&
    Boolean(fromStep.captureKey) &&
    transition.fieldRef === approvalDecisionRef(fromStep.captureKey as string);
};

export const validateRoutineDefinition = (
  definition: RoutineDefinition,
  context: RoutineValidationContext = {},
): RoutineValidationResult => {
  const diagnostics: RoutineValidationDiagnostic[] = [];
  const steps = [...definition.steps].sort((left, right) => left.ordinal - right.ordinal);
  const terminals = [...definition.terminals].sort((left, right) => left.ordinal - right.ordinal);
  const stepIds = new Set(steps.map((step) => step.stableStepId));
  const stepById = new Map(steps.map((step) => [step.stableStepId, step]));
  const stepOrdinalById = new Map(steps.map((step) => [step.stableStepId, step.ordinal]));
  const terminalIds = new Set(terminals.map((terminal) => terminal.stableStepId));
  const nodeIds = new Set([...stepIds, ...terminalIds]);
  // Every step and terminal shares one id namespace: a duplicate would make transitions to that
  // id ambiguous and the compiler emit two nodes with the same id. The Sets above silently
  // collapse duplicates, so detect them from the raw id lists before anything relies on the Sets.
  const seenNodeIds = new Set<string>();
  const collidedNodeIds = new Set<string>();
  for (const id of [...steps.map((step) => step.stableStepId), ...terminals.map((terminal) => terminal.stableStepId)]) {
    if (seenNodeIds.has(id)) {
      collidedNodeIds.add(id);
    }
    seenNodeIds.add(id);
  }
  for (const id of collidedNodeIds) {
    diagnostics.push({
      code: "node_id_collision",
      location: `node:${id}`,
      message: `node id collision: id "${id}" is used by more than one step or terminal; each step and terminal must have a unique id.`,
    });
  }
  const availableSkillNames = context.availableSkillNames ?? (
    context.skillDescriptors ? new Set(context.skillDescriptors.keys()) : undefined
  );
  const slotKeys = new Set(definition.slots.map((slot) => slot.key));
  const slotByKey = new Map(definition.slots.map((slot) => [slot.key, slot]));
  const outputAssignmentEntries = steps.flatMap((step) =>
    Object.entries(step.metadata.outputAssignments ?? {}).map(([outputKey, target]) => ({
      stepId: step.stableStepId,
      outputKey,
      target,
    }))
  );
  const outputAssignmentTargetsByName = new Map<string, typeof outputAssignmentEntries>();
  for (const entry of outputAssignmentEntries) {
    outputAssignmentTargetsByName.set(entry.target, [
      ...(outputAssignmentTargetsByName.get(entry.target) ?? []),
      entry,
    ]);
  }
  // The routine's variable namespace: customer-collected slots plus skill-output
  // assignments. A `variableRef` binding may only point into this set.
  const knownVariableNames = new Set<string>([
    ...slotKeys,
    ...outputAssignmentEntries.map((entry) => entry.target),
  ]);
  const guaranteedVariablesOnEntry = analyzeGuaranteedVariablesOnEntry(definition);

  if (terminals.length === 0) {
    diagnostics.push({
      code: "missing_terminal",
      location: `routine:${definition.name}`,
      message: `missing terminal: routine "${definition.name}" must declare at least one terminal.`,
    });
  }

  // A disabled exposure block is inert: it only keeps a tool name that may already be frozen
  // by a published revision (exposureSnapshotRules.ts), so nothing about it can break a turn.
  if (definition.exposure?.enabled) {
    const toolName = definition.exposure.toolName;
    if (!routineExposureToolNamePattern.test(toolName)) {
      diagnostics.push({
        code: "exposure_tool_name_invalid",
        location: "exposure.toolName",
        message: `invalid tool name: "${toolName}" must be 2-63 characters of lower-case letters, digits, and underscores, starting with a letter.`,
      });
    } else if (reservedRoutineToolNames.has(toolName)) {
      diagnostics.push({
        code: "exposure_tool_name_reserved",
        location: "exposure.toolName",
        message: `reserved tool name: "${toolName}" is a built-in tool of the agent surface; choose another name.`,
      });
    }
    if (definition.activation.gateRef) {
      diagnostics.push({
        code: "exposure_requires_ungated_activation",
        location: "exposure.enabled",
        message: `exposure requires ungated activation: routine "${definition.name}" has an activation gate, and a tool call would bypass it; remove the gate or keep the routine reachable through conversation only.`,
      });
    }
  }

  if (definition.completionExport?.enabled && definition.completionExport.destinationRef.trim().length === 0) {
    diagnostics.push({
      code: "completion_export_missing_destination",
      location: "completionExport.destinationRef",
      message: "completion export missing destination: enabled completion export must reference a webhook destination.",
    });
  }

  for (const step of steps) {
    // A `{{context.<name>}}` in the instruction reads a context variable at runtime; the
    // name must be one the agent actually has, else the step silently reads nothing.
    if (context.availableContextVariables) {
      for (const name of collectContextVariableRefs(step.instruction)) {
        if (!context.availableContextVariables.has(name)) {
          diagnostics.push({
            code: "unknown_context_variable",
            location: `step:${step.stableStepId}.instruction`,
            message: `unknown context variable: step "${step.stableStepId}" references context variable "${name}", which is not available to this agent.`,
          });
        }
      }
    }
    // A tool step compiles to a skill step dispatched through the shared
    // skill-executor port (see RoutineSkillExecutorDispatcher); it must name the
    // authored skill it invokes — an unbound tool step is the dangling case.
    if (step.kind === "tool" && !step.toolRef) {
      diagnostics.push({
        code: "dangling_action_reference",
        location: `step:${step.stableStepId}`,
        message: `dangling action reference: step "${step.stableStepId}" is a tool step but has no tool reference.`,
      });
    } else if (
      step.kind === "tool" &&
      availableSkillNames &&
      step.toolRef &&
      !availableSkillNames.has(step.toolRef)
    ) {
      diagnostics.push({
        code: "unknown_skill",
        location: `step:${step.stableStepId}`,
        message: `unknown skill: tool step "${step.stableStepId}" references "${step.toolRef}", but that skill is not available to this agent.`,
      });
    }
    if (step.kind === "action" && !step.actionType) {
      diagnostics.push({
        code: "dangling_action_reference",
        location: `step:${step.stableStepId}`,
        message: `dangling action reference: step "${step.stableStepId}" is an action step but has no action type.`,
      });
    }
    if (step.kind === "approval" && step.captureKey) {
      const decisionRef = approvalDecisionRef(step.captureKey);
      const outgoingTransitions = definition.transitions.filter((transition) => transition.fromStep === step.stableStepId);
      for (const transition of outgoingTransitions) {
        if (transition.guardKind === "llm") {
          diagnostics.push({
            code: "approval_step_llm_edge",
            location: `step:${step.stableStepId}`,
            message: `approval step llm edge: approval step "${step.stableStepId}" must branch with deterministic decision guards.`,
          });
        }
      }
      // The decision edges branch on the chosen option id via `<captureKey>.id == <optionId>`.
      const decisionEdges = outgoingTransitions.filter(
        (transition) => transition.guardKind === "field" && transition.fieldRef === decisionRef && transition.fieldOp === "equals",
      );
      if (decisionEdges.length === 0) {
        diagnostics.push({
          code: "approval_step_no_decision_edge",
          location: `step:${step.stableStepId}`,
          message: `approval step no decision edge: approval step "${step.stableStepId}" must branch on "${decisionRef}".`,
        });
      }
      const optionIds = new Set((step.options ?? []).map((option) => option.id));
      // An edge whose value is not a declared option can never match → dead branch.
      for (const edge of decisionEdges) {
        const value = typeof edge.fieldValue === "string" ? edge.fieldValue : null;
        if (value === null || !optionIds.has(value)) {
          diagnostics.push({
            code: "approval_step_unknown_option",
            location: `transition:${edge.fromStep}->${edge.toRef}`,
            message: `approval step unknown option: decision edge on "${decisionRef}" compares to "${value ?? edge.fieldValue ?? ""}", which is not a declared option of step "${step.stableStepId}".`,
          });
        }
      }
      // A declared option with no edge is unreachable → the chosen outcome falls through.
      const branchedValues = new Set(
        decisionEdges
          .map((edge) => (typeof edge.fieldValue === "string" ? edge.fieldValue : null))
          .filter((value): value is string => value !== null),
      );
      for (const option of step.options ?? []) {
        if (!branchedValues.has(option.id)) {
          diagnostics.push({
            code: "approval_step_unreachable_option",
            location: `step:${step.stableStepId}`,
            message: `approval step unreachable option: option "${option.id}" of step "${step.stableStepId}" has no decision edge on "${decisionRef}".`,
          });
        }
      }
    }
  }

  for (const entry of outputAssignmentEntries) {
    if (slotKeys.has(entry.target)) {
      diagnostics.push({
        code: "variable_name_collision",
        location: `step:${entry.stepId}.outputAssignments.${entry.outputKey}`,
        message: `variable name collision: output assignment target "${entry.target}" collides with a declared slot key.`,
      });
    }
    const duplicateEntries = outputAssignmentTargetsByName.get(entry.target) ?? [];
    if (duplicateEntries.length > 1) {
      diagnostics.push({
        code: "variable_name_collision",
        location: `step:${entry.stepId}.outputAssignments.${entry.outputKey}`,
        message: `variable name collision: output assignment target "${entry.target}" is assigned by multiple tool outputs.`,
      });
    }
  }

  if (context.skillDescriptors) {
    for (const step of steps) {
      if (step.kind !== "tool" || !step.toolRef) {
        continue;
      }
      const descriptor = context.skillDescriptors.get(step.toolRef);
      if (!descriptor) {
        continue;
      }
      const inputsByKey = new Map(descriptor.inputs.map((input) => [input.key, input]));
      const inputBindings = step.metadata.inputBindings ?? {};
      for (const [inputKey, binding] of Object.entries(inputBindings)) {
        const input = inputsByKey.get(inputKey);
        if (!input) {
          diagnostics.push({
            code: "unknown_input_binding",
            location: `step:${step.stableStepId}.inputBindings.${inputKey}`,
            message: `unknown input binding: skill "${step.toolRef}" does not declare an input named "${inputKey}".`,
          });
          continue;
        }
        const expectedType = expectedRuntimeType(input.type);
        if (binding.kind === "literal") {
          const literalType = typeof binding.value;
          const enumAllowed = input.type !== "enum" || !input.enumValues || input.enumValues.includes(String(binding.value));
          if (literalType !== expectedType || !enumAllowed) {
            diagnostics.push({
              code: "input_type_mismatch",
              location: `step:${step.stableStepId}.inputBindings.${inputKey}`,
              message: `input type mismatch: binding for "${inputKey}" must be a ${input.type} value accepted by skill "${step.toolRef}".`,
            });
          }
        } else if (binding.kind === "contextVariableRef") {
          const contextVariable = context.availableContextVariables?.get(binding.contextVariable);
          if (context.availableContextVariables && !contextVariable) {
            diagnostics.push({
              code: "unknown_context_variable",
              location: `step:${step.stableStepId}.inputBindings.${inputKey}`,
              message: `unknown context variable: binding for "${inputKey}" references context variable "${binding.contextVariable}", which is not available to this agent.`,
            });
          } else if (contextVariable && !isContextVariableTypeCompatibleWithInput(contextVariable.valueType, input.type)) {
            diagnostics.push({
              code: "input_type_mismatch",
              location: `step:${step.stableStepId}.inputBindings.${inputKey}`,
              message: `input type mismatch: context variable "${binding.contextVariable}" has type ${contextVariable.valueType}, but skill "${step.toolRef}" input "${inputKey}" expects ${input.type}.`,
            });
          } else if (contextVariable) {
            const refused = optionKeysOutsideInput(contextVariable, input);
            if (refused.length > 0) {
              diagnostics.push({
                code: "context_variable_option_not_accepted",
                location: `step:${step.stableStepId}.inputBindings.${inputKey}`,
                message: `context variable option not accepted: context variable "${binding.contextVariable}" can hold ${refused.map((key) => `"${key}"`).join(", ")}, which skill "${step.toolRef}" input "${inputKey}" does not accept. Add the key to the input's choices, or bind another attribute.`,
              });
            }
          }
        } else if (binding.kind === "variableRefs") {
          // Joined slots arrive as one line of free text (#1821): only a text input takes them (an
          // email or date input also expects a string, but no joined line is one), and each slot is
          // checked as a single-slot binding would be, except that any scalar slot joins.
          if (input.type !== "text") {
            diagnostics.push({
              code: "input_type_mismatch",
              location: `step:${step.stableStepId}.inputBindings.${inputKey}`,
              message: `input type mismatch: joined variables arrive as text, but skill "${step.toolRef}" input "${inputKey}" expects ${input.type}.`,
            });
          }
          for (const ref of binding.refs) {
            if (!knownVariableNames.has(ref)) {
              diagnostics.push({
                code: "unknown_variable_ref",
                location: `step:${step.stableStepId}.inputBindings.${inputKey}`,
                message: `unknown variable reference: binding for "${inputKey}" references variable "${ref}", which is not a declared slot or skill-output assignment.`,
              });
            } else if (slotByKey.get(ref)?.type === "item") {
              diagnostics.push({
                code: "input_type_mismatch",
                location: `step:${step.stableStepId}.inputBindings.${inputKey}`,
                message: `input type mismatch: variable "${ref}" holds a picked card, which skill "${step.toolRef}" input "${inputKey}" cannot take.`,
              });
            }
          }
        } else if (!knownVariableNames.has(binding.ref)) {
          diagnostics.push({
            code: "unknown_variable_ref",
            location: `step:${step.stableStepId}.inputBindings.${inputKey}`,
            message: `unknown variable reference: binding for "${inputKey}" references variable "${binding.ref}", which is not a declared slot or skill-output assignment.`,
          });
        } else {
          const slot = slotByKey.get(binding.ref);
          if (slot && !isSlotTypeCompatibleWithInput(slot.type, input.type, descriptor.category)) {
            diagnostics.push({
              code: "input_type_mismatch",
              location: `step:${step.stableStepId}.inputBindings.${inputKey}`,
              message: `input type mismatch: variable "${binding.ref}" has type ${slot.type}, but skill "${step.toolRef}" input "${inputKey}" expects ${input.type}.`,
            });
          }
        }
      }
      const guaranteed = guaranteedVariablesOnEntry.get(step.stableStepId) ?? new Set<string>();
      for (const input of descriptor.inputs) {
        if (!input.required) {
          continue;
        }
        const binding = inputBindings[input.key];
        if (!binding) {
          diagnostics.push({
            code: "unsatisfiable_required_input",
            location: `step:${step.stableStepId}.inputBindings.${input.key}`,
            message: `unsatisfiable required input: skill "${step.toolRef}" requires input "${input.key}", but the routine does not bind it.`,
          });
        } else if (binding.kind === "contextVariableRef" && !coercingSkillCategories.has(descriptor.category)) {
          diagnostics.push({
            code: "unsatisfiable_required_input",
            location: `step:${step.stableStepId}.inputBindings.${input.key}`,
            message: `unsatisfiable required input: context variable "${binding.contextVariable}" is optional and is not guaranteed before step "${step.stableStepId}".`,
          });
        } else if (
          binding.kind === "variableRefs" &&
          binding.refs.some((ref) => knownVariableNames.has(ref)) &&
          !binding.refs.some((ref) => guaranteed.has(ref))
        ) {
          // Empty slots are skipped and an all-empty join is omitted, so a required input needs
          // one joined slot that is guaranteed; unknown refs are reported above.
          diagnostics.push({
            code: "unsatisfiable_required_input",
            location: `step:${step.stableStepId}.inputBindings.${input.key}`,
            message: `unsatisfiable required input: none of the variables ${binding.refs.map((ref) => `"${ref}"`).join(", ")} is guaranteed before step "${step.stableStepId}".`,
          });
        } else if (
          binding.kind === "variableRef" &&
          knownVariableNames.has(binding.ref) &&
          !guaranteed.has(binding.ref)
        ) {
          // An unknown ref is reported once by the per-binding `unknown_variable_ref`
          // check above; here we only flag a real variable that isn't guaranteed yet.
          diagnostics.push({
            code: "unsatisfiable_required_input",
            location: `step:${step.stableStepId}.inputBindings.${input.key}`,
            message: `unsatisfiable required input: variable "${binding.ref}" is not guaranteed before step "${step.stableStepId}".`,
          });
        }
      }
    }
  }

  for (const transition of definition.transitions) {
    if (!stepIds.has(transition.fromStep)) {
      diagnostics.push({
        code: "dangling_step_reference",
        location: `transition:${transition.fromStep}->${transition.toRef}`,
        message: `dangling step reference: transition starts at unknown step "${transition.fromStep}" - steps in this routine: ${formatKnownStepList(stepIds)}.`,
      });
    }
    if (!nodeIds.has(transition.toRef)) {
      diagnostics.push({
        code: "dangling_step_reference",
        location: `transition:${transition.fromStep}->${transition.toRef}`,
        message: `dangling step reference: transition points to unknown step or terminal "${transition.toRef}" - steps in this routine: ${formatKnownStepList(stepIds)}.`,
      });
    }
    // Conservative v1 loop safety: the bound must be on the back-edge itself,
    // not merely somewhere else in the cycle.
    if (isBackEdge(transition, stepOrdinalById) && transition.guardKind !== "counter") {
      diagnostics.push({
        code: "unbounded_back_edge",
        location: `transition:${transition.fromStep}->${transition.toRef}`,
        message: `unbounded back-edge: transition from "${transition.fromStep}" to "${transition.toRef}" targets an earlier-or-same step and must use a counter guard.`,
      });
    }
    if (transition.guardKind === "outcome") {
      const fromStep = stepById.get(transition.fromStep);
      if (fromStep && fromStep.kind !== "tool") {
        diagnostics.push({
          code: "outcome_guard_on_non_tool_step",
          location: `transition:${transition.fromStep}->${transition.toRef}`,
          message: `outcome guard on non-tool step: transition "${transition.fromStep}" to "${transition.toRef}" uses an outcome guard but does not leave a tool step.`,
        });
      }
      if (!transition.outcomeStatus && !transition.guardText) {
        diagnostics.push({
          code: "structured_guard_missing_parameter",
          location: `transition:${transition.fromStep}->${transition.toRef}`,
          message: `structured guard missing parameter: outcome guard from "${transition.fromStep}" must declare an outcome status.`,
        });
      }
    }
    if (transition.guardKind === "counter" && !transition.counterLimit && parsePositiveInteger(transition.guardText) === null) {
      diagnostics.push({
        code: "structured_guard_missing_parameter",
        location: `transition:${transition.fromStep}->${transition.toRef}`,
        message: `structured guard missing parameter: counter guard from "${transition.fromStep}" must declare a positive limit.`,
      });
    }
    if (transition.guardKind === "field") {
      const location = `transition:${transition.fromStep}->${transition.toRef}`;
      const op = transition.fieldOp;
      const opNeedsValue = op === "equals" || op === "not_equals" || op === "gt" || op === "gte" || op === "lt" || op === "lte" || op === "older_than" || op === "within";
      const opNeedsUnit = op === "older_than" || op === "within";
      if (!transition.fieldRef || !op) {
        diagnostics.push({
          code: "structured_guard_missing_parameter",
          location,
          message: `structured guard missing parameter: field guard from "${transition.fromStep}" must declare a field reference and operator.`,
        });
      } else if (opNeedsValue && (transition.fieldValue === null || transition.fieldValue === undefined)) {
        diagnostics.push({
          code: "structured_guard_missing_parameter",
          location,
          message: `structured guard missing parameter: field guard "${op}" from "${transition.fromStep}" must declare a value.`,
        });
      } else if (op === "in" && (!transition.fieldValues || transition.fieldValues.length === 0)) {
        diagnostics.push({
          code: "structured_guard_missing_parameter",
          location,
          message: `structured guard missing parameter: field guard "in" from "${transition.fromStep}" must declare a non-empty values list.`,
        });
      } else if (opNeedsUnit && !transition.fieldUnit) {
        diagnostics.push({
          code: "structured_guard_missing_parameter",
          location,
          message: `structured guard missing parameter: field guard "${op}" from "${transition.fromStep}" must declare a duration unit.`,
        });
      }
    }
  }

  const referencedSlotKeys = new Set<string>();
  for (const step of steps) {
    const boundSlot = presentBindingOf(step)?.slot;
    for (const key of [...collectSlotReferences(step.instruction), ...(boundSlot ? [boundSlot] : [])]) {
      referencedSlotKeys.add(key);
    }
  }
  for (const transition of definition.transitions) {
    for (const key of collectSlotReferences(transition.guardText)) {
      referencedSlotKeys.add(key);
    }
    if (transition.guardKind === "field" && transition.fieldRef) {
      const slot = slotByKey.get(transition.fieldRef);
      if (
        !knownVariableNames.has(transition.fieldRef) &&
        !isApprovalDecisionFieldRef(transition, stepById)
      ) {
        // Honest provenance: a "decided in code" branch must reference a real variable,
        // not a name nothing provides (else it silently never fires at runtime).
        diagnostics.push({
          code: "field_guard_unknown_reference",
          location: `transition:${transition.fromStep}->${transition.toRef}`,
          message: `field guard references "${transition.fieldRef}", which is not a declared variable.`,
        });
      } else if (slot) {
        // A field guard's reference is a slot reference too (it branches on the value).
        referencedSlotKeys.add(transition.fieldRef);
        if (transition.fieldOp && !isFieldOpCompatible(transition.fieldOp, slot.type)) {
          diagnostics.push({
            code: "field_guard_incompatible_type",
            location: `transition:${transition.fromStep}->${transition.toRef}`,
            message: `field guard "${transition.fieldOp}" cannot apply to the ${slot.type} variable "${transition.fieldRef}".`,
          });
        }
      }
    }
  }

  for (const step of steps) {
    if (step.kind !== "action") {
      continue;
    }
    const hasReachableFollowUp = definition.transitions.some((transition) =>
      transition.fromStep === step.stableStepId && nodeIds.has(transition.toRef)
    );
    if (!hasReachableFollowUp) {
      diagnostics.push({
        code: "missing_action_follow_up",
        location: `step:${step.stableStepId}`,
        message: `missing action follow-up: action step "${step.stableStepId}" must declare an outgoing transition to another step or terminal.`,
      });
    }
  }
  for (const terminal of terminals) {
    for (const key of collectSlotReferences(terminal.instruction)) {
      referencedSlotKeys.add(key);
    }
    // An operator notice reads collected values; it never collects one. A reference to a slot
    // the routine does not declare would always render as a blank, so it is reported at the
    // notice field it appears in rather than at the slot.
    for (const field of ["subject", "intro"] as const) {
      for (const key of collectSlotReferences(terminal.operatorNotice?.[field])) {
        if (slotKeys.has(key)) {
          referencedSlotKeys.add(key);
          continue;
        }
        diagnostics.push({
          code: "referenced_undeclared_slot",
          location: `step:${terminal.stableStepId}.operatorNotice.${field}`,
          message: `referenced-but-undeclared slot: the operator notice ${field} of ending "${terminal.stableStepId}" references "${key}", which is not declared.`,
        });
      }
    }
    // Replies go to the address in the field the author chose. Only an email field qualifies: its
    // collected value is checked as an address, and a reply sent anywhere else reaches a stranger.
    // A sensitive field never leaves the conversation, so its address cannot take replies either.
    const replyToSlot = terminal.operatorNotice?.replyToSlot;
    if (replyToSlot) {
      const replySlot = slotByKey.get(replyToSlot);
      if (replySlot?.type === "email" && replySlot.sensitivity !== "sensitive") {
        referencedSlotKeys.add(replyToSlot);
      } else {
        diagnostics.push({
          code: "operator_notice_reply_to_slot_invalid",
          location: `step:${terminal.stableStepId}.operatorNotice.replyToSlot`,
          message: replyToSlotInvalidMessage(terminal.stableStepId, replyToSlot, replySlot),
        });
      }
    }
  }

  // The notify skill a notice names is checked against the agent's live skill catalog only. The
  // compile path has no catalog, so a pinned revision always compiles; at send time a skill that
  // has since gone away falls back to the default destination.
  if (context.skillDescriptors) {
    for (const terminal of terminals) {
      const skillName = terminal.operatorNotice?.skillName;
      if (!skillName) {
        continue;
      }
      const descriptor = context.skillDescriptors.get(skillName);
      if (descriptor?.category === "notify") {
        continue;
      }
      diagnostics.push({
        code: "operator_notice_skill_unavailable",
        location: `step:${terminal.stableStepId}.operatorNotice.skillName`,
        message: descriptor
          ? `operator notice skill unavailable: ending "${terminal.stableStepId}" sends its notice with "${skillName}", which is not a notify skill.`
          : `operator notice skill unavailable: ending "${terminal.stableStepId}" sends its notice with "${skillName}", which is not an enabled notify skill on this agent.`,
      });
    }
  }

  // A step or ending that writes `{{slot.<name>}}` reads a declared slot or a variable a tool
  // step's outputs set, by the same name-level rule a field guard and an input binding follow.
  for (const key of referencedSlotKeys) {
    if (!knownVariableNames.has(key)) {
      diagnostics.push({
        code: "referenced_undeclared_slot",
        location: `slot:${key}`,
        message: `referenced-but-undeclared slot: "${key}" is referenced but is not declared.`,
      });
    }
  }
  diagnostics.push(...assignedVariableReferenceDiagnostics(
    [...steps, ...terminals],
    outputAssignmentEntries,
    { slotKeys, guaranteedVariablesOnEntry, listOutputsOf: listOutputReader(steps, context.skillDescriptors) },
  ));
  for (const slot of definition.slots) {
    if (!referencedSlotKeys.has(slot.key)) {
      diagnostics.push({
        code: "declared_unused_slot",
        location: `slot:${slot.key}`,
        message: `declared-but-unused slot: "${slot.key}" is declared but never referenced.`,
      });
    }
  }

  const reachable = reachableNodeIds(definition);

  for (const step of steps) {
    if (!reachable.has(step.stableStepId)) {
      diagnostics.push({
        code: "unreachable_step",
        location: `step:${step.stableStepId}`,
        message: `unreachable step: step "${step.stableStepId}" cannot be reached from the first step.`,
      });
    }
  }
  if (terminalIds.size > 0 && ![...terminalIds].some((id) => reachable.has(id))) {
    diagnostics.push({
      code: "missing_terminal",
      location: `routine:${definition.name}`,
      message: `missing terminal: no terminal is reachable from the first step.`,
    });
  }

  for (const step of steps) {
    if (metadataAttemptLimit(step.metadata) === null) {
      continue;
    }
    const hasFallbackTerminal = definition.transitions.some((transition) =>
      transition.fromStep === step.stableStepId &&
      transition.guardKind === "default" &&
      terminalIds.has(transition.toRef)
    );
    if (!hasFallbackTerminal) {
      diagnostics.push({
        code: "attempt_limit_without_fallback",
        location: `step:${step.stableStepId}`,
        message: `attempt-limit-without-fallback: step "${step.stableStepId}" declares an attempt limit but has no fallback transition to a terminal.`,
      });
    }
  }

  for (const transition of definition.transitions) {
    if (transition.guardKind !== "counter") {
      continue;
    }
    const hasTerminalPath =
      terminalIds.has(transition.toRef) ||
      definition.transitions.some((candidate) =>
        candidate.fromStep === transition.fromStep &&
        candidate.guardKind === "default" &&
        terminalIds.has(candidate.toRef)
      );
    if (!hasTerminalPath) {
      diagnostics.push({
        code: "attempt_limit_without_fallback",
        location: `transition:${transition.fromStep}->${transition.toRef}`,
        message: `attempt-limit-without-fallback: counter guard from "${transition.fromStep}" has no fallback or terminal handoff path.`,
      });
    }
  }

  if (context.agentDefaultLocale !== undefined) {
    diagnostics.push(...consentDiagnostics(definition, context.agentDefaultLocale));
  }
  diagnostics.push(...presentBindingDiagnostics(definition));
  diagnostics.push(...saveTargetDiagnostics(definition, context.saveTargetAttributes ?? context.availableContextVariables));
  if (!context.acceptDeadSlotFilledGuards) {
    diagnostics.push(...slotFilledGuardDiagnostics(definition));
  }
  if (context.draftingChecks) {
    diagnostics.push(...draftingCheckDiagnostics(definition, context.draftingChecks));
  }

  // Slice 3 seam: validate referenced action types against the action registry and
  // per-agent capability policy before publish.
  return { ok: diagnostics.length === 0, diagnostics };
};
