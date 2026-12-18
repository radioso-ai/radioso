import { randomUUID } from "node:crypto";

import type { CopilotPostState, CopilotPostedMessage, CopilotStoredCard, CopilotThreadHead, CopilotThreadStore } from "../../modules/operatorCopilot/public.js";
import type { Db } from "../../shared/infra/kysely/types.js";

interface CardRow {
  id: string;
  workspace_id: string;
  conversation_id: string;
  message_id: string | null;
  card_type: string;
  card_ref: unknown;
  answered_at: Date | null;
  answer_message_id: string | null;
  created_at: Date;
}

const cardColumns = ["id", "workspace_id", "conversation_id", "message_id", "card_type", "card_ref", "answered_at", "answer_message_id", "created_at"] as const;

const asCardRef = (value: unknown): Readonly<Record<string, unknown>> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const mapCard = (row: CardRow): CopilotStoredCard => ({
  id: row.id,
  workspaceId: row.workspace_id,
  conversationId: row.conversation_id,
  messageId: row.message_id,
  cardType: row.card_type,
  cardRef: asCardRef(row.card_ref),
  answeredAt: row.answered_at,
  answerMessageId: row.answer_message_id,
  createdAt: row.created_at,
});

/** Postgres {@link CopilotThreadStore} over `copilot_conversations`, `copilot_messages` and `copilot_message_cards`. */
export class CopilotThreadRepository implements CopilotThreadStore {
  constructor(private readonly db: Db) {}

  async countOperatorMessages(input: { workspaceId: string; conversationIds: readonly string[] }): Promise<number> {
    if (input.conversationIds.length === 0) return 0;
    const row = await this.db
      .selectFrom("copilot_messages")
      .innerJoin("copilot_conversations", "copilot_conversations.id", "copilot_messages.conversation_id")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("copilot_conversations.workspace_id", "=", input.workspaceId)
      .where("copilot_messages.conversation_id", "in", [...input.conversationIds])
      .where("copilot_messages.role", "=", "operator")
      .executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  async head(input: { workspaceId: string; operatorUserId: string; conversationId: string }): Promise<CopilotThreadHead | null> {
    const conversation = await this.db
      .selectFrom("copilot_conversations")
      .select(["status"])
      .where("id", "=", input.conversationId)
      .where("workspace_id", "=", input.workspaceId)
      .where("operator_user_id", "=", input.operatorUserId)
      .executeTakeFirst();
    if (!conversation) return null;
    // Ordered the way the conversation read orders its messages, so the head is the message it ends on.
    const latest = await this.db
      .selectFrom("copilot_messages")
      .select(["id"])
      .where("conversation_id", "=", input.conversationId)
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(1)
      .executeTakeFirst();
    return { latestMessageId: latest?.id ?? null, status: conversation.status === "running" ? "running" : "idle" };
  }

  async createCard(input: { workspaceId: string; conversationId: string; cardType: string; cardRef: Readonly<Record<string, unknown>> }): Promise<CopilotStoredCard> {
    const row = await this.db
      .insertInto("copilot_message_cards")
      .values({ id: randomUUID(), workspace_id: input.workspaceId, conversation_id: input.conversationId, card_type: input.cardType, card_ref: JSON.stringify(input.cardRef) })
      .returning(cardColumns)
      .executeTakeFirstOrThrow();
    return mapCard(row);
  }

  async attachCardsToMessage(input: { workspaceId: string; conversationId: string; cardIds: readonly string[]; messageId: string }): Promise<void> {
    if (input.cardIds.length === 0) return;
    await this.db
      .updateTable("copilot_message_cards")
      .set({ message_id: input.messageId })
      .where("workspace_id", "=", input.workspaceId)
      .where("conversation_id", "=", input.conversationId)
      .where("id", "in", [...input.cardIds])
      .where("message_id", "is", null)
      .execute();
  }

  async findCard(input: { workspaceId: string; conversationId: string; cardId: string }): Promise<CopilotStoredCard | null> {
    const row = await this.db
      .selectFrom("copilot_message_cards")
      .select(cardColumns)
      .where("id", "=", input.cardId)
      .where("workspace_id", "=", input.workspaceId)
      .where("conversation_id", "=", input.conversationId)
      .executeTakeFirst();
    return row ? mapCard(row) : null;
  }

  async listCards(input: { workspaceId: string; conversationId: string }): Promise<ReadonlyArray<CopilotStoredCard>> {
    const rows = await this.db
      .selectFrom("copilot_message_cards")
      .select(cardColumns)
      .where("conversation_id", "=", input.conversationId)
      .where("workspace_id", "=", input.workspaceId)
      .orderBy("created_at", "asc")
      .orderBy("id", "asc")
      .execute();
    return rows.map(mapCard);
  }

  async markCardAnswered(input: { workspaceId: string; cardId: string; answeredAt: Date }): Promise<void> {
    await this.db
      .updateTable("copilot_message_cards")
      .set({ answered_at: input.answeredAt })
      .where("id", "=", input.cardId)
      .where("workspace_id", "=", input.workspaceId)
      .where("answered_at", "is", null)
      .execute();
  }

  async postState(input: { workspaceId: string; conversationId: string; messageId: string }): Promise<CopilotPostState> {
    const conversation = await this.db
      .selectFrom("copilot_conversations")
      .select(["status"])
      .where("id", "=", input.conversationId)
      .where("workspace_id", "=", input.workspaceId)
      .executeTakeFirst();
    if (!conversation) return "conversation_gone";
    const posted = await this.db
      .selectFrom("copilot_messages")
      .select(["id"])
      .where("id", "=", input.messageId)
      .where("conversation_id", "=", input.conversationId)
      .executeTakeFirst();
    if (posted) return "posted";
    return conversation.status === "running" ? "turn_running" : "open";
  }

  async postMessage(input: CopilotPostedMessage): Promise<"posted" | "duplicate" | "conversation_gone" | "turn_running"> {
    return this.db.transaction().execute(async (trx) => {
      // The row lock orders this write against a turn taking the thread: a turn that starts now
      // waits for the commit, and one already running is seen here.
      const conversation = await trx
        .selectFrom("copilot_conversations")
        .select(["status"])
        .where("id", "=", input.conversationId)
        .where("workspace_id", "=", input.workspaceId)
        .forUpdate()
        .executeTakeFirst();
      if (!conversation) return "conversation_gone";
      // A proposal stays on the message that carried it first, such as Ray's reply that handed it back: posting it again says nothing new.
      if (input.attach && "proposal" in input.attach) {
        const shown = await trx.selectFrom("copilot_proposals").select(["message_id"]).where("id", "=", input.attach.proposal.proposalId).where("workspace_id", "=", input.workspaceId).executeTakeFirst();
        if (shown?.message_id && shown.message_id !== input.messageId) return "duplicate";
      }
      if (conversation.status === "running" && input.whileTurnRuns === "wait") {
        const posted = await trx.selectFrom("copilot_messages").select(["id"]).where("id", "=", input.messageId).executeTakeFirst();
        return posted ? "duplicate" : "turn_running";
      }
      const inserted = await trx
        .insertInto("copilot_messages")
        .values({ id: input.messageId, conversation_id: input.conversationId, role: "copilot", content: input.content, outcome: "completed", activity: JSON.stringify([]) })
        .onConflict((conflict) => conflict.column("id").doNothing())
        .returning(["id"])
        .executeTakeFirst();
      if (!inserted) return "duplicate";
      if (input.attach && "card" in input.attach) {
        const { cardId, cardType, cardRef } = input.attach.card;
        await trx
          .insertInto("copilot_message_cards")
          .values({ id: cardId, workspace_id: input.workspaceId, conversation_id: input.conversationId, message_id: input.messageId, card_type: cardType, card_ref: JSON.stringify(cardRef) })
          .execute();
      }
      if (input.attach && "proposal" in input.attach) {
        await trx
          .updateTable("copilot_proposals")
          .set({ message_id: input.messageId })
          .where("id", "=", input.attach.proposal.proposalId)
          .where("workspace_id", "=", input.workspaceId)
          .where("conversation_id", "=", input.conversationId)
          .where("message_id", "is", null)
          .execute();
      }
      return "posted";
    });
  }

  async recordCardAnswerMessage(input: { workspaceId: string; cardId: string; answerMessageId: string }): Promise<void> {
    await this.db
      .updateTable("copilot_message_cards")
      .set({ answer_message_id: input.answerMessageId })
      .where("id", "=", input.cardId)
      .where("workspace_id", "=", input.workspaceId)
      .execute();
  }
}
