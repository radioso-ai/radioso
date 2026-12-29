import { REDACTED_VALUE } from "@radioso/conversation-contract";
import { z } from "zod";

/**
 * One value a skill returned while its turn acted for the visitor, and the turn's reply told them:
 * a ticket number, a booking reference. It is stored with that reply, so a later answer can repeat
 * the value as something the conversation records, while the reply's own words stay no evidence.
 */
export const recordedActionResultSchema = z.object({
  skillName: z.string(),
  /** The output's name: its path in the skill's outputs, joined with dots. */
  output: z.string(),
  value: z.string(),
});
export type RecordedActionResult = z.infer<typeof recordedActionResultSchema>;

export const RECORDED_ACTION_RESULT_LIMITS = {
  /**
   * The shortest value that counts, in characters. A shorter one, such as a count or a yes, turns
   * up in replies that never meant it, and is too short to be compared with a sensitive value.
   */
  minCharacters: 4,
  /** A longer value, or output name, is left out whole: a reference cut short is a wrong reference. */
  maxCharacters: 200,
  /** How many results one reply records, in the order the skills returned them. */
  perReply: 5,
  /** How many results a later answer is given, newest reply first. */
  perAnswer: 10,
  /** How deep in the outputs a value is looked for. */
  outputDepth: 4,
} as const;

/** Where a message that is not a stored row, such as Test Chat's, keeps its results: in its metadata. */
export const RECORDED_ACTION_RESULTS_METADATA_KEY = "recordedActionResults";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const collapseWhitespace = (text: string): string => text.replace(/\s+/gu, " ").trim();

/**
 * One word in lowercase, with or without a leading capital: how tools write a status or a type, in
 * any language ("completed", "in_progress", "Confermata"). A reply uses such a word as a word, so
 * finding it there says nothing about the output. A digit, a second capital, a space, or a script
 * without letter case makes a value more than that. Structural, never a list of words.
 */
const PLAIN_WORD = /^\p{L}[\p{Ll}\p{M}_-]*$/u;

const isRecordableValue = (value: string): boolean => {
  const characters = [...value].length;
  return characters >= RECORDED_ACTION_RESULT_LIMITS.minCharacters
    && characters <= RECORDED_ACTION_RESULT_LIMITS.maxCharacters
    && !value.includes(REDACTED_VALUE)
    && !PLAIN_WORD.test(value);
};

const collectScalars = (
  skillName: string,
  outputs: Record<string, unknown>,
  path: readonly string[],
  found: RecordedActionResult[],
): void => {
  const entries = Object.entries(outputs);
  // A container that is all a skill returned, as MCP's `structuredContent` is, names nothing.
  const wrapsEverything = entries.length === 1 && isRecord(entries[0][1]);
  for (const [name, output] of entries) {
    const outputPath = wrapsEverything ? path : [...path, name];
    if (isRecord(output)) {
      if (outputPath.length < RECORDED_ACTION_RESULT_LIMITS.outputDepth) {
        collectScalars(skillName, output, outputPath, found);
      }
    } else if (typeof output === "string" || (typeof output === "number" && Number.isFinite(output))) {
      const outputName = outputPath.join(".");
      const value = collapseWhitespace(String(output));
      if (isRecordableValue(value) && outputName.length <= RECORDED_ACTION_RESULT_LIMITS.maxCharacters) {
        found.push({ skillName, output: outputName, value });
      }
    }
  }
};

/**
 * The values of a skill's outputs that could be recorded: its strings and numbers, nested objects
 * included. A list is left alone, because its rows are what a search found, not what an action
 * returned for this visitor. Which of these a reply records is {@link statedActionResults}'s call.
 */
export const actionResultCandidates = (action: {
  skillName: string;
  outputs?: Record<string, unknown>;
}): RecordedActionResult[] => {
  const found: RecordedActionResult[] = [];
  collectScalars(action.skillName, action.outputs ?? {}, [], found);
  return found;
};

/** A letter or digit of a script with letter case, alone or joined on: the value goes on past its edge. */
const CONTINUES_BEFORE = /(?:[\p{Lu}\p{Ll}\p{Nd}][-_/]?|\p{Nd}[.,])$/u;
const CONTINUES_AFTER = /^(?:[-_/]?[\p{Lu}\p{Ll}\p{Nd}]|[.,]\p{Nd})/u;

/**
 * Whether the text states the value: exactly, whitespace aside, and whole, so `4821` is not stated
 * by `VLM-4821` or `48213`. A script written without spaces between words has no letter case, so
 * its text may stand right beside the value.
 */
const statesValue = (text: string, value: string): boolean => {
  for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + 1)) {
    const end = at + value.length;
    if (!CONTINUES_BEFORE.test(text.slice(Math.max(0, at - 3), at)) && !CONTINUES_AFTER.test(text.slice(end, end + 3))) {
      return true;
    }
  }
  return false;
};

/** What a turn's reply records: the candidates it states, each value once, up to the per-reply limit. */
export const statedActionResults = (
  candidates: readonly RecordedActionResult[],
  reply: string,
): RecordedActionResult[] => {
  const text = collapseWhitespace(reply);
  const seen = new Set<string>();
  return candidates
    .filter(({ value }) => {
      if (seen.has(value) || !statesValue(text, value)) return false;
      seen.add(value);
      return true;
    })
    .slice(0, RECORDED_ACTION_RESULT_LIMITS.perReply);
};

/** Whether a text repeats one of the recorded results, by the match that recorded them. */
export const statesActionResult = (text: string, results: readonly RecordedActionResult[]): boolean => {
  const haystack = collapseWhitespace(text);
  return results.some(({ value }) => statesValue(haystack, value));
};

/** Results read back from a store; an entry of another shape is skipped. */
export const readRecordedActionResults = (stored: unknown): RecordedActionResult[] =>
  (Array.isArray(stored) ? stored : []).flatMap((entry) => {
    const parsed = recordedActionResultSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
