import { z } from "zod";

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

/** How the job description's routine came to be: drafted as written, redrafted once, or the fixed message-taking routine. */
const routineOrigins = ["drafted", "repaired", "fallback"] as const;


/**
 * Onboarding carries a drafted routine and its rules without owning their shape: the routines and
 * agents modules validate them when they are applied, so the brief keeps them as the objects the
 * starter pack returned and reads only the fields it shows.
 */
const opaqueObject = z.record(z.string(), z.unknown());
const neverListDirectiveSchema = z.object({
  name: z.string().min(1),
  condition: z.union([z.object({ kind: z.literal("always") }), z.object({ kind: z.literal("contextual"), description: z.string().min(1) })]),
  action: z.string().min(1),
}).passthrough();
const routineValidationSchema = z.object({
  ok: z.boolean(),
  diagnostics: z.array(z.object({ code: z.string(), location: z.string(), message: z.string() })),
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
  }),
  procedure: z.object({ text: z.string().min(1).max(2000) }),
  /** The routine drafted from the procedure, with how it came to be and what the validator said. Skipped when none could be written. */
  routine: z.object({
    draft: opaqueObject,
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

/**
 * The value a slot write stores, checked before it is stored: every slot write goes through this.
 * A proposed or settled value matches its key's schema; a pending, skipped or declined slot may
 * hold the empty value `{}` instead.
 */
export const slotValueToStore = (input: { key: SlotKey; status: SlotStatus; value: unknown }): unknown => {
  const parsed = slotValueSchemas[input.key].safeParse(input.value);
  if (parsed.success) return parsed.data;
  if (input.status !== "proposed" && input.status !== "settled" && isEmptyObject(input.value)) return {};
  throw new InvalidSlotValueError(input.key);
};

/** A stored value read back through its key's schema; null when it no longer matches. */
export const readSlotValue = <K extends SlotKey>(key: K, value: unknown): SlotValue<K> | null => {
  const parsed = slotValueSchemas[key].safeParse(value);
  return parsed.success ? (parsed.data as SlotValue<K>) : null;
};
