/**
 * How a grounded answer is laid out. A written answer follows the question's shape: `procedure`
 * for a procedural question, one line per step or per case with the asked case's identifiers
 * kept, and `written` for everything else. A `spoken` answer is laid out for listening, whatever
 * the question.
 */
const WRITTEN_ANSWER_LAYOUTS = ["written", "procedure"] as const;

export type WrittenAnswerLayout = (typeof WRITTEN_ANSWER_LAYOUTS)[number];

export type AnswerLayout = WrittenAnswerLayout | "spoken";

export const DEFAULT_WRITTEN_ANSWER_LAYOUT: WrittenAnswerLayout = "written";

export const isWrittenAnswerLayout = (value: unknown): value is WrittenAnswerLayout =>
  typeof value === "string" && (WRITTEN_ANSWER_LAYOUTS as readonly string[]).includes(value);
