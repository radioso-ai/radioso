import type { EarlierActionResultStore } from "../../modules/chat/contracts/earlierActionResults.js";
import { readRecordedActionResults, type RecordedActionResult } from "../../shared/domain/recordedActionResult.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/** Reads back what a conversation's replies told the visitor of their skills' results. */
export class EarlierActionResultRepository implements EarlierActionResultStore {
  constructor(private readonly db: Db) {}

  async listBefore(input: {
    workspaceId: string;
    conversationId: string;
    beforeMessageId: string;
    limit: number;
  }): Promise<RecordedActionResult[]> {
    // The boundary is read in Postgres at the column's own precision, as the history window's is
    // (`MessageRepository.listBeforeByConversationId`). Each row holds at least one result.
    const rows = await this.db
      .selectFrom("messages")
      .select("action_results")
      .where("workspace_id", "=", input.workspaceId)
      .where("conversation_id", "=", input.conversationId)
      .where("role", "=", "assistant")
      .where("action_results", "is not", null)
      .where((eb) => eb(
        eb.refTuple("created_at", "id"),
        "<",
        eb.selectFrom("messages as boundary")
          .select(["boundary.created_at", "boundary.id"])
          .where("boundary.id", "=", input.beforeMessageId)
          .where("boundary.workspace_id", "=", input.workspaceId)
          .where("boundary.conversation_id", "=", input.conversationId)
          .$asTuple("created_at", "id"),
      ))
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .limit(input.limit)
      .execute();
    return rows.flatMap((row) => readRecordedActionResults(row.action_results)).slice(0, input.limit);
  }
}
