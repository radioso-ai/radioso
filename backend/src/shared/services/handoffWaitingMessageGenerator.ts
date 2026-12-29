import { randomUUID } from "node:crypto";

import type { MessageRecord } from "../domain/messageRecord.js";
import { CHAT_BEHAVIOR } from "../domain/behaviorConfig.js";
import type { ModelCallUsageContext } from "../domain/modelCallUsageContext.js";
import type { ModelInferencePipeline } from "../infra/llm/modelInferencePipeline.js";
import type { LlmCapabilityResolveInput } from "../infra/llm/workspaceContext.js";
import { loadPromptTemplate, renderPromptTemplate } from "../infra/prompts/promptLoader.js";

/**
 * What happens next for a visitor waiting on a person: a teammate joins the chat, or the team
 * answers later, either wherever it can (`team_reply`) or at the email address the visitor gave.
 */
export type HandoffFollowUp = "joining" | "team_reply" | "team_reply_by_email";

const FOLLOW_UP_PROMPTS: Readonly<Record<HandoffFollowUp, string>> = {
  joining: "chat/handoff-waiting-joining.md",
  team_reply: "chat/handoff-waiting-team-reply.md",
  team_reply_by_email: "chat/handoff-waiting-team-reply-by-email.md",
};

export interface HandoffWaitingMessageInput {
  query: string;
  history: MessageRecord[];
  followUp: HandoffFollowUp;
  workspaceContext?: LlmCapabilityResolveInput;
  usageContext?: ModelCallUsageContext;
  /** Aborts the provider call, such as when a newer turn on the conversation supersedes this one. */
  signal?: AbortSignal;
}

export interface HandoffWaitingMessageGenerator {
  // Returns a short, conversation-language line saying what happens next (`followUp`),
  // or "" when no message could be generated (the caller renders nothing in that case).
  generate(input: HandoffWaitingMessageInput): Promise<string>;
}

const formatConversationContext = (messages: MessageRecord[]): string =>
  messages
    .map((message) => `${message.role.toUpperCase()}: ${message.content}`)
    .join("\n");

const fallbackUsageContext = (
  input: HandoffWaitingMessageInput,
): ModelCallUsageContext => ({
  workspaceId: input.workspaceContext?.workspaceId ?? "unknown",
  requestId: randomUUID(),
  surface: "assistant",
  operation: "handoff_waiting_message",
  attemptKey: "handoff_waiting",
});

export class LlmHandoffWaitingMessageGenerator implements HandoffWaitingMessageGenerator {
  constructor(private readonly inference: ModelInferencePipeline) {}

  async generate(input: HandoffWaitingMessageInput): Promise<string> {
    const { text } = await this.inference.complete({
      operation: input.usageContext ?? fallbackUsageContext(input),
      prompt: renderPromptTemplate("chat/handoff-waiting-message.md", {
        follow_up: loadPromptTemplate(FOLLOW_UP_PROMPTS[input.followUp]),
        context_section: formatConversationContext(input.history) || "No prior context",
        query: input.query,
      }),
      reasoningEffort: CHAT_BEHAVIOR.intentRouting.reasoningEffort,
      maxOutputTokens: 128,
      signal: input.signal,
    });

    return text.trim();
  }
}
