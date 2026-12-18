import type { CopilotThreadStore } from "../../modules/operatorCopilot/public.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/** Postgres {@link CopilotThreadStore} over `copilot_conversations` and `copilot_messages`. */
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
}
