import { readableSlotValue } from "@radioso/conversation-contract";

import type {
  HandoffCollectedValue,
  OperatorNoticeConversationFacts,
  OperatorNoticeTemplate,
  RoutineEndingOperatorNotification,
} from "./operatorNotification.js";
import {
  boundedVisitorText,
  NOTICE_SLOT_VALUE_MAX_LENGTH,
  validVisitorReplyTo,
} from "./visitorNotificationInput.js";

export const asString = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A picked card (#1763) reads as its title, and its link beside it, so the operator can open it. */
const itemText = (value: unknown): string | null => {
  const title = readableSlotValue(value);
  if (title === value || typeof title !== "string") return null;
  const link = isRecord(value) && typeof value.link === "string" ? value.link : null;
  return link ? `${title} (${link})` : title;
};

const boundedCollectedValue = (value: unknown): HandoffCollectedValue | null => {
  const text = typeof value === "string" ? value : itemText(value);
  if (text !== null) return boundedVisitorText(text, NOTICE_SLOT_VALUE_MAX_LENGTH);
  return typeof value === "number" || typeof value === "boolean" ? value : null;
};

/** Keeps only the slot values a notice can print, a picked card as its title; other structured values are left out. */
const collectedFromPayload = (value: unknown): Record<string, HandoffCollectedValue> | null => {
  if (!isRecord(value)) {
    return null;
  }
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
    const bounded = boundedCollectedValue(entry);
    return bounded === null ? [] : [[key, bounded]];
  }));
};

/** The masked keys the payload names, kept only for values it actually collected. */
const sensitiveSlotKeysFromPayload = (
  value: unknown,
  collected: Record<string, HandoffCollectedValue> | null,
): string[] => Array.isArray(value) && collected
  ? value.filter((key): key is string => typeof key === "string" && Object.hasOwn(collected, key))
  : [];

/**
 * What a routine-ending notice is about, resolved at delivery from the queued row's conversation.
 */
export interface RoutineEndingNotificationSubject {
  agentId: string | null;
  agentName: string | null;
  routineName: string | null;
  /** The routine's declared slot keys, in declaration order; absent when the routine no longer exists. */
  routineSlotKeys?: readonly string[];
  conversation?: OperatorNoticeConversationFacts;
}

/**
 * A queued payload's `collected` is jsonb, which stores an object's keys in its own order, so
 * the values come back out of the order the routine declares its slots in. The declared slots
 * lead, in that order; a key the routine no longer declares follows in its stored position.
 * Without the routine's slot order, the stored order stands.
 */
const inDeclaredSlotOrder = (
  collected: Record<string, HandoffCollectedValue>,
  slotKeys: readonly string[] | undefined,
): Record<string, HandoffCollectedValue> => {
  if (!slotKeys) {
    return collected;
  }
  const declared = new Set(slotKeys);
  const keys = [
    ...slotKeys.filter((key) => Object.hasOwn(collected, key)),
    ...Object.keys(collected).filter((key) => !declared.has(key)),
  ];
  return Object.fromEntries(keys.map((key) => [key, collected[key]]));
};

/** Keeps only the authored fields; an empty notice means "use the defaults, with no reply-to". */
const noticeFromPayload = (value: unknown): OperatorNoticeTemplate | null => {
  if (!isRecord(value)) {
    return null;
  }
  const subject = asString(value.subject);
  const intro = asString(value.intro);
  const replyToSlot = asString(value.replyToSlot);
  const includeAiSummary = value.includeAiSummary === true;
  return subject || intro || replyToSlot || includeAiSummary
    ? { ...(subject ? { subject } : {}), ...(intro ? { intro } : {}), ...(replyToSlot ? { replyToSlot } : {}), ...(includeAiSummary ? { includeAiSummary: true } : {}) }
    : null;
};

/**
 * The address collected in the field the notice names. Only the author's choice decides it, never
 * a field's key or the first address collected: a routine can collect several addresses, and a
 * guessed one sends the reply to a third party. An email field's value was checked as an address
 * when the routine stored it.
 */
const replyToFrom = (
  notice: OperatorNoticeTemplate | null,
  collected: Record<string, HandoffCollectedValue> | null,
): string | null => notice?.replyToSlot && collected && Object.hasOwn(collected, notice.replyToSlot)
  ? validVisitorReplyTo(collected[notice.replyToSlot])
  : null;

/** The address a queued routine-ending notice sends replies to, or null when it names none. */
export const noticeReplyToFromPayload = (payload: Record<string, unknown>): string | null =>
  replyToFrom(noticeFromPayload(payload.notice), collectedFromPayload(payload.collected));

/**
 * Builds the same {@link RoutineEndingOperatorNotification} the real dispatch handler sends, from
 * a `handoff.notify` or `completion.notify` action payload and its (already-resolved) subject.
 * Shared by the durable dispatch handler — whose subject comes from a database lookup — and a
 * Test Chat turn's notice preview — whose subject is already in memory from the turn that just
 * ran — so neither can drift from what {@link formatRoutineEndingNotification} renders for the
 * other.
 */
export const routineEndingNotificationFromAction = (input: {
  kind: RoutineEndingOperatorNotification["kind"];
  payload: Record<string, unknown>;
  /**
   * The queued action row's own ids: authoritative regardless of what the payload carries. A
   * routine action-step payload can carry visitor-filled variables under any key, so a payload
   * copy of these ids (even one the system wrote itself) must never override the row's own ids
   * for routing or lookups.
   */
  ids: { conversationId: string; workspaceId: string; agentId: string | null };
  /** Used only when the payload itself omits the field. */
  fallback: { reason: string };
  subject?: RoutineEndingNotificationSubject;
}): RoutineEndingOperatorNotification => {
  const conversationId = input.ids.conversationId;
  const workspaceId = input.ids.workspaceId;
  const agentId = input.ids.agentId ?? "unknown";
  const reason = asString(input.payload.reason) ?? input.fallback.reason;
  const routineId = asString(input.payload.routineId);
  const stored = collectedFromPayload(input.payload.collected);
  const collected = stored ? inDeclaredSlotOrder(stored, input.subject?.routineSlotKeys) : null;
  const notice = noticeFromPayload(input.payload.notice);
  const replyTo = replyToFrom(notice, stored);
  const sensitiveSlotKeys = sensitiveSlotKeysFromPayload(input.payload.sensitiveSlotKeys, stored);
  return {
    kind: input.kind,
    workspaceId,
    conversationId,
    agentId,
    reason,
    ...(input.subject ? { agentName: input.subject.agentName } : {}),
    ...(routineId ? { routine: { id: routineId, name: input.subject?.routineName ?? null } } : {}),
    ...(collected ? { collected } : {}),
    ...(sensitiveSlotKeys.length > 0 ? { sensitiveSlotKeys } : {}),
    ...(notice ? { notice } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(input.subject?.conversation ? { conversation: input.subject.conversation } : {}),
  };
};
