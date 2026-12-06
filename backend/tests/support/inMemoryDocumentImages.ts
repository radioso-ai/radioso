import { widestRenditionWithin } from "../../src/shared/domain/widestRenditionWithin.js";
import type {
  DocumentImageEvidenceReader,
  DocumentImageObjectLookup,
  StoredDocumentImageRef,
} from "../../src/modules/documents/contracts/index.js";
import { FIGURE_KEY_LENGTH } from "../../src/modules/documents/domain/pageReading/figureMarkers.js";

interface StoredRendition {
  width: number;
  bucket: string;
  objectPath: string;
  generation: string | null;
  sizeBytes: number;
}

/** A stored image as a test seeds it: the share count is derived, as the database derives it. */
type SeededImage = Omit<StoredDocumentImageRef, "sharedDocumentCount" | "citedChunkId">;

/** Stored document images held in memory: what an answer's evidence reads, and what the image route serves. */
export class InMemoryDocumentImages implements DocumentImageEvidenceReader, DocumentImageObjectLookup {
  private readonly images = new Map<string, { workspaceId: string; ref: SeededImage; renditions: StoredRendition[] }>();

  private readonly chunkFigureKeys = new Map<string, { documentId: string; keys: string[] }>();

  add(workspaceId: string, ref: SeededImage, renditions: StoredRendition[] = []): void {
    this.images.set(ref.id, { workspaceId, ref, renditions });
  }

  /** Seeds the picture keys a chunk's metadata names, as a chunk of a figure's reading carries them. */
  addChunkFigureKeys(documentId: string, chunkId: string, keys: readonly string[]): void {
    this.chunkFigureKeys.set(chunkId, { documentId, keys: [...keys] });
  }

  delete(imageId: string): void {
    this.images.delete(imageId);
  }

  async listStoredForEvidence(input: {
    workspaceId: string;
    documentIds: readonly string[];
    chunkIds: readonly string[];
    sharedDocumentCountLimit: number;
  }): Promise<StoredDocumentImageRef[]> {
    const inWorkspace = [...this.images.values()].filter(({ workspaceId }) => workspaceId === input.workspaceId);
    const sharedDocumentCount = (ref: SeededImage): number => new Set(inWorkspace
      .filter((entry) => entry.ref.role === ref.role && entry.ref.sha256 === ref.sha256)
      .map((entry) => entry.ref.documentId)).size;
    const counted = (ref: SeededImage): number => Math.min(sharedDocumentCount(ref), input.sharedDocumentCountLimit);
    // The rule the SQL applies: an inline image rides on the cited chunk that comes first in
    // evidence order, among its anchor and every cited chunk of its document naming its key.
    const citedChunkOf = (ref: SeededImage): string | null => {
      const found = input.chunkIds.find((chunkId) =>
        chunkId === ref.chunkId
        || (this.chunkFigureKeys.get(chunkId)?.documentId === ref.documentId
          && this.chunkFigureKeys.get(chunkId)?.keys.includes(ref.sha256.slice(0, FIGURE_KEY_LENGTH))));
      return found ?? null;
    };
    return inWorkspace.flatMap(({ ref }): StoredDocumentImageRef[] => {
      if (ref.role === "primary") {
        return input.documentIds.includes(ref.documentId) ? [{ ...ref, citedChunkId: null, sharedDocumentCount: counted(ref) }] : [];
      }
      const citedChunkId = citedChunkOf(ref);
      return citedChunkId === null ? [] : [{ ...ref, citedChunkId, sharedDocumentCount: counted(ref) }];
    });
  }

  async findServable(input: { imageId: string; width: number }) {
    const rendition = widestRenditionWithin(this.images.get(input.imageId)?.renditions ?? [], input.width);
    return rendition
      ? { bucket: rendition.bucket, objectPath: rendition.objectPath, generation: rendition.generation, sizeBytes: rendition.sizeBytes }
      : null;
  }
}
