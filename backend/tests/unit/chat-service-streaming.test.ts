import { describe, expect, it, vi } from "vitest";

import type {
  ConversationCoverageReactionRecorder,
  ConversationEngine,
  ConversationRoutineDecisionResult,
  RoutineState,
} from "@radioso/conversation-contract";
import { createConversationEngine } from "@radioso/conversation-engine";
import {
  BlankChatAnswerError,
  ChatTurnDisconnectAbortError,
  ChatTurnSupersededError,
  ChatService,
  ModelChatGateway,
  type ChatGateway,
  type ChatServiceOptions,
  type ChatStreamEvent,
} from "../../src/modules/chat/services/chatService.js";
import { COMPLETION_NOTIFY_ACTION_TYPE, HANDOFF_NOTIFY_ACTION_TYPE } from "../../src/modules/chat/services/routines/contactRoutine.js";
import { APPROVAL_REQUEST_ACTION_TYPE } from "../../src/modules/chat/services/actions/approvalRequestActionHandler.js";
import { SKILL_TURN_OUTCOME } from "../../src/modules/chat/services/assistantTurnOutcomeTypes.js";
import {
  buildChatTurnRuntime,
  type ChatTurnRuntimeDependencies,
} from "../../src/modules/chat/services/chatTurnRuntime.js";
import { RetrievalTurnController } from "../../src/modules/chat/services/retrievalTurnDispatch.js";
import type { SkillOutcomeCapabilityProvider } from "../../src/modules/chat/services/chatAnswerPresenter.js";
import {
  MissingFallbackReplyComposer,
  ModelFallbackReplyComposer,
  type FallbackReplyComposer,
} from "../../src/modules/chat/services/fallbackReplyComposer.js";
import { SUGGESTIONS_SENTINEL } from "../../src/modules/chat/services/groundedAnswerEnvelope.js";
import {
  createAuditService,
  InMemoryAuditEventRepository,
  InMemoryAgentRepository,
  InMemoryConversationRepository,
  InMemoryMessageRepository,
  pinExistingConversationsToPublishedRevisions,
  publishedRevisionResolverFixture,
} from "../support/fakes.js";
import type { ConversationOwnershipRecord } from "../../src/modules/handoff/public.js";
import {
  RoutineSkillExecutorDispatcher,
  StaticRoutineSkillResolver,
} from "../../src/modules/routines/skillDispatcher.js";
import type { PendingDecisionRecord } from "../../src/db/repositories/pendingDecisionRepository.js";
import { ModelInferencePipelineService } from "../../src/shared/infra/llm/modelInferencePipeline.js";
import { LlmResponseLanguageDetector } from "../../src/shared/services/responseLanguageDetector.js";
import { LlmHandoffWaitingMessageGenerator } from "../../src/shared/services/handoffWaitingMessageGenerator.js";
import { ChatActionSuggestionRegistry } from "../../src/modules/chat/services/actionSuggestions/chatActionSuggestionRegistry.js";
import { ChatActionSuggestionService } from "../../src/modules/chat/services/actionSuggestions/chatActionSuggestionService.js";
import { ChatSessionPreparer } from "../../src/modules/chat/services/chatSessionPreparer.js";
import { sendChatSse } from "../../src/app/http/presenters/chatPresenter.js";
import { streamWithUsage } from "../../src/shared/infra/llm/providerStreaming.js";
import type { TextGenerationClient } from "../../src/shared/infra/llm/providerTypes.js";
import type { ModelUsageEvent, UsageEventRecorder } from "../../src/shared/domain/usageEventRecorder.js";
import {
  createRouteScopedDirectiveSteering,
} from "../../src/modules/chat/services/routeScopedDirectiveSteering.js";
import { DefaultAllowCapabilityPolicy } from "../../src/shared/domain/capabilityPolicy.js";
import type {
  Directive,
  DirectiveFiringState,
  DirectiveStateStore,
} from "../../src/modules/directives/public.js";

const createUncommittedSseResponse = () => {
  const writes: string[] = [];
  const response = {
    headersSent: false,
    writableEnded: false,
    on: vi.fn(),
    status: vi.fn(function (this: unknown) {
      return this;
    }),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(function (this: { headersSent: boolean }) {
      this.headersSent = true;
    }),
    write: vi.fn((chunk: string) => {
      writes.push(chunk);
    }),
    end: vi.fn(function (this: { writableEnded: boolean }) {
      this.writableEnded = true;
    }),
  };
  return { response, writes };
};

const assertionManifest = (answer: string): number[][] =>
  [...answer.matchAll(/(?:\[\[(?:\d+|\?)\]\])+/g)].flatMap((group) => {
    if (group[0] === "[[?]]") {
      return [[]];
    }
    return [[...group[0].matchAll(/\[\[(\d+)\]\]/g)].map((match) => Number(match[1]))];
  });

// A sentinel-delimited tail never carries a head (the answer text already
// streamed before it arrives), but the tail's own v2 validity still requires
// coverage/requestFocus (#1260); this default is a placeholder verdict, not
// something these tests assert on.
const envelopeTail = (answer: string, suggestions: unknown[] = []): string =>
  JSON.stringify({
    v: 2,
    coverage: "answered_sufficient_evidence",
    requestFocus: "the streamed answer",
    outcome: "answer",
    claims: assertionManifest(answer),
    suggestions,
    grounding: "degraded",
  });

const envelope = (answer: string, suggestions: unknown[]): string =>
  `${answer}\n${SUGGESTIONS_SENTINEL}\n${envelopeTail(answer, suggestions)}`;

const groundingEnvelope = (
  answer: string,
  grounding: "grounded" | "degraded",
  suggestions: unknown[] = [],
): string => `${answer}\n${SUGGESTIONS_SENTINEL}\n${JSON.stringify({
  v: 2,
  coverage: "answered_sufficient_evidence",
  requestFocus: "the streamed answer",
  outcome: "answer",
  claims: grounding === "degraded" && !answer.includes("[[?]]")
    ? [...assertionManifest(answer), []]
    : assertionManifest(answer),
  suggestions,
  grounding: "degraded",
})}`;

const groundedSkillCapabilities: SkillOutcomeCapabilityProvider = {
  supportsGroundedAnswer: () => true,
};

const focusedGroundedMiss = "I couldn't find supporting material for that in your workspace documents. If you'd like, try asking about a topic that's covered there.";

const fallbackReplyComposer: FallbackReplyComposer = {
  async composeNoContext() {
    return { text: focusedGroundedMiss, declineReason: "content_gap" };
  },
};

const outOfScopeReplyComposer: FallbackReplyComposer = {
  async composeNoContext() {
    return { text: "That's outside what I can help with.", declineReason: "out_of_scope" };
  },
};

const preEngineResponseLanguageDetector = (
  inference: ModelInferencePipelineService,
): NonNullable<ChatServiceOptions["responseLanguageDetector"]> => {
  const detector = new LlmResponseLanguageDetector(inference);
  return {
    async detect(input) {
      const result = await detector.detect(input);
      // Model-call attribution uses millisecond timestamps. Let the completed
      // pre-engine call fall strictly before the engine stages created next.
      await new Promise<void>((resolve) => setTimeout(resolve, 2));
      return result;
    },
  };
};

const humanOwnedRecord = (conversationId: string): ConversationOwnershipRecord => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    conversationId,
    workspaceId: "workspace-1",
    state: "human_owned",
    ownerAccountId: "account-1",
    ownerUserId: "user-1",
    ownerProfile: null,
    ownerStoredLabel: "Operator",
    reason: "operator_takeover",
    version: 1,
    takenOverAt: now,
    createdAt: now,
    updatedAt: now,
  };
};

// Bridges the legacy positional construction used across these streaming tests to
// the options-object ChatService API. Production wiring (dependencyBuilders) passes
// options directly and injects the runtime; here we assemble it from the same
// gateway / fallback / capabilities the positional form supplied.
const makeChatService = (
  conversationRepository: ChatServiceOptions["conversationRepository"],
  messageRepository: ChatServiceOptions["messageRepository"],
  retrievalTurn: ChatServiceOptions["retrievalTurn"],
  chatGateway: ChatServiceOptions["chatGateway"],
  auditService: ChatServiceOptions["auditService"],
  fallbackReplyComposer: ChatTurnRuntimeDependencies["fallbackReplyComposer"] = new MissingFallbackReplyComposer(),
  productAnalyticsService?: ChatServiceOptions["productAnalyticsService"],
  workspaceRepository?: ChatServiceOptions["workspaceRepository"],
  usageLimitPolicy?: ChatServiceOptions["usageLimitPolicy"],
  agentService?: ChatServiceOptions["agentService"],
  _retiredPublicChatActionAdvertiser?: unknown,
  chatActionSuggestionService?: ChatTurnRuntimeDependencies["chatActionSuggestionService"],
  skillOutcomeCapabilities: ChatTurnRuntimeDependencies["skillOutcomeCapabilities"] = {
    supportsGroundedAnswer: () => false,
  },
  directiveSteering?: ChatServiceOptions["directiveSteering"],
  selectionStrategy?: ChatServiceOptions["selectionStrategy"],
  // The engine is the only turn path now; default to a real one so every streaming
  // test exercises it, matching production composition.
  conversationEngine: ChatServiceOptions["conversationEngine"] = createConversationEngine(),
  routine?: {
    routineStore: ChatServiceOptions["routineStore"];
    routineProvider: ChatServiceOptions["routineProvider"];
    actionOutbox?: ChatServiceOptions["actionOutbox"];
    suspendedRoutineReader?: ChatServiceOptions["suspendedRoutineReader"];
    assistantTurnPersistence?: ChatServiceOptions["assistantTurnPersistence"];
    responseLanguageDetector?: ChatServiceOptions["responseLanguageDetector"];
  },
  turnRouter: ChatServiceOptions["turnRouter"] = {
    async classify(input) {
      const normalized = input.query.toLowerCase().trim();
      const identity =
        normalized.includes("who are you") ||
        normalized.includes("your name") ||
        normalized.includes("what do you do") ||
        normalized.includes("what you do");
      const direct =
        identity ||
        normalized.startsWith("thanks") ||
        normalized === "i need help" ||
        ["thank you", "ok", "okay", "got it", "hello", "hi"].includes(normalized);
      return { route: direct ? "direct" : "retrieval", framing: { isIdentityQuestion: identity } };
    },
  },
  conversationOwnershipReader?: ChatServiceOptions["conversationOwnershipReader"],
  handoffWaitingMessageGenerator?: ChatServiceOptions["handoffWaitingMessageGenerator"],
  turnInterpreter?: ChatServiceOptions["turnInterpreter"],
  retrievalSenseDetector?: ChatServiceOptions["retrievalSenseDetector"],
  responseLanguageDetector?: ChatServiceOptions["responseLanguageDetector"],
  clarification?: {
    clarifier: NonNullable<ChatServiceOptions["clarifier"]>;
    clarificationStore: NonNullable<ChatServiceOptions["clarificationStore"]>;
  },
  coverageHeadRecorder?: ChatServiceOptions["coverageHeadRecorder"],
): ChatService => {
  if (conversationRepository instanceof InMemoryConversationRepository) {
    pinExistingConversationsToPublishedRevisions(conversationRepository);
  }
  return new ChatService({
    conversationRepository,
    messageRepository,
    retrievalTurn,
    chatGateway,
    auditService,
    turnRuntime: buildChatTurnRuntime({
      chatGateway,
      fallbackReplyComposer,
      chatActionSuggestionService,
      skillOutcomeCapabilities,
    }),
    productAnalyticsService,
    workspaceRepository,
    usageLimitPolicy,
    agentService,
    agentRevisionRuntimeResolver: publishedRevisionResolverFixture(),
    directiveSteering,
    selectionStrategy,
    turnRouter,
    turnInterpreter,
    conversationEngine,
    routineStore: routine?.routineStore,
    routineProvider: routine?.routineProvider,
    suspendedRoutineReader: routine?.suspendedRoutineReader,
    conversationOwnershipReader,
    handoffWaitingMessageGenerator,
    retrievalSenseDetector,
    responseLanguageDetector: responseLanguageDetector ?? routine?.responseLanguageDetector,
    clarifier: clarification?.clarifier,
    clarificationStore: clarification?.clarificationStore,
    actionOutbox: routine?.actionOutbox,
    assistantTurnPersistence: routine?.assistantTurnPersistence,
    coverageHeadRecorder,
  });
};

const asChatActivityPipeline = (pipeline: Record<string, unknown>) => {
  if (
    typeof pipeline.interpret === "function"
    && typeof pipeline.runInterpreted === "function"
    && typeof pipeline.runWithoutRetrieval === "function"
  ) {
    return pipeline;
  }

  if (typeof pipeline.run !== "function") {
    return pipeline;
  }

  return {
    ...pipeline,
    async interpret(input: {
      workspaceId: string;
      query: string;
      history: unknown[];
      responseIdentity?: unknown;
      responseBehaviorEnabled?: boolean;
      metadataFilter?: Record<string, unknown>;
    }) {
      return {
        request: input,
        traceStartedAtMs: Date.now(),
        context: {
          startedAt: Date.now(),
          durationMs: 1,
          result: {
            request: input,
            settings: {
              workspaceId: input.workspaceId,
              queryRewriteEnabled: true,
              semanticRewriteInstructions: "",
              lexicalRewriteInstructions: "",
              suggestedQuestionsEnabled: true,
              suggestedQuestionsCount: 3,
              rerankEnabled: false,
              vectorTopK: 20,
              similarityThreshold: 0.1,
              rerankTopK: 5,
              citationDisplayEnabled: true,
              customInstruction: "",
              metadataRules: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            contextWindow: {
              selectedMessages: [],
              truncated: false,
              selectionReason: "full-history",
            },
          },
        },
        interpretation: {
          startedAt: Date.now(),
          durationMs: 1,
          result: {
          },
        },
      };
    },
    async runInterpreted(interpretation: { request: unknown }) {
      return (pipeline.run as (input: unknown) => unknown)(interpretation.request);
    },
    async runWithoutRetrieval() {
      throw new Error("runWithoutRetrieval should not be used for retrieval turns");
    },
  };
};

describe("chat service streaming", () => {
  const createUsageLimitPolicy = () => {
    const reservation = {
      commit: vi.fn(async () => {}),
      release: vi.fn(async () => {}),
    };
    const usageLimitPolicy: NonNullable<ChatServiceOptions["usageLimitPolicy"]> = {
      reserveAnswer: vi.fn(async () => reservation),
      reserveDocument: vi.fn(async () => reservation),
      reserveIndexedStorage: vi.fn(async () => reservation),
      reserveMonthlyIndexedContent: vi.fn(async () => reservation),
      recordVoiceTime: vi.fn(async () => {}),
    };
    return { usageLimitPolicy, reservation };
  };

  it("observes first-answer latency once with bounded route and delivery labels", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const observeHistogram = vi.fn();
    const chatGateway: ChatGateway = {
      async answer() {
        return "Hello there.";
      },
      async *streamAnswer() {
        yield "Hello ";
        yield "there.";
      },
    };
    const service = new ChatService({
      conversationRepository,
      messageRepository,
      retrievalTurn: new RetrievalTurnController(asChatActivityPipeline(
        createIntentRoutedNoContextPipeline({ query: "hello" }),
      ) as never),
      chatGateway,
      auditService,
      turnRuntime: buildChatTurnRuntime({
        chatGateway,
        fallbackReplyComposer,
        skillOutcomeCapabilities: groundedSkillCapabilities,
        metrics: { incrementCounter: vi.fn(), observeHistogram },
      }),
      turnRouter: {
        async classify() {
          return { route: "direct" as const, framing: { isIdentityQuestion: false } };
        },
      },
      conversationEngine: createConversationEngine(),
      agentRevisionRuntimeResolver: publishedRevisionResolverFixture(),
    });

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "hello",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.filter((event) => event.type === "chunk")).toHaveLength(2);
    expect(observeHistogram).toHaveBeenCalledTimes(1);
    expect(observeHistogram).toHaveBeenCalledWith(
      "chat_stream_first_answer_chunk_latency_ms",
      expect.objectContaining({
        labels: { route: "direct", delivery_mode: "live" },
        value: expect.any(Number),
      }),
    );
    expect(JSON.stringify(observeHistogram.mock.calls)).not.toContain("Hello");
  });

  it("labels an engine-prepared retrieval chunk from the updated prepared route", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const observeHistogram = vi.fn();
    const chatGateway: ChatGateway = {
      async answer() { return "unused"; },
      async *streamAnswer() { yield "unused"; },
    };
    const service = new ChatService({
      conversationRepository,
      messageRepository,
      retrievalTurn: new RetrievalTurnController(asChatActivityPipeline(createRetrievalMissPipeline()) as never),
      chatGateway,
      auditService: createAuditService(),
      turnRuntime: buildChatTurnRuntime({
        chatGateway,
        fallbackReplyComposer,
        skillOutcomeCapabilities: groundedSkillCapabilities,
        metrics: { incrementCounter: vi.fn(), observeHistogram },
      }),
      turnRouter: {
        async classify() {
          return { route: "retrieval" as const, framing: { isIdentityQuestion: false } };
        },
      },
      conversationEngine: createConversationEngine(),
      agentRevisionRuntimeResolver: publishedRevisionResolverFixture(),
    });

    for await (const _event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "missing topic",
      stream: true,
    })) {
      // drain
    }

    expect(observeHistogram).toHaveBeenCalledTimes(1);
    expect(observeHistogram).toHaveBeenCalledWith(
      "chat_stream_first_answer_chunk_latency_ms",
      expect.objectContaining({ labels: { route: "retrieval", delivery_mode: "committed" } }),
    );
  });

  const createIntentRoutedNoContextPipeline = (input: {
    query: string;
    responseIdentity?: {
      name: string;
    };
    customInstruction?: string;
  }) => ({
    async run() {
      throw new Error("run should not be used when intent routing is available");
    },
    async interpret() {
      return {
        request: {
          workspaceId: "workspace-1",
          query: input.query,
          history: [],
          responseIdentity: input.responseIdentity ?? null,
        },
        traceStartedAtMs: Date.now(),
        context: {
          startedAt: Date.now(),
          durationMs: 1,
          result: {
            request: {
              workspaceId: "workspace-1",
              query: input.query,
              history: [],
              responseIdentity: input.responseIdentity ?? null,
            },
            settings: {
              workspaceId: "workspace-1",
              queryRewriteEnabled: true,
              semanticRewriteInstructions: "",
              lexicalRewriteInstructions: "",
              suggestedQuestionsEnabled: true,
              suggestedQuestionsCount: 3,
              rerankEnabled: false,
              vectorTopK: 20,
              similarityThreshold: 0.1,
              rerankTopK: 5,
              citationDisplayEnabled: true,
              customInstruction: input.customInstruction ?? "",
              metadataRules: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            contextWindow: {
              selectedMessages: [],
              truncated: false,
              selectionReason: "full-history",
            },
          },
        },
        interpretation: {
          startedAt: Date.now(),
          durationMs: 1,
          result: {
          },
        },
      };
    },
    async runInterpreted() {
      throw new Error("runInterpreted should not be used for non-retrieval turns");
    },
    async runWithoutRetrieval() {
      return {
        rewrittenQuery: input.query,
        contexts: [],
        prompt: "",
        citations: [],
        responseIdentity: input.responseIdentity ?? null,
        responseSettings: {
          citationDisplayEnabled: true,
          suggestedQuestionsEnabled: true,
          suggestedQuestionsCount: 3,
          customInstruction: input.customInstruction ?? "",
          responseLanguagePolicy: "match_user_question",
        },
        diagnostics: {
          rewriteStatus: "applied",
          rerankStatus: "skipped",
          originalCandidateCount: 0,
          rewrittenCandidateCount: 0,
          lexicalCandidateCount: 0,
          normalizedCandidateCount: 0,
          finalContextCount: 0,
          candidateFallbackApplied: false,
          fallbackApplied: false,
          retrievalSkipped: true,
          parsedQuery: {
            originalQuery: input.query,
            semanticQuery: input.query,
            lexicalQuery: input.query,
          },
          triggerAnalysis: {
            status: "skipped_non_retrieval",
            consideredRules: [],
            matchedRuleIds: [],
            unmatchedRuleIds: [],
            matchCount: 0,
            matcherVersion: "non_retrieval",
          },
        },
        trace: {
          startedAt: new Date().toISOString(),
          stages: [
            { stageId: "diagnostics", kind: "diagnostics", label: "Diagnostics", status: "skipped" },
          ],
          links: [],
        },
      };
    },
  });

  const createAgentServiceWithRetrievalMissHandoff = async (handoffOnRetrievalMiss: boolean) => {
    const repository = new InMemoryAgentRepository();
    const agent = await repository.create("workspace-1", {
      name: "Support",
      handoffOnRetrievalMiss,
    });
    return {
      agent,
      agentService: {
        resolve: vi.fn(async () => agent),
      } satisfies NonNullable<ChatServiceOptions["agentService"]>,
    };
  };

  const createRetrievalMissPipeline = () => ({
    async run() {
      return {
        rewrittenQuery: "missing topic",
        contexts: [],
        prompt: "prompt text",
        citations: [],
        diagnostics: {
          rewriteStatus: "skipped",
          rerankStatus: "skipped",
          originalCandidateCount: 0,
          rewrittenCandidateCount: 0,
          lexicalCandidateCount: 0,
          normalizedCandidateCount: 0,
          finalContextCount: 0,
          candidateFallbackApplied: false,
          fallbackApplied: false,
          parsedQuery: { semanticQuery: "missing topic", lexicalQuery: "missing topic" },
        },
        responseSettings: { citationDisplayEnabled: true },
      };
    },
  } as const);

  const createGroundedPipeline = () => ({
    async run() {
      return {
        rewrittenQuery: "known topic",
        contexts: [
          {
            chunkId: "chunk-1",
            documentId: "doc-1",
            title: "Guide",
            content: "The guide covers known topic details.",
          },
        ],
        prompt: "prompt text",
        citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
        diagnostics: {
          rewriteStatus: "skipped",
          rerankStatus: "skipped",
          originalCandidateCount: 1,
          rewrittenCandidateCount: 0,
          lexicalCandidateCount: 1,
          normalizedCandidateCount: 1,
          finalContextCount: 1,
          candidateFallbackApplied: false,
          fallbackApplied: false,
          parsedQuery: { semanticQuery: "known topic", lexicalQuery: "known topic" },
        },
        responseSettings: { citationDisplayEnabled: true },
      };
    },
  } as const);

  const createSuggestionLifecycleService = (input: {
    plannedSuggestions: unknown[];
    failActionSuggestions?: boolean;
    failSuggestionPersistence?: boolean;
  }) => {
    const directive: Directive = {
      name: "follow-up-once",
      condition: { kind: "always" },
      action: "Keep follow-up questions concise.",
      surfaces: ["suggested_questions"],
      lifecycle: { kind: "once_per_conversation" },
    };
    const savedStates: DirectiveFiringState[] = [];
    const directiveStateStore: DirectiveStateStore = {
      async load() {
        return null;
      },
      async save({ state }) {
        savedStates.push(state);
      },
    };
    const chatGateway: ChatGateway = {
      async answer() {
        return groundingEnvelope(
          "The guide covers known topic details.[[1]]",
          "grounded",
          input.plannedSuggestions,
        );
      },
      async *streamAnswer() {
        yield groundingEnvelope(
          "The guide covers known topic details.[[1]]",
          "grounded",
          input.plannedSuggestions,
        );
      },
    };
    const actionSuggestions = new ChatActionSuggestionService(new ChatActionSuggestionRegistry());
    if (input.failActionSuggestions) {
      vi.spyOn(actionSuggestions, "evaluate").mockRejectedValue(new Error("action suggestions unavailable"));
    }
    const auditEventRepository = new InMemoryAuditEventRepository();
    if (input.failSuggestionPersistence) {
      vi.spyOn(auditEventRepository, "updateChatAnswerSuggestions")
        .mockRejectedValue(new Error("suggestion persistence unavailable"));
    }
    const service = new ChatService({
      conversationRepository: new InMemoryConversationRepository(),
      messageRepository: new InMemoryMessageRepository(),
      retrievalTurn: new RetrievalTurnController(asChatActivityPipeline(createGroundedPipeline()) as never),
      chatGateway,
      auditService: createAuditService(auditEventRepository),
      turnRuntime: buildChatTurnRuntime({
        chatGateway,
        fallbackReplyComposer,
        chatActionSuggestionService: actionSuggestions,
        skillOutcomeCapabilities: groundedSkillCapabilities,
      }),
      directiveSteering: createRouteScopedDirectiveSteering({
        capabilityPolicy: new DefaultAllowCapabilityPolicy(),
        registrations: [{ directive, routes: ["retrieval"] }],
      }),
      directiveStateStore,
      turnRouter: {
        async classify() {
          return { route: "retrieval", framing: { isIdentityQuestion: false } };
        },
      },
      conversationEngine: createConversationEngine(),
      agentRevisionRuntimeResolver: publishedRevisionResolverFixture(),
    });
    return { service, savedStates, auditEventRepository };
  };

  it("keeps authenticated streaming quota failures on the untouched JSON error path", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const quotaError = Object.assign(new Error("Usage limit exceeded"), {
      statusCode: 429,
      code: "usage_limit_exceeded",
      details: { resource: "monthly_answers", resetAt: "2026-08-01T00:00:00.000Z" },
    });
    const { usageLimitPolicy: baseUsageLimitPolicy } = createUsageLimitPolicy();
    const usageLimitPolicy: NonNullable<ChatServiceOptions["usageLimitPolicy"]> = {
      ...baseUsageLimitPolicy,
      reserveAnswer: vi.fn(async () => {
        throw quotaError;
      }),
    };
    const chatGateway: ChatGateway = {
      async answer() { return "unused"; },
      async *streamAnswer() { yield "unused"; },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createGroundedPipeline()) as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
    );
    const { response, writes } = createUncommittedSseResponse();

    await expect(sendChatSse(response as never, service.streamAnswer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      sourceChannel: "authenticated_chat",
      query: "What changed?",
      stream: true,
    }))).rejects.toBe(quotaError);

    expect(response.headersSent).toBe(false);
    expect(response.status).not.toHaveBeenCalled();
    expect(response.setHeader).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("keeps anonymous streaming missing-conversation failures on the untouched JSON error path", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const chatGateway: ChatGateway = {
      async answer() { return "unused"; },
      async *streamAnswer() { yield "unused"; },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createGroundedPipeline()) as never),
      chatGateway,
      createAuditService(),
    );
    const { response, writes } = createUncommittedSseResponse();

    await expect(sendChatSse(response as never, service.streamAnswer({
      workspaceId: "workspace-1",
      conversationId: "missing-conversation",
      chatSessionId: "anonymous-session-1",
      sourceChannel: "public_chat",
      query: "What changed?",
      stream: true,
    }))).rejects.toMatchObject({ statusCode: 404, code: "not_found" });

    expect(response.headersSent).toBe(false);
    expect(response.status).not.toHaveBeenCalled();
    expect(response.setHeader).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it.each([
    { surface: "authenticated", reader: "ownership" },
    { surface: "authenticated", reader: "clarification" },
    { surface: "authenticated", reader: "active routine" },
    { surface: "authenticated", reader: "suspended routine" },
    { surface: "public", reader: "ownership" },
    { surface: "public", reader: "clarification" },
    { surface: "public", reader: "active routine" },
    { surface: "public", reader: "suspended routine" },
  ] as const)("keeps $surface streaming $reader read failures on the untouched JSON error path", async ({
    surface,
    reader,
  }) => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const chatSessionId = surface === "public" ? "public-session-1" : null;
    const sourceChannel = surface === "public" ? "public_chat" : "authenticated_chat";
    const conversation = await conversationRepository.create({
      workspaceId: "workspace-1",
      sourceChannel,
      anonymousSessionId: chatSessionId,
    });
    const readError = Object.assign(new Error(`${reader} unavailable`), {
      statusCode: 503,
      code: "preflight_read_failed",
    });
    const chatGateway: ChatGateway = {
      async answer() { return "unused"; },
      async *streamAnswer() { yield "unused"; },
    };
    const routineStore: ChatServiceOptions["routineStore"] = reader === "active routine"
      ? {
          loadActive: vi.fn(async () => { throw readError; }),
          save: vi.fn(async () => {}),
          clear: vi.fn(async () => {}),
        }
      : undefined;
    const suspendedRoutineReader: ChatServiceOptions["suspendedRoutineReader"] = reader === "suspended routine"
      ? { loadSuspended: vi.fn(async () => { throw readError; }) }
      : undefined;
    const conversationOwnershipReader: ChatServiceOptions["conversationOwnershipReader"] = reader === "ownership"
      ? { load: vi.fn(async () => { throw readError; }) }
      : undefined;
    const clarification = reader === "clarification"
      ? {
          clarifier: {
            phraseQuestion: vi.fn(async () => "unused"),
            mapReply: vi.fn(async () => ({ kind: "unrelated" as const })),
          },
          clarificationStore: {
            loadPending: vi.fn(async () => { throw readError; }),
            save: vi.fn(async () => {}),
            clear: vi.fn(async () => {}),
          },
        }
      : undefined;
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createGroundedPipeline()) as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      routineStore || suspendedRoutineReader
        ? { routineStore, routineProvider: undefined, suspendedRoutineReader }
        : undefined,
      undefined,
      conversationOwnershipReader,
      undefined,
      undefined,
      undefined,
      undefined,
      clarification,
    );
    const { response, writes } = createUncommittedSseResponse();

    await expect(sendChatSse(response as never, service.streamAnswer({
      workspaceId: "workspace-1",
      ...(surface === "authenticated" ? { accountId: "account-1" } : {}),
      conversationId: conversation.id,
      ...(chatSessionId ? { chatSessionId } : {}),
      sourceChannel,
      query: "What changed?",
      stream: true,
    }))).rejects.toBe(readError);

    expect(response.headersSent).toBe(false);
    expect(response.status).not.toHaveBeenCalled();
    expect(response.setHeader).not.toHaveBeenCalled();
    expect(response.flushHeaders).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("aborts a streaming turn stuck in the gateway call when the caller's external signal fires (#885), releasing but not committing usage", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const conversation = await conversationRepository.create({
      workspaceId: "workspace-1",
      sourceChannel: "authenticated_chat",
    });
    const { usageLimitPolicy, reservation } = createUsageLimitPolicy();

    let resolveGatewayEntered!: () => void;
    const gatewayEntered = new Promise<void>((resolve) => {
      resolveGatewayEntered = resolve;
    });
    const chatGateway: ChatGateway = {
      async answer() { return "unused"; },
      async *streamAnswer(gatewayInput) {
        resolveGatewayEntered();
        // Simulates a stage that never settles on its own: the only way out is
        // the caller's AbortSignal, mirroring a real provider adapter's fetch
        // rejecting once its signal aborts (#859).
        await new Promise((_resolve, reject) => {
          gatewayInput.signal?.addEventListener(
            "abort",
            () => reject(gatewayInput.signal!.reason as Error),
            { once: true },
          );
        });
        yield "unreached";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(
        createIntentRoutedNoContextPipeline({ query: "What changed?" }),
      ) as never),
      chatGateway,
      createAuditService(),
      undefined,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined, // agentService
      undefined, // _retiredPublicChatActionAdvertiser
      undefined, // chatActionSuggestionService
      undefined, // skillOutcomeCapabilities
      undefined, // directiveSteering
      undefined, // selectionStrategy
      undefined, // conversationEngine
      undefined, // routine
      {
        async classify() {
          return { route: "direct" as const, framing: { isIdentityQuestion: false } };
        },
      },
    );

    const externalAbort = new AbortController();
    const collected: ChatStreamEvent[] = [];
    const consumed = (async () => {
      for await (const event of service.streamAnswer({
        workspaceId: "workspace-1",
        conversationId: conversation.id,
        sourceChannel: "authenticated_chat",
        query: "What changed?",
        stream: true,
        signal: externalAbort.signal,
      })) {
        collected.push(event);
      }
    })();

    await gatewayEntered;
    externalAbort.abort();

    await expect(consumed).rejects.toBeInstanceOf(ChatTurnDisconnectAbortError);
    expect(reservation.commit).not.toHaveBeenCalled();
    expect(reservation.release).toHaveBeenCalled();
    expect(collected.some((event) => event.type === "done")).toBe(false);
  });

  it("honours a disconnect signal that aborted before a new conversation registered its lease", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const { usageLimitPolicy, reservation } = createUsageLimitPolicy();
    const chatGateway: ChatGateway = {
      async answer() { return "unreached"; },
      async *streamAnswer() { yield "unreached"; },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(
        createIntentRoutedNoContextPipeline({ query: "What changed?" }),
      ) as never),
      chatGateway,
      createAuditService(),
      undefined,
      undefined,
      undefined,
      usageLimitPolicy,
    );
    const externalAbort = new AbortController();
    externalAbort.abort();

    const consume = async () => {
      for await (const _event of service.streamAnswer({
        workspaceId: "workspace-1",
        query: "What changed?",
        stream: true,
        signal: externalAbort.signal,
      })) {
        // drain
      }
    };

    await expect(consume()).rejects.toBeInstanceOf(ChatTurnDisconnectAbortError);
    expect(reservation.commit).not.toHaveBeenCalled();
    expect(reservation.release).toHaveBeenCalledOnce();
    const conversations = await conversationRepository.listByWorkspaceId("workspace-1");
    const createdConversation = conversations[0];
    if (!createdConversation) throw new Error("Expected the aborted turn to create its conversation.");
    const messages = await messageRepository.listByConversationId("workspace-1", createdConversation.id);
    expect(messages.some((message) => message.role === "assistant")).toBe(false);
  });

  it("cancels a non-streamed blank decline's composition when a newer turn supersedes it", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const conversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const usageEvents: ModelUsageEvent[] = [];
    const usageRecorder: UsageEventRecorder = {
      async recordEmbedding() {},
      async recordModelCall(event) {
        usageEvents.push(event);
      },
    };
    const declineSignals: Array<AbortSignal | undefined> = [];
    let declineStarted!: () => void;
    const declinePending = new Promise<void>((resolve) => {
      declineStarted = resolve;
    });
    // The provider settles the decline call only when its turn cancels it, and reports
    // no usage for it. A call without a signal fails at once rather than hanging.
    const declineClient: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-decline" },
      complete(request) {
        declineSignals.push(request.signal);
        declineStarted();
        const { signal } = request;
        if (!signal) {
          return Promise.reject(new Error("decline call carries no cancel signal"));
        }
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
        });
      },
      stream: vi.fn(),
    };
    const blankDecline = JSON.stringify({
      coverage: "unanswered_insufficient_evidence",
      requestFocus: "the known topic",
      outcome: "no_support",
      answer: "",
      v: 2,
      claims: [],
      suggestions: [],
      grounding: "degraded",
    });
    let groundedCalls = 0;
    const chatGateway: ChatGateway = {
      async answer() {
        groundedCalls += 1;
        return groundedCalls === 1
          ? blankDecline
          : groundingEnvelope("The guide covers known topic details.[[1]]", "grounded");
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createGroundedPipeline()) as never),
      chatGateway,
      createAuditService(),
      new ModelFallbackReplyComposer(new ModelInferencePipelineService(declineClient, usageRecorder)),
    );

    const first = service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      conversationId: conversation.id,
      query: "known topic",
      stream: false,
    });
    await declinePending;
    const latest = service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      conversationId: conversation.id,
      query: "known topic again",
      stream: false,
    });

    await expect(first).rejects.toBeInstanceOf(ChatTurnSupersededError);
    await expect(latest).resolves.toMatchObject({ answer: expect.stringContaining("known topic details") });
    expect(declineSignals).toHaveLength(1);
    expect(declineSignals[0]?.aborted).toBe(true);
    // The abandoned call is not retried, and carries no usage beyond what the provider reported.
    expect(usageEvents).toEqual([
      expect.objectContaining({ status: "failed", outputTokens: 0, usageQuality: "estimated" }),
    ]);
    expect(usageEvents[0]?.idempotencyKey).toContain("blank_decline:attempt:1");
  });

  it("records both the aborted gate-bound candidate and focused decline in usage and the turn rollup", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const usageEvents: ModelUsageEvent[] = [];
    const usageRecorder: UsageEventRecorder = {
      async recordEmbedding() {},
      async recordModelCall(event) {
        usageEvents.push(event);
      },
    };
    let candidateAbortObserved = false;
    const client: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "gpt-gate-bound" },
      async complete() {
        return {
          text: "FOCUSED GROUNDED DECLINE",
          usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8, quality: "actual" },
        };
      },
      stream(input) {
        return streamWithUsage(async function* () {
          try {
            yield "PRIVATE DOCUMENT DRAFT ".repeat(300);
          } finally {
            // Intentional: streamWithUsage reads the generator's return value as the
            // final usage payload (see providerStreaming.ts). The abort signal is only
            // observable once the caller closes this generator via `.return()`, which
            // only runs code placed in `finally` -- mirrors real provider adapters' close
            // semantics, so the finally-return isn't the accidental-swallow the rule guards.
            candidateAbortObserved = input.signal?.aborted ?? false;
            // eslint-disable-next-line no-unsafe-finally -- see comment above
            return { inputTokens: 20, outputTokens: 9, totalTokens: 29, quality: "actual" as const };
          }
        });
      },
    };
    const inference = new ModelInferencePipelineService(client, usageRecorder);
    const chatGateway = new ModelChatGateway(inference);
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createGroundedPipeline()) as never),
      chatGateway,
      createAuditService(),
      new ModelFallbackReplyComposer(inference),
    );

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "known topic",
      stream: true,
    })) {
      events.push(event);
    }

    const done = events.find((event): event is Extract<ChatStreamEvent, { type: "done" }> =>
      event.type === "done");
    expect(candidateAbortObserved).toBe(true);
    expect(usageEvents).toHaveLength(2);
    expect(usageEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({
        status: "failed",
        errorCode: "model_stream_aborted",
        usageQuality: "actual",
        inputTokens: 20,
        outputTokens: 9,
      }),
      expect.objectContaining({
        status: "succeeded",
        errorCode: null,
        usageQuality: "actual",
        inputTokens: 5,
        outputTokens: 3,
      }),
    ]));
    expect(usageEvents.some((event) => event.idempotencyKey.includes("stream_grounded"))).toBe(true);
    expect(usageEvents.some((event) => event.idempotencyKey.includes("stream_grounding_gate_bound"))).toBe(true);
    expect(JSON.stringify(usageEvents)).not.toContain("PRIVATE DOCUMENT DRAFT");
    expect(JSON.stringify(usageEvents)).not.toContain("FOCUSED GROUNDED DECLINE");
    expect(done?.turnTrace?.summary).toMatchObject({ totalLlmCalls: 2, droppedCallCount: 0 });
    expect(done?.turnTrace?.spine.stages.find((stage) => stage.kind === "model_calls")?.outputs?.modelCalls)
      .toHaveLength(2);
  });

  it("uses the merged turn interpreter proposal when retrieval-sense detection is wired", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const { usageLimitPolicy } = createUsageLimitPolicy();
    const rewriteProposal = {
      rewrittenQuery: "known topic details",
      semanticQuery: "known topic details",
      lexicalQuery: "known topic",
      queryShape: "general_grounding" as const,
      temporalQueryMode: "none" as const,
      retrievalSubqueries: [
        {
          id: "",
          label: "known topic",
          semanticQuery: "known topic details",
          lexicalQuery: "known topic",
        },
      ],
      turnKind: "fresh_subject" as const,
      proposedActiveSubject: "known topic",
      relatedEntities: [],
      unresolved: false,
      confidence: 0.92,
    };
    const turnRouter: ChatServiceOptions["turnRouter"] = {
      classify: vi.fn(async () => ({ route: "retrieval" as const, framing: { isIdentityQuestion: false } })),
    };
    const turnInterpreter: ChatServiceOptions["turnInterpreter"] = {
      interpretChatTurn: vi.fn(async () => ({
        route: "retrieval" as const,
        framing: { isIdentityQuestion: false, intentTopic: "known topic" },
        rewriteProposal,
      })),
    };
    const retrievalSenseDetector: ChatServiceOptions["retrievalSenseDetector"] = {
      detect: vi.fn(async () => []),
    };
    const retrievalTurn: ChatServiceOptions["retrievalTurn"] = {
      interpret: vi.fn(async (input) => ({
        request: input,
        traceStartedAtMs: Date.now(),
        context: {
          startedAt: Date.now(),
          durationMs: 1,
          result: {
            request: input,
            settings: {
              workspaceId: input.workspaceId,
              queryRewriteEnabled: true,
              semanticRewriteInstructions: "",
              lexicalRewriteInstructions: "",
              suggestedQuestionsEnabled: true,
              suggestedQuestionsCount: 3,
              rerankEnabled: false,
              vectorTopK: 20,
              similarityThreshold: 0.1,
              rerankTopK: 5,
              citationDisplayEnabled: true,
              customInstruction: "",
              metadataRules: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            contextWindow: { selectedMessages: [], truncated: false, selectionReason: "full-history" },
          },
        },
        interpretation: {
          startedAt: Date.now(),
          durationMs: 1,
          result: {},
        },
      } as never)),
      dispatch: vi.fn(async () => createGroundedPipeline().run() as never),
    };
    const chatGateway: ChatGateway = {
      answer: vi.fn(async () => groundingEnvelope("The guide covers known topic details.[[1]]", "grounded")),
      streamAnswer: vi.fn(async function* () {}),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      retrievalTurn,
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
      undefined,
      undefined,
      createConversationEngine(),
      undefined,
      turnRouter,
      undefined,
      undefined,
      turnInterpreter,
      retrievalSenseDetector,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      query: "tell me about it",
      stream: false,
    });

    expect(response.answer).toContain("The guide covers known topic details.");
    expect(turnInterpreter.interpretChatTurn).toHaveBeenCalledOnce();
    expect(turnRouter.classify).not.toHaveBeenCalled();
    expect(retrievalTurn.interpret).toHaveBeenCalledWith(expect.objectContaining({
      precomputedRewriteProposal: rewriteProposal,
    }));
  });

  it("passes detected response language into engine-prepared retrieval", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const { usageLimitPolicy } = createUsageLimitPolicy();
    const turnRouter: ChatServiceOptions["turnRouter"] = {
      classify: vi.fn(async () => {
        throw new Error("merged turn interpreter should own routing");
      }),
    };
    const turnInterpreter: ChatServiceOptions["turnInterpreter"] = {
      interpretChatTurn: vi.fn(async () => ({
        route: "retrieval" as const,
        framing: { isIdentityQuestion: false },
        rewriteProposal: {
          rewrittenQuery: "known topic details",
          semanticQuery: "known topic details",
          lexicalQuery: "known topic",
          queryShape: "general_grounding" as const,
          temporalQueryMode: "none" as const,
          retrievalSubqueries: [],
          turnKind: "fresh_subject" as const,
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        },
      })),
    };
    const responseLanguageDetector: ChatServiceOptions["responseLanguageDetector"] = {
      detect: vi.fn(async () => ({ responseLanguage: "English" })),
    };
    const retrievalTurn: ChatServiceOptions["retrievalTurn"] = {
      interpret: vi.fn(async (input) => ({
        request: input,
        traceStartedAtMs: Date.now(),
        context: {
          startedAt: Date.now(),
          durationMs: 1,
          result: {
            request: input,
            settings: {
              workspaceId: input.workspaceId,
              queryRewriteEnabled: true,
              semanticRewriteInstructions: "",
              lexicalRewriteInstructions: "",
              suggestedQuestionsEnabled: true,
              suggestedQuestionsCount: 3,
              rerankEnabled: false,
              vectorTopK: 20,
              similarityThreshold: 0.1,
              rerankTopK: 5,
              citationDisplayEnabled: true,
              customInstruction: "",
              metadataRules: [],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            contextWindow: { selectedMessages: [], truncated: false, selectionReason: "full-history" },
          },
        },
        interpretation: {
          startedAt: Date.now(),
          durationMs: 1,
          result: {},
        },
      } as never)),
      dispatch: vi.fn(async () => createGroundedPipeline().run() as never),
    };
    const chatGateway: ChatGateway = {
      answer: vi.fn(async () => groundingEnvelope("The guide covers known topic details.[[1]]", "grounded")),
      streamAnswer: vi.fn(async function* () {}),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      retrievalTurn,
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
      undefined,
      undefined,
      createConversationEngine(),
      undefined,
      turnRouter,
      undefined,
      undefined,
      turnInterpreter,
      undefined,
      responseLanguageDetector,
    );

    await service.answer({
      workspaceId: "workspace-1",
      query: "How does the known topic work?",
      stream: false,
    });

    expect(responseLanguageDetector.detect).toHaveBeenCalledOnce();
    expect(retrievalTurn.interpret).toHaveBeenCalledWith(expect.objectContaining({
      responseLanguage: "English",
    }));
  });

  const createCapturingAssistantTurnPersistence = () => ({
    completeAssistantTurn: vi.fn(async (input) => ({ message: {
      id: input.assistantMessage.id!,
      conversationId: input.assistantMessage.conversationId,
      workspaceId: input.assistantMessage.workspaceId,
      role: "assistant" as const,
      content: input.assistantMessage.content,
      metadata: input.assistantMessage.metadata,
      skillName: input.assistantMessage.skillName,
      skillOutcome: input.assistantMessage.skillOutcome,
      skillStatus: input.assistantMessage.skillStatus,
      createdAt: new Date(),
    }, committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: false } })),
  } satisfies NonNullable<ChatServiceOptions["assistantTurnPersistence"]>);

  const createRetrievalHandoffTestService = async (input: {
    handoffOnRetrievalMiss: boolean;
    retrievalPipeline:
      | ReturnType<typeof createRetrievalMissPipeline>
      | ReturnType<typeof createGroundedPipeline>
      | ReturnType<typeof createIntentRoutedNoContextPipeline>;
    chatGateway: ChatGateway;
    fallbackComposer?: FallbackReplyComposer;
  }) => {
    const { agentService } = await createAgentServiceWithRetrievalMissHandoff(input.handoffOnRetrievalMiss);
    const assistantTurnPersistence = createCapturingAssistantTurnPersistence();
    const service = makeChatService(
      new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController(asChatActivityPipeline(input.retrievalPipeline) as never),
      input.chatGateway,
      createAuditService(),
      input.fallbackComposer ?? fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      agentService,
      undefined,
      undefined,
      groundedSkillCapabilities,
      undefined,
      undefined,
      createConversationEngine(),
      { routineStore: undefined, routineProvider: undefined, assistantTurnPersistence },
    );
    return { service, assistantTurnPersistence };
  };

  it("suppresses all AI work for non-streaming visitor turns while the conversation is human-owned", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const { usageLimitPolicy, reservation } = createUsageLimitPolicy();
    const retrievalPipeline = {
      interpret: vi.fn(async () => {
        throw new Error("retrieval should not run for human-owned conversations");
      }),
      runInterpreted: vi.fn(async () => {
        throw new Error("retrieval should not run for human-owned conversations");
      }),
      runWithoutRetrieval: vi.fn(async () => {
        throw new Error("direct retrieval preparation should not run for human-owned conversations");
      }),
    };
    const chatGateway: ChatGateway = {
      answer: vi.fn(async () => "Normal answer."),
      streamAnswer: vi.fn(async function* () {
        yield "Normal answer.";
      }),
    };
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: vi.fn(async () => null),
      save: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: vi.fn(async () => ({
        activator: { activate: vi.fn(async () => ({ kind: "activate" as const, routineId: "contact.request" })) },
        runner: {
          resume: vi.fn(async () => ({
            response: { answer: "Routine should not run." },
            nextState: null,
          })),
        },
      })),
    };
    const suspendedRoutineReader: NonNullable<ChatServiceOptions["suspendedRoutineReader"]> = {
      loadSuspended: vi.fn(async () => null),
    };
    const actionOutbox: NonNullable<ChatServiceOptions["actionOutbox"]> = {
      enqueue: vi.fn(async () => ({ id: "action-1", duplicate: false })),
    };
    const turnRouter: ChatServiceOptions["turnRouter"] = {
      classify: vi.fn(async () => ({ route: "direct" as const, framing: { isIdentityQuestion: false } })),
    };
    const conversationOwnershipReader: NonNullable<ChatServiceOptions["conversationOwnershipReader"]> = {
      load: vi.fn(async () => humanOwnedRecord(existingConversation.id)),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(retrievalPipeline as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      { routineStore, routineProvider, suspendedRoutineReader, actionOutbox },
      turnRouter,
      conversationOwnershipReader,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "hello",
      stream: false,
    });

    expect(response.answer).toBe("");
    expect(response.assistantMessageId).toBe("");
    expect(response.ownership).toEqual({ state: "human_owned", suppressed: true });
    expect(conversationOwnershipReader.load).toHaveBeenCalledWith(existingConversation.id);
    expect(reservation.release).toHaveBeenCalledOnce();
    expect(reservation.commit).not.toHaveBeenCalled();
    expect(routineStore.loadActive).not.toHaveBeenCalled();
    expect(suspendedRoutineReader.loadSuspended).not.toHaveBeenCalled();
    expect(routineProvider.forTurn).not.toHaveBeenCalled();
    expect(turnRouter.classify).not.toHaveBeenCalled();
    expect(retrievalPipeline.interpret).not.toHaveBeenCalled();
    expect(retrievalPipeline.runInterpreted).not.toHaveBeenCalled();
    expect(retrievalPipeline.runWithoutRetrieval).not.toHaveBeenCalled();
    expect(chatGateway.answer).not.toHaveBeenCalled();
    expect(chatGateway.streamAnswer).not.toHaveBeenCalled();
    expect(actionOutbox.enqueue).not.toHaveBeenCalled();
    expect(auditService.events.some((event) => event.eventType === "chat.answer")).toBe(false);
    const messages = await messageRepository.listByConversationId("workspace-1", existingConversation.id);
    expect(messages.map((message) => message.role)).toEqual(["user"]);
    expect(messages[0]?.content).toBe("hello");
  });

  it("returns the localized waiting message on a human-owned turn when a generator is wired", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const { usageLimitPolicy, reservation } = createUsageLimitPolicy();
    const retrievalPipeline = {
      interpret: vi.fn(),
      runInterpreted: vi.fn(),
      runWithoutRetrieval: vi.fn(),
    };
    const chatGateway: ChatGateway = {
      answer: vi.fn(async () => "Normal answer."),
      streamAnswer: vi.fn(async function* () {
        yield "Normal answer.";
      }),
    };
    const conversationOwnershipReader: NonNullable<ChatServiceOptions["conversationOwnershipReader"]> = {
      load: vi.fn(async () => humanOwnedRecord(existingConversation.id)),
    };
    const handoffWaitingMessageGenerator: NonNullable<
      ChatServiceOptions["handoffWaitingMessageGenerator"]
    > = {
      generate: vi.fn(async () => "Un compañero se está uniendo, por favor espera."),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(retrievalPipeline as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      undefined,
      undefined,
      conversationOwnershipReader,
      handoffWaitingMessageGenerator,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "gracias",
      stream: false,
    });

    expect(response.answer).toBe("Un compañero se está uniendo, por favor espera.");
    expect(response.ownership).toEqual({ state: "human_owned", suppressed: true });
    expect(handoffWaitingMessageGenerator.generate).toHaveBeenCalledOnce();
    expect(reservation.release).toHaveBeenCalledOnce();
    expect(reservation.commit).not.toHaveBeenCalled();
    expect(chatGateway.answer).not.toHaveBeenCalled();
    const messages = await messageRepository.listByConversationId("workspace-1", existingConversation.id);
    expect(messages.map((message) => message.role)).toEqual(["user"]);
  });

  it("does not repeat the waiting message once a human teammate has already replied", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    // The operator has already taken over and replied — the teammate has joined.
    await messageRepository.create({
      conversationId: existingConversation.id,
      workspaceId: "workspace-1",
      role: "assistant",
      content: "Hi, I can help with that.",
      source: "human_agent",
    });
    const { usageLimitPolicy, reservation } = createUsageLimitPolicy();
    const retrievalPipeline = {
      interpret: vi.fn(),
      runInterpreted: vi.fn(),
      runWithoutRetrieval: vi.fn(),
    };
    const chatGateway: ChatGateway = {
      answer: vi.fn(async () => "Normal answer."),
      streamAnswer: vi.fn(async function* () {
        yield "Normal answer.";
      }),
    };
    const conversationOwnershipReader: NonNullable<ChatServiceOptions["conversationOwnershipReader"]> = {
      load: vi.fn(async () => humanOwnedRecord(existingConversation.id)),
    };
    const handoffWaitingMessageGenerator: NonNullable<
      ChatServiceOptions["handoffWaitingMessageGenerator"]
    > = {
      generate: vi.fn(async () => "A teammate is joining, please wait."),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(retrievalPipeline as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      undefined,
      undefined,
      conversationOwnershipReader,
      handoffWaitingMessageGenerator,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "thank you",
      stream: false,
    });

    expect(response.answer).toBe("");
    expect(response.ownership).toEqual({ state: "human_owned", suppressed: true });
    expect(handoffWaitingMessageGenerator.generate).not.toHaveBeenCalled();
    expect(chatGateway.answer).not.toHaveBeenCalled();
    expect(reservation.commit).not.toHaveBeenCalled();
  });

  it("lets a newer turn cancel a waiting message whose generation stalls, instead of queueing behind it", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const { usageLimitPolicy } = createUsageLimitPolicy();
    // The provider: the first call answers only once its signal aborts; any later call answers at once.
    const inference = {
      complete: vi.fn(async (request: { signal?: AbortSignal }) => {
        if (inference.complete.mock.calls.length > 1) {
          return { text: "A teammate is joining, please wait." };
        }
        return new Promise<{ text: string }>((resolve) => {
          request.signal?.addEventListener("abort", () => resolve({ text: "Too late." }), { once: true });
        });
      }),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController({ interpret: vi.fn(), runInterpreted: vi.fn(), runWithoutRetrieval: vi.fn() } as never),
      { answer: vi.fn(async () => "Normal answer."), streamAnswer: vi.fn(async function* () { yield "Normal answer."; }) },
      createAuditService(),
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      undefined,
      undefined,
      { load: vi.fn(async () => humanOwnedRecord(existingConversation.id)) },
      new LlmHandoffWaitingMessageGenerator(inference as never),
    );
    const turn = async (query: string): Promise<ChatStreamEvent[]> => {
      const events: ChatStreamEvent[] = [];
      for await (const event of service.streamAnswer({
        workspaceId: "workspace-1",
        conversationId: existingConversation.id,
        query,
        stream: true,
        supersession: "latest_input_wins",
      })) {
        events.push(event);
      }
      return events;
    };

    const first = turn("hello?");
    await vi.waitFor(() => expect(inference.complete).toHaveBeenCalledTimes(1));
    const second = turn("hello, is anyone there?");
    const settled = await Promise.race([
      second.then(() => "answered" as const),
      new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 500)),
    ]);

    expect(settled).toBe("answered");
    expect((await first).at(-1)).toMatchObject({ type: "cancelled", reason: "superseded" });
    expect((await second).at(-1)).toMatchObject({ type: "done", answer: "A teammate is joining, please wait." });
  });

  it("emits only a terminal ownership ack for streamed visitor turns while the conversation is human-owned", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const { usageLimitPolicy, reservation } = createUsageLimitPolicy();
    const retrievalPipeline = {
      interpret: vi.fn(async () => {
        throw new Error("retrieval should not run for human-owned conversations");
      }),
      runInterpreted: vi.fn(async () => {
        throw new Error("retrieval should not run for human-owned conversations");
      }),
      runWithoutRetrieval: vi.fn(async () => {
        throw new Error("direct retrieval preparation should not run for human-owned conversations");
      }),
    };
    const chatGateway: ChatGateway = {
      answer: vi.fn(async () => "Normal answer."),
      streamAnswer: vi.fn(async function* () {
        yield "Normal answer.";
      }),
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: vi.fn(async () => null),
    };
    const suspendedRoutineReader: NonNullable<ChatServiceOptions["suspendedRoutineReader"]> = {
      loadSuspended: vi.fn(async () => null),
    };
    const actionOutbox: NonNullable<ChatServiceOptions["actionOutbox"]> = {
      enqueue: vi.fn(async () => ({ id: "action-1", duplicate: false })),
    };
    const turnRouter: ChatServiceOptions["turnRouter"] = {
      classify: vi.fn(async () => ({ route: "direct" as const, framing: { isIdentityQuestion: false } })),
    };
    const conversationOwnershipReader: NonNullable<ChatServiceOptions["conversationOwnershipReader"]> = {
      load: vi.fn(async () => humanOwnedRecord(existingConversation.id)),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(retrievalPipeline as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      {
        routineStore: {
          loadActive: vi.fn(async () => null),
          save: vi.fn(async () => {}),
          clear: vi.fn(async () => {}),
        },
        routineProvider,
        suspendedRoutineReader,
        actionOutbox,
      },
      turnRouter,
      conversationOwnershipReader,
    );

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "hello",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual(["status", "status", "done"]);
    expect(events.slice(0, 2)).toEqual([
      { type: "status", stage: "interpreting" },
      { type: "status", stage: "composing" },
    ]);
    expect(events[2]).toMatchObject({
      type: "done",
      conversationId: existingConversation.id,
      assistantMessageId: "",
      answer: "",
      ownership: { state: "human_owned", suppressed: true },
    });
    expect(events.some((event) => event.type === "chunk")).toBe(false);
    expect(events.some((event) => event.type === "conversation")).toBe(false);
    expect(reservation.release).toHaveBeenCalledOnce();
    expect(reservation.commit).not.toHaveBeenCalled();
    expect(routineProvider.forTurn).not.toHaveBeenCalled();
    expect(suspendedRoutineReader.loadSuspended).not.toHaveBeenCalled();
    expect(turnRouter.classify).not.toHaveBeenCalled();
    expect(retrievalPipeline.interpret).not.toHaveBeenCalled();
    expect(retrievalPipeline.runInterpreted).not.toHaveBeenCalled();
    expect(retrievalPipeline.runWithoutRetrieval).not.toHaveBeenCalled();
    expect(chatGateway.answer).not.toHaveBeenCalled();
    expect(chatGateway.streamAnswer).not.toHaveBeenCalled();
    expect(actionOutbox.enqueue).not.toHaveBeenCalled();
    const messages = await messageRepository.listByConversationId("workspace-1", existingConversation.id);
    expect(messages.map((message) => message.role)).toEqual(["user"]);
  });

  it("streams the localized waiting message on a human-owned turn when a generator is wired", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const { usageLimitPolicy, reservation } = createUsageLimitPolicy();
    const retrievalPipeline = {
      interpret: vi.fn(),
      runInterpreted: vi.fn(),
      runWithoutRetrieval: vi.fn(),
    };
    const chatGateway: ChatGateway = {
      answer: vi.fn(async () => "Normal answer."),
      streamAnswer: vi.fn(async function* () {
        yield "Normal answer.";
      }),
    };
    const conversationOwnershipReader: NonNullable<ChatServiceOptions["conversationOwnershipReader"]> = {
      load: vi.fn(async () => humanOwnedRecord(existingConversation.id)),
    };
    const handoffWaitingMessageGenerator: NonNullable<
      ChatServiceOptions["handoffWaitingMessageGenerator"]
    > = {
      generate: vi.fn(async () => "Un compañero se está uniendo, por favor espera."),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(retrievalPipeline as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      undefined,
      undefined,
      conversationOwnershipReader,
      handoffWaitingMessageGenerator,
    );

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "gracias",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual(["status", "status", "chunk", "done"]);
    expect(events[2]).toEqual({
      type: "chunk",
      text: "Un compañero se está uniendo, por favor espera.",
    });
    expect(events[3]).toMatchObject({
      type: "done",
      answer: "Un compañero se está uniendo, por favor espera.",
      ownership: { state: "human_owned", suppressed: true },
    });
    expect(handoffWaitingMessageGenerator.generate).toHaveBeenCalledOnce();
    expect(chatGateway.streamAnswer).not.toHaveBeenCalled();
    expect(reservation.commit).not.toHaveBeenCalled();
  });

  it("holds a successor until every committed human-owned replay chunk is delivered", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const waitingMessage = "x".repeat(600);
    let markSuccessorEnteredPipeline!: () => void;
    const successorEnteredPipeline = new Promise<void>((resolve) => { markSuccessorEnteredPipeline = resolve; });
    const { usageLimitPolicy: baseUsageLimitPolicy, reservation } = createUsageLimitPolicy();
    let reservationCalls = 0;
    const usageLimitPolicy: NonNullable<ChatServiceOptions["usageLimitPolicy"]> = {
      ...baseUsageLimitPolicy,
      reserveAnswer: vi.fn(async () => {
        reservationCalls += 1;
        if (reservationCalls === 2) {
          markSuccessorEnteredPipeline();
        }
        return reservation;
      }),
    };
    const chatGateway: ChatGateway = {
      async answer() {
        return "successor answer";
      },
      async *streamAnswer() {
        yield "successor answer";
      },
    };
    const conversationOwnershipReader: NonNullable<ChatServiceOptions["conversationOwnershipReader"]> = {
      load: vi.fn()
        .mockResolvedValueOnce(humanOwnedRecord(existingConversation.id))
        .mockResolvedValue(null),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(
        createIntentRoutedNoContextPipeline({ query: "hello" }),
      ) as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, usageLimitPolicy, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      undefined,
      undefined,
      conversationOwnershipReader,
      { generate: vi.fn(async () => waitingMessage) },
    );

    const first = service.streamAnswer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "first question",
      stream: true,
    })[Symbol.asyncIterator]();
    await expect(first.next()).resolves.toMatchObject({ value: { type: "status", stage: "interpreting" } });
    await expect(first.next()).resolves.toMatchObject({ value: { type: "status", stage: "composing" } });
    await expect(first.next()).resolves.toMatchObject({ value: { type: "chunk", text: "x".repeat(256) } });

    const successor = service.answer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "hello",
      stream: false,
    });
    const enteredWhileReplayPaused = await Promise.race([
      successorEnteredPipeline.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 20)),
    ]);
    expect(enteredWhileReplayPaused).toBe(false);

    const remainingFirstEvents: ChatStreamEvent[] = [];
    for (let next = await first.next(); !next.done; next = await first.next()) {
      remainingFirstEvents.push(next.value);
    }
    expect(remainingFirstEvents.filter((event) => event.type === "chunk").map((event) => event.text).join(""))
      .toBe("x".repeat(344));
    await expect(successorEnteredPipeline).resolves.toBeUndefined();
    await expect(successor).resolves.toMatchObject({ answer: "successor answer" });
  });

  it("does not stream a waiting message once a human teammate has already replied", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    await messageRepository.create({
      conversationId: existingConversation.id,
      workspaceId: "workspace-1",
      role: "assistant",
      content: "Hi, I can help with that.",
      source: "human_agent",
    });
    const { usageLimitPolicy } = createUsageLimitPolicy();
    const retrievalPipeline = {
      interpret: vi.fn(),
      runInterpreted: vi.fn(),
      runWithoutRetrieval: vi.fn(),
    };
    const chatGateway: ChatGateway = {
      answer: vi.fn(async () => "Normal answer."),
      streamAnswer: vi.fn(async function* () {
        yield "Normal answer.";
      }),
    };
    const conversationOwnershipReader: NonNullable<ChatServiceOptions["conversationOwnershipReader"]> = {
      load: vi.fn(async () => humanOwnedRecord(existingConversation.id)),
    };
    const handoffWaitingMessageGenerator: NonNullable<
      ChatServiceOptions["handoffWaitingMessageGenerator"]
    > = {
      generate: vi.fn(async () => "A teammate is joining, please wait."),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(retrievalPipeline as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      undefined,
      undefined,
      conversationOwnershipReader,
      handoffWaitingMessageGenerator,
    );

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "thank you",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual(["status", "status", "done"]);
    expect(events[2]).toMatchObject({
      type: "done",
      answer: "",
      ownership: { state: "human_owned", suppressed: true },
    });
    expect(handoffWaitingMessageGenerator.generate).not.toHaveBeenCalled();
  });

  it("falls back to an empty suppressed answer when waiting-message generation fails", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const { usageLimitPolicy, reservation } = createUsageLimitPolicy();
    const retrievalPipeline = {
      interpret: vi.fn(),
      runInterpreted: vi.fn(),
      runWithoutRetrieval: vi.fn(),
    };
    const chatGateway: ChatGateway = {
      answer: vi.fn(async () => "Normal answer."),
      streamAnswer: vi.fn(async function* () {
        yield "Normal answer.";
      }),
    };
    const conversationOwnershipReader: NonNullable<ChatServiceOptions["conversationOwnershipReader"]> = {
      load: vi.fn(async () => humanOwnedRecord(existingConversation.id)),
    };
    const handoffWaitingMessageGenerator: NonNullable<
      ChatServiceOptions["handoffWaitingMessageGenerator"]
    > = {
      generate: vi.fn(async () => {
        throw new Error("generation failed");
      }),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(retrievalPipeline as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      undefined,
      undefined,
      conversationOwnershipReader,
      handoffWaitingMessageGenerator,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "gracias",
      stream: false,
    });

    expect(response.answer).toBe("");
    expect(response.ownership).toEqual({ state: "human_owned", suppressed: true });
    expect(handoffWaitingMessageGenerator.generate).toHaveBeenCalledOnce();
    expect(reservation.commit).not.toHaveBeenCalled();
  });

  it("preserves the normal answer path when no ownership row exists", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const { usageLimitPolicy, reservation } = createUsageLimitPolicy();
    const chatGateway: ChatGateway = {
      answer: vi.fn(async () => "Normal answer."),
      streamAnswer: vi.fn(async function* () {
        yield "Normal answer.";
      }),
    };
    const conversationOwnershipReader: NonNullable<ChatServiceOptions["conversationOwnershipReader"]> = {
      load: vi.fn(async () => null),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createIntentRoutedNoContextPipeline({
        query: "hello",
      })) as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
      undefined,
      undefined,
      usageLimitPolicy,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      undefined,
      undefined,
      conversationOwnershipReader,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "hello",
      stream: false,
    });

    expect(response.answer).toBe("Normal answer.");
    expect(response.ownership).toBeUndefined();
    expect(conversationOwnershipReader.load).toHaveBeenCalledWith(existingConversation.id);
    expect(reservation.commit).toHaveBeenCalledOnce();
    expect(reservation.release).not.toHaveBeenCalled();
    expect(chatGateway.answer).toHaveBeenCalledOnce();
    const messages = await messageRepository.listByConversationId("workspace-1", existingConversation.id);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  it("attempts the routine before retrieval and skips grounding when it claims the turn", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    let interpretCalls = 0;
    const retrievalPipeline = {
      async interpret() {
        interpretCalls += 1;
        throw new Error("retrieval should not run for a routine turn");
      },
      async runInterpreted() {
        throw new Error("runInterpreted should not run for a routine turn");
      },
      async runWithoutRetrieval() {
        throw new Error("runWithoutRetrieval should not run for a routine turn");
      },
    };
    // A routine that claims the turn, rendering its own reply (no skill / no retrieval).
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: async () => null,
      save: async () => {},
      clear: async () => {},
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "contact.request" }) },
        runner: {
          resume: async () => ({
            response: { answer: "What is your email?" },
            nextState: { sessionId: "s", routineId: "contact.request", path: ["ask_email"], variables: {}, status: "active" },
          }),
        },
      }),
    };
    const inference = new ModelInferencePipelineService({
      metadata: { capability: "chat", provider: "openai", model: "gpt-language" },
      complete: vi.fn(async () => ({
        text: JSON.stringify({ responseLanguage: "et" }),
        usage: { inputTokens: 8, outputTokens: 2, totalTokens: 10, quality: "actual" as const },
      })),
      stream: vi.fn(),
    });
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      {
        async answer() {
          return "Normal answer.";
        },
        async *streamAnswer() {
          yield "Normal answer.";
        },
      },
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      {
        routineStore,
        routineProvider,
        responseLanguageDetector: preEngineResponseLanguageDetector(inference),
      },
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      query: "Ma soovin kellegagi ühendust võtta.",
      stream: false,
    });

    expect(response.answer).toContain("What is your email?");
    expect(response.turnTrace?.summary).toMatchObject({ totalLlmCalls: 1, droppedCallCount: 0 });
    expect(response.turnTrace?.spine.stages.find((stage) => stage.kind === "model_calls")?.outputs?.modelCalls)
      .toEqual([expect.objectContaining({
        operation: "response_language_detection",
        model: "gpt-language",
        stageId: "pre_engine",
      })]);
    // The routine claimed the turn before grounding — retrieval was never attempted.
    expect(interpretCalls).toBe(0);
    const messages = await messageRepository.listByConversationId("workspace-1", response.conversationId);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
  });

  it("cancels during routine activation before the selected executor is invoked", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const conversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    let releaseActivation!: () => void;
    let markActivationStarted!: () => void;
    const activationStarted = new Promise<void>((resolve) => {
      markActivationStarted = resolve;
    });
    const activationRelease = new Promise<void>((resolve) => {
      releaseActivation = resolve;
    });
    let activationCalls = 0;
    const executorDispatch = vi.fn(async () => ({
      disposition: "settled" as const,
      outcome: { status: "completed" as const },
    }));
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: async () => null,
      save: async () => {},
      clear: async () => {},
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: async ({ throwIfCancelled }) => {
        const dispatcher = new RoutineSkillExecutorDispatcher(
          new StaticRoutineSkillResolver([{
            name: "send_side_effect",
            execution: { kind: "internal", adapter: "test" },
          }] as never),
          { resolve: () => ({ dispatch: executorDispatch }) } as never,
          { throwIfCancelled },
        );
        return {
          activator: {
            activate: async () => {
              activationCalls += 1;
              if (activationCalls === 1) {
                markActivationStarted();
                await activationRelease;
                return { kind: "activate" as const, routineId: "side_effect_routine" };
              }
              return null;
            },
          },
          runner: {
            resume: async () => {
              await dispatcher.dispatch({
                skillName: "send_side_effect",
                state: {
                  sessionId: conversation.id,
                  routineId: "side_effect_routine",
                  path: ["send"],
                  variables: {},
                  status: "active",
                },
                turn: {
                  agent: { id: "workspace-1" },
                  sessionId: conversation.id,
                  stagedContext: [],
                },
              } as never);
              return { response: { answer: "stale reply" }, nextState: null };
            },
          },
        };
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(createIntentRoutedNoContextPipeline({ query: "hello" }) as never),
      { async answer() { return "latest reply"; }, async *streamAnswer() { yield "latest reply"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider },
    );

    const first = service.answer({
      workspaceId: "workspace-1",
      conversationId: conversation.id,
      query: "contact me",
      stream: false,
    });
    await activationStarted;
    const latest = service.answer({
      workspaceId: "workspace-1",
      conversationId: conversation.id,
      query: "hello",
      stream: false,
    });
    releaseActivation();

    await expect(first).rejects.toBeInstanceOf(ChatTurnSupersededError);
    await expect(latest).resolves.toMatchObject({ answer: "latest reply" });
    expect(executorDispatch).not.toHaveBeenCalled();
  });

  it("persists approval-resume model calls exactly once in the resumed turn envelope", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const agentRepository = new InMemoryAgentRepository();
    const agent = await agentRepository.create("workspace-1", { name: "Support" });
    const conversation = await conversationRepository.create({ workspaceId: "workspace-1", agentId: agent.id });
    await messageRepository.create({
      conversationId: conversation.id,
      workspaceId: "workspace-1",
      role: "user",
      content: "Palun kinnita tagasimakse.",
    });
    const assistantTurnPersistence = createCapturingAssistantTurnPersistence();
    const inference = new ModelInferencePipelineService({
      metadata: { capability: "chat", provider: "openai", model: "gpt-language-resume" },
      complete: vi.fn(async () => ({
        text: JSON.stringify({ responseLanguage: "et" }),
        usage: { inputTokens: 7, outputTokens: 2, totalTokens: 9, quality: "actual" as const },
      })),
      stream: vi.fn(),
    });
    const conversationEngine = createConversationEngine();
    vi.spyOn(conversationEngine, "resumeAwaitingDecision").mockResolvedValue({
      resumed: true,
      response: { answer: "Tagasimakse on kinnitatud." },
      nextState: null,
      terminal: { kind: "complete", stepId: "refunded" },
      completedState: {
        sessionId: conversation.id,
        routineId: "refund-flow",
        path: ["await-approval", "refunded"],
        variables: {},
        status: "completed",
      },
    });
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: vi.fn(async () => ({
        activator: { activate: vi.fn(async () => null) },
        runner: {} as never,
      })),
    };
    const suspendedRoutineReader: NonNullable<ChatServiceOptions["suspendedRoutineReader"]> = {
      loadSuspended: vi.fn(async () => null),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "unused"; }, async *streamAnswer() { yield "unused"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined,
      { resolve: vi.fn(async () => agent) },
      undefined, undefined, undefined, undefined, undefined,
      conversationEngine,
      {
        routineStore: undefined,
        routineProvider,
        suspendedRoutineReader,
        assistantTurnPersistence,
        responseLanguageDetector: new LlmResponseLanguageDetector(inference),
      },
    );
    const now = new Date("2026-07-19T12:00:00.000Z");
    const record: PendingDecisionRecord = {
      id: "decision-1",
      handle: "refund-approval",
      conversationId: conversation.id,
      sessionId: conversation.id,
      workspaceId: "workspace-1",
      agentId: agent.id,
      routineId: "refund-flow",
      stepId: "await-approval",
      reason: "refund_review",
      options: [{ id: "approve", label: "Approve" }],
      deciderScope: {},
      contentHash: "hash-1",
      status: "resolved",
      decision: { optionId: "approve" },
      decidedBy: "account-1",
      decidedByUserId: null,
      decidedAt: now,
      deadline: null,
      createdAt: now,
      updatedAt: now,
    };

    await service.resumeAwaitingDecisionTurn({
      record,
      optionId: "approve",
      decidedBy: "account-1",
      commit: (work) => work({} as never),
      skillDispatchIdempotencyKey: "approval-decision:decision-1",
    });

    expect(conversationEngine.resumeAwaitingDecision).toHaveBeenCalledWith(expect.objectContaining({
      decision: expect.objectContaining({ idempotencyKey: "approval-decision:decision-1" }),
    }));
    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    const turnTrace = persisted.auditEvent.metadata?.turnTrace as {
      summary?: { totalLlmCalls?: number; droppedCallCount?: number };
      spine?: { stages?: Array<{ kind: string; outputs?: Record<string, unknown> }> };
    };
    expect(turnTrace.summary).toMatchObject({ totalLlmCalls: 1, droppedCallCount: 0 });
    expect(turnTrace.spine?.stages?.find((stage) => stage.kind === "model_calls")?.outputs?.modelCalls)
      .toEqual([expect.objectContaining({
        operation: "response_language_detection",
        model: "gpt-language-resume",
        stageId: "pre_engine",
      })]);
  });

  it("records the consent a walk on from an approval decision shows, with the turn that shows it (#1544)", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const agent = await new InMemoryAgentRepository().create("workspace-1", { name: "Support" });
    const conversation = await conversationRepository.create({ workspaceId: "workspace-1", agentId: agent.id, sourceChannel: "slack" });
    const visitorMessage = await messageRepository.create({ conversationId: conversation.id, workspaceId: "workspace-1", role: "user", content: "Please approve the refund." });
    const assistantTurnPersistence = createCapturingAssistantTurnPersistence();
    const wording = { locale: "en", body: "May we keep your health details for the refund?", agreeLabel: "Yes", declineLabel: "No" };
    const conversationEngine = createConversationEngine();
    vi.spyOn(conversationEngine, "resumeAwaitingDecision").mockResolvedValue({
      resumed: true,
      response: { answer: wording.body },
      nextState: { sessionId: conversation.id, routineId: "refund-flow", path: ["await-approval", "consent:health:ask_health"], variables: {}, status: "active" },
      hostEffects: { consentEvents: [{ kind: "asked", routineId: "refund-flow", consentKey: "health", reask: false, wording }] },
    });
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: vi.fn(async () => ({ activator: { activate: vi.fn(async () => null) }, runner: {} as never })),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "unused"; }, async *streamAnswer() { yield "unused"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined,
      { resolve: vi.fn(async () => agent) },
      undefined, undefined, undefined, undefined, undefined,
      conversationEngine,
      { routineStore: undefined, routineProvider, suspendedRoutineReader: { loadSuspended: vi.fn(async () => null) }, assistantTurnPersistence },
    );
    const now = new Date("2026-11-11T12:00:00.000Z");

    await service.resumeAwaitingDecisionTurn({
      record: {
        id: "decision-1", handle: "refund-approval", conversationId: conversation.id, sessionId: conversation.id,
        workspaceId: "workspace-1", agentId: agent.id, routineId: "refund-flow", stepId: "await-approval", reason: null,
        options: [{ id: "approve", label: "Approve" }], deciderScope: {}, contentHash: "hash-1", status: "resolved",
        decision: { optionId: "approve" }, decidedBy: "account-1", decidedByUserId: null, decidedAt: now, deadline: null,
        createdAt: now, updatedAt: now,
      },
      optionId: "approve",
      decidedBy: "account-1",
      commit: (work) => work({} as never),
    });

    // The turn reads the conversation's channel, so a consent it reaches is shown the way Slack shows one.
    expect(vi.mocked(routineProvider.forTurn).mock.calls[0][0].consent).toMatchObject({
      conversationId: conversation.id,
      sourceChannel: "slack",
    });
    expect(vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0].routineConsent).toEqual({
      agentId: agent.id,
      visitorId: null,
      channel: "slack",
      decisionMessageId: visitorMessage.id,
      events: [{ kind: "asked", routineId: "refund-flow", consentKey: "health", reask: false, wording }],
    });
  });

  it.each([
    {
      ending: "hand-off",
      decision: {
        terminal: { kind: "handoff" as const, stepId: "escalate", collected: { order: "A-17" } },
        handoff: { routineId: "refund-flow", stepId: "escalate", terminalKind: "handoff" as const, collected: { order: "A-17" } },
      },
      // Stored without the reply-only slot count.
      ownershipHandoff: { reason: "routine_handoff", routineId: "refund-flow", stepId: "escalate" },
      notifyType: HANDOFF_NOTIFY_ACTION_TYPE,
      reason: "routine_handoff",
    },
    {
      ending: "completion with a notice",
      decision: {
        terminal: { kind: "complete" as const, stepId: "refunded", collected: { order: "A-17" }, operatorNotice: { subject: "Refund issued" } },
        operatorNotice: {
          routineId: "refund-flow",
          stepId: "refunded",
          terminalKind: "complete" as const,
          collected: { order: "A-17" },
          subject: "Refund issued",
        },
      },
      ownershipHandoff: null,
      notifyType: COMPLETION_NOTIFY_ACTION_TYPE,
      reason: "routine_completed",
    },
  ])("applies a $ending ending reached after an approval like any other turn", async ({ decision, ownershipHandoff, notifyType, reason }) => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const agentRepository = new InMemoryAgentRepository();
    const agent = await agentRepository.create("workspace-1", { name: "Support" });
    const conversation = await conversationRepository.create({ workspaceId: "workspace-1", agentId: agent.id });
    const activationMessage = await messageRepository.create({
      conversationId: conversation.id,
      workspaceId: "workspace-1",
      role: "user",
      content: "Please refund order A-17.",
    });
    const assistantTurnPersistence = createCapturingAssistantTurnPersistence();
    const conversationEngine = createConversationEngine();
    const completedState = {
      sessionId: conversation.id,
      routineId: "refund-flow",
      executionId: "refund-execution",
      startedMessageId: activationMessage.id,
      path: ["await-approval", decision.terminal.stepId],
      variables: { order: "A-17" },
      status: "completed" as const,
      metadata: { terminalKind: decision.terminal.kind, terminalStepId: decision.terminal.stepId },
    };
    vi.spyOn(conversationEngine, "resumeAwaitingDecision").mockImplementation(async (resumeInput) => {
      await resumeInput.suspendedReader.loadSuspended({ sessionId: resumeInput.sessionId });
      return {
        resumed: true,
        response: { answer: "Resumed." },
        nextState: null,
        completedState,
        ...decision,
      };
    });
    const suspendedRoutineReader: NonNullable<ChatServiceOptions["suspendedRoutineReader"]> = {
      loadSuspended: vi.fn(async () => ({
        sessionId: conversation.id,
        routineId: "refund-flow",
        executionId: "refund-execution",
        startedMessageId: activationMessage.id,
        path: ["await-approval"],
        variables: { order: "A-17" },
        status: "suspended" as const,
      })),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "unused"; }, async *streamAnswer() { yield "unused"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined,
      { resolve: vi.fn(async () => agent) },
      undefined, undefined, undefined, undefined, undefined,
      conversationEngine,
      {
        routineStore: undefined,
        routineProvider: {
          describeStartable: async () => [],
          forTurn: vi.fn(async () => ({
            activator: { activate: vi.fn(async () => null) },
            runner: {} as never,
          })),
        },
        suspendedRoutineReader,
        assistantTurnPersistence,
      },
    );
    const now = new Date("2026-07-19T12:00:00.000Z");
    const decisionTransaction = {} as never;

    await service.resumeAwaitingDecisionTurn({
      record: {
        id: "decision-1",
        handle: "refund-approval",
        conversationId: conversation.id,
        sessionId: conversation.id,
        workspaceId: "workspace-1",
        agentId: agent.id,
        routineId: "refund-flow",
        stepId: "await-approval",
        reason: "refund_review",
        options: [{ id: "approve", label: "Approve" }],
        deciderScope: {},
        contentHash: "hash-1",
        status: "resolved",
        decision: { optionId: "approve" },
        decidedBy: "account-1",
        decidedByUserId: null,
        decidedAt: now,
        deadline: null,
        createdAt: now,
        updatedAt: now,
      },
      optionId: "approve",
      decidedBy: "account-1",
      commit: (work) => work(decisionTransaction),
    });

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    // The ending's effects commit in the decision's own transaction, never a separate one.
    expect(persisted.transaction).toBe(decisionTransaction);
    // The run is kept as completed, as a live ending keeps it, so it does not start over (#1457).
    expect(persisted.routineStateTransition).toEqual({ kind: "save", state: completedState });
    expect(persisted.ownershipHandoff ?? null).toEqual(ownershipHandoff);
    if (ownershipHandoff) {
      expect(persisted.ownershipAuditEvent).toMatchObject({ eventType: "hitl.ownership" });
    } else {
      expect(persisted.ownershipAuditEvent ?? null).toBeNull();
    }
    expect(persisted.actions).toContainEqual({
      type: notifyType,
      payload: expect.objectContaining({
        conversationId: conversation.id,
        workspaceId: "workspace-1",
        agentId: agent.id,
        reason,
        routineId: "refund-flow",
        collected: { order: "A-17" },
        routineStartMessageId: activationMessage.id,
      }),
    });
  });

  it("marks the resumed reply when the routine holds a sensitive value, as a live turn's is (#1543)", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const agentRepository = new InMemoryAgentRepository();
    const agent = await agentRepository.create("workspace-1", { name: "Support" });
    const conversation = await conversationRepository.create({ workspaceId: "workspace-1", agentId: agent.id });
    const activationMessage = await messageRepository.create({
      conversationId: conversation.id, workspaceId: "workspace-1", role: "user", content: "Please book physio for my knee.",
    });
    const assistantTurnPersistence = createCapturingAssistantTurnPersistence();
    const conversationEngine = createConversationEngine();
    const completedState = {
      sessionId: conversation.id, routineId: "physio-flow", path: ["await-approval", "booked"],
      variables: { injury: "torn ACL" }, status: "completed" as const,
    };
    vi.spyOn(conversationEngine, "resumeAwaitingDecision").mockImplementation(async (resumeInput) => {
      await resumeInput.suspendedReader.loadSuspended({ sessionId: resumeInput.sessionId });
      return { resumed: true, response: { answer: "Booked." }, nextState: null, completedState, terminal: { kind: "complete" as const, stepId: "booked" } };
    });
    const reporter = {
      describe: vi.fn(() => null),
      describeDeclined: vi.fn(() => null),
      describeInvocation: vi.fn(() => null),
      describeRoutineName: vi.fn(() => null),
      sensitiveSlotKeysHeld: vi.fn(() => ["injury"]),
      sensitiveSlotKeysAwaited: vi.fn(() => []),
      actionResults: vi.fn(() => []),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "unused"; }, async *streamAnswer() { yield "unused"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined,
      { resolve: vi.fn(async () => agent) },
      undefined, undefined, undefined, undefined, undefined,
      conversationEngine,
      {
        routineStore: undefined,
        routineProvider: {
          describeStartable: async () => [],
          forTurn: vi.fn(async () => ({ activator: { activate: vi.fn(async () => null) }, runner: {} as never, reporter })),
        },
        suspendedRoutineReader: {
          loadSuspended: vi.fn(async () => ({
            sessionId: conversation.id, routineId: "physio-flow", startedMessageId: activationMessage.id,
            path: ["await-approval"], variables: { injury: "torn ACL" }, status: "suspended" as const,
          })),
        },
        assistantTurnPersistence,
      },
    );
    const now = new Date("2026-07-19T12:00:00.000Z");

    await service.resumeAwaitingDecisionTurn({
      record: {
        id: "decision-1", handle: "physio-approval", conversationId: conversation.id, sessionId: conversation.id,
        workspaceId: "workspace-1", agentId: agent.id, routineId: "physio-flow", stepId: "await-approval",
        reason: "physio_review", options: [{ id: "approve", label: "Approve" }], deciderScope: {}, contentHash: "hash-1",
        status: "resolved", decision: { optionId: "approve" }, decidedBy: "account-1", decidedByUserId: null,
        decidedAt: now, deadline: null, createdAt: now, updatedAt: now,
      },
      optionId: "approve",
      decidedBy: "account-1",
      commit: (work) => work({} as never),
    });

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(reporter.sensitiveSlotKeysHeld).toHaveBeenCalledWith(completedState);
    expect(persisted.assistantMessage.metadata?.sensitiveSlotKeys).toEqual(["injury"]);
  });

  describe("an approval resume's other outcomes (#1460)", () => {
    // Applies an operator's approval to a routine parked at `manager-approval`, with the engine's
    // decision result built for the conversation the resume runs in.
    const resumeApproval = async (resultFor: (conversationId: string) => ConversationRoutineDecisionResult) => {
      const conversationRepository = new InMemoryConversationRepository();
      const messageRepository = new InMemoryMessageRepository();
      const agentRepository = new InMemoryAgentRepository();
      const agent = await agentRepository.create("workspace-1", { name: "Support" });
      const conversation = await conversationRepository.create({ workspaceId: "workspace-1", agentId: agent.id });
      await messageRepository.create({
        conversationId: conversation.id,
        workspaceId: "workspace-1",
        role: "user",
        content: "Please refund order A-17.",
      });
      const assistantTurnPersistence = createCapturingAssistantTurnPersistence();
      const conversationEngine = createConversationEngine();
      const result = resultFor(conversation.id);
      vi.spyOn(conversationEngine, "resumeAwaitingDecision").mockResolvedValue(result);
      const service = makeChatService(
        conversationRepository,
        messageRepository,
        new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
        { async answer() { return "unused"; }, async *streamAnswer() { yield "unused"; } },
        createAuditService(),
        fallbackReplyComposer,
        undefined, undefined, undefined,
        { resolve: vi.fn(async () => agent) },
        undefined, undefined, undefined, undefined, undefined,
        conversationEngine,
        {
          routineStore: undefined,
          routineProvider: {
            describeStartable: async () => [],
            forTurn: vi.fn(async () => ({
              activator: { activate: vi.fn(async () => null) },
              runner: {} as never,
            })),
          },
          suspendedRoutineReader: { loadSuspended: vi.fn(async () => null) },
          assistantTurnPersistence,
        },
      );
      const now = new Date("2026-07-19T12:00:00.000Z");
      const run = service.resumeAwaitingDecisionTurn({
        record: {
          id: "decision-1",
          handle: "manager-approval-1",
          conversationId: conversation.id,
          sessionId: conversation.id,
          workspaceId: "workspace-1",
          agentId: agent.id,
          routineId: "refund-flow",
          stepId: "manager-approval",
          reason: "refund_review",
          options: [{ id: "approve", label: "Approve" }],
          deciderScope: {},
          contentHash: "hash-1",
          status: "resolved",
          decision: { optionId: "approve" },
          decidedBy: "account-1",
          decidedByUserId: null,
          decidedAt: now,
          deadline: null,
          createdAt: now,
          updatedAt: now,
        },
        optionId: "approve",
        decidedBy: "account-1",
        commit: (work) => work({} as never),
      });
      return { run, result, conversation, agent, assistantTurnPersistence };
    };

    it("asks for the next approval when the routine parks at another gate", async () => {
      const { run, result, conversation, agent, assistantTurnPersistence } = await resumeApproval((conversationId) => ({
        resumed: true,
        response: { answer: "Finance will review the refund next." },
        nextState: {
          sessionId: conversationId,
          routineId: "refund-flow",
          path: ["manager-approval", "finance-approval"],
          variables: { manager_decision: { id: "approve" } },
          status: "suspended",
        },
        hostEffects: {
          awaitingDecision: {
            stepId: "finance-approval",
            options: [{ id: "approve", label: "Approve" }, { id: "reject", label: "Reject" }],
            captureKey: "finance_decision",
            reason: "refund_finance_review",
          },
        },
      }));
      await run;

      const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
      expect(persisted.routineStateTransition).toEqual({ kind: "save", state: result.nextState });
      expect(persisted.pendingDecisionTransition).toMatchObject({
        conversationId: conversation.id,
        routineId: "refund-flow",
        stepId: "finance-approval",
      });
      expect(persisted.actions).toContainEqual({
        type: APPROVAL_REQUEST_ACTION_TYPE,
        payload: expect.objectContaining({
          handle: persisted.pendingDecisionTransition?.handle,
          conversationId: conversation.id,
          agentId: agent.id,
          routineId: "refund-flow",
          stepId: "finance-approval",
        }),
      });
    });

    it("fails a resume that yields instead of wiping the routine", async () => {
      const { run, assistantTurnPersistence } = await resumeApproval(() => ({
        resumed: true,
        yielded: true,
        response: { answer: "" },
        nextState: null,
      }));

      await expect(run).rejects.toThrow("approval_resume_yielded");
      expect(assistantTurnPersistence.completeAssistantTurn).not.toHaveBeenCalled();
    });

    it("fails an ending reported without the completed run to keep", async () => {
      const { run, assistantTurnPersistence } = await resumeApproval(() => ({
        resumed: true,
        response: { answer: "Refund issued." },
        nextState: null,
        terminal: { kind: "complete", stepId: "refunded" },
      }));

      await expect(run).rejects.toThrow("approval_resume_without_routine_state");
      expect(assistantTurnPersistence.completeAssistantTurn).not.toHaveBeenCalled();
    });
  });

  it("skips routine activation when a suspended routine exists for the conversation", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: vi.fn(async () => null),
      save: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: vi.fn(async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "contact.request" }) },
        runner: {
          resume: async () => ({
            response: { answer: "Routine should not run." },
            nextState: {
              sessionId: existingConversation.id,
              routineId: "contact.request",
              path: ["ask_email"],
              variables: {},
              status: "active" as const,
            },
          }),
        },
      })),
    };
    const suspendedState: RoutineState = {
      sessionId: existingConversation.id,
      routineId: "contact.request",
      path: ["await_approval"],
      variables: {},
      status: "suspended",
    };
    const suspendedRoutineReader: NonNullable<ChatServiceOptions["suspendedRoutineReader"]> = {
      loadSuspended: vi.fn(async () => suspendedState),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline({
        async interpret() {
          return {
            retrievalQuery: "hello",
            shouldRetrieve: false,
            reason: "direct",
          };
        },
        async runInterpreted() {
          throw new Error("retrieval should not run for a direct guard turn");
        },
        async runWithoutRetrieval() {
          return {
            rewrittenQuery: "hello",
            contexts: [],
            prompt: "",
            citations: [],
            responseIdentity: null,
            responseSettings: {
              citationDisplayEnabled: true,
              suggestedQuestionsEnabled: true,
              suggestedQuestionsCount: 3,
              customInstruction: "",
              responseLanguagePolicy: "match_user_question",
            },
            diagnostics: {
              rewriteStatus: "skipped",
              retrievalSkipped: true,
            },
            trace: {
              traceId: "trace_direct",
              startedAt: "2026-01-01T00:00:00.000Z",
              stages: [],
              links: [],
            },
          };
        },
      }) as never),
      {
        async answer() {
          return "Normal answer.";
        },
        async *streamAnswer() {
          yield "Normal answer.";
        },
      },
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      { routineStore, routineProvider, suspendedRoutineReader },
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "hello",
      stream: false,
    });

    expect(response.answer).toBe("Normal answer.");
    expect(suspendedRoutineReader.loadSuspended).toHaveBeenCalledWith({ sessionId: existingConversation.id });
    expect(routineProvider.forTurn).not.toHaveBeenCalled();
  });

  it("attempts routine activation when no suspended routine exists for the conversation", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: vi.fn(async () => null),
      save: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: vi.fn(async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "contact.request" }) },
        runner: {
          resume: async () => ({
            response: { answer: "What is your email?" },
            nextState: {
              sessionId: existingConversation.id,
              routineId: "contact.request",
              path: ["ask_email"],
              variables: {},
              status: "active" as const,
            },
          }),
        },
      })),
    };
    const suspendedRoutineReader: NonNullable<ChatServiceOptions["suspendedRoutineReader"]> = {
      loadSuspended: vi.fn(async () => null),
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline({
        async interpret() {
          throw new Error("retrieval should not run when routine claims the turn");
        },
        async runInterpreted() {
          throw new Error("retrieval should not run when routine claims the turn");
        },
        async runWithoutRetrieval() {
          throw new Error("direct answer should not run when routine claims the turn");
        },
      }) as never),
      {
        async answer() {
          return "Normal answer.";
        },
        async *streamAnswer() {
          yield "Normal answer.";
        },
      },
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      { routineStore, routineProvider, suspendedRoutineReader },
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: "Ma soovin kellegagi ühendust võtta.",
      stream: false,
    });

    expect(response.answer).toContain("What is your email?");
    expect(suspendedRoutineReader.loadSuspended).toHaveBeenCalledWith({ sessionId: existingConversation.id });
    expect(routineProvider.forTurn).toHaveBeenCalledOnce();
  });

  it("never maps a tool call to a pending clarification: the named routine starts and the question stays pending", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const existingConversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: vi.fn(async () => null),
      save: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    };
    // The activator the provider hands an invocation turn admits the named routine; a pending
    // routine-activation clarification would otherwise substitute its own forced activator.
    const activate = vi.fn(async () => ({ kind: "activate" as const, routineId: "start_return", variables: { orderId: "A-1" } }));
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: vi.fn(async () => ({
        activator: { activate },
        runner: {
          resume: async () => ({
            response: { answer: "Why is it coming back?" },
            nextState: {
              sessionId: existingConversation.id,
              routineId: "start_return",
              path: ["ask_reason"],
              variables: { orderId: "A-1" },
              status: "active" as const,
            },
          }),
        },
      })),
    };
    const pendingClarification = {
      sessionId: existingConversation.id,
      source: "routine_activation",
      candidates: [{ id: "book_demo", label: "Book a demo", confidence: 0.8, payload: { routineId: "book_demo" } }],
      askedEventId: "assistant-1",
      status: "pending" as const,
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
    };
    const clarification = {
      clarifier: {
        phraseQuestion: vi.fn(async () => "unused"),
        mapReply: vi.fn(async () => ({ kind: "chosen" as const, id: "book_demo" })),
      },
      clarificationStore: {
        loadPending: vi.fn(async () => pendingClarification),
        save: vi.fn(async () => {}),
        clear: vi.fn(async () => {}),
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline({
        async interpret() {
          throw new Error("retrieval should not run when the invoked routine claims the turn");
        },
        async runInterpreted() {
          throw new Error("retrieval should not run when the invoked routine claims the turn");
        },
        async runWithoutRetrieval() {
          throw new Error("direct answer should not run when the invoked routine claims the turn");
        },
      }) as never),
      {
        async answer() {
          return "Normal answer.";
        },
        async *streamAnswer() {
          yield "Normal answer.";
        },
      },
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      { routineStore, routineProvider },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      clarification,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      conversationId: existingConversation.id,
      query: 'start_return {"orderId":"A-1"}',
      routineInvocation: { toolName: "start_return", input: { orderId: "A-1" } },
      stream: false,
    });

    expect(response.answer).toContain("Why is it coming back?");
    expect(clarification.clarifier.mapReply).not.toHaveBeenCalled();
    expect(clarification.clarificationStore.clear).not.toHaveBeenCalled();
    expect(activate).toHaveBeenCalledOnce();
  });

  // A routine that emits an action and reaches a terminal step (clears its state).
  const emittingRoutine = (order: string[]) => {
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: async () => null,
      save: async () => { order.push("save"); },
      clear: async () => { order.push("clear"); },
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "contact.request" }) },
        runner: {
          resume: async () => ({
            response: { answer: "Got it — someone will be in touch." },
            nextState: null,
            actions: [{ type: "contact.send", payload: { email: "a@b.c" } }],
          }),
        },
      }),
    };
    return { routineStore, routineProvider };
  };

  const coverageRoutineService = (input: {
    handoffAndAwaitingDecision?: boolean;
    failReactionRecord?: boolean;
    senseCompatible?: boolean;
    clarify?: boolean;
    directiveOnly?: boolean;
    conversationRepository?: InMemoryConversationRepository;
    blockFirstAssessment?: { started: () => void; release: Promise<void> };
    assistantTurnPersistence?: ChatServiceOptions["assistantTurnPersistence"];
    /** Skills the coverage routine's skill steps ran that acted outside the conversation. */
    skillsWithExternalEffects?: string[];
  } = {}) => {
    const persistedReactions: Parameters<ConversationCoverageReactionRecorder["record"]>[0][] = [];
    const pendingClarifications: unknown[] = [];
    const coverageHeadRecorder = {
      // Mirrors the real recorder (#1260, FR-016/017): persist, hand the saved
      // record to `onAssessment` so the live session seeds a truthful
      // `not_evaluated` baseline, then delegate to the engine's own sink.
      wrapVerdictSink: (
        { onAssessment }: { onAssessment?: (input: { assessment: unknown; record?: unknown }) => void },
        inner: { report: (input: { assessment: unknown }) => Promise<{ decision: "proceed" | "yield_turn" }> },
      ) => ({
        report: async ({ assessment }: { assessment: unknown }) => {
          onAssessment?.({
            assessment,
            record: { ...(assessment as object), id: "assessment-1", assessedAt: new Date(), createdAt: new Date() },
          });
          return inner.report({ assessment });
        },
      }),
      createReactionRecorder: ({ onRecorded }: { onRecorded?: (reaction: Parameters<ConversationCoverageReactionRecorder["record"]>[0]) => void }) => ({
        record: async (reaction: Parameters<ConversationCoverageReactionRecorder["record"]>[0]) => {
          if (input.failReactionRecord) {
            throw new Error("coverage reaction store unavailable");
          }
          persistedReactions.push(reaction);
          onRecorded?.(reaction);
        },
      }),
    } as unknown as NonNullable<ChatServiceOptions["coverageHeadRecorder"]>;
    let answerCalls = 0;
    // The coverage verdict is the answer envelope's own head now (#1260): the fake
    // gateway reports "unanswered" from a valid_v2 head instead of a separate
    // pre-compose assessor, so the barrier that used to delay `.assess()` now
    // delays the one model call that produces it.
    const unansweredEnvelope = (answer: string): string => JSON.stringify({
      coverage: "unanswered_insufficient_evidence",
      requestFocus: "the requested consultation",
      outcome: "no_support",
      answer,
      v: 2,
      claims: [],
      suggestions: [],
      grounding: "degraded",
    });
    const awaitBlockOnFirstCall = async () => {
      if (input.blockFirstAssessment && answerCalls++ === 0) {
        input.blockFirstAssessment.started();
        await input.blockFirstAssessment.release;
      }
    };
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: async () => null,
      loadCompleted: async () => [],
      save: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: async () => ({
        activator: { activate: async () => null },
        ...(!input.directiveOnly ? { coverageActivator: {
          evaluateCandidates: () => [{ routineId: "coverage.follow-up", decision: "candidate" as const, reasonCode: "coverage_criteria_candidate" }],
          activate: async () => input.clarify
            ? {
                kind: "clarify" as const,
                candidates: [{
                  id: "coverage-choice",
                  label: "Arrange a consultation",
                  confidence: 0.8,
                  payload: { routineId: "coverage.follow-up" },
                }],
              }
            : ({ kind: "activate" as const, routineId: "coverage.follow-up" }),
        } } : {}),
        runner: {
          resume: async ({ state }) => ({
            response: { answer: "I can arrange a consultation." },
            ...(input.skillsWithExternalEffects ? { skillsWithExternalEffects: input.skillsWithExternalEffects } : {}),
            nextState: input.handoffAndAwaitingDecision
              ? { ...state, path: ["operator_review"], status: "suspended" as const }
              : { ...state, path: ["consultation"], status: "active" as const },
            ...(input.handoffAndAwaitingDecision
              ? {
                  terminal: {
                    kind: "handoff" as const,
                    stepId: "operator_review",
                    collected: { program: "Yoga retreat", arrival_date: "2026-10-12" },
                    operatorNotice: {},
                  },
                  hostEffects: {
                    awaitingDecision: {
                      stepId: "operator_review",
                      captureKey: "operator_approval",
                      options: [{ id: "approve", label: "Approve" }],
                    },
                  },
                }
              : {}),
          }),
        },
      }),
    };
    const service = makeChatService(
      input.conversationRepository ?? new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController(asChatActivityPipeline(createGroundedPipeline()) as never),
      {
        async answer() {
          await awaitBlockOnFirstCall();
          return unansweredEnvelope("unused");
        },
        async *streamAnswer() {
          await awaitBlockOnFirstCall();
          yield unansweredEnvelope("unused");
        },
      },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider, assistantTurnPersistence: input.assistantTurnPersistence },
      undefined, undefined, undefined,
      input.senseCompatible ? undefined : {
        interpretChatTurn: async () => ({
          route: "retrieval" as const,
          framing: { isIdentityQuestion: false },
          rewriteProposal: {
            rewrittenQuery: "known topic",
            semanticQuery: "known topic",
            lexicalQuery: "known topic",
            queryShape: "general_grounding" as const,
            temporalQueryMode: "none" as const,
            retrievalSubqueries: [],
            turnKind: "fresh_subject" as const,
            relatedEntities: [],
            unresolved: false,
            confidence: 0.9,
          },
        }),
      },
      input.senseCompatible ? { detect: async () => [] } : undefined, undefined,
      input.clarify ? {
        clarifier: {
          phraseQuestion: async () => "Would you like me to arrange a consultation?",
          mapReply: async () => ({ kind: "chosen" as const, id: "coverage-choice" }),
        },
        clarificationStore: {
          loadPending: async () => null,
          save: async (pending) => { pendingClarifications.push(pending); },
          clear: async () => {},
        },
      } : undefined,
      coverageHeadRecorder,
    );
    return { service, persistedReactions, routineStore, pendingClarifications };
  };

  it("returns the evaluated coverage interaction trace only after a coverage routine commits in nonstream and stream paths", async () => {
    const nonstream = coverageRoutineService();
    const response = await nonstream.service.answer({ workspaceId: "workspace-1", query: "Please arrange a consultation.", stream: false });
    expect(response.answer).toBe("I can arrange a consultation.");
    expect(nonstream.persistedReactions).toHaveLength(1);
    expect(response.interactionTrace).toMatchObject({
      state: "evaluated",
      consumedAssessment: { coverage: "unanswered", reason: "insufficient_evidence" },
      decisions: [expect.objectContaining({ target: "routine", targetId: "coverage.follow-up", decision: "activated" })],
    });

    const streaming = coverageRoutineService();
    const events: ChatStreamEvent[] = [];
    for await (const event of streaming.service.streamAnswer({ workspaceId: "workspace-1", query: "Please arrange a consultation.", stream: true })) {
      events.push(event);
    }
    const done = events.find((event) => event.type === "done");
    expect(done).toMatchObject({
      interactionTrace: {
        state: "evaluated",
        consumedAssessment: { coverage: "unanswered", reason: "insufficient_evidence" },
        decisions: [expect.objectContaining({ target: "routine", targetId: "coverage.follow-up", decision: "activated" })],
      },
    });
    expect(streaming.persistedReactions).toHaveLength(1);
  });

  it("reports the skills a coverage takeover's routine ran outside the conversation on the final stream event", async () => {
    const coverage = coverageRoutineService({ skillsWithExternalEffects: ["customer_email.send"] });
    const assembly = (coverage.service as unknown as {
      chatTurnAssembly: { streamPreparedByEngine: (...args: unknown[]) => AsyncIterable<{ type: string }> };
    }).chatTurnAssembly;
    const streamPreparedByEngine = assembly.streamPreparedByEngine.bind(assembly);
    const finals: Array<{ type: string; skillsWithExternalEffects?: string[] }> = [];
    assembly.streamPreparedByEngine = async function* (...args: unknown[]) {
      for await (const event of streamPreparedByEngine(...args)) {
        if (event.type === "final") finals.push(event);
        yield event;
      }
    };

    for await (const _event of coverage.service.streamAnswer({ workspaceId: "workspace-1", query: "Please arrange a consultation.", stream: true })) {
      // Drain the turn.
    }

    expect(finals).toHaveLength(1);
    expect(finals[0]?.skillsWithExternalEffects).toEqual(["customer_email.send"]);
    expect(coverage.routineStore.save).toHaveBeenCalledOnce();
  });

  it.each([false, true])("activates coverage routines and commits their effects through the public sense-compatible %s path", async (stream) => {
    const coverage = coverageRoutineService({ senseCompatible: true });
    const request = { workspaceId: "workspace-1", query: "Please arrange a consultation.", stream };

    const response = stream
      ? await (async () => {
          const events: ChatStreamEvent[] = [];
          for await (const event of coverage.service.streamAnswer(request)) events.push(event);
          return events.find((event) => event.type === "done");
        })()
      : await coverage.service.answer(request);

    expect(response).toMatchObject({
      answer: "I can arrange a consultation.",
      interactionTrace: {
        state: "evaluated",
        decisions: [expect.objectContaining({ target: "routine", targetId: "coverage.follow-up", decision: "activated" })],
      },
    });
    expect(coverage.routineStore.save).toHaveBeenCalledOnce();
    expect(coverage.persistedReactions).toHaveLength(1);
  });

  it.each([
    { senseCompatible: false, stream: false }, { senseCompatible: true, stream: false },
    { senseCompatible: false, stream: true }, { senseCompatible: true, stream: true },
  ])("defers directive-only coverage reactions until the public $stream/$senseCompatible lifecycle commits", async ({ senseCompatible, stream }) => {
    const coverage = coverageRoutineService({ senseCompatible, directiveOnly: true });
    const request = { workspaceId: "workspace-1", query: "Please arrange a consultation.", stream };
    const response = stream
      ? await (async () => {
          const events: ChatStreamEvent[] = [];
          for await (const event of coverage.service.streamAnswer(request)) events.push(event);
          return events.find((event) => event.type === "done");
        })()
      : await coverage.service.answer(request);
    if (!response) {
      throw new Error("expected a response");
    }
    expect(response.interactionTrace).toMatchObject({ state: "evaluated" });
    expect(coverage.persistedReactions).toHaveLength(1);
  });

  it("does not commit a buffered directive-only reaction when a competing turn supersedes it", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const conversation = await conversationRepository.create({ workspaceId: "workspace-1" });
    let release!: () => void;
    let started!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const assessed = new Promise<void>((resolve) => { started = resolve; });
    const coverage = coverageRoutineService({
      directiveOnly: true,
      conversationRepository,
      blockFirstAssessment: { started, release: barrier },
    });
    const first = coverage.service.answer({
      workspaceId: "workspace-1", conversationId: conversation.id, query: "Please arrange a consultation.", stream: false,
    });
    await assessed;
    const latest = coverage.service.answer({
      workspaceId: "workspace-1", conversationId: conversation.id, query: "A new question", stream: false,
    });
    release();

    await expect(first).rejects.toBeInstanceOf(ChatTurnSupersededError);
    await expect(latest).resolves.toMatchObject({ answer: "unused" });
    expect(coverage.persistedReactions).toHaveLength(1);
  });

  it.each([
    { senseCompatible: false, stream: false }, { senseCompatible: true, stream: false },
    { senseCompatible: false, stream: true }, { senseCompatible: true, stream: true },
  ])("does not evaluate directive-only coverage when the public $stream/$senseCompatible lifecycle rejects", async ({ senseCompatible, stream }) => {
    const assistantTurnPersistence = {
      completeAssistantTurn: vi.fn(async () => { throw new Error("transaction rejected"); }),
    } satisfies NonNullable<ChatServiceOptions["assistantTurnPersistence"]>;
    const coverage = coverageRoutineService({ senseCompatible, directiveOnly: true, assistantTurnPersistence });
    const request = { workspaceId: "workspace-1", query: "Please arrange a consultation.", stream };
    if (stream) {
      await expect((async () => {
        for await (const _event of coverage.service.streamAnswer(request)) { /* drain */ }
      })()).rejects.toThrow("transaction rejected");
    } else {
      await expect(coverage.service.answer(request)).rejects.toThrow("transaction rejected");
    }
    expect(coverage.persistedReactions).toEqual([]);
  });

  it.each([false, true])("renders and persists a coverage clarification through the public %s ChatService path", async (senseCompatible) => {
    const coverage = coverageRoutineService({ senseCompatible, clarify: true });
    const response = await coverage.service.answer({
      workspaceId: "workspace-1",
      query: "Please arrange a consultation.",
      stream: false,
    });

    expect(response.answer).toBe("Would you like me to arrange a consultation?");
    expect(coverage.pendingClarifications).toEqual([
      expect.objectContaining({
        source: "routine_activation",
        candidates: [expect.objectContaining({ id: "coverage-choice" })],
        status: "pending",
      }),
    ]);
  });

  it.each([false, true])("forwards coverage handoff and approval effects through the public sense-compatible %s path", async (stream) => {
    const assistantTurnPersistence = createCapturingAssistantTurnPersistence();
    const coverage = coverageRoutineService({
      senseCompatible: true,
      handoffAndAwaitingDecision: true,
      assistantTurnPersistence,
    });

    if (stream) {
      for await (const _event of coverage.service.streamAnswer({
        workspaceId: "workspace-1",
        query: "Please arrange a consultation.",
        stream: true,
      })) {
        // Drain the public stream to its lifecycle boundary.
      }
    } else {
      await coverage.service.answer({
        workspaceId: "workspace-1",
        query: "Please arrange a consultation.",
        stream: false,
      });
    }

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.ownershipHandoff).toEqual({
      reason: "routine_handoff",
      routineId: "coverage.follow-up",
      stepId: "operator_review",
    });
    expect(persisted.routineStateTransition).toMatchObject({
      kind: "save",
      state: { routineId: "coverage.follow-up", status: "suspended" },
    });
    expect(persisted.pendingDecisionTransition).toMatchObject({ routineId: "coverage.follow-up" });
    expect(persisted.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: HANDOFF_NOTIFY_ACTION_TYPE,
        payload: expect.objectContaining({
          routineId: "coverage.follow-up",
          stepId: "operator_review",
          collected: { program: "Yoga retreat", arrival_date: "2026-10-12" },
        }),
      }),
      expect.objectContaining({ type: APPROVAL_REQUEST_ACTION_TYPE }),
    ]));
  });

  it.each([false, true])("forwards coverage routine handoff and suspended approval effects through the public %s path", async (stream) => {
    const assistantTurnPersistence = createCapturingAssistantTurnPersistence();
    const coverage = coverageRoutineService({
      handoffAndAwaitingDecision: true,
      assistantTurnPersistence,
    });

    if (stream) {
      for await (const _event of coverage.service.streamAnswer({
        workspaceId: "workspace-1",
        query: "Please arrange a consultation.",
        stream: true,
      })) {
        // Consume the public stream so ChatService reaches its post-commit response.
      }
    } else {
      await coverage.service.answer({
        workspaceId: "workspace-1",
        query: "Please arrange a consultation.",
        stream: false,
      });
    }

    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.ownershipHandoff).toEqual({
      reason: "routine_handoff",
      routineId: "coverage.follow-up",
      stepId: "operator_review",
    });
    expect(persisted.pendingDecisionTransition).toMatchObject({
      routineId: "coverage.follow-up",
      stepId: "operator_review",
      options: [{ id: "approve", label: "Approve" }],
    });
    expect(persisted.routineStateTransition).toMatchObject({
      kind: "save",
      state: expect.objectContaining({ routineId: "coverage.follow-up", status: "suspended" }),
    });
    expect(persisted.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }),
      expect.objectContaining({ type: APPROVAL_REQUEST_ACTION_TYPE }),
    ]));
  });

  it.each([false, true])("does not commit deferred coverage state or reactions when public %s lifecycle persistence rejects", async (stream) => {
    const assistantTurnPersistence = {
      completeAssistantTurn: vi.fn(async () => {
        throw new Error("assistant turn transaction rejected");
      }),
    } satisfies NonNullable<ChatServiceOptions["assistantTurnPersistence"]>;
    const coverage = coverageRoutineService({ assistantTurnPersistence });
    const request = {
      workspaceId: "workspace-1",
      query: "Please arrange a consultation.",
      stream,
    };

    if (stream) {
      await expect((async () => {
        for await (const _event of coverage.service.streamAnswer(request)) {
          // Consume the public stream until lifecycle persistence rejects.
        }
      })()).rejects.toThrow("assistant turn transaction rejected");
    } else {
      await expect(coverage.service.answer(request)).rejects.toThrow("assistant turn transaction rejected");
    }

    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    expect(coverage.routineStore.save).not.toHaveBeenCalled();
    expect(coverage.persistedReactions).toEqual([]);
  });

  it.each([false, true])("keeps a truthful not-evaluated coverage trace when the post-commit reaction recorder fails in public %s mode", async (stream) => {
    const coverage = coverageRoutineService({ failReactionRecord: true });
    const request = {
      workspaceId: "workspace-1",
      query: "Please arrange a consultation.",
      stream,
    };

    const response = stream
      ? await (async () => {
          const events: ChatStreamEvent[] = [];
          for await (const event of coverage.service.streamAnswer(request)) {
            events.push(event);
          }
          return events.find((event) => event.type === "done");
        })()
      : await coverage.service.answer(request);

    // The head recorder persists the verdict from the sink `report()` call and
    // seeds `not_evaluated` before the reaction pass ever runs (#1260,
    // FR-016/017), so a reaction-commit failure still leaves a truthful
    // baseline rather than no record at all.
    expect(response).toMatchObject({
      answer: "I can arrange a consultation.",
      interactionTrace: {
        state: "not_evaluated",
        decisions: [],
      },
    });
    expect(coverage.routineStore.save).toHaveBeenCalledOnce();
    expect(coverage.persistedReactions).toEqual([]);
  });

  it("enqueues the routine's action before advancing routine state (recoverable until enqueued)", async () => {
    const order: string[] = [];
    const { routineStore, routineProvider } = emittingRoutine(order);
    const actionOutbox: NonNullable<ChatServiceOptions["actionOutbox"]> = {
      enqueue: async () => {
        order.push("enqueue");
        return { id: "a1", duplicate: false };
      },
    };
    const service = makeChatService(
      new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "x"; }, async *streamAnswer() { yield "x"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider, actionOutbox },
    );

    await service.answer({ workspaceId: "workspace-1", query: "contact me", stream: false });

    // The action is durably enqueued first; only then is the completed routine state saved.
    expect(order).toEqual(["enqueue", "save"]);
  });

  it("does not advance routine state when the action enqueue fails (so the request is not lost)", async () => {
    const order: string[] = [];
    const { routineStore, routineProvider } = emittingRoutine(order);
    const actionOutbox: NonNullable<ChatServiceOptions["actionOutbox"]> = {
      enqueue: async () => {
        order.push("enqueue");
        throw new Error("outbox unavailable");
      },
    };
    const messageRepository = new InMemoryMessageRepository();
    const service = makeChatService(
      new InMemoryConversationRepository(),
      messageRepository,
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "x"; }, async *streamAnswer() { yield "x"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider, actionOutbox },
    );

    await expect(
      service.answer({ workspaceId: "workspace-1", query: "contact me", stream: false }),
    ).rejects.toThrow();

    // Enqueue was attempted, but the routine was never advanced — it resumes next turn.
    expect(order).toEqual(["enqueue"]);
  });

  it("streams the routine confirmation only after the action is durably enqueued", async () => {
    const order: string[] = [];
    const { routineStore, routineProvider } = emittingRoutine(order);
    const actionOutbox: NonNullable<ChatServiceOptions["actionOutbox"]> = {
      enqueue: async () => {
        order.push("enqueue");
        return { id: "a1", duplicate: false };
      },
    };
    const service = makeChatService(
      new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "x"; }, async *streamAnswer() { yield "x"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider, actionOutbox },
    );

    for await (const event of service.streamAnswer({ workspaceId: "workspace-1", query: "contact me", stream: true })) {
      if (event.type === "chunk") {
        order.push("chunk");
      }
    }

    // The confirmation chunk is streamed only after enqueue + routine-state advance.
    expect(order).toEqual(["enqueue", "save", "chunk"]);
  });

  it("does not expose tentative routine progress before a guarded routine result is available", async () => {
    let releaseRunner!: () => void;
    let markRunnerStarted!: () => void;
    const runnerStarted = new Promise<void>((resolve) => { markRunnerStarted = resolve; });
    const runnerBlocked = new Promise<void>((resolve) => { releaseRunner = resolve; });
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: async () => null,
      save: async () => {},
      clear: async () => {},
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "contact.request" }) },
        runner: {
          resume: async () => {
            markRunnerStarted();
            await runnerBlocked;
            return {
              response: { answer: "What is your email?" },
              nextState: {
                sessionId: "s",
                routineId: "contact.request",
                path: ["ask_email"],
                variables: {},
                status: "active" as const,
              },
            };
          },
        },
      }),
    };
    const service = makeChatService(
      new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "x"; }, async *streamAnswer() { yield "x"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider },
    );
    const stream = service.streamAnswer({ workspaceId: "workspace-1", query: "contact me", stream: true });
    const events = stream[Symbol.asyncIterator]();

    await expect(events.next()).resolves.toMatchObject({ value: { type: "status", stage: "interpreting" } });
    await expect(events.next()).resolves.toMatchObject({ value: { type: "conversation" } });
    const composing = events.next();
    await runnerStarted;
    await expect(Promise.race([
      composing.then(() => "emitted" as const),
      Promise.resolve("pending" as const),
    ])).resolves.toBe("pending");
    releaseRunner();
    await expect(composing).resolves.toMatchObject({ value: { type: "status", stage: "composing" } });
    while (!(await events.next()).done) {
      // drain
    }
  });

  it("keeps public status progression stable when a routine yields to retrieval", async () => {
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: async () => null,
      save: async () => {},
      clear: async () => {},
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "yielding.routine" }) },
        runner: {
          resume: async () => ({
            yielded: true,
            response: { answer: "" },
            nextState: null,
          }),
        },
      }),
    };
    const service = makeChatService(
      new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController(asChatActivityPipeline(createRetrievalMissPipeline()) as never),
      { async answer() { return "unused"; }, async *streamAnswer() { yield "unused"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined,
      groundedSkillCapabilities,
      undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider },
    );

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "missing topic",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.filter((event) => event.type === "status").map((event) => event.stage))
      .toEqual(["interpreting", "searching", "composing"]);
  });

  it("never streams the routine confirmation when the action enqueue fails", async () => {
    const order: string[] = [];
    const { routineStore, routineProvider } = emittingRoutine(order);
    const actionOutbox: NonNullable<ChatServiceOptions["actionOutbox"]> = {
      enqueue: async () => {
        order.push("enqueue");
        throw new Error("outbox unavailable");
      },
    };
    const service = makeChatService(
      new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "x"; }, async *streamAnswer() { yield "x"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider, actionOutbox },
    );

    const streamedChunk = { value: false };
    await expect(
      (async () => {
        for await (const event of service.streamAnswer({ workspaceId: "workspace-1", query: "contact me", stream: true })) {
          if (event.type === "chunk") {
            streamedChunk.value = true;
          }
        }
      })(),
    ).rejects.toThrow();

    // The visitor never saw a "sent" confirmation, and the routine was not advanced.
    expect(streamedChunk.value).toBe(false);
    expect(order).toEqual(["enqueue"]);
  });

  it.each([false, true])("notifies operators of a completion with a notice on the %s path, and the agent keeps answering", async (stream) => {
    const humanOwned = new Set<string>();
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "routine_booking" }) },
        runner: {
          resume: async () => ({
            response: { answer: "Your request is in. Is there anything else I can help you with?" },
            nextState: null,
            terminal: {
              kind: "complete" as const,
              stepId: "booked",
              collected: { name: "Ada Lovelace", arrival: "2026-10-12" },
              operatorNotice: { subject: "New booking: {{slot.name}}", intro: "Confirm the room." },
            },
          }),
        },
      }),
    };
    const assistantTurnPersistence: NonNullable<ChatServiceOptions["assistantTurnPersistence"]> = {
      completeAssistantTurn: vi.fn(async (input) => {
        // What the real persistence does with a hand-off: the conversation becomes human-owned.
        if (input.ownershipHandoff) humanOwned.add(input.assistantMessage.conversationId);
        return { message: {
          id: input.assistantMessage.id!,
          conversationId: input.assistantMessage.conversationId,
          workspaceId: input.assistantMessage.workspaceId,
          role: "assistant" as const,
          content: input.assistantMessage.content,
          metadata: input.assistantMessage.metadata,
          skillName: input.assistantMessage.skillName,
          skillOutcome: input.assistantMessage.skillOutcome,
          skillStatus: input.assistantMessage.skillStatus,
          createdAt: new Date(),
        }, committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: Boolean(input.ownershipHandoff) } };
      }),
    };
    const conversationOwnershipReader: NonNullable<ChatServiceOptions["conversationOwnershipReader"]> = {
      load: vi.fn(async (conversationId: string) => humanOwned.has(conversationId) ? humanOwnedRecord(conversationId) : null),
    };
    const service = makeChatService(
      new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "x"; }, async *streamAnswer() { yield "x"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      {
        routineStore: { loadActive: async () => null, save: vi.fn(async () => {}), clear: vi.fn(async () => {}) },
        routineProvider,
        assistantTurnPersistence,
      },
      undefined,
      conversationOwnershipReader,
    );
    const runTurn = async (conversationId?: string) => {
      const request = { workspaceId: "workspace-1", query: "Book me a room", stream, ...(conversationId ? { conversationId } : {}) };
      if (!stream) {
        return service.answer(request);
      }
      for await (const _event of service.streamAnswer(request)) {
        // Drain the stream to its committed turn.
      }
      return null;
    };

    await runTurn();

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    const conversationId = persisted.assistantMessage.conversationId;
    expect(persisted.ownershipHandoff ?? null).toBeNull();
    expect(persisted.ownershipAuditEvent ?? null).toBeNull();
    expect(persisted.actions).toContainEqual({
      type: COMPLETION_NOTIFY_ACTION_TYPE,
      payload: expect.objectContaining({
        conversationId,
        workspaceId: "workspace-1",
        reason: "routine_completed",
        routineId: "routine_booking",
        stepId: "booked",
        collected: { name: "Ada Lovelace", arrival: "2026-10-12" },
        notice: { subject: "New booking: {{slot.name}}", intro: "Confirm the room." },
      }),
    });
    expect(persisted.actions ?? []).not.toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));

    const next = await runTurn(conversationId);

    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledTimes(2);
    expect(vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[1][0].assistantMessage.content)
      .toBe("Your request is in. Is there anything else I can help you with?");
    if (next) {
      expect(next.ownership?.suppressed ?? false).toBe(false);
    }
  });

  it("threads routine handoff terminals into ownership handoff and notification action", async () => {
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: async () => null,
      save: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "routine_support" }) },
        runner: {
          resume: async () => ({
            response: { answer: "A person will help you from here." },
            nextState: null,
            terminal: {
              kind: "handoff" as const,
              stepId: "handoff_terminal",
              collected: { topic: "billing", callback_requested: true },
              operatorNotice: {},
            },
          }),
        },
      }),
    };
    const assistantTurnPersistence: NonNullable<ChatServiceOptions["assistantTurnPersistence"]> = {
      completeAssistantTurn: vi.fn(async (input) => ({ message: {
        id: input.assistantMessage.id!,
        conversationId: input.assistantMessage.conversationId,
        workspaceId: input.assistantMessage.workspaceId,
        role: "assistant" as const,
        content: input.assistantMessage.content,
        metadata: input.assistantMessage.metadata,
        skillName: input.assistantMessage.skillName,
        skillOutcome: input.assistantMessage.skillOutcome,
        skillStatus: input.assistantMessage.skillStatus,
        createdAt: new Date(),
      }, committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: false } })),
    };
    const service = makeChatService(
      new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "x"; }, async *streamAnswer() { yield "x"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider, assistantTurnPersistence },
    );

    const response = await service.answer({ workspaceId: "workspace-1", query: "human please", stream: false });

    expect(response.answer).toBe("A person will help you from here.");
    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage.content).toBe("A person will help you from here.");
    expect(persisted.ownershipHandoff).toEqual({
      reason: "routine_handoff",
      routineId: "routine_support",
      stepId: "handoff_terminal",
    });
    expect(persisted.actions).toContainEqual({
      type: HANDOFF_NOTIFY_ACTION_TYPE,
      payload: expect.objectContaining({
        conversationId: response.conversationId,
        workspaceId: "workspace-1",
        agentId: response.agentId,
        reason: "routine_handoff",
        routineId: "routine_support",
        stepId: "handoff_terminal",
        collected: { topic: "billing", callback_requested: true },
      }),
    });
    expect(persisted.ownershipAuditEvent).toMatchObject({
      eventType: "hitl.ownership",
      eventStatus: "success",
      metadata: {
        action: "handoff_requested",
        reason: "routine_handoff",
        conversationId: response.conversationId,
        agentId: response.agentId,
        workspaceId: "workspace-1",
        routineId: "routine_support",
        stepId: "handoff_terminal",
      },
    });
  });

  it("threads a visitor stuck past the re-ask limit (#1384) into ownership handoff with reason routine_stuck", async () => {
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: async () => null,
      save: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "routine_support" }) },
        runner: {
          resume: async () => ({
            response: { answer: "A person will continue from here." },
            nextState: null,
            terminal: {
              kind: "stuck" as const,
              stepId: "ask_contact",
              collected: { topic: "billing" },
            },
          }),
        },
      }),
    };
    const assistantTurnPersistence: NonNullable<ChatServiceOptions["assistantTurnPersistence"]> = {
      completeAssistantTurn: vi.fn(async (input) => ({ message: {
        id: input.assistantMessage.id!,
        conversationId: input.assistantMessage.conversationId,
        workspaceId: input.assistantMessage.workspaceId,
        role: "assistant" as const,
        content: input.assistantMessage.content,
        metadata: input.assistantMessage.metadata,
        skillName: input.assistantMessage.skillName,
        skillOutcome: input.assistantMessage.skillOutcome,
        skillStatus: input.assistantMessage.skillStatus,
        createdAt: new Date(),
      }, committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: false } })),
    };
    const service = makeChatService(
      new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "x"; }, async *streamAnswer() { yield "x"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider, assistantTurnPersistence },
    );

    const response = await service.answer({ workspaceId: "workspace-1", query: "still stuck", stream: false });

    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.ownershipHandoff).toEqual({
      reason: "routine_stuck",
      routineId: "routine_support",
      stepId: "ask_contact",
    });
    expect(persisted.actions).toContainEqual({
      type: HANDOFF_NOTIFY_ACTION_TYPE,
      payload: expect.objectContaining({
        conversationId: response.conversationId,
        workspaceId: "workspace-1",
        agentId: response.agentId,
        reason: "routine_stuck",
        routineId: "routine_support",
        stepId: "ask_contact",
        collected: { topic: "billing" },
      }),
    });
    expect(persisted.ownershipAuditEvent).toMatchObject({
      eventType: "hitl.ownership",
      metadata: {
        action: "handoff_requested",
        reason: "routine_stuck",
        routineId: "routine_support",
        stepId: "ask_contact",
      },
    });
  });

  it("does not request ownership or notify operators for normal routine terminals", async () => {
    const routineStore: NonNullable<ChatServiceOptions["routineStore"]> = {
      loadActive: async () => null,
      save: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
    };
    const routineProvider: NonNullable<ChatServiceOptions["routineProvider"]> = {
      describeStartable: async () => [],
      forTurn: async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "routine_support" }) },
        runner: {
          resume: async () => ({
            response: { answer: "All set." },
            nextState: null,
            terminal: { kind: "complete" as const, stepId: "done" },
          }),
        },
      }),
    };
    const assistantTurnPersistence: NonNullable<ChatServiceOptions["assistantTurnPersistence"]> = {
      completeAssistantTurn: vi.fn(async (input) => ({ message: {
        id: input.assistantMessage.id!,
        conversationId: input.assistantMessage.conversationId,
        workspaceId: input.assistantMessage.workspaceId,
        role: "assistant" as const,
        content: input.assistantMessage.content,
        metadata: input.assistantMessage.metadata,
        skillName: input.assistantMessage.skillName,
        skillOutcome: input.assistantMessage.skillOutcome,
        skillStatus: input.assistantMessage.skillStatus,
        createdAt: new Date(),
      }, committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: false } })),
    };
    const service = makeChatService(
      new InMemoryConversationRepository(),
      new InMemoryMessageRepository(),
      new RetrievalTurnController({ async interpret() { throw new Error("no retrieval"); } } as never),
      { async answer() { return "x"; }, async *streamAnswer() { yield "x"; } },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      createConversationEngine(),
      { routineStore, routineProvider, assistantTurnPersistence },
    );

    const response = await service.answer({ workspaceId: "workspace-1", query: "finish", stream: false });

    expect(response.answer).toBe("All set.");
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.ownershipHandoff).toBeNull();
    expect(persisted.ownershipAuditEvent).toBeNull();
    expect(persisted.actions ?? []).not.toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));
  });

  it("requests ownership and notifies operators for non-streaming retrieval misses when the agent opts in", async () => {
    const { service, assistantTurnPersistence } = await createRetrievalHandoffTestService({
      handoffOnRetrievalMiss: true,
      retrievalPipeline: createRetrievalMissPipeline(),
      chatGateway: {
        async answer() {
          return "unused";
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });

    const response = await service.answer({ workspaceId: "workspace-1", query: "missing topic", stream: false });

    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage.skillOutcome).toBe(SKILL_TURN_OUTCOME.RETRIEVAL_NO_CONTEXT.outcome);
    expect(persisted.ownershipHandoff).toEqual({ reason: "retrieval_miss" });
    expect(persisted.actions).toContainEqual({
      type: HANDOFF_NOTIFY_ACTION_TYPE,
      payload: expect.objectContaining({
        conversationId: response.conversationId,
        workspaceId: "workspace-1",
        agentId: response.agentId,
        reason: "retrieval_miss",
      }),
    });
  });

  it("does not hand off an out-of-scope decline, which is not a retrieval miss", async () => {
    const { service, assistantTurnPersistence } = await createRetrievalHandoffTestService({
      handoffOnRetrievalMiss: true,
      retrievalPipeline: createRetrievalMissPipeline(),
      fallbackComposer: outOfScopeReplyComposer,
      chatGateway: {
        async answer() {
          return "unused";
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });

    await service.answer({ workspaceId: "workspace-1", query: "what is the capital of Mars", stream: false });

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage.skillOutcome).toBe(SKILL_TURN_OUTCOME.RETRIEVAL_OUT_OF_SCOPE.outcome);
    expect(persisted.ownershipHandoff).toBeNull();
    expect(persisted.actions ?? []).not.toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));
  });

  it("reports unavailable retrieval generation as a skill failure without a retrieval-miss handoff", async () => {
    const { service, assistantTurnPersistence } = await createRetrievalHandoffTestService({
      handoffOnRetrievalMiss: true,
      retrievalPipeline: createRetrievalMissPipeline(),
      fallbackComposer: {
        async composeNoContext() {
          return {
            text: "I can't respond right now.",
            declineReason: "generation_unavailable",
          };
        },
      },
      chatGateway: {
        async answer() {
          return "unused";
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });

    await service.answer({ workspaceId: "workspace-1", query: "missing topic", stream: false });

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage).toMatchObject({
      skillName: "retrieval.answer",
      skillOutcome: "unavailable",
      skillStatus: "failed",
    });
    expect(persisted.ownershipHandoff).toBeNull();
    expect(persisted.actions ?? []).not.toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));
  });

  it("does not hand off a blank direct reply, which never ran retrieval", async () => {
    const { service, assistantTurnPersistence } = await createRetrievalHandoffTestService({
      handoffOnRetrievalMiss: true,
      retrievalPipeline: createIntentRoutedNoContextPipeline({
        query: "What is your name?",
        responseIdentity: { name: "Marta" },
      }),
      chatGateway: {
        async answer() {
          throw new BlankChatAnswerError();
        },
        async *streamAnswer() {
          yield "";
        },
      },
    });

    await service.answer({ workspaceId: "workspace-1", query: "What is your name?", stream: false });

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage).toMatchObject({
      skillName: "direct.answer",
      skillOutcome: "direct",
      skillStatus: "completed",
    });
    expect(persisted.ownershipHandoff).toBeNull();
    expect(persisted.actions ?? []).not.toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));
  });

  const blankDeclineGateway = (outcome: "no_support" | "out_of_scope"): ChatGateway => {
    const raw = JSON.stringify({
      coverage: "unanswered_insufficient_evidence",
      requestFocus: "the known topic",
      outcome,
      answer: "",
      v: 2,
      claims: [],
      suggestions: [],
      grounding: "degraded",
    });
    return {
      async answer() {
        return raw;
      },
      async *streamAnswer() {
        yield raw;
      },
    };
  };

  const persistBlankDeclineTurn = async (input: {
    outcome: "no_support" | "out_of_scope";
    fallbackComposer: FallbackReplyComposer;
    stream: boolean;
  }) => {
    const { service, assistantTurnPersistence } = await createRetrievalHandoffTestService({
      handoffOnRetrievalMiss: true,
      retrievalPipeline: createGroundedPipeline(),
      chatGateway: blankDeclineGateway(input.outcome),
      fallbackComposer: input.fallbackComposer,
    });
    const request = { workspaceId: "workspace-1", query: "known topic", stream: input.stream };
    if (input.stream) {
      for await (const _event of service.streamAnswer(request)) {
        // Drain the public stream to its lifecycle boundary.
      }
    } else {
      await service.answer(request);
    }
    return vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
  };

  it.each([false, true])(
    "does not hand off an out_of_scope decline committed without text when the decline model calls it a content gap (stream %s)",
    async (stream) => {
      const persisted = await persistBlankDeclineTurn({ outcome: "out_of_scope", fallbackComposer: fallbackReplyComposer, stream });

      expect(persisted.assistantMessage.skillOutcome).toBe(SKILL_TURN_OUTCOME.RETRIEVAL_OUT_OF_SCOPE.outcome);
      expect(persisted.ownershipHandoff).toBeNull();
      expect(persisted.actions ?? []).not.toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));
    },
  );

  it.each([false, true])(
    "hands off a no_support decline committed without text when the decline model calls it out of scope (stream %s)",
    async (stream) => {
      const persisted = await persistBlankDeclineTurn({ outcome: "no_support", fallbackComposer: outOfScopeReplyComposer, stream });

      expect(persisted.assistantMessage.skillOutcome).toBe(SKILL_TURN_OUTCOME.RETRIEVAL_NO_CONTEXT.outcome);
      expect(persisted.ownershipHandoff).toEqual({ reason: "retrieval_miss" });
      expect(persisted.actions).toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));
    },
  );

  it("does not request ownership or notify operators for non-streaming retrieval misses when the agent is not opted in", async () => {
    const { service, assistantTurnPersistence } = await createRetrievalHandoffTestService({
      handoffOnRetrievalMiss: false,
      retrievalPipeline: createRetrievalMissPipeline(),
      chatGateway: {
        async answer() {
          return "unused";
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });

    await service.answer({ workspaceId: "workspace-1", query: "missing topic", stream: false });

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage.skillOutcome).toBe(SKILL_TURN_OUTCOME.RETRIEVAL_NO_CONTEXT.outcome);
    expect(persisted.ownershipHandoff).toBeNull();
    expect(persisted.actions ?? []).not.toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));
  });

  it("does not request ownership or notify operators for non-streaming grounded answers when the agent opts in", async () => {
    const { service, assistantTurnPersistence } = await createRetrievalHandoffTestService({
      handoffOnRetrievalMiss: true,
      retrievalPipeline: createGroundedPipeline(),
      chatGateway: {
        async answer() {
          return groundingEnvelope("The guide covers known topic details.[[1]]", "grounded");
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });

    await service.answer({ workspaceId: "workspace-1", query: "known topic", stream: false });

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage.skillOutcome).toBe(SKILL_TURN_OUTCOME.RETRIEVAL_GROUNDED.outcome);
    expect(persisted.ownershipHandoff).toBeNull();
    expect(persisted.actions ?? []).not.toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));
  });

  it("requests ownership and notifies operators for streaming retrieval misses when the agent opts in", async () => {
    const { service, assistantTurnPersistence } = await createRetrievalHandoffTestService({
      handoffOnRetrievalMiss: true,
      retrievalPipeline: createRetrievalMissPipeline(),
      chatGateway: {
        async answer() {
          return "unused";
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({ workspaceId: "workspace-1", query: "missing topic", stream: true })) {
      events.push(event);
    }

    const done = events.find((event) => event.type === "done");
    expect(done?.type).toBe("done");
    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage.skillOutcome).toBe(SKILL_TURN_OUTCOME.RETRIEVAL_NO_CONTEXT.outcome);
    expect(persisted.ownershipHandoff).toEqual({ reason: "retrieval_miss" });
    expect(persisted.actions).toContainEqual({
      type: HANDOFF_NOTIFY_ACTION_TYPE,
      payload: expect.objectContaining({
        conversationId: done?.conversationId,
        workspaceId: "workspace-1",
        agentId: done?.agentId,
        reason: "retrieval_miss",
      }),
    });
  });

  it("does not request ownership or notify operators for streaming retrieval misses when the agent is not opted in", async () => {
    const { service, assistantTurnPersistence } = await createRetrievalHandoffTestService({
      handoffOnRetrievalMiss: false,
      retrievalPipeline: createRetrievalMissPipeline(),
      chatGateway: {
        async answer() {
          return "unused";
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });

    for await (const _event of service.streamAnswer({ workspaceId: "workspace-1", query: "missing topic", stream: true })) {
      // drain
    }

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage.skillOutcome).toBe(SKILL_TURN_OUTCOME.RETRIEVAL_NO_CONTEXT.outcome);
    expect(persisted.ownershipHandoff).toBeNull();
    expect(persisted.actions ?? []).not.toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));
  });

  it("does not request ownership or notify operators for streaming grounded answers when the agent opts in", async () => {
    const { service, assistantTurnPersistence } = await createRetrievalHandoffTestService({
      handoffOnRetrievalMiss: true,
      retrievalPipeline: createGroundedPipeline(),
      chatGateway: {
        async answer() {
          return "unused";
        },
        async *streamAnswer() {
          yield groundingEnvelope("The guide covers known topic details.[[1]]", "grounded");
        },
      },
    });

    for await (const _event of service.streamAnswer({ workspaceId: "workspace-1", query: "known topic", stream: true })) {
      // drain
    }

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage.skillOutcome).toBe(SKILL_TURN_OUTCOME.RETRIEVAL_GROUNDED.outcome);
    expect(persisted.ownershipHandoff).toBeNull();
    expect(persisted.actions ?? []).not.toContainEqual(expect.objectContaining({ type: HANDOFF_NOTIFY_ACTION_TYPE }));
  });

  it("can render a non-streaming answer through an injected conversation engine", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const createMessage = vi.spyOn(messageRepository, "create");
    const auditService = createAuditService();
    const chatGateway: ChatGateway = {
      async answer() {
        return "Normal answer.";
      },
      async *streamAnswer() {
        yield "Normal answer.";
      },
    };
    let processedSessionId: string | null = null;
    const conversationEngine: ConversationEngine = {
      async attemptRoutine() {
        return null;
      },
      async resumeAwaitingDecision() {
        return { resumed: false, response: { answer: "" }, nextState: null };
      },
      async processTurn(input) {
        processedSessionId = input.sessionId;
        const history = await input.stores.loadHistory({ sessionId: input.sessionId });
        const turn = {
          agent: input.agent,
          sessionId: input.sessionId,
          inputEvent: input.inputEvent,
          history,
          stagedContext: [],
          steering: [],
        };
        const decision = await input.selector.select({
          turn,
          skills: input.skills,
          directives: await input.directiveMatcher.match({ turn, directives: input.directives }),
        });
        const selected = decision.selected[0];
        const skill = input.skills.find((candidate) => candidate.name === selected?.skillName);
        if (!selected || !skill) {
          throw new Error("expected a selected skill");
        }
        const outcome = await input.dispatcher.dispatch({ skill, turn, selected });
        const response = await input.composer.compose({ turn, outcomes: [outcome], decision });
        return {
          sessionId: input.sessionId,
          events: [],
          decision,
          outcomes: [outcome],
          response,
          trace: {
            traceId: "test-engine",
            startedAt: new Date().toISOString(),
            stages: [],
          },
        };
      },
      async *processTurnStream() {
        throw new Error("processTurnStream should not be used in this test");
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createIntentRoutedNoContextPipeline({
        query: "I need help",
      })) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      conversationEngine,
    );

    const originalPrepare = ChatSessionPreparer.prototype.prepare;
    const prepare = vi.spyOn(ChatSessionPreparer.prototype, "prepare");
    prepare.mockImplementation(async function (this: ChatSessionPreparer, ...args) {
      vi.advanceTimersByTime(8000);
      return originalPrepare.apply(this, args);
    });
    try {
      const response = await service.answer({
        workspaceId: "workspace-1",
        query: "I need help",
        stream: false,
      });

      expect(processedSessionId).toBe(response.conversationId);
      expect(response.answer).toBe("Normal answer.");
      const messages = await messageRepository.listByConversationId("workspace-1", response.conversationId);
      expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
      const persistedAssistant = createMessage.mock.calls
        .map(([input]) => input)
        .find((input) => input.role === "assistant") as { totalLatencyMs?: number } | undefined;
      expect(persistedAssistant?.totalLatencyMs).toBe(8000);
    } finally {
      prepare.mockRestore();
      vi.useRealTimers();
    }
  });

  it("records the conversation engine trace in chat.answer audit metadata when the engine selects and dispatches", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const chatGateway: ChatGateway = {
      async answer() {
        return "Normal answer.";
      },
      async *streamAnswer() {
        yield "Normal answer.";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createIntentRoutedNoContextPipeline({
        query: "I need help",
      })) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      // Real engine: drives selection + dispatch and produces the turn trace.
      createConversationEngine(),
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      query: "I need help",
      stream: false,
    });

    const answerEvent = auditService.events.find(
      (event) => event.eventType === "chat.answer" && event.eventStatus === "success",
    );
    expect(answerEvent).toBeDefined();
    const metadata = answerEvent?.metadata as {
      activityTrace?: unknown;
      turnTrace?: { spine?: { stages?: Array<{ kind: string; outputs?: Record<string, unknown> }> } };
    };
    // The retrieval-derived activity trace stays unchanged (behavior-preserving).
    expect(metadata.activityTrace).toBeDefined();
    // The engine's selection/dispatch trace is now the envelope spine.
    const engineTrace = metadata.turnTrace?.spine;
    expect(engineTrace).toBeDefined();
    const selectionStage = engineTrace?.stages?.find((stage) => stage.kind === "skill_selection");
    // The engine routes on the turn route: a direct turn selects the direct answer
    // skill (not retrieval), so selection is genuinely capability-based now.
    expect(selectionStage?.outputs?.selectedSkills).toContain("direct.answer");
    expect(engineTrace?.stages?.some((stage) => stage.kind === "skill_dispatch")).toBe(true);
    expect(response.answer).toBe("Normal answer.");
  });

  it("records the conversation engine trace for streamed terminal answers when the engine is wired", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const chatGateway: ChatGateway = {
      async answer() {
        return "Normal answer.";
      },
      async *streamAnswer() {
        yield "Normal";
        yield " answer.";
      },
    };
    const inference = new ModelInferencePipelineService({
      metadata: { capability: "chat", provider: "openai", model: "gpt-language-stream" },
      complete: vi.fn(async () => ({
        text: JSON.stringify({ responseLanguage: "en" }),
        usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6, quality: "actual" as const },
      })),
      stream: vi.fn(),
    });
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createIntentRoutedNoContextPipeline({
        query: "I need help",
      })) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createConversationEngine(),
      {
        routineStore: undefined,
        routineProvider: undefined,
        responseLanguageDetector: preEngineResponseLanguageDetector(inference),
      },
    );

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "I need help",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.filter((event) => event.type === "chunk").map((event) => event.text).join("")).toBe("Normal answer.");
    const doneEvent = events.find((event): event is Extract<ChatStreamEvent, { type: "done" }> => event.type === "done");
    expect(doneEvent?.answer).toBe("Normal answer.");
    const answerEvent = auditService.events.find(
      (event) => event.eventType === "chat.answer" && event.eventStatus === "success",
    );
    const metadata = answerEvent?.metadata as {
      turnTrace?: {
        summary?: Record<string, unknown>;
        spine?: { stages?: Array<{ kind: string; outputs?: Record<string, unknown> }> };
      };
    };
    const engineTrace = metadata.turnTrace?.spine;
    expect(engineTrace).toBeDefined();
    expect(engineTrace?.stages?.find((stage) => stage.kind === "skill_selection")?.outputs?.selectedSkills)
      .toContain("direct.answer");
    expect(engineTrace?.stages?.some((stage) => stage.kind === "compose")).toBe(true);
    expect(metadata.turnTrace?.summary).toMatchObject({ totalLlmCalls: 1, droppedCallCount: 0 });
    expect(engineTrace?.stages?.find((stage) => stage.kind === "model_calls")?.outputs?.modelCalls)
      .toEqual([expect.objectContaining({
        operation: "response_language_detection",
        model: "gpt-language-stream",
        stageId: "pre_engine",
      })]);
  });

  it("excludes inference-backed suggestion enrichment from streamed and non-streamed turn rollups", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const languageInference = new ModelInferencePipelineService({
      metadata: { capability: "chat", provider: "openai", model: "gpt-language-rollup" },
      complete: vi.fn(async () => ({
        text: JSON.stringify({ responseLanguage: "en" }),
        usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6, quality: "actual" as const },
      })),
      stream: vi.fn(),
    });
    const suggestionComplete = vi.fn(async () => ({
      text: "contact_human",
      usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5, quality: "actual" as const },
    }));
    const suggestionInference = new ModelInferencePipelineService({
      metadata: { capability: "chat", provider: "openai", model: "gpt-suggestion-enrichment" },
      complete: suggestionComplete,
      stream: vi.fn(),
    });
    const suggestionProvider = {
      name: "inference-backed-suggestion",
      async evaluate(context: { workspaceId: string; conversationId: string }) {
        await suggestionInference.complete({
          operation: {
            workspaceId: context.workspaceId,
            conversationId: context.conversationId,
            surface: "assistant",
            operation: "suggestion_enrichment",
            attemptKey: `${context.conversationId}:suggestion-enrichment`,
          },
          prompt: "Decide whether to offer a contact action.",
        });
        return {
          text: "Contact a person",
          kind: "contact_human",
          action: { kind: "start_intent" as const, intent: { skillName: "contact.request" } },
        };
      },
    };
    const chatActionSuggestionService = new ChatActionSuggestionService(
      new ChatActionSuggestionRegistry([suggestionProvider]),
    );
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createGroundedPipeline()) as never),
      {
        async answer() {
          return groundingEnvelope("The guide covers known topic details.[[1]]", "grounded");
        },
        async *streamAnswer() {
          yield groundingEnvelope("The guide covers known topic details.[[1]]", "grounded");
        },
      },
      createAuditService(),
      fallbackReplyComposer,
      undefined, undefined, undefined, undefined, undefined,
      chatActionSuggestionService,
      groundedSkillCapabilities,
      undefined, undefined,
      createConversationEngine(),
      {
        routineStore: undefined,
        routineProvider: undefined,
        responseLanguageDetector: new LlmResponseLanguageDetector(languageInference),
      },
    );

    const nonStreamed = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does the guide cover?",
      stream: false,
    });
    const streamedEvents: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      conversationId: nonStreamed.conversationId,
      query: "Can you explain it again?",
      stream: true,
    })) {
      streamedEvents.push(event);
    }
    const streamed = streamedEvents.find(
      (event): event is Extract<ChatStreamEvent, { type: "done" }> => event.type === "done",
    );

    expect(suggestionComplete).toHaveBeenCalledTimes(2);
    expect(nonStreamed.suggestions).toContainEqual(expect.objectContaining({ kind: "contact_human" }));
    expect(streamedEvents.some((event) => event.type === "suggestions")).toBe(true);
    expect(nonStreamed.turnTrace?.summary?.totalLlmCalls).toBe(1);
    expect(streamed?.turnTrace?.summary?.totalLlmCalls).toBe(1);
    expect(nonStreamed.turnTrace?.spine.stages.find((stage) => stage.kind === "model_calls")?.outputs?.modelCalls)
      .toEqual([expect.objectContaining({ operation: "response_language_detection" })]);
    expect(streamed?.turnTrace?.spine.stages.find((stage) => stage.kind === "model_calls")?.outputs?.modelCalls)
      .toEqual([expect.objectContaining({ operation: "response_language_detection" })]);
  });

  it("persists the normalized assistant answer only after the stream completes", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Intro",
              content: "full answer",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Intro" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope("full answer[[1]]", []);
      },
      async *streamAnswer() {
        yield "full answer[[";
        yield "1]]";
        yield `\n${SUGGESTIONS_SENTINEL}\n${envelopeTail("full answer[[1]]")}`;
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const events: ChatStreamEvent[] = [];

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "What does this page do?",
      stream: true,
    })) {
      events.push(event);

      if (event.type === "chunk") {
        expect(event.text).not.toContain("[[");
        const [conversationId] = conversationRepository.items.keys();
        const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
        expect(persisted.map((message) => message.role)).toEqual(["user"]);
      }
    }

    expect(events.map((event) => event.type)).toEqual([
      "status",
      "conversation",
      "status",
      "status",
      "chunk",
      "chunk",
      "done",
    ]);
    expect(events.slice(0, 4)).toEqual([
      { type: "status", stage: "interpreting" },
      { type: "conversation", conversationId: expect.any(String) },
      { type: "status", stage: "searching" },
      { type: "status", stage: "composing" },
    ]);
    // The last word waits for the next chunk: an `@` after it would make it an email address.
    expect(events[4]).toEqual({ type: "chunk", text: "full " });
    expect(events[5]).toEqual({ type: "chunk", text: "answer" });
    expect(events[6]).toEqual({
      type: "done",
      conversationId: expect.any(String),
      agentId: "workspace-1",
      agentName: "",
      assistantMessageId: expect.any(String),
      requestMessageId: expect.any(String),
      route: {
        type: "retrieval",
        reason: "evidence_required",
      },
      answer: "full answer",
      skillOutcome: "grounded",
      answerOutcome: "grounded_success",
      citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Intro" }],
      answerSegments: [{ text: "full answer", citationIndices: [0] }],
      suggestions: undefined,
      // Every completed turn carries the coverage slot; this fixture records no head verdict.
      answerCoverage: {
        availability: "not_recorded",
        originatingTurnId: expect.any(String),
        originatingRequestId: expect.any(String),
      },
      activitySummary: expect.objectContaining({
        parsedQuery: expect.objectContaining({
          originalQuery: "page do",
          semanticQuery: "page do",
          lexicalQuery: "page do",
        }),
        candidateCounts: {
          semantic: 1,
          lexical: 1,
          temporal: 0,
          merged: 1,
          final: 1,
        },
        fallbackApplied: false,
        rerankStatus: "skipped",
        rewrite: expect.objectContaining({
          status: "skipped",
          eligible: false,
          ran: false,
        }),
      }),
      activityTrace: expect.objectContaining({
        stages: expect.arrayContaining([
          expect.objectContaining({
            stageId: "answer",
            kind: "answer_outcome",
            status: "applied",
          }),
        ]),
      }),
      turnTrace: expect.objectContaining({
        version: 1,
        spine: expect.objectContaining({
          stages: expect.arrayContaining([
            expect.objectContaining({
              kind: "skill_dispatch",
              subTrace: expect.objectContaining({ namespace: "retrieval" }),
            }),
          ]),
        }),
      }),
    });

    const [conversationId] = conversationRepository.items.keys();
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(persisted.map((message) => ({ role: message.role, content: message.content }))).toEqual([
      { role: "user", content: "What does this page do?" },
      { role: "assistant", content: "full answer" },
    ]);
    expect(auditService.events[0]?.metadata?.workflow).toBe("chat.turn");
    expect(auditService.events[0]?.metadata?.executionClass).toBe("interactive_synchronous");
    expect(auditService.events[0]?.metadata?.rewriteContinuityState).toEqual({
      activeSubject: "Intro",
      relatedEntities: [],
      groundedTitles: ["Intro"],
    });
  });

  it("streams prose without citation tokens and attaches citations in the final event", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "how should i start meditating",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Meditation Tips",
              content: "Keep meditation practice short and simple. Begin with a few minutes each day instead of starting with a long session.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Meditation Tips" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "start meditating",
              lexicalQuery: "start meditating",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope("Keep meditation practice short and simple. Begin with a few minutes each day[[1]].", []);
      },
      async *streamAnswer() {
        yield "Keep meditation practice short ";
        yield "and simple. Begin with a few minutes each day[[1]].";
        yield `\n${SUGGESTIONS_SENTINEL}\n${envelopeTail("Keep meditation practice short and simple. Begin with a few minutes each day[[1]].")}`;
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const events: ChatStreamEvent[] = [];

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "How should I start meditating?",
      stream: true,
    })) {
      events.push(event);
      if (event.type === "chunk") {
        expect(event.text).not.toContain("[[");
        expect(event.text).not.toContain("]]");
      }
    }

    const streamedText = events
      .filter((event): event is Extract<ChatStreamEvent, { type: "chunk" }> => event.type === "chunk")
      .map((event) => event.text)
      .join("");
    const done = events.find((event): event is Extract<ChatStreamEvent, { type: "done" }> => event.type === "done");

    expect(streamedText).toBe("Keep meditation practice short and simple. Begin with a few minutes each day.");
    expect(done).toEqual(expect.objectContaining({
      answer: "Keep meditation practice short and simple. Begin with a few minutes each day.",
      citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Meditation Tips" }],
      answerSegments: [
        {
          text: "Keep meditation practice short and simple. Begin with a few minutes each day",
          citationIndices: [0],
        },
        { text: "." },
      ],
    }));
  });

  it("streams grounded prose token-by-token after the first citation instead of batching per citation", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const fullAnswer =
      "The first supporting claim is fully grounded in the provided source material. "
      + "This following sentence continues the explanation without its own citation marker. "
      + "And a third sentence streams in as the model keeps generating more tokens. "
      + "Finally a closing sentence wraps things up neatly.";
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "explain the grounded topic",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Source",
              content: fullAnswer,
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Source" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "grounded topic",
              lexicalQuery: "grounded topic",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    // Only the first sentence carries a citation; the rest is un-cited prose that
    // is part of the final grounded answer. The provider emits each sentence as a
    // separate streaming chunk.
    const chatGateway: ChatGateway = {
      async answer() {
        return fullAnswer;
      },
      async *streamAnswer() {
        yield "The first supporting claim is fully grounded in the provided source material[[1]]. ";
        yield "This following sentence continues the explanation without its own citation marker. ";
        yield "And a third sentence streams in as the model keeps generating more tokens. ";
        yield "Finally a closing sentence wraps things up neatly.";
        yield `\n${SUGGESTIONS_SENTINEL}\n${envelopeTail(fullAnswer)}`;
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const chunks: string[] = [];
    let doneAnswer = "";
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "Explain the grounded topic.",
      stream: true,
    })) {
      if (event.type === "chunk") {
        expect(event.text).not.toContain("[[");
        expect(event.text).not.toContain("]]");
        chunks.push(event.text);
      } else if (event.type === "done") {
        doneAnswer = event.answer ?? "";
      }
    }

    // Per-citation batching emitted only two body chunks (the cited prefix, then
    // every later sentence dumped together at finalize). Latching on the first
    // citation streams the trailing prose incrementally instead.
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(chunks.join("").trim()).toBe(doneAnswer);
    expect(doneAnswer).toBe(fullAnswer);
  });

  // #1517: anchor syntax (an under-closed `[[?]`/`[[12]`, a bracketed span) must stream the
  // same way it is rendered at the end: the live "chunk" text, once joined, has to equal
  // the sanitized `done.answer` no matter where the provider happened to split its chunks.
  it("streams the same text as the sanitized done.answer across under-closed citation marker chunkings", async () => {
    const lead = "The first supporting claim is fully grounded in the provided source material[[1]]. ";
    const leadSanitized = "The first supporting claim is fully grounded in the provided source material. ";
    const scenarios: Array<{ name: string; chunks: string[]; expected: string }> = [
      {
        // The exact chunking #1517 reported: the marker and the words right after it
        // land in the chunk that opens the marker, with a later complete citation.
        name: "`?` marker then a later complete citation",
        chunks: [`${lead}claim[[?] more words here.`, " Next sentence[[2]]."],
        expected: `${leadSanitized}claim more words here. Next sentence.`,
      },
      {
        // The exact chunking #1517 reported for a digit marker: the confirming text
        // arrives far enough past the marker to have overflowed the old carry cap.
        name: "digit marker with a long confirming tail",
        chunks: [`${lead}claim[[1] this is a long sentence that keeps going`, " and more."],
        expected: `${leadSanitized}claim this is a long sentence that keeps going and more.`,
      },
      {
        name: "a chunk boundary in the middle of the marker itself",
        chunks: [`${lead}claim[[?`, "] more words here. Next sentence[[2]]."],
        expected: `${leadSanitized}claim more words here. Next sentence.`,
      },
      {
        // A bracketed span that is not a citation is still anchor syntax: it goes from
        // the stream the same way it goes from the finished answer.
        name: "a bracketed span split after its digits",
        chunks: [`${lead}The topic [[12x`, "yz]] was notable."],
        expected: `${leadSanitized}The topic  was notable.`,
      },
      {
        name: "a bracketed page title split inside it",
        chunks: [`${lead}See [[Example `, "Page]] for details."],
        expected: `${leadSanitized}See  for details.`,
      },
      {
        // A literal `[[` still within the anchor bound when the answer ends could have
        // closed, so the stream holds it to the very end and then releases it as text.
        name: "a literal `[[` that never closes before the answer ends",
        chunks: [`${lead}see [[Exam`, "ple Page for details."],
        expected: `${leadSanitized}see [[Example Page for details.`,
      },
    ];

    for (const scenario of scenarios) {
      const rawAnswer = scenario.chunks.join("");
      const conversationRepository = new InMemoryConversationRepository();
      const messageRepository = new InMemoryMessageRepository();
      const auditService = createAuditService();
      const retrievalPipeline = {
        async run() {
          return {
            rewrittenQuery: "explain the grounded topic",
            contexts: [
              { chunkId: "chunk-1", documentId: "doc-1", title: "Source", content: rawAnswer },
            ],
            prompt: "prompt text",
            citations: [
              { documentId: "doc-1", chunkId: "chunk-1", title: "Source" },
              { documentId: "doc-2", chunkId: "chunk-2", title: "Other" },
            ],
            diagnostics: {
              rewriteStatus: "skipped",
              rerankStatus: "skipped",
              originalCandidateCount: 1,
              rewrittenCandidateCount: 0,
              lexicalCandidateCount: 1,
              normalizedCandidateCount: 1,
              finalContextCount: 1,
              candidateFallbackApplied: false,
              fallbackApplied: false,
              parsedQuery: {
                semanticQuery: "grounded topic",
                lexicalQuery: "grounded topic",
              },
            },
            responseSettings: {
              citationDisplayEnabled: true,
            },
          };
        },
      } as const;
      const chatGateway: ChatGateway = {
        async answer() {
          return rawAnswer;
        },
        async *streamAnswer() {
          for (const chunk of scenario.chunks) {
            yield chunk;
          }
          yield `\n${SUGGESTIONS_SENTINEL}\n${envelopeTail(rawAnswer)}`;
        },
      };
      const service = makeChatService(
        conversationRepository,
        messageRepository,
        new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
        chatGateway,
        auditService,
        fallbackReplyComposer,
      );

      const chunksOut: string[] = [];
      let doneAnswer = "";
      for await (const event of service.streamAnswer({
        workspaceId: "workspace-1",
        query: "Explain the grounded topic.",
        stream: true,
      })) {
        if (event.type === "chunk") {
          chunksOut.push(event.text);
        } else if (event.type === "done") {
          doneAnswer = event.answer ?? "";
        }
      }

      expect(chunksOut.join("").trim(), scenario.name).toBe(doneAnswer);
      // The words around the marker survive; only the anchor syntax disappears.
      expect(doneAnswer, scenario.name).toBe(scenario.expected);
    }
  });

  it("emits grounded answer chunks before the provider stream finishes", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const releaseTail = (() => {
      let resolve!: () => void;
      const promise = new Promise<void>((complete) => {
        resolve = complete;
      });
      return { promise, resolve };
    })();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "how should i start meditating",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Meditation Tips",
              content: "Keep meditation practice short and simple. Begin with a few minutes each day.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Meditation Tips" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "start meditating",
              lexicalQuery: "start meditating",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope("Keep meditation practice short and simple. Begin with a few minutes each day[[1]]. This cited sentence has arrived and can stream now.", []);
      },
      async *streamAnswer() {
        yield "Keep meditation practice short and simple. Begin with a few minutes each day[[1]]. This cited sentence has arrived and can stream now.";
        await releaseTail.promise;
        yield `\n${SUGGESTIONS_SENTINEL}\n${envelopeTail("Keep meditation practice short and simple. Begin with a few minutes each day[[1]]. This cited sentence has arrived and can stream now.")}`;
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const iterator = service.streamAnswer({
      workspaceId: "workspace-1",
      query: "How should I start meditating?",
      stream: true,
    })[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "status", stage: "interpreting" },
    });
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "conversation", conversationId: expect.any(String) },
    });
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "status", stage: "searching" },
    });
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "status", stage: "composing" },
    });

    const nextEvent = iterator.next();
    const firstAnswerEvent = await Promise.race([
      nextEvent,
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 20)),
    ]);

    try {
      expect(firstAnswerEvent).not.toBe("timeout");
      expect(firstAnswerEvent).toEqual({
        done: false,
        value: expect.objectContaining({
          type: "chunk",
          text: expect.stringContaining("Keep meditation practice short"),
        }),
      });
    } finally {
      releaseTail.resolve();
      await nextEvent.catch(() => undefined);
      await iterator.return?.();
    }
  });

  it("streams clean prose and attaches final citations", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "how should i start meditating",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Meditation Tips",
              content: "Keep meditation practice short and simple. Begin with a few minutes each day instead of starting with a long session.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Meditation Tips" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "start meditating",
              lexicalQuery: "start meditating",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope("Keep meditation practice short and simple. Begin with a few minutes each day[[1]].", []);
      },
      async *streamAnswer() {
        yield "Keep meditation practice short ";
        yield "and simple. Begin with a few minutes each day[[1]].";
        yield `\n${SUGGESTIONS_SENTINEL}\n${envelopeTail("Keep meditation practice short and simple. Begin with a few minutes each day[[1]].")}`;
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const events: ChatStreamEvent[] = [];

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "How should I start meditating?",
      stream: true,
    })) {
      events.push(event);
      if (event.type === "chunk") {
        expect(event.text).not.toContain("[[");
        expect(event.text).not.toContain("]]");
      }
    }

    const streamedText = events
      .filter((event): event is Extract<ChatStreamEvent, { type: "chunk" }> => event.type === "chunk")
      .map((event) => event.text)
      .join("");
    const done = events.find((event): event is Extract<ChatStreamEvent, { type: "done" }> => event.type === "done");

    expect(streamedText).toBe("Keep meditation practice short and simple. Begin with a few minutes each day.");
    expect(done).toEqual(expect.objectContaining({
      answer: "Keep meditation practice short and simple. Begin with a few minutes each day.",
      citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Meditation Tips" }],
      answerSegments: [
        {
          text: "Keep meditation practice short and simple. Begin with a few minutes each day",
          citationIndices: [0],
        },
        { text: "." },
      ],
    }));
  });

  it("delivers a naturally completed supported body whose first assertion is in the reader trailing window beyond the streaming cap", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const supportedBody = `${"x".repeat(4_092)}[[1]]`;
    const deliveredAnswer = "x".repeat(4_092);
    const chatGateway: ChatGateway = {
      async answer() {
        return supportedBody;
      },
      async *streamAnswer() {
        yield supportedBody;
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(createGroundedPipeline()) as never),
      chatGateway,
      createAuditService(),
      fallbackReplyComposer,
    );

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "What does the guide cover?",
      stream: true,
    })) {
      events.push(event);
    }

    const streamedText = events
      .filter((event): event is Extract<ChatStreamEvent, { type: "chunk" }> => event.type === "chunk")
      .map((event) => event.text)
      .join("");
    const done = events.find((event): event is Extract<ChatStreamEvent, { type: "done" }> => event.type === "done");

    expect(streamedText).toBe(deliveredAnswer);
    expect(done).toMatchObject({
      answer: deliveredAnswer,
      skillOutcome: "grounded_degraded",
      citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
    });
    expect(done?.answer).not.toBe(focusedGroundedMiss);
  });

  it("holds uncited grounded drafts until finalize and then releases them as degraded", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The page explains testing and parsing content for users.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const unsupportedDraft = "It also offers 24/7 phone support and a discount code.";
    const chatGateway: ChatGateway = {
      async answer() {
        return unsupportedDraft;
      },
      async *streamAnswer() {
        yield "It also offers 24/7 phone ";
        yield "support and a discount code.";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const events: ChatStreamEvent[] = [];

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "What does the page explain?",
      stream: true,
    })) {
      events.push(event);
    }

    const streamedText = events
      .filter((event): event is Extract<ChatStreamEvent, { type: "chunk" }> => event.type === "chunk")
      .map((event) => event.text)
      .join("");
    const done = events.find((event): event is Extract<ChatStreamEvent, { type: "done" }> => event.type === "done");

    expect(streamedText).toBe(done?.answer);
    expect(done?.answer).toBe(unsupportedDraft);
    expect((done as unknown as { skillOutcome?: string } | undefined)?.skillOutcome).toBe("grounded_degraded");
  });

  it("fails blank grounded streams instead of persisting an empty assistant turn", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Intro",
              content: "full answer",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Intro" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return "   ";
      },
      async *streamAnswer() {
        yield "";
        yield "   ";
        yield "";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const iterator = service.streamAnswer({
      workspaceId: "workspace-1",
      query: "What does this page do?",
      stream: true,
    })[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: {
        type: "status",
        stage: "interpreting",
      },
    });
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: {
        type: "conversation",
        conversationId: expect.any(String),
      },
    });
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: {
        type: "status",
        stage: "searching",
      },
    });
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: {
        type: "status",
        stage: "composing",
      },
    });
    await expect(iterator.next()).rejects.toBeInstanceOf(BlankChatAnswerError);

    const [conversationId] = conversationRepository.items.keys();
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(persisted.map((message) => ({ role: message.role, content: message.content }))).toEqual([
      { role: "user", content: "What does this page do?" },
    ]);
    expect(auditService.events).toContainEqual(
      expect.objectContaining({
        eventType: "chat.answer",
        eventStatus: "failure",
        metadata: expect.objectContaining({
          errorMessage: "chat_answer_generation_failed",
          stream: true,
        }),
      }),
    );
  });

  it.each([
    ["an empty answer", ""],
    ["a newline answer", "\n"],
    ["a whitespace-only answer", " \n\t "],
  ])("delivers the focused decline when the grounded answer commits no_support with %s", async (_label, blankAnswer) => {
    // The grounded answer model can commit a decline in the envelope head and leave
    // `answer` blank. The turn answers with the decline that outcome promised, streamed
    // and not, rather than failing with a blank answer (HTTP 500 on the voice door) or
    // streaming the whitespace and leaving the client with nothing else to show.
    const blankDecline = JSON.stringify({
      coverage: "unanswered_insufficient_evidence",
      requestFocus: "what the page does",
      outcome: "no_support",
      answer: blankAnswer,
      v: 2,
      claims: [],
      suggestions: [],
      grounding: "degraded",
    });
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [{ chunkId: "chunk-1", documentId: "doc-1", title: "Intro", content: "unrelated text" }],
          prompt: "prompt text",
          citations: [],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: { semanticQuery: "page do", lexicalQuery: "page do" },
          },
          responseSettings: { citationDisplayEnabled: true },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return blankDecline;
      },
      async *streamAnswer() {
        for (let offset = 0; offset < blankDecline.length; offset += 11) {
          yield blankDecline.slice(offset, offset + 11);
        }
      },
    };

    for (const stream of [true, false]) {
      const conversationRepository = new InMemoryConversationRepository();
      const messageRepository = new InMemoryMessageRepository();
      const service = makeChatService(
        conversationRepository,
        messageRepository,
        new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
        chatGateway,
        createAuditService(),
        fallbackReplyComposer,
      );

      let answer: string;
      if (stream) {
        const events: ChatStreamEvent[] = [];
        for await (const event of service.streamAnswer({ workspaceId: "workspace-1", query: "What does this page do?", stream: true })) {
          events.push(event);
        }
        const done = events.find((event): event is Extract<ChatStreamEvent, { type: "done" }> => event.type === "done");
        expect(events.flatMap((event) => (event.type === "chunk" ? [event.text] : [])).join("")).toBe(focusedGroundedMiss);
        answer = done?.answer ?? "";
      } else {
        answer = (await service.answer({ workspaceId: "workspace-1", query: "What does this page do?", stream: false })).answer;
      }

      expect(answer).toBe(focusedGroundedMiss);
      const [conversationId] = conversationRepository.items.keys();
      const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
      expect(persisted.map((message) => ({ role: message.role, content: message.content }))).toEqual([
        { role: "user", content: "What does this page do?" },
        { role: "assistant", content: focusedGroundedMiss },
      ]);
    }
  });

  it("rejects a well-formed envelope whose answer is blank in the non-streaming path", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Intro",
              content: "full answer",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Intro" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope("   ", []);
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    await expect(
      service.answer({
        workspaceId: "workspace-1",
        query: "What does this page do?",
        stream: false,
      }),
    ).rejects.toBeInstanceOf(BlankChatAnswerError);

    const [conversationId] = conversationRepository.items.keys();
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(persisted.map((message) => ({ role: message.role, content: message.content }))).toEqual([
      { role: "user", content: "What does this page do?" },
    ]);
  });

  it("answers assistant identity questions without retrieved document context", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = createIntentRoutedNoContextPipeline({
      query: "What is your name and what do you do?",
      responseIdentity: {
        name: "Marta",
      },
    });
    const chatGateway: ChatGateway = {
      async answer() {
        return "My name is Marta. I am your museum guide.";
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      query: "What is your name and what do you do?",
      stream: false,
    });

    expect(response.answer).toContain("Marta");
    expect(response.answer).toContain("museum guide");
    expect(response.citations).toBeUndefined();
    expect(response.answerSegments).toBeUndefined();
  });

  it("falls back to the normal no-context response when the identity prompt returns blank output", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = createIntentRoutedNoContextPipeline({
      query: "What is your name?",
      responseIdentity: {
        name: "Marta",
      },
    });
    const chatGateway: ChatGateway = {
      async answer() {
        throw new BlankChatAnswerError();
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      query: "What is your name?",
      stream: false,
    });

    expect(response.answer).toEqual(expect.any(String));
    expect(response.answer.length).toBeGreaterThan(0);
    const persisted = await messageRepository.listByConversationId("workspace-1", response.conversationId);
    expect(persisted.find((message) => message.role === "assistant")).toMatchObject({
      skillName: "direct.answer",
      skillOutcome: "direct",
      skillStatus: "completed",
    });
  });

  it("does not swallow provider failures from the identity prompt", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = createIntentRoutedNoContextPipeline({
      query: "What is your name?",
      responseIdentity: {
        name: "Marta",
      },
    });
    const chatGateway: ChatGateway = {
      async answer() {
        throw new Error("provider unavailable");
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    await expect(
      service.answer({
        workspaceId: "workspace-1",
        query: "What is your name?",
        stream: false,
      }),
    ).rejects.toThrow("provider unavailable");

    expect(auditService.events).toContainEqual(
      expect.objectContaining({
        eventType: "chat.answer",
        eventStatus: "failure",
        metadata: expect.objectContaining({
          errorMessage: "provider unavailable",
        }),
      }),
    );
  });

  it("streams assistant identity answers for no-context follow-ups", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = createIntentRoutedNoContextPipeline({
      query: "What do you do?",
      responseIdentity: {
        name: "Marta",
      },
    });
    const chatGateway: ChatGateway = {
      async answer() {
        return "I am Marta, and I help visitors navigate the museum.";
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "What do you do?",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      "status",
      "conversation",
      "status",
      "chunk",
      "done",
    ]);
    expect(events.slice(0, 3)).toEqual([
      { type: "status", stage: "interpreting" },
      { type: "conversation", conversationId: expect.any(String) },
      { type: "status", stage: "composing" },
    ]);
    expect(events[3]).toEqual({ type: "chunk", text: expect.any(String) });
    expect(events[4]).toEqual(
      expect.objectContaining({
        type: "done",
        answer: expect.any(String),
      }),
    );
  });

  it("falls back to the normal no-context response when a streamed non-retrieval answer is blank", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = createIntentRoutedNoContextPipeline({
      query: "What do you do?",
      responseIdentity: {
        name: "Marta",
      },
    });
    const chatGateway: ChatGateway = {
      async answer() {
        throw new BlankChatAnswerError();
      },
      async *streamAnswer() {
        // A blank stream — the non-retrieval skill falls back to the no-context reply.
        yield "";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "What do you do?",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      "status",
      "conversation",
      "status",
      "chunk",
      "done",
    ]);
    expect(events.slice(0, 3)).toEqual([
      { type: "status", stage: "interpreting" },
      { type: "conversation", conversationId: expect.any(String) },
      { type: "status", stage: "composing" },
    ]);
    expect(events[3]).toEqual({
      type: "chunk",
      text: "I couldn't find supporting material for that in your workspace documents. If you'd like, try asking about a topic that's covered there.",
    });
    expect(events[4]).toEqual(
      expect.objectContaining({
        type: "done",
        answer: "I couldn't find supporting material for that in your workspace documents. If you'd like, try asking about a topic that's covered there.",
        skillOutcome: "direct",
      }),
    );
    const done = events[4] as Extract<ChatStreamEvent, { type: "done" }>;
    const persisted = await messageRepository.listByConversationId("workspace-1", done.conversationId);
    expect(persisted.find((message) => message.role === "assistant")).toMatchObject({
      skillName: "direct.answer",
      skillOutcome: "direct",
      skillStatus: "completed",
    });
  });

  it("does not treat broader task questions as assistant identity questions", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what can you do with these documents",
          contexts: [],
          prompt: "unused retrieval prompt",
          citations: [],
          responseIdentity: {
            name: "Marta",
          },
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 0,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 0,
            normalizedCandidateCount: 0,
            finalContextCount: 0,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "what can you do with these documents",
              lexicalQuery: "what can you do with these documents",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        throw new Error("identity prompt should not run");
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      query: "What can you do with these documents?",
      stream: false,
    });

    expect(response.answer).toEqual(expect.any(String));
    expect(response.answer.length).toBeGreaterThan(0);
    expect(response.citations).toBeUndefined();
  });

  it("passes assistant instructions into retrieval no-context fallback", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    let observedNoContextInstruction = "";
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "I like potato chips",
          contexts: [],
          prompt: "unused retrieval prompt",
          citations: [],
          responseIdentity: {
            name: "Vikram",
          },
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "fallback",
            originalCandidateCount: 0,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 0,
            normalizedCandidateCount: 0,
            finalContextCount: 0,
            candidateFallbackApplied: false,
            fallbackApplied: true,
            retrievalSkipped: false,
            parsedQuery: {
              semanticQuery: "I like potato chips",
              lexicalQuery: "I like potato chips",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
            customInstruction: "Help visitors choose and book Valmora courses.",
            responseLanguagePolicy: "match_user_question",
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        throw new Error("retrieval answer should not run without contexts");
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const fallbackComposer: FallbackReplyComposer = {
      async composeNoContext(input) {
        observedNoContextInstruction = input.answerInstructionBlock ?? "";
        return {
          text: "I can't tell from that. I can help you choose and book Valmora courses.",
          declineReason: "content_gap",
        };
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackComposer,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      query: "I like potato chips",
      stream: false,
    });

    expect(response.answer).toBe("I can't tell from that. I can help you choose and book Valmora courses.");
    expect(observedNoContextInstruction).toContain("Stable assistant identity:");
    expect(observedNoContextInstruction).toContain("Vikram");
    expect(observedNoContextInstruction).toContain("Configured response instructions:");
    expect(observedNoContextInstruction).toContain("Help visitors choose and book Valmora courses.");
  });

  it("excludes URL-shaped citation titles from carry-forward literals", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run(input: { query: string }) {
        return {
          rewrittenQuery: input.query,
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "https://riigiteataja.ee/akt/118122025017.xml",
              content: "full answer",
            },
          ],
          prompt: "prompt text",
          citations: [
            {
              documentId: "doc-1",
              chunkId: "chunk-1",
              title: "https://riigiteataja.ee/akt/118122025017.xml",
            },
          ],
          diagnostics: {
            rewriteStatus: "applied",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 0,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            rewriteProposal: {
              rewrittenQuery: "Eestis hetkel kehtiv kaibemaksumaar (KM)",
              turnKind: "fresh_subject",
              proposedActiveSubject: "kaibemaksumaar Eestis",
              relatedEntities: [],
              unresolved: false,
              confidence: 0.8,
            },
            parsedQuery: {
              semanticQuery: "kaibemaks",
              lexicalQuery: "kaibemaks",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope("full answer[[1]]", []);
      },
      async *streamAnswer() {
        yield "full answer[[1]]";
        yield `\n${SUGGESTIONS_SENTINEL}\n${envelopeTail("full answer[[1]]")}`;
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const first = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Mis juhtub, kui ma ei maksa tulumaksu?",
      stream: false,
    });

    await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      conversationId: first.conversationId,
      query: "mis on hetkel kehtiv kaibemaks?",
      stream: false,
    });

    expect(auditService.events[0]?.metadata?.rewriteContinuityState).toEqual({
      activeSubject: "kaibemaksumaar Eestis",
      relatedEntities: [],
      groundedTitles: [],
    });
  });

  it("drops inferred related entities from rewrite continuity state", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "Does Freya work with Tomas?",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Freya",
              content: "full answer",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Freya" }],
          diagnostics: {
            rewriteStatus: "applied",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            rewriteProposal: {
              rewrittenQuery: "Does Freya work with Tomas?",
              turnKind: "referential_relation",
              proposedActiveSubject: "Freya",
              relatedEntities: ["Tomas"],
              unresolved: true,
              confidence: 0.62,
            },
            parsedQuery: {
              semanticQuery: "does freya work with tomas",
              lexicalQuery: "does freya work with tomas",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope("full answer[[1]]", []);
      },
      async *streamAnswer() {
        yield "full answer[[1]]";
        yield `\n${SUGGESTIONS_SENTINEL}\n${envelopeTail("full answer[[1]]")}`;
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Does she work with Tomas?",
      stream: false,
    });

    expect(auditService.events[0]?.metadata?.rewriteContinuityState).toEqual({
      activeSubject: "Freya",
      relatedEntities: [],
      groundedTitles: ["Freya"],
    });
  });

  // A `[[` that never closes is literal text, not anchor syntax, so it stays in the
  // streamed and the finished answer alike (#1517).
  it("sanitizes a malformed anchor and preserves the draft as degraded", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Intro",
              content: "full answer",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Intro" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return "full answer [[ marker";
      },
      async *streamAnswer() {
        yield "full answer [[";
        yield " marker";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const chunkTexts: string[] = [];
    let doneEvent: Extract<ChatStreamEvent, { type: "done" }> | undefined;

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "What does this page do?",
      stream: true,
    })) {
      if (event.type === "chunk") {
        chunkTexts.push(event.text);
      }

      if (event.type === "done") {
        doneEvent = event;
      }
    }

    expect(chunkTexts.join("")).toBe("full answer [[ marker");
    expect(doneEvent).toEqual(expect.objectContaining({
      type: "done",
      conversationId: expect.any(String),
      answer: "full answer [[ marker",
      citations: undefined,
      answerSegments: undefined,
      skillOutcome: "grounded_degraded",
      activitySummary: expect.objectContaining({
        candidateCounts: {
          semantic: 1,
          lexical: 1,
          temporal: 0,
          merged: 1,
          final: 1,
        },
      }),
      activityTrace: expect.objectContaining({
        stages: expect.arrayContaining([
          expect.objectContaining({
            stageId: "answer",
            kind: "answer_outcome",
            status: "applied",
          }),
        ]),
      }),
    }));

    const [conversationId] = conversationRepository.items.keys();
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(persisted.at(-1)).toMatchObject({
      role: "assistant",
      content: "full answer [[ marker",
    });
  });

  it("sanitizes trailing incomplete citation syntax and preserves the draft as degraded", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Intro",
              content: "full answer",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Intro" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return "full answer[[";
      },
      async *streamAnswer() {
        yield "full answer[[";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const chunkTexts: string[] = [];
    let doneEvent: Extract<ChatStreamEvent, { type: "done" }> | undefined;

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "What does this page do?",
      stream: true,
    })) {
      if (event.type === "chunk") {
        chunkTexts.push(event.text);
      }

      if (event.type === "done") {
        doneEvent = event;
      }
    }

    expect(chunkTexts).toEqual(["full answer"]);
    expect(doneEvent).toEqual(expect.objectContaining({
      type: "done",
      conversationId: expect.any(String),
      agentId: "workspace-1",
      agentName: "",
      assistantMessageId: expect.any(String),
      route: {
        type: "retrieval",
        reason: "evidence_required",
      },
      answer: "full answer",
      skillOutcome: "grounded_degraded",
      answerOutcome: "grounded_success",
      citations: undefined,
      answerSegments: undefined,
      suggestions: undefined,
      activitySummary: expect.objectContaining({
        candidateCounts: {
          semantic: 1,
          lexical: 1,
          temporal: 0,
          merged: 1,
          final: 1,
        },
      }),
      activityTrace: expect.objectContaining({
        stages: expect.arrayContaining([
          expect.objectContaining({
            stageId: "answer",
            kind: "answer_outcome",
            status: "applied",
          }),
        ]),
      }),
      turnTrace: expect.objectContaining({
        version: 1,
        spine: expect.objectContaining({
          stages: expect.arrayContaining([
            expect.objectContaining({
              kind: "skill_dispatch",
              subTrace: expect.objectContaining({ namespace: "retrieval" }),
            }),
          ]),
        }),
      }),
    }));

    const [conversationId] = conversationRepository.items.keys();
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(persisted.at(-1)).toMatchObject({
      role: "assistant",
      content: "full answer",
    });
  });

  it("does not persist a duplicate assistant turn when touch fails after the assistant answer is written", async () => {
    class FailingTouchConversationRepository extends InMemoryConversationRepository {
      override async touch(_conversationId: string, _workspaceId: string): Promise<void> {
        throw new Error("touch failed");
      }
    }

    const conversationRepository = new FailingTouchConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          contexts: [],
          prompt: "prompt text",
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 0,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 0,
            normalizedCandidateCount: 0,
            finalContextCount: 0,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "",
              lexicalQuery: "",
            },
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return "full answer";
      },
      async *streamAnswer() {
        yield "full answer";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    await expect(service.answer({
      workspaceId: "workspace-1",
      query: "What does this page do?",
      stream: false,
    })).rejects.toThrow("touch failed");

    const [conversationId] = conversationRepository.items.keys();
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(persisted.map((message) => ({ role: message.role, content: message.content }))).toEqual([
      { role: "user", content: "What does this page do?" },
      {
        role: "assistant",
        content: expect.any(String),
      },
    ]);
  });

  it("keeps the persisted user turn when retrieval fails after intake has declined", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        throw new Error("retrieval failed");
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return "unused";
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
    );

    await expect(service.answer({
      workspaceId: "workspace-1",
      query: "What does this page do?",
      stream: false,
    })).rejects.toThrow("retrieval failed");

    const [conversationId] = conversationRepository.items.keys();
    expect(conversationId).toEqual(expect.any(String));
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(persisted.map((message) => ({ role: message.role, content: message.content }))).toEqual([
      { role: "user", content: "What does this page do?" },
    ]);
  });

  it("preserves mixed-support content in a non-streaming grounded answer", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The page explains testing and parsing content for users.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope(
          "The page explains testing and parsing content for users[[1]]. It also offers 24/7 phone support[[?]].",
          [],
        );
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does this page do?",
      stream: false,
    });

    expect(response.answer).toContain("24/7 phone support");
    expect(response.answerSegments).toHaveLength(3);
    expect(response.answerSegments?.[0]).toEqual(
      expect.objectContaining({ citationIndices: [0] }),
    );
    expect(response.answerSegments?.[1]?.citationIndices).toBeUndefined();
    expect(response.answerSegments?.map((segment) => segment.text).join("")).toContain(
      "24/7 phone support",
    );

    const [conversationId] = conversationRepository.items.keys();
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(persisted.at(-1)?.content).toBe(response.answer);
  });

  it("preserves generated content outside cited segments", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The page explains testing and parsing content for users.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope("The page explains testing and parsing content for users[[1]]. It also offers 24/7 phone support[[?]].", []);
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does this page do?",
      stream: false,
    });

    expect(response.answer).toContain("24/7 phone support");
    expect(response.citations).toEqual([{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }]);
    expect(response.answerSegments).toEqual([
      {
        text: "The page explains testing and parsing content for users",
        citationIndices: [0],
      },
      {
        text: ". It also offers 24/7 phone support",
      },
      { text: "." },
    ]);
    expect(response.activityTrace.stages).toEqual(expect.arrayContaining([
      expect.objectContaining({ stageId: "answer" }),
    ]));
  });

  it("records a grounded_degraded outcome from the computed assertion verdict", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The page explains testing and parsing content for users.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: { semanticQuery: "page do", lexicalQuery: "page do" },
          },
          responseSettings: { citationDisplayEnabled: true },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return groundingEnvelope(
          "The page explains testing and parsing content for users[[1]], though the materials don't cover edge cases.",
          "degraded",
        );
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does this page do?",
      stream: false,
    });

    expect(response.citations).toEqual([{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }]);
    const [conversationId] = conversationRepository.items.keys();
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(persisted.at(-1)).toMatchObject({
      skillName: "retrieval.answer",
      skillOutcome: "grounded_degraded",
      skillStatus: "completed",
    });
  });

  it("suppresses an anchor-free answer even when its prose overlaps retrieved context", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The page explains testing and parsing content for users.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: { semanticQuery: "page do", lexicalQuery: "page do" },
          },
          responseSettings: { citationDisplayEnabled: true },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return groundingEnvelope("The page explains testing and parsing content for users.", "degraded");
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const focusedDecline = "I don't have supporting material for that. Ask me about the guide instead.";
    const declineAttemptKeys: string[] = [];
    const focusedDeclineComposer: FallbackReplyComposer = {
      async composeNoContext(input) {
        declineAttemptKeys.push(input.usageContext.attemptKey);
        return { text: focusedDecline, declineReason: "content_gap" };
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      focusedDeclineComposer,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does this page do?",
      stream: false,
    });

    const [conversationId] = conversationRepository.items.keys();
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(response.answer).toBe(focusedDecline);
    expect(response.skillOutcome).toBe("no_context");
    expect(declineAttemptKeys).toEqual(["unsupported_answer"]);
    expect(persisted.at(-1)).toMatchObject({
      skillName: "retrieval.answer",
      skillOutcome: "no_context",
    });
  });

  it("plans grounded suggestions for cited answers", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does the guide cover",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The guide covers parser setup and onboarding workflows. It also explains import audits.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "guide cover",
              lexicalQuery: "guide cover",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
            suggestedQuestionsEnabled: true,
            suggestedQuestionsCount: 2,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt }) {
        const answerText = "The guide covers parser setup and onboarding workflows[[1]].";
        if (systemPrompt?.includes("Output envelope")) {
          return envelope(answerText, [
            { text: "How do import audits work?", kind: "deeper", contextIndex: 1 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does the guide cover?",
      stream: false,
    });

    expect(response.suggestions).toEqual([
      expect.objectContaining({
        text: "How do import audits work?",
        kind: "deeper",
        citation: {
          documentId: "doc-1",
          chunkId: "chunk-1",
          title: "Guide",
        },
      }),
    ]);
    expect(response.activityTrace.stages).toEqual(expect.arrayContaining([
      expect.objectContaining({ stageId: "answer" }),
    ]));
  });

  it("does not plan grounded suggestions when no citation attaches", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does the guide cover",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The guide covers parser setup and onboarding workflows.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "guide cover",
              lexicalQuery: "guide cover",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
            suggestedQuestionsEnabled: true,
            suggestedQuestionsCount: 2,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt }) {
        const answerText = "Thanks for asking.";
        if (systemPrompt?.includes("Output envelope")) {
          // Envelope is requested even when the answer ends up uncited; the presenter
          // gating drops suggestions for uncited answers.
          return envelope(answerText, [
            { text: "Should not appear.", kind: "deeper", contextIndex: 1 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does the guide cover?",
      stream: false,
    });

    expect(response.citations).toBeUndefined();
    expect(response.suggestions).toBeUndefined();
  });

  it("preserves assistant bootstrap claims alongside grounded document claims in non-streaming answers", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The page explains testing and parsing content for users.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          responseIdentity: {
            name: "Vikram",
          },
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope("I'm Vikram[[?]]. The page explains testing and parsing content for users[[1]].", []);
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does this page do?",
      stream: false,
    });

    expect(response.answer).toContain("Vikram");
    expect(response.answer).toContain("testing and parsing");
    expect(response.citations).toEqual([
      { documentId: "doc-1", chunkId: "chunk-1", title: "Guide" },
    ]);
    expect(response.answerSegments).toEqual([
      expect.objectContaining({ text: "I'm Vikram" }),
      expect.objectContaining({ text: expect.any(String), citationIndices: [0] }),
      { text: "." },
    ]);

    const [conversationId] = conversationRepository.items.keys();
    const persisted = await messageRepository.listByConversationId("workspace-1", conversationId);
    expect(persisted.at(-1)?.content).toBe(response.answer);
  });

  it("streams the validated strict-mode answer and keeps uncited content in the final answer", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The page explains testing and parsing content for users.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return "unused";
      },
      async *streamAnswer() {
        // The third claim's single-bracket unsupported marker (`[?]`, #1502) is split
        // across this chunk and the next (`claim[` | `?] more.`), mirroring how the model
        // can write it instead of the prompted `[[?]]`; the `[?]` inside the inline code
        // span after it is content, also split across chunks. The manifest mirrors the
        // model's three claims, the single-bracket one as an unsourced group.
        yield "The page explains testing and parsing content for users[[1]]. It also offers 24/7 phone support[[?]]. This claim[";
        yield "?] more. Match a literal question mark with `[";
        yield "?]`.";
        yield `\n${SUGGESTIONS_SENTINEL}\n${envelopeTail("The page explains testing and parsing content for users[[1]]. It also offers 24/7 phone support[[?]]. This claim[[?]] more. Match a literal question mark with `[?]`.")}`;
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
    );

    const iterator = service.streamAnswer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does this page do?",
      stream: true,
    })[Symbol.asyncIterator]();

    const interpretingEvent = await iterator.next();

    expect(interpretingEvent.value).toEqual({
      type: "status",
      stage: "interpreting",
    });

    const conversationEvent = await iterator.next();

    expect(conversationEvent.value).toEqual({
      type: "conversation",
      conversationId: expect.any(String),
    });

    const events: ChatStreamEvent[] = [interpretingEvent.value!, conversationEvent.value!];
    for await (const event of { [Symbol.asyncIterator]: () => iterator }) {
      events.push(event);
    }

    const chunkEvents = events.filter(
      (event): event is Extract<ChatStreamEvent, { type: "chunk" }> => event.type === "chunk",
    );
    const streamedText = chunkEvents.map((event) => event.text).join("");

    expect(events.map((event) => event.type)).toEqual([
      "status",
      "conversation",
      "status",
      "status",
      "chunk",
      "chunk",
      "chunk",
      "chunk",
      "chunk",
      "done",
    ]);
    expect(events.slice(0, 4)).toEqual([
      { type: "status", stage: "interpreting" },
      { type: "conversation", conversationId: expect.any(String) },
      { type: "status", stage: "searching" },
      { type: "status", stage: "composing" },
    ]);
    const visibleAnswer =
      "The page explains testing and parsing content for users. It also offers 24/7 phone support. This claim more. Match a literal question mark with `[?]`.";
    expect(streamedText).toBe(visibleAnswer);
    expect(streamedText).toContain("24/7 phone support");
    expect(streamedText.replace("`[?]`", "")).not.toContain("[");
    expect(events.findIndex((event) => event.type === "chunk")).toBeGreaterThanOrEqual(0);
    expect(events.findIndex((event) => event.type === "chunk")).toBeLessThan(
      events.findIndex((event) => event.type === "done"),
    );
    const done = events.at(-1) as Extract<ChatStreamEvent, { type: "done" }>;
    expect(done).toEqual(
      expect.objectContaining({
        type: "done",
        answer: visibleAnswer,
      }),
    );

    const persisted = await messageRepository.listByConversationId("workspace-1", done.conversationId);
    expect(persisted.at(-1)?.content).toBe(visibleAnswer);
  });

  it("preserves an uncited warn-mode draft as degraded", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "who is freya",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Event listing",
              content: "Freya leads a satsang this weekend.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Event listing" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "who is freya",
              lexicalQuery: "who is freya",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return "unused";
      },
      async *streamAnswer() {
        yield "Freya is a teacher";
        yield " and author.";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const events: ChatStreamEvent[] = [];

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Who is Freya?",
      stream: true,
    })) {
      events.push(event);
    }

    const chunkTexts = events
      .filter((event): event is Extract<ChatStreamEvent, { type: "chunk" }> => event.type === "chunk")
      .map((event) => event.text);

    expect(chunkTexts.join("")).toBe("Freya is a teacher and author.");
    expect(events.at(-1)).toEqual(
      expect.objectContaining({
        type: "done",
        answer: "Freya is a teacher and author.",
        skillOutcome: "grounded_degraded",
        activityTrace: expect.objectContaining({
          stages: expect.arrayContaining([
            expect.objectContaining({
              stageId: "answer",
              kind: "answer_outcome",
              outputs: expect.objectContaining({
                outcome: "grounded_success",
              }),
            }),
          ]),
        }),
      }),
    );
  });

  it("does not infer expansion metadata from inline answer formatting", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does this page do",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The page explains testing and parsing content for users. The FAQ covers onboarding. The notes cover examples.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "page do",
              lexicalQuery: "page do",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt }) {
        const answerText = [
          "The page explains testing and parsing content for users[[1]].",
          "",
          "- You can also inspect the onboarding FAQ[[1]].",
          "- The notes include worked examples[[1]].",
        ].join("\n");
        if (systemPrompt?.includes("Output envelope")) {
          return envelope(answerText, []);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does this page do?",
      stream: false,
    });

    expect(response.suggestions).toBeUndefined();
  });

  it("adds exploratory suggestions from grounded contexts when the direct answer stays terse", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "who is nadia",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Nadia",
              content: "Nadia is a teacher and author.",
            },
            {
              chunkId: "chunk-2",
              documentId: "doc-2",
              title: "Peace is our True Home: In Conversation with Nadia - Valmora Europe",
              content: "An interview about Nadia's path and spiritual life.",
            },
            {
              chunkId: "chunk-3",
              documentId: "doc-3",
              title: "Il sapore della calma - Valmora Books - ricette, consigli e ispirazioni leggere",
              content: "Her cooking book and related work.",
            },
            {
              chunkId: "chunk-4",
              documentId: "doc-4",
              title: "Challenges and gifts go hand in hand - Interview with Nadia (ENG) - Valmora Europe",
              content: "Another interview with adjacent material.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Nadia" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 4,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 4,
            normalizedCandidateCount: 4,
            finalContextCount: 4,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "who is nadia",
              lexicalQuery: "nadia",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt }) {
        const answerText = "Nadia is a teacher and author[[1]].";
        if (systemPrompt?.includes("Output envelope")) {
          return envelope(answerText, [
            { text: "What does the interview say about Nadia's spiritual path?", kind: "deeper", contextIndex: 1 },
            { text: "Which books or projects is Nadia associated with?", kind: "broader", contextIndex: 2 },
            { text: "What challenges does Nadia describe in the other interview?", kind: "broader", contextIndex: 3 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "Nadia is a teacher and author[[1]].";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Who is Nadia?",
      stream: false,
    });

    expect(response.answer).toEqual(expect.any(String));
    expect(response.answer.length).toBeGreaterThan(0);
    expect(response.answer).not.toContain("\n- ");
    expect(response.suggestions).toEqual([
      expect.objectContaining({
        text: expect.any(String),
        kind: "deeper",
        citation: expect.objectContaining({
          documentId: "doc-1",
        }),
      }),
      expect.objectContaining({
        text: expect.any(String),
        kind: "broader",
      }),
      expect.objectContaining({
        text: expect.any(String),
        kind: "broader",
      }),
    ]);
    expect(response.citations).toEqual([
      { documentId: "doc-1", chunkId: "chunk-1", title: "Nadia" },
    ]);
  });

  it("streams the answer before emitting grounded follow-up suggestions", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "who is nadia",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Nadia",
              content: "Nadia is a teacher and author.",
            },
            {
              chunkId: "chunk-2",
              documentId: "doc-2",
              title: "Nadia interview",
              content: "An interview about Nadia's spiritual path.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Nadia" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 2,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 2,
            normalizedCandidateCount: 2,
            finalContextCount: 2,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "who is nadia",
              lexicalQuery: "nadia",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
            suggestedQuestionsEnabled: true,
            suggestedQuestionsCount: 2,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt }) {
        const answerText = "Nadia is a teacher and author[[1]].";
        if (systemPrompt?.includes("Output envelope")) {
          return envelope(answerText, [
            { text: "What does the interview say about Nadia's spiritual path?", contextIndex: 1 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield envelope("Nadia is a teacher and author[[1]].", [
          { text: "What does the interview say about Nadia's spiritual path?", contextIndex: 1 },
        ]);
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
    );

    const events: ChatStreamEvent[] = [];

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Who is Nadia?",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      "status",
      "conversation",
      "status",
      "status",
      "chunk",
      "chunk",
      "done",
      "suggestions",
    ]);
    expect(events.slice(0, 4)).toEqual([
      { type: "status", stage: "interpreting" },
      expect.objectContaining({ type: "conversation" }),
      { type: "status", stage: "searching" },
      { type: "status", stage: "composing" },
    ]);
    expect(events[6]).toMatchObject({
      type: "done",
      answer: "Nadia is a teacher and author.",
      suggestions: undefined,
    });
    expect(events[7]).toMatchObject({
      type: "suggestions",
      suggestions: [
        {
          text: "What does the interview say about Nadia's spiritual path?",
          citation: {
            documentId: "doc-1",
            chunkId: "chunk-1",
            title: "Nadia",
          },
        },
      ],
    });
  });

  it("captures a visible streamed follow-up before lifecycle commit even when action enrichment fails", async () => {
    const { service, savedStates } = createSuggestionLifecycleService({
      plannedSuggestions: [{ text: "What other details does the guide cover?", contextIndex: 1 }],
      failActionSuggestions: true,
    });
    const events: ChatStreamEvent[] = [];

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "How does the known topic work?",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.find((event) => event.type === "suggestions")).toMatchObject({
      suggestions: [expect.objectContaining({ text: "What other details does the guide cover?" })],
    });
    expect(savedStates).toEqual([{
      turnSeq: 1,
      firings: { "follow-up-once": { lastFiredTurn: 0, count: 1 } },
    }]);
  });

  it("keeps a streamed follow-up visible when later suggestion persistence fails", async () => {
    const { service, savedStates, auditEventRepository } = createSuggestionLifecycleService({
      plannedSuggestions: [{ text: "What other details does the guide cover?", contextIndex: 1 }],
      failSuggestionPersistence: true,
    });
    const events: ChatStreamEvent[] = [];

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "How does the known topic work?",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.find((event) => event.type === "suggestions")).toMatchObject({
      suggestions: [expect.objectContaining({ text: "What other details does the guide cover?" })],
    });
    expect(auditEventRepository.items.find((event) => event.eventType === "chat.answer")?.metadata)
      .toMatchObject({
        suggestions: [expect.objectContaining({ text: "What other details does the guide cover?" })],
      });
    expect(savedStates).toEqual([{
      turnSeq: 1,
      firings: { "follow-up-once": { lastFiredTurn: 0, count: 1 } },
    }]);
  });

  // A directive whose whole purpose is to suppress follow-ups leaves none, and it has
  // still run and applied. Keying the firing on visible output would leave exactly the
  // rules operators care most about — the suppressive ones — unable to satisfy
  // `once_per_conversation`, re-firing on every turn forever.
  it.each([
    ["empty", []],
    ["filtered", [{ text: "How does the known topic work?", contextIndex: 1 }]],
  ])("consumes suggestion lifecycle for %s streamed follow-ups, because the generator ran", async (_case, plannedSuggestions) => {
    const { service, savedStates } = createSuggestionLifecycleService({ plannedSuggestions });
    const events: ChatStreamEvent[] = [];

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query: "How does the known topic work?",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.some((event) => event.type === "suggestions")).toBe(false);
    expect(savedStates).toEqual([{
      turnSeq: 1,
      firings: { "follow-up-once": { lastFiredTurn: 0, count: 1 } },
    }]);
  });

  it("does not convert a completed answer into a failure when lazy suggestions fail", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditEventRepository = new InMemoryAuditEventRepository();
    const auditService = createAuditService(auditEventRepository);
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "who is nadia",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Nadia",
              content: "Nadia is a teacher and author.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Nadia" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "who is nadia",
              lexicalQuery: "nadia",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
            suggestedQuestionsEnabled: true,
            suggestedQuestionsCount: 2,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        // Plain text instead of a valid JSON envelope — exercises the parser's
        // tolerant fallback (answer is preserved, suggestions are empty).
        return "Nadia is a teacher and author[[1]].";
      },
      async *streamAnswer() {
        yield "Nadia is a teacher and author[[1]].";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const events: ChatStreamEvent[] = [];

    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Who is Nadia?",
      stream: true,
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      "status",
      "conversation",
      "status",
      "status",
      "chunk",
      "done",
    ]);
    expect(events.slice(0, 4)).toEqual([
      { type: "status", stage: "interpreting" },
      { type: "conversation", conversationId: expect.any(String) },
      { type: "status", stage: "searching" },
      { type: "status", stage: "composing" },
    ]);
    expect(auditEventRepository.items.filter((event) => event.eventType === "chat.answer")).toHaveLength(1);
    expect(auditEventRepository.items[0]?.eventStatus).toBe("success");
  });

  it("returns exploratory suggestions as structured multilingual continuations", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "quali libri ha scritto freya",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Freya Rennick Archivi - Valmora Books",
              content: "Freya wrote Il mio cammino con Swami Selan.",
            },
            {
              chunkId: "chunk-2",
              documentId: "doc-2",
              title: "Satsang with Freya (on her upcoming book and more) &mdash; Valmora",
              content: "An event about her upcoming book and more.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Freya Rennick Archivi - Valmora Books" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 2,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 2,
            normalizedCandidateCount: 2,
            finalContextCount: 2,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "quali libri ha scritto freya",
              lexicalQuery: "freya libri",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt }) {
        const answerText = "Freya ha scritto Il mio cammino con Swami Selan[[1]].";
        if (systemPrompt?.includes("Output envelope")) {
          return envelope(answerText, [
            { text: "Quale altro libro o progetto è collegato a Freya?", kind: "broader", contextIndex: 1 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "Freya ha scritto Il mio cammino con Swami Selan[[1]].";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "quali libri ha scritto Freya",
      stream: false,
    });

    expect(response.answer).toEqual(expect.any(String));
    expect(response.answer.length).toBeGreaterThan(0);
    expect(response.suggestions).toEqual([
      expect.objectContaining({
        text: expect.any(String),
        kind: "broader",
        citation: expect.objectContaining({
          documentId: "doc-1",
        }),
      }),
    ]);
  });

  it("filters suggestions that paraphrase the user query", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "want links to the next page of montelago videos",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Montelago Archives - Page 2 of 14 - Valmora Europe",
              content: "Page 2 links to the next page in the archive.",
            },
            {
              chunkId: "chunk-2",
              documentId: "doc-2",
              title: "Montelago Archives - Page 3 of 14 - Valmora Europe",
              content: "Page 3 is part of a 14-page archive.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Montelago Archives - Page 2 of 14 - Valmora Europe" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 2,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 2,
            normalizedCandidateCount: 2,
            finalContextCount: 2,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "montelago videos next page",
              lexicalQuery: "montelago videos page 3",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt }) {
        const answerText = "Yes — here's the next page of the Montelago videos archive: https://valmora-europe.example/category/video-from-montelago/page/3/[[1]]";
        if (systemPrompt?.includes("Output envelope")) {
          return envelope(answerText, [
            // Near-paraphrase of the user's query — should be filtered.
            { text: "Where are the next Montelago videos links?", kind: "deeper", contextIndex: 2 },
            // Legitimate adjacent angle — should survive even though it shares
            // topic vocabulary ("Montelago", "archive") with the answer.
            { text: "How many Montelago archive pages are there?", kind: "broader", contextIndex: 2 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "Yes — here's the next page of the Montelago videos archive: https://valmora-europe.example/category/video-from-montelago/page/3/[[1]]";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Want links to the next page of Montelago videos?",
      stream: false,
    });

    expect(response.suggestions).toEqual([
      expect.objectContaining({
        text: expect.any(String),
        kind: "broader",
        citation: expect.objectContaining({
          documentId: "doc-2",
        }),
      }),
    ]);
  });

  it("feeds recent conversation context into exploratory suggestion planning", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run({ query }: { query: string }) {
        return {
          rewrittenQuery: query.toLowerCase(),
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Retreat Planning Guide",
              content: "A beginner retreat should cover meditation, schedule planning, meals, and orientation.",
            },
            {
              chunkId: "chunk-2",
              documentId: "doc-2",
              title: "Retreat Facilitation Notes",
              content: "Facilitators should balance logistics, teaching goals, and attendee support.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Retreat Planning Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 2,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 2,
            normalizedCandidateCount: 2,
            finalContextCount: 2,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: query.toLowerCase(),
              lexicalQuery: query.toLowerCase(),
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt, query }) {
        const answerText =
          query === "What should I include next?"
            ? "You should include orientation and meals[[1]]."
            : "Start with a beginner retreat schedule[[1]].";
        if (systemPrompt?.includes("Output envelope")) {
          return envelope(answerText, [
            { text: "What should a beginner retreat schedule include?", kind: "deeper", contextIndex: 1 },
            { text: "How should retreat facilitators support attendees?", kind: "broader", contextIndex: 2 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
    );

    const first = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Help me plan a beginner retreat",
      stream: false,
    });
    const second = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      conversationId: first.conversationId,
      query: "What should I include next?",
      stream: false,
    });

    expect(second.suggestions).toEqual([
      expect.objectContaining({
        text: expect.any(String),
        kind: "deeper",
        citation: expect.objectContaining({
          documentId: "doc-1",
        }),
      }),
      expect.objectContaining({
        text: expect.any(String),
        kind: "broader",
        citation: expect.objectContaining({
          documentId: "doc-2",
        }),
      }),
    ]);
  });

  it("recenters exploratory planning when the user explicitly pivots subjects", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run({ query }: { query: string }) {
        const pivotTurn = query === "What about facilitator support?";
        return {
          rewrittenQuery: pivotTurn ? "facilitator support" : "plan a beginner retreat",
          contexts: pivotTurn
            ? [
                {
                    chunkId: "chunk-2",
                    documentId: "doc-2",
                    title: "Retreat Facilitation Notes",
                    content: "Facilitators should balance logistics, teaching goals, and attendee support.",
                },
                {
                    chunkId: "chunk-3",
                    documentId: "doc-3",
                    title: "Retreat Support Roles",
                    content: "Support roles include hospitality, orientation, and attendee care.",
                },
              ]
            : [
                {
                    chunkId: "chunk-1",
                    documentId: "doc-1",
                    title: "Retreat Planning Guide",
                    content: "A beginner retreat should cover meditation, schedule planning, meals, and orientation.",
                },
                {
                    chunkId: "chunk-2",
                    documentId: "doc-2",
                    title: "Retreat Facilitation Notes",
                    content: "Facilitators should balance logistics, teaching goals, and attendee support.",
                },
              ],
          prompt: "prompt text",
          citations: [
            pivotTurn
              ? { documentId: "doc-2", chunkId: "chunk-2", title: "Retreat Facilitation Notes" }
              : { documentId: "doc-1", chunkId: "chunk-1", title: "Retreat Planning Guide" },
          ],
          diagnostics: {
            rewriteStatus: "applied",
            rerankStatus: "skipped",
            originalCandidateCount: 2,
            rewrittenCandidateCount: 1,
            lexicalCandidateCount: 2,
            normalizedCandidateCount: 2,
            finalContextCount: 2,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: query.toLowerCase(),
              lexicalQuery: query.toLowerCase(),
            },
            rewriteProposal: pivotTurn
              ? {
                  rewrittenQuery: "facilitator support",
                  semanticQuery: "facilitator support retreat attendees",
                  lexicalQuery: "facilitator support",
                  turnKind: "explicit_recenter",
                  proposedActiveSubject: "Facilitator support",
                  relatedEntities: [],
                  unresolved: false,
                  confidence: 0.97,
                }
              : {
                  rewrittenQuery: "plan a beginner retreat",
                  semanticQuery: "beginner retreat planning",
                  lexicalQuery: "beginner retreat planning",
                  turnKind: "fresh_subject",
                  proposedActiveSubject: "Beginner retreat planning",
                  relatedEntities: [],
                  unresolved: false,
                  confidence: 0.94,
                },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt, prompt, query }) {
        const answerText =
          query === "What about facilitator support?"
            ? "Facilitators should balance logistics and attendee care[[1]]."
            : "Start with a beginner retreat schedule[[1]].";
        if (systemPrompt?.includes("Output envelope")) {
          if (prompt.includes("Active subject:\nFacilitator support")) {
            return envelope(answerText, [
              { text: "How should facilitators support retreat attendees?", kind: "deeper", contextIndex: 1 },
              { text: "Which support roles should back up retreat facilitators?", kind: "broader", contextIndex: 2 },
            ]);
          }
          return envelope(answerText, [
            { text: "What should a beginner retreat schedule include?", kind: "deeper", contextIndex: 1 },
            { text: "How should retreat facilitators support attendees?", kind: "broader", contextIndex: 2 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
    );

    const first = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Help me plan a beginner retreat",
      stream: false,
    });
    const second = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      conversationId: first.conversationId,
      query: "What about facilitator support?",
      stream: false,
    });

    expect(second.suggestions).toEqual([
      expect.objectContaining({
        text: expect.any(String),
        kind: "deeper",
        citation: expect.objectContaining({
          documentId: "doc-2",
        }),
      }),
      expect.objectContaining({
        text: expect.any(String),
        kind: "broader",
        citation: expect.objectContaining({
          documentId: "doc-3",
        }),
      }),
    ]);
  });

  it("does not suppress exploratory suggestions from language-specific directness wording", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "just the answer what does the guide cover",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The guide covers testing, onboarding, and parser rules.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "guide cover",
              lexicalQuery: "guide cover",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    let suggestionCallCount = 0;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt }) {
        const answerText = "The guide covers testing, onboarding, and parser rules[[1]].";
        if (systemPrompt?.includes("Output envelope")) {
          suggestionCallCount += 1;
          return envelope(answerText, [
            { text: "How should teams apply these rules?", kind: "deeper", contextIndex: 1 },
            { text: "What setup examples are available?", kind: "deeper", contextIndex: 1 },
            { text: "Which workflow risks should I compare?", kind: "broader", contextIndex: 1 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Just the answer: what does the guide cover?",
      stream: false,
    });

    expect(suggestionCallCount).toBe(1);
    expect(response.suggestions).toEqual([
      expect.objectContaining({
        text: "How should teams apply these rules?",
        kind: "deeper",
      }),
      expect.objectContaining({
        text: "What setup examples are available?",
        kind: "deeper",
      }),
      expect.objectContaining({
        text: "Which workflow risks should I compare?",
        kind: "broader",
      }),
    ]);
  });

  it("drops invalid grouped suggestions and removes duplicates across lanes", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "what does the archive cover",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Archive Guide",
              content: "The archive covers videos, audio, and retreat notes.",
            },
            {
              chunkId: "chunk-2",
              documentId: "doc-2",
              title: "Archive Notes",
              content: "The notes explain how the archive is organized.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Archive Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 2,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 2,
            normalizedCandidateCount: 2,
            finalContextCount: 2,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "archive cover",
              lexicalQuery: "archive cover",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt }) {
        const answerText = "The archive covers videos, audio, and retreat notes[[1]].";
        if (systemPrompt?.includes("Output envelope")) {
          return envelope(answerText, [
            { text: "What does the archive cover?", kind: "deeper", contextIndex: 1 },
            { text: "How is the archive organized?", kind: "broader", contextIndex: 2 },
            { text: "How is the archive organized?", kind: "deeper", contextIndex: 2 },
            { text: "Which archive videos are available?", kind: "invalid_kind", contextIndex: 1 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "What does the archive cover?",
      stream: false,
    });

    expect(response.suggestions).toEqual([
      expect.objectContaining({
        text: expect.any(String),
        kind: "broader",
        citation: expect.objectContaining({
          documentId: "doc-2",
        }),
      }),
    ]);
  });

  it("preserves a broader lane when valid broader suggestions arrive after deeper ones", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "retreat planning",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Retreat Planning Guide",
              content: "The guide covers schedules, meals, and orientation.",
            },
            {
              chunkId: "chunk-2",
              documentId: "doc-2",
              title: "Retreat Meal Guide",
              content: "Meals should fit the retreat schedule and attendee needs.",
            },
            {
              chunkId: "chunk-3",
              documentId: "doc-3",
              title: "Retreat Orientation Guide",
              content: "Orientation should set expectations and welcome attendees.",
            },
            {
              chunkId: "chunk-4",
              documentId: "doc-4",
              title: "Retreat Facilitation Notes",
              content: "Facilitators should support attendee logistics and questions.",
            },
          ],
          prompt: "prompt text",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Retreat Planning Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 4,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 4,
            normalizedCandidateCount: 4,
            finalContextCount: 4,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "retreat planning",
              lexicalQuery: "retreat planning",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
            suggestedQuestionsCount: 3,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ systemPrompt }) {
        const answerText = "Start with the retreat schedule and day-one orientation[[1]].";
        if (systemPrompt?.includes("Output envelope")) {
          return envelope(answerText, [
            { text: "What should the retreat schedule include?", kind: "deeper", contextIndex: 1 },
            { text: "How should retreat meals fit the schedule?", kind: "deeper", contextIndex: 2 },
            { text: "What should orientation cover on day one?", kind: "deeper", contextIndex: 3 },
            { text: "How should facilitators support retreat attendees?", kind: "broader", contextIndex: 4 },
          ]);
        }
        return answerText;
      },
      async *streamAnswer() {
        yield "";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      groundedSkillCapabilities,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      accountId: "account-1",
      query: "Help me plan a retreat",
      stream: false,
    });

    expect(response.suggestions).toEqual([
      expect.objectContaining({
        text: expect.any(String),
        kind: "deeper",
        citation: expect.objectContaining({
          documentId: "doc-1",
        }),
      }),
      expect.objectContaining({
        text: expect.any(String),
        kind: "broader",
        citation: expect.objectContaining({
          documentId: "doc-4",
        }),
      }),
      expect.objectContaining({
        text: expect.any(String),
        kind: "deeper",
        citation: expect.objectContaining({
          documentId: "doc-2",
        }),
      }),
    ]);
  });

  it("preserves grounded markdown links while attaching explicit citations", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    const retrievalPipeline = {
      async run() {
        return {
          rewrittenQuery: "where can i read more",
          contexts: [
            {
              chunkId: "chunk-1",
              documentId: "doc-1",
              title: "Guide",
              content: "The page explains testing and parsing content for users.",
              metadata: {
                sourceUrl: "https://example.com/guide",
              },
            },
          ],
          // The answer model reads the link's address in the Result's Source line, as `PromptBuilder` renders it.
          prompt: "Result 1 (Guide): Source: https://example.com/guide\nThe page explains testing and parsing content for users.",
          citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Guide" }],
          diagnostics: {
            rewriteStatus: "skipped",
            rerankStatus: "skipped",
            originalCandidateCount: 1,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 1,
            normalizedCandidateCount: 1,
            finalContextCount: 1,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            parsedQuery: {
              semanticQuery: "read more",
              lexicalQuery: "read more",
            },
          },
          responseSettings: {
            citationDisplayEnabled: true,
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer() {
        return envelope("Read more here: [Guide](https://example.com/guide). It explains testing and parsing content for users[[1]].", []);
      },
      async *streamAnswer() {
        yield "";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      query: "Where can I read more?",
      stream: false,
    });

    expect(response.answer).toEqual(expect.any(String));
    expect(response.answer).toContain("Guide");
    expect(response.citations).toEqual([
      {
        documentId: "doc-1",
        chunkId: "chunk-1",
        title: "Guide",
        sourceUrl: "https://example.com/guide",
      },
    ]);
    expect(response.answerSegments).toEqual([
      {
        text: "Read more here: [Guide](https://example.com/guide). It explains testing and parsing content for users",
        citationIndices: [0],
      },
      { text: "." },
    ]);
  });

  it("routes social-only turns through the non-retrieval path and keeps answer instructions available", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    let groundedMissCalls = 0;
    let observedPrompt = "";
    let runInterpretedCalls = 0;
    let runWithoutRetrievalCalls = 0;

    const retrievalPipeline = {
      async run() {
        throw new Error("run should not be used when intent routing is available");
      },
      async interpret() {
        return {
          request: {
            workspaceId: "workspace-1",
            query: "Thanks for the help",
            history: [],
            responseIdentity: {
              name: "Vikram",
            },
          },
          traceStartedAtMs: Date.now(),
          context: {
            startedAt: Date.now(),
            durationMs: 1,
            result: {
              request: {
                workspaceId: "workspace-1",
                query: "Thanks for the help",
                history: [],
                responseIdentity: {
                  name: "Vikram",
                },
              },
              settings: {
                workspaceId: "workspace-1",
                queryRewriteEnabled: true,
                semanticRewriteInstructions: "",
                lexicalRewriteInstructions: "",
                suggestedQuestionsEnabled: true,
                suggestedQuestionsCount: 3,
                rerankEnabled: false,
                vectorTopK: 20,
                similarityThreshold: 0.1,
                rerankTopK: 5,
                citationDisplayEnabled: true,
                customInstruction: "Keep the tone calm and welcoming.",
                metadataRules: [],
                createdAt: new Date(),
                updatedAt: new Date(),
              },
              contextWindow: {
                selectedMessages: [],
                truncated: false,
                selectionReason: "full-history",
              },
            },
          },
          interpretation: {
            startedAt: Date.now(),
            durationMs: 1,
            result: {
            },
          },
        };
      },
      async runInterpreted() {
        runInterpretedCalls += 1;
        throw new Error("runInterpreted should not be used for social-only turns");
      },
      async runWithoutRetrieval() {
        runWithoutRetrievalCalls += 1;
        return {
          rewrittenQuery: "Thanks for the help",
          contexts: [],
          prompt: "",
          citations: [],
          responseIdentity: {
            name: "Vikram",
          },
          responseSettings: {
            citationDisplayEnabled: true,
            suggestedQuestionsEnabled: true,
            suggestedQuestionsCount: 3,
            customInstruction: "Keep the tone calm and welcoming.",
            responseLanguagePolicy: "match_user_question",
          },
          diagnostics: {
            rewriteStatus: "applied",
            rerankStatus: "skipped",
            originalCandidateCount: 0,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 0,
            normalizedCandidateCount: 0,
            finalContextCount: 0,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            retrievalSkipped: true,
            parsedQuery: {
              originalQuery: "Thanks for the help",
              semanticQuery: "Thanks for the help",
              lexicalQuery: "Thanks for the help",
            },
            triggerAnalysis: {
              status: "skipped_non_retrieval",
              consideredRules: [],
              matchedRuleIds: [],
              unmatchedRuleIds: [],
              matchCount: 0,
              matcherVersion: "non_retrieval",
            },
          },
          trace: {
            traceId: "trace-1",
            startedAt: new Date().toISOString(),
            stages: [
              { stageId: "diagnostics", kind: "diagnostics", label: "Diagnostics", status: "skipped" },
            ],
            links: [],
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ prompt }) {
        observedPrompt = prompt;
        return "Thanks. Ask me about retreats or courses when you're ready.";
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const fallbackComposer: FallbackReplyComposer = {
      async composeNoContext() {
        groundedMissCalls += 1;
        return { text: "I couldn't find supporting material.", declineReason: "content_gap" };
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackComposer,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      query: "Thanks for the help",
      stream: false,
    });

    expect(response.answer).toBe("Thanks. Ask me about retreats or courses when you're ready.");
    expect(response.route).toEqual({
      type: "direct",
      reason: "social_only",
    });
    expect(response.citations).toBeUndefined();
    expect(response.activitySummary).toMatchObject({
      retrievalSkipped: true,
    });
    expect(response.activityTrace.stages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stageId: "answer",
          status: "applied",
          outputs: expect.objectContaining({
            retrievalSkipped: true,
          }),
        }),
      ]),
    );
    expect(observedPrompt).toContain("Keep the tone calm and welcoming.");
    expect(observedPrompt).toContain("Stable assistant identity:");
    expect(observedPrompt).toContain("Vikram");
    expect(groundedMissCalls).toBe(0);
    expect(runWithoutRetrievalCalls).toBe(1);
    expect(runInterpretedCalls).toBe(0);
    expect(auditService.events).toContainEqual(
      expect.objectContaining({
        eventType: "chat.answer",
        eventStatus: "success",
        metadata: expect.objectContaining({
          answerOutcome: "non_retrieval_response",
          route: expect.objectContaining({
            generator: "assistant",
            routeType: "direct",
            routeReason: "social_only",
            retrievalInvoked: false,
          }),
        }),
      }),
    );
    const socialMessages = await messageRepository.listByConversationId("workspace-1", response.conversationId);
    expect(socialMessages.find((message) => message.role === "assistant")?.skillName).toBe("direct.answer");
  });

  it("routes assistant-identity turns through the same non-retrieval path without regex checks", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    let observedPrompt = "";

    const retrievalPipeline = {
      async run() {
        throw new Error("run should not be used when intent routing is available");
      },
      async interpret() {
        return {
          request: {
            workspaceId: "workspace-1",
            query: "Remind me what you do around here",
            history: [],
            responseIdentity: {
              name: "Vikram",
            },
          },
          traceStartedAtMs: Date.now(),
          context: {
            startedAt: Date.now(),
            durationMs: 1,
            result: {
              request: {
                workspaceId: "workspace-1",
                query: "Remind me what you do around here",
                history: [],
                responseIdentity: {
                  name: "Vikram",
                },
              },
              settings: {
                workspaceId: "workspace-1",
                queryRewriteEnabled: true,
                semanticRewriteInstructions: "",
                lexicalRewriteInstructions: "",
                suggestedQuestionsEnabled: true,
                suggestedQuestionsCount: 3,
                rerankEnabled: false,
                vectorTopK: 20,
                similarityThreshold: 0.1,
                rerankTopK: 5,
                citationDisplayEnabled: true,
                customInstruction: "Keep the reply brief.",
                metadataRules: [],
                createdAt: new Date(),
                updatedAt: new Date(),
              },
              contextWindow: {
                selectedMessages: [],
                truncated: false,
                selectionReason: "full-history",
              },
            },
          },
          interpretation: {
            startedAt: Date.now(),
            durationMs: 1,
            result: {
            },
          },
        };
      },
      async runInterpreted() {
        throw new Error("runInterpreted should not be used for assistant identity turns");
      },
      async runWithoutRetrieval() {
        return {
          rewrittenQuery: "Remind me what you do around here",
          contexts: [],
          prompt: "",
          citations: [],
          responseIdentity: {
            name: "Vikram",
          },
          responseSettings: {
            citationDisplayEnabled: true,
            suggestedQuestionsEnabled: true,
            suggestedQuestionsCount: 3,
            customInstruction: "Keep the reply brief.",
            responseLanguagePolicy: "match_user_question",
          },
          diagnostics: {
            rewriteStatus: "applied",
            rerankStatus: "skipped",
            originalCandidateCount: 0,
            rewrittenCandidateCount: 0,
            lexicalCandidateCount: 0,
            normalizedCandidateCount: 0,
            finalContextCount: 0,
            candidateFallbackApplied: false,
            fallbackApplied: false,
            retrievalSkipped: true,
            parsedQuery: {
              originalQuery: "Remind me what you do around here",
              semanticQuery: "Remind me what you do around here",
              lexicalQuery: "Remind me what you do around here",
            },
            triggerAnalysis: {
              status: "skipped_non_retrieval",
              consideredRules: [],
              matchedRuleIds: [],
              unmatchedRuleIds: [],
              matchCount: 0,
              matcherVersion: "non_retrieval",
            },
          },
          trace: {
            traceId: "trace-2",
            startedAt: new Date().toISOString(),
            stages: [
              { stageId: "diagnostics", kind: "diagnostics", label: "Diagnostics", status: "skipped" },
            ],
            links: [],
          },
        };
      },
    } as const;
    const chatGateway: ChatGateway = {
      async answer({ prompt }) {
        observedPrompt = prompt;
        return "I'm Vikram.";
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    const response = await service.answer({
      workspaceId: "workspace-1",
      query: "Remind me what you do around here",
      stream: false,
    });

    expect(response.answer).toBe("I'm Vikram.");
    expect(response.route).toEqual({
      type: "direct",
      reason: "assistant_identity",
    });
    expect(response.activitySummary).toMatchObject({
      retrievalSkipped: true,
    });
    expect(observedPrompt).toContain("Answer Instructions:");
    expect(observedPrompt).toContain("Vikram");
    expect(observedPrompt).toContain("Keep the reply brief.");
    const identityMessages = await messageRepository.listByConversationId("workspace-1", response.conversationId);
    expect(identityMessages.find((message) => message.role === "assistant")?.skillName).toBe("direct.answer");
  });

  it("adds explicit missing-identity guidance when assistant identity is not configured", async () => {
    const conversationRepository = new InMemoryConversationRepository();
    const messageRepository = new InMemoryMessageRepository();
    const auditService = createAuditService();
    let observedPrompt = "";
    const retrievalPipeline = createIntentRoutedNoContextPipeline({
      query: "Who are you?",
    });
    const chatGateway: ChatGateway = {
      async answer({ prompt }) {
        observedPrompt = prompt;
        return "I don't have a configured workspace identity yet.";
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const service = makeChatService(
      conversationRepository,
      messageRepository,
      new RetrievalTurnController(asChatActivityPipeline(retrievalPipeline) as never),
      chatGateway,
      auditService,
      fallbackReplyComposer,
    );

    await service.answer({
      workspaceId: "workspace-1",
      query: "Who are you?",
      stream: false,
    });

    expect(observedPrompt).toContain("Identity status: not_configured");
    expect(observedPrompt).toContain("say that you are the assistant that can answer the user's questions.");
  });

});
