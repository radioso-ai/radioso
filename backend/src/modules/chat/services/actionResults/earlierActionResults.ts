import {
  RECORDED_ACTION_RESULT_LIMITS,
  RECORDED_ACTION_RESULTS_METADATA_KEY,
  readRecordedActionResults,
  type RecordedActionResult,
} from "../../../../shared/domain/recordedActionResult.js";
import type { AppLogger } from "../../../../shared/observability/logger.js";
import { setTraceAttributes } from "../../../../shared/observability/tracing/operations.js";
import type { EarlierActionResultStore } from "../../contracts/earlierActionResults.js";
import type { PreparedSession } from "../chatSessionPreparer.js";

/**
 * The action results a turn's answer may repeat (#2045), newest reply first. A stored conversation
 * is read whole, past the window of history the turn was given; one with no row of its own, such
 * as Test Chat's, keeps them in its messages' metadata. The answer goes on without them when the
 * read fails: it then declines the question as it would for a value nothing recorded.
 */
export class EarlierActionResults {
  constructor(
    private readonly store: EarlierActionResultStore | undefined,
    private readonly logger?: Pick<AppLogger, "warn">,
  ) {}

  async forTurn(session: PreparedSession): Promise<RecordedActionResult[]> {
    // The history window holds the newest messages before this one, so an empty one has no reply.
    if (session.history.length === 0) {
      return [];
    }
    const results = session.conversationDurability === "ephemeral" ? this.fromHistory(session) : await this.fromStore(session);
    setTraceAttributes({ "chat.earlier_action_results.count": results.length });
    return results;
  }

  private fromHistory(session: PreparedSession): RecordedActionResult[] {
    return [...session.history].reverse()
      .filter((message) => message.role === "assistant")
      .flatMap((message) => readRecordedActionResults(message.metadata?.[RECORDED_ACTION_RESULTS_METADATA_KEY]))
      .slice(0, RECORDED_ACTION_RESULT_LIMITS.perAnswer);
  }

  private async fromStore(session: PreparedSession): Promise<RecordedActionResult[]> {
    const { workspaceId } = session.agent;
    const conversationId = session.conversation.id;
    try {
      return await this.store?.listBefore({
        workspaceId,
        conversationId,
        beforeMessageId: session.userMessage.id,
        limit: RECORDED_ACTION_RESULT_LIMITS.perAnswer,
      }) ?? [];
    } catch (error) {
      this.logger?.warn(
        { event: "chat.earlier_action_results.read_failed", workspaceId, conversationId, err: error },
        "Earlier action results could not be read; answering without them",
      );
      return [];
    }
  }
}
