import { describe, expect, it } from "vitest";

import type { PdfPageLayout } from "@radioso/document-parser";

import { readFigureSpans } from "../../src/modules/documents/domain/pageReading/figureMarkers.js";
import { mergePageReadings } from "../../src/modules/documents/domain/pageReading/pageReadingMerge.js";
import type { DocumentPageReadingStagePort } from "../../src/modules/documents/services/documentPageReadingStage.js";
import { DocumentProcessingService } from "../../src/modules/documents/services/documentProcessingService.js";
import type { ChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/chunkingStrategy.js";
import { FixedWindowChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/fixedWindowChunkingStrategy.js";
import { ChunkingStrategyRegistry } from "../../src/modules/retrieval/domain/chunking/chunkingStrategyRegistry.js";
import type { IngestionSettingsRecord } from "../../src/modules/settings/contracts/ingestion.js";
import { defaultIngestionSettings } from "../../src/modules/settings/domain/ingestionSettings.js";
import {
  createAuditService,
  InMemoryChunkRepository,
  InMemoryDocumentRepository,
} from "../support/fakes.js";
import { createDocumentEmbeddingPort } from "../support/embeddingPorts.js";
import type { PageReadingBlock } from "../../src/shared/domain/documentPageReading.js";

const KEY = "a1b2c3d4e5f60718";
const TEXT = [
  "# Harbour light controller",
  "Intro paragraph about mounting.",
  `<!-- figure ${KEY} -->`,
  "> Wiring diagram of the controller.",
  ">",
  "> | Code | Meaning |",
  "> | 3 | Lamp fault |",
  "",
  "Closing paragraph about maintenance.",
].join("\n");

/** A page-reading stage that hands back `markdownContent` as the document's merged text. */
const mergedBy = (markdownContent: string): DocumentPageReadingStagePort => ({
  run: async () => ({
    kind: "merged",
    markdownContent,
    report: { outcome: "read", reason: null, pagesSelected: 1, pagesRead: 1, pagesFailed: 0, pagesOverQuota: 0 },
  }),
});

/**
 * Processes a stored text through the document pipeline with the given chunking strategy; the
 * chunks it published. `pageReading` stands in for the stage, as for a PDF whose pages were read.
 */
const processText = async (
  text: string,
  strategy: ChunkingStrategy,
  settings: Partial<IngestionSettingsRecord> = {},
  pageReading?: DocumentPageReadingStagePort,
) => {
  const documentRepository = new InMemoryDocumentRepository();
  const chunkRepository = new InMemoryChunkRepository(documentRepository);
  const embeddingService = createDocumentEmbeddingPort({
    async embedTexts(texts: string[]): Promise<number[][]> {
      return texts.map(() => [1, 2, 3]);
    },
  });
  const document = await documentRepository.create({
    workspaceId: "workspace-1",
    title: "Harbour Light Controller Manual",
    sourceContent: text,
    markdownContent: text,
    status: "queued",
    metadata: { author: "Ops" },
  });
  const service = new DocumentProcessingService(
    documentRepository,
    {
      async replaceForDocument(documentId, chunks): Promise<void> {
        await chunkRepository.replaceForDocument(documentId, chunks);
      },
      async publishForDocumentRevision(input): Promise<boolean> {
        return chunkRepository.publishForDocumentRevision(input);
      },
      async listForDocumentRevision(input) {
        return chunkRepository.listForDocumentRevision(input);
      },
      async updateMetadataForDocumentRevision(input): Promise<boolean> {
        return chunkRepository.updateMetadataForDocumentRevision(input);
      },
      async listSummariesForDocument(input) {
        return chunkRepository.listSummariesForDocument(input);
      },
      async listPageForDocument(input) {
        return chunkRepository.listPageForDocument(input);
      },
      async findByIdForDocument(input) {
        return chunkRepository.findByIdForDocument(input);
      },
    },
    embeddingService,
    createAuditService(),
    {
      async getForWorkspace(workspaceId: string) {
        return { ...defaultIngestionSettings(workspaceId), chunkingStrategy: strategy.id, ...settings };
      },
    },
    new ChunkingStrategyRegistry([strategy]),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    pageReading,
  );

  await service.process({
    id: "job-1",
    documentId: document.id,
    workspaceId: "workspace-1",
    documentRevision: document.revision,
    kind: "vectorize",
    status: "processing",
    attemptCount: 1,
    lastError: null,
    availableAt: new Date(),
    claimedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  return chunkRepository.listForDocumentRevision({ documentId: document.id, workspaceId: "workspace-1" });
};

describe("figure keys on chunk metadata", () => {
  const at = (needle: string) => TEXT.indexOf(needle);
  // Offsets into the text as the chunkers read it, trimmed.
  const strategy: ChunkingStrategy = {
    id: "structured_semantic",
    async chunk() {
      return [
        { chunkIndex: 0, content: "intro", startOffset: 0, endOffset: at("<!-- figure") },
        { chunkIndex: 1, content: "figure head", startOffset: at("<!-- figure"), endOffset: at("> | Code") },
        { chunkIndex: 2, content: "figure table", startOffset: at("> | Code"), endOffset: at("Closing") },
        { chunkIndex: 3, content: "closing", startOffset: at("Closing"), endOffset: TEXT.length },
      ];
    },
  };

  it("names a figure on every chunk its reading covers, and on no other chunk", async () => {
    const stored = await processText(TEXT, strategy, {}, mergedBy(TEXT));
    expect(stored.map((chunk) => chunk.metadata.figureKeys)).toEqual([undefined, [KEY], [KEY], undefined]);
    expect(stored.every((chunk) => chunk.metadata.author === "Ops")).toBe(true);
  });

  it("reads figures at the offsets the chunkers use, when the merged text opens with blank lines", async () => {
    const stored = await processText(TEXT, strategy, {}, mergedBy(`\n\n\n\n${TEXT}`));

    expect(stored.map((chunk) => chunk.metadata.figureKeys)).toEqual([undefined, [KEY], [KEY], undefined]);
    expect(stored[3]?.content).toBe("closing");
  });

  it("reads no figure in a text page reading did not merge, whatever comments it carries", async () => {
    const stored = await processText(TEXT, strategy);

    expect(stored.map((chunk) => chunk.metadata.figureKeys)).toEqual([undefined, undefined, undefined, undefined]);
    expect(stored.map((chunk) => chunk.content)).toEqual(["intro", "figure head", "figure table", "closing"]);
  });
});

describe("a figure's reading across chunks", () => {
  const PICTURE_SHA256 = "5e".repeat(32);
  const PICTURE_KEY = PICTURE_SHA256.slice(0, 16);
  const WIDTH = 600;
  const HEIGHT = 800;
  const DESCRIPTION = "A wall chart of the dosing pump's settings for each water hardness.";
  const SMALL_WINDOWS = { fixedWindowChunkSize: 320, fixedWindowChunkOverlap: 40 };

  /** The stored text of a page whose one picture the reading found the given blocks on, between paragraphs long enough to chunk. */
  const storedText = (blocks: PageReadingBlock[]): string => {
    const lines = [
      "Dosing pump setup. Mount the pump on a dry wall, at least a metre above the floor, with its inlet facing down.",
      "Pick the setting for your water from the chart on the wall of the plant room.",
      "Flush the line after every change of setting. Write the new setting and the date in the plant log.",
    ];
    const text = lines.join("\n");
    const layout: PdfPageLayout = {
      pageNumber: 1,
      text,
      width: WIDTH,
      height: HEIGHT,
      runs: lines.map((line, index) => ({
        start: text.indexOf(line),
        end: text.indexOf(line) + line.length,
        baseline: [40, 60, 720][index] ?? 0,
        left: 50,
        right: 550,
      })),
      pictures: [{ key: PICTURE_SHA256, box: { left: 60, top: 90, right: 540, bottom: 690 }, textOffset: text.indexOf("Flush") }],
      tables: [],
    };
    return mergePageReadings({ pages: [layout], readings: new Map([[1, blocks]]) });
  };
  const figure = (markdown: string): PageReadingBlock => ({
    kind: "figure",
    box: { left: 0.1, top: 0.11, right: 0.9, bottom: 0.86 },
    description: DESCRIPTION,
    markdown,
  });
  const settingsTable: PageReadingBlock = {
    kind: "table",
    box: { left: 0.12, top: 0.4, right: 0.88, bottom: 0.84 },
    description: "",
    markdown: [
      "| Hardness (°dH) | Stroke | Frequency |",
      "| --- | --- | --- |",
      ...Array.from({ length: 12 }, (_, index) => `| ${index * 2}-${index * 2 + 2} | ${20 + index * 5} % | ${10 + index} per minute |`),
    ].join("\n"),
  };

  const startsInside = (text: string) => {
    const [span] = readFigureSpans(text);
    return (chunk: { startOffset: number }) =>
      Boolean(span?.opening && span.opening.end <= chunk.startOffset && chunk.startOffset < span.end);
  };

  it("names the figure's picture on every chunk of its table, and opens each chunk cut from inside it with its description", async () => {
    const text = storedText([settingsTable, figure("Title: Dosing settings\nFooter: check monthly")]);
    const inside = startsInside(text);
    const [span] = readFigureSpans(text);

    const stored = await processText(text, new FixedWindowChunkingStrategy(), SMALL_WINDOWS, mergedBy(text));

    const overFigure = stored.filter((chunk) => span && chunk.startOffset < span.end && span.start < chunk.endOffset);
    const continued = stored.filter(inside);
    expect(continued.length).toBeGreaterThanOrEqual(2);
    expect(overFigure.every((chunk) => JSON.stringify(chunk.metadata.figureKeys) === JSON.stringify([PICTURE_KEY]))).toBe(true);
    for (const chunk of continued) {
      expect(chunk.content.startsWith(`> ${DESCRIPTION}\n>\n`)).toBe(true);
      // A table's rows keep its header in every chunk, so each row still has its column names.
      expect(chunk.content).toContain("> | Hardness (°dH) | Stroke | Frequency |");
    }
    for (let index = 0; index < 12; index += 1) {
      expect(stored.some((chunk) => chunk.content.includes(`> | ${index * 2}-${index * 2 + 2} | ${20 + index * 5} % |`))).toBe(true);
    }
  });

  it("opens a chunk cut from a long figure without a table with its description too", async () => {
    const labels = Array.from({ length: 14 }, (_, index) => `Valve V${index + 1}: open ${index + 1} turns for the line it feeds`).join("\n");
    const text = storedText([figure(labels)]);

    const stored = await processText(text, new FixedWindowChunkingStrategy(), SMALL_WINDOWS, mergedBy(text));

    const continued = stored.filter(startsInside(text));
    expect(continued.length).toBeGreaterThanOrEqual(1);
    expect(continued.every((chunk) => chunk.content.startsWith(`> ${DESCRIPTION}\n>\n`))).toBe(true);
    expect(continued.every((chunk) => JSON.stringify(chunk.metadata.figureKeys) === JSON.stringify([PICTURE_KEY]))).toBe(true);
  });

  it("leaves every chunk that does not start inside a figure as the chunker cut it", async () => {
    const text = storedText([settingsTable, figure("Title: Dosing settings")]);
    const strategy = new FixedWindowChunkingStrategy();
    const cut = await strategy.chunk({
      title: "Manual",
      content: text,
      config: { ...SMALL_WINDOWS, structuredMinChunkSize: 24, structuredMaxChunkSize: 220 },
    });

    const stored = await processText(text, strategy, SMALL_WINDOWS, mergedBy(text));

    const inside = startsInside(text);
    expect(stored.map((chunk) => [chunk.startOffset, chunk.endOffset])).toEqual(cut.map((chunk) => [chunk.startOffset, chunk.endOffset]));
    for (const [index, chunk] of stored.entries()) {
      if (!inside(chunk)) expect(chunk.content).toBe(cut[index]?.content);
    }
    expect(stored.filter((chunk) => !inside(chunk)).length).toBeGreaterThanOrEqual(2);
  });
});
