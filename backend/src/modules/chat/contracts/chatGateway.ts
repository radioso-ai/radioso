import type { MessageRecord } from "../../../shared/domain/messageRecord.js";
import type { ModelCallUsageContext } from "../../../shared/domain/modelCallUsageContext.js";
import type {
  JsonSchemaResponseFormat,
  ReasoningEffort,
  ReusableInputBoundary,
  TextGenerationStopReason,
} from "../../../shared/infra/llm/providerTypes.js";
import type { LlmCapabilityResolveInput } from "../../../shared/infra/llm/workspaceContext.js";

export type ChatGatewayUsageContext = ModelCallUsageContext;

export interface ChatGatewayGenerationOptions {
  maxOutputTokens?: number;
  reasoningEffort?: ReasoningEffort;
  responseFormat?: JsonSchemaResponseFormat;
}

/**
 * For a caller that reports how a completion ended. Only `answer` fills it: every call the
 * provider answers overwrites `stopReason` with that completion's (undefined when the provider
 * gives none) and `model` with the model that answered, including a blank one that `answer`
 * then fails. `streamAnswer` ignores it.
 */
export interface ChatGatewayCompletionRecord {
  stopReason?: TextGenerationStopReason;
  model?: string;
}

export interface ChatGatewayInput {
  query: string;
  history: MessageRecord[];
  prompt: string;
  systemPrompt?: string;
  reusableInputBoundary?: ReusableInputBoundary;
  /**
   * When set, the gateway resolves the chat model for this workspace
   * (with optional agent-level override) before delegating. When omitted,
   * the gateway uses the env-default chat client.
   */
  workspaceContext?: LlmCapabilityResolveInput;
  usageContext: ChatGatewayUsageContext;
  generation?: ChatGatewayGenerationOptions;
  signal?: AbortSignal;
  completionRecord?: ChatGatewayCompletionRecord;
  /**
   * The visitor reads the completion as written, as plain text. A gateway that guards visitor
   * text removes addresses nothing in this input holds. Unset for a completion something else
   * reads first, such as a structured envelope.
   */
  writesVisitorText?: boolean;
  /**
   * The string property of a structured completion (`generation.responseFormat`) the visitor
   * reads. A gateway that guards visitor text guards that property's value and leaves the rest
   * of the object as written.
   */
  visitorTextField?: string;
}

export interface ChatGateway {
  answer(input: ChatGatewayInput): Promise<string>;
  streamAnswer(input: ChatGatewayInput): AsyncIterable<string>;
}
