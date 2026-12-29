import { routineDefinitionDraftInputSchema, routineValidationCodes } from "@radioso/routine-definition";
import { z } from "zod";

import { routineOrigins } from "../../../shared/domain/routineOrigin.js";

/**
 * The brief's slots: the closed set of keys, and each value's schema. The table accepts any
 * identifier, so a later slice adds a key here without a migration. No slot holds visitor content:
 * values are the operator's own business facts, what the first read found in their material, and
 * the results of the jobs that read it.
 */

export const slotOrigins = ["source", "operator", "operator_choice", "operator_kept", "assumed", "generated", "fixed"] as const;
export type SlotOrigin = (typeof slotOrigins)[number];

export const slotStatuses = ["pending", "proposed", "settled", "skipped", "declined"] as const;
export type SlotStatus = (typeof slotStatuses)[number];

/** Origins an operator gave; nothing a job writes ever replaces them. */
export const OPERATOR_ORIGINS: readonly SlotOrigin[] = ["operator", "operator_choice", "operator_kept"];

/** The longest URL a slot stores; a job leaves a longer one out of the slot it writes. */
export const SLOT_URL_MAX_LENGTH = 2048;
/** The most sites a brief keeps a ranking for. */
export const RANKED_SOURCES_MAX = 20;

export const slotSourceRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("page"), documentId: z.string().uuid().nullable(), url: z.string().url().max(SLOT_URL_MAX_LENGTH) }),
  z.object({ kind: z.literal("document"), documentId: z.string().uuid(), page: z.number().int().positive().nullable() }),
  z.object({ kind: z.literal("operator"), copilotMessageId: z.string().uuid().nullable() }),
]);
export type SlotSourceRef = z.infer<typeof slotSourceRefSchema>;

/** Why a draft turn answered as it did: a closed set the card has one line for. */
export const turnWhyValues = [
  "failed",
  "handed_off",
  "took_details",
  "material_disagrees",
  "out_of_scope",
  "unclear_question",
  "not_in_material",
  "partly_answered",
  "answered",
  "answered_without_sources",
] as const;
export type TurnWhy = (typeof turnWhyValues)[number];

const confidence = z.enum(["high", "medium", "low"]);
/** The most notes a brief keeps. */
export const NOTES_MAX_ITEMS = 50;
const languageTag = z.string().min(2).max(35);

const citedSourceSchema = z.object({
  documentId: z.string().uuid(),
  title: z.string().max(500),
  url: z.string().max(SLOT_URL_MAX_LENGTH).nullable(),
  page: z.number().int().positive().nullable(),
  /** "Read 2nd of 41": where the cited page stands among the pages its source read. */
  readPosition: z.object({ position: z.number().int().positive(), of: z.number().int().positive() }).nullable(),
});

/** The budget the purpose has in the agent's instruction. */
export const PURPOSE_MAX_LENGTH = 600;

/** The budget the voice has in the agent's instruction: its line and its style, joined by a line break. */
const VOICE_MAX_LENGTH = 800;
export const VOICE_LINE_MAX_LENGTH = 200;
export const VOICE_STYLE_MAX_LENGTH = VOICE_MAX_LENGTH - VOICE_LINE_MAX_LENGTH - 1;
/** The budget the operator's own adjustment to the voice has, kept as they wrote it. */
export const VOICE_ADJUSTMENT_MAX_LENGTH = 300;
export const NAME_MAX_LENGTH = 200;

/** One voice the assistant could have: told to the operator in their language, heard by visitors in theirs. */
const voiceShape = {
  /** A short name for the voice, in the operator's language. */
  label: z.string().min(1).max(80),
  /** How the voice sounds, in one line, in the operator's language. */
  line: z.string().min(1).max(VOICE_LINE_MAX_LENGTH),
  /** How the assistant speaks in this voice, for its instruction, in the operator's language. */
  style: z.string().min(1).max(VOICE_STYLE_MAX_LENGTH),
  /** The assistant's opening words in this voice, in the visitors' language. */
  greeting: z.string().min(1).max(500),
  /** The first answer rewritten in this voice, in the visitors' language; null without a first answer. */
  sample: z.string().min(1).max(1500).nullable(),
  /** The page whose way of talking the voice follows; null when the material had none. */
  sourceRef: slotSourceRefSchema.nullable(),
};

/** A rule as the starter pack drafts it. The agents module validates it when it is applied. */
const neverListDirectiveSchema = z.object({
  name: z.string().min(1),
  condition: z.union([z.object({ kind: z.literal("always") }), z.object({ kind: z.literal("contextual"), description: z.string().min(1) })]),
  action: z.string().min(1),
}).passthrough();
const routineValidationSchema = z.object({
  ok: z.boolean(),
  diagnostics: z.array(z.object({ code: z.enum(routineValidationCodes), location: z.string(), message: z.string() })),
});

export const slotValueSchemas = {
  business_name: z.object({ text: z.string().min(1).max(200), confidence }),
  agent_language: z.object({ tag: languageTag }),
  contact_email: z.object({ email: z.string().email().max(254), confidence }),
  likely_questions: z.object({
    items: z.array(z.object({ text: z.string().min(1).max(300), confidence, sourceRef: slotSourceRefSchema.nullable() })).max(3),
  }),
  needs_person: z.object({
    items: z.array(z.object({
      situation: z.string().min(1).max(300),
      quote: z.string().max(300),
      confidence,
      sourceRef: slotSourceRefSchema.nullable(),
    })).max(2),
  }),
  /** How the material talks, for the voice options; `found` is false for a price list or a spec sheet. */
  voice_samples: z.object({
    found: z.boolean(),
    samples: z.array(z.object({ label: z.string().min(1).max(80), excerpt: z.string().min(1).max(400), sourceRef: slotSourceRefSchema.nullable() })).max(3),
  }),
  first_question: z.object({ text: z.string().min(1).max(2000), language: languageTag.nullable() }),
  /** The pages ranked for the first question, one entry per site. An entry with no URLs ranked nothing. */
  ranked_pages: z.object({
    sources: z.array(z.object({
      sourceId: z.string().uuid(),
      urls: z.array(z.string().url().max(SLOT_URL_MAX_LENGTH)).max(3),
      outcome: z.enum(["ranked", "no_picks", "no_candidates", "model_failed"]),
    })).max(RANKED_SOURCES_MAX),
  }),
  /** The draft's first answer. Its text stays in Test Chat's store, under Test Chat's retention. */
  first_answer: z.object({
    question: z.string().min(1).max(2000),
    testSessionId: z.string().uuid(),
    turnId: z.string().uuid(),
    attemptId: z.string().uuid(),
    /** What was ready when the turn ran, so the card never overstates what was read. */
    readSoFar: z.object({ pages: z.number().int().nonnegative(), files: z.number().int().nonnegative() }),
    cited: z.array(citedSourceSchema).max(10),
    /** Why the draft answered as it did, from the turn's typed facts. Absent on an answer stored before turns reported them. */
    why: z.enum(turnWhyValues).optional(),
  }),
  /**
   * What the operator said of the first answer, and the question that answer was to: a verdict on an
   * earlier question's answer is no verdict on the current one. A correction also becomes a note, so
   * it is as long as a note.
   */
  first_answer_verdict: z.object({
    verdict: z.enum(["right", "not_quite"]),
    correction: z.string().min(1).max(1000).nullable(),
    questionDigest: z.string().regex(/^[0-9a-f]{16}$/u),
  }),
  procedure: z.object({ text: z.string().min(1).max(2000) }),
  /** The routine drafted from the procedure, with how it came to be and what the validator said. Skipped when none could be written. */
  routine: z.object({
    draft: routineDefinitionDraftInputSchema,
    origin: z.enum(routineOrigins),
    validation: routineValidationSchema,
  }),
  /** The rules the assistant never breaks: drafted from the procedure, then kept or dropped by the operator. */
  never_list: z.object({
    items: z.array(z.object({
      itemKey: z.string().min(1).max(64),
      directive: neverListDirectiveSchema,
      origin: z.enum(["generated", "operator"]),
      kept: z.boolean(),
    })).max(6),
  }),
  /** What the assistant is for, in the operator's language: the first part of the agent's instruction. */
  purpose: z.object({ text: z.string().min(1).max(PURPOSE_MAX_LENGTH) }),
  notes: z.object({ items: z.array(z.object({ text: z.string().min(1).max(1000), origin: z.enum(["operator"]) })).max(NOTES_MAX_ITEMS) }),
  /** Three voices and three names to choose from, written for the brief's two languages. */
  voice_options: z.object({
    voices: z.array(z.object(voiceShape)).min(1).max(3),
    names: z.array(z.object({ text: z.string().min(1).max(NAME_MAX_LENGTH), reason: z.string().min(1).max(300) })).min(1).max(3),
    /** The material showed no way of talking of its own, so the voices are suggestions. */
    noVoiceInSource: z.boolean(),
  }),
  /** The voice the operator chose, or the first one when they skipped; `greetingKept` is false once its greeting was unticked. */
  voice: z.object({
    index: z.number().int().min(0).max(2),
    ...voiceShape,
    adjustment: z.string().min(1).max(VOICE_ADJUSTMENT_MAX_LENGTH).nullable(),
    greetingKept: z.boolean(),
  }),
  /** The assistant's name. */
  name: z.object({ text: z.string().trim().min(1).max(NAME_MAX_LENGTH) }),
} as const;

export type SlotKey = keyof typeof slotValueSchemas;
export type SlotValue<K extends SlotKey> = z.infer<(typeof slotValueSchemas)[K]>;

/** The slots an operator answers through the answers route. */
export const answerableSlotKeys = ["first_question", "procedure", "notes"] as const satisfies readonly SlotKey[];
export type AnswerableSlotKey = (typeof answerableSlotKeys)[number];

/** The longest text an answer to the slot takes, read from the slot's own schema. */
export const answerTextMaxLength = (slot: AnswerableSlotKey): number =>
  (slot === "notes" ? slotValueSchemas.notes.shape.items.element.shape.text : slotValueSchemas[slot].shape.text).maxLength ?? 0;

/** A value its slot's schema refuses. It names the key only, never the value. */
export class InvalidSlotValueError extends Error {
  constructor(readonly key: string) {
    super(`The ${key} slot's value does not match its schema`);
    this.name = "InvalidSlotValueError";
  }
}

const isEmptyObject = (value: unknown): boolean =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;

/** Why a job left a slot skipped: it had nothing to work from, or it gave up. */
export const slotSkipReasons = ["nothing_to_suggest_from", "options_failed"] as const;
export type SlotSkipReason = (typeof slotSkipReasons)[number];
const skippedValueSchema = z.object({ skipReason: z.enum(slotSkipReasons) }).strict();

/** The reason a skipped slot holds; null for one skipped without a reason. */
export const slotSkipReasonOf = (value: unknown): SlotSkipReason | null => {
  const parsed = skippedValueSchema.safeParse(value);
  return parsed.success ? parsed.data.skipReason : null;
};

/**
 * The value a slot write stores, checked before it is stored: every slot write goes through this.
 * A proposed or settled value matches its key's schema; a pending, skipped or declined slot may
 * hold the empty value `{}`, or `{ skipReason }` instead.
 */
export const slotValueToStore = (input: { key: SlotKey; status: SlotStatus; value: unknown }): unknown => {
  const parsed = slotValueSchemas[input.key].safeParse(input.value);
  if (parsed.success) return parsed.data;
  if (input.status !== "proposed" && input.status !== "settled") {
    if (isEmptyObject(input.value)) return {};
    if (slotSkipReasonOf(input.value) !== null) return input.value;
  }
  throw new InvalidSlotValueError(input.key);
};

/** A stored value read back through its key's schema; null when it no longer matches. */
export const readSlotValue = <K extends SlotKey>(key: K, value: unknown): SlotValue<K> | null => {
  const parsed = slotValueSchemas[key].safeParse(value);
  return parsed.success ? (parsed.data as SlotValue<K>) : null;
};
