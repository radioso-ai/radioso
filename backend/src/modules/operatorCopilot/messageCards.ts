import type { ZodType } from "zod";

import type { AccountPermission } from "../account/public.js";
import type { AgentTraceEvent } from "../../shared/agent-runtime/index.js";
import { AppError, forbidden } from "../../shared/domain/errors.js";
import type { CopilotCurrentAuthorizationPort } from "./contracts.js";
import type { CopilotStoredCard, CopilotThreadStore } from "./threadStore.js";

/** The identifier `copilot_message_cards.card_type` accepts. */
export const CARD_TYPE_PATTERN = /^[a-z][a-z0-9_]{0,62}$/u;

/** What a card shows, read from server state each time it is presented. */
export type CopilotCardData = Readonly<Record<string, unknown>>;

/**
 * A kind of card Ray's messages can carry, contributed from composition the way proposal adapters
 * are. The card row holds only `cardRef` (a small reference such as `{briefId, slot}`); `present`
 * reads what the card shows from the owner's state, so the live stream and a reload show the same
 * card because they make the same call.
 */
export interface CopilotCardType<TAnswer = unknown> {
  readonly cardType: string;
  /** What the operator must hold to answer the card; every one is required. */
  readonly permissions: readonly AccountPermission[];
  readonly answerSchema: ZodType<TAnswer>;
  /** Null when the card's subject is gone; the card is then left out of the thread. */
  present(input: { workspaceId: string; cardRef: CopilotCardData }): Promise<CopilotCardData | null>;
  /**
   * Settles the answer with the card's owner, before the card is marked answered, so a failure
   * between the two leaves the owner told and the card open. Idempotent per `cardId`: the owner
   * keeps the first answer, reports a repeat of it as `recorded` again, and a different later
   * answer as `already_answered`. A throw refuses the answer and leaves the card open.
   */
  answer(input: { workspaceId: string; operatorUserId: string; cardId: string; cardRef: CopilotCardData; answer: TAnswer }): Promise<"recorded" | "already_answered">;
  /**
   * The card the owner asks next once a card of this type is answered in this thread, read after
   * the answer settles; null when it asks nothing next. The turn that carries the answer shows it
   * with Ray's reply, so the operator never waits on Ray to ask for it.
   */
  next?(thread: { workspaceId: string; operatorUserId: string; conversationId: string }): Promise<{ readonly cardType: string; readonly cardRef: CopilotCardData } | null>;
}

/** A card as the operator sees it, live on the `card` event and on every reload of its message. */
export interface CopilotCardView {
  readonly cardId: string;
  readonly cardType: string;
  readonly data: CopilotCardData;
  readonly answeredAt: string | null;
  /** The operator message that answered the card: the thread shows it as the card's receipt. */
  readonly answerMessageId: string | null;
}

export type CopilotCardRegistry = ReadonlyMap<string, CopilotCardType>;

export const createCopilotCardRegistry = (types: ReadonlyArray<CopilotCardType>): CopilotCardRegistry => {
  const registry = new Map<string, CopilotCardType>();
  for (const type of types) {
    if (!CARD_TYPE_PATTERN.test(type.cardType)) throw new Error(`Copilot card type is not an identifier: ${type.cardType}`);
    if (registry.has(type.cardType)) throw new Error(`Copilot card type registered twice: ${type.cardType}`);
    registry.set(type.cardType, type);
  }
  return registry;
};

/** The one producer of a card's view. Null for a type this deployment does not register, or a subject that is gone. */
const presentCopilotCard = async (registry: CopilotCardRegistry, workspaceId: string, card: CopilotStoredCard): Promise<CopilotCardView | null> => {
  const type = registry.get(card.cardType);
  if (!type) return null;
  const data = await type.present({ workspaceId, cardRef: card.cardRef });
  if (data === null) return null;
  return { cardId: card.id, cardType: card.cardType, data, answeredAt: card.answeredAt?.toISOString() ?? null, answerMessageId: card.answerMessageId };
};

const cardNotFound = (): AppError => new AppError(404, "card_not_found", "That card is not in this conversation.");
const cardAlreadyAnswered = (): AppError => new AppError(409, "card_already_answered", "That card has already been answered.");

/** Where the answer failed the card's schema, by path and code only: the answer itself never rides in the error. */
const invalidCardAnswer = (issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; code: string }>): AppError =>
  new AppError(400, "invalid_card_answer", "The answer does not fit the card.", {
    issues: issues.slice(0, 10).map((issue) => ({ path: issue.path.map(String).join("."), code: issue.code })),
  });

/** What card handling reads: the store the rows live in and the types this deployment registers. */
interface CopilotCardDeps {
  readonly threads: CopilotThreadStore;
  readonly cards: CopilotCardRegistry;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The card a tool's result names, read back from the store rather than taken from the result: a
 * card streams only when this conversation holds it, and only a card this turn created, since one
 * already on an earlier message stays there on reload. A card that cannot be presented costs the
 * operator that card, not the turn, and its reload leaves it out the same way.
 */
export const copilotCardFromTrace = async (
  deps: CopilotCardDeps,
  trace: AgentTraceEvent,
  scope: { workspaceId: string; conversationId: string },
  onFailure: (error: unknown) => void,
): Promise<CopilotCardView | null> => {
  if (trace.kind !== "tool_call_completed" || !isRecord(trace.output)) return null;
  const { cardId, cardType } = trace.output;
  if (typeof cardId !== "string" || typeof cardType !== "string" || !deps.cards.has(cardType)) return null;
  try {
    const stored = await deps.threads.findCard({ ...scope, cardId });
    return stored && stored.messageId === null ? await presentCopilotCard(deps.cards, scope.workspaceId, stored) : null;
  } catch (error) {
    onFailure(error);
    return null;
  }
};

const sameCardRef = (left: CopilotCardData, right: CopilotCardData): boolean => {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
};

/** The conversation's unanswered card of this type and reference: one open card per question, never two. */
export const findOpenCopilotCard = async (
  threads: Pick<CopilotThreadStore, "listCards">,
  scope: { workspaceId: string; conversationId: string },
  card: { cardType: string; cardRef: CopilotCardData },
): Promise<CopilotStoredCard | undefined> =>
  (await threads.listCards(scope)).find((stored) => stored.answeredAt === null && stored.cardType === card.cardType && sameCardRef(stored.cardRef, card.cardRef));

/**
 * The card a turn that answers a card shows with its reply: the one the answered card's owner asks
 * next. `shown` when this reply carries it; `open_above` when it is still unanswered on an earlier
 * message, which keeps it, so the reply points there instead of showing it twice. Null when the
 * owner asks nothing next, or names a card this deployment cannot present.
 */
export type CopilotCardAfterAnswer =
  | { readonly placement: "shown"; readonly view: CopilotCardView; readonly slot?: string }
  | { readonly placement: "open_above"; readonly cardType: string; readonly slot?: string };

export const copilotCardAfterAnswer = async (
  deps: CopilotCardDeps,
  answered: CopilotStoredCard,
  thread: { workspaceId: string; operatorUserId: string; conversationId: string },
): Promise<CopilotCardAfterAnswer | null> => {
  const next = await deps.cards.get(answered.cardType)?.next?.(thread);
  const type = next ? deps.cards.get(next.cardType) : undefined;
  if (!next || !type) return null;
  const scope = { workspaceId: thread.workspaceId, conversationId: thread.conversationId };
  const open = await findOpenCopilotCard(deps.threads, scope, next);
  const slot = typeof next.cardRef.slot === "string" ? { slot: next.cardRef.slot } : {};
  if (open && open.messageId !== null) return { placement: "open_above", cardType: open.cardType, ...slot };
  const card = open ?? await deps.threads.createCard({ ...scope, cardType: next.cardType, cardRef: next.cardRef });
  const view = await presentCopilotCard(deps.cards, thread.workspaceId, card);
  return view ? { placement: "shown", view, ...slot } : null;
};

/** Each message with the cards it carries, for a reload of the thread. */
export const withCopilotCards = async <TMessage extends { readonly id: string }>(
  deps: CopilotCardDeps,
  scope: { workspaceId: string; conversationId: string },
  messages: ReadonlyArray<TMessage>,
  onFailure: (error: unknown) => void,
): Promise<ReadonlyArray<TMessage & { readonly cards?: ReadonlyArray<CopilotCardView> }>> => {
  const stored = (await deps.threads.listCards(scope)).filter((card) => card.messageId !== null);
  if (stored.length === 0) return messages;
  const views = await Promise.all(stored.map(async (card) => {
    try {
      const view = await presentCopilotCard(deps.cards, scope.workspaceId, card);
      return view ? { messageId: card.messageId, view } : null;
    } catch (error) {
      onFailure(error);
      return null;
    }
  }));
  const byMessage = new Map<string, CopilotCardView[]>();
  for (const entry of views) if (entry?.messageId) byMessage.set(entry.messageId, [...(byMessage.get(entry.messageId) ?? []), entry.view]);
  return messages.map((message) => (byMessage.has(message.id) ? { ...message, cards: byMessage.get(message.id) } : message));
};

/**
 * Settles a card answer with the card's owner before the model runs: the card must be on one of
 * this conversation's messages and of a registered type, the operator must hold its permissions
 * now, the answer must fit its schema, and the card must still be open. The owner hears first and
 * keeps the first answer, so two clicks cannot both answer and a failure before the card is marked
 * loses nothing: answering again settles it. Without a store or registry no card is found.
 */
export const settleCopilotCardAnswer = async (
  deps: { readonly threads: CopilotThreadStore | undefined; readonly cards: CopilotCardRegistry | undefined; readonly currentAuthorization: CopilotCurrentAuthorizationPort; readonly now: () => Date },
  input: { workspaceId: string; accountId: string; operatorUserId: string; conversationId: string; cardId: string; answer: unknown },
): Promise<CopilotStoredCard> => {
  const { threads, cards } = deps;
  const card = threads && cards ? await threads.findCard({ workspaceId: input.workspaceId, conversationId: input.conversationId, cardId: input.cardId }) : null;
  const type = card ? cards?.get(card.cardType) : undefined;
  if (!threads || !card || !type || card.messageId === null) throw cardNotFound();
  const permitted = await deps.currentAuthorization.hasAllPermissions({ workspaceId: input.workspaceId, accountId: input.accountId, operatorUserId: input.operatorUserId, requiredPermissions: type.permissions });
  if (!permitted) throw forbidden("You do not have permission to answer this card.");
  const parsed = type.answerSchema.safeParse(input.answer);
  if (!parsed.success) throw invalidCardAnswer(parsed.error.issues);
  if (card.answeredAt !== null) throw cardAlreadyAnswered();
  const outcome = await type.answer({ workspaceId: input.workspaceId, operatorUserId: input.operatorUserId, cardId: card.id, cardRef: card.cardRef, answer: parsed.data });
  await threads.markCardAnswered({ workspaceId: input.workspaceId, cardId: card.id, answeredAt: deps.now() });
  if (outcome === "already_answered") throw cardAlreadyAnswered();
  return card;
};
