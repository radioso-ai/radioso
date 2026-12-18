import { backgroundJobHandler, type BackgroundJobHandlerRegistration } from "../../shared/background-jobs/index.js";
import type { BriefStore, OnboardingMessages } from "./contracts/briefs.js";
import type { AgentLiveSurface } from "./contracts/setupOutcomes.js";
import { goLiveJob } from "./jobs.js";
import { completed, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";

interface GoLiveJobDependencies extends OnboardingObservability {
  readonly briefs: Pick<BriefStore, "find">;
  readonly live: AgentLiveSurface;
  readonly messages: OnboardingMessages;
}

const postGoLive = async (deps: GoLiveJobDependencies, payload: { workspaceId: string; briefId: string }): Promise<OnboardingJobResult> => {
  const brief = await deps.briefs.find(payload);
  if (!brief) return skipped("brief_gone");
  if (brief.signedAt === null) return skipped("not_ready");
  if (brief.setupCompletedAt !== null) return skipped("already_done");
  // A brief with no thread yet gets the card when Ray next shows it.
  const { copilotConversationId } = brief;
  if (copilotConversationId === null) return skipped("not_ready");
  // An agent already published, say before signing, has nothing left to go live with.
  if ((await deps.live.read({ workspaceId: brief.workspaceId, agentId: brief.agentId })).published) return skipped("already_done");
  await deps.messages.post({
    workspaceId: brief.workspaceId,
    conversationId: copilotConversationId,
    operatorUserId: brief.operatorUserId,
    language: brief.operatorLanguage,
    eventId: `onboarding.go_live_ready:${brief.id}`,
    event: { kind: "onboarding.go_live_ready", facts: { published: false } },
    card: { cardType: "go_live", cardRef: { briefId: brief.id } },
  });
  return completed;
};

/**
 * `onboarding.go_live`: posts the go-live card with Ray's line after the job description is
 * signed. A failed post fails the job and the retry posts again; the post is keyed by the brief,
 * so a repeat adds nothing.
 */
export const createGoLiveJobHandler = (deps: GoLiveJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(
    goLiveJob,
    (payload, context) => runOnboardingJob(deps, { kind: goLiveJob.kind, ...payload }, context, () => postGoLive(deps, payload)),
  );
