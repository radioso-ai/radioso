import { createHash } from "node:crypto";

import { z } from "zod";

import type { DocumentPageReader, PageReadingBlock, PageReadingBox, PageReadingRequest } from "../../domain/documentPageReading.js";
import { loadPromptTemplate, renderPromptTemplate } from "../prompts/promptLoader.js";
import type { ContextualStructuredInferenceFactory } from "./contextualGateways.js";
import { signalTimedOut } from "./modelCallTimeout.js";
import { ProviderRequestTimeoutError } from "./providerTimeouts.js";
import type { JsonSchemaResponseFormat, TextGenerationResult } from "./providerTypes.js";

const PROMPT = "ingestion/document-page-reading.md";
/**
 * Added after the page's prompt for a page read a second time. It stays out of the profile, so
 * every page's stored reading keeps its key; `rereadFingerprint` names it for the pages read twice.
 */
const REREAD_NOTE = "ingestion/document-page-rereading.md";
/** A dense page takes a vision model tens of seconds; past this the page is tried again or left to its text. */
const DEFAULT_TIMEOUT_MS = 60_000;
/** Reasoning and a full page of tables and figure transcriptions, with room to spare. */
const MAX_OUTPUT_TOKENS = 12_000;
const MAX_BLOCKS = 40;
const MAX_DESCRIPTION_CHARS = 300;
const MAX_MARKDOWN_CHARS = 12_000;
const BOX_SCALE = 1000;
/** How every page is sent: part of the profile, with the prompt and the reply's shape. */
const ASKING = { detail: "high", reasoningEffort: "medium", maxOutputTokens: MAX_OUTPUT_TOKENS } as const;

const RESPONSE_FORMAT: JsonSchemaResponseFormat = {
  type: "json_schema",
  name: "document_page_reading",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["blocks"],
    properties: {
      blocks: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["kind", "box", "description", "markdown"],
          properties: {
            kind: { type: "string", enum: ["table", "figure"] },
            box: {
              type: "object",
              additionalProperties: false,
              required: ["left", "top", "right", "bottom"],
              properties: {
                left: { type: "number" },
                top: { type: "number" },
                right: { type: "number" },
                bottom: { type: "number" },
              },
            },
            description: { type: "string" },
            markdown: { type: "string" },
          },
        },
      },
    },
  },
};

const replySchema = z.object({
  blocks: z.array(z.object({
    kind: z.enum(["table", "figure"]),
    box: z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number() }),
    description: z.string(),
    markdown: z.string(),
  })).max(MAX_BLOCKS),
});

class UnusablePageReadingError extends Error {
  override readonly name = "UnusablePageReadingError";
}

const share = (value: number): number => Math.min(BOX_SCALE, Math.max(0, value)) / BOX_SCALE;

const readReply = (result: TextGenerationResult): PageReadingBlock[] => {
  if (result.stopReason === "output_limit") throw new UnusablePageReadingError("document_page_reading_cut_off");
  let value: unknown;
  try {
    value = JSON.parse(result.text);
  } catch {
    throw new UnusablePageReadingError("document_page_reading_invalid_json");
  }
  const parsed = replySchema.safeParse(value);
  if (!parsed.success) throw new UnusablePageReadingError("document_page_reading_invalid_shape");
  return parsed.data.blocks.flatMap((block): PageReadingBlock[] => {
    const description = block.description.trim().slice(0, MAX_DESCRIPTION_CHARS);
    const markdown = block.markdown.trim().slice(0, MAX_MARKDOWN_CHARS);
    if (!markdown && !(block.kind === "figure" && description)) return [];
    const [left, right] = [share(block.box.left), share(block.box.right)].sort((a, b) => a - b);
    const [top, bottom] = [share(block.box.top), share(block.box.bottom)].sort((a, b) => a - b);
    return [{
      kind: block.kind,
      box: { left: left ?? 0, top: top ?? 0, right: right ?? 1, bottom: bottom ?? 1 },
      description: block.kind === "figure" ? description : "",
      markdown,
    }];
  });
};

/** How pages are asked about, so a change to the prompt, the reply's shape or how a page is sent reads pages again. */
const askingFingerprint = (): string =>
  createHash("sha256")
    .update(loadPromptTemplate(PROMPT))
    .update(JSON.stringify(RESPONSE_FORMAT))
    .update(JSON.stringify(ASKING))
    .digest("hex")
    .slice(0, 12);

const onScale = (share: number): number => Math.round(share * BOX_SCALE);

/** Each picture by its place in the images after the page, and its box on the 0 to 1000 scale the reply uses. */
const pictureList = (pictures: ReadonlyArray<{ box: PageReadingBox }>): string =>
  pictures
    .map(({ box }, index) => `Picture ${index + 1}: box ${[box.left, box.top, box.right, box.bottom].map(onScale).join(", ")}`)
    .join("\n");

/**
 * Reads a page's tables and figures with the workspace's chat model: the page drawn as an image, sent
 * at full resolution, then each of its pictures drawn closer, with its text layer, which the reply
 * never repeats. One structured call per
 * page through the inference pipeline, resolved for the workspace the caller names, so its usage
 * event and span carry the document and page attempt; a reply that is not valid JSON, has the
 * wrong shape or was cut off throws, for the caller to try again or keep the page's text.
 */
export class ModelDocumentPageReader implements DocumentPageReader {
  constructor(private readonly deps: {
    inference: Pick<ContextualStructuredInferenceFactory, "create">;
    /** The workspace's chat model as `<provider>:<model>`, or null when it cannot read images. */
    resolveModel: (workspaceId: string) => Promise<string | null>;
    timeoutMs?: number;
  }) {}

  async profileFor(workspaceId: string): Promise<string | null> {
    const model = await this.deps.resolveModel(workspaceId);
    return model ? `${model}:${askingFingerprint()}` : null;
  }

  rereadFingerprint(): string {
    return createHash("sha256").update(loadPromptTemplate(REREAD_NOTE)).digest("hex").slice(0, 12);
  }

  async read(request: PageReadingRequest): Promise<PageReadingBlock[]> {
    const inference = await this.deps.inference.create({
      workspaceContext: { workspaceId: request.usage.workspaceId },
      modelCallContext: request.usage,
    });
    const images = [request.pageImage, ...request.pictures.map((picture) => picture.image)];
    const timeoutMs = this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const signal = AbortSignal.timeout(timeoutMs);
    const prompt = renderPromptTemplate(PROMPT, { pictures: pictureList(request.pictures), textLayer: request.textLayer });
    const result = await inference.complete({
      prompt: request.rereadOf === "bare_label_list" ? `${prompt}\n\n${loadPromptTemplate(REREAD_NOTE)}` : prompt,
      images: images.map((image) => ({ mediaType: image.mediaType, base64Data: image.data.toString("base64"), detail: ASKING.detail })),
      responseFormat: RESPONSE_FORMAT,
      maxOutputTokens: ASKING.maxOutputTokens,
      reasoningEffort: ASKING.reasoningEffort,
      signal,
      operation: request.usage,
      validateResult: (completion) => {
        readReply(completion);
      },
    }).catch((error: unknown) => {
      // The provider SDK reports a caller's aborted signal as a user abort, whichever way it aborted.
      throw signalTimedOut(signal) ? new ProviderRequestTimeoutError("Page read", timeoutMs, { cause: error }) : error;
    });
    return readReply(result);
  }
}
