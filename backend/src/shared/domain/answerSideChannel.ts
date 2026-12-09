import type { SteeringRule } from "@radioso/conversation-contract";
import type { JsonSchemaResponseFormat, ReasoningEffort } from "../infra/llm/providerTypes.js";

/** Strict-schema fields: extra `properties`, and the names among them that are `required`. */
interface AnswerSchemaFields {
  properties: Record<string, unknown>;
  required: readonly string[];
}

/**
 * A strict-schema fragment merged into an answer schema. Providers write keys in schema
 * order, so where a field sits decides what the model has already written when it fills
 * it: `properties` follow the answer, so they report on it; `beforeAnswer` fields precede
 * it, so the answer is written after them and can be held to them.
 */
export interface AnswerSchemaExtension extends AnswerSchemaFields {
  beforeAnswer?: AnswerSchemaFields;
}

/**
 * A capability-neutral hook an answer composer uses to (1) contribute extra
 * structured fields to its answer schema and (2) turn the model's opaque returned
 * fields into a metadata patch — without the composer learning what those fields
 * mean. This lets a cross-cutting concern (e.g. directive-adherence self-attestation)
 * ride any composer's structured output while the composer stays ignorant of it.
 * Composition supplies the concrete implementation; consumers depend only on this port.
 */
export interface AnswerSideChannel {
  /** Schema fragment to merge into the answer response format, or `null` to add nothing. */
  schemaExtension(): AnswerSchemaExtension | null;
  /**
   * Convert the model's uninterpreted structured fields into an opaque metadata
   * patch to attach to the turn, or `undefined` when there is nothing to attach.
   */
  resolve(extras: Record<string, unknown> | undefined): Record<string, unknown> | undefined;
  /**
   * The review the finished answer needs before it ships, read from the fields the model wrote
   * before `answer`; `null` when it needs none, so the answer streams and ships as written with
   * no further model call. Absent on a side channel that never reviews.
   */
  reviewFor?(fieldsBeforeAnswer: Record<string, unknown> | undefined, inference: AnswerReviewInference): AnswerReview | null;
}

/** One model call an answer review makes. */
export interface AnswerReviewModelRequest {
  prompt: string;
  responseFormat: JsonSchemaResponseFormat;
  maxOutputTokens: number;
  reasoningEffort?: ReasoningEffort;
  signal?: AbortSignal;
}

/** The composer binds a review's model calls to the turn's own model, workspace, and usage. */
export interface AnswerReviewInference {
  complete(request: AnswerReviewModelRequest): Promise<string>;
}

/** What a review found in one finished answer: ship it, or regenerate it once with `instruction`. */
export type AnswerReviewFinding = { kind: "pass" } | { kind: "revise"; instruction: string };

/** Why a regeneration a review asked for did not replace the answer: it threw, or came back without text. */
export type AnswerRevisionFailure = "error" | "empty";

/**
 * A check a finished answer gets before it ships (#1959). The composer checks the answer; on
 * `revise` it regenerates the answer once with the instruction and checks the regeneration,
 * which ships whatever that second check finds. A regeneration that fails is reported through
 * `revisionFailed`, and the checked answer ships. `conclude` ends the review and returns its
 * metadata patch for the shipped answer (empty when nothing was checked).
 */
export interface AnswerReview {
  check(answer: string, signal?: AbortSignal): Promise<AnswerReviewFinding>;
  revisionFailed(reason: AnswerRevisionFailure): void;
  conclude(): Record<string, unknown>;
}

/**
 * Builds an {@link AnswerSideChannel} for the steering rules rendered into a turn.
 * The composer knows the turn's active steering rules (it renders them into the
 * prompt); it hands them here and gets back an opaque side channel.
 */
export interface AnswerSideChannelFactory {
  forSteeringRules(rules: readonly SteeringRule[]): AnswerSideChannel;
}

const mergeFields = (first: AnswerSchemaFields | undefined, second: AnswerSchemaFields | undefined): AnswerSchemaFields | undefined =>
  first && second
    ? { properties: { ...first.properties, ...second.properties }, required: [...first.required, ...second.required] }
    : first ?? second;

/**
 * Merges two schema extensions into one, the first's fields ahead of the second's in each
 * position. An answer schema takes a single extension; this lets two independent concerns (such
 * as directive adherence and the `present` head) ride the same answer. With only one extension,
 * that extension is returned as is, so a turn that adds nothing sends the schema it always did.
 */
export const mergeAnswerSchemaExtensions = (
  first: AnswerSchemaExtension | null | undefined,
  second: AnswerSchemaExtension | null | undefined,
): AnswerSchemaExtension | null => {
  if (!first || !second) {
    return first ?? second ?? null;
  }
  const beforeAnswer = mergeFields(first.beforeAnswer, second.beforeAnswer);
  return {
    ...(beforeAnswer ? { beforeAnswer } : {}),
    properties: { ...first.properties, ...second.properties },
    required: [...first.required, ...second.required],
  };
};
