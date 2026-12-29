import { randomUUID } from "node:crypto";

import type { ConversationRepositoryPort } from "../src/db/repositories/conversationRepository.js";
import type { MessageRecord, MessageRepositoryPort } from "../src/shared/domain/messageRecord.js";
import { RECORDED_ACTION_RESULTS_METADATA_KEY } from "../src/shared/domain/recordedActionResult.js";
import type { InternalAgentConfig } from "../src/modules/agents/public.js";
import type { ChatAnswerPort, ChatReviewResult } from "../src/modules/chat/contracts/index.js";
import type { ChunkRepositoryPort } from "../src/modules/documents/contracts/index.js";
import { publishedDraftReply } from "../src/modules/chat/services/reviewDraft.js";
import type {
  WorkbenchReplayInput,
  WorkbenchReplayResult,
  WorkbenchReplayRunner,
} from "../src/modules/chat/services/workbenchReplayRunner.js";
import {
  conversationQualityCaseTurnText,
  passageAssertionDocumentIds,
  type ConversationQualityCase,
  type ConversationQualityObservedOutput,
  type ConversationQualityRunnerPort,
  type VoiceTurnObservation,
} from "../src/modules/eval/suite/index.js";
import type { VoiceTurnEvent, VoiceTurnInput, VoiceTurnPort } from "../src/modules/voiceChannel/domain.js";

/**
 * Maps a WorkbenchReplayRunner result into the eval domain's observed-output shape that
 * the suite scorer understands. This is the single translation point between "how a turn
 * is produced" (chat) and "how a turn is scored" (eval), kept out of the pure suite core
 * so that core never depends on chat internals.
 */
export const observedOutputFromReplayResult = (
  result: WorkbenchReplayResult,
): ConversationQualityObservedOutput => ({
  retrievedChunks: result.resolvedConfig.retrievedChunks.map((chunk) => ({ ...chunk })),
  answer: result.answer,
  citations: result.citations,
  answerSegments: result.answerSegments,
  ...(result.blocks ? { replyBlocks: result.blocks } : {}),
  groundingSummary: result.groundingSummary,
  groundingVerdict: result.groundingSummary?.verdict,
  turnTrace: result.turnTrace,
});

export interface ReplayContext {
  workspaceId: string;
  agentId: string;
  accountId?: string | null;
  baselineAgentConfig: InternalAgentConfig;
  /** Where a passage assertion's document texts are read from; a run without it reads none. */
  passages?: DocumentPassagePages;
}

/** A document's passages, a page at a time, as the chunk store lists them. */
export type DocumentPassagePages = Pick<ChunkRepositoryPort, "listPageForDocument">;

const PASSAGE_PAGE_SIZE = 50;

/** Every passage text of the named documents, by chunk id, for the case's passage assertions. */
const readPassageTexts = async (
  pages: DocumentPassagePages,
  workspaceId: string,
  documentIds: readonly string[],
): Promise<Record<string, string>> => {
  const texts: Record<string, string> = {};
  for (const documentId of documentIds) {
    let startChunkIndex: number | null = 0;
    while (startChunkIndex !== null) {
      const page = await pages.listPageForDocument({ documentId, workspaceId, startChunkIndex, limit: PASSAGE_PAGE_SIZE });
      for (const chunk of page?.chunks ?? []) {
        texts[chunk.id] = chunk.content;
      }
      startChunkIndex = page?.nextChunkIndex ?? null;
    }
  }
  return texts;
};

/**
 * Turns a committed case into the runner's input: prior turns become replayed history
 * records with the action results they recorded, any seeded routine position is passed
 * through so the agent resumes mid-routine, and a routine invocation rides beside its
 * rendered text so the turn admits the named routine directly. The ephemeral conversation id is injected by the
 * runner, so the history records only need a stable placeholder.
 */
export const buildReplayInput = (
  evalCase: ConversationQualityCase,
  context: ReplayContext,
): WorkbenchReplayInput => {
  const history: MessageRecord[] = (evalCase.history ?? []).map((turn, index) => ({
    id: `cq-history-${index}`,
    conversationId: "cq-replay",
    workspaceId: context.workspaceId,
    role: turn.role,
    content: turn.content,
    createdAt: new Date(0),
    ...(turn.actionResults ? { metadata: { [RECORDED_ACTION_RESULTS_METADATA_KEY]: turn.actionResults } } : {}),
  }));

  return {
    workspaceId: context.workspaceId,
    accountId: context.accountId ?? null,
    executionMode: "live" as const,
    sourceAgentId: context.agentId,
    baselineAgentConfig: context.baselineAgentConfig,
    agentConfigOverride: evalCase.agentConfigOverride,
    query: conversationQualityCaseTurnText(evalCase),
    routineInvocation: evalCase.routineInvocation ?? null,
    history,
    pageContext: evalCase.pageContext,
    clientContextCapabilities: evalCase.clientContextCapabilities,
    routineStartState: evalCase.routineStartState ?? null,
  };
};

/**
 * Adapts a composed WorkbenchReplayRunner into the suite's narrow runner port.
 */
export const createWorkbenchReplayRunnerPort = (
  runner: Pick<WorkbenchReplayRunner, "run">,
  context: ReplayContext,
): ConversationQualityRunnerPort => ({
  async run(evalCase) {
    const result = await runner.run(buildReplayInput(evalCase, context));
    const observed = observedOutputFromReplayResult(result);
    const documentIds = passageAssertionDocumentIds(evalCase.assertions);
    if (!context.passages || documentIds.length === 0) {
      return observed;
    }
    return { ...observed, passageTexts: await readPassageTexts(context.passages, context.workspaceId, documentIds) };
  },
});

/** What a review case needs from the composed stack: the stores the email channel records into, and the review turn. */
export interface ReviewTurnStack {
  chat: Pick<ChatAnswerPort, "review">;
  conversations: Pick<ConversationRepositoryPort, "create">;
  messages: Pick<MessageRepositoryPort, "create" | "listByConversationId">;
}

export interface ReviewContext {
  workspaceId: string;
  agentId: string;
  /** The agent's published revision: a review turn runs what the email channel serves, not the draft. */
  agentRevisionId: string;
}

/**
 * A review turn as the suite scores it. The grounding verdict is read back from the draft's
 * presentation the way publishing reads it, the coverage verdict from the review facts, and the
 * persisted-reply count is what the conversation gained while the turn ran. A review turn
 * carries no retrieval trace, so it reports no retrieved chunks.
 */
const observedOutputFromReviewResult = (
  result: ChatReviewResult,
  context: { workspaceId: string; persistedAssistantMessageCount: number },
): ConversationQualityObservedOutput => {
  if (result.kind === "human_owned") {
    return { retrievedChunks: [], error: { message: "A person owns the conversation, so no review turn ran." } };
  }
  const draft = result.kind === "draft"
    ? publishedDraftReply({ workspaceId: context.workspaceId, conversationId: result.conversationId, draft: result.draft })
    : null;
  const coverage = result.facts.answerCoverage;
  return {
    retrievedChunks: [],
    ...(draft ? { answer: draft.content } : {}),
    ...(draft?.grounding ? { groundingVerdict: draft.grounding.verdict } : {}),
    reviewTurn: {
      answerCoverage: coverage
        ? { availability: coverage.availability, ...(coverage.coverage ? { coverage: coverage.coverage } : {}) }
        : null,
      persistedAssistantMessageCount: context.persistedAssistantMessageCount,
    },
  };
};

/**
 * Drives `review` cases the way the email channel does: the case's history and then its query are
 * recorded on a new email conversation pinned to the published revision, and `ChatService.review()`
 * answers that recorded message as a draft. The conversation is the case's alone, so the
 * assistant messages it gains while the turn runs are the replies the turn persisted.
 */
export const createReviewTurnRunnerPort = (
  stack: ReviewTurnStack,
  context: ReviewContext,
): Required<Pick<ConversationQualityRunnerPort, "review">> => {
  const assistantMessageCount = async (conversationId: string): Promise<number> =>
    (await stack.messages.listByConversationId(context.workspaceId, conversationId))
      .filter((message) => message.role === "assistant").length;

  return {
    async review(evalCase) {
      const conversation = await stack.conversations.create({
        workspaceId: context.workspaceId,
        agentId: context.agentId,
        agentRevisionId: context.agentRevisionId,
        sourceChannel: "email",
      });
      const history = evalCase.history ?? [];
      for (const turn of history) {
        await stack.messages.create({ conversationId: conversation.id, workspaceId: context.workspaceId, ...turn });
      }
      const request = await stack.messages.create({
        conversationId: conversation.id,
        workspaceId: context.workspaceId,
        role: "user",
        content: conversationQualityCaseTurnText(evalCase),
      });
      const before = await assistantMessageCount(conversation.id);
      const result = await stack.chat.review({
        workspaceId: context.workspaceId,
        agentId: context.agentId,
        conversationId: conversation.id,
        existingUserMessageId: request.id,
        historyWindow: { maxMessages: history.length },
      });
      return observedOutputFromReviewResult(result, {
        workspaceId: context.workspaceId,
        persistedAssistantMessageCount: (await assistantMessageCount(conversation.id)) - before,
      });
    },
  };
};

/**
 * Observes one voice turn's port events the way the suite scores them: whether a bridge line
 * went out, the outcome the turn closed with, and the elapsed ms to the turn's first speech,
 * timed around the port call (the turn policy times the same instant for its own metrics, which
 * this does not read — see {@link VoiceTurnObservation}). The turn limit has no event of its own
 * on this stream, so a turn whose whole spoken text is exactly the fixture's configured fallback
 * line is read as the limit having fired; `fallbackLine` is that fixture string, not a pattern.
 */
export const observeVoiceTurn = async (
  events: AsyncIterable<VoiceTurnEvent>,
  fallbackLine: string,
): Promise<VoiceTurnObservation> => {
  const startedAt = Date.now();
  let bridged = false;
  let outcomeKind: VoiceTurnObservation["outcomeKind"] = null;
  let firstSpeechMs: number | null = null;
  let spokenText = "";
  for await (const event of events) {
    if (event.type === "bridge") {
      bridged = true;
    } else if (event.type === "speech") {
      firstSpeechMs ??= Date.now() - startedAt;
      spokenText += event.text;
    } else if (event.type === "outcome") {
      outcomeKind = event.outcome.kind;
    }
  }
  return { bridged, turnLimitReached: spokenText === fallbackLine, outcomeKind, firstSpeechMs };
};

export interface VoiceEvalContext {
  workspaceId: string;
  agentId: string;
  /** The session's vendor tag, matching how the completions route labels a caller's dialect. */
  vendor: string;
  /** The agent's configured fallback line; see {@link observeVoiceTurn}. */
  fallbackLine: string;
}

/**
 * Adapts a composed `VoiceTurnPort` into the suite's narrow runner port: drives a voice case's
 * `query` as one caller utterance and scores the turn policy's own behaviour, never the chat
 * reply's content. A case without `voiceTurn` has no utterance to script a scenario around, so
 * it is a caller error, not a runtime one to degrade quietly.
 */
export const createVoiceTurnRunnerPort = (
  voiceTurns: Pick<VoiceTurnPort, "runTurn">,
  context: VoiceEvalContext,
): ConversationQualityRunnerPort => ({
  async run(evalCase) {
    if (!evalCase.voiceTurn) {
      throw new Error(`Case "${evalCase.id}" carries no voiceTurn script; it cannot run through the voice port.`);
    }
    // A fresh session key per call, not per case: a sampled run calls `run()` once per
    // sample, and a shared key would bind every sample of one case to the same session and
    // so the same conversation — the second sample would see the first's history, including
    // any hand-off the routine will not reactivate (`reentryMode: "once_per_conversation"`).
    const input: VoiceTurnInput = {
      session: {
        workspaceId: context.workspaceId,
        agentId: context.agentId,
        vendor: context.vendor,
        sessionKey: `cq-voice-${evalCase.id}-${randomUUID()}`,
      },
      transport: "web",
      utterance: conversationQualityCaseTurnText(evalCase),
      streamsSpeech: true,
    };
    const events = voiceTurns.runTurn(input, new AbortController().signal);
    const voiceTurn = await observeVoiceTurn(events, context.fallbackLine);
    return { retrievedChunks: [], voiceTurn };
  },
});
