import type { RoutineInputBinding, SkillArgumentOrigin } from "@radioso/conversation-contract";
import { readableSlotValue, redactSensitiveValues } from "@radioso/conversation-contract";

/** A routine skill step's arguments, and where each one came from, keyed alike. */
export interface ResolvedSkillArguments {
  values: Record<string, unknown>;
  origins: Record<string, SkillArgumentOrigin>;
}

/**
 * One joined slot's contribution to a `variableRefs` binding: its text, trimmed, or
 * nothing when it is unfilled, blank, or not a scalar. A picked card reads as its title.
 */
const joinableText = (value: unknown): string | undefined => {
  const readable = readableSlotValue(value);
  if (typeof readable === "string") {
    const trimmed = readable.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return typeof readable === "number" || typeof readable === "boolean" ? String(readable) : undefined;
};

/**
 * Collects the arguments a routine skill step passes to its skill from the step's
 * authored input bindings: a literal value, a routine variable, several routine
 * variables joined into one text (#1821), or a turn context variable. Purely a
 * lookup — it knows nothing about any concrete skill, transport,
 * or product-specific context variable, so both the Radioso backend and a kit host
 * resolve arguments the same way. Each argument's origin rides alongside it, so an
 * executor can treat a value the author wrote differently from one a visitor supplied.
 *
 * A `variableRef`/`contextVariableRef` that resolves to `undefined` is omitted rather
 * than passed as an explicit `undefined`, so an unfilled slot leaves the skill's own
 * default in place. A `variableRefs` binding joins its slots' values in order with one
 * space, skipping the empty ones, and is omitted the same way when every slot is empty.
 * A literal is always included. A context variable named in
 * `verifiedContextVariables` (the host verified its value) comes from `verified_context`.
 */
export const resolveSkillArguments = (
  inputBindings: Record<string, RoutineInputBinding> | undefined,
  variables: Record<string, unknown>,
  contextValues: Record<string, unknown> = {},
  verifiedContextVariables: ReadonlySet<string> = new Set(),
): ResolvedSkillArguments => {
  const values: Record<string, unknown> = {};
  const origins: Record<string, SkillArgumentOrigin> = {};
  for (const [inputKey, binding] of Object.entries(inputBindings ?? {})) {
    if (binding.kind === "literal") {
      values[inputKey] = binding.value;
      origins[inputKey] = "literal";
      continue;
    }
    if (binding.kind === "variableRefs") {
      const parts = binding.refs.map((ref) => joinableText(variables[ref])).filter((part): part is string => part !== undefined);
      if (parts.length > 0) {
        values[inputKey] = parts.join(" ");
        origins[inputKey] = "slot";
      }
      continue;
    }
    const value = binding.kind === "variableRef"
      ? variables[binding.ref]
      : contextValues[binding.contextVariable];
    if (value !== undefined) {
      values[inputKey] = value;
      origins[inputKey] = binding.kind === "variableRef"
        ? "slot"
        : verifiedContextVariables.has(binding.contextVariable) ? "verified_context" : "context";
    }
  }
  return { values, origins };
};

/**
 * The arguments of a skill step that authors no input bindings: the routine's variables,
 * passed through wholesale, each one a `slot`. No binding named any of them, so a sensitive
 * slot's value reads as the redaction marker; a skill receives it only through a binding that
 * names the slot ({@link resolveSkillArguments}). A picked card (an `item` slot, #1763) is passed
 * as its title, the name a skill can look up; a typed binding never names an item slot.
 */
export const resolveUntypedSkillArguments = (
  variables: Record<string, unknown>,
  sensitiveSlotKeys: readonly string[] = [],
): ResolvedSkillArguments => {
  const origins: Record<string, SkillArgumentOrigin> = {};
  for (const key of Object.keys(variables)) {
    origins[key] = "slot";
  }
  const readable = Object.fromEntries(Object.entries(variables).map(([key, value]) => [key, readableSlotValue(value)]));
  return { values: redactSensitiveValues(readable, sensitiveSlotKeys), origins };
};
