import { describe, expect, it } from "vitest";

import { DocumentProcessingService } from "../../src/modules/documents/services/documentProcessingService.js";
import type { ChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/chunkingStrategy.js";
import { ChunkingStrategyRegistry } from "../../src/modules/retrieval/domain/chunking/chunkingStrategyRegistry.js";
import { defaultIngestionSettings } from "../../src/modules/settings/domain/ingestionSettings.js";
import {
  createAuditService,
  InMemoryChunkRepository,
  InMemoryDocumentRepository,
} from "../support/fakes.js";
import { createDocumentEmbeddingPort } from "../support/embeddingPorts.js";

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

describe("figure keys on chunk metadata", () => {
  it("names a figure on every chunk its reading covers, and on no other chunk", async () => {
    const documentRepository = new InMemoryDocumentRepository();
    const chunkRepository = new InMemoryChunkRepository(documentRepository);
    const embeddingService = createDocumentEmbeddingPort({
      async embedTexts(texts: string[]): Promise<number[][]> {
        return texts.map(() => [1, 2, 3]);
      },
    });
    const at = (needle: string) => TEXT.indexOf(needle);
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
    const document = await documentRepository.create({
      workspaceId: "workspace-1",
      title: "Harbour Light Controller Manual",
      sourceContent: TEXT,
      markdownContent: TEXT,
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
          return {
            ...defaultIngestionSettings(workspaceId),
            chunkingStrategy: "structured_semantic",
          };
        },
      },
      new ChunkingStrategyRegistry([strategy]),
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

    const stored = await chunkRepository.listForDocumentRevision({ documentId: document.id, workspaceId: "workspace-1" });
    expect(stored.map((chunk) => chunk.metadata.figureKeys)).toEqual([undefined, [KEY], [KEY], undefined]);
    expect(stored.every((chunk) => chunk.metadata.author === "Ops")).toBe(true);
  });
});
