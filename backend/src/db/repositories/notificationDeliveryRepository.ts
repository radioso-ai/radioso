import type { OnConflictBuilder } from "kysely";

import type {
  NotificationDeliveryPosition,
  NotificationDeliveryRecord,
  NotificationDeliveryStore,
  NotificationDeliverySubject,
  NotificationKind,
  RecipientDelivery,
  RecipientDeliveryOutcome,
  WebhookDelivery,
} from "../../modules/operatorNotifications/public.js";
import type { DB, Db } from "../../shared/infra/kysely/types.js";

/**
 * The per-address record of notices, and of their webhooks. Email rows are keyed by action request
 * and address, a webhook row by action request alone, so a retried request updates what it wrote
 * before, and timestamps come from the application's clock to the
 * millisecond so a page cursor (which carries a JavaScript date) never falls between two rows that
 * were written together.
 */
export class NotificationDeliveryRepository implements NotificationDeliveryStore {
  constructor(private readonly db: Db) {}

  async upsert(
    subject: NotificationDeliverySubject,
    deliveries: readonly RecipientDelivery[],
  ): Promise<void> {
    // One outcome per address: the last one a caller reports for it wins.
    const { conversationId } = subject;
    const byEmail = new Map(deliveries.map((delivery) => [delivery.email, delivery]));
    const at = new Date();
    await this.db.transaction().execute(async (transaction) => {
      for (const [email, { outcome, id }] of byEmail) {
        const insert = transaction.insertInto("notification_deliveries");
        const onConflict = (conflict: OnConflictBuilder<DB, "notification_deliveries">) => conflict
          .columns(["request_id", "recipient_email"])
          .doUpdateSet({ outcome, updated_at: at })
          // A mail that went out stays recorded as sent.
          .where("notification_deliveries.outcome", "<>", "sent");
        if (conversationId === null) {
          // A test notice has no conversation to take its workspace and agent from.
          await insert
            .values({
              ...(id ? { id } : {}),
              workspace_id: subject.workspaceId,
              agent_id: subject.agentId,
              conversation_id: null,
              request_id: subject.requestId,
              kind: subject.kind,
              recipient_email: email,
              outcome,
              created_at: at,
              updated_at: at,
            })
            .onConflict(onConflict)
            .execute();
          continue;
        }
        // Selected from the conversation so a conversation erased since the notice was sent leaves
        // nothing to write instead of failing, and so a notice that names no agent takes the
        // conversation's.
        await insert
          .columns([...(id ? ["id" as const] : []), "workspace_id", "agent_id", "conversation_id", "request_id", "kind", "recipient_email", "outcome", "created_at", "updated_at"])
          .expression((eb) => eb
            .selectFrom("conversations as c")
            .select((selected) => [
              ...(id ? [selected.val(id).as("id")] : []),
              "c.workspace_id",
              selected.fn.coalesce(selected.val(subject.agentId), "c.agent_id").as("agent_id"),
              "c.id as conversation_id",
              selected.val(subject.requestId).as("request_id"),
              selected.val(subject.kind).as("kind"),
              selected.val(email).as("recipient_email"),
              selected.val(outcome).as("outcome"),
              selected.val(at).as("created_at"),
              selected.val(at).as("updated_at"),
            ])
            .where("c.id", "=", conversationId)
            .where("c.workspace_id", "=", subject.workspaceId))
          .onConflict(onConflict)
          .execute();
      }
    });
  }

  async upsertWebhook(subject: NotificationDeliverySubject, webhook: WebhookDelivery): Promise<void> {
    const { conversationId } = subject;
    const at = new Date();
    const insert = this.db.insertInto("notification_deliveries");
    const onConflict = (conflict: OnConflictBuilder<DB, "notification_deliveries">) => conflict
      .column("request_id")
      .where("channel", "=", "webhook")
      .doUpdateSet({ outcome: webhook.outcome, webhook_host: webhook.host, updated_at: at })
      // A webhook that answered stays recorded as sent.
      .where("notification_deliveries.outcome", "<>", "sent");
    if (conversationId === null) {
      await insert
        .values({
          workspace_id: subject.workspaceId,
          agent_id: subject.agentId,
          conversation_id: null,
          request_id: subject.requestId,
          kind: subject.kind,
          channel: "webhook",
          webhook_host: webhook.host,
          outcome: webhook.outcome,
          created_at: at,
          updated_at: at,
        })
        .onConflict(onConflict)
        .execute();
      return;
    }
    // Selected from the conversation for the same reasons as an address row.
    await insert
      .columns(["workspace_id", "agent_id", "conversation_id", "request_id", "kind", "channel", "webhook_host", "outcome", "created_at", "updated_at"])
      .expression((eb) => eb
        .selectFrom("conversations as c")
        .select((selected) => [
          "c.workspace_id",
          selected.fn.coalesce(selected.val(subject.agentId), "c.agent_id").as("agent_id"),
          "c.id as conversation_id",
          selected.val(subject.requestId).as("request_id"),
          selected.val(subject.kind).as("kind"),
          selected.val("webhook").as("channel"),
          selected.val(webhook.host).as("webhook_host"),
          selected.val(webhook.outcome).as("outcome"),
          selected.val(at).as("created_at"),
          selected.val(at).as("updated_at"),
        ])
        .where("c.id", "=", conversationId)
        .where("c.workspace_id", "=", subject.workspaceId))
      .onConflict(onConflict)
      .execute();
  }

  async list(workspaceId: string, query: {
    agentId?: string;
    outcome?: RecipientDeliveryOutcome;
    after: NotificationDeliveryPosition | null;
    limit: number;
  }): Promise<NotificationDeliveryRecord[]> {
    const { agentId, outcome, after } = query;
    const rows = await this.db
      .selectFrom("notification_deliveries")
      .select(["id", "agent_id", "conversation_id", "kind", "channel", "recipient_email", "webhook_host", "outcome", "received_at", "created_at", "updated_at"])
      .where("workspace_id", "=", workspaceId)
      .$if(agentId !== undefined, (builder) => builder.where("agent_id", "=", agentId!))
      .$if(outcome !== undefined, (builder) => builder.where("outcome", "=", outcome!))
      .$if(after !== null, (builder) => builder.where((eb) => eb.or([
        eb("created_at", "<", after!.createdAt),
        eb.and([eb("created_at", "=", after!.createdAt), eb("id", "<", after!.id)]),
      ])))
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(query.limit)
      .execute();
    return rows.map((row) => ({
      id: row.id,
      agentId: row.agent_id,
      conversationId: row.conversation_id,
      kind: row.kind as NotificationKind,
      channel: row.channel as NotificationDeliveryRecord["channel"],
      recipientEmail: row.recipient_email,
      webhookHost: row.webhook_host,
      outcome: row.outcome as RecipientDeliveryOutcome,
      receivedAt: row.received_at ? new Date(row.received_at) : null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    }));
  }
}
