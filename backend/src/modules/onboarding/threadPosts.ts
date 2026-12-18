import type { BriefRecord, OnboardingMessages } from "./contracts/briefs.js";
import type { SlotValue } from "./contracts/slots.js";
import { questionDigest } from "./jobs.js";

/**
 * What the brief posts into its Ray thread. Each post is keyed by its thread and event, so posting
 * it again into the same thread posts nothing more, and a thread that lost one gets it then.
 */

type ThreadBrief = BriefRecord & { readonly copilotConversationId: string };

const postTarget = (brief: ThreadBrief) => ({
  workspaceId: brief.workspaceId,
  conversationId: brief.copilotConversationId,
  operatorUserId: brief.operatorUserId,
  language: brief.operatorLanguage,
});

/** The thread's opening line and its sources card. */
export const postThreadOpened = (messages: OnboardingMessages, brief: ThreadBrief, sourcesGiven: number): Promise<void> =>
  messages.post({
    ...postTarget(brief),
    eventId: `onboarding.opened:${brief.copilotConversationId}`,
    event: { kind: "onboarding.opened", facts: { sourcesGiven } },
    card: { cardType: "sources", cardRef: { briefId: brief.id } },
  });

/** The first-answer card, keyed by the question it answers. */
export const postFirstAnswerReady = (messages: OnboardingMessages, brief: ThreadBrief, answer: SlotValue<"first_answer">): Promise<void> => {
  const digest = questionDigest(answer.question);
  return messages.post({
    ...postTarget(brief),
    eventId: `onboarding.first_answer_ready:${digest}`,
    event: { kind: "onboarding.first_answer_ready", facts: { citedSources: answer.cited.length, pagesRead: answer.readSoFar.pages, filesRead: answer.readSoFar.files } },
    card: { cardType: "first_answer", cardRef: { briefId: brief.id, questionDigest: digest } },
  });
};
