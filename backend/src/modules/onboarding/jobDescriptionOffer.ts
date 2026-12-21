import { backgroundJobHandler, type BackgroundJobHandlerRegistration, type BackgroundJobQueue } from "../../shared/background-jobs/index.js";
import type { BriefRecord, BriefStore, OnboardingMessages } from "./contracts/briefs.js";
import type { OnboardingBundle } from "./contracts/jobDescription.js";
import type { InterviewCard } from "./domain/interviewCards.js";
import { offerJobDescriptionJob, onboardingJobRequests } from "./jobs.js";
import { completed, runOnboardingJob, type OnboardingObservability } from "./observability.js";

type Briefs = Pick<BriefStore, "find" | "replaceObserved">;
type BriefRef = { readonly workspaceId: string; readonly briefId: string };

/** How often a write of the mark reads the brief again after another writer moved what it observed. */
const OBSERVED_ATTEMPTS = 3;

/** Sets or clears the mark; true only for the write that changed it. */
const setAwaited = async (briefs: Briefs, start: BriefRecord, awaited: boolean): Promise<boolean> => {
  let brief: BriefRecord | null = start;
  for (let attempt = 0; brief && attempt < OBSERVED_ATTEMPTS; attempt += 1) {
    if ((brief.observed.jobDescriptionAwaited === true) === awaited) return false;
    const { jobDescriptionAwaited: _mark, ...rest } = brief.observed;
    if (await briefs.replaceObserved({ briefId: brief.id, expected: brief.observed, next: awaited ? { ...rest, jobDescriptionAwaited: true } : rest })) return true;
    brief = await briefs.find({ workspaceId: brief.workspaceId, briefId: brief.id });
  }
  return false;
};

/** The brief waits for its job description (true): Ray asked while it waited, or the procedure started its drafts. False once Ray proposed it. */
export const markJobDescriptionAwaited = async (briefs: Briefs, brief: BriefRecord, awaited: boolean): Promise<void> => {
  await setAwaited(briefs, brief, awaited);
};

/** Offers the brief's job description in its thread if it waits for one; never throws. */
export type JobDescriptionOffer = (ref: BriefRef) => Promise<void>;

interface JobDescriptionOfferDependencies extends OnboardingObservability {
  readonly briefs: Briefs;
  readonly messages: Pick<OnboardingMessages, "offerJobDescription">;
  readonly jobDescription: Pick<OnboardingBundle, "draft">;
  /** The card the interview asks now; the description is offered only between cards. */
  readonly openCard: (ref: BriefRef) => Promise<InterviewCard | null>;
}

type OfferOutcome = "posted" | "not_ready" | "card_open" | "failed";

/**
 * Offers the job description in the brief's thread once a job ends the wait. The job claims the
 * mark by clearing it, so one offer is made; a description still waiting, a card still open, or a
 * post that fails puts the mark back for the next job, or for Ray's next turn. A job that ended the
 * wait while the mark was claimed found no mark, so a description that was not ready is drafted
 * once more after the mark is back. The post is keyed on the brief and the version, so a retried
 * job posts the same proposal once. Never throws: the calling job's work is done, and a failed
 * offer must not run it again.
 */
export const createJobDescriptionOffer = (deps: JobDescriptionOfferDependencies): JobDescriptionOffer => {
  const offerOnce = async (brief: BriefRecord & { readonly copilotConversationId: string }): Promise<OfferOutcome> => {
    const ref = { workspaceId: brief.workspaceId, briefId: brief.id };
    const draft = await deps.jobDescription.draft(ref, { forDisplay: true });
    if (draft.state !== "ready") return "not_ready";
    if ((await deps.openCard(ref)) !== null) return "card_open";
    const { payload, versionToken } = draft;
    await deps.messages.offerJobDescription({
      workspaceId: brief.workspaceId,
      conversationId: brief.copilotConversationId,
      operatorUserId: brief.operatorUserId,
      language: brief.operatorLanguage,
      eventId: `onboarding.job_description_ready:${brief.id}:${versionToken}`,
      event: {
        kind: "onboarding.job_description_ready",
        facts: { items: payload.items.length, excludable: payload.items.filter((item) => item.excludable).length, agentPublished: payload.presentation.agentPublished },
      },
      draft: { briefId: brief.id, payload, versionToken },
    });
    return "posted";
  };

  /** One claim of the mark and one offer under it; null when there is no wait to end. */
  const claimAndOffer = async (ref: BriefRef): Promise<OfferOutcome | null> => {
    const brief = await deps.briefs.find(ref);
    if (!brief?.observed.jobDescriptionAwaited || brief.signedAt !== null || !brief.copilotConversationId) return null;
    if (!(await setAwaited(deps.briefs, brief, false))) return null;
    let outcome: OfferOutcome = "failed";
    try {
      outcome = await offerOnce({ ...brief, copilotConversationId: brief.copilotConversationId });
    } finally {
      const current = outcome === "posted" ? null : await deps.briefs.find(ref);
      if (current) await setAwaited(deps.briefs, current, true);
    }
    return outcome;
  };

  return async (ref) => {
    let outcome: OfferOutcome | null = null;
    try {
      outcome = await claimAndOffer(ref);
      if (outcome === "not_ready") outcome = (await claimAndOffer(ref)) ?? outcome;
    } catch (error) {
      outcome = "failed";
      deps.logger?.warn({ workspaceId: ref.workspaceId, briefId: ref.briefId, errorClass: error instanceof Error ? error.constructor.name : "non_error" }, "onboarding_job_description_offer_failed");
    }
    if (outcome === null) return;
    deps.metrics?.incrementCounter("onboarding_job_description_offers_total", {
      help: "Job descriptions offered in the thread once the wait ended, by how the offer went.",
      labels: { outcome },
    });
  };
};

/**
 * Asks for the offer after an answer while the brief awaits its job description: the answer may be
 * the last thing the description waited for, and no drafting job ends after it. The job decides:
 * it offers only a ready description, between cards, once.
 */
export const requestJobDescriptionOffer = async (deps: { readonly briefs: Pick<BriefStore, "find">; readonly jobs: Pick<BackgroundJobQueue, "enqueue"> }, ref: BriefRef): Promise<void> => {
  const brief = await deps.briefs.find(ref);
  if (!brief?.observed.jobDescriptionAwaited || brief.signedAt !== null) return;
  await deps.jobs.enqueue(onboardingJobRequests.offerJobDescription(ref));
};

/** `onboarding.offer_job_description`: the offer, run after an answer rather than after a drafting job. */
export const createOfferJobDescriptionJobHandler = (deps: OnboardingObservability & { readonly offer: JobDescriptionOffer }): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(offerJobDescriptionJob, (payload, context) => runOnboardingJob(deps, { kind: offerJobDescriptionJob.kind, ...payload }, context, async () => {
    await deps.offer(payload);
    return completed;
  }));
