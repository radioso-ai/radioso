import type { Routine, RoutineGuard, RoutineOperatorNoticeTemplate, RoutineSlotSchema, RoutineStep, RoutineTransition } from "@radioso/conversation-contract";
import {
  collectContextVariableRefs,
  endingNotifiesOperators,
  routineEntryStepId,
  slotFilledGuardSlots,
  slotsHoldingStep,
} from "@radioso/routine-definition";

import { consentWordingMetadata } from "./consent/consentWording.js";
import { withConsentGates } from "./consentGates.js";
import type { RoutineDefinition, RoutineStepMetadata } from "./domain.js";
import { collectedSlotsByStep } from "./slotCollection.js";
import { validateRoutineDefinition } from "./validator.js";

// The compiled routine id IS the definition id. Directive scope tags
// (`routine:<id>` / `step:<id>:<stepId>`), the engine's activeRoutineId, the
// publish-time scope-tag re-point, and new routine_states pins must all share
// one identity; the old synthetic `routine:<agent>:<name>:v<n>` id broke that
// (and its colons broke the engine's step-scope tag grammar).
const routineId = (definition: RoutineDefinition): string => definition.id;

// Pre-cutover routine_states pinned this synthetic id; kept ONLY so in-flight
// sessions started before the identity unification can resume until their
// state rows age out (routine_states TTL). Never used for new ids.
export const legacyCompiledRoutineId = (definition: RoutineDefinition): string =>
  `routine:${definition.agentId}:${definition.name}:v${definition.version}`;

/**
 * Whether a routine may activate for a new conversation, once canonical-row selection has
 * already happened upstream — `canonicalLineageRow` for a live SQL read
 * (`routineDefinitionRepository.ts`'s `listActiveByAgent`), or an agent revision snapshot's own
 * projection for a frozen one. Both readers mean the same rule; this is the one name for it, so a
 * future added condition only has to change here.
 */
export const routineCanActivate = (definition: Pick<RoutineDefinition, "enabled">): boolean => definition.enabled;

const conditionFor = (guardKind: string, guardText: string | null): string =>
  guardKind === "llm" ? guardText ?? guardKind : guardKind;

const parsePositiveInteger = (value: string | null): number | null => {
  if (!value) {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 && String(parsed) === value.trim() ? parsed : null;
};

const guardFor = (
  definition: RoutineDefinition,
  transition: RoutineDefinition["transitions"][number],
): RoutineGuard | undefined => {
  switch (transition.guardKind) {
    case "slot_filled":
      // A guard that names no slot waits for every required slot its step collects (`slotFilledGuardSlots`).
      // Required only: unlike `slotsHoldingStep`, it never falls back to optional slots.
      return { kind: "slot_filled", slots: slotFilledGuardSlots(definition, transition) };
    case "outcome": {
      const status = transition.outcomeStatus ?? transition.guardText;
      return status ? { kind: "outcome", status: status } : undefined;
    }
    case "counter": {
      const limit = transition.counterLimit ?? parsePositiveInteger(transition.guardText);
      return limit ? { kind: "counter", limit } : undefined;
    }
    case "field": {
      if (!transition.fieldRef || !transition.fieldOp) {
        return undefined;
      }
      return {
        kind: "field",
        ref: transition.fieldRef,
        op: transition.fieldOp,
        ...(transition.fieldValue !== null && transition.fieldValue !== undefined ? { value: transition.fieldValue } : {}),
        ...(transition.fieldValues ? { values: transition.fieldValues } : {}),
        ...(transition.fieldUnit ? { unit: transition.fieldUnit } : {}),
      };
    }
    case "default":
      return { kind: "default" };
    default:
      return undefined;
  }
};

type TypedStepMetadata = Pick<RoutineStepMetadata, "inputBindings" | "outputAssignments" | "mode">;

const typedStepMetadata = (metadata: RoutineStepMetadata): TypedStepMetadata => ({
  ...(metadata.inputBindings ? { inputBindings: metadata.inputBindings } : {}),
  ...(metadata.outputAssignments ? { outputAssignments: metadata.outputAssignments } : {}),
  ...(metadata.mode ? { mode: metadata.mode } : {}),
});

const authoredMetadata = (metadata: RoutineStepMetadata): Record<string, unknown> => {
  const { inputBindings: _inputBindings, outputAssignments: _outputAssignments, mode: _mode, present: _present, ...authorMetadata } = metadata;
  return authorMetadata;
};

// The template the engine reports for an ending that notifies operators. Compiled at load from
// the stored definition, so a hand-off authored before notices existed gets the default notice.
const operatorNoticeTemplate = (
  notice: RoutineDefinition["terminals"][number]["operatorNotice"],
): RoutineOperatorNoticeTemplate => ({
  ...(notice?.subject ? { subject: notice.subject } : {}),
  ...(notice?.intro ? { intro: notice.intro } : {}),
  ...(notice?.skillName ? { skillName: notice.skillName } : {}),
  ...(notice?.replyToSlot ? { replyToSlot: notice.replyToSlot } : {}),
  ...(notice?.includeAiSummary ? { includeAiSummary: true } : {}),
});

export const compileRoutineDefinition = (definition: RoutineDefinition): Routine => {
  // A revision published before a slot-filled guard that waits for nothing was refused still compiles.
  const validation = validateRoutineDefinition(definition, { acceptDeadSlotFilledGuards: true });
  if (!validation.ok) {
    const details = validation.diagnostics.map((diagnostic) => `${diagnostic.location}: ${diagnostic.message}`).join("; ");
    throw new Error(`routine_definition_invalid:${details}`);
  }

  const sortedSteps = [...definition.steps].sort((left, right) => left.ordinal - right.ordinal);
  const sortedTerminals = [...definition.terminals].sort((left, right) => left.ordinal - right.ordinal);

  // Auto-gate slot-collection steps. A chat step that asks for a {{slot.x}} must run the
  // LLM selector to capture the answer and wait for it — the selector is the only place
  // `variables` are extracted (runner) and it runs only for steps with an `llm` edge.
  // Authoring tools wire a plain sequential step list with bare `default` edges, which
  // the runner advances unconditionally and WITHOUT the selector, so the asked-for slot
  // is never captured (the step is even skipped on the activation turn). Promote the edge
  // to `llm` (selector-running) only for the exact plain-sequential signature: a `chat`
  // step whose SOLE exit is a `default` edge.
  //   - Restricted to `chat`: the runner treats tool/action step edges differently (a
  //     single skill edge auto-advances; action edges ignore guards), so promotion there
  //     is at best a no-op and at worst a behavior change.
  //   - Restricted to a single exit: multiple `default` exits are ambiguous (the selector
  //     cannot tell two identical conditions apart), and a step that already carries a
  //     structured (`slot_filled`/`counter`/`field`) or `llm` exit is deliberately shaped.
  //     Both are left exactly as authored.
  // A slot is *collected* by the FIRST chat step (in ordinal order) that references it; a
  // later `{{slot.x}}` reference is a *use* (interpolation), not a re-collection. Without
  // this, a content step that merely personalizes with an already-filled slot would be
  // flagged as a collection step and the runner would fast-forward (skip) it, silently
  // dropping its message. This rule is shared with the population analysis (see
  // slotCollection.ts) so validation and runtime agree on where a variable is produced.
  const slotsCollectedByStep = collectedSlotsByStep(definition);
  const collectedSlotsForStep = (step: RoutineDefinition["steps"][number]): string[] =>
    slotsCollectedByStep.get(step.stableStepId) ?? [];
  // What a step reads and collects, stamped as metadata so runtime gates (the page-read
  // decision reads `contextRefs`) and the runner (`collectsSlots`) never re-parse
  // instructions. Keys are present only when non-empty, so a plain step's metadata shape
  // is unchanged.
  const referenceMetadata = (step: RoutineDefinition["steps"][number]): Record<string, string[]> => {
    const collectsSlots = collectedSlotsForStep(step);
    const contextRefs = collectContextVariableRefs(step.instruction);
    return {
      ...(collectsSlots.length > 0 ? { collectsSlots } : {}),
      ...(contextRefs.length > 0 ? { contextRefs } : {}),
    };
  };
  const autoGatedStepIds = new Set(
    [...slotsCollectedByStep.keys()].filter((stepId) => {
      const outgoing = definition.transitions.filter((transition) => transition.fromStep === stepId);
      return outgoing.length === 1 && outgoing[0].guardKind === "default";
    }),
  );
  // Slot-aware condition for the promoted edge, mirroring authored llm guardText so the
  // selector can judge "did the user answer?" by meaning (no keyword matching). It names
  // the step's required slots — an optional slot never holds a step (#1371) — and falls
  // back to every collected slot when the step collects only optional ones.
  const autoGateCondition = (collected: string[]): string =>
    `The user provided ${slotsHoldingStep(collected, definition.slots).map((slot) => `{{slot.${slot}}}`).join(" and ")}.`;

  const slots: RoutineSlotSchema[] = [...definition.slots]
    .sort((left, right) => left.ordinal - right.ordinal)
    .map((slot) => ({
      id: slot.stableSlotId,
      key: slot.key,
      type: slot.type,
      required: slot.required,
      description: slot.description ?? undefined,
      ...(slot.mutable ? { mutable: true } : {}),
      ...(slot.sensitivity === "sensitive" ? { sensitivity: "sensitive" as const } : {}),
      ...(slot.saveTo ? { saveTo: { ...slot.saveTo } } : {}),
    }));
  const steps: RoutineStep[] = [
    ...sortedSteps.map((step): RoutineStep => {
      const metadata = { ...authoredMetadata(step.metadata), authoredKind: step.kind, ...referenceMetadata(step) };
      if (step.kind === "approval") {
        return {
          id: step.stableStepId,
          kind: "await",
          action: step.instruction,
          decision: {
            captureKey: step.captureKey ?? "",
            options: (step.options ?? []).map((option) => ({
              id: option.id,
              label: option.label,
              ...(option.description ? { description: option.description } : {}),
            })),
          },
          metadata,
        };
      }
      if (step.kind === "tool") {
        return {
          id: step.stableStepId,
          kind: "skill",
          skillName: step.toolRef ?? undefined,
          action: step.instruction,
          ...typedStepMetadata(step.metadata),
          metadata,
        };
      }
      if (step.kind === "action") {
        return {
          id: step.stableStepId,
          kind: "action",
          actionType: step.actionType ?? undefined,
          metadata,
        };
      }
      return {
        id: step.stableStepId,
        kind: "chat",
        action: step.instruction,
        // A presenting step (#1763): the host draws its cards from `present.from`'s staged result.
        ...(step.metadata.present ? { present: step.metadata.present } : {}),
        metadata,
      };
    }),
    ...sortedTerminals.map((terminal): RoutineStep => {
      return {
        id: terminal.stableStepId,
        kind: "terminal",
        action: terminal.instruction ?? undefined,
        metadata: {
          terminalKind: terminal.kind,
          ...(endingNotifiesOperators(terminal) ? { operatorNotice: operatorNoticeTemplate(terminal.operatorNotice) } : {}),
        },
      };
    }),
  ];

  const transitions = [...definition.transitions]
    .sort((left, right) => left.ordinal - right.ordinal)
    .map((transition): RoutineTransition => {
      if (autoGatedStepIds.has(transition.fromStep)) {
        // Promote the bare default edge to a selector-running (llm) transition: no
        // structured guard, slot-aware condition. Extraction + gating now happen.
        return {
          from: transition.fromStep,
          to: transition.toRef,
          condition: autoGateCondition(slotsCollectedByStep.get(transition.fromStep) ?? []),
          origin: "compiler_slot_gate",
        };
      }
      const guard = guardFor(definition, transition);
      return {
        from: transition.fromStep,
        to: transition.toRef,
        condition: conditionFor(transition.guardKind, transition.guardText),
        ...(guard ? { guard } : {}),
      };
    });
  // A consent is asked immediately before each step that collects a slot it covers (#1544).
  const rootStepId = routineEntryStepId(definition.steps);
  if (rootStepId === null) throw new Error("routine_definition_invalid:steps: a routine needs a step");
  const graph = withConsentGates(
    { rootStepId, steps, transitions },
    definition.consents ?? [],
    slotsCollectedByStep,
  );

  return {
    id: routineId(definition),
    rootStepId: graph.rootStepId,
    slots,
    steps: graph.steps,
    transitions: graph.transitions,
    ...(graph.consents.length > 0 ? { consents: graph.consents } : {}),
    ...(definition.completionExport?.enabled
      ? {
          completionExport: {
            enabled: true,
            triggerKinds: [...definition.completionExport.triggerKinds],
            destinationRef: definition.completionExport.destinationRef.trim(),
          },
        }
      : {}),
    activation: {
      triggerDescription: definition.activation.triggerDescription,
      ...(definition.activation.gateRef ? { gateRef: definition.activation.gateRef } : {}),
      priority: definition.activation.priority,
      // Default keeps definitions authored before reentry modes existed suppressing
      // on completion (the historical, safe behaviour).
      reentryMode: definition.activation.reentryMode ?? "once_per_conversation",
      ...(definition.activation.coverageCriteria ? { coverageCriteria: definition.activation.coverageCriteria } : {}),
    },
    metadata: {
      definitionId: definition.id,
      agentId: definition.agentId,
      lineageId: definition.lineageId,
      name: definition.name,
      version: definition.version,
      slotSchema: slots,
      // Only a switched-on exposure names a tool: a direct invocation resolves against
      // this, so a disabled block must not make the routine reachable by name.
      ...(definition.exposure?.enabled && definition.exposure.toolName.length > 0
        ? { exposure: { toolName: definition.exposure.toolName } }
        : {}),
      ...consentWordingMetadata(definition.consents),
    },
  };
};
