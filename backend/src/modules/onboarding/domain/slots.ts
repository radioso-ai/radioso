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

export const slotSourceRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("page"), documentId: z.string().uuid().nullable(), url: z.string().url().max(2048) }),
  z.object({ kind: z.literal("document"), documentId: z.string().uuid(), page: z.number().int().positive().nullable() }),
  z.object({ kind: z.literal("operator"), copilotMessageId: z.string().uuid().nullable() }),
]);
export type SlotSourceRef = z.infer<typeof slotSourceRefSchema>;

const confidence = z.enum(["high", "medium", "low"]);
const languageTag = z.string().min(2).max(35);

const citedSourceSchema = z.object({
  documentId: z.string().uuid(),
  title: z.string().max(500),
  url: z.string().max(2048).nullable(),
  page: z.number().int().positive().nullable(),
  /** "Read 2nd of 41": where the cited page stands among the pages its source read. */
  readPosition: z.object({ position: z.number().int().positive(), of: z.number().int().positive() }).nullable(),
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
      urls: z.array(z.string().url().max(2048)).max(3),
      outcome: z.enum(["ranked", "no_picks", "no_candidates", "model_failed"]),
    })).max(20),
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
  notes: z.object({ items: z.array(z.object({ text: z.string().min(1).max(1000), origin: z.enum(["operator"]) })).max(50) }),
} as const;

export type SlotKey = keyof typeof slotValueSchemas;
export type SlotValue<K extends SlotKey> = z.infer<(typeof slotValueSchemas)[K]>;
export const slotKeys = Object.keys(slotValueSchemas) as SlotKey[];

/** The slots an operator answers through the answers route. */
export const answerableSlotKeys = ["first_question", "procedure", "notes"] as const satisfies readonly SlotKey[];
export type AnswerableSlotKey = (typeof answerableSlotKeys)[number];

export const isSlotKey = (key: string): key is SlotKey => key in slotValueSchemas;

/** A stored value read back through its key's schema; null when it no longer matches. */
export const readSlotValue = <K extends SlotKey>(key: K, value: unknown): SlotValue<K> | null => {
  const parsed = slotValueSchemas[key].safeParse(value);
  return parsed.success ? (parsed.data as SlotValue<K>) : null;
};
