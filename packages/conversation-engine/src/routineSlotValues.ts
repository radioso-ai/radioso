// The values a routine run holds: which of them may enter its state, and how they read in a copy
// that leaves the conversation.
import { readableSlotValue } from "@radioso/conversation-contract";
import type { Routine, RoutineStep, RoutineTraceRejectedSlot } from "@radioso/conversation-contract";
import { redactSensitiveValues } from "@radioso/conversation-contract";

import { checkSlotValue } from "./slotValue.js";

export const hasVariable = (variables: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(variables, key);

/**
 * Keeps the values that fit their declared slot type, in that type's canonical form (#1374).
 * On a routine with no slot schema there is nothing to check a key against, so every key
 * passes through as it always has. On a routine that declares one, a key the schema does
 * not list is dropped and reported as "undeclared" (#1388) — the turn planner, ranked
 * activation, and a selector return free-form field names, and only a declared slot's
 * value may reach routine state, an action payload, or an unbound tool-step input. A blank
 * value is "not given" and dropped silently; one that does not fit its declared type is
 * dropped and reported by key and reason — never by value. A slot in `blocked` takes no value
 * at all: a consent covers it and the visitor had not granted it when the turn started (#1544).
 */
export const checkDeclaredSlotValues = (
  routine: Routine,
  values: Record<string, unknown>,
  blocked: ReadonlySet<string> = new Set(),
): { values: Record<string, unknown>; rejected: RoutineTraceRejectedSlot[] } => {
  const slotTypes = new Map((routine.slots ?? []).map((slot) => [slot.key, slot.type]));
  const kept: Record<string, unknown> = {};
  const rejected: RoutineTraceRejectedSlot[] = [];
  for (const [key, value] of Object.entries(values)) {
    const type = slotTypes.get(key);
    if (!type) {
      if (blocked.has(key)) {
        rejected.push({ key, reason: "consent" });
      } else if (slotTypes.size > 0) {
        rejected.push({ key, reason: "undeclared" });
      } else {
        kept[key] = value;
      }
      continue;
    }
    const checked = checkSlotValue(type, value);
    if (!checked.ok) {
      if (checked.reason !== "empty") {
        rejected.push({ key, reason: blocked.has(key) ? "consent" : checked.reason });
      }
    } else if (blocked.has(key)) {
      rejected.push({ key, reason: "consent" });
    } else {
      kept[key] = checked.value;
    }
  }
  return { values: kept, rejected };
};

/** A tool step's outputs under the variable names its `outputAssignments` map them to. */
export const assignOutputs = (
  outputAssignments: Record<string, string> | undefined,
  outputs: Record<string, unknown> | undefined,
): Record<string, unknown> => {
  if (!outputAssignments || !outputs) {
    return {};
  }
  const assigned: Record<string, unknown> = {};
  for (const [outputField, variableName] of Object.entries(outputAssignments)) {
    if (hasVariable(outputs, outputField)) {
      assigned[variableName] = outputs[outputField];
    }
  }
  return assigned;
};

/** The routine's slot keys its author marked sensitive, in declared order. */
export const sensitiveSlotKeys = (routine: Routine): string[] =>
  (routine.slots ?? []).filter((slot) => slot.sensitivity === "sensitive").map((slot) => slot.key);

/** The text of a held value, one entry per scalar in it; a yes/no answers no search. */
const valueTexts = (value: unknown): string[] => {
  const readable = readableSlotValue(value);
  if (typeof readable === "string" || typeof readable === "number") {
    return String(readable).trim() ? [String(readable)] : [];
  }
  return readable && typeof readable === "object" ? Object.values(readable).flatMap(valueTexts) : [];
};

/**
 * What the run holds for its sensitive slots, for a chat step's reply to keep out of a search.
 * Only a chat step's reply asks for one, so no other is handed them.
 */
export const sensitiveSlotValuesField = (
  routine: Routine,
  step: RoutineStep,
  variables: Record<string, unknown>,
): { sensitiveValues?: readonly string[] } => {
  if (step.kind !== "chat") {
    return {};
  }
  const values = sensitiveSlotKeys(routine)
    .filter((key) => hasVariable(variables, key))
    .flatMap((key) => valueTexts(variables[key]));
  return values.length > 0 ? { sensitiveValues: values } : {};
};

/**
 * The variables as a copy that leaves the conversation carries them: a sensitive slot's value
 * reads as the redaction marker. The run's own state keeps the value, since the routine needs it
 * to run; every payload, ending, and trace the runner hands out goes through here.
 */
export const outboundVariables = (
  routine: Routine,
  variables: Record<string, unknown>,
): Record<string, unknown> => redactSensitiveValues(variables, sensitiveSlotKeys(routine));

/** The declared slots' values as they leave the conversation, sensitive ones masked. */
export const declaredSlotVariables = (
  routine: Routine,
  variables: Record<string, unknown>,
): Record<string, unknown> =>
  outboundVariables(
    routine,
    Object.fromEntries(
      (routine.slots ?? [])
        .map((slot) => slot.key)
        .filter((key) => hasVariable(variables, key))
        .map((key) => [key, variables[key]]),
    ),
  );
