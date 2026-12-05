#!/usr/bin/env node
// One phase of `measurePageReadingMemory.ts`, run by plain `node` against the compiled backend
// (`dist/`), as the deployed worker runs: a TypeScript loader in this process would add its own
// memory to every module the phase loads. Prints one line of JSON with the phase's peaks.
//
//   node --expose-gc scripts/pageReadingMemoryPhase.mjs --phase page-reading --file manual.pdf

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** How long the stand-in reader holds each page's images, as a model call would, so pages in flight overlap as they do in production. */
const READ_HOLD_MS = 3_000;
const SAMPLE_INTERVAL_MS = 5;
const MIB = 1024 * 1024;
const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const DOCUMENT_ID = "22222222-2222-4222-8222-222222222222";

const mib = (bytes) => Math.round((bytes / MIB) * 10) / 10;

/** Samples memory until stopped; the resident peak also takes the operating system's own high-water mark. */
const sampleMemory = () => {
  const peak = { rss: 0, external: 0, arrayBuffers: 0, heapUsed: 0 };
  const sample = () => {
    const usage = process.memoryUsage();
    peak.rss = Math.max(peak.rss, usage.rss);
    peak.external = Math.max(peak.external, usage.external);
    peak.arrayBuffers = Math.max(peak.arrayBuffers, usage.arrayBuffers);
    peak.heapUsed = Math.max(peak.heapUsed, usage.heapUsed);
  };
  const timer = setInterval(sample, SAMPLE_INTERVAL_MS);
  return () => {
    clearInterval(timer);
    sample();
    peak.rss = Math.max(peak.rss, process.resourceUsage().maxRSS * 1024);
    return peak;
  };
};

const settleHeap = async () => {
  for (let round = 0; round < 3; round += 1) {
    globalThis.gc?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

/**
 * What a model call holds while it waits for the answer, as the page reader and the provider SDK
 * build it: each image as base64, the request's JSON naming them as data URLs, and that JSON as the
 * bytes sent.
 */
const requestBody = (request) => {
  const images = [request.pageImage, ...(request.pictures ?? []).map((picture) => picture.image)]
    .map((image) => ({ mediaType: image.mediaType, base64: image.data.toString("base64") }));
  const json = JSON.stringify({
    messages: [{
      role: "user",
      content: [
        { type: "text", text: request.textLayer },
        ...images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } })),
      ],
    }],
  });
  return { images, json, bytes: Buffer.from(json) };
};

/** Reads every selected page with a stand-in reader that records what it was sent and holds its request as long as a model call would. */
const readPages = async (buffer, record) => {
  const { parseDocument } = await import("@radioso/document-parser");
  const { DocumentPageReadingStage } = await import("../dist/src/modules/documents/services/documentPageReadingStage.js");
  const textLayer = (await parseDocument({ buffer, filename: "manual.pdf", mimeType: "application/pdf" })).text;
  const stage = new DocumentPageReadingStage({
    reader: {
      profileFor: async () => "stand-in:no-model",
      read: async (request) => {
        for (const image of [request.pageImage, ...(request.pictures ?? []).map((picture) => picture.image)]) {
          record(image.mediaType, image.data);
        }
        const body = requestBody(request);
        // The timer holds the request until it fires, as the SDK holds it until the answer comes.
        await new Promise((resolve) => setTimeout(() => resolve(body), READ_HOLD_MS));
        return [];
      },
    },
    store: { listForDocument: async () => [], save: async () => undefined },
    // Room enough that one vCPU shared with the sampler never runs out of time; the rest is the worker's own budget.
    budget: { layoutMs: 120_000, readingMs: 600_000, mergeByMs: 600_000 },
  });
  const result = await stage.run({
    job: { id: "job-1", workspaceId: WORKSPACE_ID, documentId: DOCUMENT_ID, documentRevision: 1 },
    file: { buffer, fileType: "pdf" },
    textLayer,
    enabled: true,
  });
  if (result.kind === "continue" || !result.report || result.report.pagesRead === 0) {
    throw new Error(`Page reading did not read the manual: ${JSON.stringify(result)}`);
  }
};

/** A document's image rows, in memory, as far as capture uses them. */
const inMemoryRows = () => {
  let rows = [];
  const find = (id) => rows.find((row) => row.id === id);
  return {
    recordCandidates: async ({ images }) => {
      const kept = new Map(rows.map((row) => [row.sourceUrl, row]));
      rows = images.map((image, index) => ({
        ...(kept.get(image.sourceUrl) ?? { id: `image-${index}`, status: "pending", chunkId: null, sourceEtag: null, sha256: null, renditions: [] }),
        role: image.role,
        position: image.position,
        textOffset: image.textOffset,
        sourceUrl: image.sourceUrl,
      }));
      return { captureNeeded: true };
    },
    hasImages: async () => rows.length > 0,
    listForCapture: async () => rows.map((row) => ({ ...row })),
    markStored: async ({ id, renditions, sha256 }) => {
      Object.assign(find(id), { status: "stored", renditions, sha256 });
      return true;
    },
    reanchor: async () => undefined,
    markSkipped: async (id) => {
      Object.assign(find(id), { status: "skipped", renditions: [] });
      return [];
    },
    resetToPending: async (id) => {
      Object.assign(find(id), { status: "pending", renditions: [] });
      return [];
    },
    skipPending: async () => undefined,
    resetSkipped: async () => undefined,
    listReleased: async () => [],
    touchReleased: async () => undefined,
    deleteReleased: async () => undefined,
  };
};

/** Captures the manual's pictures through the real read and codec, run after run until none is pending. */
const capturePictures = async (buffer, record) => {
  const { parseDocument } = await import("@radioso/document-parser");
  const { DocumentImageCaptureService } = await import("../dist/src/modules/documents/services/documentImageCaptureService.js");
  const { UploadedFileImages } = await import("../dist/src/modules/documents/services/uploadedFileImages.js");
  const { encodeDocumentImage } = await import("../dist/src/modules/documents/infra/documentImageCodec.js");
  const text = (await parseDocument({ buffer, filename: "manual.pdf", mimeType: "application/pdf" })).text;
  const rows = inMemoryRows();
  const document = {
    revision: 1,
    sourceKind: "uploaded_file",
    sourceFilename: "manual.pdf",
    sourceMimeType: "application/pdf",
    sourceStorageBucket: "bucket",
    sourceStorageObject: "manual.pdf",
    markdownContent: text,
  };
  // Copies are digested and dropped: the bucket is not this process's memory.
  const storage = {
    read: async () => buffer,
    upload: async (input) => {
      record(input.documentId, input.buffer);
      return { bucket: "bucket", objectPath: input.documentId, generation: null, sizeBytes: input.buffer.length };
    },
    delete: async () => undefined,
  };
  const service = new DocumentImageCaptureService({
    images: rows,
    documents: { findByIdAndWorkspaceId: async () => document },
    chunks: { listSummariesForDocument: async () => [] },
    storage,
    fetchImage: async () => ({ kind: "failed", reason: "unreachable" }),
    encodeImage: encodeDocumentImage,
    uploadedFiles: new UploadedFileImages({ storage, images: rows }),
  });
  const job = { id: "job-1", documentId: DOCUMENT_ID, workspaceId: WORKSPACE_ID, documentRevision: 1, kind: "images", attemptCount: 1 };
  for (let run = 1; run <= 10; run += 1) {
    const outcome = await service.capture(job, { lastAttempt: false });
    if (outcome === "completed") return run;
    if (outcome !== "continue") throw new Error(`Picture capture ended run ${run} with ${outcome}`);
  }
  throw new Error("Picture capture did not finish in ten runs");
};

const PHASES = { "page-reading": readPages, "picture-capture": capturePictures };

const argument = (name) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};

const phase = argument("--phase");
const file = argument("--file");
const run = PHASES[phase];
if (!run || !file) throw new Error(`Usage: --phase ${Object.keys(PHASES).join("|")} --file <pdf>`);

if (process.argv.includes("--as-worker")) {
  // The worker's own code and the data its modules hold, loaded as the worker server loads them (nothing is started),
  // so the baseline is the deployed worker's and the peak is what its memory limit is measured against.
  await import("../dist/src/app/http/openapi/zodOpenApiExtension.js");
  await import("../dist/src/runtime/loadApplicationModules.js");
  await import("../dist/src/runtime/startWorkerTaskRuntime.js");
}
const buffer = readFileSync(file);
// Pages are read concurrently, so what the phase produced is digested in a fixed order, not as it came.
const outputs = [];
const record = (label, bytes) => outputs.push(`${label}:${createHash("sha256").update(bytes).digest("hex")}`);
// Loaded before the baseline, so the idle footprint includes the code the phase runs.
await import("@radioso/document-parser");
await import("sharp");
await settleHeap();
const idle = process.memoryUsage().rss;
const startedAt = Date.now();
const stop = sampleMemory();
await run(buffer, record);
const peak = stop();
// In a container, what its memory limit is enforced on: everything the container was charged for at its peak, since it started.
const containerPeak = (() => {
  try {
    return Number(readFileSync("/sys/fs/cgroup/memory.peak", "utf8"));
  } catch {
    return null;
  }
})();
process.stdout.write(`${JSON.stringify({
  phase,
  idleRssMib: mib(idle),
  peakRssMib: mib(peak.rss),
  growthMib: mib(peak.rss - idle),
  ...(containerPeak ? { containerPeakMib: mib(containerPeak) } : {}),
  peakExternalMib: mib(peak.external),
  peakArrayBuffersMib: mib(peak.arrayBuffers),
  peakHeapUsedMib: mib(peak.heapUsed),
  durationMs: Date.now() - startedAt,
  outputs: outputs.length,
  outputDigest: createHash("sha256").update(outputs.sort().join("\n")).digest("hex").slice(0, 16),
})}\n`);
