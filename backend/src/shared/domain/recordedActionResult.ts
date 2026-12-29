import { REDACTED_VALUE } from "@radioso/conversation-contract";
import { z } from "zod";

/**
 * One value a skill returned while its turn acted for the visitor, and the turn's reply told them:
 * a ticket number, a booking reference. It is stored with that reply, so a later answer can repeat
 * the value as something the conversation records, while the reply's own words stay no evidence.
 */
export const recordedActionResultSchema = z.object({
  skillName: z.string(),
  /** The output's name: its path in the skill's outputs, joined with dots. Left out when it is no name a schema gives. */
  output: z.string().optional(),
  value: z.string(),
});
export type RecordedActionResult = z.infer<typeof recordedActionResultSchema>;

export const RECORDED_ACTION_RESULT_LIMITS = {
  /**
   * The shortest value that counts, in characters. A shorter one, such as a count or a yes, turns
   * up in replies that never meant it, and is too short to be compared with a sensitive value.
   */
  minCharacters: 4,
  /** A longer value is left out whole, as a longer output name is: a reference cut short is a wrong reference. */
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

/** A result before it is decided on, with the names on the way to it as the tool wrote them. Those are never stored. */
export interface ActionResultCandidate extends RecordedActionResult {
  /** Every name down to the value. */
  path: readonly string[];
  /** The path without a container that is all a skill returned, as MCP's `structuredContent` is: it names nothing. */
  names: readonly string[];
}

/**
 * An output's name as a tool's schema writes it: a letter first, no spaces, and at most four digits.
 * Some tools label an output for people, or key an object by the record itself, such as an account
 * number or an email address. A result under such a name keeps its value and goes without the name.
 */
const isOutputName = (name: string): boolean =>
  /^[\p{L}_$][\p{L}\p{M}\p{N}_$-]*$/u.test(name) && (name.match(/\p{N}/gu)?.length ?? 0) <= 4;

const outputNameOf = (names: readonly string[]): string | undefined => {
  const output = names.join(".");
  return names.every(isOutputName) && output.length <= RECORDED_ACTION_RESULT_LIMITS.maxCharacters ? output : undefined;
};

const collectScalars = (
  skillName: string,
  outputs: Record<string, unknown>,
  { path, names }: Pick<ActionResultCandidate, "path" | "names">,
  found: ActionResultCandidate[],
): void => {
  const entries = Object.entries(outputs);
  const wrapsEverything = entries.length === 1 && isRecord(entries[0][1]);
  for (const [name, output] of entries) {
    const at = { path: [...path, name], names: wrapsEverything ? names : [...names, name] };
    if (isRecord(output)) {
      if (at.names.length < RECORDED_ACTION_RESULT_LIMITS.outputDepth) {
        collectScalars(skillName, output, at, found);
      }
    } else if (typeof output === "string" || (typeof output === "number" && Number.isFinite(output))) {
      const value = collapseWhitespace(String(output));
      if (isRecordableValue(value)) {
        found.push({ skillName, output: outputNameOf(at.names), value, ...at });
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
}): ActionResultCandidate[] => {
  const found: ActionResultCandidate[] = [];
  collectScalars(action.skillName, action.outputs ?? {}, { path: [], names: [] }, found);
  return found;
};

/** A text as its letters and digits, so a name or an account number compares equal however it is spaced or cased. */
export const comparableText = (value: unknown): string =>
  typeof value === "string" || typeof value === "number"
    ? String(value).replace(/[^\p{L}\p{N}]/gu, "").toLowerCase()
    : "";

/**
 * A text as its lowercase words, so a value is found in a sentence without matching inside a longer
 * number. A letter of a script without letter case, which may be written without spaces, is a word.
 */
const wordsOf = (text: string): string =>
  ` ${(text.toLowerCase().match(/\p{Lo}|(?:(?!\p{Lo})[\p{L}\p{N}])+/gu) ?? []).join(" ")} `;

const textsIn = (given: unknown): string[] => {
  if (typeof given === "object" && given !== null) return Object.values(given).flatMap(textsIn);
  return typeof given === "string" || typeof given === "number" ? [String(given)] : [];
};

/**
 * The candidates as results, without echoes. A value that already stands in what the skill was
 * given, such as the course the visitor asked about, is not something the action returned:
 * recording it would let a later answer cite an action for a fact about that course. A name that
 * is itself a value the skill was given goes the same way, and the result keeps its value.
 */
export const withoutEchoes = (candidates: readonly ActionResultCandidate[], given: unknown): RecordedActionResult[] => {
  const texts = textsIn(given);
  const repeats = (name: string): boolean => texts.some((text) => comparableText(text) === comparableText(name));
  return candidates
    .filter(({ value }) => !repeats(value) && !texts.some((text) => wordsOf(text).includes(wordsOf(value))))
    .map(({ skillName, output, value, names }) => ({
      skillName, ...(output === undefined || names.some(repeats) ? {} : { output }), value,
    }));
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

/** Results read back from a store; an entry of another shape is skipped. */
export const readRecordedActionResults = (stored: unknown): RecordedActionResult[] =>
  (Array.isArray(stored) ? stored : []).flatMap((entry) => {
    const parsed = recordedActionResultSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
