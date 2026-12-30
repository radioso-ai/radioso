import type {
  PendingRenderableTurn,
  RenderableTurn,
  RoutineGroundedAnswerInput,
  RoutineGroundedAnswerRenderer,
  RoutineStepLookupResult,
  StagedContext,
  TurnOutcome,
} from "@radioso/conversation-contract";
import { z } from "zod";

import { CHAT_TURN_ROUTE } from "../../../../shared/domain/chatTurnRoute.js";
import { directiveAdherenceMetadataOf } from "../../../../shared/domain/directiveAdherence.js";
import { readRetrievalResult, RETRIEVAL_CONTEXT_SKILL_NAME, type RetrievalPipelineResult } from "../../../retrieval/public.js";
import type { AnswerSegment, ChatCitation } from "../../contracts/answerTypes.js";
import type { AppLogger } from "../../../../shared/observability/logger.js";
import { storedReplyBlockSchema, type StoredReplyBlock } from "../../contracts/replyBlocks.js";
import type {
  ChatAnswerPresenter,
  ChatPresentedAnswer,
} from "../chatAnswerPresenter.js";
import type { PresentedReplyBlocks } from "../replyBlocks/replyBlockTurn.js";
import type { SkillTurnStatus } from "../assistantTurnOutcomeTypes.js";
import type { PreparedSession } from "../chatSessionPreparer.js";
import {
  buildRetrievalTurnOutcome,
} from "../retrievalTurnSkill.js";
import {
  getUnstreamedFinalAnswerRemainder,
  TurnOutcomeRendererRegistry,
  type TurnOutcomeRenderer,
  type TurnRenderContext,
  type TurnSkill,
  type TurnStreamResult,
} from "../turnOutcome.js";
import type { ChatSuggestion } from "../../types/chatResponses.js";
import { routinePresentingStepReply, type RoutinePresentingSteps } from "./routinePresentingStepRenderer.js";
import { runRoutineStepLookup, type SearchedRoutineFact, type RoutineStepLookupPorts } from "./routineStepLookup.js";

interface RoutineGroundedAnswerRendererOptions {
  session: PreparedSession;
  turnSkills: readonly TurnSkill[];
  /** Writes a step that shows a skill step's results (#1763); without it, such a step gets its own reply. */
  presentingSteps?: RoutinePresentingSteps;
  /** Expands a streamed answer's planned suggestions the way a whole answer's are expanded. */
  chatAnswerPresenter: Pick<ChatAnswerPresenter, "applyAssistantSuggestions" | "applyActionSuggestions">;
  accountId?: string;
  responseLanguage?: string | Promise<string | undefined>;
  /** The turn's cancellation signal; the grounded answer generates under it. */
  signal?: AbortSignal;
  /** How a chat step's reply searches for a fact; absent, as when the agent has retrieval off, it never asks. */
  lookup?: RoutineStepLookupPorts;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Only a looked-up fact's answer is given a verdict sink that yields. */
const notYielded = (): never => {
  throw new Error("routine_grounded_answer_yielded_without_lookup");
};

/** What a lookup found, as the text a step's own reply quotes. */
const stagedExcerpts = (retrieval: RetrievalPipelineResult): StagedContext => ({
  kind: "skill_result",
  source: RETRIEVAL_CONTEXT_SKILL_NAME,
  data: { contexts: retrieval.contexts.map(({ title, content }) => ({ title, content })) },
});

/** Marks a step reply as the ending of a turn whose retrieval found nothing (#1820). */
const ROUTINE_RETRIEVAL_MISS_KEY = "routineRetrievalMiss";

const retrievalResultFromStagedContext = (
  stagedContext: readonly StagedContext[],
): RetrievalPipelineResult | null => {
  for (let index = stagedContext.length - 1; index >= 0; index -= 1) {
    const staged = stagedContext[index];
    if (!staged || !isRecord(staged.metadata) || !isRecord(staged.metadata.skillMetadata)) {
      continue;
    }
    const result = readRetrievalResult({ metadata: staged.metadata.skillMetadata });
    if (result) {
      return result;
    }
  }
  return null;
};

const withRoutineGrounding = (input: {
  session: PreparedSession;
  retrieval: RetrievalPipelineResult;
  responseLanguage?: string;
  steering: RoutineGroundedAnswerInput["steering"];
}): PreparedSession => {
  const directiveSteering = input.session.directiveSteering ?? { rules: [], matches: [], omissions: [] };
  return {
    ...input.session,
    retrieval: input.retrieval,
    turnRoute: CHAT_TURN_ROUTE.RETRIEVAL,
    ...(input.responseLanguage !== undefined ? { responseLanguage: input.responseLanguage } : {}),
    directiveSteering: {
      ...directiveSteering,
      rules: [...directiveSteering.rules, ...input.steering],
    },
  };
};

/**
 * The turn carries its reply blocks as a client receives them; the stored form the message row
 * keeps rides the metadata, so `presentRoutineRenderableAnswer` restores both, with the pictures a
 * skill's cards show (#1763), which the reply's transaction records.
 */
const toRenderableTurn = (presentation: ChatPresentedAnswer): RenderableTurn => ({
  answer: presentation.answer,
  citations: presentation.citations,
  suggestions: presentation.suggestions,
  ...(presentation.replyBlocks ? { blocks: presentation.replyBlocks.presented } : {}),
  metadata: {
    skillName: presentation.skillName,
    skillOutcome: presentation.skillOutcome,
    skillStatus: presentation.skillStatus,
    answerOutcome: presentation.answerOutcome,
    answerSegments: presentation.answerSegments,
    planningCitations: presentation.planningCitations,
    grounding: presentation.grounding,
    ...directiveAdherenceMetadataOf(presentation.metadata),
    effectiveRetrieval: presentation.effectiveRetrieval,
    ...(presentation.replyBlocks ? { storedReplyBlocks: presentation.replyBlocks.stored } : {}),
    ...(presentation.replyBlocks?.toolImages?.length ? { storedToolImages: presentation.replyBlocks.toolImages } : {}),
    ...(presentation.listedItems ? { storedListedItems: presentation.listedItems } : {}),
  },
});

const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const skillTurnStatuses = new Set<SkillTurnStatus>([
  "active",
  "paused",
  "awaiting_confirmation",
  "awaiting_tool",
  "completed",
  "cancelled",
  "expired",
  "failed",
]);

const optionalSkillTurnStatus = (value: unknown): SkillTurnStatus | undefined =>
  typeof value === "string" && skillTurnStatuses.has(value as SkillTurnStatus)
    ? value as SkillTurnStatus
    : undefined;

const optionalChatCitations = (value: unknown): ChatCitation[] | undefined =>
  Array.isArray(value) ? value as ChatCitation[] : undefined;

const optionalAnswerSegments = (value: unknown): AnswerSegment[] | undefined =>
  Array.isArray(value) ? value as AnswerSegment[] : undefined;

const optionalChatSuggestions = (value: unknown): ChatSuggestion[] | undefined =>
  Array.isArray(value) ? value as ChatSuggestion[] : undefined;

const optionalGrounding = (value: unknown): ChatPresentedAnswer["grounding"] | undefined =>
  value === "grounded" || value === "degraded" ? value : undefined;

const optionalEffectiveRetrieval = (value: unknown): PreparedSession["retrieval"] | undefined =>
  isRecord(value) && Array.isArray(value.contexts) && isRecord(value.diagnostics) && isRecord(value.trace)
    ? value as unknown as PreparedSession["retrieval"]
    : undefined;

/** Where a restore reports reply blocks it drops, and the turn it names: ids only, never a block's text. */
interface RoutineRenderableAnswerRestore {
  logger?: Pick<AppLogger, "warn">;
  conversation: { id: string; workspaceId: string };
}

const storedReplyBlocksSchema = storedReplyBlockSchema.array();
const storedToolImagesSchema = z.array(z.object({ imageId: z.string().min(1), url: z.string().url() }));

/** The pictures the stored cards show, read back from metadata; any other entry is dropped. */
const restoredToolImages = (stored: readonly StoredReplyBlock[], toolImages: unknown): PresentedReplyBlocks["toolImages"] => {
  const shown = new Set(stored.flatMap((block) => block.items.flatMap((item) => (item.image ? [item.image.imageId] : []))));
  const parsed = storedToolImagesSchema.safeParse(toolImages ?? []);
  const kept = parsed.success ? parsed.data.filter((source) => shown.has(source.imageId)) : [];
  return kept.length > 0 ? kept : undefined;
};

/**
 * The turn's reply blocks in both forms. The stored form rides untyped metadata, so it is read
 * through its schema, and each stored block pairs with the presented one at its position, so the
 * two must be as many. Blocks that fail either check are dropped in both forms: the message row
 * never keeps a block the visitor was not shown, nor the other way round.
 */
const restoredReplyBlocks = (
  blocks: RenderableTurn["blocks"],
  stored: unknown,
  toolImages: unknown,
  restore: RoutineRenderableAnswerRestore | undefined,
): PresentedReplyBlocks | undefined => {
  const presented = blocks ?? [];
  const parsed = storedReplyBlocksSchema.safeParse(stored ?? []);
  if (parsed.success && parsed.data.length === presented.length) {
    const images = restoredToolImages(parsed.data, toolImages);
    return presented.length > 0 ? { stored: parsed.data, presented, ...(images ? { toolImages: images } : {}) } : undefined;
  }
  restore?.logger?.warn(
    {
      workspaceId: restore.conversation.workspaceId,
      conversationId: restore.conversation.id,
      blockIds: presented.map((block) => block.id),
    },
    "A routine reply's stored blocks did not match its presented blocks; the reply goes without them",
  );
  return undefined;
};

const presentationFromRenderableTurn = (
  response: RenderableTurn,
  restore: RoutineRenderableAnswerRestore | undefined,
): ChatPresentedAnswer | null => {
  if (!isRecord(response.metadata)) {
    return null;
  }
  const skillName = optionalString(response.metadata.skillName);
  const skillOutcome = optionalString(response.metadata.skillOutcome);
  const skillStatus = optionalSkillTurnStatus(response.metadata.skillStatus);
  if (!skillName || !skillOutcome || !skillStatus) {
    return null;
  }
  const replyBlocks = restoredReplyBlocks(response.blocks, response.metadata.storedReplyBlocks, response.metadata.storedToolImages, restore);
  const listedItems = storedReplyBlockSchema.safeParse(response.metadata.storedListedItems);
  return {
    answer: response.answer,
    ...(optionalChatCitations(response.citations) ? { citations: optionalChatCitations(response.citations) } : {}),
    ...(optionalAnswerSegments(response.metadata.answerSegments)
      ? { answerSegments: optionalAnswerSegments(response.metadata.answerSegments) }
      : {}),
    ...(optionalChatSuggestions(response.suggestions) ? { suggestions: optionalChatSuggestions(response.suggestions) } : {}),
    ...(optionalChatCitations(response.metadata.planningCitations)
      ? { planningCitations: optionalChatCitations(response.metadata.planningCitations) }
      : {}),
    skillName,
    skillOutcome,
    skillStatus,
    ...(optionalString(response.metadata.answerOutcome)
      ? { answerOutcome: optionalString(response.metadata.answerOutcome) as ChatPresentedAnswer["answerOutcome"] }
      : {}),
    ...(optionalGrounding(response.metadata.grounding) ? { grounding: optionalGrounding(response.metadata.grounding) } : {}),
    ...(optionalEffectiveRetrieval(response.metadata.effectiveRetrieval)
      ? { effectiveRetrieval: optionalEffectiveRetrieval(response.metadata.effectiveRetrieval) }
      : {}),
    ...(replyBlocks ? { replyBlocks } : {}),
    ...(listedItems.success ? { listedItems: listedItems.data } : {}),
  };
};

export const presentRoutineRenderableAnswer = (
  presenter: ChatAnswerPresenter,
  response: RenderableTurn,
  restore?: RoutineRenderableAnswerRestore,
): ChatPresentedAnswer => {
  const presented = presentationFromRenderableTurn(response, restore);
  if (presented) {
    return presented;
  }
  // The ending of a turn whose retrieval found nothing is that turn's retrieval miss (#1820),
  // classified as a chat step's decline on the same miss is, so the miss hand-off runs for both.
  if (isRecord(response.metadata) && response.metadata[ROUTINE_RETRIEVAL_MISS_KEY] === true) {
    return presenter.presentRetrievalDeclineAnswer(response.answer, "content_gap");
  }
  // A step reply carries authored chips only when it shows a consent's two choices (#1544).
  const suggestions = optionalChatSuggestions(response.suggestions);
  const answer = presenter.presentRoutineAnswer(response.answer, response.citations);
  return suggestions ? { ...answer, suggestions } : answer;
};

export const createRoutineGroundedAnswerRenderer = (
  options: RoutineGroundedAnswerRendererOptions,
): RoutineGroundedAnswerRenderer => {
  /** The retrieval answer for the step: the grounded session, its outcome, and the renderer that writes it. */
  const grounded = async (input: RoutineGroundedAnswerInput, retrieval: RetrievalPipelineResult, found?: SearchedRoutineFact) => {
    const responseLanguage = await options.responseLanguage;
    const groundedSession = withRoutineGrounding({
      session: options.session,
      retrieval,
      responseLanguage,
      steering: input.steering,
    });
    // A looked-up fact is answered as the question the lookup asked. The routine still owns the
    // turn, so the answer is not told a miss hands the conversation off.
    const session = found
      ? { ...groundedSession, effectiveQuery: found.query, agent: { ...groundedSession.agent, handoffOnRetrievalMiss: false } }
      : groundedSession;
    const coverageVerdict = found?.coverageVerdict(() => session);
    const outcome = buildRetrievalTurnOutcome(session);
    const renderer = options.turnSkills
      .map((skill) => skill.renderer)
      .find((candidate) => candidate.supports(outcome));
    if (!renderer) {
      throw new Error("routine_grounded_renderer_missing_retrieval_turn_renderer");
    }
    const context: TurnRenderContext = {
      session,
      query: session.effectiveQuery ?? session.userMessage.content,
      accountId: options.accountId,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(coverageVerdict ? { coverageVerdict } : {}),
    };
    return { session, outcome, renderer, context };
  };
  const finish = (session: PreparedSession, presentation: ChatPresentedAnswer): RenderableTurn =>
    toRenderableTurn({ ...presentation, effectiveRetrieval: session.retrieval });

  /**
   * A streamed answer settles with its question suggestions still planned; they are expanded,
   * and action suggestions added, exactly as a whole answer's are.
   */
  const withSuggestions = async (session: PreparedSession, result: TurnStreamResult): Promise<ChatPresentedAnswer> => {
    if (result.suggestions.mode !== "assistant") {
      return result.finalPresentation;
    }
    const presenter = options.chatAnswerPresenter;
    const withQuestions = presenter.applyAssistantSuggestions(session, result.finalPresentation, result.suggestions.planned);
    return presenter.applyActionSuggestions(session, withQuestions);
  };

  /**
   * A step's reply from a skill's own renderer, whole or streamed, settled as a whole answer is.
   * `yielded` is what it settles to when its coverage verdict yielded it, before any of its text.
   */
  const reply = <TYielded>(
    build: () => Promise<{ session: PreparedSession; outcome: TurnOutcome; renderer: TurnOutcomeRenderer; context: TurnRenderContext }>,
    settle: (session: PreparedSession, presentation: ChatPresentedAnswer) => RenderableTurn,
    yielded: () => TYielded,
  ): { render(): Promise<RenderableTurn | TYielded>; stream(): AsyncGenerator<string, RenderableTurn | TYielded> } => ({
    async render() {
      const { session, outcome, renderer, context } = await build();
      const presentation = await renderer.render(outcome, context);
      return presentation.yielded ? yielded() : settle(session, presentation);
    },
    // The renderer's own stream, so a retrieval answer's coverage head reader and citation gate
    // decide what reaches the visitor, streamed as on the whole path.
    async *stream() {
      const { session, outcome, renderer, context } = await build();
      const result = yield* new TurnOutcomeRendererRegistry([renderer]).stream(outcome, context);
      if (result.yielded) {
        return yielded();
      }
      // A bounded decline or a zero-evidence answer arrives only on the settled presentation.
      const remainder = getUnstreamedFinalAnswerRemainder(result);
      if (remainder) {
        yield remainder;
      }
      return settle(session, await withSuggestions(session, result));
    },
  });

  // Which reply the step gets is read off the staged context alone; the answer is generated
  // only when the reply is rendered or streamed. A step that shows a skill step's results
  // (#1763) is written from them on the turn they are staged; otherwise a step grounds on a
  // staged retrieval. An ending on a retrieval that found nothing has nothing to ground: a
  // decline is the wrong reply for the message that ends the flow, so the step reply writes it
  // from the ending and what the run did, and is marked as the turn's retrieval miss (#1820).
  const prepare = (input: RoutineGroundedAnswerInput): PendingRenderableTurn | null => {
    const presenting = routinePresentingStepReply(options, input);
    if (presenting) {
      return reply(async () => {
        const context = await presenting.context();
        return { session: context.session, outcome: presenting.outcome, renderer: presenting.renderer, context };
      }, (_session, presentation) => {
        presenting.settled(presentation);
        return toRenderableTurn(presentation);
      }, notYielded);
    }
    const retrieval = retrievalResultFromStagedContext(input.turn.stagedContext);
    if (!retrieval || endsOnRetrievalMiss(input, retrieval)) {
      return null;
    }
    return reply(() => grounded(input, retrieval), finish, notYielded);
  };
  const { lookup: lookupPorts } = options;
  const lookUp: RoutineGroundedAnswerRenderer["lookUp"] = lookupPorts
    ? async (input, lookup) => {
      const found = await runRoutineStepLookup({
        session: options.session,
        ports: lookupPorts,
        responseLanguage: await options.responseLanguage,
        ...(input.sensitive ? { sensitive: input.sensitive } : {}),
        signal: options.signal,
      }, lookup);
      if (!found) {
        return null;
      }
      return found.retrieval.contexts.length === 0
        ? {}
        : { excerpts: stagedExcerpts(found.retrieval), reply: reply(() => grounded(input, found.retrieval, found), finish, () => null) };
    }
    : undefined;
  return {
    prepare,
    ...(lookUp ? { lookUp } : {}),
    async render(input) {
      return (await prepare(input)?.render()) ?? null;
    },
    // An ending that already passes the request on (a notice, an export, a webhook) is no miss to
    // hand off: marked one, the turn would notify the team twice and give the conversation to a person.
    stepReplyMetadata(input) {
      const retrieval = retrievalResultFromStagedContext(input.turn.stagedContext);
      return retrieval && endsOnRetrievalMiss(input, retrieval) && input.ending?.requestPassedOn !== true
        ? { [ROUTINE_RETRIEVAL_MISS_KEY]: true }
        : undefined;
    },
  };
};

/** Whether the step is an ending on a turn whose staged retrieval found nothing (#1820). */
const endsOnRetrievalMiss = (input: RoutineGroundedAnswerInput, retrieval: RetrievalPipelineResult): boolean =>
  input.step.kind === "terminal" && retrieval.contexts.length === 0;
