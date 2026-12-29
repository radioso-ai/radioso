import type {
  HandoffFollowUp,
  HandoffWaitingMessageGenerator,
} from "../../../shared/services/handoffWaitingMessageGenerator.js";
import { setTraceAttributes } from "../../../shared/observability/tracing/operations.js";
import type { ConversationOwnershipRecord } from "../../handoff/public.js";
import type { PreparedSession } from "./chatSessionPreparer.js";
import { isHumanAgentMessage } from "./handoffOwnership.js";

/** Says what a visitor whose conversation waits for a person can expect next. */
export interface HandoffFollowUpReader {
  read(input: { workspaceId: string; conversationId: string }): Promise<HandoffFollowUp>;
}

/**
 * The one short line a visitor gets on a human-owned (suppressed) turn, in the conversation's
 * language. Best-effort: on any failure it is "" and the caller renders nothing rather than
 * failing the turn.
 */
export class HandoffWaitingLine {
  constructor(
    private readonly generator: HandoffWaitingMessageGenerator | undefined,
    private readonly followUps: HandoffFollowUpReader | undefined,
  ) {}

  async forTurn(input: {
    workspaceId: string;
    accountId?: string;
    query: string;
    session: PreparedSession;
    ownership: ConversationOwnershipRecord | null;
    signal: AbortSignal | undefined;
  }): Promise<string> {
    const { session } = input;
    // The line covers the wait for a person. Once a teammate has replied in the thread the wait is
    // over, so further suppressed turns stay silent and leave the conversation to them.
    if (!this.generator || session.history.some(isHumanAgentMessage)) {
      return "";
    }
    try {
      const followUp = await this.followUpFor(input);
      const message = await this.generator.generate({
        query: input.query,
        history: session.history,
        followUp,
        signal: input.signal,
        workspaceContext: { workspaceId: input.workspaceId },
        usageContext: {
          accountId: input.accountId,
          workspaceId: input.workspaceId,
          conversationId: session.conversation.id,
          messageId: session.userMessage.id,
          surface: "assistant",
          operation: "handoff_waiting_message",
          attemptKey: "handoff_waiting",
        },
      });
      setTraceAttributes({
        "chat.handoff.waiting_message_generated": message.length > 0,
        "chat.handoff.waiting_follow_up": followUp,
      });
      return message;
    } catch {
      setTraceAttributes({ "chat.handoff.waiting_message_generated": false });
      return "";
    }
  }

  /** A teammate who claimed the conversation is in it, whatever route the hand-off took to reach them. */
  private async followUpFor(input: {
    workspaceId: string;
    session: PreparedSession;
    ownership: ConversationOwnershipRecord | null;
  }): Promise<HandoffFollowUp> {
    if (!this.followUps || input.ownership?.ownerUserId) {
      return "joining";
    }
    return this.followUps.read({ workspaceId: input.workspaceId, conversationId: input.session.conversation.id });
  }
}
