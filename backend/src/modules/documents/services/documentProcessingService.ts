import { createHash, randomUUID } from "node:crypto";

import {
  createNoopWorkspaceInvalidationPublisher,
  type WorkspaceInvalidationPublisher,
} from "@radioso/workspace-invalidation-contract";

import type { AuditService } from "../../audit/contracts/index.js";
import type {
  DocumentProcessingJobRecord,
  DocumentProcessingJobRepositoryPort,
} from "../../../db/repositories/documentProcessingJobRepository.js";
import {
  deriveChunkSection,
  deriveDocumentSubject,
  documentAttributeCharsForChunk,
  extractLeadingDocumentAttributes,
  normalizeMarkdown,
  renderMetadataSearchText,
  renderSearchText,
  type ChunkingStrategy,
  type ChunkingStrategyId,
  type WorkspaceTimeZoneReader,
  withDocumentAttributes,
} from "../../retrieval/public.js";
import { formatIsoDate } from "../../../shared/domain/clock.js";
import { resolveReferenceTimeZone, type ReferenceTimeZoneSource } from "../../../shared/domain/referenceTimeZone.js";
import type {
  DocumentEmbeddingPort,
  EmbeddingSpaceRef,
} from "../../embeddingProfiles/contracts/embeddingConsumers.js";
import type { IngestionSettingsRecord } from "../../settings/contracts/ingestion.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { TelemetryService } from "../../../shared/observability/telemetry/telemetryService.js";
import { traceOperation } from "../../../shared/observability/tracing/operations.js";
import {
  parseDocumentEnrichmentOverride,
  parseDocumentSourceEnrichmentOverride,
  resolveDocumentEnrichmentEnablement,
} from "../domain/enrichment/enrichmentEnablement.js";
import { prepareRevisionTags } from "../domain/enrichment/generatedTagOwnership.js";
import {
  isDocumentEnrichmentProvenance,
  type DocumentEnrichmentProvenance,
} from "../domain/enrichment/documentEnrichmentContract.js";
import type { DocumentTypeCatalogReaderPort } from "../../documentTypes/contracts/documentTypeCatalog.js";
import {
  mergeDocumentMetadataForChunks,
  parseSourceDocumentMetadata,
} from "../domain/sourceDocumentMetadata.js";
import type {
  ChunkMetadataRevisionPatch,
  ChunkRecord,
  ChunkRepositoryPort,
  DocumentRepositoryPort,
} from "../contracts/documentContracts.js";
import type {
  DocumentEnrichmentRunOutcome,
  DocumentEnrichmentStagePort,
  DocumentEnrichmentStageResult,
} from "./documentEnrichmentService.js";
import { NoopDocumentJobDispatcher, type DocumentJobDispatcherPort } from "./documentJobDispatcher.js";
import type { MaterializedDocumentContent } from "./documentSourceContentService.js";
import type { DocumentPageReadingStagePort } from "./documentPageReadingStage.js";
import { withChunkFigureKeys } from "../domain/pageReading/chunkFigureKeys.js";
import { withFigureOpening } from "../domain/pageReading/chunkFigureOpening.js";
import { readFigureSpans } from "../domain/pageReading/figureMarkers.js";
import { sameDocumentPageReadingReport } from "../domain/pageReading/pageReadingReport.js";
import type { DocumentSourceRepositoryPort } from "../../../db/repositories/documentSourceRepository.js";

interface IngestionSettingsReaderPort {
  getForWorkspace(workspaceId: string): Promise<IngestionSettingsRecord>;
  promotePendingEmbeddingModelIfReady?(workspaceId: string): Promise<IngestionSettingsRecord | null>;
}

interface ChunkingStrategyRegistryPort {
  get(strategyId: ChunkingStrategyId): ChunkingStrategy;
}

// `continue`: the page-reading stage spent this run's time with pages left; the job runs again.
type DocumentProcessingOutcome = "completed" | "stale" | "deleted" | "continue";

// The processing service only needs to create the follow-up enrich job; it never
// claims or fails jobs (the worker owns that lifecycle). ensureFollowUpJob is
// idempotent so a vectorize retry cannot double-insert.
type EnrichJobEnqueuePort = Pick<DocumentProcessingJobRepositoryPort, "ensureFollowUpJob">;

interface DocumentSourceContentServicePort {
  materialize(document: {
    id: string;
    workspaceId: string;
    title: string;
    sourceContent: string;
    markdownContent: string;
    status: string;
    revision: number;
    metadata: Record<string, unknown>;
    sourceKind: "inline_text" | "uploaded_file";
    sourceFilename?: string | null;
    sourceMimeType?: string | null;
    sourceStorageBucket?: string | null;
    sourceStorageObject?: string | null;
    sourceStorageGeneration?: string | null;
    sourceSizeBytes?: number | null;
    createdAt: Date;
    updatedAt: Date;
  }): Promise<MaterializedDocumentContent>;
}

const inlineDocumentSourceContentService: DocumentSourceContentServicePort = {
  async materialize(document) {
    return {
      sourceContent: document.sourceContent,
      markdownContent: document.markdownContent,
    };
  },
};

type TraceAttributes = Record<string, unknown>;

const traceActiveSpan = <T>(
  name: string,
  attributes: TraceAttributes,
  run: () => Promise<T> | T,
  resultAttributes?: (result: T) => TraceAttributes,
): Promise<T> => traceOperation({ name, attributes, run, resultAttributes });

const boundedTraceCount = (value: number | undefined): number =>
  Math.min(1_000, Math.max(0, value ?? 0));

const compactTraceAttributes = (attributes: TraceAttributes): TraceAttributes =>
  Object.fromEntries(
    Object.entries(attributes).filter(([, value]) => value !== undefined && value !== null),
  );

/** `documents.enrichment` is untyped JSONB; read it back through the domain guard. */
const toEnrichmentProvenance = (value: unknown): DocumentEnrichmentProvenance | null =>
  isDocumentEnrichmentProvenance(value) ? value : null;

/**
 * What an enrichment run did, for its completion log, audit event, and trace
 * span alike. Counts and named reasons only — never document text or model
 * output.
 */
const enrichmentRunOutcome = (result: DocumentEnrichmentStageResult) => ({
  status: result.status,
  outcome: result.outcome,
  factCount: result.factCount,
  // Facts the model returned that were invalid or quoted text the document does not contain.
  droppedFactCount: result.droppedFactCount,
  appliedChunkCount: result.appliedChunkCount,
  // Tags the run left alone because the operator, a connector, or the source
  // set them, dates included: the reason a successful run can date no chunk.
  // A failed run carries the previous run's field counts, not its own.
  skippedCollisionCount: result.status === "applied" ? result.provenance.fieldCounts?.skippedCollision ?? 0 : 0,
  // Model requests, distinct from the job's own attempt count.
  modelAttemptCount: result.modelAttemptCount,
  failureReason: result.provenance.failureReason ?? null,
  ...(result.firstAttemptFailureReason ? { firstAttemptFailureReason: result.firstAttemptFailureReason } : {}),
});

// Runs that hit the output cap are a quality bug even when the retry saved
// them, so they warn alongside every run that stored nothing.
const QUIET_ENRICHMENT_OUTCOMES: ReadonlySet<DocumentEnrichmentRunOutcome> = new Set(["applied", "reused"]);

const enrichmentTraceInput = (result: DocumentEnrichmentStageResult) => {
  const outcome = enrichmentRunOutcome(result);
  return {
    enrichmentStatus: outcome.status,
    enrichmentOutcome: outcome.outcome,
    enrichmentFactCount: outcome.factCount,
    enrichmentDroppedFactCount: outcome.droppedFactCount,
    enrichmentAppliedChunkCount: outcome.appliedChunkCount,
    enrichmentModelAttemptCount: outcome.modelAttemptCount,
  };
};

export const buildDocumentProcessingTraceAttributes = (
  job: Pick<DocumentProcessingJobRecord, "id" | "workspaceId" | "documentId" | "documentRevision" | "attemptCount" | "status" | "kind">,
  input: {
    stage?: "claim" | "materialize" | "page_reading" | "chunking" | "enrichment" | "embedding" | "storage" | "audit" | "complete";
    outcome?: DocumentProcessingOutcome | "completed" | "published";
    chunkCount?: number;
    enrichmentStatus?: string;
    enrichmentOutcome?: string;
    enrichmentShape?: string;
    enrichmentFactCount?: number;
    enrichmentDroppedFactCount?: number;
    enrichmentAppliedChunkCount?: number;
    enrichmentModelAttemptCount?: number;
    /** Which input decided the zone relative dates were read in: `workspace`, or `default` for UTC. */
    enrichmentTimeZoneSource?: ReferenceTimeZoneSource;
  } = {},
): TraceAttributes => compactTraceAttributes({
  "radioso.workspace_id": job.workspaceId,
  "radioso.document_id": job.documentId,
  "radioso.job_id": job.id,
  "document.revision": job.documentRevision,
  "document.job.id": job.id,
  "document.job.kind": job.kind,
  "document.job.attempt_count": job.attemptCount,
  "document.job.status": job.status,
  "document.processing.stage": input.stage,
  "document.processing.outcome": input.outcome,
  "document.processing.item.count": input.chunkCount === undefined ? undefined : boundedTraceCount(input.chunkCount),
  "document.enrichment.status": input.enrichmentStatus,
  "document.enrichment.outcome": input.enrichmentOutcome,
  "document.enrichment.shape": input.enrichmentShape,
  "document.enrichment.fact_count": input.enrichmentFactCount,
  "document.enrichment.dropped_fact_count": input.enrichmentDroppedFactCount,
  "document.enrichment.applied_chunk_count": input.enrichmentAppliedChunkCount,
  "document.enrichment.model_attempt_count": input.enrichmentModelAttemptCount,
  "document.enrichment.time_zone_source": input.enrichmentTimeZoneSource,
});

export class DocumentProcessingService {
  constructor(
    private readonly documentRepository: DocumentRepositoryPort,
    private readonly chunkRepository: ChunkRepositoryPort,
    private readonly documentEmbeddings: DocumentEmbeddingPort,
    private readonly auditService: AuditService,
    private readonly ingestionSettingsService: IngestionSettingsReaderPort,
    private readonly chunkingStrategyRegistry: ChunkingStrategyRegistryPort,
    private readonly documentSourceContentService: DocumentSourceContentServicePort = inlineDocumentSourceContentService,
    private readonly logger?: AppLogger,
    private readonly documentEnrichmentStage?: DocumentEnrichmentStagePort,
    private readonly documentSourceRepository?: Pick<DocumentSourceRepositoryPort, "findByIdAndWorkspaceId">,
    private readonly jobRepository?: EnrichJobEnqueuePort,
    private readonly jobDispatcher: DocumentJobDispatcherPort = new NoopDocumentJobDispatcher(),
    // Absent means the default catalog; extraction never depends on the
    // catalog module being wired.
    private readonly documentTypeCatalogReader?: DocumentTypeCatalogReaderPort,
    private readonly workspaceInvalidationPublisher: WorkspaceInvalidationPublisher =
      createNoopWorkspaceInvalidationPublisher(),
    // Carries the enrichment outcome metric; absent in tests and tools that
    // run the pipeline without one.
    private readonly telemetry?: Pick<TelemetryService, "emit">,
    // The zone relative dates in a document are read in. Absent means UTC.
    private readonly workspaceTimeZones?: WorkspaceTimeZoneReader,
    // Reads the tables and figures in a PDF's pages; absent leaves every file's text as parsed.
    private readonly pageReadingStage?: DocumentPageReadingStagePort,
  ) {}

  async process(job: DocumentProcessingJobRecord): Promise<DocumentProcessingOutcome> {
    const runStartedAt = Date.now();
    return traceActiveSpan("document.processing.process", buildDocumentProcessingTraceAttributes(job), async () => {
      const markedProcessing = await traceActiveSpan("document.processing.claim", buildDocumentProcessingTraceAttributes(job, {
        stage: "claim",
      }), () => this.documentRepository.setStatusIfRevisionMatches({
        documentId: job.documentId,
        workspaceId: job.workspaceId,
        revision: job.documentRevision,
        status: "processing",
        failureReason: null,
      }));

      if (!markedProcessing) {
        const document = await this.documentRepository.findByIdAndWorkspaceId(job.documentId, job.workspaceId);
        return document ? "stale" : "deleted";
      }
      this.publishDocumentStatusChanged(job.workspaceId);

      const materializedContent = await traceActiveSpan(
        "document.processing.materialize",
        buildDocumentProcessingTraceAttributes(job, { stage: "materialize" }),
        () => this.documentSourceContentService.materialize(markedProcessing),
      );
      const settings = await this.ingestionSettingsService.getForWorkspace(job.workspaceId);
      const pageReading = await this.readPages(job, materializedContent, settings, runStartedAt);
      if (pageReading.kind === "continue") return "continue";
      const markdownContent = pageReading.kind === "merged" ? pageReading.markdownContent : materializedContent.markdownContent;
      const documentWithContent =
        materializedContent.sourceContent !== markedProcessing.sourceContent ||
        markdownContent !== markedProcessing.markdownContent ||
        !sameDocumentPageReadingReport(pageReading.report, markedProcessing.pageReading)
          ? await traceActiveSpan("document.processing.materialize.store", buildDocumentProcessingTraceAttributes(job, {
              stage: "materialize",
            }), () => this.documentRepository.updateDerivedContentForRevision({
              documentId: markedProcessing.id,
              workspaceId: job.workspaceId,
              revision: job.documentRevision,
              sourceContent: materializedContent.sourceContent,
              markdownContent,
              pageReading: pageReading.report,
            }))
          : markedProcessing;

      if (!documentWithContent) {
        const currentDocument = await this.documentRepository.findByIdAndWorkspaceId(job.documentId, job.workspaceId);
        return currentDocument ? "stale" : "deleted";
      }

      const documentSubject = deriveDocumentSubject({
        title: documentWithContent.title,
        content: normalizeMarkdown(documentWithContent.sourceContent),
      });
      // Canonical publication always belongs to the active profile. A pending
      // profile is populated only by generation-pinned embedding_profile jobs.
      const embeddingModel = settings.embeddingModel;
      const chunkingStrategy = this.chunkingStrategyRegistry.get(settings.chunkingStrategy);
      const chunkingStartedAt = Date.now();
      const chunks = await traceActiveSpan("document.processing.chunking", buildDocumentProcessingTraceAttributes(job, {
        stage: "chunking",
      }), () => chunkingStrategy.chunk({
        title: documentWithContent.title,
        content: documentWithContent.markdownContent,
        config: {
          fixedWindowChunkSize: settings.fixedWindowChunkSize,
          fixedWindowChunkOverlap: settings.fixedWindowChunkOverlap,
          structuredMinChunkSize: settings.structuredMinChunkSize,
          structuredMaxChunkSize: settings.structuredMaxChunkSize,
          embeddingUsageContext: {
            workspaceId: job.workspaceId,
            requestId: job.id,
            surface: "documents",
            attemptKey: `document:${job.documentId}:${job.documentRevision}:${job.id}`,
          },
        },
      }), (result) => buildDocumentProcessingTraceAttributes(job, {
        stage: "chunking",
        chunkCount: result.length,
      }));
      const chunkingDurationMs = Math.max(0, Date.now() - chunkingStartedAt);
      const source = await this.findDocumentSource(documentWithContent.sourceId ?? null, job.workspaceId);
      // Metadata extraction runs after this vectorize pass, as a lower-priority
      // enrich job, so the document is queryable as soon as its embeddings are
      // published. Whether that job will run decides what happens to the tags
      // extraction owns on this revision.
      const enrichmentEnabled = this.resolveEnrichmentEnabled(job, {
        sourceId: documentWithContent.sourceId ?? null,
        source,
        settings,
      });
      const revisionTags = prepareRevisionTags({
        metadata: documentWithContent.metadata ?? {},
        provenance: toEnrichmentProvenance(documentWithContent.enrichment),
        extractionEnabled: enrichmentEnabled,
      });
      // Source-level tags are a chunk-projection concern only: they are merged
      // into the chunk metadata below and never written back to
      // documents.metadata, so a source retag never rewrites its documents.
      // The attributes the document states at its top ride on every chunk, so
      // a chunk cut from deep in the text still names them.
      const attributeExtraction = extractLeadingDocumentAttributes(normalizeMarkdown(documentWithContent.markdownContent));
      const chunkMetadata = withDocumentAttributes(
        mergeDocumentMetadataForChunks(parseSourceDocumentMetadata(source?.config), revisionTags.projectedMetadata),
        attributeExtraction.attributes,
      );
      if (revisionTags.clearedDocument) {
        const updatedDocument = await this.documentRepository.updateMetadataForRevision({
          documentId: documentWithContent.id,
          workspaceId: job.workspaceId,
          revision: job.documentRevision,
          metadata: revisionTags.clearedDocument.metadata,
          enrichment: null,
        });
        if (!updatedDocument) {
          return "stale";
        }
      }
      // Figure blocks exist only in a text the page-reading merge wrote, read at the offsets the
      // chunkers cut, which is the text trimmed.
      const figureSpans = pageReading.kind === "merged" ? readFigureSpans(normalizeMarkdown(documentWithContent.markdownContent)) : [];
      const enrichedChunks = chunks.map((chunk) => {
        // A figure's reading can span several chunks: each names the pictures it covers, and
        // one cut from inside a figure opens with the figure's description.
        const content = withFigureOpening(chunk, figureSpans);
        // Every chunk stores the document's full set; its embedded text carries only a
        // share of the chunk's own length, so a short chunk still reads as itself.
        const metadataSearchText = renderMetadataSearchText(chunkMetadata, {
          documentAttributeChars: documentAttributeCharsForChunk(content),
        });
        return {
          ...chunk,
          content,
          metadata: withChunkFigureKeys(chunkMetadata, chunk, figureSpans),
          searchText: renderSearchText({
            title: documentWithContent.title,
            subjectLabel: documentSubject,
            sectionPath: deriveChunkSection(content),
            attributeText: metadataSearchText,
            content,
          }),
        };
      });
      const embeddingUsage = this.buildEmbeddingUsage(job, enrichedChunks);
      const embeddingStartedAt = Date.now();
      const embeddingResult = await traceActiveSpan("document.processing.embedding", buildDocumentProcessingTraceAttributes(job, {
        stage: "embedding",
        chunkCount: enrichedChunks.length,
      }), () => this.documentEmbeddings.embedDocumentChunks({
        workspaceId: job.workspaceId,
        texts: enrichedChunks.map((chunk) => chunk.searchText),
        sourceId: documentWithContent.sourceId ?? null,
        documentId: job.documentId,
        documentRevision: job.documentRevision,
        jobId: job.id,
        usageItems: embeddingUsage.chunks,
        usageContext: {
          workspaceId: job.workspaceId,
          requestId: job.id,
          surface: "documents",
          operation: "embedding",
          attemptKey: embeddingUsage.attemptKey,
        },
      }), (result) => buildDocumentProcessingTraceAttributes(job, {
        stage: "embedding",
        chunkCount: result.vectors.length,
      }));
      const embeddings: number[][] = embeddingResult.vectors.map((vector) => [...vector]);
      const embeddingSpace: EmbeddingSpaceRef = embeddingResult.space;
      const storageEmbeddingDurationMs = Math.max(0, Date.now() - embeddingStartedAt);
      this.logger?.info(
        {
          role: "worker",
          workspaceId: job.workspaceId,
          documentId: documentWithContent.id,
          revision: job.documentRevision,
          chunkingStrategy: settings.chunkingStrategy,
          embeddingModel,
          chunkCount: enrichedChunks.length,
          documentAttributeCount: attributeExtraction.attributes.length,
          // Bounded outcome, so openings mistaken for (or missed as) attribute blocks show up.
          documentAttributesExtracted: attributeExtraction.outcome,
          chunkingDurationMs,
          storageEmbeddingDurationMs,
        },
        "Document processing embeddings completed",
      );
      const persistedChunks: ChunkRecord[] = enrichedChunks.map((chunk, index) => ({
        id: randomUUID(),
        documentId: documentWithContent.id,
        workspaceId: job.workspaceId,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        searchText: chunk.searchText,
        embedding: embeddings[index] ?? [],
        embeddingModel,
        startOffset: chunk.startOffset,
        endOffset: chunk.endOffset,
        metadata: chunk.metadata ?? chunkMetadata,
        createdAt: new Date(),
      }));

      const published = await traceActiveSpan("document.processing.storage", buildDocumentProcessingTraceAttributes(job, {
        stage: "storage",
        chunkCount: persistedChunks.length,
      }), () => this.chunkRepository.publishForDocumentRevision({
        documentId: documentWithContent.id,
        workspaceId: job.workspaceId,
        revision: job.documentRevision,
        chunks: persistedChunks,
        embeddingSpace,
        canonicalVersion: String(job.documentRevision),
      }), (result) => buildDocumentProcessingTraceAttributes(job, {
        stage: "storage",
        outcome: result ? "published" : undefined,
        chunkCount: persistedChunks.length,
      }));

      if (!published) {
        const currentDocument = await this.documentRepository.findByIdAndWorkspaceId(job.documentId, job.workspaceId);
        return currentDocument ? "stale" : "deleted";
      }
      this.publishDocumentStatusChanged(job.workspaceId);

      // The document is now queryable. The enrich job, when extraction is
      // enabled, is enqueued last (see below).
      await traceActiveSpan("document.processing.audit", buildDocumentProcessingTraceAttributes(job, {
        stage: "audit",
        outcome: "completed",
      }), () => this.auditService.record({
        workspaceId: job.workspaceId,
        eventType: "document.process",
        eventStatus: "success",
        metadata: {
          documentId: documentWithContent.id,
          revision: job.documentRevision,
          enrichmentStatus: enrichmentEnabled ? "pending" : "skipped",
        },
      }));
      await this.ingestionSettingsService.promotePendingEmbeddingModelIfReady?.(job.workspaceId);

      // Enqueue the follow-up enrich job as the final step. Nothing may run after
      // it: if a later statement threw, the vectorize job would retry, re-run
      // process(), and hit the (document_id, revision, kind) unique constraint on
      // a second enqueue — failing an already-ready document. Keeping it last
      // makes the vectorize path idempotent across retries.
      if (enrichmentEnabled) {
        await this.scheduleEnrichJob(job);
      }

      return "completed";
    }, (outcome) => buildDocumentProcessingTraceAttributes(job, {
      stage: "complete",
      outcome,
    }));
  }

  private buildEmbeddingUsage(
    job: DocumentProcessingJobRecord,
    enrichedChunks: Array<{ chunkIndex: number; searchText: string }>,
  ): {
    attemptKey: string;
    chunks: Array<{ chunkIndex: number; contentBytes: number; estimatedTokens: number }>;
  } {
    const chunkDetails = enrichedChunks.map((chunk) => {
      const contentBytes = Buffer.byteLength(chunk.searchText, "utf8");
      return {
        chunkIndex: chunk.chunkIndex,
        contentBytes,
        estimatedTokens: estimateTokensFromBytes(contentBytes),
      };
    });
    const chunkIdentity = createHash("sha256")
      .update(chunkDetails.map((chunk) => `${chunk.chunkIndex}:${chunk.contentBytes}`).join("|"))
      .digest("hex")
      .slice(0, 16);

    return {
      attemptKey: `document:${job.documentId}:${job.documentRevision}:${job.id}:chunks:${chunkIdentity}`,
      chunks: chunkDetails,
    };
  }

  /**
   * The enrich path: runs metadata extraction (LLM) for an already-published
   * document revision and patches document + chunk metadata in place. It never
   * re-embeds and never flips the document status — the document is already
   * queryable, so enrichment is strictly additive and failure-tolerant.
   */
  async processEnrichment(job: DocumentProcessingJobRecord): Promise<DocumentProcessingOutcome> {
    return traceActiveSpan(
      "document.processing.enrich",
      buildDocumentProcessingTraceAttributes(job),
      async () => {
        const document = await this.documentRepository.findByIdAndWorkspaceId(job.documentId, job.workspaceId);
        if (!document) {
          return "deleted";
        }
        // A newer vectorization would have enqueued its own enrich job; skip a
        // superseded one instead of clobbering current metadata.
        if (document.revision !== job.documentRevision || document.status !== "ready") {
          return "stale";
        }
        if (!this.documentEnrichmentStage) {
          return "completed";
        }

        const publishedChunks = await this.chunkRepository.listForDocumentRevision({
          documentId: job.documentId,
          workspaceId: job.workspaceId,
        });

        const startedAt = Date.now();
        // "Tomorrow" in a document means the calendar of the people the workspace serves, so the
        // anchor is the creation date as it reads in the workspace's zone, not in UTC.
        const anchorZone = resolveReferenceTimeZone({
          workspaceTimeZone: await this.workspaceTimeZones?.readWorkspaceTimeZone(job.workspaceId),
        });
        const anchorDate = formatIsoDate(document.createdAt, anchorZone.timeZone);
        // Resolved at execution time, never carried on the job payload, so every
        // job that runs after a catalog edit sees the new catalog.
        const catalog = await this.documentTypeCatalogReader?.listEnabledTypes(job.workspaceId);
        const previousProvenance = toEnrichmentProvenance(document.enrichment);
        const source = await this.findDocumentSource(document.sourceId ?? null, job.workspaceId);
        const result = await traceActiveSpan(
          "document.processing.enrichment",
          buildDocumentProcessingTraceAttributes(job, { stage: "enrichment", enrichmentTimeZoneSource: anchorZone.source }),
          () => this.documentEnrichmentStage!.enrich({
            document: {
              id: document.id,
              workspaceId: job.workspaceId,
              revision: job.documentRevision,
              title: document.title,
              markdownContent: document.markdownContent,
              // Raw metadata: the enrichment domain owns which tags it may
              // clear, and a failed run must leave every tag standing.
              metadata: document.metadata ?? {},
              createdAt: document.createdAt,
            },
            chunks: publishedChunks,
            anchor: {
              source: "document_created_at",
              date: anchorDate,
              timeZone: anchorZone.timeZone,
            },
            catalog,
            previousProvenance,
            source: source
              ? { kind: source.kind, documentMetadata: parseSourceDocumentMetadata(source.config) }
              : null,
            refreshReply: job.options?.refreshDocumentEnrichment === true,
          }),
          (enrichment) => buildDocumentProcessingTraceAttributes(job, {
            stage: "enrichment",
            ...enrichmentTraceInput(enrichment),
          }),
        );

        const updatedDocument = await this.documentRepository.updateMetadataForRevision({
          documentId: document.id,
          workspaceId: job.workspaceId,
          revision: job.documentRevision,
          metadata: result.documentMetadata,
          enrichment: result.provenance as unknown as Record<string, unknown>,
        });
        if (!updatedDocument) {
          return "stale";
        }
        this.publishDocumentStatusChanged(job.workspaceId);

        // Patch only chunks whose metadata the stage changed. Updating
        // chunks.metadata recomputes the stored date columns.
        const patches: ChunkMetadataRevisionPatch[] = result.chunks.map((chunk) => ({
          chunkIndex: chunk.chunkIndex,
          metadata: chunk.metadata ?? {},
        }));
        const chunkPatchApplied = await this.chunkRepository.updateMetadataForDocumentRevision({
          documentId: document.id,
          workspaceId: job.workspaceId,
          revision: job.documentRevision,
          patches,
        });
        if (!chunkPatchApplied) {
          return "stale";
        }

        const { status, ...outcome } = enrichmentRunOutcome(result);
        const quiet = QUIET_ENRICHMENT_OUTCOMES.has(result.outcome);
        this.logger?.[quiet ? "info" : "warn"](
          {
            role: "worker",
            workspaceId: job.workspaceId,
            documentId: document.id,
            revision: job.documentRevision,
            enrichmentStatus: status,
            ...outcome,
            enrichmentDurationMs: Math.max(0, Date.now() - startedAt),
          },
          "Document enrichment completed",
        );
        await this.auditService.record({
          workspaceId: job.workspaceId,
          eventType: "document.enrichment",
          eventStatus: status === "applied" ? "success" : "failure",
          metadata: {
            documentId: document.id,
            revision: job.documentRevision,
            status,
            ...outcome,
          },
        });
        await this.telemetry?.emit({
          eventType: "document.worker.enrichment_completed",
          severity: quiet ? "info" : "warn",
          correlation: { workspaceId: job.workspaceId, documentId: document.id, jobId: job.id },
          metrics: { modelAttemptCount: result.modelAttemptCount },
          tags: { outcome: result.outcome },
        });

        return "completed";
      },
      (outcome) => buildDocumentProcessingTraceAttributes(job, {
        stage: "complete",
        outcome,
      }),
    );
  }

  /** The page-reading stage between parsing and chunking, traced; without one, the parsed text stands. */
  private readPages(
    job: DocumentProcessingJobRecord,
    content: MaterializedDocumentContent,
    settings: IngestionSettingsRecord,
    runStartedAt: number,
  ) {
    const stage = this.pageReadingStage;
    if (!stage) return Promise.resolve({ kind: "unchanged" as const, report: null });
    return traceActiveSpan("document.processing.page_reading", buildDocumentProcessingTraceAttributes(job, {
      stage: "page_reading",
    }), () => stage.run({
      job,
      file: content.file ?? null,
      textLayer: content.sourceContent,
      enabled: settings.pdfPageReadingEnabled ?? true,
      runStartedAt,
    }), (result) => ({ "document.page_reading.result": result.kind }));
  }

  // Fetches the document's source row once per job. Its document tags and its
  // enrichment override both read from it.
  private async findDocumentSource(
    sourceId: string | null,
    workspaceId: string,
  ): Promise<{ kind: string; config: Record<string, unknown> } | null> {
    if (!sourceId || !this.documentSourceRepository) {
      return null;
    }
    return this.documentSourceRepository.findByIdAndWorkspaceId(sourceId, workspaceId);
  }

  private publishDocumentStatusChanged(workspaceId: string): void {
    this.workspaceInvalidationPublisher.enqueue(workspaceId, ["document.status_changed"]);
  }

  private resolveEnrichmentEnabled(
    job: DocumentProcessingJobRecord,
    input: {
      sourceId: string | null;
      source: { config: Record<string, unknown> } | null;
      settings: IngestionSettingsRecord;
    },
  ): boolean {
    if (!this.documentEnrichmentStage) {
      return false;
    }
    // Manually added documents have no document_sources row, so the workspace
    // setting for them fills the same source-override slot in the enablement rule.
    const sourceOverride = input.sourceId
      ? input.source?.config.documentEnrichmentOverride
      : input.settings.manualDocumentEnrichmentOverride;
    const enablement = resolveDocumentEnrichmentEnablement({
      workspaceDefaultEnabled: input.settings.documentEnrichmentEnabled ?? false,
      sourceOverride: parseDocumentSourceEnrichmentOverride(sourceOverride),
      jobOverride: parseDocumentEnrichmentOverride(job.options?.documentEnrichmentOverride),
    });
    return enablement.enabled;
  }

  private async scheduleEnrichJob(job: DocumentProcessingJobRecord): Promise<"pending" | "skipped"> {
    if (!this.jobRepository) {
      return "skipped";
    }
    const enrichJob = await this.jobRepository.ensureFollowUpJob({
      kind: "enrich",
      documentId: job.documentId,
      workspaceId: job.workspaceId,
      documentRevision: job.documentRevision,
      options: job.options ?? null,
    });
    // Dispatch so task-server (Cloud Tasks) deployments, which do not run the
    // continuous DB poll loop, run enrichment right after vectorization instead
    // of waiting for periodic recovery. Dispatch failure is non-fatal: the poll
    // loop / recovery backstop still picks the row up, and it must never fail the
    // already-completed vectorize job.
    try {
      await this.jobDispatcher.dispatch({
        jobId: enrichJob.id,
        documentId: enrichJob.documentId,
        workspaceId: enrichJob.workspaceId,
        revision: enrichJob.documentRevision,
      });
    } catch (error) {
      await this.auditService.record({
        workspaceId: job.workspaceId,
        eventType: "document.dispatch",
        eventStatus: "failure",
        metadata: {
          documentId: job.documentId,
          revision: job.documentRevision,
          jobKind: "enrich",
          reason: error instanceof Error ? error.message : "Failed to dispatch enrich job",
        },
      });
    }
    this.logger?.info(
      {
        role: "worker",
        workspaceId: job.workspaceId,
        documentId: job.documentId,
        revision: job.documentRevision,
        jobKind: "enrich",
      },
      "Scheduled document enrichment job",
    );
    return "pending";
  }
}

const estimateTokensFromBytes = (bytes: number): number => Math.max(1, Math.ceil(bytes / 4));
