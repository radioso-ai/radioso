import {
  RECORDED_ACTION_RESULT_LIMITS,
  RECORDED_ACTION_RESULTS_METADATA_KEY,
  readRecordedActionResults,
  type RecordedActionResult,
} from "../../../../shared/domain/recordedActionResult.js";
import { renderPromptTemplate } from "../../../../shared/infra/prompts/promptLoader.js";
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

/** What an answer rests on besides its numbered Results, and the prompt that shows it. */
export interface AnswerEvidence {
  prompt: string;
  actionResults: readonly RecordedActionResult[];
  /** The prompt carries page or visitor context, which a turn without Results answers from. */
  carriesTurnContext: boolean;
}

/**
 * The turn's evidence with its earlier action results as a block of their own after the Results
 * and the turn's context, each value quoted as data. The prompt is unchanged when there are none.
 */
export const answerEvidence = (input: {
  /** The numbered Results alone. */
  resultsPrompt: string;
  /** The Results with the turn's page and visitor context. */
  prompt: string;
  actionResults: readonly RecordedActionResult[];
}): AnswerEvidence => ({
  prompt: input.actionResults.length === 0
    ? input.prompt
    : `${input.prompt}\n\n${renderPromptTemplate("chat/recorded-action-results.md", {
        results: input.actionResults
          .map(({ skillName, output, value }) => `- ${JSON.stringify({ skill: skillName, output, value })}`)
          .join("\n"),
      })}`,
  actionResults: input.actionResults,
  carriesTurnContext: input.prompt !== input.resultsPrompt,
});
