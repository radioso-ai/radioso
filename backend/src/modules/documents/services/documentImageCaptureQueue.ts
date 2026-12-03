import type {
  DocumentProcessingJobRecord,
  DocumentProcessingJobRepositoryPort,
} from "../../../db/repositories/documentProcessingJobRepository.js";
import { errorSummaryOf } from "../../../shared/errors/errorReportShape.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type {
  DocumentImageCandidateWriter,
  DocumentImageCaptureStore,
  PlacedDocumentImage,
  UploadsAwaitingCapture,
} from "../contracts/documentImages.js";
import type { DocumentJobDispatcherPort } from "./documentJobDispatcher.js";
import { uploadedImageSource, type UploadedDocumentFile } from "./uploadedFileImages.js";

interface QueueDependencies {
  images: DocumentImageCandidateWriter & Pick<DocumentImageCaptureStore, "hasImages" | "resetSkipped">;
  jobs: Pick<DocumentProcessingJobRepositoryPort, "ensureFollowUpJob">;
  dispatcher: DocumentJobDispatcherPort;
  /** Absent, only documents whose images are already recorded are captured. Reads no content. */
  documents?: {
    listSummariesByIdsAndWorkspaceId(
      workspaceId: string,
      documentIds: string[],
    ): Promise<Array<Pick<UploadedDocumentFile, "sourceKind" | "sourceFilename" | "sourceMimeType">>>;
  };
  /** Absent, the queue-gap repair queues no upload's capture again. */
  uploads?: UploadsAwaitingCapture;
  logger?: Pick<AppLogger, "warn" | "info">;
}

/** Uploads one repair sweep queues capture for again: a sweep runs whenever the queue is empty, so a backlog drains over a few. */
const REQUEUED_UPLOADS_PER_SWEEP = 20;

/** What ingestion hands over: the images a document's content names, placed in its stored text. */
export interface DocumentImageCandidatesPort {
  /**
   * Records them for the document. `published` is true when the revision they belong to already
   * has its chunks (a page whose text did not change), so capture is queued at once rather than
   * after the next vectorize job. Never throws: a document never fails over its images.
   */
  recordCandidates(input: {
    workspaceId: string;
    documentId: string;
    revision: number;
    published: boolean;
    images: readonly PlacedDocumentImage[];
  }): Promise<void>;
}

/**
 * Decides when a document's images are captured: after a revision's chunks are published, when
 * the document names any image or is an upload whose type carries pictures (the job reads those
 * from the file), and straight away when an unchanged page names new ones. Capture is the worker's
 * `images` job, a follow-up of the revision like enrichment; a finished one is queued again rather
 * than duplicated. An upload's pictures are judged once per revision, so each new revision gives the
 * ones capture skipped a fresh chance; a page's skipped pictures stay skipped.
 */
export class DocumentImageCaptureQueue implements DocumentImageCandidatesPort {
  constructor(private readonly deps: QueueDependencies) {}

  async recordCandidates(input: {
    workspaceId: string;
    documentId: string;
    revision: number;
    published: boolean;
    images: readonly PlacedDocumentImage[];
  }): Promise<void> {
    try {
      const { captureNeeded } = await this.deps.images.recordCandidates(input);
      if (input.published && captureNeeded) {
        await this.queueCapture({ documentId: input.documentId, workspaceId: input.workspaceId, documentRevision: input.revision });
      }
    } catch (error) {
      this.deps.logger?.warn(
        { error: errorSummaryOf(error), workspaceId: input.workspaceId, documentId: input.documentId },
        "Document images could not be recorded; the document goes on without them",
      );
    }
  }

  /** Never throws: the vectorize job that published the revision has already completed. */
  async afterRevisionPublished(job: Pick<DocumentProcessingJobRecord, "documentId" | "workspaceId" | "documentRevision">): Promise<void> {
    try {
      const upload = await this.carriesPictures(job);
      if (upload) await this.deps.images.resetSkipped({ workspaceId: job.workspaceId, documentId: job.documentId });
      if (upload || await this.deps.images.hasImages(job.documentId)) {
        await this.queueCapture(job);
      }
    } catch (error) {
      this.deps.logger?.warn(
        { error: errorSummaryOf(error), workspaceId: job.workspaceId, documentId: job.documentId },
        "Document image capture could not be queued; the next sync queues it again",
      );
    }
  }

  /**
   * Queues capture again for uploads that still carry pictures capture would fetch and no job to
   * fetch them, such as a file captured under an earlier, lower limit. Part of the worker's
   * queue-gap repair; returns how many it queued, and never throws.
   */
  async requeueAwaitingUploads(): Promise<number> {
    const requeued: string[] = [];
    try {
      const uploads = await this.deps.uploads?.listUploadsAwaitingCapture({ limit: REQUEUED_UPLOADS_PER_SWEEP }) ?? [];
      for (const upload of uploads) {
        await this.queueCapture(upload);
        requeued.push(upload.documentId);
      }
    } catch (error) {
      this.deps.logger?.warn(
        { error: errorSummaryOf(error), requeuedCount: requeued.length },
        "Uploads with pictures still to capture could not all be queued again; the next repair sweep tries again",
      );
    }
    if (requeued.length > 0) {
      this.deps.logger?.info(
        { requeuedDocumentIds: requeued, requeuedCount: requeued.length },
        "Picture capture was queued again for uploads with pictures still to capture and no job to capture them",
      );
    }
    return requeued.length;
  }

  private async carriesPictures(job: Pick<DocumentProcessingJobRecord, "documentId" | "workspaceId">): Promise<boolean> {
    const [document] = await this.deps.documents?.listSummariesByIdsAndWorkspaceId(job.workspaceId, [job.documentId]) ?? [];
    return document ? uploadedImageSource(document) !== null : false;
  }

  private async queueCapture(revision: Pick<DocumentProcessingJobRecord, "documentId" | "workspaceId" | "documentRevision">): Promise<void> {
    const job = await this.deps.jobs.ensureFollowUpJob({
      kind: "images",
      documentId: revision.documentId,
      workspaceId: revision.workspaceId,
      documentRevision: revision.documentRevision,
      requeueFinished: true,
    });
    if (job.status !== "queued") return;
    // Task-server deployments run no poll loop, so the job is dispatched; the recovery sweep is the backstop.
    await this.deps.dispatcher.dispatch({
      jobId: job.id,
      documentId: job.documentId,
      workspaceId: job.workspaceId,
      revision: job.documentRevision,
    });
  }
}
