import { z } from "zod";

import { PASTED_TEXT_MAX_CHARS } from "../../onboarding/public.js";
import { AppError } from "../../../shared/domain/errors.js";
import type { CopilotMode, CopilotToolDescriptor, CopilotToolInvocationContext } from "../contracts.js";
import {
  copilotBriefAnswerSlots,
  copilotOnboardingCards,
  type CopilotOnboardingPort,
  type CopilotOnboardingThread,
} from "../contracts/onboardingAuthoring.js";
import type { CopilotThreadStore } from "../threadStore.js";

export interface OnboardingCopilotToolDependencies {
  readonly onboarding: CopilotOnboardingPort;
  /** Where a shown card's row lives until the turn's message carries it. */
  readonly onboardingCards: Pick<CopilotThreadStore, "createCard">;
}

/** The onboarding tools run in the onboarding mode, on the dashboard thread the brief is bound to. */
const ONBOARDING_ONLY: readonly CopilotMode[] = ["onboarding"];
const BOTH_MODES: readonly CopilotMode[] = ["default", "onboarding"];

/**
 * The default-mode tools an onboarding turn keeps: Radioso's own docs for a side question, what
 * the workspace has read, where hand-off notices go and what they did, and the first answer's
 * Test Chat transcript. Declared here with the mode's own tools, so the mode's whole tool set is
 * reviewed in one place.
 */
const REUSED_IN_ONBOARDING = new Set([
  "product_docs",
  "product_doc_page",
  "list_documents",
  "document_status",
  "document_search",
  "operator_notice_destinations",
  "list_notification_deliveries",
  "test_chat_transcript",
]);

/** Widens the reused tools to both modes; every other tool keeps the modes its descriptor names. */
export const withOnboardingModes = (descriptors: ReadonlyArray<CopilotToolDescriptor>): ReadonlyArray<CopilotToolDescriptor> =>
  descriptors.map((descriptor) => (REUSED_IN_ONBOARDING.has(descriptor.name) ? { ...descriptor, modes: BOTH_MODES } : descriptor));

const threadOf = (context: CopilotToolInvocationContext): CopilotOnboardingThread => {
  if (!context.copilotConversationId) throw new AppError(409, "not_onboarding_thread", "Onboarding tools run only in a dashboard onboarding thread.");
  return { workspaceId: context.workspaceId, operatorUserId: context.operatorUserId, conversationId: context.copilotConversationId };
};

const ANSWER_MAX_CHARS = 2_000;

const addSourceInput = z.object({
  kind: z.enum(["url", "text", "tell_myself"]).describe("url: a website address; text: words the operator pasted; tell_myself: they will describe the business in this thread."),
  url: z.string().trim().min(1).max(2048).optional().describe("The website address, for kind url."),
  text: z.string().trim().min(1).max(PASTED_TEXT_MAX_CHARS).optional().describe("The pasted text, for kind text."),
  title: z.string().trim().min(1).max(200).optional().describe("A title for pasted text, when the operator named one."),
}).strict().superRefine((input, context) => {
  if (input.kind === "url" && !input.url) context.addIssue({ code: "custom", path: ["url"], message: "A url source needs its address" });
  if (input.kind === "text" && !input.text) context.addIssue({ code: "custom", path: ["text"], message: "A text source needs its text" });
});
const addSourceOutput = z.object({ sourceId: z.string(), kind: z.string(), state: z.string() }).strict();

const recordAnswerInput = z.object({
  slot: z.enum(copilotBriefAnswerSlots).describe("The brief's question this message answers."),
  text: z.string().trim().min(1).max(ANSWER_MAX_CHARS).optional().describe("The operator's answer, in their own words."),
  skip: z.literal(true).optional().describe("The operator declines to answer this question."),
}).strict().superRefine((input, context) => {
  if ((input.text === undefined) === (input.skip === undefined)) context.addIssue({ code: "custom", path: ["text"], message: "Give the answer's text or skip: true, not both" });
});
const cardChoice = z.object({ card: z.string(), slot: z.string().optional() }).strict();
const recordAnswerOutput = z.object({ slot: z.string(), status: z.string(), origin: z.string(), nextCards: z.array(cardChoice) }).strict();

const showCardInput = z.object({
  card: z.enum(copilotOnboardingCards).describe("The card to show; it must be one allowedCards lists."),
  slot: z.enum(["first_question", "procedure"]).optional().describe("The question a question card asks."),
}).strict();
const showCardOutput = z.object({ cardId: z.string(), cardType: z.string() }).strict();

const ADD_SOURCE_DESCRIPTION = "Put material the operator gives in this onboarding thread on the brief: a website address (kind url), "
  + "text they paste (kind text, with a title when they name one), or their choice to describe the business themselves (kind tell_myself). "
  + "The assistant reads it in the background; a site is crawled once, and giving the same site again reuses it. "
  + "Returns the source and where its reading stands. Files arrive through the sources card, not this tool.";

const RECORD_ANSWER_DESCRIPTION = "Record the operator's answer to the brief's open question before you reply. "
  + "first_question: the question they most want the assistant to answer. procedure: what should happen when a guest needs a person. "
  + "notes: a fact they want the assistant to know. correction: what was wrong with the first answer. voice_adjustment: a change to the chosen voice. "
  + "Pass their own words as text, or skip: true when they decline the question. Never record a side question as an answer. "
  + "Returns the slot's status and nextCards, the cards you may show next.";

const SHOW_CARD_DESCRIPTION = "Show a card in this onboarding thread for the operator to answer with a click. "
  + "Only a card the onboarding context's allowedCards lists is shown; a question card names its slot and offers the brief's guesses as choices. "
  + "Returns the card's id; the card appears with your reply, so your reply introduces it in a sentence rather than repeating its choices.";

/** Ray's three onboarding tools: each a schema, a guard and a mapping onto the brief's owner. */
export const createOnboardingCopilotTools = (deps: OnboardingCopilotToolDependencies): ReadonlyArray<CopilotToolDescriptor> => [
  {
    name: "add_brief_source", shape: "act", verificationCost: () => 0, uiLabel: "Adding material to the brief", contributingModule: "onboarding",
    dashboardSubject: { type: "agent" }, requiredPermissions: ["workspace.agents.manage", "workspace.documents.manage"], modes: ONBOARDING_ONLY, surfaces: ["dashboard"],
    description: ADD_SOURCE_DESCRIPTION, inputSchema: addSourceInput, outputSchema: addSourceOutput,
    createTool: (context) => ({
      name: "add_brief_source", description: ADD_SOURCE_DESCRIPTION, inputSchema: addSourceInput, outputSchema: addSourceOutput,
      invoke: async (input: z.infer<typeof addSourceInput>) => {
        const source = input.kind === "url" ? { kind: "url" as const, url: input.url ?? "" }
          : input.kind === "text" ? { kind: "text" as const, text: input.text ?? "", ...(input.title ? { title: input.title } : {}) }
            : { kind: "tell_myself" as const };
        return deps.onboarding.addSource(threadOf(context), source);
      },
    }),
  },
  {
    name: "record_brief_answer", shape: "act", verificationCost: () => 0, uiLabel: "Recording an answer on the brief", contributingModule: "onboarding",
    dashboardSubject: { type: "agent" }, requiredPermissions: ["workspace.agents.manage"], modes: ONBOARDING_ONLY, surfaces: ["dashboard"],
    description: RECORD_ANSWER_DESCRIPTION, inputSchema: recordAnswerInput, outputSchema: recordAnswerOutput,
    createTool: (context) => ({
      name: "record_brief_answer", description: RECORD_ANSWER_DESCRIPTION, inputSchema: recordAnswerInput, outputSchema: recordAnswerOutput,
      invoke: async (input: z.infer<typeof recordAnswerInput>) => {
        const result = await deps.onboarding.recordAnswer(threadOf(context), input.skip ? { slot: input.slot, skip: true } : { slot: input.slot, text: input.text ?? "" });
        return { ...result, nextCards: result.nextCards.map((card) => ({ card: card.card, ...(card.slot ? { slot: card.slot } : {}) })) };
      },
    }),
  },
  {
    name: "show_onboarding_card", shape: "act", verificationCost: () => 0, uiLabel: "Showing a card", contributingModule: "onboarding",
    dashboardSubject: { type: "agent" }, requiredPermissions: ["workspace.agents.manage"], modes: ONBOARDING_ONLY, surfaces: ["dashboard"],
    description: SHOW_CARD_DESCRIPTION, inputSchema: showCardInput, outputSchema: showCardOutput,
    createTool: (context) => ({
      name: "show_onboarding_card", description: SHOW_CARD_DESCRIPTION, inputSchema: showCardInput, outputSchema: showCardOutput,
      invoke: async (input: z.infer<typeof showCardInput>) => {
        const thread = threadOf(context);
        const { cardType, cardRef } = await deps.onboarding.cardFor(thread, input.slot ? { card: input.card, slot: input.slot } : { card: input.card });
        const card = await deps.onboardingCards.createCard({ workspaceId: thread.workspaceId, conversationId: thread.conversationId, cardType, cardRef });
        return { cardId: card.id, cardType: card.cardType };
      },
    }),
  },
];
