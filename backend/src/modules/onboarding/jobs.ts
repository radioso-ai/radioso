import { createHash } from "node:crypto";

import { z } from "zod";

import { backgroundJobRequest, defineBackgroundJob, type BackgroundJobRequest } from "../../shared/background-jobs/index.js";

/**
 * The onboarding jobs and the requests that enqueue them. They run on the shared `background_jobs`
 * table; every payload is ids and enums, and a job that finds its precondition gone is skipped.
 */

/** A site's crawl waits this long for the first question before it starts unseeded. */
export const CRAWL_WAITS_FOR_QUESTION_MS = 60_000;

/**
 * Documents the plan keeps free during setup: a site is registered, and its first crawl started,
 * only with this many of the plan's documents held back, so the operator can still upload files
 * and notes while the site is read.
 */
export const UPLOAD_RESERVE = 10;

const briefPayload = z.object({ workspaceId: z.string().uuid(), briefId: z.string().uuid() });
const sourcePayload = briefPayload.extend({ sourceId: z.string().uuid() });

/** Reads the first excerpts of every source into typed findings. Rerun: it recomputes from what is there now. */
export const firstReadJob = defineBackgroundJob({
  kind: "onboarding.first_read",
  payload: briefPayload,
  onDuplicateKey: "rerun",
  maxAttempts: 3,
  leaseSeconds: 180,
  timeoutSeconds: 120,
  retryBaseDelaySeconds: 15,
});

/** Ranks a site's pages for the first question, then starts its crawl seeded with them. */
export const rankPagesJob = defineBackgroundJob({
  kind: "onboarding.rank_pages",
  payload: sourcePayload,
  onDuplicateKey: "ignore",
  maxAttempts: 3,
  leaseSeconds: 150,
  timeoutSeconds: 90,
  retryBaseDelaySeconds: 10,
});

/** `operator`: the operator gave a site again whose crawl start gave up. */
export const crawlStartTriggers = ["timer", "answer", "ranked", "operator"] as const;
export type CrawlStartTrigger = (typeof crawlStartTriggers)[number];

/**
 * Starts a site's crawl, once. Each trigger has its own key, so the 60-second timer and the
 * question each start it, whichever comes first; the later one finds the crawl started.
 */
export const startCrawlJob = defineBackgroundJob({
  kind: "onboarding.start_crawl",
  payload: sourcePayload.extend({ trigger: z.enum(crawlStartTriggers) }),
  onDuplicateKey: "ignore",
  maxAttempts: 3,
  leaseSeconds: 120,
  timeoutSeconds: 60,
  retryBaseDelaySeconds: 10,
});

/**
 * Runs the draft's first answer to the operator's question, once per question. The first retry
 * comes soon, for a provider blip; by the last, Test Chat's 300-second attempt lease has run out,
 * so a turn a crashed run left running reads failed and is retried instead of waited on again.
 */
export const firstAnswerJob = defineBackgroundJob({
  kind: "onboarding.first_answer",
  payload: briefPayload.extend({ questionDigest: z.string().regex(/^[0-9a-f]{16}$/) }),
  onDuplicateKey: "ignore",
  maxAttempts: 3,
  leaseSeconds: 240,
  timeoutSeconds: 180,
  retryDelaysSeconds: [20, 330],
});

/** The question's version: the first answer runs once per distinct question. */
export const questionDigest = (question: string): string => createHash("sha256").update(question).digest("hex").slice(0, 16);

export const onboardingJobRequests = {
  firstRead: (payload: z.infer<typeof briefPayload>): BackgroundJobRequest =>
    backgroundJobRequest(firstReadJob, payload, { idempotencyKey: payload.briefId }),
  rankPages: (payload: z.infer<typeof sourcePayload>): BackgroundJobRequest =>
    backgroundJobRequest(rankPagesJob, payload, { idempotencyKey: `${payload.briefId}:${payload.sourceId}` }),
  startCrawl: (payload: z.infer<typeof startCrawlJob.payload>, runAfter?: Date): BackgroundJobRequest =>
    backgroundJobRequest(startCrawlJob, payload, {
      idempotencyKey: `${payload.briefId}:${payload.sourceId}:${payload.trigger}`,
      ...(runAfter ? { runAfter } : {}),
    }),
  firstAnswer: (payload: z.infer<typeof firstAnswerJob.payload>): BackgroundJobRequest =>
    backgroundJobRequest(firstAnswerJob, payload, { idempotencyKey: `${payload.briefId}:${payload.questionDigest}` }),
};
