import { z } from "zod";

import { FILES_PER_SOURCE, PASTED_TEXT_MAX_CHARS } from "../contracts/briefs.js";
import { NAME_MAX_LENGTH, SLOT_URL_MAX_LENGTH, VOICE_ADJUSTMENT_MAX_LENGTH, type SlotStatus } from "../contracts/slots.js";

/**
 * The interview's cards: the one the brief waits on, the ones Ray may show next, and what each
 * takes as an answer. Pure: the brief's facts go in, the plan comes out.
 */

/** The card types onboarding answers. */
export const interviewCardTypes = ["sources", "question", "first_answer", "voice", "name"] as const;
export type InterviewCardType = (typeof interviewCardTypes)[number];

/** The slots a question card asks. */
export const questionSlots = ["first_question", "procedure"] as const;
export type QuestionSlot = (typeof questionSlots)[number];

export type InterviewCard =
  | { readonly card: "sources" }
  | { readonly card: "question"; readonly slot: QuestionSlot }
  | { readonly card: "first_answer" }
  | { readonly card: "voice" }
  | { readonly card: "name" }
  /** Once the job description is signed: publish the assistant and open the link. */
  | { readonly card: "go_live" }
  /** Once a visitor has used the link: whose conversation was it. */
  | { readonly card: "first_conversation" };

/**
 * The cards Ray shows through `show_onboarding_card`; the first answer's and the first
 * conversation's arrive with the events that report them.
 */
export const showableCardTypes = ["sources", "question", "voice", "name", "go_live"] as const;
export type ShowableCard = Extract<InterviewCard, { card: (typeof showableCardTypes)[number] }>;

interface InterviewFacts {
  readonly signed: boolean;
  readonly sourceCount: number;
  readonly slotStatus: (key: string) => SlotStatus | null;
  /** The current question's first answer is on the brief. */
  readonly firstAnswerReady: boolean;
  /** The operator gave a verdict on that answer; one on an earlier question's answer does not count. */
  readonly firstAnswerJudged: boolean;
  /** The voices and names to choose from are on the brief. */
  readonly identityOptionsReady: boolean;
  /** The agent has a published revision; read only for a signed brief. */
  readonly published: boolean;
  /** A visitor used the link and the operator has not said whose that conversation was. */
  readonly firstConversationPending: boolean;
}

export interface InterviewPlan {
  /** What the interview waits on, the card open in the thread or the next one; null when nothing is asked. */
  readonly openCard: InterviewCard | null;
  readonly allowedCards: readonly ShowableCard[];
}

const answered = (status: SlotStatus | null): boolean => status === "settled" || status === "skipped";

/**
 * Material first, then the operator's own question, then what they make of the first answer, then
 * the voice and the name once their options are drafted, then the procedure. The procedure's card
 * follows the question's, the voice and name cards follow their options, more material is taken
 * until the brief is signed. A signed brief asks for going live until the assistant is published,
 * and for the first conversation's answer once a visitor has used the link.
 */
export const planInterview = (facts: InterviewFacts): InterviewPlan => {
  if (facts.signed) {
    if (facts.firstConversationPending) return { openCard: { card: "first_conversation" }, allowedCards: [] };
    return facts.published ? { openCard: null, allowedCards: [] } : { openCard: { card: "go_live" }, allowedCards: [{ card: "go_live" }] };
  }
  const questionAnswered = answered(facts.slotStatus("first_question"));
  const procedureAnswered = answered(facts.slotStatus("procedure"));
  const voiceAsked = facts.identityOptionsReady && !answered(facts.slotStatus("voice"));
  const nameAsked = facts.identityOptionsReady && !answered(facts.slotStatus("name"));
  const allowedCards: ShowableCard[] = [
    ...(questionAnswered ? [] : [{ card: "question", slot: "first_question" } as const]),
    ...(questionAnswered && !procedureAnswered ? [{ card: "question", slot: "procedure" } as const] : []),
    ...(voiceAsked ? [{ card: "voice" } as const] : []),
    ...(nameAsked ? [{ card: "name" } as const] : []),
    { card: "sources" },
  ];
  const openCard: InterviewCard | null =
    facts.sourceCount === 0 ? { card: "sources" }
      : !questionAnswered ? { card: "question", slot: "first_question" }
        : facts.firstAnswerReady && !facts.firstAnswerJudged ? { card: "first_answer" }
          : voiceAsked ? { card: "voice" }
            : nameAsked ? { card: "name" }
              : !procedureAnswered ? { card: "question", slot: "procedure" }
                : null;
  return { openCard, allowedCards };
};

const uuid = z.string().uuid();
const digest = z.string().regex(/^[0-9a-f]{16}$/u);

/** What a card's row holds: the brief, and the slot or question it is about. */
export const cardRefSchemas = {
  sources: z.object({ briefId: uuid }).strict(),
  question: z.object({ briefId: uuid, slot: z.enum(questionSlots) }).strict(),
  first_answer: z.object({ briefId: uuid, questionDigest: digest }).strict(),
  /** The voices and names the card offers, by digest: options drafted again make it stale. */
  voice: z.object({ briefId: uuid, optionsDigest: digest }).strict(),
  name: z.object({ briefId: uuid, optionsDigest: digest }).strict(),
} as const satisfies Record<InterviewCardType, z.ZodType>;

/** The most voices and names the options hold. */
const IDENTITY_OPTIONS_MAX = 3;

/** The most guesses a question card offers: the first read keeps three likely questions and two hand-off situations. */
const CHIPS_MAX = 3;
/** A guess's longest text: the first read's likely questions and hand-off situations are this long at most. */
const CHIP_TEXT_MAX = 300;

/** What a click on each card answers. Typed words go through the composer and `record_brief_answer`. */
export const cardAnswerSchemas = {
  sources: z.union([
    z.object({ url: z.string().trim().min(1).max(SLOT_URL_MAX_LENGTH) }).strict(),
    z.object({ documentIds: z.array(uuid).min(1).max(FILES_PER_SOURCE) }).strict(),
    z.object({ text: z.string().trim().min(1).max(PASTED_TEXT_MAX_CHARS), title: z.string().trim().min(1).max(200).optional() }).strict(),
    z.object({ tellMyself: z.literal(true) }).strict(),
  ]),
  question: z.union([
    // The guess's words ride with its place, so a list the first read rewrote since cannot record another guess.
    z.object({ chip: z.number().int().min(0).max(CHIPS_MAX - 1), text: z.string().min(1).max(CHIP_TEXT_MAX) }).strict(),
    z.object({ skip: z.literal(true) }).strict(),
  ]),
  first_answer: z.object({ verdict: z.enum(["right", "not_quite"]), correction: z.string().trim().min(1).max(1000).optional() }).strict(),
  /** A skip keeps the first voice, marked assumed. */
  voice: z.union([
    z.object({ index: z.number().int().min(0).max(IDENTITY_OPTIONS_MAX - 1), adjustment: z.string().trim().min(1).max(VOICE_ADJUSTMENT_MAX_LENGTH).optional() }).strict(),
    z.object({ skip: z.literal(true) }).strict(),
  ]),
  /** A name picked from the card, or one the operator typed; a skip leaves the brief to choose one, marked assumed. */
  name: z.union([
    z.object({ name: z.string().trim().min(1).max(NAME_MAX_LENGTH), how: z.enum(["chose", "typed"]) }).strict(),
    z.object({ skip: z.literal(true) }).strict(),
  ]),
} as const satisfies Record<InterviewCardType, z.ZodType>;

export type InterviewCardAnswer<T extends InterviewCardType> = z.infer<(typeof cardAnswerSchemas)[T]>;
export type InterviewCardRef<T extends InterviewCardType> = z.infer<(typeof cardRefSchemas)[T]>;

/** How an answer was given, for telemetry: a pick among offered choices, words, files, the operator's own account to come, or a skip. */
export const cardAnswerKind = (answer: unknown): "chip" | "typed" | "upload" | "tell_myself" | "skip" => {
  if (typeof answer !== "object" || answer === null) return "chip";
  if ("skip" in answer) return "skip";
  if ("documentIds" in answer) return "upload";
  if ("tellMyself" in answer) return "tell_myself";
  if ("chip" in answer) return "chip";
  if ("how" in answer) return answer.how === "typed" ? "typed" : "chip";
  return "url" in answer || "text" in answer || "correction" in answer ? "typed" : "chip";
};
