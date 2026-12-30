import { notFound } from "../../../shared/domain/errors.js";
import { PUBLIC_ASSISTANT_FALLBACK_NAME } from "../../../shared/domain/responseIdentity.js";
import { applyAgentRevisionSnapshot, materializeAgentFromConfig, type AgentRevision, type InternalAgentConfig } from "../../agents/public.js";
import type { MessageRecord } from "../../../shared/domain/messageRecord.js";
import { RECORDED_ACTION_RESULTS_METADATA_KEY } from "../../../shared/domain/recordedActionResult.js";
import {
  answerSources,
  type FrozenTestValue,
  type TestExecutionHistoryEntry,
  type TrustedTestExecutionRunnerPort,
} from "../../test-execution/public.js";
import { frozenTestValueInput, type ResolvedVariableInput } from "../../context-variables/public.js";
import {
  importTestExecutionReplayContinuation,
  withTestChatAttributeState,
} from "./testExecutionContinuation.js";
import type { WorkbenchReplayInput, WorkbenchReplayResult, WorkbenchReplayRunner } from "./workbenchReplayRunner.js";
import type { ChatBootstrapService } from "./chatBootstrapService.js";
import type { ToolImagePreviewRecorder } from "../../toolImages/contracts/index.js";
import type { AssistantClientContextCapabilities } from "../types/assistantApi.js";
import type { ItemSelection } from "../../../shared/domain/chatInputMetadata.js";
import { readItemSelection, type SelectedItem } from "./replyBlocks/itemSelection.js";
import type { ConversationClassificationService } from "../../contextClassification/public.js";
import { classifyTestChatTurn, testChatAttributeInputs, testChatUsageAttribution, type TestChatAttributeState } from "./testChatClassification.js";

type TestExecutionRunInput = Parameters<TrustedTestExecutionRunnerPort["stream"]>[0];

/** Live, non-versioned agent settings that remain subject to runtime authorization. */
interface TestExecutionLiveAgentConfigReaderPort {
  find(input: { workspaceId: string; agentId: string }): Promise<InternalAgentConfig | null>;
}

/** Re-reads the candidate under its workspace/agent ownership before every execution. */
interface TestExecutionCandidateRevisionReaderPort {
  findRevision(input: { workspaceId: string; agentId: string; revisionId: string }): Promise<AgentRevision | null>;
}

interface TrustedTestExecutionRunnerAdapterOptions {
  replay: Pick<WorkbenchReplayRunner, "stream">;
  liveAgentConfig: TestExecutionLiveAgentConfigReaderPort;
  revisions: TestExecutionCandidateRevisionReaderPort;
  bootstrap?: Pick<ChatBootstrapService, "startConversation">;
  /** Copies the pictures a turn's cards show; without it, Test Chat's cards show none. */
  toolImagePreviews?: ToolImagePreviewRecorder;
  /** Fills the revision's classified attributes after each turn; without it, Test Chat classifies nothing. */
  classifier?: Pick<ConversationClassificationService, "readDefinitions" | "classifyTranscript">;
}

/**
 * What Test Chat renders beside an answer: item lists, in every layout the dashboard draws. A
 * test turn's cards are the ones a visitor whose client declares the same would see.
 */
const TEST_CHAT_CLIENT_CAPABILITIES: AssistantClientContextCapabilities = {
  "reply.blocks": { item_list: { layouts: ["carousel", "grid", "list"] } },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A transcript entry as the chat reads a stored message: an answer keeps what its message stored beside its text, its cards among it. */
const historyMessage = (entry: TestExecutionHistoryEntry, conversationId: string, workspaceId: string): MessageRecord => ({
  id: entry.messageId ?? `${entry.turnId}:${entry.role}:${entry.attemptId}`,
  conversationId,
  workspaceId,
  role: entry.role,
  content: entry.content,
  createdAt: entry.createdAt,
  ...(entry.role === "assistant" && isRecord(entry.messageMetadata) ? { metadata: entry.messageMetadata } : {}),
});

/** What a reply's transcript entry keeps beside its text, read back by {@link historyMessage} on later turns: its cards, and the skill results it told the visitor (#2045). */
const transcriptMetadata = ({ messageReplyBlocks, actionResults }: WorkbenchReplayResult): { messageMetadata?: Record<string, unknown> } =>
  messageReplyBlocks || actionResults?.length
    ? { messageMetadata: { ...messageReplyBlocks, ...(actionResults?.length ? { [RECORDED_ACTION_RESULTS_METADATA_KEY]: actionResults } : {}) } }
    : {};

/**
 * The card a Test Chat message picks, read from the answer in this side's transcript that showed
 * it, exactly as live chat reads a pick from the stored reply. Null when this side holds no such
 * card, such as the other version's in a comparison: the side then runs the message as the card's
 * words, which name the card wherever this side showed the same one.
 */
const pickedItem = (history: readonly MessageRecord[], conversationId: string, selection: ItemSelection): { item: SelectedItem; text: string } | null => {
  const reading = readItemSelection(history.find((message) => message.id === selection.messageId) ?? null, conversationId, selection);
  return reading.ok ? { item: reading.item, text: reading.text } : null;
};

const sampleVariables = (values: readonly FrozenTestValue[], revision: AgentRevision): ResolvedVariableInput[] => values.map((value) => {
  const enablement = revision.snapshot.contextVariableEnablements.find(
    (candidate) => candidate.variableId === value.contextVariableId && candidate.enabled,
  );
  if (!enablement) throw new Error("test_execution_sample_not_enabled_in_candidate");
  return frozenTestValueInput(value, enablement);
});

/**
 * The sole bridge from private test-execution state into the chat engine. It has no
 * production conversation lookup and always selects the safe-test replay profile.
 */
export class TrustedTestExecutionRunnerAdapter implements TrustedTestExecutionRunnerPort {
  constructor(private readonly options: TrustedTestExecutionRunnerAdapterOptions) {}

  async bootstrap(input: {
    workspaceId: string;
    agentId: string;
    candidateRevision: AgentRevision;
    accountId: string | null;
  }): Promise<{ answer: string; messageId: string } | null> {
    if (!this.options.bootstrap) return null;
    const revision = await this.options.revisions.findRevision({
      workspaceId: input.workspaceId, agentId: input.agentId, revisionId: input.candidateRevision.id,
    });
    if (!revision) throw notFound("Agent revision is unavailable for test execution");
    const live = await this.options.liveAgentConfig.find({ workspaceId: input.workspaceId, agentId: input.agentId });
    if (!live) throw notFound("Agent configuration is unavailable for test execution");
    const resolvedAgent = applyAgentRevisionSnapshot(
      materializeAgentFromConfig(live, { agentId: input.agentId, workspaceId: input.workspaceId }),
      revision,
    );
    // Bootstrap needs a presentable identity. The operator title is useful when
    // present; otherwise use the shared neutral display fallback, never a
    // workspace name. This remains private to the immutable test prompt.
    const bootstrapName = resolvedAgent.name.trim()
      || resolvedAgent.internalName?.trim()
      || PUBLIC_ASSISTANT_FALLBACK_NAME;
    const agent = resolvedAgent.name === bootstrapName
      ? resolvedAgent
      : { ...resolvedAgent, name: bootstrapName };
    const greeting = await this.options.bootstrap.startConversation({
      workspaceId: input.workspaceId, agentId: input.agentId, accountId: input.accountId ?? undefined,
      sourceChannel: "authenticated_chat", agentOverride: agent, revisionId: revision.id,
    });
    return greeting ? { answer: greeting.answer, messageId: greeting.bootstrapGreetingId ?? `bootstrap:${revision.id}` } : null;
  }

  async *stream(input: TestExecutionRunInput): ReturnType<TrustedTestExecutionRunnerPort["stream"]> {
    const { replay, revision, attributes } = await this.replayInput(input);
    const replayed = yield* this.options.replay.stream(replay);
    if (!replayed.continuation) {
      throw new Error("test_execution_continuation_missing");
    }
    if (!replayed.messageId) {
      throw new Error("test_execution_message_id_missing");
    }
    // Once the answer is out, as live chat classifies after its turn commits: only then is it known
    // whether the turn held a sensitive slot. A failed replay never starts it.
    const classified = this.options.classifier
      ? await classifyTestChatTurn({
          classifier: this.options.classifier, workspaceId: input.workspaceId, agentId: input.agentId,
          conversationId: input.conversationId, revision, history: input.history, message: replay.query,
          ...(input.userMessageId ? { userMessageId: input.userMessageId } : {}),
          samples: input.testValues, previous: attributes, sensitiveSlotKeys: replayed.sensitiveSlotKeys ?? [],
          attemptId: input.attemptId,
          ...(input.signal ? { signal: input.signal } : {}),
        })
      : null;
    const carried = classified?.state ?? attributes;
    // Written before the answer is returned, so the pictures exist when Test Chat asks for them.
    if (replayed.toolImages?.length) {
      await this.options.toolImagePreviews?.recordPreview({ workspaceId: input.workspaceId, sources: replayed.toolImages });
    }
    return {
      answer: replayed.answer,
      messageId: replayed.messageId,
      // The sources the replayed turn's presentation cites: the same ones live chat stores with this reply.
      ...answerSources(replayed),
      turnTrace: classified && replayed.turnTrace ? { ...replayed.turnTrace, attributes: classified.trace } : replayed.turnTrace,
      continuation: withTestChatAttributeState(replayed.continuation, carried),
      ...(replayed.blocks?.length ? { blocks: replayed.blocks } : {}),
      ...transcriptMetadata(replayed),
    };
  }

  private async replayInput(input: TestExecutionRunInput): Promise<{ replay: WorkbenchReplayInput; revision: AgentRevision; attributes: TestChatAttributeState }> {
    if (input.executionMode !== "safe_test") {
      throw new Error("test_execution_requires_safe_test");
    }
    const [agentConfig, revision] = await Promise.all([
      this.options.liveAgentConfig.find({ workspaceId: input.workspaceId, agentId: input.agentId }),
      this.options.revisions.findRevision({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        revisionId: input.candidateRevision.id,
      }),
    ]);
    if (!agentConfig) throw notFound("Agent is unavailable for test execution");
    if (!revision) throw notFound("Agent revision is unavailable for test execution");

    const continuation = importTestExecutionReplayContinuation(input.continuation, input.conversationId);
    const history = input.history.map((entry) => historyMessage(entry, input.conversationId, input.workspaceId));
    const picked = input.itemSelection ? pickedItem(history, input.conversationId, input.itemSelection) : null;
    const replay: WorkbenchReplayInput = {
      workspaceId: input.workspaceId,
      accountId: input.accountId,
      sourceAgentId: input.agentId,
      conversationId: input.conversationId,
      // The turn's message keeps the id the transcript stores it under, so its trace names it.
      userMessageId: input.userMessageId,
      candidateRevision: revision,
      baselineAgentConfig: agentConfig,
      query: picked?.text ?? input.message,
      ...(picked ? { itemSelection: picked.item } : {}),
      clientContextCapabilities: TEST_CHAT_CLIENT_CAPABILITIES,
      // The operator chatting in Test Chat is the visitor of this turn, so their browser's zone
      // decides today the way a visitor's does, then the workspace's.
      visitorTimeZone: input.userTimeZone,
      history,
      routineStartState: continuation.routineState
        ? (() => {
            const { sessionId: _sessionId, ...state } = continuation.routineState;
            return state;
          })()
        : null,
      pendingClarificationStartState: continuation.pendingClarification
        ? (() => {
            const { sessionId: _sessionId, ...pending } = continuation.pendingClarification;
            return pending;
          })()
        : null,
      directiveStateStartState: continuation.directiveState,
      consentStartState: continuation.consents,
      // The samples, then what the classifier wrote on earlier turns, which a sample overrides.
      preResolvedHostVariables: [
        ...sampleVariables(input.testValues, revision),
        ...testChatAttributeInputs(continuation.attributes.values, input.testValues, revision),
      ],
      executionMode: "safe_test",
      skillEffects: input.skillEffects,
      signal: input.signal,
      // Test Chat is the one caller that reads routine slot values off the trace it gets
      // back (test_chat_turn_trace). Its trace is stored in agent_test_execution_attempts
      // under Test Chat's own retention (90 days by default) — the same store and
      // retention as the rest of the Test Chat transcript, including a "Continue in Test
      // Chat" run seeded from a customer conversation, whose seeded messages are already
      // in that transcript.
      includeSlotValues: true,
      // Metered like live traffic, under the surface Test Chat's answer reservation already uses.
      usageAttribution: testChatUsageAttribution(input.attemptId),
    };
    return { replay, revision, attributes: continuation.attributes };
  }
}
