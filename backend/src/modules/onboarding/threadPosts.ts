import type { BriefRecord, OnboardingMessages } from "./contracts/briefs.js";
import type { FirstConversationSource } from "./contracts/firstConversation.js";
import { handOffResultOf } from "./domain/handOffDelivery.js";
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

/**
 * The first-conversation card, keyed by the conversation. The facts for Ray's line are enums: the
 * channel, what the hand-off came to, and whether a routine ran; the visitor's words are never read.
 * Null when the conversation is gone, and false when the brief has no thread yet: that thread gets
 * the card when its operator next opens it.
 */
export const announceFirstConversation = async (
  deps: { readonly conversations: Pick<FirstConversationSource, "facts">; readonly messages: OnboardingMessages },
  brief: BriefRecord,
  conversationId: string,
): Promise<"posted" | "no_thread" | "conversation_gone"> => {
  const { copilotConversationId } = brief;
  if (copilotConversationId === null) return "no_thread";
  const facts = await deps.conversations.facts({ workspaceId: brief.workspaceId, agentId: brief.agentId, conversationId });
  if (!facts) return "conversation_gone";
  const result = handOffResultOf({ delivery: facts.latestDelivery, routineHandedOff: facts.routineHandedOff });
  await deps.messages.post({
    ...postTarget({ ...brief, copilotConversationId }),
    eventId: `onboarding.first_conversation:${conversationId}`,
    event: { kind: "onboarding.first_conversation", facts: { channel: facts.channel, handOff: result.kind, routineRan: facts.routine !== null } },
    card: { cardType: "first_conversation", cardRef: { briefId: brief.id, conversationId } },
  });
  return "posted";
};
