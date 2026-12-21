import {
  routineRunOutcomes,
  type FirstConversationFacts,
  type FirstConversationSource,
  type RoutineRunOutcome,
  type VisitorSourceChannel,
} from "../../modules/onboarding/contracts/firstConversation.js";
import { HAND_OFF_DELIVERY_KINDS } from "../../modules/onboarding/contracts/setupOutcomes.js";
import { latestNoticeOf } from "../../modules/onboarding/domain/handOffDelivery.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import { visitorConversationsOf } from "./visitorConversations.js";

/** A notice leaves a row per address and one for its webhook; this reads the newest few. */
const NOTICE_ROW_LIMIT = 10;

const channelOf = (value: string | null): VisitorSourceChannel | null => (value === "anonymous" || value === "website_embed" ? value : null);
const routineOutcomeOf = (value: string | null): RoutineRunOutcome | null => routineRunOutcomes.find((outcome) => outcome === value) ?? null;

/**
 * The first conversation of an agent's brief, read from the rows. Nothing here reads a message's
 * text: the facts are when and where the conversation began, the routine that ran and the notice
 * its hand-off produced.
 */
export class FirstConversationRepository implements FirstConversationSource {
  constructor(private readonly db: Db) {}

  /** The earliest counted conversation since `since`; `since` keeps a brief from announcing a conversation older than itself. */
  findFirstQuery(input: { workspaceId: string; agentId: string; since: Date }) {
    return visitorConversationsOf(this.db, input.workspaceId, input.agentId)
      .select("c.id")
      .where("c.created_at", ">=", input.since)
      .orderBy("c.created_at", "asc")
      .orderBy("c.id", "asc")
      .limit(1);
  }

  async findFirst(input: { workspaceId: string; agentId: string; since: Date }): Promise<{ conversationId: string } | null> {
    const row = await this.findFirstQuery(input).executeTakeFirst();
    return row ? { conversationId: row.id } : null;
  }

  async facts(input: { workspaceId: string; agentId: string; conversationId: string }): Promise<FirstConversationFacts | null> {
    const { workspaceId, agentId, conversationId } = input;
    const conversation = await this.db
      .selectFrom("conversations")
      .select(["id", "created_at", "source_channel"])
      .where("workspace_id", "=", workspaceId)
      .where("agent_id", "=", agentId)
      .where("id", "=", conversationId)
      .where("purpose", "=", "production")
      .executeTakeFirst();
    const channel = channelOf(conversation?.source_channel ?? null);
    if (!conversation || channel === null) return null;
    const [latestRun, handedOff, deliveries] = await Promise.all([
      this.db.selectFrom("routine_runs").select(["routine_id", "outcome"])
        .where("workspace_id", "=", workspaceId).where("conversation_id", "=", conversationId)
        .orderBy("started_at", "desc").orderBy("execution_id", "desc").limit(1).executeTakeFirst(),
      this.db.selectFrom("routine_runs").select("execution_id")
        .where("workspace_id", "=", workspaceId).where("conversation_id", "=", conversationId).where("outcome", "=", "handoff")
        .limit(1).executeTakeFirst(),
      // Both channels: one notice leaves a row per address and one for its webhook.
      this.db.selectFrom("notification_deliveries").select(["request_id", "outcome", "channel", "recipient_email", "webhook_host"])
        .where("workspace_id", "=", workspaceId).where("conversation_id", "=", conversationId).where("kind", "in", HAND_OFF_DELIVERY_KINDS)
        .orderBy("created_at", "desc").orderBy("id", "desc").limit(NOTICE_ROW_LIMIT).execute(),
    ]);
    const delivery = latestNoticeOf(deliveries.map((row) => ({
      requestId: row.request_id,
      outcome: row.outcome,
      channel: row.channel === "webhook" ? "webhook" as const : "email" as const,
      recipient: row.recipient_email ?? row.webhook_host,
    })));
    return {
      conversationId: conversation.id,
      startedAt: new Date(conversation.created_at),
      channel,
      routine: latestRun ? { routineId: latestRun.routine_id, outcome: routineOutcomeOf(latestRun.outcome) } : null,
      routineHandedOff: handedOff !== undefined,
      latestDelivery: delivery?.outcome ?? null,
      latestDeliveryRecipient: delivery?.recipient ?? null,
    };
  }
}
