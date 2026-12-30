import { usageAttemptIdentity, type ModelCallUsageContext } from "../../domain/modelCallUsageContext.js";
import { LLM_DEFAULTS } from "../../domain/behaviorConfig.js";
import { AppError, payloadTooLarge } from "../../domain/errors.js";
import { setTraceAttributes, traceAsyncIterable, traceOperation } from "../../observability/tracing/operations.js";
import {
  NoopUsageEventRecorder,
  type UsageEventRecorder,
  type UsageEventStatus,
} from "../../domain/usageEventRecorder.js";
import type {
  LlmProviderMetadata,
  ProviderUsage,
  TextGenerationClient,
  TextGenerationRequest,
  TextGenerationResult,
  TextGenerationStreamResult,
  ProviderDispatchRecord,
} from "./providerTypes.js";
import { recordModelCallTrace } from "../../observability/tracing/modelCallTraceContext.js";
import type { MetricsRegistry } from "../../observability/metrics/metricsRegistry.js";
import { reusableInputBoundaryMatchesSystemPrompt } from "./inputTokenCaching.js";
import { recordCacheInferenceTelemetry } from "./cacheTelemetry.js";
import type { ReleaseModelCallPermit } from "./modelCallAdmission.js";
import {
  acquireModelCallPermit,
  currentModelCallGovernance,
  governedCall,
  governedStream,
  type ModelCallGovernanceScope,
} from "./modelCallGovernance.js";

export interface ModelInferenceRequest extends TextGenerationRequest {
  operation: ModelCallUsageContext;
  maxInputTokens?: number;
  validateResult?: (result: TextGenerationResult) => void;
}

export interface ModelInferencePipeline {
  readonly metadata: LlmProviderMetadata;
  complete(input: ModelInferenceRequest): Promise<TextGenerationResult>;
  stream(input: ModelInferenceRequest): TextGenerationStreamResult;
}

const estimateTokens = (bytes: number): number => Math.max(1, Math.ceil(bytes / 4));

const ASCII_CHARS_PER_BUDGET_TOKEN = 4;
const NON_ASCII_CODE_POINTS_PER_BUDGET_TOKEN = 1;

const estimateBudgetInputTokens = (text: string): number => {
  let asciiCharacters = 0;
  let nonAsciiCodePoints = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    if (codePoint !== undefined && codePoint <= 0x7f) {
      asciiCharacters += 1;
    } else {
      nonAsciiCodePoints += 1;
    }
  }

  // Usage accounting keeps the legacy bytes/4 estimate. The guard needs a
  // language-aware upper bound: English remains near 4 chars/token, while CJK
  // and other non-ASCII scripts are treated as roughly one token per code point
  // so multilingual prompts cannot slip through an ASCII-biased byte estimate.
  return Math.max(
    1,
    Math.ceil(asciiCharacters / ASCII_CHARS_PER_BUDGET_TOKEN) +
      Math.ceil(nonAsciiCodePoints / NON_ASCII_CODE_POINTS_PER_BUDGET_TOKEN),
  );
};

// An estimate, not a count: providers meter an image by tiles, patches or pixel area, so this is a
// safe ceiling for the 1600px-long-side images callers send, not what any one provider bills.
const IMAGE_INPUT_TOKEN_ESTIMATE = 1_600;

const estimateImageInputTokens = (images: readonly unknown[] | undefined): number =>
  (images?.length ?? 0) * IMAGE_INPUT_TOKEN_ESTIMATE;

/**
 * Conservative language-aware estimate used before a provider call. This is a budget
 * guard rather than usage accounting, so non-ASCII code points count as one token.
 */
export const estimateTextGenerationInputTokens = (
  request: Pick<TextGenerationRequest, "prompt" | "systemPrompt" | "images">,
): number =>
  estimateBudgetInputTokens(`${request.systemPrompt ?? ""}\n${request.prompt}`) + estimateImageInputTokens(request.images);

const usageErrorCode = (error: unknown): string => {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  if (error instanceof Error && error.message) {
    return error.message.slice(0, 120);
  }
  return "model_call_failed";
};

type StreamingTerminationOutcome = "succeeded" | "failed" | "cancelled" | "aborted";

const isAbortError = (error: unknown): boolean =>
  Boolean(error && typeof error === "object" && "name" in error && error.name === "AbortError");

const streamingTerminationError = (
  outcome: Exclude<StreamingTerminationOutcome, "succeeded" | "failed">,
): { code: string } => ({
  code: outcome === "aborted" ? "model_stream_aborted" : "model_stream_cancelled",
});

const buildUsageIdempotencyKey = (
  context: ModelCallUsageContext,
  provider: string,
  model: string,
  status: UsageEventStatus,
): string => [
  "model",
  context.surface,
  context.operation,
  context.conversationId ?? `request:${context.requestId ?? "none"}`,
  context.messageId ?? "none",
  usageAttemptIdentity(context),
  provider,
  model,
  status,
].join(":");

/**
 * Providers only ever write to a record this pipeline owns. A caller's record is a
 * plain-data contract, but nothing stops one arriving with an accessor, and an
 * accessor would run inside the provider -- able to abort or fail the very request
 * it exists to observe. Substituting our own object keeps observation inert.
 */
const stripOperation = (
  input: ModelInferenceRequest,
  dispatchRecord?: ProviderDispatchRecord,
): TextGenerationRequest => {
  return {
    prompt: input.prompt,
    ...(input.images && input.images.length > 0 ? { images: input.images } : {}),
    systemPrompt: input.systemPrompt,
    temperature: input.temperature,
    maxOutputTokens: input.maxOutputTokens,
    reasoningEffort: input.reasoningEffort,
    responseFormat: input.responseFormat,
    ...(reusableInputBoundaryMatchesSystemPrompt(input.reusableInputBoundary, input.systemPrompt)
      ? { reusableInputBoundary: input.reusableInputBoundary }
      : {}),
    signal: input.signal,
    dispatchRecord,
  };
};

/** Publishes a dispatch back to the caller's record once the provider is done with
 * it. A hostile accessor here can no longer reach an in-flight request, and must not
 * be able to mask the call's own outcome either. */
const publishDispatch = (
  callerRecord: ProviderDispatchRecord | undefined,
  ownRecord: ProviderDispatchRecord,
): void => {
  if (!callerRecord) return;
  try {
    callerRecord.dispatched = ownRecord.dispatched;
  } catch {
    // Accounting is observational; recording it must not change the call.
  }
};

/**
 * Raised before any provider call when a request carries images the resolved model cannot read.
 * Details stay at surface and operation, as the input-budget refusal's do; the model and provider
 * are already on the enclosing span.
 */
const imageInputUnsupported = (operation: ModelCallUsageContext): AppError =>
  new AppError(422, "image_input_unsupported", "The configured model cannot read images", {
    surface: operation.surface,
    operation: operation.operation,
  });

const providerTraceAttributes = (
  metadata: LlmProviderMetadata,
  operation: ModelCallUsageContext,
  input: { streaming: boolean },
): Record<string, unknown> => ({
  "llm.provider": metadata.provider,
  "llm.model": metadata.model,
  "llm.operation": operation.operation,
  "llm.streaming": input.streaming,
  "radioso.account_id": operation.accountId,
  "radioso.conversation_id": operation.conversationId,
  "radioso.message_id": operation.messageId,
  "radioso.request_id": operation.requestId,
  "radioso.workspace_id": operation.workspaceId,
});

export class ModelInferencePipelineService implements ModelInferencePipeline {
  readonly metadata;

  constructor(
    private readonly delegate: TextGenerationClient,
    private readonly usageEventRecorder: UsageEventRecorder = new NoopUsageEventRecorder(),
    private readonly metrics?: Pick<MetricsRegistry, "incrementCounter" | "observeHistogram"> | null,
  ) {
    this.metadata = delegate.metadata;
  }

  async complete(input: ModelInferenceRequest): Promise<TextGenerationResult> {
    return traceOperation({
      name: "llm.provider.complete",
      attributes: providerTraceAttributes(this.delegate.metadata, input.operation, { streaming: false }),
      run: () => this.completeWithPermit(input),
    });
  }

  /**
   * Inside a conversation turn the call first takes a permit in its lane. A shed call fails
   * here, before usage accounting starts, since it never reached the provider. The permit
   * covers the provider call alone: it is released the moment that call settles, so a slow
   * usage write cannot hold a slot and shed turns while the provider is healthy.
   */
  private async completeWithPermit(input: ModelInferenceRequest): Promise<TextGenerationResult> {
    const scope = currentModelCallGovernance();
    const release = await acquireModelCallPermit(scope, input.signal);
    try {
      return await this.completeWithinTrace(input, scope, release);
    } finally {
      release();
    }
  }

  private async completeWithinTrace(
    input: ModelInferenceRequest,
    scope: ModelCallGovernanceScope | undefined,
    release: ReleaseModelCallPermit,
  ): Promise<TextGenerationResult> {
    const dispatchRecord: ProviderDispatchRecord = { dispatched: false };
    const request = stripOperation(input, input.dispatchRecord ? dispatchRecord : undefined);
    this.enforceImageInputCapability(input, request);
    this.enforceInputBudget(input, request);
    const startedAtMs = Date.now();
    let result: TextGenerationResult;
    try {
      result = await this.invokeComplete(request, scope, release);
      publishDispatch(input.dispatchRecord, dispatchRecord);
    } catch (error) {
      publishDispatch(input.dispatchRecord, dispatchRecord);
      const completedAtMs = Date.now();
      const usage = await this.recordUsage({
        operation: input.operation,
        request,
        outputText: "",
        status: "failed",
        error,
      });
      this.recordTrace(input, startedAtMs, completedAtMs, "failed", usage);
      this.recordTelemetry(input, usage.cacheAccounting, "failed", completedAtMs - startedAtMs, "provider_invocation");
      setTraceAttributes({ "llm.provider.outcome": "failed" });
      throw error;
    }

    try {
      input.validateResult?.(result);
    } catch (error) {
      const completedAtMs = Date.now();
      const usage = await this.recordUsage({
        operation: input.operation,
        request,
        outputText: result.text,
        status: "failed",
        providerUsage: result.usage,
        error,
      });
      this.recordTrace(input, startedAtMs, completedAtMs, "failed", usage);
      this.recordTelemetry(input, usage.cacheAccounting, "failed", completedAtMs - startedAtMs, "provider_invocation");
      setTraceAttributes({ "llm.provider.outcome": "failed" });
      throw error;
    }

    const completedAtMs = Date.now();
    const usage = await this.recordUsage({
      operation: input.operation,
      request,
      outputText: result.text,
      status: "succeeded",
      providerUsage: result.usage,
    });
    this.recordTrace(input, startedAtMs, completedAtMs, "succeeded", usage);
    this.recordTelemetry(input, usage.cacheAccounting, "succeeded", completedAtMs - startedAtMs, "provider_invocation");
    setTraceAttributes({ "llm.provider.outcome": "succeeded" });
    return result;
  }

  stream(input: ModelInferenceRequest): TextGenerationStreamResult {
    const dispatchRecord: ProviderDispatchRecord = { dispatched: false };
    const request = stripOperation(input, input.dispatchRecord ? dispatchRecord : undefined);
    this.enforceImageInputCapability(input, request);
    this.enforceInputBudget(input, request);
    let startedAtMs = Date.now();
    const scope = currentModelCallGovernance();
    const result = this.invokeStream(request, scope);
    let outputText = "";
    const readUsage = async (): Promise<ProviderUsage | undefined> => {
      try {
        return await result.usage;
      } catch {
        // Usage is best-effort telemetry: a provider that breaks the resolve-only
        // contract must not fail a stream the consumer already read successfully.
        return undefined;
      } finally {
        // A stream dispatches lazily, so the caller's record is published once the
        // provider has finished with the pipeline's own copy.
        publishDispatch(input.dispatchRecord, dispatchRecord);
      }
    };
    const textStream = traceAsyncIterable({
      name: "llm.provider.stream",
      attributes: providerTraceAttributes(this.delegate.metadata, input.operation, { streaming: true }),
      createIterable: () => (async function* (pipeline: ModelInferencePipelineService) {
      // Taken on the first read and held until the provider's stream ends, not until its usage
      // is recorded; a shed stream fails here, before any usage is recorded for a call that
      // never reached the provider.
      const release = await acquireModelCallPermit(scope, input.signal);
      startedAtMs = Date.now();
      let terminalRecorded = false;
      let firstTextRecorded = false;
      const recordTerminal = async (
        outcome: StreamingTerminationOutcome,
        error?: unknown,
      ): Promise<void> => {
        if (terminalRecorded) {
          return;
        }
        terminalRecorded = true;
        const completedAtMs = Date.now();
        const status: UsageEventStatus = outcome === "succeeded" ? "succeeded" : "failed";
        const terminalError = outcome === "cancelled" || outcome === "aborted"
          ? streamingTerminationError(outcome)
          : error;
        const usage = await pipeline.recordUsage({
          operation: input.operation,
          request,
          outputText,
          status,
          providerUsage: await readUsage(),
          error: terminalError,
        });
        pipeline.recordTrace(input, startedAtMs, completedAtMs, status, usage);
        pipeline.recordTelemetry(input, usage.cacheAccounting, outcome, completedAtMs - startedAtMs, "provider_invocation");
        setTraceAttributes({ "llm.provider.outcome": outcome });
      };
      try {
        for await (const chunk of result.textStream) {
          outputText += chunk;
          if (!firstTextRecorded && chunk.length > 0) {
            firstTextRecorded = true;
            pipeline.recordTelemetry(input, undefined, "succeeded", Date.now() - startedAtMs, "adapter_first_text");
          }
          yield chunk;
        }
        release();
        await recordTerminal("succeeded");
      } catch (error) {
        release();
        await recordTerminal(input.signal?.aborted || isAbortError(error) ? "aborted" : "failed", error);
        throw error;
      } finally {
        release();
        if (!terminalRecorded) {
          await recordTerminal(input.signal?.aborted ? "aborted" : "cancelled");
        }
      }
    })(this),
    });

    return { textStream, usage: result.usage };
  }

  /**
   * A call made inside a conversation turn's governance scope retries a provider that pushed
   * back within the turn's bounds, with the SDK's own retries off so one layer decides. Any
   * other call reaches the provider as it is. `release` gives the call's permit back as soon
   * as the provider call settles, whether it answered or failed.
   */
  private async invokeComplete(
    request: TextGenerationRequest,
    scope: ModelCallGovernanceScope | undefined,
    release: ReleaseModelCallPermit,
  ): Promise<TextGenerationResult> {
    try {
      if (!scope) {
        return await this.delegate.complete(request);
      }
      return await governedCall(scope, {
        provider: this.delegate.metadata.provider,
        signal: request.signal,
        call: () => this.delegate.complete({ ...request, maxProviderRetries: 0 }),
      });
    } finally {
      release();
    }
  }

  private invokeStream(
    request: TextGenerationRequest,
    scope: ModelCallGovernanceScope | undefined,
  ): TextGenerationStreamResult {
    if (!scope) {
      return this.delegate.stream(request);
    }
    return governedStream(scope, {
      provider: this.delegate.metadata.provider,
      signal: request.signal,
      open: () => this.delegate.stream({ ...request, maxProviderRetries: 0 }),
    });
  }

  private recordTrace(
    input: ModelInferenceRequest,
    startedAtMs: number,
    completedAtMs: number,
    status: UsageEventStatus,
    usage: {
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      reasoningTokens?: number;
      cachedInputTokens?: number;
      cacheAccounting?: ProviderUsage["cacheAccounting"];
    },
  ): void {
    recordModelCallTrace({
      operation: input.operation.operation,
      attemptKey: usageAttemptIdentity(input.operation),
      provider: this.delegate.metadata.provider,
      model: this.delegate.metadata.model,
      startedAt: new Date(startedAtMs).toISOString(),
      completedAt: new Date(completedAtMs).toISOString(),
      durationMs: Math.max(0, completedAtMs - startedAtMs),
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      reasoningTokens: usage.reasoningTokens,
      cachedInputTokens: usage.cachedInputTokens,
      cacheAccounting: usage.cacheAccounting,
      status,
    });
  }

  private async recordUsage(input: {
    operation: ModelCallUsageContext;
    request: TextGenerationRequest;
    outputText: string;
    status: UsageEventStatus;
    providerUsage?: ProviderUsage;
    error?: unknown;
  }): Promise<{
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    reasoningTokens?: number;
      cachedInputTokens?: number;
      cacheAccounting?: ProviderUsage["cacheAccounting"];
  }> {
    const inputBytes = Buffer.byteLength(`${input.request.systemPrompt ?? ""}\n${input.request.prompt}`, "utf8");
    const outputBytes = Buffer.byteLength(input.outputText, "utf8");
    const inputTokens = input.providerUsage?.inputTokens
      ?? estimateTokens(inputBytes) + estimateImageInputTokens(input.request.images);
    const outputTokens = input.providerUsage?.outputTokens ?? (outputBytes > 0 ? estimateTokens(outputBytes) : 0);
    const provider = this.delegate.metadata.provider;
    const model = this.delegate.metadata.model;

    const totalTokens = input.providerUsage?.totalTokens ?? inputTokens + outputTokens;
    await this.usageEventRecorder.recordModelCall({
      idempotencyKey: buildUsageIdempotencyKey(input.operation, provider, model, input.status),
      accountId: input.operation.accountId ?? null,
      workspaceId: input.operation.workspaceId,
      agentId: input.operation.agentId ?? null,
      conversationId: input.operation.conversationId ?? null,
      messageId: input.operation.messageId ?? null,
      copilotConversationId: input.operation.copilotConversationId ?? null,
      copilotMessageId: input.operation.copilotMessageId ?? null,
      documentId: input.operation.documentId ?? null,
      documentRevision: input.operation.documentRevision ?? null,
      surface: input.operation.surface,
      operation: input.operation.operation,
      provider,
      model,
      inputTokens,
      outputTokens,
      reasoningTokens: input.providerUsage?.reasoningTokens ?? null,
      cachedInputTokens: input.providerUsage?.cachedInputTokens ?? null,
      totalTokens,
      inputBytes,
      outputBytes,
      status: input.status,
      usageQuality: input.providerUsage?.quality ?? "estimated",
      providerRequestId: input.providerUsage?.providerRequestId ?? null,
      errorCode: input.error ? usageErrorCode(input.error) : null,
    }).catch(() => {
      // Usage accounting is observational; model results remain authoritative.
    });
    // Passed through to the turn trace as well as the durable event: without them a
    // slow call cannot be attributed to hidden reasoning or to an uncached prompt.
    return {
      inputTokens,
      outputTokens,
      totalTokens,
      reasoningTokens: input.providerUsage?.reasoningTokens,
      cachedInputTokens: input.providerUsage?.cachedInputTokens,
      cacheAccounting: input.providerUsage?.cacheAccounting,
    };
  }

  private recordTelemetry(
    input: ModelInferenceRequest,
    accounting: ProviderUsage["cacheAccounting"],
    outcome: StreamingTerminationOutcome,
    durationMs: number,
    timingBoundary: "provider_invocation" | "adapter_first_text",
  ): void {
    recordCacheInferenceTelemetry(this.metrics, {
      metadata: this.delegate.metadata,
      surface: input.operation.surface,
      operation: input.operation.operation,
      accounting,
      outcome,
      durationMs,
      timingBoundary,
      recordRequest: timingBoundary !== "adapter_first_text",
    });
  }

  private enforceImageInputCapability(input: ModelInferenceRequest, request: TextGenerationRequest): void {
    if (request.images && this.delegate.metadata.imageInputCapability !== "supported") {
      throw imageInputUnsupported(input.operation);
    }
  }

  private enforceInputBudget(input: ModelInferenceRequest, request: TextGenerationRequest): void {
    const maxInputTokens = input.maxInputTokens ?? LLM_DEFAULTS.textGenerationMaxInputTokens;
    const estimatedInputTokens = estimateTextGenerationInputTokens(request);
    const estimatedTotalTokens =
      request.maxOutputTokens === undefined ? estimatedInputTokens : estimatedInputTokens + request.maxOutputTokens;
    if (estimatedTotalTokens > maxInputTokens) {
      throw payloadTooLarge("LLM prompt exceeds maximum input token budget", {
        estimatedInputTokens,
        maxInputTokens,
        ...(request.maxOutputTokens === undefined
          ? {}
          : { maxOutputTokens: request.maxOutputTokens, estimatedTotalTokens }),
        surface: input.operation.surface,
        operation: input.operation.operation,
      });
    }
  }
}
