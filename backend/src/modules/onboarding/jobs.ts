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

/** A text's version: a job keyed by it runs once per distinct text. */
const textDigest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The question's version: the first answer runs once per distinct question. */
export const questionDigest = textDigest;

/** The procedure's version: the job description's routine, rules and purpose are drafted once per distinct procedure. */
export const procedureDigest = textDigest;

/** The version of a skipped procedure: one assembly per brief drafts the message-taking routine. */
export const SKIPPED_PROCEDURE = "skipped";

/** Drafts the routine, the never list and the purpose from the operator's procedure, once per procedure. */
export const assembleJob = defineBackgroundJob({
  kind: "onboarding.assemble",
  payload: briefPayload.extend({ procedureDigest: z.union([z.string().regex(/^[0-9a-f]{16}$/), z.literal(SKIPPED_PROCEDURE)]) }),
  onDuplicateKey: "ignore",
  maxAttempts: 3,
  // The worst case is six sequential model calls (language, two for the pack, two for the routine, the
  // fallback's words) beside the purpose call, which runs in parallel. 240 s is the longest deadline a
  // worker drain holds.
  leaseSeconds: 300,
  timeoutSeconds: 240,
  retryBaseDelaySeconds: 20,
});

/**
 * Writes the voices and names to choose from, once per first answer: a new question's answer
 * writes new options, and the poll asking again while one runs asks for nothing more. Without a
 * first answer (`questionDigest` null) it runs once the first read landed and no answer will come.
 */
export const identityOptionsJob = defineBackgroundJob({
  kind: "onboarding.identity_options",
  payload: briefPayload.extend({ questionDigest: z.string().regex(/^[0-9a-f]{16}$/).nullable() }),
  onDuplicateKey: "ignore",
  maxAttempts: 3,
  leaseSeconds: 150,
  timeoutSeconds: 90,
  retryBaseDelaySeconds: 15,
});

/**
 * Offers the job description in the brief's thread once an answer may have ended its wait: the
 * drafts finished before the voice and the name were chosen, so the last card's answer is what the
 * description waited for. Rerun: an answer that lands while it runs makes it look again.
 */
export const offerJobDescriptionJob = defineBackgroundJob({
  kind: "onboarding.offer_job_description",
  payload: briefPayload,
  onDuplicateKey: "rerun",
  maxAttempts: 3,
  leaseSeconds: 60,
  timeoutSeconds: 30,
  retryBaseDelaySeconds: 10,
});

/** Stores the operator's notes as the signed brief's "Notes from you" document. Enqueued by the signing's own transaction. */
export const notesIngestJob = defineBackgroundJob({
  kind: "onboarding.notes_ingest",
  payload: briefPayload,
  onDuplicateKey: "ignore",
  maxAttempts: 3,
  leaseSeconds: 120,
  timeoutSeconds: 60,
  retryBaseDelaySeconds: 15,
});

/**
 * Tells the operator's Ray thread that a visitor used the link: the first-conversation card. One
 * per conversation; the card reads the conversation's rows each time it is shown, so a notice
 * still queued when the card is posted reads as sent once dispatch records it.
 */
export const firstConversationJob = defineBackgroundJob({
  kind: "onboarding.first_conversation",
  payload: briefPayload.extend({ conversationId: z.string().uuid() }),
  onDuplicateKey: "ignore",
  maxAttempts: 3,
  leaseSeconds: 90,
  timeoutSeconds: 45,
  retryBaseDelaySeconds: 15,
});

/**
 * Posts the go-live card into the operator's thread once the job description is signed, so the
 * card does not wait for Ray's next turn. Enqueued by the signing's own transaction, once per brief.
 */
export const goLiveJob = defineBackgroundJob({
  kind: "onboarding.go_live",
  payload: briefPayload,
  onDuplicateKey: "ignore",
  maxAttempts: 3,
  leaseSeconds: 90,
  timeoutSeconds: 45,
  retryBaseDelaySeconds: 15,
});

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
  assemble: (payload: z.infer<typeof assembleJob.payload>): BackgroundJobRequest =>
    backgroundJobRequest(assembleJob, payload, { idempotencyKey: `${payload.briefId}:${payload.procedureDigest}` }),
  identityOptions: (payload: z.infer<typeof identityOptionsJob.payload>): BackgroundJobRequest =>
    backgroundJobRequest(identityOptionsJob, payload, { idempotencyKey: `${payload.briefId}:${payload.questionDigest ?? "unanswered"}` }),
  // Keyed on the brief: the post it makes is keyed on the brief and the version, so a rerun posts one card.
  offerJobDescription: (payload: z.infer<typeof briefPayload>): BackgroundJobRequest =>
    backgroundJobRequest(offerJobDescriptionJob, payload, { idempotencyKey: payload.briefId }),
  firstConversation: (payload: z.infer<typeof firstConversationJob.payload>): BackgroundJobRequest =>
    backgroundJobRequest(firstConversationJob, payload, { idempotencyKey: `${payload.briefId}:${payload.conversationId}` }),
  goLive: (payload: z.infer<typeof briefPayload>): BackgroundJobRequest =>
    backgroundJobRequest(goLiveJob, payload, { idempotencyKey: payload.briefId }),
  notesIngest: (payload: z.infer<typeof briefPayload>): BackgroundJobRequest =>
    backgroundJobRequest(notesIngestJob, payload, { idempotencyKey: payload.briefId }),
};
