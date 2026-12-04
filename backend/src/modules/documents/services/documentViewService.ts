import { notFound } from "../../../shared/domain/errors.js";
import type { DocumentRecord, DocumentRepositoryPort } from "../contracts/documentContracts.js";
import type { DocumentImageListing } from "../contracts/documentImages.js";
import type { DocumentReading } from "../contracts/documentReading.js";
import type { DocumentStoragePort } from "../contracts/storage.js";
import { buildDocumentReading, storedTextProfileOf, textPicturesOf } from "../domain/documentReading.js";
import type { PageReadingStore } from "../domain/pageReading/pageReadingStore.js";
import { storedOriginalOf } from "../domain/storedDocumentFile.js";

/**
 * The two views of a document an operator opens from its detail: the file it was uploaded as, read
 * back from document storage, and its stored text as the agent reads it. Both only read, as every
 * other document read does, so neither records an audit event.
 */
export class DocumentViewService {
  constructor(private readonly deps: {
    documents: Pick<DocumentRepositoryPort, "findByIdAndWorkspaceId">;
    storage: Pick<DocumentStoragePort, "read">;
    pageReadings: Pick<PageReadingStore, "listForDocument">;
    /** Absent, a reading places no picture. */
    images?: Pick<DocumentImageListing, "listForDocument">;
  }) {}

  /** The uploaded file's bytes and name; not found when the document keeps no file. */
  async getOriginal(workspaceId: string, documentId: string): Promise<{ filename: string; bytes: Buffer }> {
    const document = await this.requireDocument(workspaceId, documentId);
    const original = storedOriginalOf(document);
    const { sourceStorageBucket: bucket, sourceStorageObject: objectPath } = document;
    if (!original || !bucket || !objectPath) throw notFound("The document has no stored file");
    const bytes = await this.deps.storage.read({ bucket, objectPath, generation: document.sourceStorageGeneration ?? null });
    return { filename: original.filename, bytes };
  }

  /** The document's stored text in the sections the agent reads it in, with its pictures in their place. */
  async getReading(workspaceId: string, documentId: string): Promise<DocumentReading> {
    const document = await this.requireDocument(workspaceId, documentId);
    const profile = storedTextProfileOf(document);
    const [images, readTables] = await Promise.all([
      this.deps.images?.listForDocument({ workspaceId, documentId }) ?? [],
      profile.pageReadingMarkers ? this.readTables(workspaceId, documentId) : new Map<number, string[]>(),
    ]);
    const pictures = textPicturesOf(images);
    return { documentId, pages: buildDocumentReading({ storedText: document.markdownContent, profile, pictures, readTables }) };
  }

  private async requireDocument(workspaceId: string, documentId: string): Promise<DocumentRecord> {
    const document = await this.deps.documents.findByIdAndWorkspaceId(documentId, workspaceId);
    if (!document) throw notFound("Document not found");
    return document;
  }

  /** The tables each page's reading found, by page: the ones the merge may have added to the text. */
  private async readTables(workspaceId: string, documentId: string): Promise<Map<number, string[]>> {
    const readings = await this.deps.pageReadings.listForDocument({ workspaceId, documentId });
    return new Map(readings
      .filter((reading) => reading.outcome === "read")
      .map((reading) => [reading.pageNumber, reading.blocks.filter((block) => block.kind === "table").map((block) => block.markdown)]));
  }
}
