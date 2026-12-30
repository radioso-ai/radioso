import type { ChatGatewayUsageContext } from "../contracts/chatGateway.js";
import type { LlmCapabilityResolveInput } from "../../../shared/infra/llm/workspaceContext.js";
import { CONTEXT_VARIABLES_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import {
  renderContextBlockWithBound,
  type ContextVariableRenderBoundConfig,
} from "../../context-variables/public.js";
import { SharedAnswerInstructionBuilder } from "../../retrieval/public.js";
import type { PreparedSession } from "./chatSessionPreparer.js";
import {
  pageContextConditionFor,
  renderPageContextCondition,
  type PageContextCondition,
} from "./pageRead/pageContextCondition.js";
import { buildAgentChatWorkspaceContext } from "./agentChatWorkspaceContext.js";
import { renderSelectedItem } from "./replyBlocks/selectedItemText.js";

/**
 * Capability-agnostic answer-composition utilities shared by every terminal answer
 * skill (retrieval, social, identity, …). It knows how to build the instruction
 * block, visitor-context block, and the workspace/usage contexts a model call needs —
 * nothing about whether an answer is grounded. Skills own their own prompt and
 * generation; this just removes the boilerplate they share.
 */
export class ChatAnswerSupport {
  private readonly assistantInstructionBuilder = new SharedAnswerInstructionBuilder();
  private readonly loggedBoundedContext = new WeakSet<PreparedSession>();

  constructor(
    private readonly contextVariableRenderBound: ContextVariableRenderBoundConfig =
      CONTEXT_VARIABLES_BEHAVIOR.renderBound,
    private readonly logger?: Pick<AppLogger, "debug">,
  ) {}

  buildChatWorkspaceContext(session: PreparedSession): LlmCapabilityResolveInput {
    return buildAgentChatWorkspaceContext(session.agent);
  }

  buildChatUsageContext(
    session: PreparedSession,
    accountId: string | undefined,
    attemptKey: string,
  ): ChatGatewayUsageContext {
    return {
      accountId: accountId ?? null,
      workspaceId: session.agent.workspaceId,
      conversationId: session.conversation.id,
      messageId: session.userMessage.id,
      surface: "assistant",
      operation: "answer",
      attemptKey,
      ...(session.usageAttemptScope ? { attemptScope: session.usageAttemptScope } : {}),
      ...session.usageAttribution,
    };
  }

  buildAnswerInstructionBlock(session: PreparedSession): string {
    const responseSettings = session.retrieval.responseSettings;
    return this.assistantInstructionBuilder.buildCombinedBlock({
      responseIdentity: session.retrieval.responseIdentity,
      customInstruction: responseSettings?.customInstruction,
      responseLanguagePolicy: responseSettings?.responseLanguagePolicy,
      responseLanguage: session.responseLanguage,
    });
  }

  /**
   * Render the turn's context: its renderable visitor-context fragments (page + always-surfaced
   * variables), then the card the visitor picked, when the turn is a pick.
   */
  buildContextBlock(session: PreparedSession): string {
    const visitorContext = this.buildVisitorContextBlock(session);
    const selected = session.itemSelection ? renderSelectedItem(session.itemSelection) : "";
    return [visitorContext, selected].filter((block) => block.length > 0).join("\n\n");
  }

  private buildVisitorContextBlock(session: PreparedSession): string {
    const rendered = renderContextBlockWithBound(
      session.resolvedContext?.renderFragments ?? [],
      this.contextVariableRenderBound,
    );
    const { dropped, clamped, kept } = rendered.variableBound;
    if (this.logger && !this.loggedBoundedContext.has(session) && (dropped.length > 0 || clamped.length > 0)) {
      this.loggedBoundedContext.add(session);
      this.logger.debug(
        {
          event: "context_variables_render_bounded",
          workspaceId: session.agent.workspaceId,
          conversationId: session.conversation.id,
          renderedVariables: kept.length,
          droppedVariables: dropped.length,
          droppedVariableNames: dropped.map((entry) => entry.variableName),
          clampedVariables: clamped.length,
          clampedVariableNames: clamped.map((entry) => entry.variableName),
        },
        "Context-variable rendering bounded",
      );
    }
    return rendered.block;
  }

  pageContextCondition(session: PreparedSession): PageContextCondition | null {
    return pageContextConditionFor(session.pageReadOutcome);
  }

  buildPromptWithContext(prompt: string, session: PreparedSession): string {
    const blocks = [
      this.buildContextBlock(session),
      renderPageContextCondition(this.pageContextCondition(session)),
    ].filter((block) => block.length > 0);
    return blocks.length > 0 ? `${prompt}\n\n${blocks.join("\n\n")}` : prompt;
  }
}
