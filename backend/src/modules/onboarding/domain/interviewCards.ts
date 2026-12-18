import { z } from "zod";

import { FILES_PER_SOURCE, PASTED_TEXT_MAX_CHARS } from "../contracts/briefs.js";
import { SLOT_URL_MAX_LENGTH, type SlotStatus } from "../contracts/slots.js";

/**
 * The interview's cards: the one the brief waits on, the ones Ray may show next, and what each
 * takes as an answer. Pure: the brief's facts go in, the plan comes out.
 */

/** The card types onboarding answers. */
export const interviewCardTypes = ["sources", "question", "first_answer"] as const;
export type InterviewCardType = (typeof interviewCardTypes)[number];

/** The slots a question card asks. */
export const questionSlots = ["first_question", "procedure"] as const;
export type QuestionSlot = (typeof questionSlots)[number];

export type InterviewCard =
  | { readonly card: "sources" }
  | { readonly card: "question"; readonly slot: QuestionSlot }
  | { readonly card: "first_answer" };

/** A card Ray shows through `show_onboarding_card`; the others arrive with the event they report. */
export type ShowableCard = Extract<InterviewCard, { card: "question" }>;

export interface InterviewFacts {
  readonly signed: boolean;
  readonly sourceCount: number;
  readonly slotStatus: (key: string) => SlotStatus | null;
  /** The current question's first answer is on the brief. */
  readonly firstAnswerReady: boolean;
}

export interface InterviewPlan {
  /** What the interview waits on, the card open in the thread or the next one; null when nothing is asked. */
  readonly openCard: InterviewCard | null;
  readonly allowedCards: readonly ShowableCard[];
}

const answered = (status: SlotStatus | null): boolean => status === "settled" || status === "skipped";

/**
 * Material first, then the operator's own question, then what they make of the first answer, then
 * the procedure. The procedure's card follows the question's, and a signed brief asks nothing.
 */
export const planInterview = (facts: InterviewFacts): InterviewPlan => {
  if (facts.signed) return { openCard: null, allowedCards: [] };
  const questionAnswered = answered(facts.slotStatus("first_question"));
  const procedureAnswered = answered(facts.slotStatus("procedure"));
  const allowedCards: ShowableCard[] = [
    ...(questionAnswered ? [] : [{ card: "question", slot: "first_question" } as const]),
    ...(questionAnswered && !procedureAnswered ? [{ card: "question", slot: "procedure" } as const] : []),
  ];
  const openCard: InterviewCard | null =
    facts.sourceCount === 0 ? { card: "sources" }
      : !questionAnswered ? { card: "question", slot: "first_question" }
        : facts.firstAnswerReady && facts.slotStatus("first_answer_verdict") === null ? { card: "first_answer" }
          : !procedureAnswered ? { card: "question", slot: "procedure" }
            : null;
  return { openCard, allowedCards };
};

export const isAllowedCard = (plan: InterviewPlan, card: ShowableCard): boolean =>
  plan.allowedCards.some((allowed) => allowed.card === card.card && allowed.slot === card.slot);

const uuid = z.string().uuid();

/** What a card's row holds: the brief, and the slot or question it is about. */
export const cardRefSchemas = {
  sources: z.object({ briefId: uuid }).strict(),
  question: z.object({ briefId: uuid, slot: z.enum(questionSlots) }).strict(),
  first_answer: z.object({ briefId: uuid, questionDigest: z.string().regex(/^[0-9a-f]{16}$/u) }).strict(),
} as const satisfies Record<InterviewCardType, z.ZodType>;

/** The most guesses a question card offers: the first read keeps three likely questions and two hand-off situations. */
const CHIPS_MAX = 3;

/** What a click on each card answers. Typed words go through the composer and `record_brief_answer`. */
export const cardAnswerSchemas = {
  sources: z.union([
    z.object({ url: z.string().trim().min(1).max(SLOT_URL_MAX_LENGTH) }).strict(),
    z.object({ documentIds: z.array(uuid).min(1).max(FILES_PER_SOURCE) }).strict(),
    z.object({ text: z.string().trim().min(1).max(PASTED_TEXT_MAX_CHARS), title: z.string().trim().min(1).max(200).optional() }).strict(),
    z.object({ tellMyself: z.literal(true) }).strict(),
  ]),
  question: z.union([
    z.object({ chip: z.number().int().min(0).max(CHIPS_MAX - 1) }).strict(),
    z.object({ skip: z.literal(true) }).strict(),
  ]),
  first_answer: z.object({ verdict: z.enum(["right", "not_quite"]), correction: z.string().trim().min(1).max(1000).optional() }).strict(),
} as const satisfies Record<InterviewCardType, z.ZodType>;

export type InterviewCardAnswer<T extends InterviewCardType> = z.infer<(typeof cardAnswerSchemas)[T]>;
export type InterviewCardRef<T extends InterviewCardType> = z.infer<(typeof cardRefSchemas)[T]>;

/** How an answer was given, for telemetry: a pick among offered choices, words, or a skip. */
export const cardAnswerKind = (answer: unknown): "chip" | "typed" | "skip" => {
  if (typeof answer !== "object" || answer === null) return "chip";
  if ("skip" in answer) return "skip";
  return "url" in answer || "text" in answer || "correction" in answer ? "typed" : "chip";
};
