import { describe, expect, it, vi } from "vitest";

import type { Routine, RoutineState } from "@radioso/conversation-contract";
import { createConversationEngine, DefaultRoutineRunner } from "@radioso/conversation-engine";
import { RoutineStepRenderer } from "@radioso/conversation-defaults";

import {
  ChatService,
  type ChatGateway,
  type ChatRoutineProvider,
  type ChatStreamEvent,
} from "../../src/modules/chat/services/chatService.js";
import type { ChatGatewayInput } from "../../src/modules/chat/contracts/chatGateway.js";
import { AnswerCoverageHeadRecorder } from "../../src/modules/chat/services/answerCoverageHeadRecorder.js";
import { buildChatTurnRuntime } from "../../src/modules/chat/services/chatTurnRuntime.js";
import type { AssistantTurnPersistencePort } from "../../src/modules/chat/services/chatTurnLifecycle.js";
import { InMemoryConversationTurnRegistry } from "../../src/modules/chat/services/conversationTurnRegistry.js";
import { LinkGuardedChatGateway } from "../../src/modules/chat/services/linkGuardedChatGateway.js";
import { RetrievalTurnController } from "../../src/modules/chat/services/retrievalTurnDispatch.js";
import type { AnswerCoverageAssessment } from "../../src/modules/answerCoverage/public.js";
import type { RetrievalPipelineRequest, RetrievalPipelineResult } from "../../src/modules/retrieval/public.js";
import {
  createAuditService,
  InMemoryAgentRepository,
  InMemoryAuditEventRepository,
  InMemoryConversationRepository,
  InMemoryMessageRepository,
  pinExistingConversationsToPublishedRevisions,
  publishedRevisionResolverFixture,
} from "../support/fakes.js";

const OPENING = "Is there still room at the winter retreat, and how do I book?";
const SOURCES = ["11111111-1111-4111-8111-111111111111"];

const retrievalResult = (query: string, contents: string[]): RetrievalPipelineResult =>
  ({
    rewrittenQuery: query,
    contexts: contents.map((content, index) => ({
      documentId: `doc_${index}`,
      chunkId: `chunk_${index}`,
      title: "Retreats",
      content,
      metadata: {},
    })),
    systemPrompt: "retrieval system prompt",
    prompt: `Question: ${query}\n${contents.join("\n")}`,
    citations: [],
    responseIdentity: null,
    responseSettings: {
      citationDisplayEnabled: true,
      suggestedQuestionsEnabled: false,
      suggestedQuestionsCount: 0,
      responseLanguagePolicy: "match_user_question",
    },
    diagnostics: {},
    trace: { traceId: "lookup-trace", startedAt: "2026-10-08T00:00:00.000Z", stages: [], links: [] },
  }) as unknown as RetrievalPipelineResult;

/** The chat's retrieval path over one set of documents, recording every search it runs. */
const pipelineOver = (documents: string[] | Error) => {
  const searches: RetrievalPipelineRequest[] = [];
  const pipeline = {
    async interpret(request: RetrievalPipelineRequest) {
      return { request, traceStartedAtMs: Date.now(), context: {}, interpretation: {} };
    },
    async runInterpreted({ request }: { request: RetrievalPipelineRequest }) {
      searches.push(request);
      if (documents instanceof Error) {
        throw documents;
      }
      return retrievalResult(request.query, documents);
    },
    async runWithoutRetrieval({ request }: { request: RetrievalPipelineRequest }) {
      return { ...retrievalResult(request.query, []), diagnostics: { retrievalSkipped: true } };
    },
  };
  return { searches, pipeline };
};

const bookingRoutine: Routine = {
  id: "book_retreat",
  rootStepId: "ask_name",
  slots: [
    { id: "slot_name", key: "name", type: "text", required: false },
    { id: "slot_plate", key: "plate", type: "text", required: false, sensitivity: "sensitive" },
  ],
  steps: [
    { id: "ask_name", kind: "chat", action: "Ask for the visitor's name." },
    { id: "dates", kind: "chat", action: "Give the edition's dates from the sources and ask which dates they want." },
    { id: "done", kind: "terminal", action: "Say goodbye.", metadata: { terminalKind: "complete" } },
  ],
  transitions: [
    { from: "ask_name", to: "dates", condition: "The visitor gave a name." },
    { from: "dates", to: "done", condition: "The visitor chose dates." },
  ],
};

const routineProvider: ChatRoutineProvider = {
  describeStartable: async () => [],
  forTurn: async ({ modelGateway, groundedAnswerRenderer }) => ({
    routines: [bookingRoutine],
    activator: { activate: async () => ({ kind: "activate" as const, routineId: bookingRoutine.id }) },
    runner: new DefaultRoutineRunner(
      [bookingRoutine],
      { select: async () => ({ nextStepId: "dates" }) },
      new RoutineStepRenderer(modelGateway, { groundedAnswerRenderer }),
    ),
  }),
};

const groundedAnswer = (answer: string, coverage = "answered_sufficient_evidence"): string => JSON.stringify({
  coverage,
  requestFocus: "winter retreat dates",
  outcome: "answer",
  answer,
  v: 2,
  claims: [[1]],
  suggestions: [],
  grounding: "grounded",
});

/** The step reply's object: who it asks a search for, the query, and its message. */
const stepReply = (lookup: { visitor?: string; step?: string }, message = ""): string => {
  const [[lookupFor, lookupQuery] = ["none", ""]] = Object.entries(lookup);
  return JSON.stringify({ userAsks: "", stepTells: "", lookupFor, lookupQuery, message });
};

const chunked = (text: string): string[] => text.match(/[\s\S]{1,7}/gu) ?? [];

/**
 * A model whose step reply is `structured`, whose free-text step reply is `plain`, and whose
 * grounded answer is `grounded`; given several, each is used once and the last repeated.
 */
const modelFor = (input: { structured: string | readonly string[]; plain?: string; grounded?: string | readonly string[] }) => {
  const calls: ChatGatewayInput[] = [];
  const structured = [input.structured].flat();
  const grounded = [input.grounded ?? groundedAnswer("The retreat runs 29 December to 2 January[[1]].")].flat();
  const next = (texts: string[]): string => (texts.length > 1 ? texts.shift()! : texts[0]);
  const textFor = (call: ChatGatewayInput): string => {
    calls.push(call);
    if (call.generation?.responseFormat?.name === "routine_step_reply") return next(structured);
    if (call.generation?.responseFormat) return next(grounded);
    return input.plain ?? "Which dates would you like?";
  };
  const gateway: ChatGateway = {
    answer: async (call) => textFor(call),
    async *streamAnswer(call) {
      yield* chunked(textFor(call));
    },
  };
  return { gateway: new LinkGuardedChatGateway(gateway, "visitor_reply"), calls };
};

const harness = async (input: {
  documents: string[] | Error;
  chatGateway: ChatGateway;
  activeRoutine?: RoutineState | null;
  retrievalEnabled?: boolean;
}) => {
  const agent = await new InMemoryAgentRepository().create("workspace-1", {
    name: "Retreat desk",
    sourceScope: { mode: "selected", sourceIds: SOURCES },
    handoffOnRetrievalMiss: true,
    ...(input.retrievalEnabled === undefined ? {} : { retrievalEnabled: input.retrievalEnabled }),
  });
  const conversationRepository = new InMemoryConversationRepository();
  const conversation = await conversationRepository.create({ workspaceId: "workspace-1", agentId: agent.id });
  pinExistingConversationsToPublishedRevisions(conversationRepository);
  const messageRepository = new InMemoryMessageRepository();
  const { searches, pipeline } = pipelineOver(input.documents);
  const assessments: AnswerCoverageAssessment[] = [];
  const storedRequests: string[] = [];
  const coverage = {
    saveAssessment: vi.fn(async (entry: { assessment: AnswerCoverageAssessment; contextualizedRequest: string }) => {
      assessments.push(entry.assessment);
      storedRequests.push(entry.contextualizedRequest);
      return { ...entry.assessment, id: "assessment-1", assessedAt: new Date() } as never;
    }),
    findByRequestMessageId: vi.fn(async () => null),
    listByRequestMessageIds: vi.fn(async () => new Map()),
    markInteractionEvaluated: vi.fn(async () => {}),
    recordReaction: vi.fn(),
    listByAssessmentId: vi.fn(async () => []),
    listByAssessmentIds: vi.fn(async () => new Map()),
  };
  const turns: Array<Parameters<AssistantTurnPersistencePort["completeAssistantTurn"]>[0]> = [];
  const metrics = { incrementCounter: vi.fn(), observeHistogram: vi.fn() };
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const reservation = { commit: vi.fn(async () => {}), release: vi.fn(async () => {}) };
  const service = new ChatService({
    conversationRepository,
    messageRepository,
    retrievalTurn: new RetrievalTurnController(pipeline as never),
    chatGateway: input.chatGateway,
    auditService: createAuditService(new InMemoryAuditEventRepository()),
    turnRuntime: buildChatTurnRuntime({
      chatGateway: input.chatGateway,
      fallbackReplyComposer: { composeNoContext: async () => ({ text: "I couldn't find that.", declineReason: "content_gap" }) },
      skillOutcomeCapabilities: { supportsGroundedAnswer: () => false },
      metrics,
    }),
    usageLimitPolicy: {
      reserveAnswer: async () => reservation,
      reserveDocument: async () => reservation,
      reserveIndexedStorage: async () => reservation,
      reserveMonthlyIndexedContent: async () => reservation,
      recordVoiceTime: async () => {},
    },
    agentService: { resolve: vi.fn(async () => agent) },
    agentRevisionRuntimeResolver: publishedRevisionResolverFixture(),
    turnRouter: { classify: async () => ({ route: "direct" as const, framing: { isIdentityQuestion: false } }) },
    conversationEngine: createConversationEngine(),
    routineStore: {
      loadActive: async () => input.activeRoutine ?? null,
      save: async () => {},
      clear: async () => {},
    },
    routineProvider,
    coverageHeadRecorder: new AnswerCoverageHeadRecorder(coverage),
    actionOutbox: { enqueue: vi.fn(async () => ({ id: "action-1", duplicate: false })) },
    assistantTurnPersistence: {
      completeAssistantTurn: async (turn) => {
        turns.push(turn);
        return {
          message: await messageRepository.create(turn.assistantMessage),
          committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: false },
        };
      },
    },
    conversationTurnRegistry: new InMemoryConversationTurnRegistry(),
    logger,
  });
  const ask = async (query: string, extra: { metadataFilter?: Record<string, unknown> } = {}) => {
    const events: ChatStreamEvent[] = [];
    for await (const event of service.streamAnswer({
      workspaceId: "workspace-1",
      query,
      stream: true,
      conversationId: conversation.id,
      ...extra,
    })) {
      events.push(event);
    }
    const done = events.find((event) => event.type === "done");
    if (done?.type !== "done") {
      throw new Error("the turn did not finish");
    }
    return {
      shown: events.flatMap((event) => (event.type === "chunk" ? [event.text] : [])).join(""),
      done,
      lookups: (done.turnTrace?.spine.stages ?? []).filter((stage) => stage.kind === "routine_step_lookup"),
      stored: turns.at(-1)!,
    };
  };
  return { ask, searches, assessments, storedRequests, metrics, logger, conversation };
};

const awaitingName = (conversationId: string): RoutineState => ({
  sessionId: conversationId,
  routineId: bookingRoutine.id,
  path: ["ask_name"],
  variables: {},
  status: "active",
});

const lookupCounts = (metrics: { incrementCounter: ReturnType<typeof vi.fn> }) =>
  metrics.incrementCounter.mock.calls
    .filter(([name]) => name === "routine_step_lookup_total")
    .map(([, options]) => (options as { labels: Record<string, string> }).labels);

describe("ChatService: a routine step looks a fact up before saying it does not have it", () => {
  it("answers the opening question from the agent's documents and counts it as a question", async () => {
    const model = modelFor({ structured: stepReply({ visitor: "winter retreat dates" }) });
    const chat = await harness({ documents: ["The winter retreat runs 29 December to 2 January."], chatGateway: model.gateway });

    const turn = await chat.ask(OPENING);

    expect(turn.shown).toBe("The retreat runs 29 December to 2 January.");
    expect(chat.searches.map(({ query, latestMessage }) => ({ query, latestMessage }))).toEqual([{ query: "winter retreat dates", latestMessage: OPENING }]);
    expect(chat.searches[0]?.sourceScope).toEqual({ mode: "selected", sourceIds: SOURCES });
    expect(chat.assessments).toEqual([expect.objectContaining({ coverage: "answered" })]);
    expect(turn.stored.routineStepReplyMessageId).toBeUndefined();
    expect(turn.done.route?.type).toBe("retrieval");
    expect(turn.lookups[0]).toMatchObject({ status: "applied", outputs: { outcome: "found", askedBy: "visitor", excerptCount: 1 } });
    expect(lookupCounts(chat.metrics)).toEqual([{ outcome: "found", asked_by: "visitor" }]);
  });

  it("answers a resumed step's own question from the documents and keeps the message a step reply", async () => {
    const model = modelFor({ structured: stepReply({ step: "winter retreat dates" }) });
    const state = { current: null as RoutineState | null };
    const chat = await harness({
      documents: ["The winter retreat runs 29 December to 2 January."],
      chatGateway: model.gateway,
      get activeRoutine() {
        return state.current;
      },
    });
    state.current = awaitingName(chat.conversation.id);

    const turn = await chat.ask("Robin");

    expect(turn.shown).toBe("The retreat runs 29 December to 2 January.");
    expect(chat.assessments).toEqual([]);
    expect(turn.stored.routineStepReplyMessageId).toBeTruthy();
  });

  it("records an unanswered question when the search finds nothing, and hands nothing off", async () => {
    const model = modelFor({ structured: [stepReply({ visitor: "winter retreat parking" }), stepReply({}, "Which dates would you like?")] });
    const chat = await harness({ documents: [], chatGateway: model.gateway });

    const turn = await chat.ask("Is there parking at the winter retreat?");

    expect(turn.shown).toBe("Which dates would you like?");
    expect(chat.assessments).toEqual([expect.objectContaining({ coverage: "unanswered", reason: "insufficient_evidence" })]);
    expect(turn.stored.routineStepReplyMessageId).toBeUndefined();
    expect(turn.stored.ownershipHandoff ?? null).toBeNull();
    expect(turn.lookups[0]?.outputs).toEqual({ outcome: "empty", askedBy: "visitor", excerptCount: 0 });
  });

  it("answers from a second search for the step's own fact when the first does not answer the question", async () => {
    const model = modelFor({
      structured: [stepReply({ visitor: "winter retreat parking" }), stepReply({ step: "winter retreat dates" })],
      grounded: [
        groundedAnswer("The retreat runs 29 December to 2 January[[1]].", "unanswered_insufficient_evidence"),
        groundedAnswer("I don't have parking details. The retreat runs 29 December to 2 January[[1]]."),
      ],
    });
    const chat = await harness({ documents: ["The winter retreat runs 29 December to 2 January."], chatGateway: model.gateway });

    const turn = await chat.ask("Is there parking at the winter retreat, and how do I book?");

    expect(turn.shown).toBe("I don't have parking details. The retreat runs 29 December to 2 January.");
    expect(chat.searches.map(({ query }) => query)).toEqual(["winter retreat parking", "winter retreat dates"]);
    // Both searches and both grounded answers are metered: the ledger drops a call whose identity repeats.
    const meteredAnswers = model.calls.filter((call) => call.generation?.responseFormat?.name === "grounded_answer_envelope");
    for (const calls of [chat.searches, meteredAnswers]) {
      expect(calls.map(({ usageContext }) => usageContext?.attemptScope)).toEqual(["routine_step_lookup:visitor", "routine_step_lookup:step"]);
    }
    expect(JSON.stringify(model.calls.at(-1))).toContain("searched for what the user's latest message asks");
    // Only the visitor's own question is counted, as not answered, and the message stays a question.
    expect(chat.assessments).toEqual([expect.objectContaining({ coverage: "unanswered" })]);
    expect(turn.stored.routineStepReplyMessageId).toBeUndefined();
    expect(turn.stored.ownershipHandoff ?? null).toBeNull();
    expect(turn.lookups.map((stage) => stage.outputs)).toEqual([
      { outcome: "unsettled", askedBy: "visitor", excerptCount: 1 },
      { outcome: "found", askedBy: "step", excerptCount: 1 },
    ]);
    expect(new Set(turn.lookups.map((stage) => stage.id)).size).toBe(2);
    expect(lookupCounts(chat.metrics)).toEqual([
      { outcome: "unsettled", asked_by: "visitor" },
      { outcome: "found", asked_by: "step" },
    ]);
  });

  it("keeps what a search found from the step's own reply when it does not give the step's fact", async () => {
    const model = modelFor({
      structured: stepReply({ step: "spring retreat price" }),
      grounded: groundedAnswer("The spring retreat costs 40 euros[[1]].", "unanswered_insufficient_evidence"),
      plain: "I don't have that price. Which dates suit you?",
    });
    const chat = await harness({ documents: ["The winter retreat costs 40 euros."], chatGateway: model.gateway });

    const turn = await chat.ask("I'd like the spring retreat, please.");

    expect(turn.shown).toBe("I don't have that price. Which dates suit you?");
    const own = model.calls.at(-1)!;
    expect(own.systemPrompt).toContain("searched for the fact the step instruction(s) ask you to give");
    expect(JSON.stringify(own)).not.toContain("40 euros");
    expect(turn.lookups.map((stage) => stage.outputs)).toEqual([{ outcome: "unsettled", askedBy: "step", excerptCount: 1 }]);
  });

  it("gives the plain step reply when the search fails, logging ids and the error class only", async () => {
    const model = modelFor({ structured: stepReply({ visitor: "winter retreat dates" }) });
    const chat = await harness({ documents: new TypeError("secret detail"), chatGateway: model.gateway });

    const turn = await chat.ask(OPENING);

    expect(turn.shown).toBe("Which dates would you like?");
    expect(chat.assessments).toEqual([]);
    expect(turn.lookups[0]).toMatchObject({ status: "failed", outputs: { outcome: "failed" } });
    const logged = chat.logger.warn.mock.calls.find(([fields]) => fields.event === "routine_step_lookup_failed");
    expect(logged?.[0]).toEqual({
      event: "routine_step_lookup_failed",
      workspaceId: "workspace-1",
      conversationId: chat.conversation.id,
      errorClass: "TypeError",
    });
    expect(JSON.stringify(chat.logger.warn.mock.calls)).not.toContain("secret detail");
  });

  it("runs no search and one model call for a step that needs no fact", async () => {
    const model = modelFor({ structured: stepReply({}, "What is your name?") });
    const chat = await harness({ documents: ["unused"], chatGateway: model.gateway });

    const turn = await chat.ask("I would like to book.");

    expect(turn.shown).toBe("What is your name?");
    expect(chat.searches).toEqual([]);
    expect(model.calls).toHaveLength(1);
    expect(turn.lookups[0]).toBeUndefined();
  });

  it("searches within what the request narrows documents to", async () => {
    const model = modelFor({ structured: stepReply({ visitor: "winter retreat dates" }) });
    const chat = await harness({ documents: ["The winter retreat runs 29 December to 2 January."], chatGateway: model.gateway });

    await chat.ask(OPENING, { metadataFilter: { season: "winter" } });

    expect(chat.searches[0]?.metadataFilter).toEqual({ season: "winter" });
  });

  it("never asks an agent with retrieval off whether a reply needs a fact", async () => {
    const model = modelFor({ structured: "unused", plain: "What is your name?" });
    const chat = await harness({ documents: ["unused"], chatGateway: model.gateway, retrievalEnabled: false });

    const turn = await chat.ask(OPENING);

    expect(turn.shown).toBe("What is your name?");
    expect(model.calls.map((call) => call.generation?.responseFormat)).toEqual([undefined]);
    expect(chat.searches).toEqual([]);
  });

  it("keeps a sensitive slot's value out of the search", async () => {
    const model = modelFor({ structured: stepReply({ visitor: "parking for plate ZX 481" }) });
    const state = { current: null as RoutineState | null };
    const chat = await harness({
      documents: ["unused"],
      chatGateway: model.gateway,
      get activeRoutine() {
        return state.current;
      },
    });
    state.current = { ...awaitingName(chat.conversation.id), variables: { plate: "ZX-481" } };

    const turn = await chat.ask("Where do I park?");

    expect(chat.searches).toEqual([]);
    expect(turn.shown).toBe("Which dates would you like?");
    expect(turn.lookups[0]).toMatchObject({ status: "skipped", outputs: { outcome: "withheld", askedBy: "visitor" } });
    expect(lookupCounts(chat.metrics)).toEqual([{ outcome: "withheld", asked_by: "visitor" }]);
  });

  it("stores a question asked while the run holds a sensitive value as withheld", async () => {
    const model = modelFor({ structured: stepReply({ visitor: "parking at the retreat" }) });
    const state = { current: null as RoutineState | null };
    const chat = await harness({
      documents: ["Park behind the main house."],
      chatGateway: model.gateway,
      get activeRoutine() {
        return state.current;
      },
    });
    state.current = { ...awaitingName(chat.conversation.id), variables: { plate: "ZX-481" } };

    await chat.ask("Where do I park my ZX-481?");

    expect(chat.searches.map((search) => search.query)).toEqual(["parking at the retreat"]);
    expect(chat.storedRequests).toEqual(["[redacted]"]);
  });

  it("removes a link nobody gave the model from the structured reply's message", async () => {
    const model = modelFor({ structured: stepReply({}, "Book at [our page](https://invented.example/book) today.") });
    const chat = await harness({ documents: [], chatGateway: model.gateway });

    const turn = await chat.ask("I would like to book.");

    expect(turn.shown).toBe("Book at our page today.");
  });
});
