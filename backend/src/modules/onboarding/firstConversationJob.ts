import { backgroundJobHandler, type BackgroundJobHandlerRegistration } from "../../shared/background-jobs/index.js";
import type { BriefStore, OnboardingMessages } from "./contracts/briefs.js";
import type { FirstConversationSource } from "./contracts/firstConversation.js";
import { firstConversationJob } from "./jobs.js";
import { completed, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";
import { announceFirstConversation } from "./threadPosts.js";

interface FirstConversationJobDependencies extends OnboardingObservability {
  readonly briefs: Pick<BriefStore, "find">;
  readonly conversations: Pick<FirstConversationSource, "facts">;
  readonly messages: OnboardingMessages;
}

const announce = async (deps: FirstConversationJobDependencies, payload: { workspaceId: string; briefId: string; conversationId: string }): Promise<OnboardingJobResult> => {
  const brief = await deps.briefs.find(payload);
  if (!brief) return skipped("brief_gone");
  // The brief holds one first conversation; a job for another is a find that lost a race.
  if (brief.firstConversationId !== payload.conversationId) return skipped("stale_conversation");
  if (brief.firstConversationBy !== null) return skipped("already_done");
  const outcome = await announceFirstConversation(deps, brief, payload.conversationId);
  if (outcome === "conversation_gone") return skipped("source_gone");
  // A brief with no thread yet gets the card when its operator opens the thread.
  return outcome === "no_thread" ? skipped("not_ready") : completed;
};

/**
 * `onboarding.first_conversation`: posts the first-conversation card into the brief's thread. A
 * post that fails fails the job and the retry posts it again; the post is keyed by the
 * conversation, so a repeat adds nothing.
 */
export const createFirstConversationJobHandler = (deps: FirstConversationJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(
    firstConversationJob,
    (payload, context) => runOnboardingJob(deps, { kind: firstConversationJob.kind, ...payload }, context, () => announce(deps, payload)),
  );
