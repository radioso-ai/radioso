import OpenAI from "openai";
import { describe, expect, it, vi } from "vitest";

import type { ModelCallUsageContext } from "../../src/shared/domain/modelCallUsageContext.js";
import { isModelCallTimeout } from "../../src/shared/infra/llm/modelCallTimeout.js";
import { ModelDocumentPageReader } from "../../src/shared/infra/llm/modelDocumentPageReader.js";
import type { ModelInferenceRequest } from "../../src/shared/infra/llm/modelInferencePipeline.js";

const usage: ModelCallUsageContext = {
  workspaceId: "ws-1",
  surface: "documents",
  operation: "document_page_read",
  attemptKey: "document:doc-1:3:page:2:attempt:1",
  documentId: "doc-1",
  documentRevision: 3,
};

const replying = (text: string, stopReason?: "output_limit") => {
  const complete = vi.fn(async (request: ModelInferenceRequest) => {
    const result = { text, ...(stopReason ? { stopReason } : {}) };
    request.validateResult?.(result);
    return result;
  });
  return complete;
};

const created: Array<{ workspaceContext: unknown; modelCallContext: ModelCallUsageContext }> = [];

const reader = (complete: ReturnType<typeof replying>, model: string | null = "openai:gpt-5.4-mini") =>
  new ModelDocumentPageReader({
    inference: {
      create: async (input) => {
        created.push(input);
        return { metadata: { provider: "openai", model: "gpt-5.4-mini" }, complete, stream: vi.fn() } as never;
      },
    },
    resolveModel: async () => model,
  });

describe("ModelDocumentPageReader", () => {
  it("names its profile by the workspace's model and how it asks, and has none when the model cannot read images", async () => {
    const complete = replying("{}");

    const profile = await reader(complete).profileFor("ws-1");

    expect(profile).toMatch(/^openai:gpt-5\.4-mini:[0-9a-f]{12}$/);
    expect(await reader(complete, "openai:gpt-5.4").profileFor("ws-1")).not.toBe(profile);
    expect(await reader(complete, null).profileFor("ws-1")).toBeNull();
  });

  it("sends the page at full resolution with its text layer, and reads back each block with its box as shares of the page", async () => {
    const complete = replying(JSON.stringify({
      blocks: [
        { kind: "figure", box: { left: 100, top: 250, right: 600, bottom: 500 }, description: "The settings dialog.", markdown: "Speed: 19200 baud" },
        // A box given corner to corner the wrong way round, and past the page's edge.
        { kind: "table", box: { left: 900, top: 700, right: 100, bottom: 1200 }, description: "", markdown: "| A | B |\n| --- | --- |\n| 1 | 2 |" },
        { kind: "figure", box: { left: 0, top: 0, right: 10, bottom: 10 }, description: " ", markdown: "" },
      ],
    }));

    const blocks = await reader(complete).read({ pageImage: { data: Buffer.from("jpeg-bytes"), mediaType: "image/jpeg" }, pictures: [], textLayer: "Serial number format:  HL 204   B", usage });

    expect(blocks).toEqual([
      { kind: "figure", box: { left: 0.1, top: 0.25, right: 0.6, bottom: 0.5 }, description: "The settings dialog.", markdown: "Speed: 19200 baud" },
      { kind: "table", box: { left: 0.1, top: 0.7, right: 0.9, bottom: 1 }, description: "", markdown: "| A | B |\n| --- | --- |\n| 1 | 2 |" },
    ]);
    const request = complete.mock.calls[0]?.[0];
    expect(request?.images).toEqual([{ mediaType: "image/jpeg", base64Data: Buffer.from("jpeg-bytes").toString("base64"), detail: "high" }]);
    expect(request?.prompt).toContain("<page-text-layer>\nSerial number format:  HL 204   B\n</page-text-layer>");
    expect(request?.prompt).toContain("<page-pictures>\n\n</page-pictures>");
    expect(request?.responseFormat).toMatchObject({ type: "json_schema", strict: true });
    expect(created.at(-1)).toEqual({ workspaceContext: { workspaceId: "ws-1" }, modelCallContext: usage });
    expect(request?.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends each of the page's pictures after the page, drawn closer, and names each by its box on the page", async () => {
    const complete = replying(JSON.stringify({ blocks: [] }));

    await reader(complete).read({
      pageImage: { data: Buffer.from("page"), mediaType: "image/png" },
      pictures: [
        { image: { data: Buffer.from("poster"), mediaType: "image/png" }, box: { left: 0.1, top: 0.25, right: 0.6, bottom: 0.5 } },
        { image: { data: Buffer.from("photo"), mediaType: "image/jpeg" }, box: { left: 0.5, top: 0.6, right: 0.9, bottom: 0.95 } },
      ],
      textLayer: "Wiring",
      usage,
    });

    const request = complete.mock.calls[0]?.[0];
    expect(request?.images).toEqual([
      { mediaType: "image/png", base64Data: Buffer.from("page").toString("base64"), detail: "high" },
      { mediaType: "image/png", base64Data: Buffer.from("poster").toString("base64"), detail: "high" },
      { mediaType: "image/jpeg", base64Data: Buffer.from("photo").toString("base64"), detail: "high" },
    ]);
    expect(request?.prompt).toContain("<page-pictures>\nPicture 1: box 100, 250, 600, 500\nPicture 2: box 500, 600, 900, 950\n</page-pictures>");
  });

  it("asks a page read a second time for the rows and paths its first reading left out, after the page's own prompt", async () => {
    const complete = replying(JSON.stringify({ blocks: [] }));
    const page = { pageImage: { data: Buffer.from("page"), mediaType: "image/png" as const }, pictures: [], textLayer: "Beacon profiles", usage };

    await reader(complete).read(page);
    await reader(complete).read({ ...page, rereadOf: "bare_label_list" });

    const [first, second] = complete.mock.calls.map(([request]) => request.prompt);
    expect(second?.startsWith(first ?? "-")).toBe(true);
    const note = second?.slice(first?.length ?? 0) ?? "";
    expect(note).toContain("Markdown table");
    expect(note).toContain("→");
    expect(note).not.toContain("<page-text-layer>");
  });

  it("names the second-read note by a fingerprint of its own, apart from the profile", async () => {
    const complete = replying("{}");

    const fingerprint = reader(complete).rereadFingerprint();

    expect(fingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(reader(complete, "openai:gpt-5.4").rereadFingerprint()).toBe(fingerprint);
    expect(await reader(complete).profileFor("ws-1")).not.toContain(fingerprint);
  });

  it("returns no blocks for a page that shows nothing beyond its text", async () => {
    expect(await reader(replying(JSON.stringify({ blocks: [] }))).read({ pageImage: { data: Buffer.from("x"), mediaType: "image/png" }, pictures: [], textLayer: "", usage })).toEqual([]);
  });

  it("throws on a reply it cannot use, so the page is tried again or left to its text", async () => {
    await expect(reader(replying("not json")).read({ pageImage: { data: Buffer.from("x"), mediaType: "image/png" }, pictures: [], textLayer: "", usage })).rejects.toThrow();
    await expect(reader(replying(JSON.stringify({ blocks: [{ kind: "chart" }] }))).read({ pageImage: { data: Buffer.from("x"), mediaType: "image/png" }, pictures: [], textLayer: "", usage })).rejects.toThrow();
    await expect(reader(replying(JSON.stringify({ blocks: [] }), "output_limit")).read({ pageImage: { data: Buffer.from("x"), mediaType: "image/png" }, pictures: [], textLayer: "", usage })).rejects.toThrow();
  });

  describe("when the call does not come back", () => {
    const request = { pageImage: { data: Buffer.from("jpeg-bytes"), mediaType: "image/jpeg" as const }, pictures: [], textLayer: "t", usage };
    // The provider SDK reports its caller's aborted signal as a user abort, whatever aborted it.
    const abortedWith = (message: string) => vi.fn(async (call: ModelInferenceRequest) => {
      await new Promise<void>((resolve) => call.signal?.addEventListener("abort", () => resolve()));
      throw new OpenAI.APIUserAbortError({ message });
    });
    const withTimeout = (complete: ReturnType<typeof abortedWith>, timeoutMs: number) =>
      new ModelDocumentPageReader({
        inference: { create: async () => ({ metadata: { provider: "openai", model: "m" }, complete, stream: vi.fn() }) as never },
        resolveModel: async () => "openai:m",
        timeoutMs,
      });

    it("raises a timeout the stage can tell from a cancellation, when its own time ran out", async () => {
      const error = await withTimeout(abortedWith("Request was aborted."), 5).read(request).catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(Error);
      expect(isModelCallTimeout(error)).toBe(true);
    });

    it("leaves any other failure as it was", async () => {
      const complete = vi.fn(async () => { throw new OpenAI.APIUserAbortError(); });

      const error = await withTimeout(complete as never, 60_000).read(request).catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(OpenAI.APIUserAbortError);
      expect(isModelCallTimeout(error)).toBe(false);
    });
  });
});
