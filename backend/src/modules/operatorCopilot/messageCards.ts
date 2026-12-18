import type { ZodType } from "zod";

import type { AccountPermission } from "../account/public.js";
import type { AgentTraceEvent } from "../../shared/agent-runtime/index.js";
import { AppError, forbidden } from "../../shared/domain/errors.js";
import type { CopilotCurrentAuthorizationPort } from "./contracts.js";
import type { CopilotStoredCard, CopilotThreadStore } from "./threadStore.js";

/** The identifier `copilot_message_cards.card_type` accepts. */
const CARD_TYPE_PATTERN = /^[a-z][a-z0-9_]{0,62}$/u;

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
  /** Settles the answer with the card's owner. Runs once per card: a second answer is refused before it gets here. */
  answer(input: { workspaceId: string; operatorUserId: string; cardRef: CopilotCardData; answer: TAnswer }): Promise<void>;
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
export interface CopilotCardDeps {
  readonly threads: CopilotThreadStore;
  readonly cards: CopilotCardRegistry;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The card a tool's result names, read back from the store rather than taken from the result: a
 * card streams only when this conversation holds it. A card that cannot be presented costs the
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
    return stored ? await presentCopilotCard(deps.cards, scope.workspaceId, stored) : null;
  } catch (error) {
    onFailure(error);
    return null;
  }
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
 * Settles a card answer with the card's owner before the model runs: the card must be this
 * conversation's and of a registered type, the operator must hold its permissions now, the answer
 * must fit its schema, and the card must still be open. The claim is taken first so two clicks
 * cannot both answer, and given back if the owner refuses the answer.
 */
export const settleCopilotCardAnswer = async (
  deps: CopilotCardDeps & { readonly currentAuthorization: CopilotCurrentAuthorizationPort; readonly now: () => Date },
  input: { workspaceId: string; accountId: string; operatorUserId: string; conversationId: string; cardId: string; answer: unknown },
): Promise<CopilotStoredCard> => {
  const card = await deps.threads.findCard({ workspaceId: input.workspaceId, conversationId: input.conversationId, cardId: input.cardId });
  const type = card ? deps.cards.get(card.cardType) : undefined;
  if (!card || !type) throw cardNotFound();
  const permitted = await deps.currentAuthorization.hasAllPermissions({ workspaceId: input.workspaceId, accountId: input.accountId, operatorUserId: input.operatorUserId, requiredPermissions: type.permissions });
  if (!permitted) throw forbidden("You do not have permission to answer this card.");
  const parsed = type.answerSchema.safeParse(input.answer);
  if (!parsed.success) throw invalidCardAnswer(parsed.error.issues);
  if (card.answeredAt !== null || !(await deps.threads.claimCardAnswer({ workspaceId: input.workspaceId, cardId: card.id, answeredAt: deps.now() }))) throw cardAlreadyAnswered();
  try {
    await type.answer({ workspaceId: input.workspaceId, operatorUserId: input.operatorUserId, cardRef: card.cardRef, answer: parsed.data });
  } catch (error) {
    await deps.threads.releaseCardAnswer({ workspaceId: input.workspaceId, cardId: card.id });
    throw error;
  }
  return card;
};
