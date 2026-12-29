import { readableSlotValue, type ConversationRoutineSkillDispatcher, type Routine } from "@radioso/conversation-contract";

import { actionResultCandidates, RECORDED_ACTION_RESULT_LIMITS, type RecordedActionResult } from "../../shared/domain/recordedActionResult.js";
import { readRetrievalResult } from "../retrieval/public.js";
import { sensitiveSlotKeys } from "./domain.js";

/** The dispatchers a turn runs its tool steps through; both can say whether a skill acts outside. */
type RoutineTurnDispatcher = Required<ConversationRoutineSkillDispatcher>;

/** What a turn's routines returned from their tool steps, for the reply that tells the visitor. */
export interface RoutineActionResults {
  /** The dispatcher, unchanged but for each completed step's outputs being kept. */
  collectFrom(dispatcher: RoutineTurnDispatcher): RoutineTurnDispatcher;
  /** What the steps returned so far, in the order they ran, free of sensitive slot values. */
  collected(): RecordedActionResult[];
}

/** A value as its letters and digits, so an account number compares equal however it is spaced or cased. */
const comparable = (value: unknown): string =>
  typeof value === "string" || typeof value === "number"
    ? String(value).replace(/[^\p{L}\p{N}]/gu, "").toLowerCase()
    : "";

const sensitiveTexts = (values: readonly unknown[]): string[] =>
  values
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .map((value) => comparable(readableSlotValue(value)))
    .filter((text) => text.length > 0);

/** Letters of a script without letter case, which may be written without spaces between words. */
const UNCASED_LETTER = /\p{Lo}/u;

/**
 * Whether an output holds a sensitive value, or is a part of one, such as an account's last digits.
 * A value shorter than any recorded output counts as a word of its own: inside a longer one it is
 * there by chance, as `4` is in `VLM-4821`. In a script that may have no spaces it counts anywhere.
 */
const revealsSensitiveValue = (result: RecordedActionResult, sensitive: readonly string[]): boolean => {
  const text = comparable(result.value);
  const words = result.value.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  return sensitive.some((value) =>
    value.length >= RECORDED_ACTION_RESULT_LIMITS.minCharacters || UNCASED_LETTER.test(value)
      ? text.includes(value) || value.includes(text)
      : words.includes(value));
};

/**
 * Collects what a turn's routine tool steps returned. A completed step's outputs count, except a
 * search of the workspace's documents: a fact it found needs a finding again when it is asked
 * about, never a memory of it. An output that carries a sensitive slot's value, held before the
 * step ran or filled by it, is left out here, where the slots' sensitivity is known.
 */
export const createRoutineActionResults = (routines: readonly Routine[]): RoutineActionResults => {
  const collected: RecordedActionResult[] = [];
  return {
    collectFrom: (dispatcher) => ({
      dispatch: async (input) => {
        const result = await dispatcher.dispatch(input);
        if (result.status !== "completed" || readRetrievalResult(result)) {
          return result;
        }
        const routine = routines.find(({ id }) => id === input.state.routineId);
        const sensitiveKeys = new Set(routine ? sensitiveSlotKeys(routine) : []);
        const assignments = routine?.steps.find(({ id }) => id === input.stepId)?.outputAssignments ?? {};
        const sensitive = sensitiveTexts([
          ...[...sensitiveKeys].map((key) => input.state.variables[key]),
          ...Object.entries(assignments)
            .filter(([, slotKey]) => sensitiveKeys.has(slotKey))
            .map(([output]) => result.outputs?.[output]),
        ]);
        collected.push(...actionResultCandidates({ skillName: input.skillName, outputs: result.outputs })
          .filter((candidate) => !revealsSensitiveValue(candidate, sensitive)));
        return result;
      },
      actsOutsideConversation: (skillName) => dispatcher.actsOutsideConversation(skillName),
    }),
    collected: () => [...collected],
  };
};
