import type { Expression, ExpressionBuilder, SqlBool } from "kysely";

import type {
  ConversationDataEraser,
  ConversationErasureScope,
  VisitorKeyDataEraser,
  VisitorKeyErasureScope,
} from "../../../shared/domain/conversationDataErasure.js";
import { anyOf } from "../../../shared/infra/kysely/sqlHelpers.js";
import type { DB, Db } from "../../../shared/infra/kysely/types.js";

/**
 * Erases the voice sessions of erased conversations, and the calls the website embed started for an
 * erased visitor whose first turn never came: the session key, the visitor's key and public session
 * that started the call, and where the call's recording is. The conversation link is SET NULL, so a
 * conversation deleted any other way leaves the row, and with it the way to the recording; an
 * erasure reads the recordings through `VendorHeldConversationDataEraser` before this runs, and asks
 * the vendor to delete them once it committed. A workspace's rows cascade with it; the workspace
 * scope removes them too, after the same read. Each erased session's shared memory
 * (`voice_session_memories`) goes first: it names the same session key, and a row whose request
 * stored no exchange has no conversation link to cascade from.
 */
export class VoiceSessionEraser implements ConversationDataEraser, VisitorKeyDataEraser {
  readonly owner = "voice-channel";

  constructor(private readonly db: Db) {}

  async erase(scope: ConversationErasureScope): Promise<number> {
    if (scope.kind === "conversations" && scope.conversationIds.length === 0) {
      return 0;
    }
    const memories = scope.kind === "conversations"
      ? await this.eraseMemoriesOf(scope.workspaceId, (eb) => anyOf(eb.ref("voice_sessions.conversation_id"), scope.conversationIds, "uuid[]"))
      : Number((await this.db.deleteFrom("voice_session_memories").where("workspace_id", "=", scope.workspaceId).executeTakeFirst()).numDeletedRows);
    const deleted = await this.db
      .deleteFrom("voice_sessions")
      .where("workspace_id", "=", scope.workspaceId)
      .$if(scope.kind === "conversations", (qb) =>
        qb.where((eb) => anyOf(eb.ref("conversation_id"), scope.kind === "conversations" ? scope.conversationIds : [], "uuid[]")))
      .executeTakeFirst();
    return memories + Number(deleted.numDeletedRows);
  }

  async eraseVisitorKey(scope: VisitorKeyErasureScope): Promise<number> {
    const memories = await this.eraseMemoriesOf(scope.workspaceId, (eb) => eb("voice_sessions.started_visitor_key", "=", scope.visitorKey));
    const deleted = await this.db
      .deleteFrom("voice_sessions")
      .where("workspace_id", "=", scope.workspaceId)
      .where("started_visitor_key", "=", scope.visitorKey)
      .executeTakeFirst();
    return memories + Number(deleted.numDeletedRows);
  }

  /** Deletes the shared memory of the workspace's voice sessions that `sessions` picks. */
  private async eraseMemoriesOf(
    workspaceId: string,
    sessions: (eb: ExpressionBuilder<DB, "voice_session_memories" | "voice_sessions">) => Expression<SqlBool>,
  ): Promise<number> {
    const deleted = await this.db
      .deleteFrom("voice_session_memories")
      .where("voice_session_memories.workspace_id", "=", workspaceId)
      .where((eb) => eb.exists(eb
        .selectFrom("voice_sessions")
        .select("voice_sessions.id")
        .where("voice_sessions.workspace_id", "=", workspaceId)
        .whereRef("voice_sessions.agent_id", "=", "voice_session_memories.agent_id")
        .whereRef("voice_sessions.vendor", "=", "voice_session_memories.vendor")
        .whereRef("voice_sessions.session_key", "=", "voice_session_memories.session_key")
        .where(sessions)))
      .executeTakeFirst();
    return Number(deleted.numDeletedRows);
  }
}
