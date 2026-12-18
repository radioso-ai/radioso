import { z } from "zod";

import type { BriefSlotRecord } from "../contracts/briefs.js";
import { firstConversationBys } from "../contracts/briefs.js";
import { readSlotValue, type SlotKey, type SlotValue } from "../contracts/slots.js";

/**
 * The two cards that close the interview: going live, and whose the first conversation was. Their
 * references, their answers, and what the go-live card says guests get. Pure.
 */

export const launchCardTypes = ["go_live", "first_conversation"] as const;
export type LaunchCardType = (typeof launchCardTypes)[number];

const uuid = z.string().uuid();

export const launchCardRefSchemas = {
  go_live: z.object({ briefId: uuid }).strict(),
  /** The conversation is part of the reference, so a card never describes a conversation other than the one it announced. */
  first_conversation: z.object({ briefId: uuid, conversationId: uuid }).strict(),
} as const satisfies Record<LaunchCardType, z.ZodType>;

export const launchCardAnswerSchemas = {
  /** The click comes after the publish and the link switch, and is checked against the agent's real state. */
  go_live: z.object({ published: z.literal(true), linkEnabled: z.boolean() }).strict(),
  first_conversation: z.object({ by: z.enum(firstConversationBys) }).strict(),
} as const satisfies Record<LaunchCardType, z.ZodType>;

export type LaunchCardAnswer<T extends LaunchCardType> = z.infer<(typeof launchCardAnswerSchemas)[T]>;

/** What guests get once the assistant is live, as the signed brief holds it: the rules kept, the routine and the greeting. */
interface GuestsGet {
  readonly rules: number;
  readonly routineName: string | null;
  readonly greeting: boolean;
}

/**
 * A slot's value while it is part of the job description: drafted by the jobs (`proposed`) or
 * settled by the operator, and not declined, skipped or pending. Signing writes only what it
 * changes (the unticked items), so a kept rule or routine stays as the jobs drafted it.
 */
const inForce = <K extends SlotKey>(slots: readonly BriefSlotRecord[], key: K): SlotValue<K> | null => {
  const record = slots.find((slot) => slot.key === key);
  return record && (record.status === "proposed" || record.status === "settled") ? readSlotValue(key, record.value) : null;
};

/** The name and the voice are the operator's own choices or assumed ones, both written settled. */
const settled = <K extends SlotKey>(slots: readonly BriefSlotRecord[], key: K): SlotValue<K> | null => {
  const record = slots.find((slot) => slot.key === key);
  return record?.status === "settled" ? readSlotValue(key, record.value) : null;
};

export const guestsGetOf = (slots: readonly BriefSlotRecord[]): GuestsGet => ({
  rules: inForce(slots, "never_list")?.items.filter((rule) => rule.kept).length ?? 0,
  routineName: inForce(slots, "routine")?.draft.name ?? null,
  greeting: settled(slots, "voice")?.greetingKept === true,
});

/** The name the operator gave the assistant, when it is settled. */
export const assistantNameOf = (slots: readonly BriefSlotRecord[]): string | null => settled(slots, "name")?.text ?? null;
