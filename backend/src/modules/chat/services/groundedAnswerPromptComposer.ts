import { renderPromptTemplate } from "../../../shared/infra/prompts/promptLoader.js";
import type { RoutinePendingStep, SteeringRule } from "../../../shared/domain/steeringRule.js";
import {
  formatConversationIntentSnapshot,
  type ConversationIntentSnapshot,
} from "./conversationIntentSnapshot.js";
import { appendRoutineLeadBack, renderSteeringBlock } from "../../../shared/infra/prompts/steeringPromptRenderer.js";
import { GENERATION_SURFACE } from "../../../shared/domain/generationSurface.js";
import { steeringForSurface } from "../../../shared/domain/steeringRule.js";
import { createReusableInputBoundary } from "../../../shared/infra/llm/inputTokenCaching.js";
import { attachedPhotoRules } from "./attachedPhotoRules.js";
import type { ReusableInputBoundary } from "../../../shared/infra/llm/providerTypes.js";

interface GroundedAnswerSystemPromptInput {
  baseSystemPrompt: string;
  suggestedQuestionsEnabled: boolean;
  suggestedQuestionsCount: number;
  hasRetrievedContexts: boolean;
  conversationIntentSnapshot: ConversationIntentSnapshot;
  /** Rolling conversation summary (#866); absent/empty renders nothing. */
  conversationSummary?: string;
  /** Behavioral steering matched for this turn (authored Directives + skill guidance). */
  steering?: SteeringRule[];
  /** The step a routine that yielded this turn still waits on; the answer closes by pointing back to it. */
  pendingRoutineStep?: RoutinePendingStep;
  /** The agent hands a `no_support` decline to a person, so that decline leaves the lead-back out. */
  noSupportHandsOff?: boolean;
  /** Labels/descriptions for retrieval-sense alternatives to offer after the grounded answer. */
  retrievalSenseOfferAlternatives?: Array<{ label: string; description?: string }>;
  /** The answer schema offers the `present` head, so the prompt says how to pick pictures. */
  presentHeadOffered?: boolean;
  /** The visitor's message carries photos, so the prompt says how to answer about one. */
  photosAttached?: boolean;
  /**
   * The planner's verdict that the turn asks the agent to write the visitor's own message (#1963).
   * Unless a routine shapes the reply, the answer renders the message-writing decline in place of
   * the coverage response guidance and the envelope's decline examples, and offers no follow-up
   * questions or other senses of the request.
   */
  asksToWriteUserMessage?: boolean;
}

/**
 * A routine shapes this reply: a step's instruction is among its steering, or the answer leads
 * back to the step a parked routine waits on. The routine governs that reply, and a contact
 * routine asks for the very message the visitor wants passed on, so the message-writing decline
 * stays out of it (#1963).
 */
const routineShapesReply = (turn: GroundedAnswerSystemPromptInput): boolean =>
  turn.pendingRoutineStep !== undefined || (turn.steering ?? []).some((rule) => rule.source === "routine");

/**
 * Role-separated prompt parts for one grounded-answer generation. The composer
 * owns static/operator instruction assembly; its caller assigns the dynamic
 * conversation data to the gateway's user prompt.
 */
interface GroundedAnswerPromptResult {
  systemPrompt: string;
  reusableInputBoundary?: ReusableInputBoundary;
  /**
   * Conversation-derived material for the user/data role. It must never be
   * concatenated into systemPrompt because visitor turns and rolling summaries
   * are not operator-authored instructions.
   */
  conversationContextPrompt: string;
  suggestionsExpected: boolean;
}

const joinBlocks = (head: string, block: string): string => (head ? `${head}\n\n${block}` : block);

const formatOfferAlternatives = (
  alternatives: Array<{ label: string; description?: string }> = [],
): string =>
  alternatives
    .map((alternative, index) => {
      const label = alternative.label.trim();
      const description = alternative.description?.trim();
      return description
        ? `${index + 1}. ${label}: ${description}`
        : `${index + 1}. ${label}`;
    })
    .join("\n");

/**
 * The rules the answer prompt renders with bracketed ids, and therefore the only ones
 * a model can attest to. The suggestion block renders its rules without ids, and
 * renders nothing at all when suggestions are off or no context was retrieved, so a
 * rule addressed only to that generator is never attestable. Callers that build an
 * answer side channel narrow through this rather than restating the rule, so the
 * attested set cannot drift from the rendered one.
 */
export const attestableSteering = (steering: SteeringRule[] = []): SteeringRule[] =>
  steeringForSurface(steering, GENERATION_SURFACE.ANSWER);

/**
 * The blocks after the base prompt that read the same on every grounded turn of an agent. The
 * model commits its own coverage verdict as the envelope's head rather than receiving one
 * (#1260), so the head renders on every grounded call. A turn that asks the agent to write the
 * visitor's own message (#1963) swaps the offer-shaped blocks for the message-writing decline:
 * no response guidance that explains a limitation, no decline examples that bridge to other help.
 */
const standingBlocks = (declinesMessageWriting: boolean): string[] => declinesMessageWriting
  ? [
      renderPromptTemplate("chat/answer-coverage-head.md", {}),
      renderPromptTemplate("chat/answer-envelope.md", { decline_examples: "" }),
      renderPromptTemplate("chat/message-writing-decline.md", {}),
    ]
  : [
      renderPromptTemplate("chat/answer-coverage-head.md", {}),
      renderPromptTemplate("chat/answer-coverage-response-guidance.md", {}),
      renderPromptTemplate("chat/answer-envelope.md", {
        decline_examples: `\n\n${renderPromptTemplate("chat/answer-envelope-decline-examples.md", {})}`,
      }),
    ];

export const composeGroundedAnswerSystemPrompt = (
  turn: GroundedAnswerSystemPromptInput,
): GroundedAnswerPromptResult => {
  const declinesMessageWriting = turn.asksToWriteUserMessage === true && !routineShapesReply(turn);
  // A message-writing decline offers nothing in its place, so no other sense of the request either.
  const input = declinesMessageWriting ? { ...turn, retrievalSenseOfferAlternatives: undefined } : turn;
  const suggestionsExpected =
    !declinesMessageWriting &&
    input.suggestedQuestionsEnabled &&
    input.suggestedQuestionsCount > 0 &&
    input.hasRetrievedContexts;

  const base = input.baseSystemPrompt ?? "";
  // Standing blocks first: they read the same on every turn of this agent, so they
  // form the reusable prefix.
  const standing = standingBlocks(declinesMessageWriting).reduce(joinBlocks, base);

  // Turn-specific blocks follow. A photo turn's rules come first, nearest the standing
  // blocks they extend and outside the reusable prefix, so every other turn's prompt is
  // unchanged. Answer steering stays ahead of the follow-up rules, which carry their own
  // suggestion-scoped steering.
  const withPhotoRules = input.photosAttached ? joinBlocks(standing, attachedPhotoRules("grounded")) : standing;
  const steeringBlock = renderSteeringBlock(input.steering ?? [], { includeRuleIds: true });
  const withSteeringRules = steeringBlock ? joinBlocks(withPhotoRules, steeringBlock) : withPhotoRules;
  // Offered only on a turn whose evidence carries pictures, so it stays out of the reusable prefix.
  const withSteering = input.presentHeadOffered
    ? joinBlocks(withSteeringRules, renderPromptTemplate("chat/answer-present-head.md", {}))
    : withSteeringRules;
  const alternatives = formatOfferAlternatives(input.retrievalSenseOfferAlternatives);
  const withTurnBlocks = alternatives
    ? joinBlocks(withSteering, renderPromptTemplate("chat/retrieval-sense-offer.md", {}))
    : withSteering;
  // A parked routine's lead-back shapes the answer's last sentence, so it closes the prompt.
  const withLeadBack = (prompt: string): string =>
    appendRoutineLeadBack(prompt, input.steering ?? [], input.pendingRoutineStep, {
      noSupportHandsOff: input.noSupportHandsOff,
    });
  if (!suggestionsExpected) {
    return resultWithReusablePrefix(standing, withLeadBack(withTurnBlocks), {
      conversationContextPrompt: input.conversationSummary?.trim() || alternatives
        ? renderConversationContextPrompt(input)
        : "",
      suggestionsExpected: false,
    });
  }

  // Rules addressed to the follow-up question generator render inside its own block,
  // where its standing rules are, rather than in the answer steering above it.
  const suggestionSteering = renderSteeringBlock(input.steering ?? [], {
    surface: GENERATION_SURFACE.SUGGESTED_QUESTIONS,
  });
  const suggestionBlock = renderPromptTemplate("chat/answer-suggestions.md", {
    max_suggestions: String(input.suggestedQuestionsCount),
    steering_block: suggestionSteering ? `${suggestionSteering}\n\n` : "",
  });

  return resultWithReusablePrefix(standing, withLeadBack(joinBlocks(withTurnBlocks, suggestionBlock)), {
    conversationContextPrompt: renderConversationContextPrompt(input),
    suggestionsExpected: true,
  });
};

const resultWithReusablePrefix = (
  stableSystemPrefix: string,
  systemPrompt: string,
  dynamic: Omit<GroundedAnswerPromptResult, "systemPrompt" | "reusableInputBoundary">,
): GroundedAnswerPromptResult => ({
  systemPrompt,
  ...dynamic,
  ...(() => {
    const reusableInputBoundary = createReusableInputBoundary({
    stableSystemPrefix,
    dynamicSystemSuffix: systemPrompt.slice(stableSystemPrefix.length),
    });
    return reusableInputBoundary ? { reusableInputBoundary } : {};
  })(),
});

const renderConversationContextPrompt = (input: GroundedAnswerSystemPromptInput): string =>
  renderPromptTemplate("chat/grounded-answer-conversation-context.md", {
    conversation_summary: input.conversationSummary?.trim() || "None",
    recent_turns_json: formatConversationIntentSnapshot(input.conversationIntentSnapshot),
    active_subject: input.conversationIntentSnapshot.activeSubject ?? "None",
    active_goal: input.conversationIntentSnapshot.activeGoal ?? "None",
    retrieval_sense_offer_alternatives: formatOfferAlternatives(input.retrievalSenseOfferAlternatives) || "None",
  });
