import { presentBindingOf } from "./presentBinding.js";

import type { RoutineStepKind } from "./index.js";

/**
 * A `{{slot.<key>}}` reference inside an instruction or guard text.
 *
 * One pattern, shared: the block-document projection segments on it, and
 * slot-collection ownership below is decided by it. Two copies could drift, and a
 * drift would silently move which step owns a slot.
 */
export const SLOT_REFERENCE_PATTERN = /\{\{\s*slot\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/gu;

/** Extract the distinct `{{slot.<key>}}` references from an instruction, in first-seen order. */
export const collectSlotKeys = (instruction: string): string[] => {
  const keys = new Set<string>();
  for (const match of instruction.matchAll(SLOT_REFERENCE_PATTERN)) {
    const key = match[1];
    if (key) {
      keys.add(key);
    }
  }
  return [...keys];
};

/** The minimum a step must expose for slot-collection ownership to be decided. */
export interface SlotCollectionStep {
  stableStepId: string;
  kind: RoutineStepKind;
  instruction: string;
  ordinal: number;
  /** Read for a presenting step's `present.slot` and a tool step's `outputAssignments` only. */
  metadata?: unknown;
}

/** The variables a tool step's outputs set (`metadata.outputAssignments` targets); none for any other step. */
const assignedVariablesOf = (step: SlotCollectionStep): string[] => {
  const assignments = step.kind === "tool" && typeof step.metadata === "object" && step.metadata !== null
    ? (step.metadata as { outputAssignments?: unknown }).outputAssignments
    : undefined;
  return typeof assignments === "object" && assignments !== null
    ? Object.values(assignments).filter((target): target is string => typeof target === "string")
    : [];
};

/**
 * Which chat step collects which slots, by the single rule shared across the
 * routine pipeline:
 *
 * A slot is *collected* by the FIRST chat step (in ordinal order) that references
 * `{{slot.x}}`; a later reference is a *use* (interpolation), not a re-collection.
 * Only `chat` steps collect from the customer. A slot a presenting step binds
 * (`present.slot`) is that step's, whatever references it earlier: only a pick there fills it.
 * A variable a tool step's outputs set (`outputAssignments`) is never collected: a chat step
 * that references it reads the value the skill returned.
 *
 * The compiler uses this to auto-gate the collecting step and to stamp `collectsSlots`
 * metadata; the population analysis uses it to decide which step *produces* a variable;
 * authoring surfaces use it to show where a slot is captured. They MUST agree — if they
 * don't, the guaranteed-population analysis can mark a variable available on a path where
 * the runtime never actually collected it, defeating the "typed mode has no runtime input
 * gaps" guarantee (spec FR-010 / R7).
 *
 * Returns only the steps that collect at least one slot, keyed by `stableStepId`.
 */
export const collectedSlotsByStep = (
  steps: readonly SlotCollectionStep[],
): ReadonlyMap<string, string[]> => {
  const chatSteps = [...steps].sort((left, right) => left.ordinal - right.ordinal).filter((step) => step.kind === "chat");
  const assigned = new Set(steps.flatMap(assignedVariablesOf));
  const boundSlotOf = (step: SlotCollectionStep): string[] => {
    const bound = presentBindingOf(step)?.slot;
    return bound ? [bound] : [];
  };
  const firstReferencerByKey = new Map<string, string>();
  const claims = [
    ...chatSteps.flatMap((step) => boundSlotOf(step).map((slot) => [slot, step.stableStepId] as const)),
    ...chatSteps.flatMap((step) => collectSlotKeys(step.instruction).map((slot) => [slot, step.stableStepId] as const)),
  ].filter(([slot]) => !assigned.has(slot));
  for (const [slot, stepId] of claims) {
    if (!firstReferencerByKey.has(slot)) {
      firstReferencerByKey.set(slot, stepId);
    }
  }

  const collectedByStep = new Map<string, string[]>();
  for (const step of chatSteps) {
    const collected = [...new Set([...boundSlotOf(step), ...collectSlotKeys(step.instruction)])].filter(
      (key) => firstReferencerByKey.get(key) === step.stableStepId,
    );
    if (collected.length > 0) {
      collectedByStep.set(step.stableStepId, collected);
    }
  }
  return collectedByStep;
};

/**
 * The slots a step waits for before it moves on: the ones it collects that are required, or every
 * one it collects when none of them is, since an optional slot never holds a step (#1371). Empty
 * for a step that collects nothing.
 */
export const slotsHoldingStep = (
  collected: readonly string[],
  slots: ReadonlyArray<{ readonly key: string; readonly required: boolean }>,
): string[] => {
  const required = new Set(slots.filter((slot) => slot.required).map((slot) => slot.key));
  const holding = collected.filter((key) => required.has(key));
  return holding.length > 0 ? holding : [...collected];
};

/**
 * The slots a `slot_filled` transition waits for: the `{{slot.<key>}}` references in its guard
 * text. A guard that names none means "every required slot its step collects", read from where
 * the routine's steps collect them, never from the guard's words. Empty when it names none and its
 * step collects no required slot: that guard never passes, and validation reports it.
 */
export const slotFilledGuardSlots = (
  definition: {
    readonly slots: ReadonlyArray<{ readonly key: string; readonly required: boolean }>;
    readonly steps: readonly SlotCollectionStep[];
  },
  transition: { readonly fromStep: string; readonly guardText?: string | null },
): string[] => {
  const named = collectSlotKeys(transition.guardText ?? "");
  if (named.length > 0) return named;
  const required = new Set(definition.slots.filter((slot) => slot.required).map((slot) => slot.key));
  return (collectedSlotsByStep(definition.steps).get(transition.fromStep) ?? []).filter((key) => required.has(key));
};

/** The guard text of a `slot_filled` transition that waits for `slotKeys`. */
export const slotFilledGuardText = (slotKeys: readonly string[]): string =>
  slotKeys.map((key) => `{{slot.${key}}}`).join(" ");
