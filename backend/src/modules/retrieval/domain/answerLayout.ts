/**
 * The layouts a question's shape picks (`retrieval.answer`'s `prompt_assembly.answerLayout`
 * clause): `procedure` for a procedural question, one line per step or per case with the asked
 * case's identifiers kept, and `written` for everything else.
 */
const QUESTION_SHAPE_LAYOUTS = ["written", "procedure"] as const;

export type QuestionShapeLayout = (typeof QUESTION_SHAPE_LAYOUTS)[number];

/**
 * How a grounded answer is laid out: the layout its question's shape picks, except that a
 * procedure gives its table rows as lines (`procedure_without_tables`) where the reader's channel
 * draws no tables, and a `spoken` answer is laid out for listening, whatever the question.
 */
export type AnswerLayout = QuestionShapeLayout | "procedure_without_tables" | "spoken";

export const DEFAULT_QUESTION_SHAPE_LAYOUT: QuestionShapeLayout = "written";

export const isQuestionShapeLayout = (value: unknown): value is QuestionShapeLayout =>
  typeof value === "string" && (QUESTION_SHAPE_LAYOUTS as readonly string[]).includes(value);
