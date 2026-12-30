import type { AccountPermission } from "../../modules/account/public.js";
import {
  cardAnswerSchemas,
  interviewCardTypes,
  launchCardAnswerSchemas,
  type InterviewCardType,
  type JobDescriptionProposals,
  type LaunchCards,
  type OnboardingInterview,
  type OnboardingMessages,
} from "../../modules/onboarding/public.js";
import {
  OnboardingContext,
  createCopilotCardRegistry,
  createCopilotProactiveMessages,
  createOnboardingBundleProposal,
  latestOnboardingBundleProposal,
  type CopilotCardType,
  type CopilotModeContribution,
} from "../../modules/operatorCopilot/public.js";
import type { BackgroundJobQueue } from "../../shared/background-jobs/index.js";

type ProactiveMessages = ReturnType<typeof createCopilotProactiveMessages>;

/** The brief's job description as Ray's proposals hold it: pending or dismissed in its thread at a version, or neither. */
export const onboardingBundleProposals = (proposals: Parameters<typeof latestOnboardingBundleProposal>[0]): JobDescriptionProposals => ({
  stateAt: async (input) => {
    const status = (await latestOnboardingBundleProposal(proposals, input))?.status;
    return status === "pending" || status === "dismissed" ? status : null;
  },
});

/**
 * The brief's thread on Ray's side: a new Ray conversation for the operator, Ray's line about a
 * brief event posted into it, and a drafted job description offered there as Ray's proposal. The
 * poster is bound once Ray's card registry exists, because the registry holds the onboarding cards,
 * whose owner is the service these messages are handed to.
 */
export const createOnboardingThreadMessages = (
  conversations: { createConversation(input: { workspaceId: string; operatorUserId: string; title: string | null }): Promise<{ readonly id: string }> },
  jobDescriptions: {
    readonly proposals: Parameters<typeof createOnboardingBundleProposal>[0];
    readonly accountOf: (workspaceId: string) => Promise<string | null>;
  },
): { readonly messages: OnboardingMessages; bind(poster: ProactiveMessages): void } => {
  let poster: ProactiveMessages | null = null;
  const bound = (): ProactiveMessages => {
    if (!poster) throw new Error("Onboarding messages are not bound to Ray's proactive messages");
    return poster;
  };
  return {
    messages: {
      openThread: async ({ workspaceId, operatorUserId }) => ({ conversationId: (await conversations.createConversation({ workspaceId, operatorUserId, title: null })).id }),
      post: async ({ card, ...message }) => {
        await bound().post({ ...message, attach: { card } });
      },
      offerJobDescription: async ({ draft, ...message }) => {
        const posting = bound();
        const accountId = await jobDescriptions.accountOf(message.workspaceId);
        if (!accountId) throw new Error("The brief's workspace no longer exists");
        const { card, shown } = await createOnboardingBundleProposal(
          jobDescriptions.proposals,
          { workspaceId: message.workspaceId, accountId, operatorUserId: message.operatorUserId, conversationId: message.conversationId, surface: "dashboard" },
          { state: "ready", ...draft },
        );
        // Ray proposed it on a reply first: the card is in the thread already.
        if (shown) return;
        await posting.post({ ...message, attach: { proposal: { proposalId: card.proposalId } } });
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
  next: (thread) => interview.cardAfterAnswer(thread),
});

/**
 * The cards that close the interview. Going live is the operator's own click through the agent's
 * publish routes, so answering it asks what those routes ask; whose the first conversation was
 * settles setup, which only a teammate who sets up agents may say.
 */
const launchCards = (launch: LaunchCards): readonly CopilotCardType[] => [
  {
    cardType: "go_live",
    permissions: ["workspace.agents.manage"],
    answerSchema: launchCardAnswerSchemas.go_live,
    present: ({ workspaceId, cardRef }) => launch.presentGoLive({ workspaceId, cardRef }),
    answer: ({ workspaceId, cardRef, answer }) => launch.answerGoLive({ workspaceId, cardRef, answer: launchCardAnswerSchemas.go_live.parse(answer) }),
  },
  {
    cardType: "first_conversation",
    permissions: ["workspace.agents.manage"],
    answerSchema: launchCardAnswerSchemas.first_conversation,
    present: ({ workspaceId, cardRef }) => launch.presentFirstConversation({ workspaceId, cardRef }),
    answer: ({ workspaceId, operatorUserId, cardRef, answer }) => launch.answerFirstConversation({ workspaceId, operatorUserId, cardRef, answer: launchCardAnswerSchemas.first_conversation.parse(answer) }),
  },
];

/**
 * Ray's onboarding mode, over the brief's interview: which turns run in it, the brief block they
 * read, the ports the onboarding tools call, and the card types, for the turn loop and the
 * proactive job alike. Binds the brief's thread messages to Ray's proactive messages over the same
 * registry.
 */
export const buildOnboardingCopilot = (input: {
  readonly interview: OnboardingInterview;
  readonly launch: LaunchCards;
  readonly threads: CopilotModeContribution["tools"]["onboardingCards"];
  /** The onboarding turns a workspace has used: the one count Ray's cap and the probes share. */
  readonly onboardingTurnsUsed: (workspaceId: string) => Promise<number>;
  readonly queue: Pick<BackgroundJobQueue, "enqueue">;
  readonly messages: { bind(poster: ProactiveMessages): void };
}): CopilotModeContribution => {
  const { interview } = input;
  const cards = createCopilotCardRegistry([...interviewCardTypes.map((cardType) => interviewCard(interview, cardType)), ...launchCards(input.launch)]);
  input.messages.bind(createCopilotProactiveMessages(input.queue, cards));
  return {
    cards,
    modes: {
      modeFor: async (scope) => {
        const onboarding = await interview.modeFor(scope);
        return onboarding ? { mode: "onboarding", briefId: onboarding.briefId } : { mode: "default" };
      },
      onboardingTurnsUsed: ({ workspaceId }) => input.onboardingTurnsUsed(workspaceId),
    },
    context: new OnboardingContext({
      onboarding: {
        context: async (scope) => {
          const context = await interview.context(scope);
          return context ? { ...context } : null;
        },
      },
    }),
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
