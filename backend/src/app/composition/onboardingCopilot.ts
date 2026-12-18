import type { AccountPermission } from "../../modules/account/public.js";
import {
  cardAnswerSchemas,
  interviewCardTypes,
  type InterviewCardType,
  type OnboardingBundle,
  type OnboardingInterview,
  type OnboardingMessages,
} from "../../modules/onboarding/public.js";
import {
  OnboardingContext,
  createCopilotCardRegistry,
  createCopilotProactiveMessages,
  createOnboardingBundleProposalAdapter,
  type CopilotCardType,
  type CopilotModeContribution,
} from "../../modules/operatorCopilot/public.js";
import type { BackgroundJobQueue } from "../../shared/background-jobs/index.js";

type ProactiveMessages = ReturnType<typeof createCopilotProactiveMessages>;

/**
 * The brief's thread on Ray's side: a new Ray conversation for the operator, and Ray's line about
 * a brief event posted into it. The poster is bound once Ray's card registry exists, because the
 * registry holds the onboarding cards, whose owner is the service these messages are handed to.
 */
export const createOnboardingThreadMessages = (conversations: {
  createConversation(input: { workspaceId: string; operatorUserId: string; title: string | null }): Promise<{ readonly id: string }>;
}): { readonly messages: OnboardingMessages; bind(poster: ProactiveMessages): void } => {
  let poster: ProactiveMessages | null = null;
  return {
    messages: {
      openThread: async ({ workspaceId, operatorUserId }) => ({ conversationId: (await conversations.createConversation({ workspaceId, operatorUserId, title: null })).id }),
      post: async ({ card, ...message }) => {
        if (!poster) throw new Error("Onboarding messages are not bound to Ray's proactive messages");
        await poster.post({ ...message, attach: { card } });
      },
    },
    bind: (bound) => {
      poster = bound;
    },
  };
};

/** Answering a sources card can add a site, files or text, so it asks what the sources route asks. */
const cardPermissions: Readonly<Record<InterviewCardType, readonly AccountPermission[]>> = {
  sources: ["workspace.agents.manage", "workspace.documents.manage"],
  question: ["workspace.agents.manage"],
  first_answer: ["workspace.agents.manage"],
  voice: ["workspace.agents.manage"],
  name: ["workspace.agents.manage"],
};

const interviewCard = (interview: OnboardingInterview, cardType: InterviewCardType): CopilotCardType => ({
  cardType,
  permissions: cardPermissions[cardType],
  answerSchema: cardAnswerSchemas[cardType],
  present: ({ workspaceId, cardRef }) => interview.presentCard({ workspaceId, cardType, cardRef }),
  answer: ({ workspaceId, cardId, cardRef, answer }) => interview.answerCard({ workspaceId, cardId, cardType, cardRef, answer }),
});

/**
 * Ray's onboarding mode, over the brief's interview: which turns run in it, the brief block they
 * read, the ports the onboarding tools call, the job description proposal signed through the brief,
 * and the card types, for the turn loop and the proactive job alike. Binds the brief's thread messages to Ray's proactive messages over the same
 * registry.
 */
export const buildOnboardingCopilot = (input: {
  readonly interview: OnboardingInterview;
  readonly jobDescription: Pick<OnboardingBundle, "versionToken" | "apply">;
  readonly threads: CopilotModeContribution["tools"]["onboardingCards"];
  readonly queue: Pick<BackgroundJobQueue, "enqueue">;
  readonly messages: { bind(poster: ProactiveMessages): void };
}): CopilotModeContribution => {
  const { interview } = input;
  const cards = createCopilotCardRegistry(interviewCardTypes.map((cardType) => interviewCard(interview, cardType)));
  input.messages.bind(createCopilotProactiveMessages(input.queue, cards));
  return {
    cards,
    modes: {
      modeFor: async (scope) => {
        const onboarding = await interview.modeFor(scope);
        return onboarding ? { mode: "onboarding", briefId: onboarding.briefId, threadIds: onboarding.threadIds } : { mode: "default" };
      },
    },
    context: new OnboardingContext({
      onboarding: {
        context: async (scope) => {
          const context = await interview.context(scope);
          return context ? { ...context } : null;
        },
      },
    }),
    proposals: [createOnboardingBundleProposalAdapter({ bundle: input.jobDescription })],
    tools: {
      onboarding: {
        addSource: (thread, source) => interview.addSource(thread, source.kind === "url" ? { kind: "website", url: source.url } : source),
        recordAnswer: (thread, answer) => interview.recordAnswer(thread, answer),
        cardFor: (thread, card) => interview.cardFor(thread, card),
        jobDescription: (thread) => interview.jobDescription(thread),
      },
      onboardingCards: input.threads,
    },
  };
};
