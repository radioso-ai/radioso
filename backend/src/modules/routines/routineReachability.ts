import type { RoutineDefinition } from "./domain.js";

/** The steps and terminals a run can reach from the first step, following every transition. */
export const reachableNodeIds = (definition: Pick<RoutineDefinition, "steps" | "transitions">): Set<string> => {
  const outgoing = new Map<string, string[]>();
  for (const transition of definition.transitions) {
    const existing = outgoing.get(transition.fromStep) ?? [];
    existing.push(transition.toRef);
    outgoing.set(transition.fromStep, existing);
  }
  const rootStepId = [...definition.steps].sort((left, right) => left.ordinal - right.ordinal)[0]?.stableStepId;
  const reachable = new Set<string>();
  const queue = rootStepId ? [rootStepId] : [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (reachable.has(id)) {
      continue;
    }
    reachable.add(id);
    for (const target of outgoing.get(id) ?? []) {
      if (!reachable.has(target)) {
        queue.push(target);
      }
    }
  }
  return reachable;
};
