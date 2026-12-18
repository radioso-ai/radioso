import { z } from "zod";

import { jobDescriptionNextSteps, jobDescriptionWaits, PASTED_TEXT_MAX_CHARS, rayAnswerSlots, showableCardTypes } from "../../onboarding/public.js";
import { AppError, isStructuredAppError } from "../../../shared/domain/errors.js";
import { requireCurrentCopilotPermissions } from "../authorization.js";
import { copilotAlreadyRecordedSchema, type CopilotMode, type CopilotToolDescriptor, type CopilotToolInvocationContext } from "../contracts.js";
import type { CopilotBriefAnswer, CopilotModeContribution, CopilotOnboardingThread } from "../contracts/onboardingAuthoring.js";
import { findOpenCopilotCard } from "../messageCards.js";
import { copilotToolRefusal, copilotToolRefusalSchema, type CopilotToolRefusal } from "../toolRefusal.js";
import { createOnboardingBundleProposal } from "../onboardingBundleProposalAdapter.js";
import type { CopilotVersionedProposals } from "../service.js";
import { proposalOutputSchema, type CopilotProposalToolDependencies } from "./shared.js";

type OnboardingCopilotToolDependencies = CopilotModeContribution["tools"] & Pick<CopilotProposalToolDependencies, "auditService"> & {
  readonly proposalRepository: CopilotVersionedProposals;
};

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

/**
 * Runs a call into the brief, returning the brief's own refusals (a 4xx application error: a card
 * it does not ask now, a slot that is not open, a call outside its thread) as typed results Ray
 * reads and recovers from. Anything else is a failure and fails the call.
 */
const refusingAsResult = async <T>(call: () => Promise<T>): Promise<T | CopilotToolRefusal> => {
  try {
    return await call();
  } catch (error) {
    if (isStructuredAppError(error) && error.statusCode < 500) return copilotToolRefusal(error.code, error.message);
    throw error;
  }
};

const ANSWER_MAX_CHARS = 2_000;

const addSourceInput = z.object({
  kind: z.enum(["url", "text", "tell_myself"]).describe("url: a website address; text: words the operator pasted; tell_myself: they will describe the business in this thread."),
  url: z.string().trim().min(1).max(2048).optional().describe("The website address, for kind url."),
  text: z.string().trim().min(1).max(PASTED_TEXT_MAX_CHARS).optional().describe("The pasted text, for kind text."),
  title: z.string().trim().min(1).max(200).optional().describe("A title for pasted text, when the operator named one."),
}).strict();
const addSourceOutput = z.union([z.object({ sourceId: z.string(), kind: z.string(), state: z.string(), alreadyOnBrief: z.boolean() }).strict(), copilotAlreadyRecordedSchema, copilotToolRefusalSchema]);

const recordAnswerInput = z.object({
  slot: z.enum(rayAnswerSlots).describe("The brief's question this message answers."),
  text: z.string().trim().min(1).max(ANSWER_MAX_CHARS).optional().describe("The operator's answer, in their own words; for first_answer, what they said was wrong."),
  skip: z.literal(true).optional().describe("The operator says to skip this question; an operator who is unsure gets the question's card instead."),
  verdict: z.enum(["right", "not_quite"]).optional().describe("For first_answer only: whether the operator says the first answer is right."),
}).strict();
const cardChoice = z.object({ card: z.string(), slot: z.string().optional() }).strict();
const recordAnswerOutput = z.union([
  z.object({
    slot: z.string(), status: z.string(), origin: z.string(), nextCards: z.array(cardChoice),
    openCard: cardChoice.nullable(), jobDescription: z.object({ next: z.enum(jobDescriptionNextSteps) }).strict(),
  }).strict(),
  copilotAlreadyRecordedSchema,
  copilotToolRefusalSchema,
]);

const showCardInput = z.object({
  card: z.enum(showableCardTypes).describe("The card to show; it must be one allowedCards lists, or the sources card when the context says moreMaterial and the operator asks to add material."),
}).strict();
const showCardOutput = z.union([z.object({ cardId: z.string(), cardType: z.string(), slot: z.string().optional(), alreadyOpen: z.boolean() }).strict(), copilotToolRefusalSchema]);

const ADD_SOURCE_DESCRIPTION = "Put material the operator gives in this onboarding thread on the brief: a website address (kind url), "
  + "text they paste (kind text, with a title when they name one), or their choice to describe the business themselves (kind tell_myself). "
  + "The assistant reads it in the background; a site is crawled once. "
  + "Returns the source and where its reading stands; alreadyOnBrief: the brief held this site or these words already, and nothing was added. "
  + "Files arrive through the sources card, which show_onboarding_card shows. "
  + "On a turn that answers a card the card's answer is already recorded: a call adds nothing and returns alreadyRecorded. "
  + "A source the brief declines returns refused, with a code and the reason.";

const RECORD_ANSWER_DESCRIPTION = "Record the answer the operator gave to the brief's open question before you reply; it records what they said, never a question you ask next. "
  + "first_question: the question they most want the assistant to answer. procedure: what should happen when a guest needs a person. "
  + "notes: a fact they want the assistant to know. voice_adjustment: their own words on the voice they chose, such as a word it never uses; skip: true clears them. first_answer: their verdict on the assistant's first answer, verdict right or not_quite, with what was wrong as text. "
  + "Pass their own words as text, or skip: true when they decline a question. Never record a side question as an answer. "
  + "Returns the slot's status; nextCards, the cards the brief shows from now on; openCard, the card it asks next, the only one to show after this call; and jobDescription.next, propose when the job description is ready to propose. "
  + "On a turn that answers a card the card's answer is already recorded: a call records nothing and returns alreadyRecorded. "
  + "An answer the brief declines returns refused, with a code and the reason, and records nothing.";

const SHOW_CARD_DESCRIPTION = "Show a card in this onboarding thread for the operator to answer with a click. "
  + "Only a card the onboarding context's allowedCards lists is shown: the sources card takes a site, files or text; the question card asks the brief's open question and offers its guesses as choices; the voice card offers the drafted voices, each with a sample reply; the name card offers the drafted names; the go-live card, once the job description is signed, is the operator's own click that publishes the assistant and switches on its link. "
  + "Returns the card's id and, for the question card, the slot it asks; the card appears with your reply, so your reply introduces it in a sentence rather than repeating its choices. "
  + "A shown card is the turn's last tool call: make any read, such as product_docs, and record any answer before it. "
  + "alreadyOpen: the same card is still unanswered above, so your reply points the operator to it. "
  + "A card the brief does not ask now returns refused, with a code and a reason naming the cards it shows, and shows nothing.";

const proposeJobDescriptionInput = z.object({}).strict();
const proposeJobDescriptionOutput = z.union([
  proposalOutputSchema,
  z.object({ status: z.literal("not_ready"), waitingFor: z.array(z.enum(jobDescriptionWaits)) }).strict(),
  z.object({ status: z.literal("already_proposed"), proposalId: z.string().uuid() }).strict(),
  copilotToolRefusalSchema,
]);
/** Signing writes the agent's drafts and turns the notes into a document. */
const SIGNING_PERMISSIONS = ["workspace.agents.manage", "workspace.documents.manage"] as const;

const PROPOSE_JOB_DESCRIPTION_DESCRIPTION = "Call this before replying whenever the onboarding context's jobDescription.next is propose, whatever the message. "
  + "It drafts the brief's job description as one proposal the operator reviews and signs: the assistant's name, its instruction, the exact greeting, the rules, the hand-off routine and the notes, each line marked as a draft or as applying now. "
  + "Signing writes the drafts for Go live and applies the name at once; the operator can untick an item before signing. "
  + "Returns the proposal, whose card appears with your reply, so your reply introduces it in a sentence; tell the operator only what the card holds. "
  + "status not_ready: waitingFor names what the brief still needs (procedure: the hand-off answer; assemble: the drafts being written; purpose_missing: what the assistant is for; identity_options: the voices and names being drafted; name: the operator's choice of name). "
  + "The card is offered when it is ready, so tell the operator it is on its way. "
  + "status already_proposed: the same job description's card is already in this thread, so your reply points the operator to it. "
  + "This call is the turn's last tool call: make any read, such as product_docs, and record any answer before it. "
  + "A brief that is signed already returns refused, with a code and the reason.";

/** The answer a call records, or why it records nothing: what one field means depends on another, so the schema cannot say it. */
const briefAnswerOf = (input: z.infer<typeof recordAnswerInput>): CopilotBriefAnswer | CopilotToolRefusal => {
  if (input.slot === "first_answer") {
    if (input.skip) return copilotToolRefusal("verdict_not_skippable", "The operator's verdict on the first answer cannot be skipped.");
    if (!input.verdict) return copilotToolRefusal("verdict_missing", "A first_answer record carries the operator's verdict: right or not_quite.");
    return { slot: input.slot, verdict: input.verdict, ...(input.text ? { correction: input.text } : {}) };
  }
  if (input.verdict) return copilotToolRefusal("verdict_only_for_first_answer", "Only first_answer takes a verdict.");
  if (input.text !== undefined && input.skip) return copilotToolRefusal("answer_and_skip", "Pass the operator's words as text or skip: true, not both.");
  if (input.skip) return { slot: input.slot, skip: true };
  if (input.text === undefined) return copilotToolRefusal("answer_missing", "Nothing to record: pass the operator's own words as text, or skip: true when they decline. Ask the next question in your reply, not with this tool.");
  return { slot: input.slot, text: input.text };
};

type BriefSource = Parameters<CopilotModeContribution["tools"]["onboarding"]["addSource"]>[1];

const briefSourceOf = (input: z.infer<typeof addSourceInput>): BriefSource | CopilotToolRefusal => {
  if (input.kind === "url") return input.url ? { kind: "url", url: input.url } : copilotToolRefusal("url_required", "A url source needs the website address.");
  if (input.kind === "text") return input.text ? { kind: "text", text: input.text, ...(input.title ? { title: input.title } : {}) } : copilotToolRefusal("text_required", "A text source needs the pasted text.");
  return { kind: "tell_myself" };
};

const isRefusal = (value: object): value is CopilotToolRefusal => "refused" in value;

const cardChoiceOf = (card: { readonly card: string; readonly slot?: string }): z.infer<typeof cardChoice> => ({ card: card.card, ...(card.slot ? { slot: card.slot } : {}) });

/** Ray's four onboarding tools: each a schema, a guard and a mapping onto the brief's owner. */
export const createOnboardingCopilotTools = (deps: OnboardingCopilotToolDependencies): ReadonlyArray<CopilotToolDescriptor> => [
  {
    name: "add_brief_source", shape: "act", verificationCost: () => 0, uiLabel: "Adding material to the brief", contributingModule: "onboarding",
    dashboardSubject: { type: "agent" }, requiredPermissions: ["workspace.agents.manage", "workspace.documents.manage"], modes: ONBOARDING_ONLY, surfaces: ["dashboard"], recordsOperatorWords: true,
    description: ADD_SOURCE_DESCRIPTION, inputSchema: addSourceInput, outputSchema: addSourceOutput,
    createTool: (context) => ({
      name: "add_brief_source", description: ADD_SOURCE_DESCRIPTION, inputSchema: addSourceInput, outputSchema: addSourceOutput,
      invoke: async (input: z.infer<typeof addSourceInput>) => {
        const source = briefSourceOf(input);
        return isRefusal(source) ? source : refusingAsResult(() => deps.onboarding.addSource(threadOf(context), source));
      },
    }),
  },
  {
    name: "record_brief_answer", shape: "act", verificationCost: () => 0, uiLabel: "Recording an answer on the brief", contributingModule: "onboarding",
    dashboardSubject: { type: "agent" }, requiredPermissions: ["workspace.agents.manage"], modes: ONBOARDING_ONLY, surfaces: ["dashboard"], recordsOperatorWords: true,
    description: RECORD_ANSWER_DESCRIPTION, inputSchema: recordAnswerInput, outputSchema: recordAnswerOutput,
    createTool: (context) => ({
      name: "record_brief_answer", description: RECORD_ANSWER_DESCRIPTION, inputSchema: recordAnswerInput, outputSchema: recordAnswerOutput,
      invoke: async (input: z.infer<typeof recordAnswerInput>) => {
        const answer = briefAnswerOf(input);
        if (isRefusal(answer)) return answer;
        return refusingAsResult(async () => {
          const result = await deps.onboarding.recordAnswer(threadOf(context), answer);
          return { ...result, nextCards: result.nextCards.map(cardChoiceOf), openCard: result.openCard ? cardChoiceOf(result.openCard) : null };
        });
      },
    }),
  },
  {
    name: "show_onboarding_card", shape: "act", verificationCost: () => 0, uiLabel: "Showing a card", contributingModule: "onboarding",
    dashboardSubject: { type: "agent" }, requiredPermissions: ["workspace.agents.manage"], modes: ONBOARDING_ONLY, surfaces: ["dashboard"], endsToolUse: true,
    description: SHOW_CARD_DESCRIPTION, inputSchema: showCardInput, outputSchema: showCardOutput,
    createTool: (context) => {
      // A tool is created per turn, so this is what the turn has shown: each card goes on its reply once.
      // A shown card ends the turn's tool use, so only a step that asks for one twice at once meets this.
      const shownThisTurn = new Set<string>();
      return {
        name: "show_onboarding_card", description: SHOW_CARD_DESCRIPTION, inputSchema: showCardInput, outputSchema: showCardOutput,
        invoke: async (input: z.infer<typeof showCardInput>) => refusingAsResult(async () => {
          const thread = threadOf(context);
          const { cardType, cardRef } = await deps.onboarding.cardFor(thread, input.card);
          const scope = { workspaceId: thread.workspaceId, conversationId: thread.conversationId };
          // One open card per question: showing it again points at the one still unanswered.
          const open = await findOpenCopilotCard(deps.onboardingCards, scope, { cardType, cardRef });
          if (open && shownThisTurn.has(open.id)) return copilotToolRefusal("card_already_shown", "That card is already on this reply. Write the reply now.");
          const card = open ?? await deps.onboardingCards.createCard({ ...scope, cardType, cardRef });
          shownThisTurn.add(card.id);
          const slot = typeof cardRef.slot === "string" ? cardRef.slot : null;
          // A card on no message yet is on this turn's reply, as the one a card's answer brought is: it is not above.
          return { cardId: card.id, cardType: card.cardType, ...(slot ? { slot } : {}), alreadyOpen: open !== undefined && open.messageId !== null };
        }),
      };
    },
  },
  {
    name: "propose_job_description", shape: "propose", verificationCost: () => 0, uiLabel: "Drafting the job description", contributingModule: "onboarding",
    dashboardSubject: { type: "proposal" }, requiredPermissions: [...SIGNING_PERMISSIONS], modes: ONBOARDING_ONLY, surfaces: ["dashboard"], endsToolUse: true,
    description: PROPOSE_JOB_DESCRIPTION_DESCRIPTION, inputSchema: proposeJobDescriptionInput, outputSchema: proposeJobDescriptionOutput,
    createTool: (context) => ({
      name: "propose_job_description", description: PROPOSE_JOB_DESCRIPTION_DESCRIPTION, inputSchema: proposeJobDescriptionInput, outputSchema: proposeJobDescriptionOutput,
      invoke: async () => {
        const draft = await refusingAsResult(() => deps.onboarding.jobDescription(threadOf(context)));
        if (isRefusal(draft)) return draft;
        if (draft.state === "not_ready") return { status: "not_ready" as const, waitingFor: [...draft.waitingFor] };
        await requireCurrentCopilotPermissions(context, [...SIGNING_PERMISSIONS]);
        const { card, shown } = await createOnboardingBundleProposal(deps, { ...threadOf(context), accountId: context.accountId, surface: context.surface }, draft);
        // A card already in the thread stays on its message; the reply points to it.
        return shown ? { status: "already_proposed" as const, proposalId: card.proposalId } : card;
      },
    }),
  },
];
