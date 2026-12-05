import type { EmbeddingSpaceRef } from "../../embeddingProfiles/contracts/embeddingConsumers.js";
import type { RecrawlCadence } from "../../websiteCrawler/public.js";
import type { DocumentImageSummary } from "./documentImages.js";
import type { DocumentEnrichmentProvenance } from "../domain/enrichment/documentEnrichmentContract.js";
import type { DocumentPageReadingReport } from "../domain/pageReading/pageReadingReport.js";
import type {
  DocumentReviewedImportPlan,
  DocumentReviewedOperationPlan,
  DocumentReviewedOperationTargetRef,
  DocumentReviewedRemovalPlan,
  DocumentReviewedReprocessPlan,
} from "../services/documentReviewedOperationPlan.js";

export type DocumentSourceKind = "inline_text" | "uploaded_file";

export type DocumentProcessingJobEnrichmentOverride = "on" | "off";

export interface DocumentProcessingJobOptions {
  documentEnrichmentOverride?: DocumentProcessingJobEnrichmentOverride;
  /**
   * Ask the extraction model afresh even when the document's stored reply
   * answered the same request. Set only by a single-document reprocess; a job
   * row without it reuses the stored reply.
   */
  refreshDocumentEnrichment?: boolean;
}

/**
 * What a reprocess of many documents may carry. A fresh extraction is asked
 * for one document at a time, so the bulk paths cannot hold one at all.
 */
export type BulkDocumentProcessingJobOptions = Omit<DocumentProcessingJobOptions, "refreshDocumentEnrichment"> & {
  refreshDocumentEnrichment?: never;
};

export interface DocumentReviewedWriteGuard {
  readonly expectedDocumentId: string | null;
  readonly expectedRevision: number | null;
  readonly expectedContentHash: string | null;
}

/** What the copilot/MCP reviewed-operation tools need to draft a document import, removal, or reprocess plan. */
export interface DocumentReviewedOperationPreparationPort {
  prepareImport(input: {
    readonly workspaceId: string;
    readonly accountId: string;
    readonly sourceId: string | null;
    readonly documents: readonly { readonly externalDocumentId: string; readonly title: string; readonly content: string; readonly metadata?: Record<string, unknown> }[];
  }): Promise<DocumentReviewedImportPlan>;
  prepareRemoval(input: { readonly workspaceId: string; readonly documentIds: readonly string[]; readonly externalDocumentIds: readonly string[]; readonly sourceId: string | null }): Promise<DocumentReviewedRemovalPlan>;
  prepareReprocess(input: { readonly workspaceId: string; readonly kind: "documents" | "source" | "all"; readonly documentIds?: readonly string[]; readonly sourceId?: string | null }): Promise<DocumentReviewedReprocessPlan>;
}

/** What the copilot/MCP reviewed-operation adapter needs to fence, apply, and reconcile a prepared plan; it never redefines the plan's shape or limits. */
export interface DocumentReviewedOperationApplyPort {
  applyReviewedPlan(input: { readonly workspaceId: string; readonly accountId: string; readonly targetRef: DocumentReviewedOperationTargetRef; readonly plan: DocumentReviewedOperationPlan }): Promise<{ readonly outcome: "applied"; readonly appliedRef: unknown; readonly reason?: string }>;
  reconcileInterruptedApply(input: {
    readonly workspaceId: string;
    readonly targetRef: DocumentReviewedOperationTargetRef;
    readonly plan: DocumentReviewedOperationPlan;
  }): Promise<{ readonly outcome: "applied"; readonly appliedRef: unknown } | { readonly outcome: "not_applied" } | { readonly outcome: "unknown"; readonly reason: string }>;
  readReviewedPlanFence(input: { readonly workspaceId: string; readonly targetRef: DocumentReviewedOperationTargetRef; readonly plan: DocumentReviewedOperationPlan }): Promise<string>;
}

export interface DocumentSourceSummary {
  id: string;
  kind: "website" | "api" | "connector" | "upload";
  name: string;
  externalId: string | null;
}

/** Content-free source state shared by REST and operator read surfaces. */
export interface WorkspaceDocumentSourceStatus {
  readonly id: string;
  readonly kind: "website" | "api" | "connector" | "upload";
  readonly name: string;
  readonly externalId: string | null;
  readonly config: Record<string, unknown>;
  readonly lastSyncStatus: string | null;
  readonly lastSyncedAt: Date | null;
  /** How often a website source recrawls itself; `off` for every other kind. */
  readonly recrawlCadence: RecrawlCadence;
  readonly nextRecrawlAt: Date | null;
  readonly documentCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface WorkspaceDocumentSourceStatusSummary {
  readonly sources: ReadonlyArray<WorkspaceDocumentSourceStatus>;
  readonly documentsWithoutSourceCount: number;
}

export type DocumentSourceResolverInput =
  | { id: string }
  | {
      kind: "website";
      url: string;
      config?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    }
  | {
      kind: "connector";
      externalId: string;
      name: string;
      config?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    };

interface DocumentSourceRecord {
  sourceKind: DocumentSourceKind;
  sourceFilename?: string | null;
  sourceMimeType?: string | null;
  sourceStorageBucket?: string | null;
  sourceStorageObject?: string | null;
  sourceStorageGeneration?: string | null;
  sourceSizeBytes?: number | null;
  // Inline documents meter normalized markdown bytes. Uploaded files meter the
  // stored object bytes because the original object is the durable storage unit.
  contentSizeBytes?: number | null;
  contentHash?: string | null;
}

interface DocumentSourceInput {
  sourceKind?: DocumentSourceKind;
  sourceFilename?: string | null;
  sourceMimeType?: string | null;
  sourceStorageBucket?: string | null;
  sourceStorageObject?: string | null;
  sourceStorageGeneration?: string | null;
  sourceSizeBytes?: number | null;
  contentSizeBytes?: number | null;
  contentHash?: string | null;
}

export interface DocumentRecord extends DocumentSourceRecord {
  id: string;
  workspaceId: string;
  title: string;
  sourceContent: string;
  markdownContent: string;
  sourceId?: string | null;
  source?: DocumentSourceSummary | null;
  externalDocumentId?: string | null;
  status: string;
  revision: number;
  failureReason?: string | null;
  createdAt: Date;
  updatedAt: Date;
  metadata: Record<string, unknown>;
  enrichment?: DocumentEnrichmentProvenance | null;
  /** What reading the PDF's pages did for this revision; null when no page was worth reading or the stage is off. */
  pageReading?: DocumentPageReadingReport | null;
  retrievalEnabled: boolean;
  retrievalExpiresAt: Date | null;
}

export interface DocumentCreateInput extends DocumentSourceInput {
  workspaceId: string;
  title: string;
  sourceContent: string;
  markdownContent: string;
  sourceId?: string | null;
  source?: DocumentSourceSummary | null;
  metadata?: Record<string, unknown>;
  externalDocumentId?: string | null;
}

export interface DocumentUpdateInput extends DocumentSourceInput {
  documentId: string;
  workspaceId: string;
  title: string;
  sourceContent: string;
  markdownContent: string;
  status: string;
  sourceId?: string | null;
  source?: DocumentSourceSummary | null;
  metadata?: Record<string, unknown>;
  externalDocumentId?: string | null;
}

export interface DocumentQueueUpdateInput extends DocumentSourceInput {
  documentId: string;
  workspaceId: string;
  title: string;
  sourceContent: string;
  markdownContent: string;
  sourceId?: string | null;
  source?: DocumentSourceSummary | null;
  metadata?: Record<string, unknown>;
  /** See `DocumentRetrievalSettingsInput.enrichment`: ownership relinquishment rides with the write. */
  enrichment?: Record<string, unknown>;
  externalDocumentId?: string | null;
}

export interface DocumentDerivedContentUpdateInput {
  documentId: string;
  workspaceId: string;
  revision: number;
  sourceContent: string;
  markdownContent: string;
  pageReading: DocumentPageReadingReport | null;
}

/**
 * The retrieval-facing half of a document: the metadata retrieval filters and boosts on, and
 * whether the document is eligible at all. One input because they settle in one statement — as two
 * writes, a failure in the second left the first applied under a report that nothing had happened.
 */
export interface DocumentRetrievalSettingsInput {
  documentId: string;
  workspaceId: string;
  /**
   * Replaces the stored map. Document tags reach the chunks at vectorize time, so a metadata
   * replace requeues the document; absent leaves both the map and the processing state alone.
   */
  metadata?: Record<string, unknown>;
  /**
   * Replacement enrichment provenance, written in the same statement as the metadata. A manual
   * write that changes or removes a key extraction generated relinquishes ownership of it here, so
   * the next processing pass treats it as operator-owned. Omitted leaves stored provenance
   * untouched.
   */
  enrichment?: Record<string, unknown>;
  /** Resolved by the caller against the stored row; absent leaves eligibility untouched. */
  retrievalEnabled?: boolean;
  retrievalExpiresAt?: Date | null;
  /**
   * The `updated_at` the caller last read. Present makes the write conditional on the row still
   * holding it, so an edit that landed between the read and the write is refused rather than
   * silently overwritten by values carried from the older snapshot.
   */
  expectedUpdatedAt?: Date;
}

/**
 * `conflict` is distinguishable from `missing` because the two mean different things to an
 * operator: one says reload and decide again, the other says the target is gone.
 */
export type DocumentRetrievalSettingsResult =
  | { outcome: "updated"; document: DocumentRecord }
  | { outcome: "missing" }
  | { outcome: "conflict" };

export interface ChunkRecord {
  id: string;
  documentId: string;
  workspaceId: string;
  chunkIndex: number;
  content: string;
  searchText?: string | null;
  embedding: number[];
  embeddingModel?: string | null;
  startOffset: number;
  endOffset: number;
  metadata?: Record<string, unknown>;
  createdAt: Date;
}

export interface DocumentEnrichmentMetadataUpdateInput {
  documentId: string;
  workspaceId: string;
  revision: number;
  metadata: Record<string, unknown>;
  enrichment?: Record<string, unknown> | null;
}

/** What a synced page's upsert fence reads: identity, size, and the hash and title it was last written with. */
export interface DocumentPageState {
  documentId: string;
  revision: number;
  contentSizeBytes: number | null;
  contentHash: string | null;
  title: string;
}

export interface DocumentRepositoryPort {
  countReprocessCandidates(input: { workspaceId: string; sourceId?: string | null; documentIds?: readonly string[] }): Promise<{ eligible: number; skipped: number }>;
  createAndQueue(input: DocumentCreateInput, options?: DocumentProcessingJobOptions | null, guard?: DocumentReviewedWriteGuard): Promise<DocumentRecord>;
  create(input: DocumentCreateInput & { status: string }): Promise<DocumentRecord>;
  summarizeWorkspace(workspaceId: string): Promise<DocumentWorkspaceSummaryRecord>;
  /** Whether any document is ready, read with EXISTS so callers that only need that do not aggregate a workspace's documents. */
  hasReadyDocuments(workspaceId: string): Promise<boolean>;
  setStatus(input: {
    documentId: string;
    workspaceId: string;
    status: string;
    failureReason?: string | null;
  }): Promise<DocumentRecord>;
  setStatusIfRevisionMatches(input: {
    documentId: string;
    workspaceId: string;
    revision: number;
    status: string;
    failureReason?: string | null;
  }): Promise<DocumentRecord | null>;
  findByIdAndWorkspaceId(documentId: string, workspaceId: string): Promise<DocumentRecord | null>;
  listByWorkspaceId(workspaceId: string): Promise<DocumentRecord[]>;
  findByExternalDocumentId(workspaceId: string, externalDocumentId: string): Promise<DocumentRecord | null>;
  findBySourceAndExternalDocumentId(
    workspaceId: string,
    sourceId: string,
    externalDocumentId: string,
  ): Promise<DocumentRecord | null>;
  listSummariesByIdsAndWorkspaceId(workspaceId: string, documentIds: string[]): Promise<DocumentSummaryRecord[]>;
  listSummariesByStatus(
    workspaceId: string,
    statuses: ReadonlyArray<string>,
    input: { limit: number },
  ): Promise<DocumentSummaryRecord[]>;
  listSummaryPageByWorkspaceId(
    workspaceId: string,
    input: { limit: number; offset?: number; cursor?: string },
  ): Promise<{ documents: DocumentSummaryRecord[]; total: number; nextCursor: string | null; hasMore: boolean }>;
  listInventoryPageByWorkspaceId(
    workspaceId: string,
    input: DocumentInventoryListInput,
  ): Promise<{ documents: DocumentSummaryRecord[]; total: number; nextCursor: string | null; hasMore: boolean }>;
  update(input: DocumentUpdateInput): Promise<DocumentRecord>;
  updateAndQueue(input: DocumentQueueUpdateInput, options?: DocumentProcessingJobOptions | null): Promise<DocumentRecord>;
  updateDerivedContentForRevision(input: DocumentDerivedContentUpdateInput): Promise<DocumentRecord | null>;
  updateMetadataForRevision(input: DocumentEnrichmentMetadataUpdateInput): Promise<DocumentRecord | null>;
  /**
   * Settles the operator-authored metadata map and retrieval eligibility in one statement.
   * Replacing metadata also requeues the document: metadata reaches the chunks only at vectorize
   * time, so a replace without a requeue would leave the published chunks carrying the previous
   * tags.
   */
  updateRetrievalSettings(input: DocumentRetrievalSettingsInput): Promise<DocumentRetrievalSettingsResult>;
  requeue(documentId: string, workspaceId: string): Promise<DocumentRecord>;
  requeueAndQueue(documentId: string, workspaceId: string, options?: DocumentProcessingJobOptions | null): Promise<DocumentRecord>;
  requeueEligibleAndQueue(
    documentId: string,
    workspaceId: string,
    options?: BulkDocumentProcessingJobOptions | null,
    expectedUpdatedAt?: Date,
  ): Promise<{ document: DocumentRecord; queued: boolean }>;
  requeueAllEligibleAndQueue(workspaceId: string, options?: BulkDocumentProcessingJobOptions | null): Promise<{
    queuedDocumentCount: number;
    skippedDocumentCount: number;
    queuedDocuments: Array<{ documentId: string; revision: number }>;
  }>;
  requeueSourceEligibleAndQueue(input: {
    workspaceId: string;
    /** null selects the manually added documents, which have no source row. */
    sourceId: string | null;
    options?: BulkDocumentProcessingJobOptions | null;
  }): Promise<{
    queuedDocumentCount: number;
    skippedDocumentCount: number;
    queuedDocuments: Array<{ documentId: string; revision: number }>;
  }>;
  deleteByIdAndWorkspaceId(documentId: string, workspaceId: string, options?: { expectedUpdatedAt?: Date }): Promise<boolean>;
  listSummaryPageBySourceId(
    workspaceId: string,
    sourceId: string | null,
    input: { limit: number; offset?: number; cursor?: string },
  ): Promise<{ documents: DocumentSummaryRecord[]; total: number; nextCursor: string | null; hasMore: boolean }>;
  deleteBySourceIdAndWorkspaceId(sourceId: string, workspaceId: string): Promise<{
    count: number;
    storageRefs: Array<{ bucket: string; objectPath: string; generation: string | null }>;
  }>;
  findActivePageState(input: {
    workspaceId: string;
    sourceId?: string | null;
    externalDocumentId: string;
  }): Promise<DocumentPageState | null>;
  /** Includes failed rows so reviewed import can fence the same upsert target as normal ingestion. */
  findPageState(input: {
    workspaceId: string;
    sourceId?: string | null;
    externalDocumentId: string;
  }): Promise<DocumentPageState | null>;
  /** Deletes exactly the given pages of the source that a crawl found gone, never one the operator kept. */
  deleteMissingSourcePages(input: {
    workspaceId: string;
    sourceId: string;
    documentIds: readonly string[];
  }): Promise<{ deletedCount: number; deletedContentBytes: number }>;
  /**
   * Deletes the source's pages a crawl holds for review the way {@link deleteMissingSourcePages}
   * does: the ones still held when it runs.
   */
  deleteHeldSourcePages(input: {
    workspaceId: string;
    sourceId: string;
  }): Promise<{ deletedCount: number; deletedContentBytes: number }>;
}

export interface DocumentWorkspaceSummaryRecord {
  documentCount: number;
  readyDocumentCount: number;
  pendingDocumentCount: number;
  failedDocumentCount: number;
  sampleDocumentCount: number;
  sampleDocumentSlugs: string[];
}

export interface ChunkSummary {
  id: string;
  chunkIndex: number;
  contentPreview: string;
  contentLength: number;
  startOffset: number;
  endOffset: number;
  dateFrom: string | null;
  dateTo: string | null;
}

export interface ChunkDetail {
  id: string;
  documentId: string;
  workspaceId: string;
  chunkIndex: number;
  content: string;
  searchText: string | null;
  startOffset: number;
  endOffset: number;
  metadata: Record<string, unknown>;
  dateFrom?: string | null;
  dateTo?: string | null;
  createdAt: Date;
  embeddingDimensions: number | null;
}

export interface ChunkPage {
  chunks: ChunkDetail[];
  totalChunks: number;
  nextChunkIndex: number | null;
}

export interface PublishedChunkRecord {
  chunkIndex: number;
  content: string;
  startOffset: number;
  endOffset: number;
  metadata: Record<string, unknown>;
}

export interface ChunkMetadataRevisionPatch {
  chunkIndex: number;
  metadata: Record<string, unknown>;
}

export interface ChunkRepositoryPort {
  replaceForDocument(documentId: string, chunks: ChunkRecord[]): Promise<void>;
  publishForDocumentRevision(input: {
    documentId: string;
    workspaceId: string;
    revision: number;
    chunks: ChunkRecord[];
    embeddingSpace: EmbeddingSpaceRef;
    canonicalVersion: string;
  }): Promise<boolean>;
  listForDocumentRevision(input: { documentId: string; workspaceId: string }): Promise<PublishedChunkRecord[]>;
  updateMetadataForDocumentRevision(input: {
    documentId: string;
    workspaceId: string;
    revision: number;
    patches: ChunkMetadataRevisionPatch[];
  }): Promise<boolean>;
  listSummariesForDocument(input: { documentId: string; workspaceId: string }): Promise<ChunkSummary[]>;
  listPageForDocument(input: {
    documentId: string;
    workspaceId: string;
    startChunkIndex: number;
    limit: number;
  }): Promise<ChunkPage | null>;
  findByIdForDocument(input: {
    chunkId: string;
    documentId: string;
    workspaceId: string;
  }): Promise<ChunkDetail | null>;
}

export interface DocumentSummary {
  id: string;
  title: string;
  status: string;
  ragStatus: "processed" | "pending";
  failureReason?: string | null;
  createdAt: Date;
  updatedAt: Date;
  metadata: Record<string, unknown>;
  sourceId?: string | null;
  source?: DocumentSourceSummary | null;
  externalDocumentId?: string | null;
  sourceKind: DocumentSourceKind;
  sourceFilename?: string | null;
  sourceMimeType?: string | null;
  contentSize?: number | null;
  contentSizeBytes?: number | null;
  enrichment?: DocumentEnrichmentProvenance | null;
  pageReading?: DocumentPageReadingReport | null;
  retrievalEnabled: boolean;
  retrievalExpiresAt: Date | null;
}

export interface DocumentListPage {
  documents: DocumentSummary[];
  total: number;
  nextCursor: string | null;
  hasMore: boolean;
}

/** A bounded, content-free inventory query for operator surfaces. */
export const documentInventoryStatuses = ["queued", "processing", "ready", "indexed", "failed"] as const;
export type DocumentInventoryStatus = (typeof documentInventoryStatuses)[number];

export interface DocumentInventoryListInput {
  sourceId?: string;
  status?: DocumentInventoryStatus;
  externalDocumentIds?: readonly string[];
  titleContains?: string;
  metadata?: Record<string, string | number | boolean | null>;
  retrievalEnabled?: boolean;
  cursor?: string;
  limit: number;
}

/** Content-free inventory read owned by documents and consumed by operator surfaces. */
export interface DocumentInventoryPort {
  listInventoryForWorkspace(workspaceId: string, input: DocumentInventoryListInput): Promise<DocumentListPage>;
}

export interface EmbeddingCoverageReconciliationPort {
  reconcileWorkspace(workspaceId: string): Promise<{ enqueued: number; skipped: number }>;
}

/** The file an uploaded document keeps, as its detail names it. */
export interface DocumentOriginal {
  filename: string;
  sizeBytes: number;
  /** `pdf` when the file is read as a PDF. */
  kind: "pdf" | "other";
}

export interface DocumentDetails extends DocumentSummary {
  content: string;
  /** Null for a document that keeps no uploaded file. */
  original: DocumentOriginal | null;
  /** The pictures the content names, in document order. */
  images?: DocumentImageSummary[];
}

export interface DocumentSummaryRecord extends DocumentSourceRecord {
  id: string;
  workspaceId: string;
  title: string;
  status: string;
  failureReason?: string | null;
  createdAt: Date;
  updatedAt: Date;
  metadata: Record<string, unknown>;
  sourceId?: string | null;
  source?: DocumentSourceSummary | null;
  externalDocumentId?: string | null;
  contentSize?: number | null;
  contentSizeBytes?: number | null;
  enrichment?: DocumentEnrichmentProvenance | null;
  pageReading?: DocumentPageReadingReport | null;
  retrievalEnabled: boolean;
  retrievalExpiresAt: Date | null;
}

/**
 * A value an upstream system publishes for retrieval to filter and boost on — a
 * product's price, a catalogue item's stock status. Scalars only: metadata rules
 * compare a single value per key, so an array or a nested object never matches.
 */
export type IndexedFieldValue = string | number | boolean;
