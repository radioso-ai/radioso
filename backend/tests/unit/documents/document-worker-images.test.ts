import { createNoopWorkspaceInvalidationPublisher } from "@radioso/workspace-invalidation-contract";
import { describe, expect, it, vi } from "vitest";

import {
  DocumentProcessingWorker,
  type DocumentImageCaptureStage,
} from "../../../src/modules/documents/services/documentProcessingWorker.js";
import type { DocumentProcessingService } from "../../../src/modules/documents/services/documentProcessingService.js";
import { createLogger } from "../../../src/shared/observability/logger.js";
import {
  createAuditService,
  InMemoryDocumentProcessingJobRepository,
  InMemoryDocumentRepository,
} from "../../support/fakes.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

const setup = async (kind: "vectorize" | "enrich" | "images", processOutcome: "completed" | Error = "completed") => {
  const documentRepository = new InMemoryDocumentRepository();
  const jobRepository = new InMemoryDocumentProcessingJobRepository(documentRepository);
  documentRepository.setJobRepository(jobRepository);
  const document = await documentRepository.create({
    status: "queued",
    workspaceId: WORKSPACE_ID,
    title: "Alpine Flowers",
    sourceContent: "Text",
    markdownContent: "Text",
    sourceKind: "inline_text",
    sourceFilename: null,
    sourceMimeType: "text/plain",
    sourceStorageBucket: null,
    sourceStorageObject: null,
    sourceStorageGeneration: null,
    sourceSizeBytes: null,
  });
  const job = kind === "vectorize"
    ? await jobRepository.enqueue({ documentId: document.id, workspaceId: WORKSPACE_ID, documentRevision: document.revision })
    : await jobRepository.ensureFollowUpJob({ kind, documentId: document.id, workspaceId: WORKSPACE_ID, documentRevision: document.revision });
  const run = () => processOutcome instanceof Error ? Promise.reject(processOutcome) : Promise.resolve(processOutcome);
  const processingService = { process: vi.fn(run), processEnrichment: vi.fn(run) } as unknown as DocumentProcessingService;
  const dispatcher = { dispatch: vi.fn().mockResolvedValue(undefined), dispatchMany: vi.fn().mockResolvedValue(undefined) };
  const imageCapture: DocumentImageCaptureStage = {
    capture: vi.fn(run),
    afterRevisionPublished: vi.fn().mockResolvedValue(undefined),
    sweepReleased: vi.fn().mockResolvedValue(undefined),
    requeueAwaitingUploads: vi.fn().mockResolvedValue(0),
    settleAfterFailure: vi.fn().mockResolvedValue(undefined),
  };
  const worker = new DocumentProcessingWorker(
    documentRepository,
    jobRepository,
    processingService,
    createAuditService(),
    createLogger("silent"),
    1_000,
    dispatcher,
    300_000,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    createNoopWorkspaceInvalidationPublisher(),
    imageCapture,
  );
  return { worker, job, document, jobRepository, imageCapture, processingService, dispatcher };
};

describe("the document worker's image stage", () => {
  it("runs an images job through capture and completes it", async () => {
    const { worker, job, jobRepository, imageCapture, processingService } = await setup("images");

    await worker.runJobById(job.id);

    expect(imageCapture.capture).toHaveBeenCalledWith(expect.objectContaining({ id: job.id, kind: "images" }), { lastAttempt: false });
    expect(processingService.process).not.toHaveBeenCalled();
    expect(jobRepository.items.get(job.id)?.status).toBe("completed");
  });

  it("puts an images job whose capture asks for another attempt back in the queue after the retry delay, telling capture its last attempt", async () => {
    const { worker, job, jobRepository, imageCapture, dispatcher } = await setup("images");
    vi.mocked(imageCapture.capture).mockImplementation(async (_job, { lastAttempt }) => (lastAttempt ? "completed" : "retry"));
    const startedAt = Date.now();

    await worker.runJobById(job.id);

    const retried = jobRepository.items.get(job.id);
    expect(retried).toMatchObject({ status: "queued", attemptCount: 1 });
    expect(retried?.availableAt.getTime()).toBeGreaterThanOrEqual(startedAt + 1_000);
    expect(dispatcher.dispatch).toHaveBeenCalledWith(expect.objectContaining({ jobId: job.id, scheduleAt: retried?.availableAt }));

    await worker.runJobById(job.id, new Date(Date.now() + 60_000));
    await worker.runJobById(job.id, new Date(Date.now() + 120_000));

    expect(vi.mocked(imageCapture.capture).mock.calls.map(([, attempt]) => attempt)).toEqual([
      { lastAttempt: false }, { lastAttempt: false }, { lastAttempt: true },
    ]);
    expect(jobRepository.items.get(job.id)?.status).toBe("completed");
  });

  it("puts an images job whose capture continues back in the queue at once, giving back the attempt it used", async () => {
    const { worker, job, jobRepository, imageCapture, dispatcher } = await setup("images");
    vi.mocked(imageCapture.capture).mockResolvedValueOnce("continue").mockResolvedValueOnce("continue").mockResolvedValueOnce("completed");

    await worker.runJobById(job.id);

    expect(jobRepository.items.get(job.id)).toMatchObject({ status: "queued", attemptCount: 0 });
    expect(dispatcher.dispatch).toHaveBeenCalledWith(expect.objectContaining({ jobId: job.id }));
    expect(dispatcher.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ scheduleAt: expect.anything() }));

    await worker.runJobById(job.id);
    await worker.runJobById(job.id);

    expect(vi.mocked(imageCapture.capture).mock.calls.map(([, attempt]) => attempt)).toEqual([
      { lastAttempt: false }, { lastAttempt: false }, { lastAttempt: false },
    ]);
    expect(jobRepository.items.get(job.id)).toMatchObject({ status: "completed", attemptCount: 1 });
  });

  it("leaves an images job alone when its capture asks for another attempt after the run lost its claim", async () => {
    const { worker, job, jobRepository, imageCapture, dispatcher } = await setup("images");
    vi.mocked(imageCapture.capture).mockImplementation(async (claimed) => {
      // Another run claimed the job while this one worked.
      jobRepository.items.set(claimed.id, { ...claimed, attemptCount: claimed.attemptCount + 1 });
      return "retry";
    });

    await worker.runJobById(job.id);

    expect(jobRepository.items.get(job.id)).toMatchObject({ status: "processing", attemptCount: 2 });
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
  });

  it("settles an images job's pictures when its claim expires on the last attempt and a push-worker recovery finds it", async () => {
    const { worker, job, jobRepository, imageCapture } = await setup("images");
    const stuck = jobRepository.items.get(job.id)!;
    Object.assign(stuck, { status: "processing", attemptCount: 3, claimedAt: new Date(Date.now() - 3_600_000) });

    await expect(worker.runJobById(job.id)).resolves.toBe("noop");

    expect(jobRepository.items.get(job.id)).toMatchObject({ status: "failed", lastError: "claim_expired_attempts_exhausted" });
    expect(imageCapture.settleAfterFailure).toHaveBeenCalledTimes(1);
    expect(imageCapture.settleAfterFailure).toHaveBeenCalledWith(expect.objectContaining({ id: job.id, kind: "images" }));
  });

  it("settles an images job's pictures when the stale-claim sweep finds its claim expired on the last attempt", async () => {
    const { worker, job, jobRepository, imageCapture } = await setup("images");
    Object.assign(jobRepository.items.get(job.id)!, { status: "processing", attemptCount: 3, claimedAt: new Date(Date.now() - 3_600_000) });

    await worker.runOnce(new Date());

    expect(jobRepository.items.get(job.id)).toMatchObject({ status: "failed", lastError: "claim_expired_attempts_exhausted" });
    expect(imageCapture.settleAfterFailure).toHaveBeenCalledWith(expect.objectContaining({ id: job.id, kind: "images" }));
  });

  it("settles an images job's pictures when its capture throws on the last attempt, and not while attempts remain", async () => {
    const { worker, job, jobRepository, imageCapture } = await setup("images", new Error("storage unavailable"));

    await worker.runJobById(job.id);
    expect(imageCapture.settleAfterFailure).not.toHaveBeenCalled();
    expect(jobRepository.items.get(job.id)?.status).toBe("queued");

    Object.assign(jobRepository.items.get(job.id)!, { attemptCount: 2, availableAt: new Date(0) });
    await worker.runJobById(job.id);

    expect(jobRepository.items.get(job.id)?.status).toBe("failed");
    expect(imageCapture.settleAfterFailure).toHaveBeenCalledTimes(1);
  });

  it("settles no pictures when a job of another kind fails", async () => {
    const { worker, job, jobRepository, imageCapture } = await setup("enrich", new Error("provider unavailable"));
    Object.assign(jobRepository.items.get(job.id)!, { attemptCount: 2 });

    await worker.runJobById(job.id);

    expect(jobRepository.items.get(job.id)?.status).toBe("failed");
    expect(imageCapture.settleAfterFailure).not.toHaveBeenCalled();
  });

  it("queues capture once a vectorize job has published the revision, and only then", async () => {
    const vectorize = await setup("vectorize");
    const enrich = await setup("enrich");

    await vectorize.worker.runJobById(vectorize.job.id);
    await enrich.worker.runJobById(enrich.job.id);

    expect(vectorize.imageCapture.afterRevisionPublished).toHaveBeenCalledWith(expect.objectContaining({ id: vectorize.job.id }));
    expect(enrich.imageCapture.afterRevisionPublished).not.toHaveBeenCalled();
  });

  it("does not queue capture when the vectorize job fails", async () => {
    const { worker, job, imageCapture } = await setup("vectorize", new Error("provider unavailable"));

    await worker.runJobById(job.id);

    expect(imageCapture.afterRevisionPublished).not.toHaveBeenCalled();
  });

  it("sweeps released images on its tick, with or without a job to claim, at most once a minute", async () => {
    const { worker, jobRepository, imageCapture } = await setup("enrich");
    for (const job of jobRepository.items.values()) job.status = "completed";
    const start = new Date("2026-11-13T10:00:00.000Z");

    await worker.runOnce(start);
    await worker.runOnce(new Date(start.getTime() + 30_000));
    await worker.runOnce(new Date(start.getTime() + 61_000));

    expect(imageCapture.sweepReleased).toHaveBeenCalledTimes(2);
  });

  it("queues capture again for uploads at start, then at most once every ten minutes on its tick, and claims the job it queued", async () => {
    const { worker, job, document, jobRepository, imageCapture } = await setup("images");
    document.status = "ready";
    job.status = "completed";

    await worker.start();
    await worker.stop();
    expect(imageCapture.requeueAwaitingUploads).toHaveBeenCalledTimes(1);

    const start = Date.now();
    vi.mocked(imageCapture.requeueAwaitingUploads).mockImplementationOnce(async () => {
      job.status = "queued";
      return 1;
    });
    await expect(worker.runOnce(new Date(start + 60_000))).resolves.toBe(false);
    await expect(worker.runOnce(new Date(start + 5 * 60_000))).resolves.toBe(false);
    expect(imageCapture.requeueAwaitingUploads).toHaveBeenCalledTimes(1);

    await expect(worker.runOnce(new Date(start + 11 * 60_000))).resolves.toBe(true);
    expect(imageCapture.requeueAwaitingUploads).toHaveBeenCalledTimes(2);
    expect(imageCapture.capture).toHaveBeenCalledWith(expect.objectContaining({ id: job.id }), { lastAttempt: false });
    expect(jobRepository.items.get(job.id)?.status).toBe("completed");
  });
});
