// The port a host implements to give the engine its model: the one hard requirement.
import type { ConversationMessage } from "./index.js";

/** The JSON object a completion is asked to be, in place of free text. */
export interface ConversationModelResponseSchema {
  /** The schema's name, as a provider's structured output asks for one. */
  name: string;
  /** JSON Schema for the object. Its properties are declared in the order the caller reads them. */
  schema: Record<string, unknown>;
  /**
   * The string property the visitor reads. A host that checks what a visitor is shown (see
   * {@link ConversationModelRequest.writesVisitorText}) checks this property's value, and
   * returns the object with the value it allows.
   */
  visitorTextField?: string;
}

/** One generation request to the host's model. */
export interface ConversationModelRequest {
  messages: ConversationMessage[];
  systemPrompt?: string;
  metadata?: Record<string, unknown>;
  /**
   * The visitor reads the completion as written. A host can check what it shows, such as the
   * addresses it links to, before it is shown. Set it on every request whose text reaches a
   * visitor; a request that leaves it unset is read by the engine alone.
   */
  writesVisitorText?: boolean;
  /**
   * Set by a caller that reads a blank completion itself: the host hands it back as an empty
   * completion with its stop reason. Unset, a host may retry a blank or fail the call.
   */
  returnBlank?: boolean;
  /**
   * Asks for the completion as one JSON object. A host that cannot constrain its model may
   * ignore it: the engine reads a completion that is no such object as unusable and asks again
   * in free text.
   */
  responseSchema?: ConversationModelResponseSchema;
}

/**
 * Why the model stopped generating a completion: `output_limit` means the provider stopped at
 * the host's output cap (on a reasoning model, hidden reasoning counts toward that cap, so the
 * visible text can be short or empty), `completed` that it finished on its own, `other` any
 * other reason the provider gives, such as a content filter.
 */
export type ConversationModelStopReason = "completed" | "output_limit" | "other";

/** One completion from the host's model. */
export interface ConversationModelCompletion {
  text: string;
  /** Omitted when the host's provider gives no reason. */
  stopReason?: ConversationModelStopReason;
  /** The model that wrote the completion, as the host's provider names it; omitted when the host does not report it. */
  model?: string;
  metadata?: Record<string, unknown>;
}

export interface ConversationModelGateway {
  complete(input: ConversationModelRequest): Promise<ConversationModelCompletion>;
  /**
   * Generates the same request as text deltas, in order; joined, they are the text
   * `complete` would return, untrimmed. A stream that ends with nothing but whitespace is a
   * blank completion. Optional: a gateway without it is only ever asked to `complete`.
   */
  stream?(input: ConversationModelRequest): AsyncIterable<string>;
}
