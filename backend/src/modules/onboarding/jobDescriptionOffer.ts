import type { BriefRecord, BriefStore, OnboardingMessages } from "./contracts/briefs.js";
import type { OnboardingObservability } from "./observability.js";

type Briefs = Pick<BriefStore, "find" | "replaceObserved">;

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

/** Ray asked for the job description and it waited (true), or Ray proposed it (false). */
export const markJobDescriptionAwaited = async (briefs: Briefs, brief: BriefRecord, awaited: boolean): Promise<void> => {
  await setAwaited(briefs, brief, awaited);
};

/**
 * Offers the job description in the brief's thread once a job ends the wait Ray met. The job claims
 * the mark by clearing it, so one offer is made; a description still waiting, or a post that fails,
 * puts the mark back for the next job that ends a wait. Never throws: the calling job's work is done,
 * and a failed offer must not run it again.
 */
export const offerAwaitedJobDescription = async (
  deps: { readonly briefs: Briefs; readonly messages?: OnboardingMessages | null } & OnboardingObservability,
  ref: { readonly workspaceId: string; readonly briefId: string },
): Promise<void> => {
  const { messages } = deps;
  if (!messages) return;
  let outcome: "posted" | "not_ready" | "failed" = "failed";
  try {
    const brief = await deps.briefs.find(ref);
    if (!brief?.observed.jobDescriptionAwaited || brief.signedAt !== null || !brief.copilotConversationId) return;
    if (!(await setAwaited(deps.briefs, brief, false))) return;
    try {
      outcome = await messages.postJobDescription({
        workspaceId: brief.workspaceId,
        conversationId: brief.copilotConversationId,
        operatorUserId: brief.operatorUserId,
        briefId: brief.id,
        language: brief.operatorLanguage,
      });
    } finally {
      const current = outcome === "posted" ? null : await deps.briefs.find(ref);
      if (current) await setAwaited(deps.briefs, current, true);
    }
  } catch (error) {
    deps.logger?.warn({ workspaceId: ref.workspaceId, briefId: ref.briefId, errorClass: error instanceof Error ? error.constructor.name : "non_error" }, "onboarding_job_description_offer_failed");
  }
  deps.metrics?.incrementCounter("onboarding_job_description_offers_total", {
    help: "Job descriptions offered in the thread once the wait Ray met ended, by how the offer went.",
    labels: { outcome },
  });
};
