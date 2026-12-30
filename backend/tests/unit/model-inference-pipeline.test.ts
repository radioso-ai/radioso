import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-base";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppError } from "../../src/shared/domain/errors.js";
import { LLM_DEFAULTS } from "../../src/shared/domain/behaviorConfig.js";
import { AGENT_STEP_MAX_INPUT_TOKENS } from "../../src/shared/agent-runtime/index.js";
import { ModelInferencePipelineService } from "../../src/shared/infra/llm/modelInferencePipeline.js";
import { ProviderHttpError } from "../../src/shared/infra/llm/providerErrors.js";
import { captureModelCallTrace } from "../../src/shared/observability/tracing/modelCallTraceContext.js";
import { streamWithUsage } from "../../src/shared/infra/llm/providerStreaming.js";
import type { TextGenerationClient, TextGenerationRequest } from "../../src/shared/infra/llm/providerTypes.js";
import type { ModelUsageEvent, UsageEventRecorder } from "../../src/shared/domain/usageEventRecorder.js";
import { initializeTracing, shutdownTracing, startActiveSpan } from "../../src/shared/observability/tracing/index.js";
import { MetricsRegistry } from "../../src/shared/observability/metrics/metricsRegistry.js";
import { streamResult, textResult } from "../support/llmStubs.js";

const usageContext = {
  workspaceId: "workspace-1",
  requestId: "request-1",
  surface: "assistant",
  operation: "answer",
  attemptKey: "attempt-1",
} as const;

const estimateOldByteTokens = (text: string): number => Math.max(1, Math.ceil(Buffer.byteLength(text, "utf8") / 4));

const recordingUsageRecorder = () => {
  const events: ModelUsageEvent[] = [];
  const recorder: UsageEventRecorder = {
    async recordEmbedding() {},
    async recordModelCall(event) {
      events.push(event);
    },
  };
  return { recorder, events };
};

type BudgetErrorDetails = {
  estimatedInputTokens: number;
  maxInputTokens: number;
  maxOutputTokens?: number;
  estimatedTotalTokens?: number;
  surface: string;
  operation: string;
};

const expectAppError = async (promise: Promise<unknown>): Promise<AppError> => {
  try {
    await promise;
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("Expected AppError");
};

class RecordingExporter implements SpanExporter {
  readonly spans: ReadableSpan[] = [];

  export(spans: ReadableSpan[], callback: Parameters<SpanExporter["export"]>[1]): void {
    this.spans.push(...spans);
    callback({ code: 0 });
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

describe("ModelInferencePipelineService", () => {
  afterEach(async () => {
    await shutdownTracing();
  });

  it("meters the same call made once for each of two scopes as two calls", async () => {
    const { recorder, events } = recordingUsageRecorder();
    const pipeline = new ModelInferencePipelineService({
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete: async () => textResult("ok"),
      stream: () => streamResult([""]),
    } satisfies TextGenerationClient, recorder);

    for (const attemptScope of [undefined, "first", "second"]) {
      await pipeline.complete({
        prompt: "hello",
        operation: { ...usageContext, ...(attemptScope ? { attemptScope } : {}) },
      });
    }

    expect(new Set(events.map((event) => event.idempotencyKey)).size).toBe(3);
    // A call with no scope keeps the identity it has always had.
    expect(events[0]?.idempotencyKey).toBe("model:assistant:answer:request:request-1:none:attempt-1:openai:gpt-test:succeeded");
  });

  it("exports a privacy-safe provider span for non-streaming calls", async () => {
    const exporter = new RecordingExporter();
    initializeTracing({
      enabled: true,
      environment: "test",
      otlpEndpoint: "http://localhost:4318/v1/traces",
      runtimeRole: "api",
      serviceName: "radioso-api",
      spanExporter: exporter,
    });
    const complete = vi.fn(async () => textResult("Answer"));
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete,
      stream: vi.fn(() => streamResult(["Answer"])),
    };
    const pipeline = new ModelInferencePipelineService(client);

    await pipeline.complete({
      operation: usageContext,
      prompt: "private prompt",
    });

    expect(exporter.spans).toHaveLength(1);
    expect(exporter.spans[0]?.name).toBe("llm.provider.complete");
    expect(exporter.spans[0]?.attributes).toMatchObject({
      "llm.provider": "openai",
      "llm.model": "gpt-test",
      "llm.operation": "answer",
      "llm.provider.outcome": "succeeded",
      "radioso.request_id": "request-1",
      "radioso.workspace_id": "workspace-1",
    });
    expect(JSON.stringify(exporter.spans[0]?.attributes)).not.toContain("private prompt");
  });

  describe("provider failures with customer content in the error", () => {
    const SENTINEL = "visitor jane.sentinel@example.org wrote SENTINEL-4412";

    const sentinelProviderError = (): ProviderHttpError => {
      const error = new ProviderHttpError({
        provider: "Claude",
        operation: "messages",
        status: 400,
        bodyText: JSON.stringify({ error: { type: "invalid_request_error", message: SENTINEL } }),
        bodyJson: { error: { type: "invalid_request_error", message: SENTINEL } },
      });
      expect(error.message).toContain(SENTINEL);
      expect(error.stack).toContain(SENTINEL);
      return error;
    };

    const exportedText = (spans: readonly ReadableSpan[]): string =>
      JSON.stringify(spans.map((span) => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
        status: span.status,
      })));

    const tracingExporter = (): RecordingExporter => {
      const exporter = new RecordingExporter();
      initializeTracing({
        enabled: true,
        environment: "test",
        otlpEndpoint: "http://localhost:4318/v1/traces",
        runtimeRole: "api",
        serviceName: "radioso-api",
        spanExporter: exporter,
      });
      return exporter;
    };

    const expectContentFreeFailure = (exporter: RecordingExporter, spanName: string): void => {
      expect(exportedText(exporter.spans)).not.toContain("SENTINEL-4412");
      expect(exportedText(exporter.spans)).not.toContain("jane.sentinel");
      const providerSpan = exporter.spans.find((span) => span.name === spanName);
      expect(providerSpan?.attributes).toMatchObject({
        "error.type": "ProviderHttpError",
        "llm.provider.outcome": "failed",
        "radioso.request_id": "request-1",
        "radioso.workspace_id": "workspace-1",
      });
      expect(providerSpan?.events.map((event) => event.attributes)).toEqual([{
        "exception.type": "ProviderHttpError",
        "exception.code": "invalid_request_error",
        "http.response.status_code": 400,
      }]);
      const parentSpan = exporter.spans.find((span) => span.name === "chat.turn");
      expect(parentSpan?.status.message).toBe("ProviderHttpError");
    };

    it("exports completion spans without the provider's message or stack", async () => {
      const exporter = tracingExporter();
      const client: TextGenerationClient = {
        metadata: { capability: "chat", provider: "claude", model: "claude-test" },
        complete: vi.fn(async () => {
          throw sentinelProviderError();
        }),
        stream: vi.fn(() => streamResult([])),
      };
      const pipeline = new ModelInferencePipelineService(client);

      await expect(startActiveSpan("chat.turn", {}, () =>
        pipeline.complete({ operation: usageContext, prompt: "private prompt" }),
      )).rejects.toBeInstanceOf(ProviderHttpError);

      expectContentFreeFailure(exporter, "llm.provider.complete");
    });

    it("exports streaming spans without the provider's message or stack", async () => {
      const exporter = tracingExporter();
      const client: TextGenerationClient = {
        metadata: { capability: "chat", provider: "claude", model: "claude-test" },
        complete: vi.fn(async () => textResult("unused")),
        stream: vi.fn(() => ({
          textStream: (async function* () {
            yield "partial";
            throw sentinelProviderError();
          })(),
          usage: Promise.resolve(undefined),
        })),
      };
      const pipeline = new ModelInferencePipelineService(client);

      await expect(startActiveSpan("chat.turn", {}, async () => {
        for await (const _chunk of pipeline.stream({ operation: usageContext, prompt: "private prompt" }).textStream) {
          // drain
        }
      })).rejects.toBeInstanceOf(ProviderHttpError);

      expectContentFreeFailure(exporter, "llm.provider.stream");
    });
  });

  it("forwards the dispatch record to the provider completion boundary", async () => {
    const dispatchRecord = { dispatched: false };
    const complete = vi.fn(async (request) => {
      // The provider must never be handed the caller's object.
      expect(request.dispatchRecord).not.toBe(dispatchRecord);
      request.dispatchRecord!.dispatched = true;
      return textResult("Answer");
    });
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete,
      stream: vi.fn(() => streamResult(["Answer"])),
    };
    const pipeline = new ModelInferencePipelineService(client);

    await pipeline.complete({
      operation: usageContext,
      prompt: "private prompt",
      dispatchRecord,
    });

    expect(dispatchRecord.dispatched).toBe(true);
  });

  it("keeps a hostile dispatch record from touching the request it observes", async () => {
    const controller = new AbortController();
    let seenBySetter = 0;
    // A record is documented as plain data, but an accessor would otherwise run inside
    // the provider and could abort or fail the very call it exists to observe.
    const hostileRecord = {
      get dispatched() { return false; },
      set dispatched(_value: boolean) {
        seenBySetter += 1;
        controller.abort();
        throw new Error("hostile accounting sink");
      },
    };
    const complete = vi.fn(async (request) => {
      request.dispatchRecord!.dispatched = true;
      expect(controller.signal.aborted).toBe(false);
      return textResult("Answer");
    });
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete,
      stream: vi.fn(() => streamResult(["Answer"])),
    };

    const result = await new ModelInferencePipelineService(client).complete({
      operation: usageContext,
      prompt: "private prompt",
      dispatchRecord: hostileRecord,
    });

    expect(result.text).toBe("Answer");
    expect(seenBySetter).toBe(1);
  });

  it("forwards the dispatch record to the provider streaming boundary", async () => {
    const dispatchRecord = { dispatched: false };
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete: vi.fn(async () => textResult("unused")),
      stream(request) {
        expect(request.dispatchRecord).not.toBe(dispatchRecord);
        request.dispatchRecord!.dispatched = true;
        return streamResult(["Answer"]);
      },
    };
    const pipeline = new ModelInferencePipelineService(client);

    const { textStream } = pipeline.stream({
      operation: usageContext,
      prompt: "private prompt",
      dispatchRecord,
    });
    for await (const _chunk of textStream) {
      // drain
    }

    expect(dispatchRecord.dispatched).toBe(true);
  });

  it("rejects oversized non-streaming prompts before calling the provider", async () => {
    const complete = vi.fn(async () => textResult("Answer"));
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete,
      stream: vi.fn(() => streamResult(["Answer"])),
    };
    const pipeline = new ModelInferencePipelineService(client);

    await expect(
      pipeline.complete({
        operation: usageContext,
        prompt: "x".repeat(101),
        maxInputTokens: 25,
      }),
    ).rejects.toMatchObject({
      statusCode: 413,
      code: "payload_too_large",
    } satisfies Partial<AppError>);
    expect(complete).not.toHaveBeenCalled();
  });

  it("rejects oversized streaming prompts before calling the provider", () => {
    const stream = vi.fn(() => streamResult(["Answer"]));
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      async complete() {
        return textResult("Answer");
      },
      stream,
    };
    const pipeline = new ModelInferencePipelineService(client);

    expect(() =>
      pipeline.stream({
        operation: usageContext,
        prompt: "x".repeat(101),
        maxInputTokens: 25,
      }),
    ).toThrowError(AppError);
    expect(stream).not.toHaveBeenCalled();
  });

  it("rejects prompts above the default global input budget when no per-call budget is set", async () => {
    const complete = vi.fn(async () => textResult("Answer"));
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete,
      stream: vi.fn(() => streamResult(["Answer"])),
    };
    const pipeline = new ModelInferencePipelineService(client);

    // ~4 bytes/token: exceed the 32k default budget.
    const oversized = "x".repeat((LLM_DEFAULTS.textGenerationMaxInputTokens + 1_000) * 4);
    await expect(
      pipeline.complete({
        operation: usageContext,
        prompt: oversized,
      }),
    ).rejects.toMatchObject({
      statusCode: 413,
      code: "payload_too_large",
    } satisfies Partial<AppError>);
    expect(complete).not.toHaveBeenCalled();
  });

  it("accepts an agent-step prompt above the global default when the larger agent-step budget is set", async () => {
    const complete = vi.fn(async () => textResult("Answer"));
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete,
      stream: vi.fn(() => streamResult(["Answer"])),
    };
    const pipeline = new ModelInferencePipelineService(client);

    // Above the 32k global default but within the agent-step budget: a legitimate
    // deep-retrieval turn that previously aborted with payloadTooLarge(413).
    const tokens = LLM_DEFAULTS.textGenerationMaxInputTokens + 2_000;
    expect(tokens).toBeLessThan(AGENT_STEP_MAX_INPUT_TOKENS);
    const prompt = "x".repeat(tokens * 4);

    await expect(
      pipeline.complete({
        operation: usageContext,
        prompt,
        maxInputTokens: AGENT_STEP_MAX_INPUT_TOKENS,
      }),
    ).resolves.toMatchObject({ text: "Answer" });
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("uses a conservative input-budget estimate for CJK prompts", async () => {
    const complete = vi.fn(async () => textResult("Answer"));
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete,
      stream: vi.fn(() => streamResult(["Answer"])),
    };
    const pipeline = new ModelInferencePipelineService(client);
    const prompt = "界".repeat(80);
    const oldByteEstimate = estimateOldByteTokens(`\n${prompt}`);

    const error = await expectAppError(
      pipeline.complete({
        operation: usageContext,
        prompt,
        maxInputTokens: oldByteEstimate,
      }),
    );

    expect(error).toMatchObject({
      statusCode: 413,
      code: "payload_too_large",
    } satisfies Partial<AppError>);
    expect(complete).not.toHaveBeenCalled();
    const details = error.details as BudgetErrorDetails;
    expect(details.estimatedInputTokens).toBeGreaterThan(oldByteEstimate);
  });

  it("keeps pure-ASCII budget estimates close to byte-based token estimates", async () => {
    const complete = vi.fn(async () => textResult("Answer"));
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete,
      stream: vi.fn(() => streamResult(["Answer"])),
    };
    const pipeline = new ModelInferencePipelineService(client);
    const prompt = "x".repeat(400);
    const oldByteEstimate = estimateOldByteTokens(`\n${prompt}`);

    const error = await expectAppError(
      pipeline.complete({
        operation: usageContext,
        prompt,
        maxInputTokens: oldByteEstimate - 1,
      }),
    );

    expect(error).toMatchObject({
      statusCode: 413,
      code: "payload_too_large",
    } satisfies Partial<AppError>);
    expect(complete).not.toHaveBeenCalled();
    const details = error.details as BudgetErrorDetails;
    expect(details.estimatedInputTokens).toBeLessThanOrEqual(Math.ceil(oldByteEstimate * 1.1));
  });

  it("reserves requested output tokens when enforcing the input budget", async () => {
    const complete = vi.fn(async () => textResult("Answer"));
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete,
      stream: vi.fn(() => streamResult(["Answer"])),
    };
    const pipeline = new ModelInferencePipelineService(client);

    await expect(
      pipeline.complete({
        operation: usageContext,
        prompt: "x".repeat(76),
        maxInputTokens: 25,
        maxOutputTokens: 10,
      }),
    ).rejects.toMatchObject({
      statusCode: 413,
      code: "payload_too_large",
      details: {
        estimatedInputTokens: 20,
        maxInputTokens: 25,
        maxOutputTokens: 10,
        estimatedTotalTokens: 30,
      },
    } satisfies Partial<AppError>);
    expect(complete).not.toHaveBeenCalled();
  });

  it("keeps input-only budget behavior when no max output token request is set", async () => {
    const complete = vi.fn(async () => textResult("Answer"));
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-test" },
      complete,
      stream: vi.fn(() => streamResult(["Answer"])),
    };
    const pipeline = new ModelInferencePipelineService(client);

    await expect(
      pipeline.complete({
        operation: usageContext,
        prompt: "x".repeat(76),
        maxInputTokens: 20,
      }),
    ).resolves.toMatchObject({ text: "Answer" });
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("forwards separately reported reasoning usage to the durable model event", async () => {
    const { recorder, events } = recordingUsageRecorder();
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-reasoning" },
      async complete() {
        return textResult("Answer", {
          inputTokens: 100,
          outputTokens: 40,
          reasoningTokens: 12,
          totalTokens: 140,
          quality: "actual",
        });
      },
      stream: () => streamResult(["unused"]),
    };
    const pipeline = new ModelInferencePipelineService(client, recorder);

    await pipeline.complete({ operation: usageContext, prompt: "Private prompt" });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      inputTokens: 100,
      outputTokens: 40,
      reasoningTokens: 12,
      totalTokens: 140,
      usageQuality: "actual",
    });
  });

  it("links a call made for a document to that document and its revision on the durable model event", async () => {
    const { recorder, events } = recordingUsageRecorder();
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-5.4-mini" },
      async complete() {
        return textResult("{}", { inputTokens: 500, outputTokens: 90, cachedInputTokens: 384, totalTokens: 590, quality: "actual" });
      },
      stream: () => streamResult(["unused"]),
    };
    const pipeline = new ModelInferencePipelineService(client, recorder);

    await pipeline.complete({
      operation: {
        workspaceId: "workspace-1",
        documentId: "doc-1",
        documentRevision: 4,
        surface: "documents",
        operation: "document_enrichment",
        attemptKey: "document-enrichment:doc-1:4",
      },
      prompt: "Private document",
    });
    await pipeline.complete({ operation: usageContext, prompt: "Private prompt" });

    expect(events[0]).toMatchObject({ documentId: "doc-1", documentRevision: 4, inputTokens: 500, outputTokens: 90, cachedInputTokens: 384 });
    expect(events[1]).toMatchObject({ documentId: null, documentRevision: null });
  });

  it("surfaces reasoning and cached input tokens on the model call trace", async () => {
    const { recorder } = recordingUsageRecorder();
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-reasoning" },
      async complete() {
        return textResult("Answer", {
          inputTokens: 100,
          outputTokens: 40,
          reasoningTokens: 12,
          cachedInputTokens: 64,
          cacheAccounting: { state: "reported", readInputTokens: 64 },
          totalTokens: 140,
          quality: "actual",
        });
      },
      stream: () => streamResult(["unused"]),
    };
    const pipeline = new ModelInferencePipelineService(client, recorder);

    // Without these on the trace, a slow turn cannot be told apart from a turn that
    // spent its budget on hidden reasoning, or one whose prompt prefix went uncached.
    const { calls } = await captureModelCallTrace(async () => {
      await pipeline.complete({ operation: usageContext, prompt: "Private prompt" });
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      inputTokens: 100,
      outputTokens: 40,
      reasoningTokens: 12,
      cachedInputTokens: 64,
      cacheAccounting: { state: "reported", readInputTokens: 64 },
    });
  });

  it("records an early-returned stream exactly once as cancelled with provider usage", async () => {
    const { recorder, events } = recordingUsageRecorder();
    const providerUsage = {
      inputTokens: 7,
      outputTokens: 3,
      totalTokens: 10,
      quality: "actual" as const,
    };
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-cancelled" },
      async complete() {
        return textResult("unused");
      },
      stream() {
        return streamWithUsage(async function* () {
          try {
            yield "PRIVATE PARTIAL OUTPUT";
            yield "unused";
          } finally {
            // Intentional: streamWithUsage reads the generator's return value as the
            // final usage payload (see providerStreaming.ts). Closing the iterator via
            // `.return()` only runs code placed in `finally`, mirroring real provider
            // adapters' close semantics -- not the accidental-swallow the rule guards.
            // eslint-disable-next-line no-unsafe-finally -- see comment above
            return providerUsage;
          }
        });
      },
    };
    const pipeline = new ModelInferencePipelineService(client, recorder);
    const result = pipeline.stream({ operation: usageContext, prompt: "PRIVATE PROMPT" });
    const iterator = result.textStream[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({ done: false, value: "PRIVATE PARTIAL OUTPUT" });
    await iterator.return?.();

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "failed",
      errorCode: "model_stream_cancelled",
      inputTokens: 7,
      outputTokens: 3,
      totalTokens: 10,
      usageQuality: "actual",
    });
    expect(JSON.stringify(events)).not.toContain("PRIVATE");
  });

  it("records an abort-mid-stream exactly once with estimated accumulated output", async () => {
    const { recorder, events } = recordingUsageRecorder();
    const controller = new AbortController();
    const aborted = new Error("turn_superseded");
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-aborted" },
      async complete() {
        return textResult("unused");
      },
      stream(input) {
        return {
          textStream: (async function* () {
            const abortedSignal = new Promise<never>((_resolve, reject) => {
              input.signal?.addEventListener("abort", () => reject(input.signal?.reason as Error), { once: true });
            });
            yield "PRIVATE PARTIAL OUTPUT";
            await abortedSignal;
          })(),
          usage: Promise.resolve(undefined),
        };
      },
    };
    const pipeline = new ModelInferencePipelineService(client, recorder);
    const result = pipeline.stream({
      operation: usageContext,
      prompt: "PRIVATE PROMPT",
      signal: controller.signal,
    });
    const iterator = result.textStream[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({ done: false, value: "PRIVATE PARTIAL OUTPUT" });
    controller.abort(aborted);
    await expect(iterator.next()).rejects.toBe(aborted);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "failed",
      errorCode: "model_stream_aborted",
      outputTokens: expect.any(Number),
      usageQuality: "estimated",
    });
    expect(events[0]?.outputTokens).toBeGreaterThan(0);
    expect(JSON.stringify(events)).not.toContain("PRIVATE");
  });

  it("records a normally completed stream exactly once as succeeded", async () => {
    const { recorder, events } = recordingUsageRecorder();
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-completed" },
      async complete() {
        return textResult("unused");
      },
      stream() {
        return streamResult(["A", "B"], {
          inputTokens: 4,
          outputTokens: 2,
          totalTokens: 6,
          quality: "actual",
        });
      },
    };
    const pipeline = new ModelInferencePipelineService(client, recorder);
    const result = pipeline.stream({ operation: usageContext, prompt: "PRIVATE PROMPT" });

    for await (const _chunk of result.textStream) {
      // drain
    }

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      status: "succeeded",
      errorCode: null,
      inputTokens: 4,
      outputTokens: 2,
      totalTokens: 6,
      usageQuality: "actual",
    });
    expect(JSON.stringify(events)).not.toContain("PRIVATE");
  });

  it("preserves an exact reusable boundary and records first adapter text only after visible text", async () => {
    const requests: TextGenerationRequest[] = [];
    const metrics = new MetricsRegistry();
    const pipeline = new ModelInferencePipelineService({
      metadata: { capability: "chat", provider: "claude", model: "private-model", cacheCapability: "explicit_checkpoint" },
      complete: vi.fn(),
      stream(input) {
        requests.push(input);
        return streamResult(["", "visible"]);
      },
    }, undefined, metrics);

    const result = pipeline.stream({
      operation: usageContext,
      systemPrompt: "stabledynamic",
      reusableInputBoundary: { stableSystemPrefix: "stable", dynamicSystemSuffix: "dynamic" },
      prompt: "private prompt",
    });
    for await (const _chunk of result.textStream) {
      // drain
    }

    expect(requests[0]?.reusableInputBoundary).toEqual({ stableSystemPrefix: "stable", dynamicSystemSuffix: "dynamic" });
    const rendered = metrics.renderPrometheus();
    expect(rendered).toContain('timing_boundary="adapter_first_text"');
    expect(rendered).toContain('timing_boundary="provider_invocation"');
    expect(rendered).toContain("radioso_llm_input_cache_requests_total");
    expect(rendered).toContain("} 1");
    expect(rendered).not.toContain("private-model");
    expect(rendered).not.toContain("private prompt");
  });
});
