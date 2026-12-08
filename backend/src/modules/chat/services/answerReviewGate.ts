import type {
  AnswerReview,
  AnswerReviewInference,
  AnswerSideChannel,
} from "../../../shared/domain/answerSideChannel.js";
import type { ChatGateway, ChatGatewayUsageContext } from "../contracts/chatGateway.js";
import type { LlmCapabilityResolveInput } from "../../../shared/infra/llm/workspaceContext.js";

/** The usage operation a review's model calls are recorded under, apart from the answer's own. */
const ANSWER_REVIEW_OPERATION = "answer_review";

/** A draft the gate settles: the envelope fields it reads the review from, and its text. */
interface ReviewableDraft {
  extras?: Record<string, unknown>;
}

/**
 * Holds a grounded answer back for the review its side channel asks for, and settles it before
 * it ships (#1959). The side channel decides once per answer, from the fields the model wrote
 * before `answer`. With no review the answer streams and ships exactly as generated, with no
 * further model call. With one, nothing streams: the finished draft is checked, regenerated once
 * with the review's instruction when the check asks, and the regeneration is checked and ships.
 * The gate never learns what is reviewed or why.
 */
export class AnswerReviewGate {
  private review: AnswerReview | null | undefined;
  private reviewMetadata: Record<string, unknown> = {};

  constructor(
    private readonly sideChannel: AnswerSideChannel | undefined,
    private readonly inference: AnswerReviewInference,
  ) {}

  /** The streamed chunk to release now: empty while the answer is held for its review. */
  release(chunk: string, fieldsBeforeAnswer: () => Record<string, unknown> | undefined): string {
    return chunk && this.reviewFor(fieldsBeforeAnswer) ? "" : chunk;
  }

  /**
   * The draft to ship. A draft with no review, or no text, returns as it came. A regeneration
   * that fails or comes back without text ships the checked draft; an aborted turn rethrows.
   */
  async settle<D extends ReviewableDraft>(
    draft: D,
    textOf: (draft: D) => string,
    regenerate: (instruction: string) => Promise<D>,
    signal?: AbortSignal,
  ): Promise<D> {
    const review = this.reviewFor(() => draft.extras);
    if (!review || !textOf(draft).trim()) {
      return draft;
    }
    const shipped = await this.reviewed(review, draft, textOf, regenerate, signal);
    this.reviewMetadata = review.conclude();
    return shipped;
  }

  /** The side channel's metadata for the shipped answer, with what its review found. */
  resolve(extras: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
    const patch = this.sideChannel?.resolve(extras);
    return Object.keys(this.reviewMetadata).length > 0 ? { ...patch, ...this.reviewMetadata } : patch;
  }

  private reviewFor(fieldsBeforeAnswer: () => Record<string, unknown> | undefined): AnswerReview | null {
    if (this.review === undefined) {
      this.review = this.sideChannel?.reviewFor?.(fieldsBeforeAnswer(), this.inference) ?? null;
    }
    return this.review;
  }

  private async reviewed<D extends ReviewableDraft>(
    review: AnswerReview,
    draft: D,
    textOf: (draft: D) => string,
    regenerate: (instruction: string) => Promise<D>,
    signal?: AbortSignal,
  ): Promise<D> {
    const finding = await review.check(textOf(draft), signal);
    if (finding.kind === "pass") {
      return draft;
    }
    let regenerated: D;
    try {
      regenerated = await regenerate(finding.instruction);
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      return draft;
    }
    if (!textOf(regenerated).trim()) {
      return draft;
    }
    await review.check(textOf(regenerated), signal);
    return regenerated;
  }
}

/**
 * A review's model calls on the turn's own chat model and workspace. Each call is its own usage
 * event: a review that checks twice records two.
 */
export const chatGatewayReviewInference = (
  chatGateway: Pick<ChatGateway, "answer">,
  workspaceContext: LlmCapabilityResolveInput,
  usageContext: ChatGatewayUsageContext,
): AnswerReviewInference => {
  let calls = 0;
  return {
    complete: (request) => {
      calls += 1;
      return chatGateway.answer({
        query: "",
        history: [],
        prompt: request.prompt,
        workspaceContext,
        usageContext: { ...usageContext, operation: ANSWER_REVIEW_OPERATION, attemptKey: `${ANSWER_REVIEW_OPERATION}_${calls}` },
        generation: {
          responseFormat: request.responseFormat,
          maxOutputTokens: request.maxOutputTokens,
          ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
        },
        ...(request.signal ? { signal: request.signal } : {}),
      });
    },
  };
};
