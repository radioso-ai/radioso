import type { RecordedActionResult } from "../../../shared/domain/recordedActionResult.js";

/** The stored results a conversation's replies told the visitor (#2045). */
export interface EarlierActionResultStore {
  /**
   * The newest `limit` results recorded before the conversation's message `beforeMessageId`,
   * newest reply first. A boundary that is not a message of the conversation has none before it.
   */
  listBefore(input: {
    workspaceId: string;
    conversationId: string;
    beforeMessageId: string;
    limit: number;
  }): Promise<RecordedActionResult[]>;
}
