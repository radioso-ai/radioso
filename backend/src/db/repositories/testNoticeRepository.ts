import { sql } from "kysely";

import type {
  NoticeReceiptRecording,
  NoticeReceiptStore,
  TestNoticeCounter,
} from "../../modules/operatorNotifications/public.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/**
 * What the delivery log holds about test notices: how many a workspace sent today, and the one-time
 * mark that a copy's link was confirmed.
 */
export class TestNoticeRepository implements NoticeReceiptStore, TestNoticeCounter {
  constructor(private readonly db: Db) {}

  async countSince(input: { workspaceId: string; since: Date }): Promise<number> {
    const row = await this.db
      .selectFrom("notification_deliveries")
      .select(sql<string>`count(distinct request_id)`.as("sent"))
      .where("workspace_id", "=", input.workspaceId)
      .where("kind", "=", "test")
      .where("created_at", ">=", input.since)
      .executeTakeFirstOrThrow();
    return Number(row.sent);
  }

  async recordReceipt(deliveryId: string, at: Date): Promise<NoticeReceiptRecording> {
    // The `received_at IS NULL` guard is the whole race: two concurrent confirmations queue on the
    // row lock, and the second finds it already set and updates nothing.
    const recorded = await this.db
      .updateTable("notification_deliveries")
      .set({ received_at: at, updated_at: at })
      .where("id", "=", deliveryId)
      .where("kind", "=", "test")
      .where("channel", "=", "email")
      .where("outcome", "=", "sent")
      .where("received_at", "is", null)
      .returning(["workspace_id", "agent_id", "request_id", "created_at"])
      .executeTakeFirst();
    if (recorded) {
      return {
        status: "recorded",
        workspaceId: recorded.workspace_id,
        agentId: recorded.agent_id,
        requestId: recorded.request_id,
        sentAt: new Date(recorded.created_at),
      };
    }
    const existing = await this.db
      .selectFrom("notification_deliveries")
      .select(["kind", "channel", "outcome", "received_at"])
      .where("id", "=", deliveryId)
      .executeTakeFirst();
    if (!existing) return { status: "missing" };
    const confirmable = existing.kind === "test" && existing.channel === "email" && existing.outcome === "sent";
    return confirmable && existing.received_at ? { status: "repeat" } : { status: "unusable" };
  }
}
