import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DefaultConversationEngine, DefaultRoutineRunner } from "@radioso/conversation-engine";
import { RoutineStepRenderer } from "@radioso/conversation-defaults";
import type {
  AnswerCoverageAssessment,
  AttemptRoutineInput,
  ConversationEngine,
  ConversationRoutineRunEffects,
  ConversationRoutineRunner,
  PendingRenderableTurn,
  ProcessTurnInput,
  ProcessTurnResult,
  RenderableTurn,
  Routine,
  TurnContext,
} from "@radioso/conversation-contract";
import type { ChatGatewayInput } from "../../src/modules/chat/contracts/chatGateway.js";
import { BlankChatAnswerError } from "../../src/modules/chat/services/chatAnswerErrors.js";
import type { ConversationAgent } from "../../src/modules/agents/domain.js";
import { projectInternalAgentConfig } from "../../src/modules/agents/agentConfig.js";
import { WorkbenchReplayRunner } from "../../src/modules/chat/services/workbenchReplayRunner.js";
import { testTurnFactsOfReplay } from "../../src/modules/chat/services/testTurnFacts.js";
import type { TestTurnFacts } from "../../src/shared/domain/testTurnFacts.js";
import { InMemoryRoutineStore } from "../../src/modules/chat/services/routines/inMemoryRoutineStore.js";
import { AnswerCoverageHeadRecorder } from "../../src/modules/chat/services/answerCoverageHeadRecorder.js";
import type { ChatRoutineProvider } from "../../src/modules/chat/services/chatService.js";
import type { ChatAnswerPresenter } from "../../src/modules/chat/services/chatAnswerPresenter.js";
import type { MessageRecord } from "../../src/shared/domain/messageRecord.js";
import type { TurnRouter } from "../../src/modules/chat/services/turnRouter.js";
import type { ChatConversationTurnInterpreter } from "../../src/modules/chat/services/conversationTurnInterpreter.js";
import type { RetrievalTurnPort } from "../../src/modules/chat/services/retrievalTurnDispatch.js";
import type { TurnSkill } from "../../src/modules/chat/services/turnOutcome.js";
import type { AgentSkillTurnSkillProvider } from "../../src/modules/chat/services/agentSkillTurnSkillProvider.js";
import type { ConversationTurnInterpreterInput } from "../../src/modules/chat/services/conversationTurnInterpreter.js";
import { createRouteScopedDirectiveSteering } from "../../src/modules/chat/services/routeScopedDirectiveSteering.js";
import {
  TurnPlanCoordinator,
} from "../../src/modules/chat/services/turnPlanCoordinator.js";
import { TurnPlanService } from "../../src/modules/chat/services/turnPlanService.js";
import { DefaultAllowCapabilityPolicy } from "../../src/shared/domain/capabilityPolicy.js";
import { formatIsoDate } from "../../src/shared/domain/clock.js";
import type { ResponseLanguageDetectorInput } from "../../src/shared/services/responseLanguageDetector.js";
import type { RetrievalPipelineRequest, RetrievalPipelineResult } from "../../src/modules/retrieval/public.js";
import { createAuditService } from "../support/fakes.js";
import { defaultAgentVoiceSettings, unpublishedAgentPublicIdentity } from "../../src/modules/agents/public.js";
import type { ChatRoutineTurnReporter } from "../../src/modules/chat/contracts/routineTurnState.js";
import type { AgentRevision } from "../../src/modules/agents/agentRevision.js";
import type { RoutineRegistration } from "@radioso/conversation-defaults";
import {
  ApplicationModuleCoordinator,
  createApplicationExtensionRegistry,
} from "../../src/app/composition/applicationModule.js";
import { createContactRoutineApplicationModule } from "../../src/app/composition/builtIn/contactRoutineModule.js";
import { createPublishedRoutineRegistrationSource } from "../../src/app/composition/routineDefinitionSource.js";
import { contactRoutineDefinition } from "../../src/modules/chat/services/routines/contactRoutine.js";
import { createRoutineTurnProvider } from "../../src/modules/routines/turnProvider.js";
import {
  RoutineSkillExecutorDispatcher,
  StaticRoutineSkillResolver,
} from "../../src/modules/routines/skillDispatcher.js";
import {
  SkillExecutorRegistry,
  type SkillDefinition,
  type SkillExecutorPort,
  type SkillOutcome,
} from "../../src/modules/skills/public.js";
import { WEBHOOK_SKILLS_ADAPTER } from "../../src/modules/webhookSkills/public.js";
import { recordModelCallTrace } from "../../src/shared/observability/tracing/modelCallTraceContext.js";
import { websiteEmbedFixture } from "../support/websiteEmbedFixture.js";

const emptyTrace = () => {
  const now = new Date().toISOString();
  return { traceId: "t", startedAt: now, completedAt: now, totalDurationMs: 0, stages: [], links: [] };
};

/** Drains a turn stream into the text it yielded and the result it returned. */
const collect = async <Result>(turn: AsyncGenerator<string, Result>): Promise<{ deltas: string[]; result: Result }> => {
  const deltas: string[] = [];
  let step = await turn.next();
  while (!step.done) {
    deltas.push(step.value);
    step = await turn.next();
  }
  return { deltas, result: step.value };
};

// Stubs sufficient for the runner's routine wiring — the runner only forwards these to
// the (faked) engine, which is what we assert against.
const routineProviderStub = (): ChatRoutineProvider => ({
  describeStartable: async () => [],
  async forTurn() {
    return { activator: {} as never, runner: {} as never };
  },
});
const chatGatewayStub = () => ({ answer: async () => "" });
const presenterStub = (): ChatAnswerPresenter => {
  const present = (answer: string) => ({
    answer,
    skillName: "routine",
    skillOutcome: "completed",
    skillStatus: "completed",
  });
  return {
    presentNonRetrievalAnswer: present,
    presentRoutineAnswer: (answer: string) => present(answer),
  } as unknown as ChatAnswerPresenter;
};

// The tail of the #1354 incident routine: a recap step whose default edge lands on a
// handoff ending authored in English, run through the real engine, runner, and renderer.
const ENGLISH_HANDOFF_ENDING = "Reception will confirm availability and price by email.";
const ITALIAN_CORRECTION = "No aspetta, arrivo il 15 novembre, non il 14.";
const bookingRoutine: Routine = {
  id: "book_accommodation",
  rootStepId: "recap",
  steps: [
    { id: "recap", kind: "chat", action: "Read the request back and ask them to confirm it." },
    { id: "handoff", kind: "terminal", action: ENGLISH_HANDOFF_ENDING, metadata: { terminalKind: "handoff" } },
  ],
  transitions: [{ from: "recap", to: "handoff", condition: "The request was read back.", guard: { kind: "default" } }],
};
const handoffRoutineProvider = (): ChatRoutineProvider => ({
  describeStartable: async () => [],
  async forTurn({ modelGateway, responseLanguage }) {
    return {
      routines: [bookingRoutine],
      activator: { activate: async () => null },
      runner: new DefaultRoutineRunner(
        [bookingRoutine],
        {
          select: async () => {
            throw new Error("a default edge must not consult the selector");
          },
        },
        new RoutineStepRenderer(modelGateway, { responseLanguage }),
      ),
    };
  },
});
const recordingChatGateway = (answer: string) => {
  const calls: ChatGatewayInput[] = [];
  return {
    calls,
    gateway: {
      answer: vi.fn(async (input: ChatGatewayInput) => {
        calls.push(input);
        return answer;
      }),
    },
  };
};

const agent = (): ConversationAgent => ({
  ...unpublishedAgentPublicIdentity(),
  voice: defaultAgentVoiceSettings(),
  id: "agent-1",
  workspaceId: "ws-1",
  name: "Support",
  createdAt: new Date(0),
  updatedAt: new Date(0),
  customInstruction: "Answer from the operator baseline.",
  suggestedQuestionsEnabled: true,
  assistantLinkUtmEnabled: true,
  citationDisplayEnabled: true,
  contactRequestsEnabled: true,
  webhookExportsEnabled: true,
  contactRequestDelivery: { recipientEmails: ["owner@example.com"], webhook: null },
  retrievalEnabled: true,
  sourceScope: { mode: "all" },
  skillSettings: {},
  logo: null,
  theme: {
    brand: "#000000",
    brandText: "#ffffff",
    surface: "#ffffff",
    text: "#000000",
  },
  branding: {
    hidePoweredBy: false,
    privacyPolicyUrl: null,
    privacyNotice: {},
  },
  greetingInstruction: "",
  assistantDefaultLocale: null,
  proactiveGreetingEnabled: false,
  mechanicsReplies: {},
  chatModelOverride: {
    provider: "openai",
    model: "gpt-5-mini",
  },
  surfaceSettings: {
    authenticatedChat: { enabled: true },
    anonymousChat: { enabled: false, token: null },
    websiteEmbed: websiteEmbedFixture({
      enabled: false,
      token: null,
      allowedOrigins: [],
      launcherLabel: "Chat",
      launcherPosition: "bottom-right",
      theme: {
        brand: "#000000",
        brandText: "#ffffff",
        surface: "#ffffff",
        text: "#000000",
      },
      copy: {},
      expertOverrides: {},
    }),
    extensions: {},
  },
  authoredDirectives: [],
});

const retrievalResult = (request: RetrievalPipelineRequest): RetrievalPipelineResult => {
  const now = new Date().toISOString();
  return {
    rewrittenQuery: request.query,
    contexts: [{
      chunkId: "chunk-1",
      documentId: "doc-1",
      title: "Refund Policy",
      content: "Refunds take five days.",
      promptPosition: 0,
      similarity: 0.8,
      fusedScore: 0.8,
      semanticScore: 0.76,
      lexicalScore: 0.9,
      lexicalRankScore: 0.3,
      metadata: { dateFrom: "2026-08-10", dateTo: "2026-08-10" },
    }],
    systemPrompt: `system:${request.responseBehavior?.customInstruction ?? ""}`,
    prompt: "prompt",
    citations: [],
    responseIdentity: request.responseIdentity ?? null,
    responseSettings: {
      citationDisplayEnabled: true,
      suggestedQuestionsEnabled: true,
      suggestedQuestionsCount: 3,
      customInstruction: request.responseBehavior?.customInstruction,
      responseLanguagePolicy: "match_user_question",
    },
    diagnostics: {
      execution: {
        surface: "assistant",
        path: "assistant_retrieval",
        retrievalInvoked: true,
      },
      rewriteStatus: "skipped",
      rerankStatus: "skipped",
      originalCandidateCount: 1,
      rewrittenCandidateCount: 1,
      lexicalCandidateCount: 0,
      normalizedCandidateCount: 1,
      finalContextCount: 1,
      retrievalSkipped: false,
      candidateFallbackApplied: false,
      fallbackApplied: false,
    },
    trace: {
      traceId: "retrieval-trace",
      startedAt: now,
      completedAt: now,
      totalDurationMs: 0,
      stages: [],
      links: [],
    },
  } as unknown as RetrievalPipelineResult;
};

const retrievalTurn = (capturedRequests: RetrievalPipelineRequest[]): RetrievalTurnPort => ({
  async interpret(request) {
    capturedRequests.push(request);
    return {
      request,
      traceStartedAtMs: Date.now(),
      context: { result: {} as never, startedAt: Date.now(), durationMs: 0 },
      interpretation: {
        startedAt: Date.now(),
        durationMs: 0,
      },
    };
  },
  async dispatch(input) {
    return retrievalResult(input.interpreted.request);
  },
});

const answerSkill = (): TurnSkill => ({
  definition: { name: "replay.answer", outcomeKinds: ["replay"] },
  selects: () => true,
  dispatch: (session) => ({
    kind: "replay",
    skillName: "replay.answer",
    outcome: { status: "completed", answer: `Answered with ${session.agent.customInstruction}` },
    stagedContext: session.stagedContext,
    steering: session.directiveSteering?.rules ?? [],
    trace: session.turnTrace,
  }),
  renderer: {
    supports: (outcome) => outcome.kind === "replay",
    render: async (outcome) => ({
      answer: outcome.outcome.answer ?? "",
      skillName: outcome.skillName,
      skillOutcome: outcome.outcome.status,
      skillStatus: outcome.outcome.status,
      citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Refund Policy" }],
      grounding: "grounded",
      groundingSummary: {
        protocolVersion: 2,
        parseStatus: "valid_v2",
        verdict: "grounded",
        claimCount: 1,
        sourcedClaimCount: 1,
        unsourcedClaimCount: 0,
        invalidSourceCount: 0,
        assertionMismatch: false,
      },
    }),
  },
});

/**
 * A `TurnSkill` stand-in that reports a fixed coverage verdict to the engine's
 * sink before rendering, mirroring what the real retrieval skill does from
 * inside its own answer generation (#1260). `answerSkill` above never touches
 * `ctx.coverageVerdict`, so a test that exercises coverage-gated wiring on a
 * replayed turn needs this instead.
 */
const coverageReportingAnswerSkill = (assessment: AnswerCoverageAssessment): TurnSkill => ({
  definition: { name: "replay.answer", outcomeKinds: ["replay"] },
  selects: () => true,
  dispatch: (session) => ({
    kind: "replay",
    skillName: "replay.answer",
    outcome: { status: "completed", answer: `Answered with ${session.agent.customInstruction}` },
    stagedContext: session.stagedContext,
    steering: session.directiveSteering?.rules ?? [],
    trace: session.turnTrace,
  }),
  renderer: {
    supports: (outcome) => outcome.kind === "replay",
    render: async (outcome, ctx) => {
      await ctx.coverageVerdict?.report({ assessment });
      return {
        answer: outcome.outcome.answer ?? "",
        skillName: outcome.skillName,
        skillOutcome: outcome.outcome.status,
        skillStatus: outcome.outcome.status,
      };
    },
  },
});

const stubTurnRouter = (route: "retrieval" | "direct" = "retrieval"): TurnRouter => ({
  async classify() {
    return { route, framing: { isIdentityQuestion: false } };
  },
});

describe("WorkbenchReplayRunner", () => {
  it("honours an already-aborted Test Chat signal before preparing a replay", async () => {
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter(),
    });
    const abort = new AbortController();
    const reason = new Error("disconnect timeout");
    abort.abort(reason);

    await expect(runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test",
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "what is my plan?",
      history: [],
      signal: abort.signal,
    })).rejects.toBe(reason);
  });

  it("injects trusted sample values into a safe-test turn without a live resolver", async () => {
    const skill = answerSkill();
    const dispatch = skill.dispatch;
    let seen: unknown;
    skill.dispatch = (session) => {
      seen = session.resolvedContext.snapshot.plan;
      return dispatch(session);
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]), auditService: createAuditService(), turnSkills: [skill],
      conversationEngine: new DefaultConversationEngine(), turnRouter: stubTurnRouter(),
    });

    await runner.run({
      workspaceId: "ws-1", executionMode: "safe_test", sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()), query: "what is my plan?", history: [],
      preResolvedHostVariables: [{ name: "plan", value: "gold", surfacing: "always", trust: "verified" }],
    });

    expect(seen).toBe("gold");
  });

  it("rejects candidate revision selection outside the trusted safe-test runner", async () => {
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter(),
    });

    await expect(runner.run({
      workspaceId: "ws-1",
      executionMode: "live",
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      candidateRevision: {
        id: "11111111-1111-4111-8111-111111111111",
        snapshot: { customInstruction: "candidate", directives: [], routines: [], contextVariableEnablements: [] },
        sourceDraftGeneration: 1,
        sourceBasePublishedRevisionId: null,
        createdAt: new Date(),
        publishedAt: null,
        publishedVersion: null,
      },
      query: "Hi",
      history: [],
    })).rejects.toThrow("workbench_candidate_revision_requires_safe_test");
  });

  it("runs a replay through the non-streaming engine and returns answer, citations, trace, and resolved config without repository writes", async () => {
    const capturedRequests: RetrievalPipelineRequest[] = [];
    const classify = vi.fn(async () => ({ route: "retrieval" as const, framing: { isIdentityQuestion: false } }));
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn(capturedRequests),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      // Replay must route through the same classifier as the live turn, not the
      // legacy selection strategy (Coach/preview fidelity).
      turnRouter: { classify },
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      agentConfigOverride: {
        customInstruction: "Replay override.",
      },
      query: "How long do refunds take?",
      history: [],
      usageAttribution: { surface: "eval", requestId: "run-123" },
    });

    expect(result.answer).toBe("Answered with Replay override.");
    expect(result.citations).toEqual([{ documentId: "doc-1", chunkId: "chunk-1", title: "Refund Policy" }]);
    expect(result.groundingSummary).toMatchObject({ verdict: "grounded", parseStatus: "valid_v2" });
    expect(result.turnTrace?.spine.stages.map((stage) => stage.kind)).toEqual([
      "message",
      "gather",
      "turn_interpretation",
      "retrieval_fanout",
      "directive_match",
      "skill_selection",
      "skill_dispatch",
      "compose",
    ]);
    expect(result.resolvedConfig).toMatchObject({
      composedInstructions: "system:Replay override.",
      modelProvider: "openai",
      modelId: "gpt-5-mini",
      retrievedChunks: [{
        chunkId: "chunk-1",
        documentId: "doc-1",
        title: "Refund Policy",
        rank: 0,
        similarity: 0.8,
        fusedScore: 0.8,
        semanticScore: 0.76,
        lexicalScore: 0.9,
        lexicalRankScore: 0.3,
        metadata: { dateFrom: "2026-08-10", dateTo: "2026-08-10" },
      }],
    });
    expect(capturedRequests[0]?.history).toEqual([]);
    expect(classify).toHaveBeenCalledWith(expect.objectContaining({
      usageContext: expect.objectContaining({ surface: "eval", requestId: "run-123" }),
    }));
  });

  // Replay and live must read the same "today", or a "what's on tomorrow?" case flips with the
  // time of day in any workspace west of UTC.
  it("reads today in the workspace's zone, as the live turn does", async () => {
    const capturedRequests: RetrievalPipelineRequest[] = [];
    const readWorkspaceTimeZone = vi.fn(async () => "America/Los_Angeles");
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn(capturedRequests),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter(),
      workspaceTimeZones: { readWorkspaceTimeZone },
    });

    await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "What's on tomorrow?",
      history: [],
    });

    expect(readWorkspaceTimeZone).toHaveBeenCalledWith("ws-1");
    expect(capturedRequests[0]?.referenceTimeZone).toEqual({ timeZone: "America/Los_Angeles", source: "workspace" });
  });

  // Test Chat sends the operator's browser zone, so a turn replayed from it reads the operator's
  // day, ahead of the workspace's zone. At 18:00 in Los Angeles it is already tomorrow in UTC.
  describe("with the zone of the person chatting", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-12T02:00:00.000Z"));
    });
    afterEach(() => vi.useRealTimers());

    const replayTurn = async (input: { visitorTimeZone?: string; workspaceTimeZone: string | null }) => {
      const capturedRequests: RetrievalPipelineRequest[] = [];
      const readWorkspaceTimeZone = vi.fn(async () => input.workspaceTimeZone);
      const runner = new WorkbenchReplayRunner({
        retrievalTurn: retrievalTurn(capturedRequests),
        auditService: createAuditService(),
        turnSkills: [answerSkill()],
        conversationEngine: new DefaultConversationEngine(),
        turnRouter: stubTurnRouter(),
        workspaceTimeZones: { readWorkspaceTimeZone },
      });
      await runner.run({
        workspaceId: "ws-1",
        executionMode: "safe_test" as const,
        sourceAgentId: "agent-1",
        baselineAgentConfig: projectInternalAgentConfig(agent()),
        query: "What's on tomorrow?",
        history: [],
        ...(input.visitorTimeZone ? { visitorTimeZone: input.visitorTimeZone } : {}),
      });
      return { referenceTimeZone: capturedRequests[0]?.referenceTimeZone, readWorkspaceTimeZone };
    };

    it("reads today in that zone ahead of the workspace's", async () => {
      const { referenceTimeZone, readWorkspaceTimeZone } = await replayTurn({ visitorTimeZone: "America/Los_Angeles", workspaceTimeZone: "Europe/Rome" });

      expect(referenceTimeZone).toEqual({ timeZone: "America/Los_Angeles", source: "visitor" });
      expect(formatIsoDate(new Date(), referenceTimeZone?.timeZone)).toBe("2026-11-11");
      expect(formatIsoDate(new Date())).toBe("2026-11-12");
      expect(readWorkspaceTimeZone).not.toHaveBeenCalled();
    });

    it("keeps the turn's input event when it also records the zone, as a tool call to a routine carries its input", async () => {
      const activate = vi.fn(async (_input: { turn: TurnContext }) => null);
      const runner = new WorkbenchReplayRunner({
        retrievalTurn: retrievalTurn([]),
        auditService: createAuditService(),
        turnSkills: [answerSkill()],
        conversationEngine: new DefaultConversationEngine(),
        turnRouter: stubTurnRouter("retrieval"),
        routineProvider: { describeStartable: async () => [], async forTurn() { return { activator: { activate }, runner: {} as never }; } },
        chatGateway: chatGatewayStub(),
        chatAnswerPresenter: presenterStub(),
      });

      await runner.run({
        workspaceId: "ws-1",
        executionMode: "safe_test" as const,
        sourceAgentId: "agent-1",
        baselineAgentConfig: projectInternalAgentConfig(agent()),
        query: 'start_return {"orderId":"A-1001"}',
        routineInvocation: { toolName: "start_return", input: { orderId: "A-1001" } },
        visitorTimeZone: "America/Los_Angeles",
        history: [],
      }).catch(() => undefined);

      const turn = activate.mock.calls[0][0].turn;
      expect(turn.referenceTimeZone).toEqual({ timeZone: "America/Los_Angeles", source: "visitor" });
      expect(turn.inputEvent.metadata).toEqual({
        method: "routine_invocation",
        routine: { toolName: "start_return", input: { orderId: "A-1001" } },
      });
    });

    it("reads the workspace's zone when the client sent none or an unknown one", async () => {
      expect((await replayTurn({ workspaceTimeZone: "America/Los_Angeles" })).referenceTimeZone)
        .toEqual({ timeZone: "America/Los_Angeles", source: "workspace" });
      expect((await replayTurn({ visitorTimeZone: "Not/AZone", workspaceTimeZone: "America/Los_Angeles" })).referenceTimeZone)
        .toEqual({ timeZone: "America/Los_Angeles", source: "workspace" });
    });

    it("reads UTC only when neither the client nor the workspace names a zone", async () => {
      expect((await replayTurn({ workspaceTimeZone: null })).referenceTimeZone).toEqual({ timeZone: "UTC", source: "default" });
    });
  });

  it("shares live turn interpretation, rewrite, response-language, and retrieval override assembly", async () => {
    const capturedRequests: RetrievalPipelineRequest[] = [];
    const rewriteProposal = {
      rewrittenQuery: "refund processing time",
      semanticQuery: "refund processing time",
      lexicalQuery: "refund processing time",
      responseLanguagePolicy: "match_user_question" as const,
      turnKind: "fresh_subject" as const,
      relatedEntities: [],
      unresolved: false,
      confidence: 0.9,
    };
    const classify = vi.fn(async () => ({
      route: "direct" as const,
      framing: { isIdentityQuestion: false },
    }));
    const interpretChatTurn = vi.fn(async (_input: ConversationTurnInterpreterInput) => ({
      route: "retrieval" as const,
      framing: { isIdentityQuestion: false },
      rewriteProposal,
    }));
    const detect = vi.fn(async (_input: ResponseLanguageDetectorInput) => ({
      responseLanguage: "Estonian",
    }));
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn(capturedRequests),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: { classify },
      turnInterpreter: { interpretChatTurn },
      responseLanguageDetector: { detect },
    });

    await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "Kui kaua tagasimakse aega võtab?",
      history: [],
      retrievalSettingsOverride: { vectorTopK: 9 },
      usageAttribution: { surface: "eval", requestId: "run-123" },
    });

    expect(classify).not.toHaveBeenCalled();
    expect(capturedRequests[0]).toMatchObject({
      query: "Kui kaua tagasimakse aega võtab?",
      responseLanguage: "Estonian",
      precomputedRewriteProposal: rewriteProposal,
      retrievalSettingsOverride: { vectorTopK: 9 },
      usageContext: expect.objectContaining({ surface: "eval", requestId: "run-123" }),
    });
    expect(interpretChatTurn).toHaveBeenCalledWith(expect.objectContaining({
      usageAttribution: { surface: "eval", requestId: "run-123" },
    }));
    expect(detect).toHaveBeenCalledWith(expect.objectContaining({
      usageContext: expect.objectContaining({ surface: "eval", requestId: "run-123" }),
    }));
  });

  it("threads the frozen conversation summary (#866) into the prepared session", async () => {
    const seen: { value?: string; called: boolean } = { called: false };
    const summarySkill: TurnSkill = {
      definition: { name: "replay.answer", outcomeKinds: ["replay"] },
      selects: () => true,
      dispatch: (session) => {
        seen.value = session.conversationSummary;
        seen.called = true;
        return {
          kind: "replay",
          skillName: "replay.answer",
          outcome: { status: "completed", answer: `summary:${session.conversationSummary ?? "none"}` },
          stagedContext: session.stagedContext,
          steering: session.directiveSteering?.rules ?? [],
          trace: session.turnTrace,
        };
      },
      renderer: {
        supports: (outcome) => outcome.kind === "replay",
        render: async (outcome) => ({
          answer: outcome.outcome.answer ?? "",
          skillName: outcome.skillName,
          skillOutcome: outcome.outcome.status,
          skillStatus: outcome.outcome.status,
        }),
      },
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [summarySkill],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter(),
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "How long do refunds take?",
      history: [],
      conversationSummary: "The buyer already returned the item last week.",
    });

    expect(seen.value).toBe("The buyer already returned the item last week.");
    expect(result.answer).toBe("summary:The buyer already returned the item last week.");
    expect(result.resolvedConfig.conversationSummary).toBe(
      "The buyer already returned the item last week.",
    );
  });

  it("passes the frozen conversation summary into replay turn interpretation", async () => {
    const interpretChatTurn = vi.fn(async () => ({
      route: "retrieval" as const,
      framing: { isIdentityQuestion: false },
      rewriteProposal: {
        rewrittenQuery: "refund timeline after returned item",
        semanticQuery: "refund timeline after returned item",
        lexicalQuery: "refund returned item timeline",
        responseLanguagePolicy: "match_user_question" as const,
        turnKind: "referential_followup" as const,
        relatedEntities: [],
        unresolved: false,
        confidence: 0.9,
      },
    }));
    const turnInterpreter: ChatConversationTurnInterpreter = { interpretChatTurn };
    const capturedRequests: RetrievalPipelineRequest[] = [];
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn(capturedRequests),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("direct"),
      turnInterpreter,
    });

    await runner.run({
      workspaceId: "ws-1",
      accountId: "acct-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "How long will it take?",
      history: [],
      conversationSummary: "The buyer already returned the item last week.",
    });

    expect(interpretChatTurn).toHaveBeenCalledWith(expect.objectContaining({
      accountId: "acct-1",
      conversationSummary: "The buyer already returned the item last week.",
      query: "How long will it take?",
    }));
    expect(capturedRequests[0]?.precomputedRewriteProposal).toMatchObject({
      semanticQuery: "refund timeline after returned item",
      lexicalQuery: "refund returned item timeline",
    });
  });

  it("leaves the prepared session summary absent when the replay input carries none", async () => {
    const seen: { value?: string; called: boolean } = { called: false };
    const summarySkill: TurnSkill = {
      definition: { name: "replay.answer", outcomeKinds: ["replay"] },
      selects: () => true,
      dispatch: (session) => {
        seen.value = session.conversationSummary;
        seen.called = true;
        return {
          kind: "replay",
          skillName: "replay.answer",
          outcome: { status: "completed", answer: "ok" },
          stagedContext: session.stagedContext,
          steering: session.directiveSteering?.rules ?? [],
          trace: session.turnTrace,
        };
      },
      renderer: {
        supports: (outcome) => outcome.kind === "replay",
        render: async (outcome) => ({
          answer: outcome.outcome.answer ?? "",
          skillName: outcome.skillName,
          skillOutcome: outcome.outcome.status,
          skillStatus: outcome.outcome.status,
        }),
      },
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [summarySkill],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter(),
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "How long do refunds take?",
      history: [],
    });

    expect(seen.called).toBe(true);
    expect(seen.value).toBeUndefined();
    expect(result.resolvedConfig.conversationSummary).toBeUndefined();
  });

  it("executes the fused turn-planning schedule when the same coordinator + gate are wired", async () => {
    const capturedRequests: RetrievalPipelineRequest[] = [];
    const longHistory = Array.from({ length: 12 }, (_, index): MessageRecord => ({
      id: `history-${index}`,
      conversationId: "conv-1",
      workspaceId: "ws-1",
      role: index % 2 === 0 ? "user" : "assistant",
      content: `history-message-${index}`,
      createdAt: new Date(index),
    }));
    const classify = vi.fn(async () => ({ route: "retrieval" as const, framing: { isIdentityQuestion: false } }));
    const planText = JSON.stringify({
      route: "retrieval",
      isIdentityQuestion: false,
      intentTopic: null,
      rewrite: {
        rewrittenQuery: "refund processing duration",
        semanticQuery: "refund processing duration",
        lexicalQuery: "refund processing",
        queryShape: "policy_answer",
        temporalQueryMode: "none",
        retrievalSubqueries: [],
        turnKind: "fresh_subject",
        proposedActiveSubject: "refund processing",
        relatedEntities: [],
        unresolved: false,
        confidence: 0.95,
      },
      responseLanguage: "English",
      routineRankings: [],
      directiveClassifications: [{ name: "refund-tone", matched: true, confidence: 0.9 }],
    });
    const plannerComplete = vi.fn(async (_request: { prompt: string; systemPrompt?: string }) => ({ text: planText }));
    const plannerCreate = vi.fn(async () => ({ complete: plannerComplete }));
    const throwingDirectiveGatewayFactory = {
      create: vi.fn(async () => {
        throw new Error("directive gateway must not be created on the fused fast path");
      }),
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn(capturedRequests),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: { classify },
      directiveSteering: createRouteScopedDirectiveSteering({
        capabilityPolicy: new DefaultAllowCapabilityPolicy(),
        registrations: [{
          directive: {
            name: "refund-tone",
            condition: { kind: "contextual", description: "when the customer asks about refunds" },
            action: "Use refund support tone.",
          },
        }],
        directiveMatchGatewayFactory: throwingDirectiveGatewayFactory,
      }),
      turnPlanCoordinator: new TurnPlanCoordinator(new TurnPlanService({ create: plannerCreate })),
      turnPlanInterpretationContextSettings: {
        retrievalDefaultsProvider: { getDefaults: () => ({} as never) },
        skillSettingsResolver: {
          resolve: () => ({
            semanticRewriteInstructions: "Replay semantic guidance.",
            lexicalRewriteInstructions: "Replay lexical guidance.",
          } as never),
        },
      },
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "How long do refunds take?",
      history: longHistory,
      conversationSummary: "The buyer already returned the item last week.",
    });

    expect(result.answer).toBeTruthy();
    // The planner ran once; the staged router and directive gateway never did —
    // the identical fast-path schedule as live chat.
    expect(plannerComplete).toHaveBeenCalledTimes(1);
    // The replayed agent's chat model override reaches the planner exactly as in live chat.
    expect(plannerCreate).toHaveBeenCalledWith(expect.objectContaining({
      workspaceContext: { workspaceId: "ws-1", capabilityOverride: { provider: "openai", model: "gpt-5-mini" } },
    }));
    // Standing rules and agent guidance travel as the system prompt; conversation data as the request.
    const plannerRequest = plannerComplete.mock.calls[0]?.[0];
    expect(plannerRequest?.systemPrompt).toContain("Replay semantic guidance.");
    expect(plannerRequest?.systemPrompt).toContain("Replay lexical guidance.");
    expect(plannerRequest?.prompt).toContain("The buyer already returned the item last week.");
    expect(plannerRequest?.prompt).not.toContain("USER: history-message-0 [");
    expect(plannerRequest?.prompt).not.toContain("ASSISTANT: history-message-1 [");
    expect(plannerRequest?.prompt).toContain("history-message-11");
    expect(classify).not.toHaveBeenCalled();
    expect(throwingDirectiveGatewayFactory.create).not.toHaveBeenCalled();
    expect(capturedRequests[0]?.precomputedRewriteProposal?.rewrittenQuery).toBe("refund processing duration");
    expect(capturedRequests[0]?.responseLanguage).toBe("English");
    // The trace keeps the unchanged schedule shape.
    expect(result.turnTrace?.spine.stages.map((stage) => stage.kind)).toContain("turn_interpretation");
  });

  it("bypasses the planner on a replay seeded with a pending clarification, as live chat does", async () => {
    const plannerComplete = vi.fn(async () => ({ text: "{}" }));
    const classify = vi.fn(async () => ({ route: "retrieval" as const, framing: { isIdentityQuestion: false } }));
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: { classify },
      turnPlanCoordinator: new TurnPlanCoordinator(new TurnPlanService({ create: async () => ({ complete: plannerComplete }) })),
    });

    await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "ok",
      history: [],
      pendingClarificationStartState: {
        source: "retrieval_sense",
        candidates: [
          { id: "pro", label: "Pro plan", confidence: 0.5, payload: {} },
          { id: "team", label: "Team plan", confidence: 0.5, payload: {} },
        ],
        status: "pending",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    });

    expect(plannerComplete).not.toHaveBeenCalled();
    expect(classify).toHaveBeenCalledTimes(1);
  });

  it("restores staged response-language detection when the planner output is malformed", async () => {
    const classify = vi.fn(async () => ({ route: "retrieval" as const, framing: { isIdentityQuestion: false } }));
    const detect = vi.fn(async () => ({ responseLanguage: "Spanish" }));
    const plannerComplete = vi.fn(async () => ({ text: "<<<not-json>>>" }));
    const capturedRequests: RetrievalPipelineRequest[] = [];
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn(capturedRequests),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: { classify },
      responseLanguageDetector: { detect },
      turnPlanCoordinator: new TurnPlanCoordinator(
        new TurnPlanService({ create: async () => ({ complete: plannerComplete }) }),
      ),
    });

    await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "¿Cuánto tardan los reembolsos?",
      history: [],
    });

    expect(plannerComplete).toHaveBeenCalledTimes(1);
    expect(classify).toHaveBeenCalledTimes(1);
    expect(detect).toHaveBeenCalledTimes(1);
    expect(capturedRequests[0]?.responseLanguage).toBe("Spanish");
  });

  it("excludes a disabled authored directive from the replay turn plan's directive candidates (#1111)", async () => {
    const planText = JSON.stringify({
      route: "direct",
      isIdentityQuestion: false,
      intentTopic: null,
      rewrite: null,
      responseLanguage: "English",
      routineRankings: [],
      directiveClassifications: [{ name: "live-tone", matched: false, confidence: 0.2 }],
    });
    const plannerComplete = vi.fn(async (_request: { prompt: string; systemPrompt?: string }) => ({ text: planText }));
    const boundAgent: ConversationAgent = {
      ...agent(),
      authoredDirectives: [
        {
          id: "directive-live",
          agentId: "agent-1",
          name: "live-tone",
          condition: { kind: "contextual", description: "when the visitor asks about tone" },
          action: "Use the live agent tone.",
          priority: null,
          binding: null,
          lifecycle: null,
          requiredCapabilities: [],
          dependsOn: [],
          excludes: [],
          routes: [],
          surfaces: [],
          tags: [],
          description: null,
          enabled: true,
          metadata: {},
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
        {
          id: "directive-disabled",
          agentId: "agent-1",
          name: "disabled-tone",
          condition: { kind: "contextual", description: "when the visitor asks about tone" },
          action: "Use the disabled agent tone.",
          priority: null,
          binding: null,
          lifecycle: null,
          requiredCapabilities: [],
          dependsOn: [],
          excludes: [],
          routes: [],
          surfaces: [],
          tags: [],
          description: null,
          enabled: false,
          metadata: {},
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      ],
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("direct"),
      directiveSteering: createRouteScopedDirectiveSteering({
        capabilityPolicy: new DefaultAllowCapabilityPolicy(),
        registrations: [],
      }),
      turnPlanCoordinator: new TurnPlanCoordinator(
        new TurnPlanService({ create: async () => ({ complete: plannerComplete }) }),
      ),
    });

    await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(boundAgent),
      query: "what's your tone?",
      history: [],
    });

    expect(plannerComplete).toHaveBeenCalledTimes(1);
    const prompt = plannerComplete.mock.calls[0]?.[0].systemPrompt;
    expect(prompt).toContain('"name": "live-tone"');
    expect(prompt).not.toContain("disabled-tone");
  });

  it("hydrates directive-bound agent skills so replay selects like live chat", async () => {
    const boundSkill: TurnSkill = {
      definition: { name: "order_lookup", outcomeKinds: ["agent_skill"] },
      selects: () => false,
      dispatch: (session) => ({
        kind: "agent_skill",
        skillName: "order_lookup",
        outcome: { status: "completed", answer: "Order 123 is in transit." },
        stagedContext: session.stagedContext,
        steering: session.directiveSteering?.rules ?? [],
        trace: session.turnTrace,
      }),
      renderer: {
        supports: (outcome) => outcome.kind === "agent_skill",
        render: async (outcome) => ({
          answer: outcome.outcome.answer ?? "",
          skillName: outcome.skillName,
          skillOutcome: outcome.outcome.status,
          skillStatus: outcome.outcome.status,
        }),
      },
    };
    const forSession = vi.fn(async () => ({
      turnSkills: [boundSkill],
      agenticRetrievalToolFactories: () => [],
      skillStates: new Map([["order_lookup", { enabled: true, turnCapable: true, stagingCapable: false }]]),
    }));
    const provider: AgentSkillTurnSkillProvider = { forSession };
    const boundAgent: ConversationAgent = {
      ...agent(),
      authoredDirectives: [{
        id: "directive-1",
        agentId: "agent-1",
        name: "order-status",
        condition: { kind: "always" },
        action: "Look up the order.",
        priority: null,
        binding: { kind: "skill", skillName: "order_lookup" },
        lifecycle: null,
        requiredCapabilities: [],
        dependsOn: [],
        excludes: [],
        routes: [],
        surfaces: [],
        tags: [],
        description: null,
        enabled: true,
        metadata: {},
        createdAt: new Date(0),
        updatedAt: new Date(0),
      }],
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter(),
      directiveSteering: createRouteScopedDirectiveSteering({
        capabilityPolicy: new DefaultAllowCapabilityPolicy(),
        registrations: [],
      }),
      agentSkillTurnSkillProvider: provider,
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(boundAgent),
      query: "Where is order 123?",
      history: [],
    });

    expect(result.answer).toBe("Order 123 is in transit.");
    expect(forSession).toHaveBeenCalledOnce();
    const selection = result.turnTrace?.spine.stages.find((stage) => stage.kind === "skill_selection");
    expect(selection?.outputs ?? {}).toMatchObject({ reason: "directive:order-status" });
  });

  it("suppresses once_per_conversation directives that fired in replay history", async () => {
    const boundSkill: TurnSkill = {
      definition: { name: "order_lookup", outcomeKinds: ["agent_skill"] },
      selects: () => false,
      dispatch: (session) => ({
        kind: "agent_skill",
        skillName: "order_lookup",
        outcome: { status: "completed", answer: "Order 123 is in transit." },
        stagedContext: session.stagedContext,
        steering: session.directiveSteering?.rules ?? [],
        trace: session.turnTrace,
      }),
      renderer: {
        supports: (outcome) => outcome.kind === "agent_skill",
        render: async (outcome) => ({
          answer: outcome.outcome.answer ?? "",
          skillName: outcome.skillName,
          skillOutcome: outcome.outcome.status,
          skillStatus: outcome.outcome.status,
        }),
      },
    };
    const provider: AgentSkillTurnSkillProvider = {
      forSession: vi.fn(async () => ({
        turnSkills: [boundSkill],
        agenticRetrievalToolFactories: () => [],
        skillStates: new Map([["order_lookup", { enabled: true, turnCapable: true, stagingCapable: false }]]),
      })),
    };
    const boundAgent: ConversationAgent = {
      ...agent(),
      authoredDirectives: [{
        id: "directive-1",
        agentId: "agent-1",
        name: "order-status",
        condition: { kind: "always" },
        action: "Look up the order.",
        priority: null,
        binding: { kind: "skill", skillName: "order_lookup" },
        lifecycle: { kind: "once_per_conversation" },
        requiredCapabilities: [],
        dependsOn: [],
        excludes: [],
        routes: [],
        surfaces: [],
        tags: [],
        description: null,
        enabled: true,
        metadata: {},
        createdAt: new Date(0),
        updatedAt: new Date(0),
      }],
    };
    const history: MessageRecord[] = [
      {
        id: "history-user",
        conversationId: "conv-1",
        workspaceId: "ws-1",
        role: "user",
        content: "Where is order 123?",
        createdAt: new Date(0),
      },
      {
        id: "history-assistant",
        conversationId: "conv-1",
        workspaceId: "ws-1",
        role: "assistant",
        content: "Order lookup happened.",
        metadata: { directiveFirings: ["order-status"] },
        createdAt: new Date(0),
      },
    ];
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("direct"),
      directiveSteering: createRouteScopedDirectiveSteering({
        capabilityPolicy: new DefaultAllowCapabilityPolicy(),
        registrations: [],
      }),
      agentSkillTurnSkillProvider: provider,
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(boundAgent),
      query: "Where is order 123 now?",
      history,
    });

    expect(result.answer).toBe("Answered with Answer from the operator baseline.");
    const selection = result.turnTrace?.spine.stages.find((stage) => stage.kind === "skill_selection");
    expect(selection?.outputs?.reason).not.toBe("directive:order-status");

    const continued = await runner.run({
      workspaceId: "ws-1", executionMode: "safe_test", sourceAgentId: "agent-1", conversationId: "private-directive-side",
      baselineAgentConfig: projectInternalAgentConfig(boundAgent), query: "And now?", history: [],
      directiveStateStartState: result.continuation!.directiveState,
    });
    const continuedSelection = continued.turnTrace?.spine.stages.find((stage) => stage.kind === "skill_selection");
    expect(continuedSelection?.outputs?.reason).not.toBe("directive:order-status");
  });

  it("stages directive-bound retrieval skills before replay grounding runs", async () => {
    const stagedFactory = vi.fn(() => []);
    const capturedRequests: RetrievalPipelineRequest[] = [];
    const forSession = vi.fn(async () => ({
      turnSkills: [],
      agenticRetrievalToolFactories: vi.fn(() => [stagedFactory]),
      skillStates: new Map([["grounded_search", { enabled: true, turnCapable: false, stagingCapable: true }]]),
    }));
    const provider: AgentSkillTurnSkillProvider = { forSession };
    const boundAgent: ConversationAgent = {
      ...agent(),
      authoredDirectives: [{
        id: "directive-1",
        agentId: "agent-1",
        name: "refund-lookup",
        condition: { kind: "always" },
        action: "Use the refund lookup skill.",
        priority: null,
        binding: { kind: "skill", skillName: "grounded_search" },
        lifecycle: null,
        requiredCapabilities: [],
        dependsOn: [],
        excludes: [],
        routes: [],
        surfaces: [],
        tags: [],
        description: null,
        enabled: true,
        metadata: {},
        createdAt: new Date(0),
        updatedAt: new Date(0),
      }],
    };

    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn(capturedRequests),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter(),
      directiveSteering: createRouteScopedDirectiveSteering({
        capabilityPolicy: new DefaultAllowCapabilityPolicy(),
        registrations: [],
      }),
      agentSkillTurnSkillProvider: provider,
    });

    await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(boundAgent),
      query: "How long do refunds take?",
      history: [],
    });

    expect(forSession).toHaveBeenCalledOnce();
    expect(capturedRequests[0]?.agenticToolFactories).toEqual([stagedFactory]);
  });

  it("does not wire routines or enqueue actions for contact-like replay queries", async () => {
    const engine = new DefaultConversationEngine();
    const attemptRoutine = vi.spyOn(engine, "attemptRoutine");
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: engine,
      turnRouter: stubTurnRouter("retrieval"),
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "Please contact me at alex@example.com",
      history: [],
    });

    expect(result.answer).toContain("Answer from the operator baseline.");
    expect(attemptRoutine).toHaveBeenCalledOnce();
    expect(attemptRoutine.mock.calls[0]?.[0].routineStore).toBeUndefined();
    expect(attemptRoutine.mock.calls[0]?.[0].routineRunner).toBeUndefined();
    expect(attemptRoutine.mock.calls[0]?.[0].routineActivator).toBeUndefined();
    expect(result.turnTrace?.spine.stages.map((stage) => stage.kind)).not.toContain("routine_activate");
    expect(result.turnTrace?.spine.stages.map((stage) => stage.kind)).not.toContain("routine_resume");
  });

  it("returns the routine's reply and skips grounding when a routine claims the turn", async () => {
    const processTurn = vi.fn(async (): Promise<ProcessTurnResult> => {
      throw new Error("grounding must not run when a routine claims the turn");
    });
    const fakeEngine = {
      async attemptRoutine(): Promise<ProcessTurnResult | null> {
        return {
          response: { answer: "It seems you'd like follow-up — what's your email?" },
          trace: emptyTrace(),
          decision: { reason: "routine_activated:ask_email_on_interest" },
          actions: [],
        } as unknown as ProcessTurnResult;
      },
      processTurn,
    } as unknown as ConversationEngine;

    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: fakeEngine,
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: routineProviderStub(),
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "How does yearly billing save?",
      history: [],
    });

    expect(result.answer).toBe("It seems you'd like follow-up — what's your email?");
    expect(processTurn).not.toHaveBeenCalled();
  });

  it("provides an ephemeral clarification store and returns a routine clarification answer", async () => {
    const pending = {
      sessionId: "replaced-by-test",
      source: "routine_activation",
      candidates: [{
        id: "candidate-1",
        label: "Billing help",
        confidence: 0.5,
        payload: {},
      }],
      status: "pending" as const,
      expiresAt: new Date(Date.now() + 60_000),
    };
    const fakeEngine = {
      async attemptRoutine(input: AttemptRoutineInput): Promise<ProcessTurnResult | null> {
        expect(input.clarificationStore).toBeDefined();
        await input.clarificationStore!.save({ ...pending, sessionId: input.sessionId });
        expect(await input.clarificationStore!.loadPending({ sessionId: input.sessionId })).toBeNull();
        return {
          response: { answer: "Do you mean billing help or account help?" },
          trace: emptyTrace(),
          decision: { reason: "routine_clarification" },
          actions: [],
        } as unknown as ProcessTurnResult;
      },
      async processTurn(): Promise<ProcessTurnResult> {
        throw new Error("grounding must not run when clarification claims the turn");
      },
    } as unknown as ConversationEngine;

    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: fakeEngine,
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: routineProviderStub(),
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
      clarifier: {
        async phraseQuestion() {
          return "Do you mean billing help or account help?";
        },
        async mapReply() {
          return { kind: "unrelated" } as const;
        },
      },
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "I need help",
      history: [],
    });

    expect(result.answer).toBe("Do you mean billing help or account help?");
  });

  it("surfaces routine-declared actions, decisions, and handoff without dispatching them", async () => {
    const fakeEngine = {
      async attemptRoutine(input: AttemptRoutineInput): Promise<ProcessTurnResult | null> {
        await input.routineStore!.save({
          sessionId: input.sessionId,
          routineId: "contact",
          path: ["handoff", "approval"],
          variables: {},
          status: "suspended",
        });
        return {
          response: { answer: "A teammate will follow up." },
          trace: emptyTrace(),
          decision: { reason: "routine_completed" },
          actions: [{ type: "contact.send", payload: { email: "buyer@example.com" } }],
          handoff: { routineId: "contact", stepId: "handoff", terminalKind: "handoff" },
          hostEffects: {
            awaitingDecision: {
              stepId: "approval",
              captureKey: "approval_decision",
              options: [{ id: "approve", label: "Approve" }],
            },
          },
        } as unknown as ProcessTurnResult;
      },
      async processTurn(): Promise<ProcessTurnResult> {
        throw new Error("grounding must not run when a routine claims the turn");
      },
    } as unknown as ConversationEngine;

    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: fakeEngine,
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: routineProviderStub(),
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "Please contact me",
      history: [],
    });

    expect(result.actions).toEqual(expect.arrayContaining([
      { type: "contact.send", payload: { email: "buyer@example.com" } },
      expect.objectContaining({ type: "approval.request" }),
    ]));
    expect(result.pendingDecisionTransition).toMatchObject({
      routineId: "contact",
      stepId: "approval",
      options: [{ id: "approve", label: "Approve" }],
    });
    expect(result.handoff).toEqual({ routineId: "contact", stepId: "handoff", terminalKind: "handoff" });
  });

  const slotValuesFakeEngine = (): ConversationEngine => ({
    async attemptRoutine(input: AttemptRoutineInput): Promise<ProcessTurnResult | null> {
      await input.routineStore!.save({
        sessionId: input.sessionId,
        routineId: "contact",
        path: ["done"],
        variables: {},
        status: "completed",
      });
      return {
        response: { answer: "All set." },
        trace: emptyTrace(),
        decision: { reason: "routine_completed" },
      } as unknown as ProcessTurnResult;
    },
    async processTurn(): Promise<ProcessTurnResult> {
      throw new Error("grounding must not run when a routine claims the turn");
    },
  } as unknown as ConversationEngine);

  it("requests routine slot values from the provider only when the caller (Test Chat) opts in", async () => {
    const forTurn = vi.fn(async () => ({ activator: {} as never, runner: {} as never }));
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: slotValuesFakeEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: { describeStartable: async () => [], forTurn },
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });

    await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "Please help me",
      history: [],
      includeSlotValues: true,
    });

    expect(forTurn).toHaveBeenCalledWith(expect.objectContaining({ includeSlotValues: true }));
  });

  it("never requests routine slot values when the caller does not opt in — the eval replay default", async () => {
    const forTurn = vi.fn(async () => ({ activator: {} as never, runner: {} as never }));
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: slotValuesFakeEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: { describeStartable: async () => [], forTurn },
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });

    // No `includeSlotValues` on the input — the shape every eval replay call uses today.
    await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "Please help me",
      history: [],
    });

    expect(forTurn).toHaveBeenCalledWith(expect.objectContaining({ includeSlotValues: false }));
  });

  it.each([
    ["with the operator notice it reports", true],
    ["for a hand-off reported without an operator notice", false],
  ])("carries a hand-off preview matching the real notification builder, without dispatching it (%s)", async (_label, reportsNotice) => {
    const fakeEngine = {
      async attemptRoutine(input: AttemptRoutineInput): Promise<ProcessTurnResult | null> {
        await input.routineStore!.save({
          sessionId: input.sessionId,
          routineId: "contact",
          path: ["handoff"],
          variables: {},
          status: "active",
        });
        return {
          response: { answer: "A teammate will follow up." },
          trace: emptyTrace(),
          decision: { reason: "routine_completed" },
          handoff: {
            routineId: "contact",
            stepId: "handoff",
            terminalKind: "handoff",
            collected: { program: "A stay at Valmora", guests: 2 },
          },
          ...(reportsNotice
            ? {
                operatorNotice: {
                  routineId: "contact",
                  stepId: "handoff",
                  terminalKind: "handoff",
                  collected: { program: "A stay at Valmora", guests: 2 },
                },
              }
            : {}),
        } as unknown as ProcessTurnResult;
      },
      async processTurn(): Promise<ProcessTurnResult> {
        throw new Error("grounding must not run when a routine claims the turn");
      },
    } as unknown as ConversationEngine;

    const describeRoutineName = vi.fn(() => "Book accommodation");
    const reporter: ChatRoutineTurnReporter = {
      sensitiveSlotKeysHeld: () => [],
      sensitiveSlotKeysAwaited: () => [],
      describe: () => null,
      describeDeclined: () => null,
      describeInvocation: () => null,
      describeRoutineName,
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: fakeEngine,
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: {
        describeStartable: async () => [],
        async forTurn() {
          return { activator: {} as never, runner: {} as never, reporter };
        },
      },
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "Please book Valmora for me",
      history: [],
      includeSlotValues: true,
    });

    expect(result.handoff).toEqual({
      routineId: "contact",
      stepId: "handoff",
      terminalKind: "handoff",
      collected: { program: "A stay at Valmora", guests: 2 },
    });
    // No actual delivery happens for a replayed turn — only the preview the trace carries.
    expect(result.actions ?? []).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "handoff.notify" }),
    ]));
    expect(describeRoutineName).toHaveBeenCalledWith("contact");
    expect(result.turnTrace?.handoffPreview).toMatchObject({
      kind: "handoff",
      subject: "Book accommodation: needs a human",
      lines: expect.arrayContaining([
        "A conversation needs a human operator.",
      ]),
    });
    expect(JSON.stringify(result.turnTrace?.handoffPreview)).toContain("A stay at Valmora");
  });

  const completionNoticeReplay = (notice: { collected?: Record<string, unknown>; replyToSlot?: string } = {}) => {
    const fakeEngine = {
      async attemptRoutine(input: AttemptRoutineInput): Promise<ProcessTurnResult | null> {
        await input.routineStore!.save({
          sessionId: input.sessionId,
          routineId: "booking",
          path: ["done"],
          variables: {},
          status: "completed",
        });
        return {
          response: { answer: "Your request is in. Is there anything else I can help you with?" },
          trace: emptyTrace(),
          decision: { reason: "routine_completed" },
          operatorNotice: {
            routineId: "booking",
            stepId: "done",
            terminalKind: "complete",
            collected: notice.collected ?? { name: "Ada Lovelace", guests: 2 },
            subject: "New booking: {{slot.name}}",
            intro: "Confirm {{slot.guests}} guests with {{slot.name}}.",
            ...(notice.replyToSlot ? { replyToSlot: notice.replyToSlot } : {}),
          },
        } as unknown as ProcessTurnResult;
      },
      async processTurn(): Promise<ProcessTurnResult> {
        throw new Error("grounding must not run when a routine claims the turn");
      },
    } as unknown as ConversationEngine;
    const reporter: ChatRoutineTurnReporter = {
      sensitiveSlotKeysHeld: () => [],
      sensitiveSlotKeysAwaited: () => [],
      describe: () => null,
      describeDeclined: () => null,
      describeInvocation: () => null,
      describeRoutineName: () => "Book accommodation",
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: fakeEngine,
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: {
        describeStartable: async () => [],
        async forTurn() {
          return { activator: {} as never, runner: {} as never, reporter };
        },
      },
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });
    return (options: { includeSlotValues?: boolean } = {}) => runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "Please book Valmora for me",
      history: [],
      ...options,
    });
  };

  it("previews a completion notice with its authored subject and intro in Test Chat, and hands nothing off", async () => {
    const result = await completionNoticeReplay()({ includeSlotValues: true });

    expect(result.handoff).toBeUndefined();
    expect(result.actions ?? []).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "completion.notify" }),
    ]));
    expect(result.turnTrace?.handoffPreview).toMatchObject({
      kind: "completion",
      subject: "New booking: Ada Lovelace",
      lines: expect.arrayContaining([
        "A visitor completed a request in chat.",
        "Confirm 2 guests with Ada Lovelace.",
        "  Name: Ada Lovelace",
      ]),
    });
  });

  it("previews the address replies to the notice would go to, from the field the ending names", async () => {
    const result = await completionNoticeReplay({
      collected: { name: "Ada Lovelace", guests: 2, buyer_email: "ada@example.com", recipient_email: "grace@example.com" },
      replyToSlot: "recipient_email",
    })({ includeSlotValues: true });

    expect(result.turnTrace?.handoffPreview?.replyTo).toBe("grace@example.com");
  });

  it("previews no reply-to when the ending names no field", async () => {
    const result = await completionNoticeReplay({ collected: { name: "Ada Lovelace", buyer_email: "ada@example.com" } })({ includeSlotValues: true });

    expect(result.turnTrace?.handoffPreview).toBeDefined();
    expect(result.turnTrace?.handoffPreview).not.toHaveProperty("replyTo");
  });

  // Eval replay never opts into slot values: it persists the trace to append-only eval evidence
  // that a source conversation's erasure cannot reach.
  it("keeps a routine's collected values out of an eval replay's trace", async () => {
    const result = await completionNoticeReplay()();

    expect(result.turnTrace).toBeDefined();
    expect(result.turnTrace?.handoffPreview).toBeUndefined();
    expect(JSON.stringify(result.turnTrace)).not.toContain("Ada Lovelace");
  });

  it("wires the coverage routine port into a replayed turn's reported coverage verdict", async () => {
    const coverageActivator = {
      evaluateCandidates: vi.fn(() => []),
      activate: vi.fn(async () => null),
    };
    const routineProvider: ChatRoutineProvider = {
      describeStartable: async () => [],
      async forTurn() {
        return { activator: { activate: async () => null }, runner: {} as never, coverageActivator };
      },
    };
    const gateway = { answer: vi.fn(async () => "unused") };

    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      // The answer envelope's own head carries the verdict now (#1260): this
      // skill reports it directly, the same way the real retrieval skill
      // reports what it parsed from its own answer generation.
      turnSkills: [coverageReportingAnswerSkill({
        availability: "assessed",
        coverage: "unanswered",
        reason: "insufficient_evidence",
        unresolvedRequest: "Refund timing",
        schemaVersion: 1,
        producer: "answer_head",
      })],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider,
      chatGateway: gateway,
      chatAnswerPresenter: presenterStub(),
      // Replay is ephemeral: no repository, so coverage-gated directives and
      // routines still fire from the reported verdict, but nothing persists.
      coverageHeadRecorder: new AnswerCoverageHeadRecorder(),
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "How long do refunds take?",
      history: [],
    });

    expect(result.turnTrace?.spine.stages.find((stage) => stage.kind === "answer_coverage_head"))
      .toMatchObject({ status: "applied", outputs: { availability: "assessed" } });
    expect(coverageActivator.evaluateCandidates).toHaveBeenCalledWith(expect.objectContaining({
      turn: expect.objectContaining({
        metadata: expect.objectContaining({
          answerCoverage: expect.objectContaining({ coverage: "unanswered", reason: "insufficient_evidence" }),
        }),
      }),
    }));
  });

  it("threads a requested skillEffects override through session preparation into the routine turn provider", async () => {
    let seenSkillEffects: string | undefined;
    const routineProvider: ChatRoutineProvider = {
      describeStartable: async () => [],
      async forTurn(input) {
        seenSkillEffects = input.skillEffects;
        return { activator: { activate: async () => null }, runner: {} as never };
      },
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider,
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });

    await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      skillEffects: "allowed",
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "How long do refunds take?",
      history: [],
    });

    expect(seenSkillEffects).toBe("allowed");
  });

  it("threads the requesting account into the routine turn provider so account-scoped skills can resolve it", async () => {
    let seenAccountId: string | undefined;
    const routineProvider: ChatRoutineProvider = {
      describeStartable: async () => [],
      async forTurn(input) {
        seenAccountId = input.accountId;
        return { activator: { activate: async () => null }, runner: {} as never };
      },
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider,
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });

    await runner.run({
      workspaceId: "ws-1",
      accountId: "account-7",
      executionMode: "safe_test" as const,
      skillEffects: "allowed",
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "How long do refunds take?",
      history: [],
    });

    expect(seenAccountId).toBe("account-7");
  });

  it("seeds the in-memory routine store so the engine resumes mid-routine", async () => {
    let seen: AttemptRoutineInput | null = null;
    const fakeEngine = {
      async attemptRoutine(input: AttemptRoutineInput): Promise<ProcessTurnResult | null> {
        seen = input;
        const active = await input.routineStore!.loadActive({ sessionId: input.sessionId });
        return {
          response: { answer: `resumed:${active?.routineId}:${JSON.stringify(active?.variables ?? {})}` },
          trace: emptyTrace(),
          decision: { reason: "routine_resumed" },
          actions: [],
        } as unknown as ProcessTurnResult;
      },
      async processTurn(): Promise<ProcessTurnResult> {
        throw new Error("grounding must not run on resume");
      },
    } as unknown as ConversationEngine;

    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: fakeEngine,
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: routineProviderStub(),
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "Here's my email",
      history: [],
      routineStartState: {
        routineId: "ask_email_on_interest",
        path: ["step_1_ask"],
        variables: { customer_email: "buyer@example.com" },
        status: "active",
      },
    });

    expect(result.answer).toBe('resumed:ask_email_on_interest:{"customer_email":"buyer@example.com"}');
    // The store is keyed by the ephemeral conversation id the runner injects.
    expect(seen!.sessionId).toBeTruthy();
  });

  // #1354: an active routine bypasses fused planning, so Test Chat takes the turn's
  // language from the staged detector — the same schedule live chat runs.
  it("renders an English handoff ending in the language Test Chat detected for the visitor", async () => {
    const { calls, gateway } = recordingChatGateway("La reception confermerà disponibilità e prezzo via email.");
    const detect = vi.fn(async (_input: ResponseLanguageDetectorInput) => ({ responseLanguage: "Italian" }));
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      responseLanguageDetector: { detect },
      routineProvider: handoffRoutineProvider(),
      chatGateway: gateway,
      chatAnswerPresenter: presenterStub(),
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: ITALIAN_CORRECTION,
      history: [],
      routineStartState: { routineId: "book_accommodation", path: ["recap"], variables: {}, status: "active" },
    });

    expect(detect).toHaveBeenCalledWith(expect.objectContaining({ query: ITALIAN_CORRECTION }));
    expect(calls).toHaveLength(1);
    expect(calls[0].systemPrompt)
      .toContain(`Write one short message in Italian that preserves this meaning, except where the facts after it contradict it:\n${ENGLISH_HANDOFF_ENDING}`);
    expect(result.answer).toBe("La reception confermerà disponibilità e prezzo via email.");
    expect(result.handoff).toEqual(expect.objectContaining({ routineId: "book_accommodation", stepId: "handoff" }));
  });

  it("logs a failed Test Chat language detection and renders the handoff from the visitor's message", async () => {
    const { calls, gateway } = recordingChatGateway("La reception confermerà disponibilità e prezzo via email.");
    const logger = { warn: vi.fn(), info: vi.fn() };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      responseLanguageDetector: {
        detect: vi.fn(async () => {
          throw new Error("rate limited");
        }),
      },
      routineProvider: handoffRoutineProvider(),
      chatGateway: gateway,
      chatAnswerPresenter: presenterStub(),
      logger,
    });

    await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: ITALIAN_CORRECTION,
      history: [],
      routineStartState: { routineId: "book_accommodation", path: ["recap"], variables: {}, status: "active" },
    });

    expect(calls[0].systemPrompt).toContain("Write one short message in the user's language");
    expect(calls[0].prompt).toContain(`Latest user message for language detection only:\n${ITALIAN_CORRECTION}`);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        reasonCode: "response_language_unresolved",
        unresolvedReason: "detector_failed",
        errorType: "Error",
      }),
      expect.any(String),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("aspetta");
  });

  it("exports an advanced routine continuation and imports it into the next private turn", async () => {
    const seenSessionIds: string[] = [];
    const fakeEngine = {
      async attemptRoutine(input: AttemptRoutineInput): Promise<ProcessTurnResult | null> {
        seenSessionIds.push(input.sessionId);
        const active = await input.routineStore!.loadActive({ sessionId: input.sessionId });
        if (!active) {
          await input.routineStore!.save({
            sessionId: input.sessionId,
            routineId: "checkout",
            path: ["collect_address"],
            variables: { cart: "gold" },
            status: "active",
          });
          return { response: { answer: "ask-address" }, trace: emptyTrace(), decision: { reason: "started" }, actions: [] } as unknown as ProcessTurnResult;
        }
        return { response: { answer: `resumed:${active.path.at(-1)}` }, trace: emptyTrace(), decision: { reason: "resumed" }, actions: [] } as unknown as ProcessTurnResult;
      },
      async processTurn(): Promise<ProcessTurnResult> { throw new Error("routine must claim both turns"); },
    } as unknown as ConversationEngine;
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]), auditService: createAuditService(), turnSkills: [answerSkill()],
      conversationEngine: fakeEngine, turnRouter: stubTurnRouter("retrieval"), routineProvider: routineProviderStub(),
      chatGateway: chatGatewayStub(), chatAnswerPresenter: presenterStub(),
    });
    const first = await runner.run({
      workspaceId: "ws-1", executionMode: "safe_test", sourceAgentId: "agent-1", conversationId: "private-side-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()), query: "start", history: [],
    });
    const second = await runner.run({
      workspaceId: "ws-1", executionMode: "safe_test", sourceAgentId: "agent-1", conversationId: "private-side-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()), query: "continue", history: [],
      routineStartState: first.continuation!.routineState,
    });

    expect(first.continuation?.routineState).toMatchObject({ routineId: "checkout", path: ["collect_address"], variables: { cart: "gold" } });
    expect(second.answer).toBe("resumed:collect_address");
    expect(seenSessionIds).toEqual(["private-side-1", "private-side-1"]);
  });

  it("exports pending clarification without treating text history as its substitute", async () => {
    let secondSawPending = false;
    const fakeEngine = {
      async attemptRoutine(input: AttemptRoutineInput): Promise<ProcessTurnResult | null> {
        const pending = await input.clarificationStore!.loadPending({ sessionId: input.sessionId });
        if (pending) {
          secondSawPending = pending.candidates[0]?.id === "refund";
          return { response: { answer: "clarified" }, trace: emptyTrace(), decision: { reason: "resolved" }, actions: [] } as unknown as ProcessTurnResult;
        }
        await input.clarificationStore!.save({
          sessionId: input.sessionId, source: "routine", candidates: [{ id: "refund", label: "Refund", confidence: 1, payload: {} }],
          status: "pending", expiresAt: "2026-12-01T00:00:00.000Z",
        });
        return { response: { answer: "which option?" }, trace: emptyTrace(), decision: { reason: "ask" }, actions: [] } as unknown as ProcessTurnResult;
      },
      async processTurn(): Promise<ProcessTurnResult> { throw new Error("routine must claim both turns"); },
    } as unknown as ConversationEngine;
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]), auditService: createAuditService(), turnSkills: [answerSkill()],
      conversationEngine: fakeEngine, turnRouter: stubTurnRouter("retrieval"), routineProvider: routineProviderStub(),
      chatGateway: chatGatewayStub(), chatAnswerPresenter: presenterStub(),
    });
    const first = await runner.run({
      workspaceId: "ws-1", executionMode: "safe_test", sourceAgentId: "agent-1", conversationId: "private-side-clarification",
      baselineAgentConfig: projectInternalAgentConfig(agent()), query: "help", history: [],
    });
    await runner.run({
      workspaceId: "ws-1", executionMode: "safe_test", sourceAgentId: "agent-1", conversationId: "private-side-clarification",
      baselineAgentConfig: projectInternalAgentConfig(agent()), query: "refund", history: [],
      pendingClarificationStartState: first.continuation!.pendingClarification,
    });

    expect(first.continuation?.pendingClarification).toMatchObject({ source: "routine", status: "pending" });
    expect(secondSawPending).toBe(true);
  });

  it("falls through to grounding when routine ports are wired but no routine claims the turn", async () => {
    const fakeEngine = {
      async attemptRoutine(): Promise<ProcessTurnResult | null> {
        return null;
      },
      async processTurn(input: ProcessTurnInput): Promise<ProcessTurnResult> {
        const outcome = await input.dispatcher.dispatch({ skill: { name: "replay.answer" }, selected: { skillName: "replay.answer" } } as never);
        await input.composer.compose({ outcomes: [outcome], turn: { steering: [] } } as never);
        return { trace: emptyTrace(), decision: { reason: "answered" }, actions: [] } as unknown as ProcessTurnResult;
      },
    } as unknown as ConversationEngine;

    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: fakeEngine,
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: routineProviderStub(),
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });

    const result = await runner.run({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "What is the refund policy?",
      history: [],
    });

    expect(result.answer).toContain("Answer from the operator baseline.");
  });
});

// #1362: a Test Chat turn runs on a pinned candidate revision, and the built-in contact
// routine is never part of any revision. Turn 1 starts it; turn 2 resumes it by id, which
// must resolve to the built-in registration rather than fail the revision snapshot lookup.
describe("WorkbenchReplayRunner built-in routine across revision-pinned Test Chat turns", () => {
  const candidateRevision: AgentRevision = {
    id: "44444444-4444-4444-8444-444444444444",
    snapshot: { customInstruction: "Answer from the operator baseline.", directives: [], routines: [], contextVariableEnablements: [] },
    sourceDraftGeneration: 3,
    sourceBasePublishedRevisionId: null,
    createdAt: new Date(0),
    publishedAt: null,
    publishedVersion: null,
  };

  const builtInRegistrations = (): RoutineRegistration[] => {
    const registry = createApplicationExtensionRegistry();
    new ApplicationModuleCoordinator({ logger: { error: () => {} }, registry }).apply([
      createContactRoutineApplicationModule(),
    ]);
    return registry.routineRegistrations;
  };

  const realRoutineProvider = (): ChatRoutineProvider => createRoutineTurnProvider({
    agentSkillRepository: { listByAgent: vi.fn(async () => []) },
    capabilityPolicy: new DefaultAllowCapabilityPolicy(),
    clusteringEmbeddings: {
      embedForClustering: vi.fn(async ({ texts }: { texts: string[] }) => ({ vectors: texts.map(() => [1, 0]) })),
    } as never,
    embeddingModelForWorkspace: vi.fn(async () => "test-embedding"),
    logger: { debug: vi.fn(), warn: vi.fn() },
    publishedRoutineSource: createPublishedRoutineRegistrationSource({
      listActiveByAgent: vi.fn(async () => []),
      listVersionsByAgent: vi.fn(async () => []),
      findPinnedById: vi.fn(async () => null),
      findById: vi.fn(async () => null),
    }, { revisionReader: { findRevision: vi.fn(async () => candidateRevision) } }),
    routineDefinitionRepository: {
      searchActivationTriggerEmbeddings: vi.fn(async () => ({ matches: [], noVectorRoutineIds: [] })),
    },
    routineRegistrations: builtInRegistrations(),
    routineTriggerEmbeddingService: { persistPublished: vi.fn() },
    skillExecutorRegistry: {} as never,
    approvalResumeEffectJournal: {} as never,
    turnPlanAdapters: {
      activator: ({ fallback }) => fallback,
      reentryGate: ({ fallback }) => fallback,
      slotCorrection: ({ fallback }) => fallback,
    },
  });

  // Answers each model call by the prompt it carries: the ranked activation picks the
  // contact routine, the step selector advances once an email arrives, and every
  // rendered step reply echoes the step it renders.
  const scriptedGateway = () => ({
    answer: vi.fn(async (input: ChatGatewayInput) => {
      const systemPrompt = input.systemPrompt ?? "";
      if (systemPrompt.includes("Rank whether the latest user message wants to start any registered routine")) {
        return JSON.stringify({ matches: [{ routineId: contactRoutineDefinition.id, confidence: 0.95, variables: {} }] });
      }
      if (systemPrompt.includes("You are guiding a user through a structured, multi-step routine")) {
        return input.query.includes("@")
          ? JSON.stringify({ claimsAuthority: false, condition: 2, offTopic: false, variables: { email: input.query } })
          : JSON.stringify({ claimsAuthority: false, condition: null, offTopic: false, variables: {} });
      }
      if (systemPrompt.includes("email address where they can be reached")) return "Which email can someone reach you at?";
      if (systemPrompt.includes("message they would like to send")) return "What would you like to tell them?";
      return "unexpected model call";
    }),
  });

  it("starts the contact routine on the first message and completes the second turn that resumes it", async () => {
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: realRoutineProvider(),
      chatGateway: scriptedGateway(),
      chatAnswerPresenter: presenterStub(),
    });
    const turn = { workspaceId: "ws-1", executionMode: "safe_test" as const, sourceAgentId: "agent-1", conversationId: "private-side-1", baselineAgentConfig: projectInternalAgentConfig(agent()), candidateRevision, history: [] };

    const first = await runner.run({ ...turn, query: "How do I contact a human?" });
    const second = await runner.run({
      ...turn,
      query: "guest@example.com",
      routineStartState: first.continuation!.routineState,
    });

    expect(first.answer).toBe("Which email can someone reach you at?");
    expect(first.continuation?.routineState).toMatchObject({ routineId: contactRoutineDefinition.id, status: "active" });
    expect(second.answer).toBe("What would you like to tell them?");
    expect(second.continuation?.routineState).toMatchObject({
      routineId: contactRoutineDefinition.id,
      path: expect.arrayContaining(["ask_message"]),
      variables: { email: "guest@example.com" },
      status: "active",
    });
  });

  // Golden record of a whole contact run, recorded before routine turns were split into
  // claiming and rendering: which model calls each turn makes, in what order, under which
  // usage key, and what the turn replies, does, and traces. Per-call usage keys follow call
  // order, so any reordering shows up here.
  it("keeps every routine turn's model calls, usage keys, replies, effects and trace (golden)", async () => {
    const gatewayCalls: string[] = [];
    let blankAsks = 0;
    const promptKind = (systemPrompt: string): string => {
      if (systemPrompt.includes("Rank whether the latest user message wants to start any registered routine")) return "activation";
      if (systemPrompt.includes("You are guiding a user through a structured, multi-step routine")) return "selector";
      if (systemPrompt.includes("email address where they can be reached")) return "reply:ask_email";
      if (systemPrompt.includes("message they would like to send")) return "reply:ask_message";
      if (systemPrompt.includes("Confirm their request was sent")) return "reply:done";
      return "other";
    };
    const chatGateway = {
      answer: vi.fn(async (input: ChatGatewayInput) => {
        const kind = promptKind(input.systemPrompt ?? "");
        gatewayCalls.push(`${kind} ${input.usageContext.operation} ${input.usageContext.attemptKey}`);
        switch (kind) {
          case "activation":
            return JSON.stringify({ matches: [{ routineId: contactRoutineDefinition.id, confidence: 0.95, variables: {} }] });
          case "selector":
            if (input.query.includes("@")) {
              return JSON.stringify({ claimsAuthority: false, condition: 2, offTopic: false, variables: { email: input.query } });
            }
            if (input.query.startsWith("Tell them")) {
              return JSON.stringify({ claimsAuthority: false, condition: 2, offTopic: false, variables: { message: input.query } });
            }
            return JSON.stringify({ claimsAuthority: false, condition: null, offTopic: false, variables: {} });
          case "reply:ask_email":
            // The re-ask's first completion comes back blank once; the gateway retries it.
            if (gatewayCalls.length > 3 && blankAsks === 0) {
              blankAsks += 1;
              throw new BlankChatAnswerError();
            }
            return "Which email can someone reach you at?";
          case "reply:ask_message":
            return "What would you like to tell them?";
          case "reply:done":
            return "Sent. Anything else?";
          default:
            return "unexpected model call";
        }
      }),
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: realRoutineProvider(),
      chatGateway,
      chatAnswerPresenter: presenterStub(),
    });
    const base = {
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      sourceAgentId: "agent-1",
      conversationId: "private-side-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      candidateRevision,
      history: [],
    };
    const routineStage = (result: Awaited<ReturnType<WorkbenchReplayRunner["run"]>>) => {
      const stage = result.turnTrace?.spine.stages.find((entry) => entry.kind === "routine_activate" || entry.kind === "routine_resume");
      return stage ? { kind: stage.kind, status: stage.status, outputs: stage.outputs, subTrace: stage.subTrace } : null;
    };
    const turns = [];
    let routineStartState: NonNullable<Parameters<WorkbenchReplayRunner["run"]>[0]["routineStartState"]> | undefined;
    for (const query of ["How do I contact a human?", "hmm", "guest@example.com", "Tell them I need a callback"]) {
      const callsBefore = gatewayCalls.length;
      const result = await runner.run({ ...base, query, ...(routineStartState ? { routineStartState } : {}) });
      routineStartState = result.continuation?.routineState ?? undefined;
      turns.push({
        query,
        gatewayCalls: gatewayCalls.slice(callsBefore),
        answer: result.answer,
        actions: result.actions,
        handoff: result.handoff,
        routineState: result.continuation?.routineState
          ? { ...result.continuation.routineState, executionId: "<execution>", startedMessageId: "<start-message>" }
          : result.continuation?.routineState,
        routineStage: routineStage(result),
      });
    }

    expect(turns).toMatchInlineSnapshot(`
      [
        {
          "actions": undefined,
          "answer": "Which email can someone reach you at?",
          "gatewayCalls": [
            "activation routine_activation routine_turn:routine_activation",
            "selector answer routine_turn:2",
            "reply:ask_email answer routine_turn:3",
          ],
          "handoff": undefined,
          "query": "How do I contact a human?",
          "routineStage": {
            "kind": "routine_activate",
            "outputs": {
              "answerLength": 37,
              "completed": false,
              "handoff": false,
              "notifiesOperators": false,
              "routineId": "builtin_contact_request_v1",
              "terminalKind": undefined,
            },
            "status": "applied",
            "subTrace": {
              "namespace": "routine",
              "payload": {
                "capturedSlotKeys": [],
                "filledSlotKeys": [],
                "landedStepId": "ask_email",
                "routineId": "builtin_contact_request_v1",
                "startStepId": "ask_email",
                "steps": [
                  {
                    "event": "rendered",
                    "kind": "chat",
                    "readOpeningMessage": true,
                    "selection": {
                      "outcome": "stay",
                      "returnedSlotKeys": [],
                    },
                    "stepId": "ask_email",
                    "viaSelector": true,
                  },
                ],
              },
              "version": 1,
            },
          },
          "routineState": {
            "attempts": {
              "ask_email": 1,
            },
            "executionId": "<execution>",
            "path": [],
            "routineId": "builtin_contact_request_v1",
            "startedMessageId": "<start-message>",
            "status": "active",
            "variables": {},
          },
        },
        {
          "actions": undefined,
          "answer": "Which email can someone reach you at?",
          "gatewayCalls": [
            "selector answer routine_turn",
            "reply:ask_email answer routine_turn:2",
            "reply:ask_email answer routine_turn:2:blank_retry",
          ],
          "handoff": undefined,
          "query": "hmm",
          "routineStage": {
            "kind": "routine_resume",
            "outputs": {
              "answerLength": 37,
              "completed": false,
              "handoff": false,
              "notifiesOperators": false,
              "routineId": "builtin_contact_request_v1",
              "terminalKind": undefined,
            },
            "status": "applied",
            "subTrace": {
              "namespace": "routine",
              "payload": {
                "capturedSlotKeys": [],
                "filledSlotKeys": [],
                "landedStepId": "ask_email",
                "routineId": "builtin_contact_request_v1",
                "startStepId": "ask_email",
                "steps": [
                  {
                    "event": "reasked",
                    "kind": "chat",
                    "selection": {
                      "outcome": "stay",
                      "returnedSlotKeys": [],
                    },
                    "stepId": "ask_email",
                    "viaSelector": true,
                  },
                ],
              },
              "version": 1,
            },
          },
          "routineState": {
            "attempts": {
              "ask_email": 2,
            },
            "executionId": "<execution>",
            "path": [],
            "reaskCount": 1,
            "routineId": "builtin_contact_request_v1",
            "startedMessageId": "<start-message>",
            "status": "active",
            "variables": {},
          },
        },
        {
          "actions": undefined,
          "answer": "What would you like to tell them?",
          "gatewayCalls": [
            "selector answer routine_turn",
            "reply:ask_message answer routine_turn:2",
          ],
          "handoff": undefined,
          "query": "guest@example.com",
          "routineStage": {
            "kind": "routine_resume",
            "outputs": {
              "answerLength": 33,
              "completed": false,
              "handoff": false,
              "notifiesOperators": false,
              "routineId": "builtin_contact_request_v1",
              "terminalKind": undefined,
            },
            "status": "applied",
            "subTrace": {
              "namespace": "routine",
              "payload": {
                "capturedSlotKeys": [
                  "email",
                ],
                "filledSlotKeys": [],
                "landedStepId": "ask_message",
                "routineId": "builtin_contact_request_v1",
                "startStepId": "ask_email",
                "steps": [
                  {
                    "capturedSlotKeys": [
                      "email",
                    ],
                    "event": "advanced",
                    "kind": "chat",
                    "selection": {
                      "outcome": "transition",
                      "returnedSlotKeys": [
                        "email",
                      ],
                    },
                    "stepId": "ask_email",
                    "viaSelector": true,
                  },
                  {
                    "event": "rendered",
                    "kind": "chat",
                    "stepId": "ask_message",
                  },
                ],
              },
              "version": 1,
            },
          },
          "routineState": {
            "attempts": {
              "ask_email": 3,
              "ask_message": 1,
            },
            "executionId": "<execution>",
            "path": [
              "ask_message",
            ],
            "routineId": "builtin_contact_request_v1",
            "startedMessageId": "<start-message>",
            "status": "active",
            "variables": {
              "email": "guest@example.com",
            },
          },
        },
        {
          "actions": [
            {
              "payload": {
                "email": "guest@example.com",
                "message": "Tell them I need a callback",
              },
              "type": "contact.send",
            },
          ],
          "answer": "Sent. Anything else?",
          "gatewayCalls": [
            "selector answer routine_turn",
            "reply:done answer routine_turn:2",
          ],
          "handoff": undefined,
          "query": "Tell them I need a callback",
          "routineStage": {
            "kind": "routine_resume",
            "outputs": {
              "answerLength": 20,
              "completed": true,
              "handoff": false,
              "notifiesOperators": false,
              "routineId": "builtin_contact_request_v1",
              "terminalKind": "complete",
            },
            "status": "applied",
            "subTrace": {
              "namespace": "routine",
              "payload": {
                "capturedSlotKeys": [
                  "message",
                ],
                "filledSlotKeys": [],
                "landedStepId": "done",
                "routineId": "builtin_contact_request_v1",
                "startStepId": "ask_message",
                "steps": [
                  {
                    "capturedSlotKeys": [
                      "message",
                    ],
                    "event": "advanced",
                    "kind": "chat",
                    "selection": {
                      "outcome": "transition",
                      "returnedSlotKeys": [
                        "message",
                      ],
                    },
                    "stepId": "ask_message",
                    "viaSelector": true,
                  },
                  {
                    "event": "action_emitted",
                    "kind": "action",
                    "stepId": "send",
                  },
                  {
                    "event": "rendered",
                    "kind": "terminal",
                    "stepId": "done",
                  },
                ],
                "terminalKind": "complete",
              },
              "version": 1,
            },
          },
          "routineState": {
            "attempts": {
              "ask_email": 3,
              "ask_message": 1,
            },
            "executionId": "<execution>",
            "metadata": {
              "terminalKind": "complete",
              "terminalStepId": "done",
            },
            "path": [
              "ask_message",
              "done",
            ],
            "routineId": "builtin_contact_request_v1",
            "startedMessageId": "<start-message>",
            "status": "completed",
            "variables": {
              "email": "guest@example.com",
              "message": "Tell them I need a callback",
            },
          },
        },
      ]
    `);
  });
});

describe("WorkbenchReplayRunner streaming entry", () => {
  /** `answerSkill`, plus a live renderer stream that holds the rest of its answer until `gate` opens. */
  const streamingAnswerSkill = (gate: Promise<void>): TurnSkill => {
    const skill = answerSkill();
    return {
      ...skill,
      renderer: {
        ...skill.renderer,
        async *stream(outcome, ctx) {
          const finalPresentation = await skill.renderer.render(outcome, ctx);
          yield finalPresentation.answer.slice(0, 9);
          await gate;
          yield finalPresentation.answer.slice(9);
          return {
            finalPresentation,
            suggestions: { mode: "presentation" },
            hasStreamedAnswer: true,
            streamedAnswer: finalPresentation.answer,
            deliveryMode: "live",
          };
        },
      },
    };
  };

  const replayInput = () => ({
    workspaceId: "ws-1",
    executionMode: "safe_test" as const,
    sourceAgentId: "agent-1",
    conversationId: "private-side-1",
    baselineAgentConfig: projectInternalAgentConfig(agent()),
    query: "How long do refunds take?",
    history: [],
    directiveStateStartState: { turnSeq: 2, firings: {} },
  });

  it("streams a rendered answer's text before the turn settles, then settles to the result run() returns", async () => {
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => { openGate = resolve; });
    const observeHistogram = vi.fn();
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [streamingAnswerSkill(gate)],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter(),
      streamMetrics: { observeHistogram },
    });

    const ran = await runner.run(replayInput());
    expect(observeHistogram).not.toHaveBeenCalled();

    const turn = runner.stream(replayInput());
    // The first chunk arrives while the renderer still holds the rest of the answer.
    expect(await turn.next()).toEqual({ done: false, value: "Answered " });
    expect(observeHistogram).toHaveBeenCalledOnce();
    expect(observeHistogram).toHaveBeenCalledWith(
      "chat_replay_stream_first_answer_chunk_latency_ms",
      expect.objectContaining({ labels: { route: "retrieval", delivery_mode: "live" }, value: expect.any(Number) }),
    );
    openGate();
    const { deltas, result: streamed } = await collect(turn);

    expect(deltas).toEqual(["with Answer from the operator baseline."]);
    expect(streamed.answer).toBe(ran.answer);
    expect(streamed.citations).toEqual(ran.citations);
    expect(streamed.groundingSummary).toEqual(ran.groundingSummary);
    expect(streamed.actions).toEqual(ran.actions);
    expect(streamed.continuation).toEqual(ran.continuation);
    expect(streamed.continuation?.directiveState).toMatchObject({ turnSeq: 3 });
    expect(streamed.resolvedConfig).toEqual(ran.resolvedConfig);
    expect(streamed.turnTrace?.spine.stages.map((stage) => stage.kind))
      .toEqual(ran.turnTrace?.spine.stages.map((stage) => stage.kind));
    expect(observeHistogram).toHaveBeenCalledOnce();
  });

  it("delivers a routine-claimed turn's reply whole once the routine settles, with the result run() returns", async () => {
    const processTurnStream = vi.fn(() => {
      throw new Error("grounding must not run when a routine claims the turn");
    });
    const fakeEngine = {
      async attemptRoutine(): Promise<ProcessTurnResult | null> {
        return {
          response: { answer: "It seems you'd like follow-up — what's your email?" },
          trace: emptyTrace(),
          decision: { reason: "routine_activated:ask_email_on_interest" },
          actions: [],
        } as unknown as ProcessTurnResult;
      },
      processTurnStream,
    } as unknown as ConversationEngine;
    const observeHistogram = vi.fn();
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: fakeEngine,
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: routineProviderStub(),
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
      streamMetrics: { observeHistogram },
    });

    const ran = await runner.run(replayInput());
    const { deltas, result } = await collect(runner.stream(replayInput()));

    expect(deltas).toEqual(["It seems you'd like follow-up — what's your email?"]);
    expect(result.answer).toBe(ran.answer);
    expect(result.continuation).toEqual(ran.continuation);
    expect(processTurnStream).not.toHaveBeenCalled();
    expect(observeHistogram).toHaveBeenCalledWith(
      "chat_replay_stream_first_answer_chunk_latency_ms",
      expect.objectContaining({ labels: { route: "routine", delivery_mode: "committed" } }),
    );
  });
});

describe("WorkbenchReplayRunner streams routine replies by the live-chat delivery rule", () => {
  /**
   * A `ConversationRoutineRunner.claim` double, as `chat-service-routine-reply-streaming.test.ts`
   * uses it: each entry claims the turn through the real engine with the given effects and reply,
   * consumed in order across successive turns.
   */
  const claimingRoutine = (claims: Array<{ effects?: Partial<ConversationRoutineRunEffects>; reply: PendingRenderableTurn }>) => {
    const claim = vi.fn<NonNullable<ConversationRoutineRunner["claim"]>>();
    for (const entry of claims) {
      claim.mockImplementationOnce(async ({ state }) => ({
        kind: "claimed" as const,
        effects: {
          nextState: { ...state, path: ["ask_email"], status: "active" as const },
          trace: {
            routineId: state.routineId,
            startStepId: "ask_email",
            landedStepId: "ask_email",
            capturedSlotKeys: [],
            filledSlotKeys: [],
            steps: [],
          },
          ...entry.effects,
        },
        reply: entry.reply,
      }));
    }
    const runner: ConversationRoutineRunner = {
      resume: async () => {
        throw new Error("the claim is the routine's whole walk");
      },
      claim,
    };
    const routineProvider: ChatRoutineProvider = {
      describeStartable: async () => [],
      forTurn: async () => ({
        activator: { activate: async () => ({ kind: "activate" as const, routineId: "contact.request" }) },
        runner,
      }),
    };
    return { routineProvider, claim };
  };

  /** A reply that streams `deltas` (awaiting `hold` before the delta at `holdAt`) and renders their join whole. */
  const streamingReply = (deltas: string[], options: { hold?: Promise<void>; holdAt?: number } = {}) => {
    const turn: RenderableTurn = { answer: deltas.join("") };
    return {
      render: vi.fn(async () => turn),
      stream: vi.fn(async function* (): AsyncGenerator<string, RenderableTurn> {
        for (const [index, delta] of deltas.entries()) {
          if (options.hold && index === (options.holdAt ?? 0)) {
            await options.hold;
          }
          yield delta;
        }
        return turn;
      }),
    };
  };

  const replayInput = () => ({
    workspaceId: "ws-1",
    executionMode: "safe_test" as const,
    sourceAgentId: "agent-1",
    conversationId: "private-side-1",
    baselineAgentConfig: projectInternalAgentConfig(agent()),
    query: "How do I contact a human?",
    history: [],
  });

  it("streams a slot ask's reply before the turn settles, then settles to the result run() returns", async () => {
    const forRun = streamingReply(["Which email ", "can someone reach you at?"]);
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => { openGate = resolve; });
    const forStream = streamingReply(["Which email ", "can someone reach you at?"], { hold: gate, holdAt: 1 });
    const { routineProvider, claim } = claimingRoutine([
      { effects: {}, reply: forRun },
      { effects: {}, reply: forStream },
    ]);
    const observeHistogram = vi.fn();
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider,
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
      streamMetrics: { observeHistogram },
    });

    const ran = await runner.run(replayInput());
    expect(observeHistogram).not.toHaveBeenCalled();

    const turn = runner.stream(replayInput());
    // The first chunk arrives while the second is still held back.
    expect(await turn.next()).toEqual({ done: false, value: "Which email " });
    expect(forStream.render).not.toHaveBeenCalled();
    expect(observeHistogram).toHaveBeenCalledOnce();
    expect(observeHistogram).toHaveBeenCalledWith(
      "chat_replay_stream_first_answer_chunk_latency_ms",
      expect.objectContaining({ labels: { route: "routine", delivery_mode: "live" } }),
    );
    openGate();
    const { deltas, result: streamed } = await collect(turn);

    expect(deltas).toEqual(["can someone reach you at?"]);
    expect(forStream.render).not.toHaveBeenCalled();
    expect(streamed.answer).toBe(ran.answer);
    // Each call activates the routine afresh, so its execution and activation-message ids
    // are independently generated; everything else matches what `run()` produced.
    expect(streamed.continuation).toEqual({
      ...ran.continuation,
      routineState: {
        ...ran.continuation?.routineState,
        executionId: streamed.continuation?.routineState?.executionId,
        startedMessageId: streamed.continuation?.routineState?.startedMessageId,
      },
    });
    expect(streamed.turnTrace?.spine.stages.map((stage) => stage.kind))
      .toEqual(ran.turnTrace?.spine.stages.map((stage) => stage.kind));
    expect(claim).toHaveBeenCalledTimes(2);
    // Only the one live chunk ever observed a first-chunk latency.
    expect(observeHistogram).toHaveBeenCalledOnce();
  });

  it("rejects a mid-stream cancellation without settling anything, even when the provider ignores the abort and finishes", async () => {
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => { openGate = resolve; });
    const reply = streamingReply(["Which email ", "can someone reach you at?"], { hold: gate, holdAt: 1 });
    const { routineProvider } = claimingRoutine([{ effects: {}, reply }]);
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider,
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
    });
    const saveSpy = vi.spyOn(InMemoryRoutineStore.prototype, "save");

    try {
      const controller = new AbortController();
      const turn = runner.stream({ ...replayInput(), signal: controller.signal });

      expect(await turn.next()).toEqual({ done: false, value: "Which email " });
      // The disconnect ceiling cancels the turn while the model is still mid-reply...
      controller.abort();
      // ...but the provider ignores it and finishes producing its text anyway.
      openGate();
      expect(await turn.next()).toEqual({ done: false, value: "can someone reach you at?" });

      // Only once the full reply exists does the turn check cancellation — too late to show
      // more, but also too late to have saved anything yet.
      await expect(turn.next()).rejects.toThrow();
      expect(saveSpy).not.toHaveBeenCalled();
    } finally {
      saveSpy.mockRestore();
    }
  });

  it("delivers a routine ending's reply whole only after the turn settles, even though the claim can stream", async () => {
    const reply = streamingReply(["Thanks, ", "all done."]);
    const { routineProvider } = claimingRoutine([
      { effects: { terminal: { kind: "complete", stepId: "done" } }, reply },
    ]);
    const observeHistogram = vi.fn();
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider,
      chatGateway: chatGatewayStub(),
      chatAnswerPresenter: presenterStub(),
      streamMetrics: { observeHistogram },
    });

    const { deltas, result } = await collect(runner.stream(replayInput()));

    // A durable ending (here, the routine's own completion) is rendered and settled before
    // any text reaches the caller, as one whole chunk — never the claim's own stream.
    expect(deltas).toEqual(["Thanks, all done."]);
    expect(reply.stream).not.toHaveBeenCalled();
    expect(reply.render).toHaveBeenCalledOnce();
    expect(result.answer).toBe("Thanks, all done.");
    expect(observeHistogram).toHaveBeenCalledWith(
      "chat_replay_stream_first_answer_chunk_latency_ms",
      expect.objectContaining({ labels: { route: "routine", delivery_mode: "committed" } }),
    );
    const routineStage = result.turnTrace?.spine.stages.find((stage) => stage.kind === "routine_activate");
    expect(routineStage?.outputs).toMatchObject({ replyDelivery: "whole" });
  });

  it("yields a whole routine ending's reply only once its routine-state commit resolves, and nothing at all if that commit fails", async () => {
    const buildRunner = () => {
      const reply = streamingReply(["Thanks, ", "all done."]);
      const { routineProvider } = claimingRoutine([
        { effects: { terminal: { kind: "complete", stepId: "done" } }, reply },
      ]);
      return new WorkbenchReplayRunner({
        retrievalTurn: retrievalTurn([]),
        auditService: createAuditService(),
        turnSkills: [answerSkill()],
        conversationEngine: new DefaultConversationEngine(),
        turnRouter: stubTurnRouter("retrieval"),
        routineProvider,
        chatGateway: chatGatewayStub(),
        chatAnswerPresenter: presenterStub(),
      });
    };

    // Pending commit: no chunk reaches the caller while it is unresolved — raced against a
    // short timer rather than awaited forever, so a bug that yields without ever calling the
    // commit at all fails this assertion instead of hanging the test.
    let resolveCommit!: () => void;
    const commitGate = new Promise<void>((resolve) => { resolveCommit = resolve; });
    const pendingSaveSpy = vi.spyOn(InMemoryRoutineStore.prototype, "save").mockImplementation(async () => {
      await commitGate;
    });
    try {
      const turn = buildRunner().stream(replayInput());
      const nextPromise = turn.next();
      const raceResult = await Promise.race([
        nextPromise.then(() => "settled" as const, () => "settled" as const),
        new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 50)),
      ]);
      expect(raceResult).toBe("timeout");
      resolveCommit();
      expect(await nextPromise).toEqual({ done: false, value: "Thanks, all done." });
    } finally {
      pendingSaveSpy.mockRestore();
    }

    // Failing commit: the caller sees no chunk at all, only the rejection.
    const failingSaveSpy = vi.spyOn(InMemoryRoutineStore.prototype, "save")
      .mockRejectedValue(new Error("routine_state_commit_failed"));
    try {
      const turn = buildRunner().stream(replayInput());
      await expect(turn.next()).rejects.toThrow("routine_state_commit_failed");
    } finally {
      failingSaveSpy.mockRestore();
    }
  });

  /** A routine whose first step runs `skillName`, then a chat step confirms it. */
  const skillThenAnswerRoutine = (skillName: string): Routine => ({
    id: "skill_then_answer",
    rootStepId: "lookup",
    steps: [
      { id: "lookup", kind: "skill", skillName },
      { id: "answer", kind: "chat", action: "Confirm the request was handled, then ask if anything else is needed." },
    ],
    transitions: [{ from: "lookup", to: "answer", condition: "always" }],
  });

  /** A routine provider over the production runner/renderer/dispatcher, forwarding this turn's
   * `skillEffects`/`conversationDurability` to the dispatcher the same way the production
   * routine provider (`createRoutineTurnProvider`) does, so safe-test suppression is real. */
  const skillStepRoutineProvider = (skill: SkillDefinition, executor: SkillExecutorPort): ChatRoutineProvider => {
    const registry = new SkillExecutorRegistry();
    registry.register({ ...(skill.execution as { kind: "internal"; adapter: string }), executor });
    const routine = skillThenAnswerRoutine(skill.name);
    return {
      describeStartable: async () => [],
      forTurn: async ({ modelGateway, groundedAnswerRenderer, skillEffects, conversationDurability }) => ({
        routines: [routine],
        activator: { activate: async () => ({ kind: "activate" as const, routineId: routine.id }) },
        runner: new DefaultRoutineRunner(
          [routine],
          { select: async () => ({ nextStepId: "answer" }) },
          new RoutineStepRenderer(modelGateway, { groundedAnswerRenderer }),
          new RoutineSkillExecutorDispatcher(new StaticRoutineSkillResolver([skill]), registry, {
            skillEffects,
            conversationDurability,
          }),
        ),
      }),
    };
  };

  it.each([
    { skillEffects: "allowed" as const, expectDelivery: "whole" as const },
    { skillEffects: "suppressed" as const, expectDelivery: "stream" as const },
  ])("delivers a webhook skill step's reply $expectDelivery when skill effects are $skillEffects", async ({ skillEffects, expectDelivery }) => {
    const callWebhook = vi.fn(async () => ({
      disposition: "settled" as const,
      outcome: { status: "completed", outputs: { delivered: true } } as unknown as SkillOutcome,
    }));
    const webhookSkill = {
      name: "crm_webhook",
      execution: { kind: "internal", adapter: WEBHOOK_SKILLS_ADAPTER, enqueue: false },
      requiredCapabilities: [],
      owner: "platform",
    } as unknown as SkillDefinition;
    const chatGateway = {
      answer: vi.fn(async () => "Done — handled. Anything else?"),
      streamAnswer: vi.fn(async function* () {
        yield "Done —";
        yield " handled. Anything else?";
      }),
    };
    const runner = new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter("retrieval"),
      routineProvider: skillStepRoutineProvider(webhookSkill, { dispatch: callWebhook }),
      chatGateway,
      chatAnswerPresenter: presenterStub(),
    });

    const { deltas, result } = await collect(runner.stream({
      workspaceId: "ws-1",
      executionMode: "safe_test" as const,
      skillEffects,
      sourceAgentId: "agent-1",
      conversationId: "private-side-1",
      baselineAgentConfig: projectInternalAgentConfig(agent()),
      query: "Please pass this to the CRM",
      history: [],
    }));

    expect(callWebhook).toHaveBeenCalledTimes(skillEffects === "allowed" ? 1 : 0);
    expect(deltas).toEqual(
      expectDelivery === "whole"
        ? ["Done — handled. Anything else?"]
        : ["Done —", " handled. Anything else?"],
    );
    expect(result.answer).toBe("Done — handled. Anything else?");
    const routineStage = result.turnTrace?.spine.stages.find((stage) => stage.kind === "routine_activate");
    expect(routineStage?.outputs).toMatchObject({ replyDelivery: expectDelivery });
  });
});

describe("WorkbenchReplayRunner coverage routine takeover", () => {
  const drive = async (runner: WorkbenchReplayRunner, mode: "run" | "stream", input: Parameters<WorkbenchReplayRunner["run"]>[0]) => {
    if (mode === "run") return runner.run(input);
    const turn = runner.stream(input);
    let step = await turn.next();
    while (!step.done) step = await turn.next();
    return step.value;
  };

  /**
   * A grounded turn a coverage routine takes over (#1260 `yield_turn`): the engine starts the
   * routine through the coverage-wrapped routine store and answers with its first step. On a
   * later turn, `attemptRoutine` resumes whatever routine the replay's store holds.
   */
  const coverageTakeoverEngine = (takeover: Partial<ProcessTurnResult> = {}, routineStatus: "active" | "suspended" = "active"): ConversationEngine => {
    const takeOver = async (input: ProcessTurnInput): Promise<ProcessTurnResult> => {
      await input.routineStore!.save({ sessionId: input.sessionId, routineId: "follow_up", path: ["ask_email"], variables: {}, status: routineStatus });
      return {
        response: { answer: "What's the best email to reach you?" },
        trace: emptyTrace(),
        decision: { reason: "coverage_routine_activated:follow_up" },
        actions: [],
        routineExecution: { routineId: "follow_up" },
        ...takeover,
      } as unknown as ProcessTurnResult;
    };
    return {
      async attemptRoutine(input: AttemptRoutineInput): Promise<ProcessTurnResult | null> {
        const active = await input.routineStore!.loadActive({ sessionId: input.sessionId });
        return active
          ? { response: { answer: `resumed:${active.routineId}:${active.path.at(-1)}` }, trace: emptyTrace(), decision: { reason: "resumed" }, actions: [] } as unknown as ProcessTurnResult
          : null;
      },
      processTurn: takeOver,
      async *processTurnStream(input: ProcessTurnInput) {
        yield { type: "final", result: await takeOver(input) };
      },
    } as unknown as ConversationEngine;
  };

  const coverageRoutineProvider = (reporter?: ChatRoutineTurnReporter): ChatRoutineProvider => ({
    describeStartable: async () => [],
    async forTurn() {
      return {
        activator: { activate: async () => null },
        runner: {} as never,
        coverageActivator: { evaluateCandidates: () => [], activate: async () => null },
        ...(reporter ? { reporter } : {}),
      };
    },
  });

  const replayRunner = (engine: ConversationEngine, reporter?: ChatRoutineTurnReporter) => new WorkbenchReplayRunner({
    retrievalTurn: retrievalTurn([]),
    auditService: createAuditService(),
    turnSkills: [answerSkill()],
    conversationEngine: engine,
    turnRouter: stubTurnRouter("retrieval"),
    routineProvider: coverageRoutineProvider(reporter),
    chatGateway: chatGatewayStub(),
    chatAnswerPresenter: presenterStub(),
    coverageHeadRecorder: new AnswerCoverageHeadRecorder(),
  });

  const turnInput = (query: string) => ({
    workspaceId: "ws-1",
    executionMode: "safe_test" as const,
    sourceAgentId: "agent-1",
    conversationId: "private-side-1",
    baselineAgentConfig: projectInternalAgentConfig(agent()),
    query,
    history: [],
  });

  it.each(["run", "stream"] as const)("exports the routine a coverage takeover started, so the next Test Chat turn continues it (%s)", async (mode) => {
    const runner = replayRunner(coverageTakeoverEngine());

    const first = await drive(runner, mode, turnInput("How long do refunds take?"));
    const second = await drive(runner, mode, { ...turnInput("guest@example.com"), routineStartState: first.continuation?.routineState ?? null });

    expect(first.answer).toBe("What's the best email to reach you?");
    expect(first.continuation?.routineState).toMatchObject({ routineId: "follow_up", path: ["ask_email"], status: "active" });
    expect(second.answer).toBe("resumed:follow_up:ask_email");
  });

  const handoffEnding = { routineId: "follow_up", stepId: "handoff", terminalKind: "handoff" as const, collected: { email: "guest@example.com" } };
  const describedAs = (name: string) => {
    const describeRoutineName = vi.fn(() => name);
    const reporter: ChatRoutineTurnReporter = {
      sensitiveSlotKeysHeld: () => [],
      sensitiveSlotKeysAwaited: () => [],
      describe: () => null,
      describeDeclined: () => null,
      describeInvocation: () => null,
      describeRoutineName,
    };
    return { reporter, describeRoutineName };
  };

  it.each(["run", "stream"] as const)("previews the hand-off a coverage routine ends on in Test Chat, without dispatching it (%s)", async (mode) => {
    const { reporter, describeRoutineName } = describedAs("Follow up");
    const runner = replayRunner(coverageTakeoverEngine({ handoff: handoffEnding, operatorNotice: handoffEnding }), reporter);

    const result = await drive(runner, mode, { ...turnInput("How long do refunds take?"), includeSlotValues: true });

    expect(result.handoff).toEqual(handoffEnding);
    expect(result.actions ?? []).not.toEqual(expect.arrayContaining([expect.objectContaining({ type: "handoff.notify" })]));
    expect(describeRoutineName).toHaveBeenCalledWith("follow_up");
    expect(result.turnTrace?.handoffPreview).toMatchObject({ kind: "handoff", subject: "Follow up: needs a human" });
    expect(JSON.stringify(result.turnTrace?.handoffPreview)).toContain("guest@example.com");
  });

  it.each(["run", "stream"] as const)("keeps a coverage routine's collected values out of an eval replay's trace (%s)", async (mode) => {
    const { reporter } = describedAs("Follow up");
    const runner = replayRunner(coverageTakeoverEngine({ handoff: handoffEnding, operatorNotice: handoffEnding }), reporter);

    const result = await drive(runner, mode, turnInput("How long do refunds take?"));

    expect(result.turnTrace).toBeDefined();
    expect(result.turnTrace?.handoffPreview).toBeUndefined();
    expect(JSON.stringify(result.turnTrace)).not.toContain("guest@example.com");
  });

  it.each(["run", "stream"] as const)("suspends a coverage routine that waits for approval and carries it into the next turn (%s)", async (mode) => {
    const runner = replayRunner(coverageTakeoverEngine({
      hostEffects: { awaitingDecision: { stepId: "approval", captureKey: "approval_decision", options: [{ id: "approve", label: "Approve" }] } },
    }, "suspended"));

    const result = await drive(runner, mode, turnInput("How long do refunds take?"));

    expect(result.pendingDecisionTransition).toMatchObject({
      routineId: "follow_up",
      stepId: "approval",
      options: [{ id: "approve", label: "Approve" }],
    });
    expect(result.actions).toEqual(expect.arrayContaining([expect.objectContaining({ type: "approval.request" })]));
    expect(result.continuation?.routineState).toMatchObject({ routineId: "follow_up", status: "suspended" });
  });
});

// #1817, #1766: what Test Chat's turn debug reads off a replayed turn.
describe("WorkbenchReplayRunner turn debug", () => {
  const MODEL_CALL_MS = 25;
  /** One model call that takes `MODEL_CALL_MS`, recorded at the inference seam as a live turn's is. */
  const modelCall = async (operation: string): Promise<void> => {
    const startedAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, MODEL_CALL_MS));
    const completedAt = Date.now();
    recordModelCallTrace({
      operation,
      attemptKey: operation,
      provider: "openai",
      model: "gpt-5-mini",
      startedAt: new Date(startedAt).toISOString(),
      completedAt: new Date(completedAt).toISOString(),
      durationMs: completedAt - startedAt,
      inputTokens: 120,
      outputTokens: 30,
      totalTokens: 150,
      status: "succeeded",
    });
  };
  /** `answerSkill`, whose answer takes one model call. */
  const modelBackedAnswerSkill = (): TurnSkill => {
    const skill = answerSkill();
    return {
      ...skill,
      renderer: {
        ...skill.renderer,
        render: async (outcome, ctx) => {
          await modelCall("grounded_answer");
          return skill.renderer.render(outcome, ctx);
        },
      },
    };
  };
  const replayRunner = () => new WorkbenchReplayRunner({
    retrievalTurn: retrievalTurn([]),
    auditService: createAuditService(),
    turnSkills: [modelBackedAnswerSkill()],
    conversationEngine: new DefaultConversationEngine(),
    turnRouter: stubTurnRouter(),
  });
  const replayInput = () => ({
    workspaceId: "ws-1",
    executionMode: "safe_test" as const,
    sourceAgentId: "agent-1",
    conversationId: "private-side-1",
    baselineAgentConfig: projectInternalAgentConfig(agent()),
    query: "How long do refunds take?",
    history: [],
  });
  const recordedModelCalls = (result: Awaited<ReturnType<WorkbenchReplayRunner["run"]>>) =>
    result.turnTrace?.spine.stages.find((stage) => stage.kind === "model_calls")?.outputs?.modelCalls;

  it("counts the model calls a replayed turn made and times the turn, streamed or not", async () => {
    const ran = await replayRunner().run(replayInput());
    const { result: streamed } = await collect(replayRunner().stream(replayInput()));

    for (const result of [ran, streamed]) {
      expect(result.turnTrace?.summary).toMatchObject({ totalLlmCalls: 1, droppedCallCount: 0 });
      expect(result.turnTrace?.summary?.totalTurnWallClockMs).toBeGreaterThanOrEqual(MODEL_CALL_MS - 1);
      expect(recordedModelCalls(result))
        .toEqual([expect.objectContaining({ operation: "grounded_answer", model: "gpt-5-mini", totalTokens: 150 })]);
    }
  });

  it("counts and times a routine-claimed turn's model calls, streamed or not", async () => {
    const gateway = {
      answer: vi.fn(async () => {
        await modelCall("answer");
        return "Reception will confirm by email.";
      }),
    };
    const routineRunner = () => new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [answerSkill()],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter(),
      routineProvider: handoffRoutineProvider(),
      chatGateway: gateway,
      chatAnswerPresenter: presenterStub(),
    });
    const routineInput = () => ({
      ...replayInput(),
      query: "Yes, that is right.",
      routineStartState: { routineId: "book_accommodation", path: ["recap"], variables: {}, status: "active" as const },
    });

    const ran = await routineRunner().run(routineInput());
    const { result: streamed } = await collect(routineRunner().stream(routineInput()));

    for (const result of [ran, streamed]) {
      expect(result.handoff).toEqual(expect.objectContaining({ routineId: "book_accommodation" }));
      expect(result.turnTrace?.summary).toMatchObject({ totalLlmCalls: 1 });
      expect(result.turnTrace?.summary?.totalTurnWallClockMs).toBeGreaterThanOrEqual(MODEL_CALL_MS - 1);
      expect(recordedModelCalls(result)).toEqual([expect.objectContaining({ operation: "answer" })]);
    }
  });

  it("gives the answer an id of its own, apart from the visitor message its trace names", async () => {
    const ran = await replayRunner().run(replayInput());
    const { result: streamed } = await collect(replayRunner().stream(replayInput()));

    for (const result of [ran, streamed]) {
      const visitorMessageId = result.turnTrace?.spine.stages.find((stage) => stage.kind === "message")?.outputs?.eventId;
      expect(visitorMessageId).toEqual(expect.any(String));
      expect(result.messageId).toEqual(expect.any(String));
      expect(result.messageId).not.toBe(visitorMessageId);
    }
  });

  it("gives the turn's message the id the caller's transcript stores it under, so the trace names it", async () => {
    const userMessageId = "5a0c6d1e-2f3b-4c4d-8e5f-6a7b8c9d0e1f";
    const ran = await replayRunner().run({ ...replayInput(), userMessageId });
    const { result: streamed } = await collect(replayRunner().stream({ ...replayInput(), userMessageId }));

    for (const result of [ran, streamed]) {
      expect(result.turnTrace?.spine.stages.find((stage) => stage.kind === "message")?.outputs?.eventId).toBe(userMessageId);
      expect(result.messageId).not.toBe(userMessageId);
    }
  });

  it("counts only its own model calls when two replays overlap", async () => {
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const skillMakingCalls = (count: number, hold?: Promise<void>): TurnSkill => {
      const skill = answerSkill();
      return {
        ...skill,
        renderer: {
          ...skill.renderer,
          render: async (outcome, ctx) => {
            for (let call = 0; call < count; call += 1) {
              await modelCall(`grounded_answer`);
              if (call === 0) await hold;
            }
            return skill.renderer.render(outcome, ctx);
          },
        },
      };
    };
    const runnerMaking = (count: number, hold?: Promise<void>) => new WorkbenchReplayRunner({
      retrievalTurn: retrievalTurn([]),
      auditService: createAuditService(),
      turnSkills: [skillMakingCalls(count, hold)],
      conversationEngine: new DefaultConversationEngine(),
      turnRouter: stubTurnRouter(),
    });

    // The first replay holds after its first call while the second runs its three calls to the end.
    const first = collect(runnerMaking(2, firstHeld).stream(replayInput()));
    const second = collect(runnerMaking(3).stream(replayInput()));
    const { result: secondResult } = await second;
    releaseFirst();
    const { result: firstResult } = await first;

    expect(firstResult.turnTrace?.summary).toMatchObject({ totalLlmCalls: 2 });
    expect(secondResult.turnTrace?.summary).toMatchObject({ totalLlmCalls: 3 });
  });
});

// What a Test Chat turn reports about how it went (`TestTurnFacts`), read off the real replay: the
// real engine, runner and routine renderer, with only the answering skill stubbed to present what
// the retrieval skill presents. A system-composed decline carries its verdict on the presented
// answer and has no grounding summary, so none is invented here.
describe("WorkbenchReplayRunner typed turn facts", () => {
  const assessed = (coverage: "answered" | "unanswered", reason: "sufficient_evidence" | "insufficient_evidence"): AnswerCoverageAssessment => ({
    availability: "assessed", coverage, reason, schemaVersion: 1, producer: "answer_head",
  });

  const presentingSkill = (presentation: Record<string, unknown>, coverage?: AnswerCoverageAssessment): TurnSkill => ({
    definition: { name: "retrieval.answer", outcomeKinds: ["replay"] },
    selects: () => true,
    dispatch: (session) => ({
      kind: "replay", skillName: "retrieval.answer", outcome: { status: "completed", answer: "x" },
      stagedContext: session.stagedContext, steering: session.directiveSteering?.rules ?? [], trace: session.turnTrace,
    }),
    renderer: {
      supports: (outcome) => outcome.kind === "replay",
      render: async (_outcome, ctx) => {
        if (coverage) await ctx.coverageVerdict?.report({ assessment: coverage });
        return { answer: "An answer.", skillName: "retrieval.answer", skillOutcome: "grounded", skillStatus: "completed", ...presentation };
      },
    },
  });

  const collectingRoutine: Routine = {
    id: "take_message",
    rootStepId: "ask",
    steps: [
      { id: "ask", kind: "chat", action: "Ask for the visitor's email address." },
      { id: "done", kind: "terminal", action: "Thank them.", metadata: { terminalKind: "complete" } },
    ],
    transitions: [{ from: "ask", to: "done", condition: "They gave an email address.", guard: { kind: "llm" } }],
  };
  const collectingRoutineProvider = (): ChatRoutineProvider => ({
    describeStartable: async () => [],
    async forTurn({ modelGateway, responseLanguage }) {
      return {
        routines: [collectingRoutine],
        activator: { activate: async () => null },
        runner: new DefaultRoutineRunner(
          [collectingRoutine],
          { select: async ({ currentStep }) => ({ nextStepId: currentStep.id }) },
          new RoutineStepRenderer(modelGateway, { responseLanguage }),
        ),
      };
    },
  });

  const runnerWith = (skill: TurnSkill, routineProvider?: ChatRoutineProvider) => new WorkbenchReplayRunner({
    retrievalTurn: retrievalTurn([]),
    auditService: createAuditService(),
    turnSkills: [skill],
    conversationEngine: new DefaultConversationEngine(),
    turnRouter: stubTurnRouter("retrieval"),
    chatGateway: { answer: vi.fn(async () => "Which email can we reach you at?") },
    chatAnswerPresenter: presenterStub(),
    coverageHeadRecorder: new AnswerCoverageHeadRecorder(),
    ...(routineProvider ? { routineProvider } : {}),
  });

  const input = {
    workspaceId: "ws-1",
    executionMode: "safe_test" as const,
    sourceAgentId: "agent-1",
    conversationId: "private-side-1",
    baselineAgentConfig: projectInternalAgentConfig(agent()),
    query: "Is there a shuttle from the station?",
    history: [],
  };

  /** The facts the turn reports, as run() and as stream() settle it. */
  const factsOf = async (make: () => WorkbenchReplayRunner, extra: Record<string, unknown> = {}): Promise<[TestTurnFacts, TestTurnFacts]> => {
    const ran = await make().run({ ...input, ...extra });
    const { result: streamed } = await collect(make().stream({ ...input, ...extra }));
    return [testTurnFactsOfReplay(ran), testTurnFactsOfReplay(streamed)];
  };

  it("reads a zero-context decline: unanswered, no support, a content gap, nothing cited", async () => {
    const skill = presentingSkill({ skillOutcome: "no_context", grounding: "no_support" }, assessed("unanswered", "insufficient_evidence"));
    for (const facts of await factsOf(() => runnerWith(skill))) {
      expect(facts).toEqual({
        coverage: { coverage: "unanswered", reason: "insufficient_evidence" },
        grounding: "no_support", declineReason: "content_gap", routine: "none", citationCount: 0,
      });
    }
  });

  it("reads an unavailable generation as a generation_unavailable decline", async () => {
    const skill = presentingSkill({ skillOutcome: "unavailable", skillStatus: "failed", grounding: "no_support" });
    for (const facts of await factsOf(() => runnerWith(skill))) {
      expect(facts).toMatchObject({ coverage: null, grounding: "no_support", declineReason: "generation_unavailable", routine: "none" });
    }
  });

  it("reads a grounded answer: answered, grounded, cited, no decline", async () => {
    const skill = presentingSkill({
      grounding: "grounded",
      citations: [{ documentId: "doc-1", chunkId: "chunk-1", title: "Getting here" }],
    }, assessed("answered", "sufficient_evidence"));
    for (const facts of await factsOf(() => runnerWith(skill))) {
      expect(facts).toEqual({
        coverage: { coverage: "answered", reason: "sufficient_evidence" },
        grounding: "grounded", declineReason: null, routine: "none", citationCount: 1,
      });
    }
  });

  it("reads a routine still collecting details", async () => {
    const extra = { query: "Please call me back.", routineStartState: { routineId: "take_message", path: ["ask"], variables: {}, status: "active" as const } };
    for (const facts of await factsOf(() => runnerWith(presentingSkill({}), collectingRoutineProvider()), extra)) {
      expect(facts.routine).toBe("collecting");
    }
  });

  it("reads a routine that ended in a hand-off, and exposes no routine state on the result", async () => {
    const extra = { query: "Yes, that is right.", routineStartState: { routineId: "book_accommodation", path: ["recap"], variables: {}, status: "active" as const } };
    for (const facts of await factsOf(() => runnerWith(presentingSkill({}), handoffRoutineProvider()), extra)) {
      expect(facts.routine).toBe("handed_off");
    }
    const result = await runnerWith(presentingSkill({}), handoffRoutineProvider()).run({ ...input, ...extra });
    expect(result).not.toHaveProperty("routineStateTransition");
  });
});
