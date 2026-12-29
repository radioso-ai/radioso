import type { RecordedActionResult } from "../../src/shared/domain/recordedActionResult.js";
import { DatabaseError } from "pg";
import { describe, expect, it, vi } from "vitest";

import type { ConversationTrace, RoutineConsentEvent } from "@radioso/conversation-contract";

import type { AuditService } from "../../src/modules/audit/contracts/index.js";
import { createAuditService, InMemoryAuditEventRepository } from "../support/fakes.js";
import type { ConversationRepositoryPort } from "../../src/db/repositories/conversationRepository.js";
import type { MessageRepositoryPort } from "../../src/shared/domain/messageRecord.js";
import { AppError } from "../../src/shared/domain/errors.js";
import { ProviderConfigurationError } from "../../src/shared/infra/llm/providerTypes.js";
import { normalizeProviderCredentialError } from "../../src/shared/infra/llm/providerErrors.js";
import type { ErrorReporter } from "../../src/shared/errors/errorReporter.js";
import { ChatTurnDisconnectAbortError, ChatTurnSupersededError } from "../../src/modules/chat/services/conversationTurnRegistry.js";
import {
  buildTurnTraceForPresentation,
  ChatTurnLifecycle,
  type AssistantTurnPersistencePort,
  type ChatActionOutboxPort,
} from "../../src/modules/chat/services/chatTurnLifecycle.js";
import type { CutReplyStore } from "../../src/modules/chat/services/cutReplyMessage.js";
import { HANDOFF_NOTIFY_ACTION_TYPE } from "../../src/modules/chat/services/routines/contactRoutine.js";
import type { ChatPresentedAnswer } from "../../src/modules/chat/services/chatAnswerPresenter.js";
import type { PreparedSession } from "../../src/modules/chat/services/chatSessionPreparer.js";
import { resolveContextForTurn } from "../../src/modules/context-variables/public.js";
import { TURN_TRACE_ENVELOPE_VERSION } from "../../src/modules/chat/services/turnTraceEnvelope.js";
import type { MetricsRegistry } from "../../src/shared/observability/metrics/metricsRegistry.js";
import type { Db } from "../../src/shared/infra/kysely/types.js";
import { capabilityNames, type CapabilityPolicy } from "../../src/shared/domain/capabilityPolicy.js";
import type { ActionCapabilityMap } from "../../src/shared/domain/actionCapabilities.js";
import type {
  PageReadCandidateSource,
  PageReadCapability,
  PageReadDecision,
  PageReadGateOutcome,
  PageReadRequest,
} from "../../src/modules/chat/services/pageRead/pageReadDecision.js";

interface RecordedAudit {
  eventType?: string;
  eventStatus?: string;
  metadata: Record<string, unknown>;
}

const harness = (
  metrics?: { incrementCounter: MetricsRegistry["incrementCounter"] },
  errorReporter?: Pick<ErrorReporter, "report">,
) => {
  const records: RecordedAudit[] = [];
  const auditService = {
    record: vi.fn(async (event: RecordedAudit) => {
      records.push(event);
    }),
    recordForLiveConversation: vi.fn(async (event: RecordedAudit) => {
      records.push(event);
    }),
    logRecorded: vi.fn(),
    updateChatAnswerSuggestions: vi.fn(async () => {}),
  } as unknown as AuditService;
  const conversationRepository = {
    touch: vi.fn(async () => {}),
  } as unknown as ConversationRepositoryPort;
  const messageRepository = {
    create: vi.fn(async () => ({ id: "assistant_msg_1" })),
    deleteUserMessage: vi.fn(async () => true),
  } as unknown as MessageRepositoryPort;

  const lifecycle = new ChatTurnLifecycle(
    conversationRepository,
    messageRepository,
    auditService,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    metrics,
    undefined,
    undefined,
    errorReporter,
  );
  return { lifecycle, records, auditService, messageRepository, conversationRepository };
};

const session = (): PreparedSession =>
  ({
    agent: { id: "agent_1", name: "Support", chatModelOverride: null },
    conversation: { id: "conv_1" },
    history: [],
    userMessage: { id: "msg_1" },
    turnRoute: "direct",
    directiveSteering: { rules: [], matches: [], omissions: [] },
    stagedContext: [],
    resolvedContext: resolveContextForTurn(null),
    retrieval: {
      contexts: [],
      diagnostics: {},
      systemPrompt: undefined,
      trace: {
        traceId: "trace_1",
        startedAt: "2026-01-01T00:00:00.000Z",
        stages: [],
        links: [],
      },
    },
  } as unknown as PreparedSession);

const presentation = (): ChatPresentedAnswer => ({
  answer: "Grounded answer.",
  skillName: "retrieval.answer",
  skillOutcome: "grounded",
  skillStatus: "completed",
  answerOutcome: "grounded_success",
  citations: [],
});

const pageReadCapability: PageReadCapability = {
  available: true,
  mode: "content",
  supportedOperations: ["metadata", "lookup", "summarize"],
};

const pageReadSession = (input: {
  decision: PageReadDecision<PageReadRequest>;
  gate: PageReadGateOutcome;
  source?: PageReadCandidateSource;
  capability?: PageReadCapability;
  capturePage?: boolean;
}): PreparedSession => {
  const resolvedContext = input.capturePage
    ? resolveContextForTurn({
        pageUrl: "https://example.test/docs",
        pageTitle: "Docs",
        pageLocale: "en-US",
        browserLocale: "en",
        content: "Visible page text.",
      })
    : resolveContextForTurn(null);
  return {
    ...session(),
    pageContext: {
      pageUrl: "https://example.test/docs",
      pageTitle: "Docs",
      content: "Visible page text.",
    },
    pageReadCapability: input.capability ?? pageReadCapability,
    pageReadOutcome: {
      merged: {
        decision: input.decision,
        contributors: input.decision.required && input.source
          ? [{
              source: input.source,
              operation: input.decision.operation,
              resolvedRequest: input.decision.resolvedRequest,
            }]
          : [],
      },
      gate: input.gate,
    },
    resolvedContext,
  };
};

const effectiveRetrieval = (): PreparedSession["retrieval"] =>
  ({
    contexts: [{
      documentId: "doc_1",
      chunkId: "chunk_1",
      title: "Source",
      content: "Grounded source text.",
      metadata: { sourceUrl: "https://example.com/source" },
      promptPosition: 0,
      similarity: 0.91,
      fusedScore: 0.91,
      semanticScore: 0.88,
      lexicalScore: 1,
      lexicalRankScore: 0.4,
    }],
    diagnostics: {
      retrievalSkipped: false,
      fallbackApplied: false,
      rewriteRan: false,
      rewriteStatus: "skipped",
      rewriteEligible: false,
      rerankStatus: "skipped",
      materialDisagreement: false,
      originalCandidateCount: 1,
      rewrittenCandidateCount: 0,
      lexicalCandidateCount: 0,
      normalizedCandidateCount: 1,
      finalContextCount: 1,
    },
    systemPrompt: "retrieval system prompt",
    trace: {
      traceId: "effective-retrieval-trace",
      startedAt: "2026-01-01T00:00:00.000Z",
      stages: [{
        stageId: "diagnostics",
        kind: "diagnostics",
        label: "Diagnostics",
        status: "applied",
      }],
      links: [],
    },
  } as unknown as PreparedSession["retrieval"]);

class FakeActionCapabilityMap implements ActionCapabilityMap {
  constructor(private readonly capabilitiesByType: Map<string, string[]>) {}

  has(type: string): boolean {
    return this.capabilitiesByType.has(type);
  }

  requiredCapabilitiesFor(type: string): string[] {
    return this.capabilitiesByType.get(type) ?? [];
  }
}

class FakeCapabilityPolicy implements CapabilityPolicy {
  readonly checks: string[] = [];

  constructor(private readonly deniedCapabilities = new Set<string>()) {}

  async can(input: { capability: string }): Promise<{ allowed: boolean; reason?: string }> {
    this.checks.push(input.capability);
    return this.deniedCapabilities.has(input.capability)
      ? { allowed: false, reason: "capability_denied" }
      : { allowed: true };
  }
}

const engineTrace = (): ConversationTrace => ({
  traceId: "conversation-turn-1",
  startedAt: "2026-01-01T00:00:00.000Z",
  completedAt: "2026-01-01T00:00:01.000Z",
  stages: [
    { id: "gather", kind: "gather", status: "applied" },
    {
      id: "dispatch:retrieval.answer",
      kind: "skill_dispatch",
      status: "applied",
      outputs: { skillName: "retrieval.answer" },
    },
    { id: "compose", kind: "compose", status: "applied" },
  ],
});

const routineRetrievalTrace = (): ConversationTrace => ({
  traceId: "conversation-turn-routine",
  startedAt: "2026-01-01T00:00:00.000Z",
  completedAt: "2026-01-01T00:00:01.000Z",
  stages: [
    { id: "message", kind: "message", status: "applied" },
    { id: "gather", kind: "gather", status: "applied" },
    {
      id: "routine:routine_1",
      kind: "routine_activate",
      status: "applied",
      outputs: { routineId: "routine_1", completed: false, answerLength: 42 },
      subTrace: {
        namespace: "routine",
        version: 1,
        payload: {
          routineId: "routine_1",
          startStepId: "retrieve",
          landedStepId: "answer",
          capturedSlotKeys: [],
          filledSlotKeys: [],
          steps: [
            {
              stepId: "retrieve",
              kind: "skill",
              event: "skill_dispatched",
              skillName: "retrieval.context",
              skillStatus: "context_ready",
            },
            { stepId: "answer", kind: "chat", event: "rendered" },
          ],
        },
      },
    },
  ],
});

describe("ChatTurnLifecycle — engine turn envelope", () => {
  it("persists the frozen capture decision and the gated page snapshot on assistant metadata", async () => {
    const { lifecycle, messageRepository } = harness();
    const prepared = pageReadSession({
      decision: {
        required: true,
        operation: "lookup",
        resolvedRequest: "Find the refund window",
      },
      source: { kind: "planner" },
      gate: {
        kind: "capture",
        operation: "lookup",
        resolvedRequest: "Find the refund window",
      },
      capturePage: true,
    });

    const completed = await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      session: prepared,
      presentation: {
        ...presentation(),
        grounding: "degraded",
        groundingSummary: {
          protocolVersion: 2,
          parseStatus: "valid_v2",
          verdict: "degraded",
          claimCount: 2,
          sourcedClaimCount: 1,
          unsourcedClaimCount: 1,
          invalidSourceCount: 0,
          assertionMismatch: false,
        },
        groundingDiagnostics: {
          parseStatus: "valid_v2",
          claimCount: 2,
          sourcedClaimCount: 1,
          unsourcedClaimCount: 1,
          invalidSourceCount: 0,
          assertionMismatch: false,
          eligibleSegmentCount: 1,
          implicitMatchCount: 0,
          explicitlyAssertedCount: 1,
        },
      },
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    const create = vi.mocked(messageRepository.create);
    const assistantMessage = create.mock.calls[0]?.[0];
    expect(assistantMessage?.grounding).toEqual({
      verdict: "degraded",
      claimCount: 2,
      sourcedClaimCount: 1,
      unsourcedClaimCount: 1,
      invalidSourceCount: 0,
    });
    expect(assistantMessage?.metadata?.contextVariables).toEqual({
      page_context: {
        kind: "page_context",
        pageUrl: "https://example.test/docs",
        pageTitle: "Docs",
        pageLocale: "en-US",
        browserLocale: "en",
        content: "Visible page text.",
      },
    });
    expect(assistantMessage?.metadata?.pageRead).toEqual({
      decision: {
        required: true,
        operation: "lookup",
        resolvedRequest: "Find the refund window",
      },
      winnerSource: { kind: "planner" },
      gateOutcome: "capture",
      servedOperation: "lookup",
    });
    const gather = completed.response.turnTrace?.spine.stages.find((stage) => stage.kind === "gather");
    expect(gather?.outputs?.contextVariables).toBeUndefined();
    expect(gather?.outputs?.pageRead).toEqual({
      schemaVersion: 1,
      available: true,
      required: true,
      requested: false,
      resolved: true,
      operation: "lookup",
      outcome: "context_ready",
      source: "planner",
    });
  });

  it.each([
    {
      name: "not_required",
      decision: { required: false, operation: null, resolvedRequest: null },
      gate: { kind: "not_required" },
      source: undefined,
      expectedWinner: null,
    },
    {
      name: "unavailable",
      decision: { required: true, operation: "lookup", resolvedRequest: "Find the price" },
      gate: { kind: "unavailable" },
      source: { kind: "routine", routineId: "page.price" },
      expectedWinner: { kind: "routine", routineId: "page.price" },
    },
    {
      name: "unsupported_operation",
      decision: { required: true, operation: "transform", resolvedRequest: "Translate the page" },
      gate: { kind: "unsupported_operation" },
      source: { kind: "planner" },
      expectedWinner: { kind: "planner" },
    },
  ] satisfies Array<{
    name: string;
    decision: PageReadDecision;
    gate: PageReadGateOutcome;
    source: PageReadCandidateSource | undefined;
    expectedWinner: PageReadCandidateSource | null;
  }>)(
    "persists the frozen $name decision without page-derived metadata",
    async ({ decision, gate, source, expectedWinner }) => {
      const { lifecycle, messageRepository } = harness();
      await lifecycle.completeAssistantTurn({
        workspaceId: "workspace_1",
        session: pageReadSession({ decision, gate, source }),
        presentation: presentation(),
        requestReceivedAt: Date.now(),
        answerStartedAt: Date.now(),
        stream: false,
        engineTrace: engineTrace(),
      });

      const assistantMessage = vi.mocked(messageRepository.create).mock.calls[0]?.[0];
      expect(assistantMessage?.metadata?.pageRead).toEqual({
        decision,
        winnerSource: expectedWinner,
        gateOutcome: gate.kind,
        servedOperation: null,
      });
      expect(assistantMessage?.metadata).not.toHaveProperty("contextVariables");
      expect(JSON.stringify(assistantMessage?.metadata)).not.toContain("Visible page text.");
      expect(JSON.stringify(assistantMessage?.metadata)).not.toContain("https://example.test/docs");
    },
  );

  it("persists no page-read metadata for a turn without the capability", async () => {
    const metrics = { incrementCounter: vi.fn() };
    const { lifecycle, messageRepository } = harness(metrics);

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    const assistantMessage = vi.mocked(messageRepository.create).mock.calls[0]?.[0];
    expect(assistantMessage?.metadata).not.toHaveProperty("pageRead");
    expect(metrics.incrementCounter).not.toHaveBeenCalled();
  });

  it.each([
    {
      decision: { required: false, operation: null, resolvedRequest: null },
      gate: { kind: "not_required" },
      expectedLabels: { outcome: "not_required", operation: "none" },
    },
    {
      decision: { required: true, operation: "lookup", resolvedRequest: "Find the price" },
      gate: { kind: "capture", operation: "lookup", resolvedRequest: "Find the price" },
      expectedLabels: { outcome: "capture", operation: "lookup" },
    },
    {
      decision: { required: true, operation: "summarize", resolvedRequest: "Summarize the page" },
      gate: { kind: "unavailable" },
      expectedLabels: { outcome: "unavailable", operation: "summarize" },
    },
    {
      decision: { required: true, operation: "transform", resolvedRequest: "Translate the page" },
      gate: { kind: "unsupported_operation" },
      expectedLabels: { outcome: "unsupported_operation", operation: "transform" },
    },
    // A request for the page as context labels the operation the gate served, not `context`.
    {
      decision: { required: true, operation: "context", resolvedRequest: "book this edition" },
      gate: { kind: "capture", operation: "metadata", resolvedRequest: "book this edition" },
      expectedLabels: { outcome: "capture", operation: "metadata" },
    },
    {
      decision: { required: true, operation: "context", resolvedRequest: "book this edition" },
      gate: { kind: "unavailable" },
      expectedLabels: { outcome: "unavailable", operation: "context" },
    },
  ] satisfies Array<{
    decision: PageReadDecision<PageReadRequest>;
    gate: PageReadGateOutcome;
    expectedLabels: { outcome: PageReadGateOutcome["kind"]; operation: string };
  }>)(
    "emits the $expectedLabels.outcome counter exactly once with bounded labels",
    async ({ decision, gate, expectedLabels }) => {
      const metrics = { incrementCounter: vi.fn() };
      const { lifecycle } = harness(metrics);

      await lifecycle.completeAssistantTurn({
        workspaceId: "workspace_1",
        session: pageReadSession({ decision, gate }),
        presentation: presentation(),
        requestReceivedAt: Date.now(),
        answerStartedAt: Date.now(),
        stream: false,
        engineTrace: engineTrace(),
      });

      expect(metrics.incrementCounter).toHaveBeenCalledOnce();
      expect(metrics.incrementCounter).toHaveBeenCalledWith(
        "chat_page_read_gate_outcomes_total",
        {
          help: "Page-read gate outcomes by result and operation: the one served on capture, otherwise the one requested.",
          labels: expectedLabels,
        },
      );
    },
  );

  it("builds the same turn trace envelope through the extracted presentation helper", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:02.000Z"));
    const { lifecycle, records } = harness();
    const prepared = session();
    const presented = presentation();
    const requestReceivedAt = Date.now() - 1000;

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      session: prepared,
      presentation: presented,
      requestReceivedAt,
      answerStartedAt: requestReceivedAt,
      stream: false,
      engineTrace: engineTrace(),
    });
    const extracted = buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: prepared,
      presentation: presented,
      requestReceivedAt,
      answerStartedAt: requestReceivedAt,
      stream: false,
      engineTrace: engineTrace(),
    });

    expect(records[0].metadata.turnTrace).toEqual(extracted.turnTrace);
    expect(records[0].metadata.activityTrace).toEqual(extracted.activityTrace);
    vi.useRealTimers();
  });

  it("hangs the retrieval trace on the dispatch of the skill that answered, after a bound skill fell back", () => {
    const failedThenFallback: ConversationTrace = {
      ...engineTrace(),
      stages: [
        { id: "gather", kind: "gather", status: "applied" },
        {
          id: "dispatch:order_lookup",
          kind: "skill_dispatch",
          status: "fallback",
          outputs: { skillName: "order_lookup", outcomeStatus: "failed", failureReason: "suppressed_for_safe_test" },
        },
        {
          id: "dispatch:retrieval.answer",
          kind: "skill_dispatch",
          status: "applied",
          outputs: { skillName: "retrieval.answer", outcomeStatus: "completed", fallbackFor: "order_lookup" },
        },
        { id: "compose", kind: "compose", status: "applied" },
      ],
    };

    const { turnTrace } = buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: failedThenFallback,
    });

    const stages = (turnTrace as { spine: ConversationTrace }).spine.stages;
    expect(stages.find((stage) => stage.id === "dispatch:order_lookup")?.subTrace).toBeUndefined();
    expect(stages.find((stage) => stage.id === "dispatch:retrieval.answer")?.subTrace?.namespace).toBe("retrieval");
  });

  // Quality counts `skill_status = 'failed'`: a bound skill the fallback covered must still read as failed.
  it("records the bound skill's failure on the reply a fallback skill wrote in its place", () => {
    const { assistantMessage, successInput } = buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: session(),
      presentation: {
        ...presentation(),
        fallbackFor: { skillName: "order_lookup", outcomeStatus: "failed", failureReason: "mcp_timeout" },
      },
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    expect(assistantMessage).toMatchObject({
      content: "Grounded answer.",
      skillName: "order_lookup",
      skillOutcome: "failed",
      skillStatus: "failed",
      metadata: {
        skillTurn: {
          skillName: "order_lookup",
          outcome: "failed",
          status: "failed",
          fallback: { skillName: "retrieval.answer", failureReason: "mcp_timeout" },
        },
      },
    });
    expect(successInput.skillTurnOutcome).toEqual(assistantMessage.metadata?.skillTurn);
  });

  it("records the answering skill when no fallback was needed", () => {
    const { assistantMessage } = buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    expect(assistantMessage).toMatchObject({ skillName: "retrieval.answer", skillOutcome: "grounded", skillStatus: "completed" });
    expect(assistantMessage.metadata?.skillTurn).not.toHaveProperty("fallback");
  });

  it("appends a conversation_summary activity-trace stage when the session carries a rolling summary", () => {
    const prepared = {
      ...session(),
      conversationSummary: "User is booking a trip to Osaka and asked about visas.",
    } as PreparedSession;

    const { activityTrace } = buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: prepared,
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    const summaryStage = activityTrace.stages.find((stage) => stage.kind === "conversation_summary");
    expect(summaryStage).toBeDefined();
    expect(summaryStage?.outputs?.summary).toBe(prepared.conversationSummary);
    expect(summaryStage?.outputs?.injectedInto).toEqual([
      "turn_interpretation",
      "grounded_answer",
      "direct_answer",
    ]);
  });

  it("marks the conversation_summary stage skipped when the session has no rolling summary", () => {
    const { activityTrace } = buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    const stage = activityTrace.stages.find((s) => s.kind === "conversation_summary");
    expect(stage?.status).toBe("skipped");
    expect(stage?.outputs?.summary).toBeUndefined();
  });

  it("persists the pre-answer conversation summary the session saw on assistant metadata", () => {
    const prepared = {
      ...session(),
      conversationSummary: "User is booking a trip to Osaka and asked about visas.",
    } as PreparedSession;

    const { assistantMessage } = buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: prepared,
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    expect(assistantMessage.metadata?.conversationSummary).toBe(
      "User is booking a trip to Osaka and asked about visas.",
    );
  });

  // #1575: Quality's unmet-directives signal reads this key off the assistant message.
  it("persists the names of the directives the answer graded unmet, and only those, on assistant metadata", () => {
    const build = (metadata: Record<string, unknown>) => buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: session(),
      presentation: { ...presentation(), metadata },
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    }).assistantMessage;

    const unmet = build({
      directiveAdherence: [
        { directive: "prices-from-the-course-page", ruleId: "d1", satisfied: false, applicable: true, note: "quoted fees" },
        { directive: "offer-form-on-partial", ruleId: "d2", satisfied: false, applicable: false, note: "answered" },
        { directive: "be-brief", ruleId: "d3", satisfied: true, applicable: true, note: "short" },
      ],
      ungradedDirectives: ["represent-organization"],
    });
    const allMet = build({
      directiveAdherence: [{ directive: "be-brief", ruleId: "d3", satisfied: true, applicable: true, note: "short" }],
    });

    expect(unmet.metadata?.unmetDirectives).toEqual(["prices-from-the-course-page"]);
    expect(allMet.metadata).not.toHaveProperty("unmetDirectives");
    expect(build({}).metadata).not.toHaveProperty("unmetDirectives");
  });

  // #1959: the withhold check's verdict on the shipped answer stands over the answer's own grade.
  it("counts a withholding the shipped answer still breaks as unmet, and one the check confirmed kept as met", () => {
    const build = (metadata: Record<string, unknown>) => buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: session(),
      presentation: { ...presentation(), metadata },
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    }).assistantMessage;
    const graded = (satisfied: boolean) => [{ directive: "no-fee-figures", ruleId: "d1", satisfied, applicable: true, note: "fees" }];
    const summary = { checkedDirectives: ["no-fee-figures"], latencyMs: 40 };

    const stillBroken = build({
      directiveAdherence: graded(true),
      withholdCheck: { ...summary, outcome: "regenerated_broken", brokenDirectives: ["no-fee-figures"], keptDirectives: [] },
    });
    // The answer graded itself unmet; the check read the shipped answer and found the fees left out.
    const confirmedKept = build({
      directiveAdherence: graded(false),
      withholdCheck: { ...summary, outcome: "kept", brokenDirectives: [], keptDirectives: ["no-fee-figures"] },
    });

    expect(stillBroken.metadata?.unmetDirectives).toEqual(["no-fee-figures"]);
    expect(confirmedKept.metadata).not.toHaveProperty("unmetDirectives");
  });

  it("persists an explicit null summary when the summary-aware session had none", () => {
    const { assistantMessage } = buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    expect(assistantMessage.metadata).toHaveProperty("conversationSummary", null);
  });

  it("persists visitor-perceived latency on the assistant message and answer stage from one measurement", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:02.500Z"));
    const requestReceivedAt = Date.now() - 1500;

    const { assistantMessage, activityTrace } = buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt,
      answerStartedAt: requestReceivedAt,
      stream: false,
      engineTrace: engineTrace(),
    });

    expect(assistantMessage.totalLatencyMs).toBe(1500);
    // Same measurement, so the persisted column and the trace can never disagree.
    const answerStage = activityTrace.stages.find((stage) => stage.stageId === "answer");
    expect(answerStage?.durationMs).toBe(assistantMessage.totalLatencyMs);
    vi.useRealTimers();
  });

  it("persists visitor-perceived latency from request receipt through the final answer", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:08.500Z"));

    const { assistantMessage, activityTrace } = buildTurnTraceForPresentation({
      workspaceId: "workspace_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now() - 8500,
      answerStartedAt: Date.now() - 500,
      stream: false,
      engineTrace: engineTrace(),
    });

    expect(assistantMessage.totalLatencyMs).toBe(8500);
    expect(activityTrace.stages.find((stage) => stage.stageId === "answer")?.durationMs).toBe(8500);
    expect(activityTrace.stages.find((stage) => stage.stageId === "generation")?.durationMs).toBe(500);
    vi.useRealTimers();
  });

  it("reports retrieval as invoked when a direct-classified routine turn dispatches retrieval.context", async () => {
    const { lifecycle, records } = harness();
    const prepared = session();
    const presented: ChatPresentedAnswer = {
      answer: "Routine grounded answer.",
      skillName: "assistant.chat",
      skillOutcome: "conversational",
      skillStatus: "completed",
      answerOutcome: "non_retrieval_response",
      citations: [{ documentId: "doc_1", chunkId: "chunk_1", title: "Source" }],
      answerSegments: [{ text: "Routine grounded answer.", citationIndices: [0] }],
    };

    const completed = await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      session: prepared,
      presentation: presented,
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: routineRetrievalTrace(),
    });

    expect(completed.response.route).toEqual({
      type: "retrieval",
      reason: "evidence_required",
    });
    expect(records[0].metadata.route).toEqual({
      generator: "assistant",
      routeType: "retrieval",
      routeReason: "evidence_required",
      retrievalInvoked: true,
    });
    expect(records[0].metadata.retrieval).toEqual(expect.objectContaining({
      execution: {
        surface: "assistant",
        path: "assistant_retrieval",
        retrievalInvoked: true,
      },
    }));
  });

  it("uses a routine-grounded presentation's effective retrieval for trace and message metadata", async () => {
    const { lifecycle, records, messageRepository } = harness();
    const prepared = session();
    const retrieval = effectiveRetrieval();
    const presented: ChatPresentedAnswer = {
      answer: "Routine grounded answer.",
      skillName: "retrieval.answer",
      skillOutcome: "grounded",
      skillStatus: "completed",
      answerOutcome: "grounded_success",
      citations: [{ documentId: "doc_1", chunkId: "chunk_1", title: "Source", sourceUrl: "https://example.com/source" }],
      answerSegments: [{ text: "Routine grounded answer.", citationIndices: [0] }],
      effectiveRetrieval: retrieval,
    };

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      session: prepared,
      presentation: presented,
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: routineRetrievalTrace(),
    });

    expect(records[0].metadata.retrieval).toEqual(expect.objectContaining({
      retrievalSkipped: false,
      finalContextCount: 1,
      execution: {
        surface: "assistant",
        path: "assistant_retrieval",
        retrievalInvoked: true,
      },
    }));
    expect(records[0].metadata.activityTrace).toEqual(expect.objectContaining({
      summary: expect.objectContaining({
        outcome: "retrieval_completed",
        retrievalSkipped: false,
        candidateCounts: expect.objectContaining({ final: 1 }),
        assistant: expect.objectContaining({
          route: "retrieval",
          routeReason: "evidence_required",
        }),
      }),
    }));
    const activityTrace = records[0].metadata.activityTrace as { stages: unknown[] };
    expect(activityTrace.stages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: "answer_outcome",
        outputs: expect.objectContaining({ retrievalSkipped: false }),
      }),
    ]));
    expect(activityTrace.stages).not.toEqual(expect.arrayContaining([
      expect.objectContaining({
        reason: "Retrieval was intentionally skipped for a non-retrieval chat turn.",
      }),
    ]));

    const create = vi.mocked(messageRepository.create);
    const assistantMessage = create.mock.calls[0]?.[0];
    expect(assistantMessage?.metadata?.retrievedChunks).toEqual([{
      chunkId: "chunk_1",
      documentId: "doc_1",
      title: "Source",
      rank: 0,
      similarity: 0.91,
      fusedScore: 0.91,
      semanticScore: 0.88,
      lexicalScore: 1,
      lexicalRankScore: 0.4,
      metadata: { sourceUrl: "https://example.com/source" },
    }]);
    expect(assistantMessage?.metadata?.composedInstructions).toBe("retrieval system prompt");
  });

  // Routine slot values are opt-in at the source (the engine's `includeSlotValues`
  // construction option, requested only by the Test Chat / eval replay runner — see
  // packages/conversation-engine/tests/defaultRoutineRunner.test.ts and
  // backend/tests/unit/workbench-replay-runner.test.ts). A live conversation's engine
  // trace therefore never carries a `slotValues` field in the first place; these tests
  // pin that chatTurnLifecycle does not somehow add one on the way to persistence or to
  // the returned response, for a customer turn and for a Ray turn-probe (safe_test)
  // turn alike, since audit_events has no conversation FK and survives deletion.
  const routineStageWithoutSlotValues = (): ConversationTrace => ({
    traceId: "conversation-turn-no-slot-values",
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:01.000Z",
    stages: [
      { id: "message", kind: "message", status: "applied" },
      { id: "gather", kind: "gather", status: "applied" },
      {
        id: "routine:contact",
        kind: "routine_activate",
        status: "applied",
        outputs: { routineId: "contact", completed: false, answerLength: 10 },
        subTrace: {
          namespace: "routine",
          version: 1,
          payload: {
            routineId: "contact",
            startStepId: "ask_email",
            landedStepId: "done",
            capturedSlotKeys: ["email"],
            filledSlotKeys: ["email", "program"],
            steps: [],
          },
        },
      },
    ],
  });

  const routineSubTracePayload = (turnTrace: unknown): Record<string, unknown> | undefined => {
    const envelope = turnTrace as { spine: { stages: Array<{ subTrace?: { namespace: string; payload: Record<string, unknown> } }> } };
    return envelope.spine.stages.find((stage) => stage.subTrace?.namespace === "routine")?.subTrace?.payload;
  };

  it("never carries routine slot values in a customer conversation's persisted or returned turn trace", async () => {
    const { lifecycle, records } = harness();
    const prepared = session();

    const completed = await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      session: prepared,
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: routineStageWithoutSlotValues(),
    });

    expect(routineSubTracePayload(records[0].metadata.turnTrace)).not.toHaveProperty("slotValues");
    expect(routineSubTracePayload(completed.response.turnTrace)).not.toHaveProperty("slotValues");
  });

  it("never carries routine slot values on a Ray turn-probe (safe_test) trace either — only a Test Chat/eval replay opts in", async () => {
    const { lifecycle, records } = harness();
    const prepared = session();

    const completed = await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      session: prepared,
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      executionMode: "safe_test",
      engineTrace: routineStageWithoutSlotValues(),
    });

    expect(routineSubTracePayload(records[0].metadata.turnTrace)).not.toHaveProperty("slotValues");
    expect(routineSubTracePayload(completed.response.turnTrace)).not.toHaveProperty("slotValues");
  });

  it("uses the transaction port for assistant message, action outbox, routine state, touch, and success audit", async () => {
    const records: RecordedAudit[] = [];
    const auditService = {
      record: vi.fn(async (event: RecordedAudit) => {
        records.push(event);
      }),
      logRecorded: vi.fn((event: RecordedAudit) => {
        records.push(event);
      }),
      updateChatAnswerSuggestions: vi.fn(async () => {}),
    } as unknown as AuditService;
    const conversationRepository = {
      touch: vi.fn(async () => {}),
    } as unknown as ConversationRepositoryPort;
    const messageRepository = {
      create: vi.fn(async () => ({ id: "assistant_msg_separate_write" })),
    } as unknown as MessageRepositoryPort;
    const actionOutbox = {
      enqueue: vi.fn(async () => ({ id: "action_1", duplicate: false })),
    };
    const assistantTurnPersistence: AssistantTurnPersistencePort = {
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
    const lifecycle = new ChatTurnLifecycle(
      conversationRepository,
      messageRepository,
      auditService,
      undefined,
      actionOutbox,
      assistantTurnPersistence,
    );

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: session(),
      presentation: {
        ...presentation(),
        grounding: "degraded",
        groundingSummary: {
          protocolVersion: 2,
          parseStatus: "valid_v2",
          verdict: "degraded",
          claimCount: 2,
          sourcedClaimCount: 1,
          unsourcedClaimCount: 1,
          invalidSourceCount: 0,
          assertionMismatch: false,
        },
        groundingDiagnostics: {
          parseStatus: "valid_v2",
          claimCount: 2,
          sourcedClaimCount: 1,
          unsourcedClaimCount: 1,
          invalidSourceCount: 0,
          assertionMismatch: false,
          eligibleSegmentCount: 1,
          implicitMatchCount: 0,
          explicitlyAssertedCount: 1,
        },
      },
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
      actions: [{ type: "contact.send", payload: { email: "alex@example.com" } }],
      routineStateTransition: { kind: "clear", sessionId: "conv_1" },
      clarificationTransition: {
        kind: "save",
        pending: {
          sessionId: "conv_1",
          source: "test_surface",
          candidates: [{ id: "a", label: "Alpha", confidence: 0.8, payload: { opaque: "a" } }],
          askedEventId: "assistant_msg_1",
          status: "pending",
          expiresAt: "2026-06-10T12:00:00.000Z",
        },
      },
      commitRoutineState: vi.fn(async () => {}),
      commitClarificationState: vi.fn(async () => {}),
    });

    expect(actionOutbox.enqueue).not.toHaveBeenCalled();
    expect(messageRepository.create).not.toHaveBeenCalled();
    expect(conversationRepository.touch).not.toHaveBeenCalled();
    expect(auditService.record).not.toHaveBeenCalled();
    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.assistantMessage.grounding).toEqual({
      verdict: "degraded",
      claimCount: 2,
      sourcedClaimCount: 1,
      unsourcedClaimCount: 1,
      invalidSourceCount: 0,
    });
    expect(persisted.actions).toEqual([{ type: "contact.send", payload: { email: "alex@example.com" } }]);
    expect(persisted.routineStateTransition).toEqual({ kind: "clear", sessionId: "conv_1" });
    expect(persisted.pendingDecisionTransition).toBeUndefined();
    expect(persisted.clarificationTransition).toEqual({
      kind: "save",
      pending: {
        sessionId: "conv_1",
        source: "test_surface",
        candidates: [{ id: "a", label: "Alpha", confidence: 0.8, payload: { opaque: "a" } }],
        askedEventId: "assistant_msg_1",
        status: "pending",
        expiresAt: "2026-06-10T12:00:00.000Z",
      },
    });
    expect(persisted.assistantMessage.id).toEqual(expect.any(String));
    expect(persisted.auditEvent.metadata?.assistantMessageId).toBe(persisted.assistantMessage.id);
    expect(records[0]).toBe(persisted.auditEvent);
  });

  describe("a turn whose routine holds a sensitive slot value (#1543)", () => {
    const completeWithReporter = async (sensitiveSlotKeysHeld: string[], sensitiveSlotKeysAwaited: string[] = [], turn: { answer?: string; actionResults?: RecordedActionResult[] } = {}) => {
      const assistantTurnPersistence: AssistantTurnPersistencePort = {
        completeAssistantTurn: vi.fn(async (input) => ({ message: {
          id: input.assistantMessage.id!,
          conversationId: input.assistantMessage.conversationId,
          workspaceId: input.assistantMessage.workspaceId,
          role: "assistant" as const,
          content: input.assistantMessage.content,
          metadata: input.assistantMessage.metadata,
          createdAt: new Date(),
        }, committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: false } })),
      };
      const lifecycle = new ChatTurnLifecycle(
        { touch: vi.fn(async () => {}) } as unknown as ConversationRepositoryPort,
        { create: vi.fn() } as unknown as MessageRepositoryPort,
        createAuditService(new InMemoryAuditEventRepository()),
        undefined,
        undefined,
        assistantTurnPersistence,
      );
      const savedState = { sessionId: "conv_1", routineId: "booking", path: ["ask_injury"], variables: { injury: "torn ligament" }, status: "active" as const };
      const startedState = { sessionId: "conv_1", routineId: "booking", path: ["ask_injury"], variables: {}, status: "active" as const };
      const reporter = {
        describe: vi.fn(() => null),
        describeDeclined: vi.fn(() => null),
        describeInvocation: vi.fn(() => null),
        describeRoutineName: vi.fn(() => null),
        sensitiveSlotKeysHeld: vi.fn(() => sensitiveSlotKeysHeld),
        sensitiveSlotKeysAwaited: vi.fn(() => sensitiveSlotKeysAwaited),
        actionResults: vi.fn(() => turn.actionResults ?? []),
      };
      await lifecycle.completeAssistantTurn({
        workspaceId: "workspace_1",
        session: session(),
        presentation: { ...presentation(), ...(turn.answer ? { answer: turn.answer } : {}) },
        requestReceivedAt: Date.now(),
        answerStartedAt: Date.now(),
        stream: false,
        engineTrace: engineTrace(),
        routineStateTransition: { kind: "save", state: savedState, startedFrom: startedState },
        routineReporter: reporter,
      });
      expect(reporter.sensitiveSlotKeysHeld).toHaveBeenCalledWith(savedState);
      expect(reporter.sensitiveSlotKeysAwaited).toHaveBeenCalledWith(startedState);
      return vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    };

    it("marks the visitor message and the reply with the slots' keys", async () => {
      const persisted = await completeWithReporter(["injury"]);

      expect(persisted.sensitiveVisitorMessage).toEqual({ id: "msg_1", sensitiveSlotKeys: ["injury"] });
      expect(persisted.assistantMessage.metadata?.sensitiveSlotKeys).toEqual(["injury"]);
    });

    it("marks the visitor message when the turn started on a step asking for a sensitive field, even when it stored nothing", async () => {
      // The preparer read an earlier step; the turn ran on the one asking for the injury.
      const persisted = await completeWithReporter([], ["injury"]);

      expect(persisted.sensitiveVisitorMessage).toEqual({ id: "msg_1", sensitiveSlotKeys: ["injury"] });
    });

    it("marks neither when the routine holds no sensitive value", async () => {
      const persisted = await completeWithReporter([]);

      expect(persisted.sensitiveVisitorMessage).toBeUndefined();
      expect(persisted.assistantMessage.metadata).not.toHaveProperty("sensitiveSlotKeys");
    });

    // #2045: written with the reply, in the transaction that commits it.
    it("commits the results the reply told the visitor with the reply itself, and no result it did not tell", async () => {
      const told = { skillName: "request_room", output: "reference", value: "VLM-4821" };
      const persisted = await completeWithReporter(["injury"], [], {
        answer: "Sent to our reception. Your reference is VLM-4821.",
        actionResults: [told, { ...told, output: "ledger", value: "INT-7777" }],
      });

      expect(persisted.assistantMessage.actionResults).toEqual([told]);
      expect(JSON.stringify(persisted.assistantMessage.metadata)).not.toContain("VLM-4821");
    });

    it("commits no results with a reply that told none", async () => {
      expect((await completeWithReporter([])).assistantMessage).not.toHaveProperty("actionResults");
    });
  });

  describe("a visitor message that answers the step of a routine already running (#2029)", () => {
    const routineStage = (kind: "routine_activate" | "routine_resume") =>
      ({ id: "routine:booking", kind, status: "applied" as const, outputs: { routineId: "booking", completed: false } });
    const routineTurnTrace = (...stages: ConversationTrace["stages"]): ConversationTrace => ({
      traceId: "conversation-turn-routine",
      startedAt: "2026-01-01T00:00:00.000Z",
      stages: [{ id: "message", kind: "message", status: "applied" }, ...stages],
    });
    /** The reply a routine step writes from its own instruction: no answer drawn from the workspace's content. */
    const stepReply = (): ChatPresentedAnswer => ({
      answer: "Which date suits you?",
      skillName: "assistant.chat",
      skillOutcome: "conversational",
      skillStatus: "completed",
      answerOutcome: "non_retrieval_response",
      citations: [],
    });
    const completeWithTrace = async (trace: ConversationTrace, reply: ChatPresentedAnswer = stepReply()) => {
      const assistantTurnPersistence: AssistantTurnPersistencePort = {
        completeAssistantTurn: vi.fn(async (input) => ({ message: {
          id: input.assistantMessage.id!,
          conversationId: input.assistantMessage.conversationId,
          workspaceId: input.assistantMessage.workspaceId,
          role: "assistant" as const,
          content: input.assistantMessage.content,
          metadata: input.assistantMessage.metadata,
          createdAt: new Date(),
        }, committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: false } })),
      };
      const lifecycle = new ChatTurnLifecycle(
        { touch: vi.fn(async () => {}) } as unknown as ConversationRepositoryPort,
        { create: vi.fn() } as unknown as MessageRepositoryPort,
        createAuditService(new InMemoryAuditEventRepository()),
        undefined,
        undefined,
        assistantTurnPersistence,
      );
      await lifecycle.completeAssistantTurn({
        workspaceId: "workspace_1",
        session: session(),
        presentation: reply,
        requestReceivedAt: Date.now(),
        answerStartedAt: Date.now(),
        stream: false,
        engineTrace: trace,
      });
      return vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    };

    it("marks the visitor message when the routine running before it took the message for its step", async () => {
      const persisted = await completeWithTrace(routineTurnTrace(routineStage("routine_resume")));

      expect(persisted.routineStepReplyMessageId).toBe("msg_1");
    });

    it("marks a field the visitor corrects after the routine finished", async () => {
      const persisted = await completeWithTrace(routineTurnTrace({
        id: "routine_slot_correction:booking",
        kind: "routine_slot_correction",
        status: "applied",
        outputs: { routineId: "booking", slotKey: "email" },
      }));

      expect(persisted.routineStepReplyMessageId).toBe("msg_1");
    });

    it("leaves a question the running routine answered from the workspace's content a question", async () => {
      const persisted = await completeWithTrace(routineTurnTrace(routineStage("routine_resume")), presentation());

      expect(persisted.routineStepReplyMessageId).toBeUndefined();
    });

    it("leaves a question a routine step answered with citations a question", async () => {
      const persisted = await completeWithTrace(
        routineTurnTrace(routineStage("routine_resume")),
        { ...stepReply(), citations: [{ documentId: "doc_1", chunkId: "chunk_1", title: "Price list" }] },
      );

      expect(persisted.routineStepReplyMessageId).toBeUndefined();
    });

    it("leaves a message whose answer the turn assessed for coverage a question", async () => {
      const persisted = await completeWithTrace(routineTurnTrace(
        { id: "answer_coverage_head", kind: "answer_coverage_head", status: "applied", outputs: { availability: "assessed" } },
        routineStage("routine_resume"),
      ));

      expect(persisted.routineStepReplyMessageId).toBeUndefined();
    });

    it("leaves the message that starts a routine a question", async () => {
      const persisted = await completeWithTrace(routineTurnTrace(routineStage("routine_activate")));

      expect(persisted.routineStepReplyMessageId).toBeUndefined();
    });

    it("leaves a turn no routine took a question", async () => {
      const persisted = await completeWithTrace(engineTrace());

      expect(persisted.routineStepReplyMessageId).toBeUndefined();
    });
  });

  describe("a turn whose routine asked or decided a consent (#1544)", () => {
    const wording = { locale: "en", body: "We use your health details only to plan your class.", agreeLabel: "I agree", declineLabel: "No thanks" };
    const completeWithConsentEvents = async (consentEvents?: RoutineConsentEvent[]) => {
      const assistantTurnPersistence: AssistantTurnPersistencePort = {
        completeAssistantTurn: vi.fn(async (input) => ({ message: {
          id: input.assistantMessage.id!,
          conversationId: input.assistantMessage.conversationId,
          workspaceId: input.assistantMessage.workspaceId,
          role: "assistant" as const,
          content: input.assistantMessage.content,
          createdAt: new Date(),
        }, committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: false } })),
      };
      const lifecycle = new ChatTurnLifecycle(
        { touch: vi.fn(async () => {}) } as unknown as ConversationRepositoryPort,
        { create: vi.fn() } as unknown as MessageRepositoryPort,
        createAuditService(new InMemoryAuditEventRepository()),
        undefined,
        undefined,
        assistantTurnPersistence,
      );
      const conversation = { id: "conv_1", visitorId: "visitor_1", sourceChannel: "whatsapp" };
      await lifecycle.completeAssistantTurn({
        workspaceId: "workspace_1",
        session: { ...session(), conversation } as unknown as PreparedSession,
        presentation: presentation(),
        requestReceivedAt: Date.now(),
        answerStartedAt: Date.now(),
        stream: false,
        engineTrace: engineTrace(),
        consentEvents,
      });
      return vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    };

    it("records each decision in the turn's transaction with the agent, visitor, channel and the message that carried it", async () => {
      const events: RoutineConsentEvent[] = [
        { kind: "decided", routineId: "booking", consentKey: "health", slotKeys: ["injury"], decision: "granted", method: "reply", defaulted: false, wording },
      ];

      const persisted = await completeWithConsentEvents(events);

      expect(persisted.routineConsent).toEqual({
        agentId: "agent_1",
        visitorId: "visitor_1",
        channel: "whatsapp",
        decisionMessageId: "msg_1",
        events,
      });
    });

    it("hands the turn's transaction nothing to record when the routine asked no consent", async () => {
      expect((await completeWithConsentEvents()).routineConsent).toBeUndefined();
      expect((await completeWithConsentEvents([])).routineConsent).toBeUndefined();
    });
  });

  it("maps exact committed facts at the application boundary and leaves caller-owned transactions unflushed", async () => {
    const { auditService, conversationRepository, messageRepository } = harness();
    const publisher = {
      enqueue: vi.fn(() => ({ accepted: true as const, coalesced: false })),
    };
    const assistantTurnPersistence: AssistantTurnPersistencePort = {
      completeAssistantTurn: vi.fn(async (input) => ({
        message: {
          id: input.assistantMessage.id!,
          conversationId: input.assistantMessage.conversationId,
          workspaceId: input.assistantMessage.workspaceId,
          role: "assistant" as const,
          content: input.assistantMessage.content,
          createdAt: new Date(),
        },
        committedFacts: {
          insertedActionTypes: ["contact.send", "ticket.create"],
          decisionCreated: true,
          ownershipChanged: true,
        },
      })),
    };
    const lifecycle = new ChatTurnLifecycle(
      conversationRepository,
      messageRepository,
      auditService,
      undefined,
      undefined,
      assistantTurnPersistence,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      publisher,
    );
    const transaction = {} as Db;
    const turn = {
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
    };

    const callerOwned = await lifecycle.completeAssistantTurn({ ...turn, transaction });

    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({ transaction }),
    );
    expect(callerOwned.postCommitReceipt).toEqual({
      workspaceId: "workspace_1",
      changeKinds: [
        "conversation.turn_committed",
        "conversation.contact_delivery_changed",
        "hitl.decision_created",
        "conversation.ownership_changed",
      ],
    });
    expect(publisher.enqueue).not.toHaveBeenCalled();

    const selfOwned = await lifecycle.completeAssistantTurn(turn);

    expect(selfOwned.postCommitReceipt).toEqual(callerOwned.postCommitReceipt);
    expect(publisher.enqueue).toHaveBeenCalledOnce();
    expect(publisher.enqueue).toHaveBeenCalledWith(
      "workspace_1",
      callerOwned.postCommitReceipt.changeKinds,
    );
  });

  it("persists probe-local continuation state while suppressing an action-emitting routine's product effects", async () => {
    const auditService = {
      record: vi.fn(async () => {}),
      logRecorded: vi.fn(() => {}),
      updateChatAnswerSuggestions: vi.fn(async () => {}),
    } as unknown as AuditService;
    const conversationRepository = {
      touch: vi.fn(async () => {}),
    } as unknown as ConversationRepositoryPort;
    const messageRepository = {
      create: vi.fn(async () => ({ id: "assistant_msg_separate_write" })),
    } as unknown as MessageRepositoryPort;
    const productAnalyticsService = { track: vi.fn(async () => null) };
    const assistantTurnPersistence: AssistantTurnPersistencePort = {
      completeAssistantTurn: vi.fn(async (persisted) => ({ message: {
        id: persisted.assistantMessage.id!,
        conversationId: persisted.assistantMessage.conversationId,
        workspaceId: persisted.assistantMessage.workspaceId,
        role: "assistant" as const,
        content: persisted.assistantMessage.content,
        createdAt: new Date(),
      }, committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: false } })),
    };
    const directiveCommit = vi.fn(async () => {});
    const prepared = session();
    (prepared as unknown as { directiveStateStore: {
      commit: () => Promise<void>;
      capturedFiringNames: () => string[];
    } }).directiveStateStore = {
      commit: directiveCommit,
      capturedFiringNames: () => [],
    };
    const lifecycle = new ChatTurnLifecycle(
      conversationRepository,
      messageRepository,
      auditService,
      productAnalyticsService,
      undefined,
      assistantTurnPersistence,
    );
    const commitRoutineState = vi.fn(async () => {});
    const commitClarificationState = vi.fn(async () => {});

    const completed = await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: prepared,
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      executionMode: "safe_test",
      actions: [{ type: "contact.send", payload: { email: "visitor@example.com" } }],
      routineStateTransition: { kind: "clear", sessionId: "conv_1" },
      pendingDecisionTransition: {
        handle: "decision_1",
        conversationId: "conv_1",
        sessionId: "conv_1",
        workspaceId: "workspace_1",
        agentId: "agent_1",
        routineId: "routine_1",
        stepId: "approval",
        reason: "approval_required",
        options: [{ id: "approve", label: "Approve" }],
        deciderScope: { kind: "workspace_member" },
        contentHash: "hash_1",
        deadline: null,
      },
      ownershipHandoff: { reason: "routine_handoff", routineId: "routine_1", stepId: "handoff" },
      clarificationTransition: {
        kind: "clear",
        sessionId: "conv_1",
      },
      commitRoutineState,
      commitClarificationState,
    });

    expect(completed.assistantMessageId).toEqual(expect.any(String));
    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.actions).toBeUndefined();
    expect(persisted.assistantMessage.metadata).not.toHaveProperty("probeUserMessageId");
    // A safe-test conversation keeps state transitions for representative follow-up
    // turns without creating a customer-visible action or handoff.
    expect(persisted.routineStateTransition).toEqual({ kind: "clear", sessionId: "conv_1" });
    expect(persisted.pendingDecisionTransition).toEqual({
      handle: "decision_1",
      conversationId: "conv_1",
      sessionId: "conv_1",
      workspaceId: "workspace_1",
      agentId: "agent_1",
      routineId: "routine_1",
      stepId: "approval",
      reason: "approval_required",
      options: [{ id: "approve", label: "Approve" }],
      deciderScope: { kind: "workspace_member" },
      contentHash: "hash_1",
      deadline: null,
    });
    expect(persisted.ownershipHandoff).toBeUndefined();
    expect(persisted.clarificationTransition).toEqual({
      kind: "clear",
      sessionId: "conv_1",
    });
    expect(commitRoutineState).not.toHaveBeenCalled();
    expect(commitClarificationState).not.toHaveBeenCalled();
    expect(directiveCommit).toHaveBeenCalledOnce();
    expect(productAnalyticsService.track).not.toHaveBeenCalled();
  });

  it("records suspended routine turns separately and carries the pending decision into the transaction port", async () => {
    const records: RecordedAudit[] = [];
    const auditService = {
      record: vi.fn(async (event: RecordedAudit) => {
        records.push(event);
      }),
      logRecorded: vi.fn((event: RecordedAudit) => {
        records.push(event);
      }),
      updateChatAnswerSuggestions: vi.fn(async () => {}),
    } as unknown as AuditService;
    const conversationRepository = {
      touch: vi.fn(async () => {}),
    } as unknown as ConversationRepositoryPort;
    const messageRepository = {
      create: vi.fn(async () => ({ id: "assistant_msg_separate_write" })),
    } as unknown as MessageRepositoryPort;
    const productAnalyticsService = {
      track: vi.fn(async () => null),
    };
    const assistantTurnPersistence: AssistantTurnPersistencePort = {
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
    const lifecycle = new ChatTurnLifecycle(
      conversationRepository,
      messageRepository,
      auditService,
      productAnalyticsService,
      undefined,
      assistantTurnPersistence,
    );
    const pendingDecisionTransition = {
      handle: "pd_1",
      conversationId: "conv_1",
      sessionId: "conv_1",
      workspaceId: "workspace_1",
      agentId: "agent_1",
      routineId: "routine_1",
      stepId: "approve_step",
      reason: "approval_required",
      options: [{ id: "approve", label: "Approve" }],
      deciderScope: { kind: "workspace_member" },
      contentHash: "hash_1",
      deadline: null,
    };

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: session(),
      presentation: {
        ...presentation(),
        grounding: "degraded",
        groundingSummary: {
          protocolVersion: 2,
          parseStatus: "valid_v2",
          verdict: "degraded",
          claimCount: 2,
          sourcedClaimCount: 1,
          unsourcedClaimCount: 1,
          invalidSourceCount: 0,
          assertionMismatch: false,
        },
        groundingDiagnostics: {
          parseStatus: "valid_v2",
          claimCount: 2,
          sourcedClaimCount: 1,
          unsourcedClaimCount: 1,
          invalidSourceCount: 0,
          assertionMismatch: false,
          eligibleSegmentCount: 1,
          implicitMatchCount: 0,
          explicitlyAssertedCount: 1,
        },
      },
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
      routineStateTransition: {
        kind: "save",
        state: {
          sessionId: "conv_1",
          routineId: "routine_1",
          path: ["approve_step"],
          variables: {},
          status: "suspended",
        },
      },
      pendingDecisionTransition,
      suspended: true,
    });

    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.pendingDecisionTransition).toEqual(pendingDecisionTransition);
    expect(persisted.auditEvent.eventType).toBe("chat.suspended");
    expect(persisted.auditEvent.eventStatus).toBe("success");
    expect(persisted.auditEvent.metadata?.executionClass).toBe("durable_async");
    expect(records).toHaveLength(1);
    expect(records[0].eventType).toBe("chat.suspended");
    expect(productAnalyticsService.track).not.toHaveBeenCalled();
  });

  it("threads routine ownership handoff and audit through the transaction port", async () => {
    const records: RecordedAudit[] = [];
    const auditService = {
      record: vi.fn(async (event: RecordedAudit) => {
        records.push(event);
      }),
      logRecorded: vi.fn((event: RecordedAudit) => {
        records.push(event);
      }),
      updateChatAnswerSuggestions: vi.fn(async () => {}),
    } as unknown as AuditService;
    const conversationRepository = {
      touch: vi.fn(async () => {}),
    } as unknown as ConversationRepositoryPort;
    const messageRepository = {
      create: vi.fn(async () => ({ id: "assistant_msg_separate_write" })),
    } as unknown as MessageRepositoryPort;
    const assistantTurnPersistence: AssistantTurnPersistencePort = {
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
    const lifecycle = new ChatTurnLifecycle(
      conversationRepository,
      messageRepository,
      auditService,
      undefined,
      undefined,
      assistantTurnPersistence,
    );

    const completed = await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: session(),
      presentation: { ...presentation(), answer: "A person will help you from here." },
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
      actions: [{
        type: HANDOFF_NOTIFY_ACTION_TYPE,
        payload: {
          conversationId: "conv_1",
          workspaceId: "workspace_1",
          agentId: "agent_1",
          reason: "routine_handoff",
          routineId: "routine_1",
          stepId: "handoff",
        },
      }],
      ownershipHandoff: { reason: "routine_handoff", routineId: "routine_1", stepId: "handoff", collectedSlotCount: 2 },
    });

    expect(completed.response.answer).toBe("A person will help you from here.");
    // The channel delivering the reply learns why the turn handed off and how much the routine held.
    expect(completed.response.ownership).toEqual({ state: "human_owned", suppressed: false });
    expect(completed.response.handoff).toEqual({ reason: "routine_handoff", collectedSlotCount: 2 });
    expect(assistantTurnPersistence.completeAssistantTurn).toHaveBeenCalledOnce();
    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    // The slot count is the reply's to report; the hand-off that is stored carries none of it.
    expect(persisted.ownershipHandoff).toStrictEqual({
      reason: "routine_handoff",
      routineId: "routine_1",
      stepId: "handoff",
    });
    expect(persisted.actions?.[0]?.type).toBe(HANDOFF_NOTIFY_ACTION_TYPE);
    expect(persisted.ownershipAuditEvent).toMatchObject({
      eventType: "hitl.ownership",
      eventStatus: "success",
      metadata: {
        actor: { type: "system", source: "routine" },
        action: "handoff_requested",
        reason: "routine_handoff",
        conversationId: "conv_1",
        agentId: "agent_1",
        workspaceId: "workspace_1",
        routineId: "routine_1",
        stepId: "handoff",
      },
    });
    expect(persisted.ownershipAuditEvent?.metadata).not.toHaveProperty("collectedSlotCount");
    expect(records.map((record) => record.eventType)).toEqual(["chat.answer"]);
  });

  it("keeps normal assistant turns as chat.answer successes without pending decision transitions", async () => {
    const records: RecordedAudit[] = [];
    const auditService = {
      record: vi.fn(async (event: RecordedAudit) => {
        records.push(event);
      }),
      logRecorded: vi.fn((event: RecordedAudit) => {
        records.push(event);
      }),
      updateChatAnswerSuggestions: vi.fn(async () => {}),
    } as unknown as AuditService;
    const conversationRepository = {
      touch: vi.fn(async () => {}),
    } as unknown as ConversationRepositoryPort;
    const messageRepository = {
      create: vi.fn(async () => ({ id: "assistant_msg_separate_write" })),
    } as unknown as MessageRepositoryPort;
    const productAnalyticsService = {
      track: vi.fn(async () => null),
    };
    const assistantTurnPersistence: AssistantTurnPersistencePort = {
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
    const lifecycle = new ChatTurnLifecycle(
      conversationRepository,
      messageRepository,
      auditService,
      productAnalyticsService,
      undefined,
      assistantTurnPersistence,
    );

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: session(),
      presentation: {
        ...presentation(),
        grounding: "degraded",
        groundingSummary: {
          protocolVersion: 2,
          parseStatus: "valid_v2",
          verdict: "degraded",
          claimCount: 2,
          sourcedClaimCount: 1,
          unsourcedClaimCount: 1,
          invalidSourceCount: 0,
          assertionMismatch: false,
        },
        groundingDiagnostics: {
          parseStatus: "valid_v2",
          claimCount: 2,
          sourcedClaimCount: 1,
          unsourcedClaimCount: 1,
          invalidSourceCount: 0,
          assertionMismatch: false,
          eligibleSegmentCount: 1,
          implicitMatchCount: 0,
          explicitlyAssertedCount: 1,
        },
      },
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    const persisted = vi.mocked(assistantTurnPersistence.completeAssistantTurn).mock.calls[0][0];
    expect(persisted.pendingDecisionTransition).toBeUndefined();
    expect(persisted.auditEvent.eventType).toBe("chat.answer");
    expect(persisted.auditEvent.eventStatus).toBe("success");
    expect(persisted.assistantMessage.metadata).toMatchObject({
      groundingVerdict: "degraded",
      groundingProtocolVersion: 2,
      groundingDiagnostics: { claimCount: 2, unsourcedClaimCount: 1 },
    });
    expect(persisted.auditEvent.metadata).toMatchObject({
      groundingVerdict: "degraded",
      groundingProtocolVersion: 2,
      groundingDiagnostics: { claimCount: 2, unsourcedClaimCount: 1 },
    });
    expect(productAnalyticsService.track).toHaveBeenCalledOnce();
    expect(records[0].eventType).toBe("chat.answer");
  });

  it("does not commit a fallback clarification save when assistant message creation fails", async () => {
    const auditService = {
      record: vi.fn(async () => {}),
      updateChatAnswerSuggestions: vi.fn(async () => {}),
    } as unknown as AuditService;
    const conversationRepository = {
      touch: vi.fn(async () => {}),
    } as unknown as ConversationRepositoryPort;
    const messageRepository = {
      create: vi.fn(async () => {
        throw new Error("message write failed");
      }),
    } as unknown as MessageRepositoryPort;
    const commitClarificationState = vi.fn(async () => {});
    const lifecycle = new ChatTurnLifecycle(conversationRepository, messageRepository, auditService);

    await expect(lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
      clarificationTransition: {
        kind: "save",
        pending: {
          sessionId: "conv_1",
          source: "test_surface",
          candidates: [{ id: "a", label: "Alpha", confidence: 0.8, payload: { opaque: "a" } }],
          status: "pending",
          expiresAt: "2026-06-10T12:00:00.000Z",
        },
      },
      commitClarificationState,
    })).rejects.toThrow("message write failed");

    expect(commitClarificationState).not.toHaveBeenCalled();
  });

  it("fails a routine turn with a runtime-denied action before persisting a false success", async () => {
    const auditService = {
      record: vi.fn(async () => {}),
      logRecorded: vi.fn(() => {}),
      updateChatAnswerSuggestions: vi.fn(async () => {}),
    } as unknown as AuditService;
    const conversationRepository = {
      touch: vi.fn(async () => {}),
    } as unknown as ConversationRepositoryPort;
    const messageRepository = {
      create: vi.fn(async () => ({ id: "assistant_msg_separate_write" })),
    } as unknown as MessageRepositoryPort;
    const assistantTurnPersistence: AssistantTurnPersistencePort = {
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
    const actionOutbox: ChatActionOutboxPort = {
      enqueue: vi.fn(async () => ({ id: "action_1", duplicate: false })),
    };
    const commitRoutineState = vi.fn(async () => {});
    const commitClarificationState = vi.fn(async () => {});
    const logger = {
      warn: vi.fn(),
    };
    const lifecycle = new ChatTurnLifecycle(
      conversationRepository,
      messageRepository,
      auditService,
      undefined,
      actionOutbox,
      assistantTurnPersistence,
      new FakeActionCapabilityMap(new Map([
        ["contact.send", [capabilityNames.humanContact.request]],
        ["ticket.create", []],
      ])),
      new FakeCapabilityPolicy(new Set([capabilityNames.humanContact.request])),
      logger,
    );

    await expect(lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      actions: [
        { type: "contact.send", payload: { email: "alex@example.com" } },
        { type: "ticket.create", payload: { title: "Keep this one" } },
      ],
      routineStateTransition: { kind: "clear", sessionId: "conv_1" },
      commitRoutineState,
      clarificationTransition: {
        kind: "save",
        pending: {
          sessionId: "conv_1",
          source: "test_surface",
          candidates: [{ id: "a", label: "Alpha", confidence: 0.8, payload: {} }],
          status: "pending",
          expiresAt: "2026-06-10T12:00:00.000Z",
        },
      },
      commitClarificationState,
    })).rejects.toThrow("routine_action_authorization_denied");

    expect(assistantTurnPersistence.completeAssistantTurn).not.toHaveBeenCalled();
    expect(messageRepository.create).not.toHaveBeenCalled();
    expect(actionOutbox.enqueue).not.toHaveBeenCalled();
    expect(commitRoutineState).not.toHaveBeenCalled();
    expect(commitClarificationState).not.toHaveBeenCalled();
    expect(auditService.logRecorded).not.toHaveBeenCalled();
    expect(auditService.record).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      {
        workspaceId: "workspace_1",
        conversationId: "conv_1",
        actionType: "contact.send",
        reason: "capability_denied",
        capability: capabilityNames.humanContact.request,
      },
      "Routine action blocked by capability policy",
    );
  });

  it("enqueues an authorized action unchanged on the fallback outbox path", async () => {
    const records: RecordedAudit[] = [];
    const auditService = {
      record: vi.fn(async (event: RecordedAudit) => {
        records.push(event);
      }),
      updateChatAnswerSuggestions: vi.fn(async () => {}),
    } as unknown as AuditService;
    const conversationRepository = {
      touch: vi.fn(async () => {}),
    } as unknown as ConversationRepositoryPort;
    const messageRepository = {
      create: vi.fn(async () => ({ id: "assistant_msg_1" })),
    } as unknown as MessageRepositoryPort;
    const actionOutbox: ChatActionOutboxPort = {
      enqueue: vi.fn(async () => ({ id: "action_1", duplicate: false })),
    };
    const lifecycle = new ChatTurnLifecycle(
      conversationRepository,
      messageRepository,
      auditService,
      undefined,
      actionOutbox,
      undefined,
      new FakeActionCapabilityMap(new Map([
        ["contact.send", [capabilityNames.humanContact.request]],
      ])),
      new FakeCapabilityPolicy(),
    );

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      actions: [{ type: "contact.send", payload: { email: "alex@example.com" } }],
      clarificationTransition: {
        kind: "clear",
        sessionId: "conv_1",
        outcome: "resolved",
      },
      commitClarificationState: vi.fn(async () => {}),
    });

    expect(actionOutbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      type: "contact.send",
      payload: { email: "alex@example.com" },
      workspaceId: "workspace_1",
      accountId: "account_1",
      conversationId: "conv_1",
      idempotencyKey: expect.stringMatching(/^routine-action:conv_1:contact\.send:/),
    }));
    expect(records).toHaveLength(1);
  });

  it("records the notify skill an action names on the fallback outbox path", async () => {
    const actionOutbox: ChatActionOutboxPort = {
      enqueue: vi.fn(async () => ({ id: "action_1", duplicate: false })),
    };
    const lifecycle = new ChatTurnLifecycle(
      { touch: vi.fn(async () => {}) } as unknown as ConversationRepositoryPort,
      { create: vi.fn(async () => ({ id: "assistant_msg_1" })) } as unknown as MessageRepositoryPort,
      { record: vi.fn(async () => {}), updateChatAnswerSuggestions: vi.fn(async () => {}) } as unknown as AuditService,
      undefined,
      actionOutbox,
      undefined,
      new FakeActionCapabilityMap(new Map([
        ["completion.notify", [capabilityNames.humanContact.request]],
      ])),
      new FakeCapabilityPolicy(),
    );

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      actions: [{ type: "completion.notify", payload: { reason: "routine_completed" }, skillName: "notify_bookings" }],
    });

    expect(actionOutbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      type: "completion.notify",
      payload: { reason: "routine_completed" },
      skillName: "notify_bookings",
    }));
  });

  it("requests handoff ownership and records hitl audit on the fallback path", async () => {
    const records: RecordedAudit[] = [];
    const auditService = {
      record: vi.fn(async (event: RecordedAudit) => {
        records.push(event);
      }),
      updateChatAnswerSuggestions: vi.fn(async () => {}),
    } as unknown as AuditService;
    const conversationRepository = {
      touch: vi.fn(async () => {}),
    } as unknown as ConversationRepositoryPort;
    const messageRepository = {
      create: vi.fn(async (input) => ({ id: input.id ?? "assistant_msg_1" })),
    } as unknown as MessageRepositoryPort;
    const actionOutbox: ChatActionOutboxPort = {
      enqueue: vi.fn(async () => ({ id: "action_1", duplicate: false })),
    };
    const conversationOwnershipRepository = {
      requestHandoff: vi.fn(async () => ({
        record: {
          conversationId: "conv_1",
          workspaceId: "workspace_1",
          state: "human_owned" as const,
          ownerAccountId: null,
          ownerUserId: null,
          ownerProfile: null,
          ownerStoredLabel: null,
          reason: "routine_handoff" as const,
          version: 1,
          takenOverAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        changed: true,
      })),
    };
    const lifecycle = new ChatTurnLifecycle(
      conversationRepository,
      messageRepository,
      auditService,
      undefined,
      actionOutbox,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      conversationOwnershipRepository,
    );

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: session(),
      presentation: { ...presentation(), answer: "A person will help you from here." },
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
      actions: [{
        type: HANDOFF_NOTIFY_ACTION_TYPE,
        payload: {
          conversationId: "conv_1",
          workspaceId: "workspace_1",
          agentId: "agent_1",
          reason: "routine_handoff",
          routineId: "routine_1",
          stepId: "handoff",
        },
      }],
      ownershipHandoff: { reason: "routine_handoff", routineId: "routine_1", stepId: "handoff" },
    });

    expect(actionOutbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      type: HANDOFF_NOTIFY_ACTION_TYPE,
      idempotencyKey: expect.stringMatching(/^routine-action:conv_1:handoff\.notify:/),
    }));
    expect(conversationOwnershipRepository.requestHandoff).toHaveBeenCalledWith({
      conversationId: "conv_1",
      workspaceId: "workspace_1",
      reason: "routine_handoff",
    });
    expect(records.map((record) => record.eventType)).toEqual(["chat.answer", "hitl.ownership"]);
    expect(records[1]).toMatchObject({
      eventType: "hitl.ownership",
      metadata: {
        action: "handoff_requested",
        routineId: "routine_1",
        stepId: "handoff",
      },
    });
  });

  it("commits clarification state on the fallback path after the assistant message", async () => {
    const order: string[] = [];
    const auditService = {
      record: vi.fn(async () => {
        order.push("audit");
      }),
      updateChatAnswerSuggestions: vi.fn(async () => {}),
    } as unknown as AuditService;
    const conversationRepository = {
      touch: vi.fn(async () => {
        order.push("touch");
      }),
    } as unknown as ConversationRepositoryPort;
    const messageRepository = {
      create: vi.fn(async () => {
        order.push("message");
        return { id: "assistant_msg_1" };
      }),
    } as unknown as MessageRepositoryPort;
    const actionOutbox: ChatActionOutboxPort = {
      enqueue: vi.fn(async () => {
        order.push("action");
        return { id: "action_1", duplicate: false };
      }),
    };
    const commitClarificationState = vi.fn(async () => {
      order.push("clarification");
    });
    const lifecycle = new ChatTurnLifecycle(
      conversationRepository,
      messageRepository,
      auditService,
      undefined,
      actionOutbox,
    );

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      accountId: "account_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      actions: [{ type: "contact.send", payload: { email: "alex@example.com" } }],
      clarificationTransition: {
        kind: "save",
        pending: {
          sessionId: "conv_1",
          source: "test_surface",
          candidates: [{ id: "a", label: "Alpha", confidence: 0.8, payload: {} }],
          status: "pending",
          expiresAt: "2026-06-10T12:00:00.000Z",
        },
      },
      commitClarificationState,
    });

    expect(commitClarificationState).toHaveBeenCalledOnce();
    expect(order.slice(0, 3)).toEqual(["action", "message", "clarification"]);
  });

  it("persists a turnTrace envelope with the retrieval activity trace as a leaf on the dispatch stage", async () => {
    const { lifecycle, records } = harness();

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    expect(records).toHaveLength(1);
    const turnTrace = records[0].metadata.turnTrace as {
      version: number;
      spine: { traceId: string; stages: Array<{ kind: string; subTrace?: any }> };
    };
    expect(turnTrace.version).toBe(TURN_TRACE_ENVELOPE_VERSION);
    expect(turnTrace.spine.stages.map((stage: any) => stage.kind)).toEqual([
      "gather",
      "skill_dispatch",
      "compose",
    ]);

    const dispatchStage = turnTrace.spine.stages.find((stage: any) => stage.kind === "skill_dispatch");
    expect(dispatchStage).toBeDefined();
    if (!dispatchStage) {
      throw new Error("missing dispatch stage");
    }
    expect(dispatchStage.subTrace.namespace).toBe("retrieval");
    expect(dispatchStage.subTrace.version).toBe(1);
    // The leaf is the FINALIZED activity trace (answer-outcome stage appended), keyed off trace_1.
    expect(dispatchStage.subTrace.payload.traceId).toBe("trace_1");
    expect(dispatchStage.subTrace.payload.stages.length).toBeGreaterThan(0);
  });

  it("retains the legacy activityTrace key but no longer writes conversationEngine.trace", async () => {
    const { lifecycle, records } = harness();

    await lifecycle.completeAssistantTurn({
      workspaceId: "workspace_1",
      session: session(),
      presentation: presentation(),
      requestReceivedAt: Date.now(),
      answerStartedAt: Date.now(),
      stream: false,
      engineTrace: engineTrace(),
    });

    const metadata = records[0].metadata as {
      activityTrace?: { traceId: string };
      conversationEngine?: unknown;
      turnTrace?: { spine?: { traceId?: string } };
    };
    // Legacy flat trace is still written (history + live text diagnostics read it).
    expect(metadata.activityTrace?.traceId).toBe("trace_1");
    // The raw spine now lives only in the envelope; the dead audit key is gone.
    expect(metadata.conversationEngine).toBeUndefined();
    expect(metadata.turnTrace?.spine?.traceId).toBe("conversation-turn-1");
  });

  describe("recordSupersession", () => {
    it("records an accountable chat.answer event keyed to the user message, distinct from a failure", async () => {
      const { lifecycle, records, conversationRepository } = harness();
      const supersededBy = new ChatTurnSupersededError("conv_1", "routing");

      await lifecycle.recordSupersession(
        { workspaceId: "workspace_1", accountId: "account_1", stream: false },
        session(),
        undefined,
        supersededBy,
      );

      expect(records).toHaveLength(1);
      const [event] = records;
      expect(event.eventType).toBe("chat.answer");
      // A supersession is a normal user interruption, not an error: it must never be
      // recorded as "failure", or Activity/health surfaces reading eventStatus would
      // count a user typing a follow-up as an assistant error.
      expect(event.eventStatus).toBe("cancelled");
      expect(event.eventStatus).not.toBe("failure");
      expect(event.metadata).toMatchObject({
        conversationId: "conv_1",
        userMessageId: "msg_1",
        stream: false,
        supersededStage: "routing",
      });
      expect(event.metadata.assistantMessageId).toBeUndefined();
      // No error text: this event records an interruption, not a diagnostic.
      expect(event.metadata.errorMessage).toBeUndefined();
      // No assistant message exists yet for this turn, so the conversation's
      // updated_at is left alone (mirrors recordFailure's touch guard).
      expect(conversationRepository.touch).not.toHaveBeenCalled();
    });

    it("touches the conversation when an assistant message already exists for the superseded turn", async () => {
      const { lifecycle, records, conversationRepository } = harness();
      const supersededBy = new ChatTurnSupersededError("conv_1", "persisting");

      await lifecycle.recordSupersession(
        { workspaceId: "workspace_1", stream: true },
        session(),
        "assistant_msg_partial",
        supersededBy,
      );

      expect(conversationRepository.touch).toHaveBeenCalledWith("conv_1", "workspace_1");
      expect(records[0].metadata).toMatchObject({
        assistantMessageId: "assistant_msg_partial",
        supersededStage: "persisting",
        stream: true,
      });
    });

    it("deletes the user message a newer input replaced before the turn emitted, and still names it in the audit", async () => {
      const { lifecycle, records, messageRepository } = harness();
      const supersededBy = new ChatTurnSupersededError("conv_1", "routing", { replacedByNewerInput: true });

      await lifecycle.recordSupersession({ workspaceId: "workspace_1", stream: true }, session(), undefined, supersededBy);

      expect(messageRepository.deleteUserMessage).toHaveBeenCalledWith({
        workspaceId: "workspace_1",
        conversationId: "conv_1",
        messageId: "msg_1",
      });
      expect(records[0].metadata).toMatchObject({ userMessageId: "msg_1", userMessageDiscarded: true });
    });

    it("keeps the user message when the newer turn does not replace the input, or the turn had started emitting", async () => {
      const { lifecycle, records, messageRepository } = harness();

      // An operator approving a routine gate starts a default-mode turn on the same conversation.
      await lifecycle.recordSupersession(
        { workspaceId: "workspace_1", stream: true },
        session(),
        undefined,
        new ChatTurnSupersededError("conv_1", "routing", { replacedByNewerInput: false }),
      );
      await lifecycle.recordSupersession(
        { workspaceId: "workspace_1", stream: true },
        session(),
        undefined,
        new ChatTurnSupersededError("conv_1", "persisting", { afterEmission: true, replacedByNewerInput: true }),
      );

      expect(messageRepository.deleteUserMessage).not.toHaveBeenCalled();
      expect(records.map((record) => record.metadata.userMessageDiscarded)).toEqual([undefined, undefined]);
      expect(records.map((record) => record.metadata.userMessageId)).toEqual(["msg_1", "msg_1"]);
    });

    describe("through the transactional persistence port", () => {
      const replaced = () => new ChatTurnSupersededError("conv_1", "routing", { replacedByNewerInput: true });

      const withPort = (discard: NonNullable<AssistantTurnPersistencePort["discardReplacedUserMessage"]>) => {
        const base = harness();
        const logger = { warn: vi.fn() };
        const port: AssistantTurnPersistencePort = {
          completeAssistantTurn: vi.fn(),
          discardReplacedUserMessage: vi.fn(discard),
        };
        const lifecycle = new ChatTurnLifecycle(
          base.conversationRepository,
          base.messageRepository,
          base.auditService,
          undefined,
          undefined,
          port,
          undefined,
          undefined,
          logger,
        );
        return { ...base, lifecycle, port, logger };
      };

      it("deletes the replaced user message and records its cancelled event in one call", async () => {
        const { lifecycle, port, auditService, messageRepository } = withPort(async () => true);

        await lifecycle.recordSupersession({ workspaceId: "workspace_1", stream: true }, session(), undefined, replaced());

        expect(port.discardReplacedUserMessage).toHaveBeenCalledWith({
          workspaceId: "workspace_1",
          conversationId: "conv_1",
          messageId: "msg_1",
          auditEvent: expect.objectContaining({
            eventType: "chat.answer",
            eventStatus: "cancelled",
            metadata: expect.objectContaining({ userMessageId: "msg_1", userMessageDiscarded: true }),
          }),
        });
        expect(messageRepository.deleteUserMessage).not.toHaveBeenCalled();
        expect(auditService.record).not.toHaveBeenCalled();
        expect(auditService.logRecorded).toHaveBeenCalledWith(expect.objectContaining({ eventStatus: "cancelled" }));
      });

      it("keeps the message and records the cancelled event alone when the discard transaction fails", async () => {
        const { lifecycle, records, logger, messageRepository } = withPort(async () => {
          throw new Error("audit insert failed");
        });

        await lifecycle.recordSupersession({ workspaceId: "workspace_1", stream: true }, session(), undefined, replaced());

        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ conversationId: "conv_1", errorType: "Error" }),
          "Superseded user message could not be discarded",
        );
        expect(messageRepository.deleteUserMessage).not.toHaveBeenCalled();
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({ eventStatus: "cancelled", metadata: { userMessageId: "msg_1" } });
        expect(records[0]?.metadata).not.toHaveProperty("userMessageDiscarded");
      });

      it("records the cancelled event alone when the message is already gone", async () => {
        const { lifecycle, records } = withPort(async () => false);

        await lifecycle.recordSupersession({ workspaceId: "workspace_1", stream: true }, session(), undefined, replaced());

        expect(records).toHaveLength(1);
        expect(records[0]?.metadata).not.toHaveProperty("userMessageDiscarded");
      });
    });

    describe("a reply a newer input cut off while it streamed", () => {
      const cutMidReply = () => new ChatTurnSupersededError("conv_1", "persisting", { afterEmission: true, replacedByNewerInput: true });
      // The caller heard both sentences and part of a third that reached the runtime.
      const heardPart = {
        text: "We open at **nine** on weekdays [[1]]. Saturdays at ten.[[2]] ",
        heardCharacterCount: 58,
        spokenCharacterCount: 70,
        auditEvent: { eventType: "voice.reply_interrupted", metadata: { heardCharacterCount: 58, spokenCharacterCount: 70, partial: true } },
      };
      const storedPart = {
        conversationId: "conv_1",
        workspaceId: "workspace_1",
        role: "assistant",
        content: "We open at **nine** on weekdays. Saturdays at ten.",
        interruption: { heardCharacterCount: 58, spokenCharacterCount: 70, partial: true },
      };

      const withStore = (store: CutReplyStore["storeCutReply"] = async () => {}) => {
        const base = harness();
        const logger = { warn: vi.fn() };
        const published: Array<{ workspaceId: string; changeKinds: readonly string[] }> = [];
        const cutReplyStore = { storeCutReply: vi.fn(store) };
        const lifecycle = new ChatTurnLifecycle(
          base.conversationRepository,
          base.messageRepository,
          base.auditService,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          logger,
          undefined,
          undefined,
          undefined,
          undefined,
          { enqueue: (workspaceId, changeKinds) => { published.push({ workspaceId, changeKinds }); return { accepted: true, coalesced: false }; } },
          cutReplyStore,
        );
        return { ...base, lifecycle, cutReplyStore, logger, published };
      };

      it("stores the heard part with its cancelled event and the channel's record of the cut in one call, then tells live views", async () => {
        const { lifecycle, cutReplyStore, auditService, messageRepository, published } = withStore();
        const deliveredReply = vi.fn(() => heardPart);

        const stored = await lifecycle.recordSupersession(
          { workspaceId: "workspace_1", accountId: "account_1", stream: true, deliveredReply },
          session(),
          undefined,
          cutMidReply(),
        );

        expect(deliveredReply).toHaveBeenCalledTimes(1);
        expect(stored).toEqual(expect.any(String));
        // The composer's citation markers go, as they go from every stored answer; the markdown stays.
        expect(cutReplyStore.storeCutReply).toHaveBeenCalledWith({
          workspaceId: "workspace_1",
          conversationId: "conv_1",
          assistantMessage: { ...storedPart, id: stored },
          auditEvents: [
            expect.objectContaining({
              eventType: "chat.answer",
              eventStatus: "cancelled",
              metadata: expect.objectContaining({ userMessageId: "msg_1", assistantMessageId: stored, partialReplyStored: true, supersededStage: "persisting" }),
            }),
            {
              accountId: "account_1",
              workspaceId: "workspace_1",
              eventType: "voice.reply_interrupted",
              eventStatus: "success",
              metadata: { heardCharacterCount: 58, spokenCharacterCount: 70, partial: true, conversationId: "conv_1", assistantMessageId: stored },
            },
          ],
        });
        expect(messageRepository.create).not.toHaveBeenCalled();
        expect(auditService.record).not.toHaveBeenCalled();
        expect(auditService.logRecorded).toHaveBeenCalledTimes(2);
        expect(published).toEqual([{ workspaceId: "workspace_1", changeKinds: ["conversation.turn_committed"] }]);
      });

      it("marks the heard part when the visitor's message answered a sensitive field (#1543)", async () => {
        const { lifecycle, cutReplyStore } = withStore();
        const base = session();
        const sensitiveSession = { ...base, userMessage: { ...base.userMessage, metadata: { sensitiveSlotKeys: ["injury"] } } } as PreparedSession;

        await lifecycle.recordSupersession(
          { workspaceId: "workspace_1", accountId: "account_1", stream: true, deliveredReply: () => heardPart },
          sensitiveSession,
          undefined,
          cutMidReply(),
        );

        const stored = vi.mocked(cutReplyStore.storeCutReply).mock.calls[0]?.[0];
        expect(stored?.assistantMessage.metadata).toEqual({ sensitiveSlotKeys: ["injury"] });
      });

      it("stores nothing when none of the reply reached the listener, or what did holds no text", async () => {
        const { lifecycle, records, cutReplyStore } = withStore();

        for (const part of [null, { text: " [[1]] ", heardCharacterCount: 0, spokenCharacterCount: 0 }]) {
          await expect(lifecycle.recordSupersession(
            { workspaceId: "workspace_1", stream: true, deliveredReply: () => part },
            session(),
            undefined,
            cutMidReply(),
          )).resolves.toBeUndefined();
        }

        expect(cutReplyStore.storeCutReply).not.toHaveBeenCalled();
        expect(records.map((record) => record.metadata.assistantMessageId)).toEqual([undefined, undefined]);
        expect(records.map((record) => record.metadata.partialReplyStored)).toEqual([undefined, undefined]);
      });

      it("asks the channel nothing for a turn cut off before it emitted, one whose reply is stored, one that returns a draft, or a host with no store", async () => {
        const { lifecycle, cutReplyStore } = withStore();
        const deliveredReply = vi.fn(() => heardPart);

        await lifecycle.recordSupersession(
          { workspaceId: "workspace_1", stream: true, deliveredReply },
          session(),
          undefined,
          new ChatTurnSupersededError("conv_1", "rendering", { replacedByNewerInput: true }),
        );
        await lifecycle.recordSupersession({ workspaceId: "workspace_1", stream: true, deliveredReply }, session(), "assistant_msg_0", cutMidReply());
        await lifecycle.recordSupersession(
          { workspaceId: "workspace_1", stream: true, executionMode: "review", deliveredReply },
          session(),
          undefined,
          cutMidReply(),
        );
        await harness().lifecycle.recordSupersession({ workspaceId: "workspace_1", stream: true, deliveredReply }, session(), undefined, cutMidReply());

        expect(deliveredReply).not.toHaveBeenCalled();
        expect(cutReplyStore.storeCutReply).not.toHaveBeenCalled();
      });

      it("names the stored reply to its caller before a step after the store can throw, so a cut seen then stores no second part", async () => {
        const { lifecycle: cutLifecycle, cutReplyStore } = withStore();
        const auditService = { record: vi.fn(async () => {}), logRecorded: vi.fn(() => { throw new Error("log sink gone"); }) } as unknown as AuditService;
        const assistantTurnPersistence: AssistantTurnPersistencePort = {
          completeAssistantTurn: vi.fn(async (input) => ({
            message: { id: input.assistantMessage.id!, conversationId: "conv_1", workspaceId: "workspace_1", role: "assistant" as const, content: input.assistantMessage.content, createdAt: new Date() },
            committedFacts: { insertedActionTypes: [], decisionCreated: false, ownershipChanged: false },
          })),
        };
        const lifecycle = new ChatTurnLifecycle(
          { touch: vi.fn(async () => {}) } as unknown as ConversationRepositoryPort,
          { create: vi.fn() } as unknown as MessageRepositoryPort,
          auditService,
          undefined,
          undefined,
          assistantTurnPersistence,
        );
        let storedId: string | undefined;

        await expect(lifecycle.completeAssistantTurn({
          workspaceId: "workspace_1",
          session: session(),
          presentation: presentation(),
          requestReceivedAt: Date.now(),
          answerStartedAt: Date.now(),
          stream: true,
          onReplyStored: (id) => { storedId = id; },
        })).rejects.toThrow("log sink gone");
        expect(storedId).toEqual(expect.any(String));

        // The turn's cancellation path now sees a reply and keeps no cut-off part.
        await cutLifecycle.recordSupersession({ workspaceId: "workspace_1", stream: true, deliveredReply: () => heardPart }, session(), storedId, cutMidReply());
        expect(cutReplyStore.storeCutReply).not.toHaveBeenCalled();
      });

      it("records the cancelled event alone, and warns, when the part cannot be stored", async () => {
        const { lifecycle, records, logger } = withStore(async () => {
          throw new Error("insert failed");
        });

        const stored = await lifecycle.recordSupersession(
          { workspaceId: "workspace_1", stream: true, deliveredReply: () => heardPart },
          session(),
          undefined,
          cutMidReply(),
        );

        expect(stored).toBeUndefined();
        expect(logger.warn).toHaveBeenCalledWith(
          { workspaceId: "workspace_1", conversationId: "conv_1", errorType: "Error" },
          "The part of a cut-off reply could not be stored",
        );
        expect(records).toHaveLength(1);
        expect(records[0]?.metadata).toMatchObject({ userMessageId: "msg_1" });
        expect(records[0]?.metadata.assistantMessageId).toBeUndefined();
        expect(records[0]?.metadata).not.toHaveProperty("partialReplyStored");
      });
    });

    it("falls back to the input conversationId when no turn was prepared yet", async () => {
      const { lifecycle, records, conversationRepository } = harness();
      const supersededBy = new ChatTurnSupersededError("conv_pending", "waiting");

      await lifecycle.recordSupersession(
        { workspaceId: "workspace_1", conversationId: "conv_pending", stream: false },
        null,
        undefined,
        supersededBy,
      );

      expect(records[0].metadata).toMatchObject({
        conversationId: "conv_pending",
        supersededStage: "waiting",
      });
      expect(records[0].metadata.userMessageId).toBeUndefined();
      expect(conversationRepository.touch).not.toHaveBeenCalled();
    });
  });

  describe("recordFailure — conversation-erasure race", () => {
    /**
     * The real `AuditService`, backed by an in-memory repository whose `conversationExists`
     * stands in for the Postgres lock a live erasure holds on the conversation row (see
     * `AuditEventRepository.createIfConversationLive`). Using the real service, not a mock,
     * exercises the actual skip decision `recordFailure` depends on.
     */
    const liveConversationHarness = () => {
      const auditRepository = new InMemoryAuditEventRepository();
      const auditService = createAuditService(auditRepository);
      const conversationRepository = { touch: vi.fn(async () => {}) } as unknown as ConversationRepositoryPort;
      const messageRepository = {} as unknown as MessageRepositoryPort;
      const lifecycle = new ChatTurnLifecycle(conversationRepository, messageRepository, auditService);
      return { lifecycle, auditRepository };
    };

    const chatAnswerEvents = (auditRepository: InMemoryAuditEventRepository) =>
      auditRepository.items.filter((event) => event.eventType === "chat.answer");

    it("records the chat.answer failure while its conversation still exists", async () => {
      const { lifecycle, auditRepository } = liveConversationHarness();

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        new Error("boom"),
      );

      const recorded = chatAnswerEvents(auditRepository);
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({ eventStatus: "failure", workspaceId: "workspace_1" });
      expect(recorded[0].metadata).toMatchObject({ conversationId: "conv_1" });
    });

    it("skips the chat.answer failure audit once its conversation has been erased", async () => {
      const { lifecycle, auditRepository } = liveConversationHarness();
      auditRepository.conversationExists = () => false;

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        new Error("boom"),
      );

      expect(chatAnswerEvents(auditRepository)).toHaveLength(0);
    });
  });

  describe("recordFailure — error reporting", () => {
    it("reports an unexpected (non-AppError) turn failure once, with its classification", async () => {
      const report = vi.fn().mockResolvedValue(undefined);
      const { lifecycle } = harness(undefined, { report });
      const error = Object.assign(new Error("Azure OpenAI chat failed"), { status: 404, code: "DeploymentNotFound" });

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        error,
        undefined,
        { kind: "model_unavailable", status: 404, code: "DeploymentNotFound" },
      );

      expect(report).toHaveBeenCalledOnce();
      expect(report).toHaveBeenCalledWith(expect.objectContaining({
        errorType: "chat.turn_failed",
        error,
        // Bounded, never the raw provider message — providerErrors.ts documents that a
        // provider's own error text can echo the customer's rejected prompt.
        message: "LLM provider call failed: model_unavailable",
        metadata: expect.objectContaining({
          workspaceId: "workspace_1",
          conversationId: "conv_1",
          failureKind: "model_unavailable",
          providerStatus: 404,
          providerCode: "DeploymentNotFound",
        }),
      }));
    });

    it("reports a turn whose database could not be reached as a database outage, with the turn's workspace", async () => {
      const report = vi.fn().mockResolvedValue(undefined);
      const { lifecycle } = harness(undefined, { report });
      const error = Object.assign(new DatabaseError("terminating connection due to administrator command", 0, "error"), { code: "57P01" });

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        error,
      );

      expect(report).toHaveBeenCalledOnce();
      expect(report).toHaveBeenCalledWith(expect.objectContaining({
        errorType: "database.unavailable",
        severity: "warn",
        error,
        message: "Database unavailable (server_unavailable): error [57P01]",
        metadata: expect.objectContaining({ workspaceId: "workspace_1", conversationId: "conv_1", stage: "chat.answer", reason: "server_unavailable" }),
      }));
    });

    it("reports a turn that found every pooled connection busy as an exhausted pool, at error level", async () => {
      const report = vi.fn().mockResolvedValue(undefined);
      const { lifecycle } = harness(undefined, { report });
      // pg-pool's own error when no pooled connection comes free within connectionTimeoutMillis.
      const error = new Error("timeout exceeded when trying to connect");

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        error,
      );

      expect(report).toHaveBeenCalledWith(expect.objectContaining({
        errorType: "database.pool_exhausted",
        severity: "error",
        message: "Database pool exhausted: Error",
        metadata: expect.objectContaining({ workspaceId: "workspace_1", conversationId: "conv_1" }),
      }));
    });

    it("passes no explicit message override when there is no provider classification (the raw error's own message stands)", async () => {
      const report = vi.fn().mockResolvedValue(undefined);
      const { lifecycle } = harness(undefined, { report });
      const error = new Error("some other unexpected failure");

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        error,
      );

      expect(report.mock.calls[0]?.[0].message).toBeUndefined();
    });

    it("never reports a client-facing AppError under 500 — an already-handled, expected outcome", async () => {
      const report = vi.fn().mockResolvedValue(undefined);
      const { lifecycle } = harness(undefined, { report });

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        new AppError(429, "usage_limit_exceeded", "Monthly message limit reached"),
      );

      expect(report).not.toHaveBeenCalled();
    });

    it("never reports a superseded turn (409, a client-facing outcome)", async () => {
      const report = vi.fn().mockResolvedValue(undefined);
      const { lifecycle } = harness(undefined, { report });

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        new ChatTurnSupersededError("conv_1", "rendering"),
      );

      expect(report).not.toHaveBeenCalled();
    });

    it("never reports a disconnect-abort turn despite its 500 status — an expected client-driven outcome", async () => {
      const report = vi.fn().mockResolvedValue(undefined);
      const { lifecycle } = harness(undefined, { report });

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        new ChatTurnDisconnectAbortError("conv_1", "rendering"),
      );

      expect(report).not.toHaveBeenCalled();
    });

    it("reports a platform misconfiguration (ProviderConfigurationError, AppError 503) — a platform fault, not a client outcome", async () => {
      const report = vi.fn().mockResolvedValue(undefined);
      const { lifecycle } = harness(undefined, { report });
      const error = new ProviderConfigurationError('No API key configured for provider "openai".', { kind: "missing_api_key" });

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        error,
      );

      expect(report).toHaveBeenCalledOnce();
      expect(report).toHaveBeenCalledWith(expect.objectContaining({ errorType: "chat.turn_failed", error }));
    });

    it("reports a normalized provider-credential rejection (AppError 503) — the same incident class as an undeployed model", async () => {
      const report = vi.fn().mockResolvedValue(undefined);
      const { lifecycle } = harness(undefined, { report });
      const normalized = normalizeProviderCredentialError({ status: 401, code: "invalid_api_key" });

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        normalized,
      );

      expect(report).toHaveBeenCalledOnce();
    });

    it("skips reporting for safe_test/review turns the same way it skips analytics", async () => {
      const report = vi.fn().mockResolvedValue(undefined);
      const { lifecycle } = harness(undefined, { report });

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false, executionMode: "safe_test" },
        null,
        undefined,
        new Error("boom"),
      );

      expect(report).not.toHaveBeenCalled();
    });

    it("never fails turn-failure recording when the error reporter itself rejects", async () => {
      const report = vi.fn().mockRejectedValue(new Error("sink down"));
      const { lifecycle } = harness(undefined, { report });

      await expect(lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        new Error("boom"),
      )).resolves.toBeUndefined();
    });

    it("resolves without waiting for the error reporter — fire-and-forget, like every other caller", async () => {
      // A sink such as PostHog has no fetch timeout; awaiting report() here would hold
      // the turn's rethrow, the SSE response end, and the next turn's
      // waitForPredecessor lease hostage to a stalled network call.
      const report = vi.fn(() => new Promise<void>(() => {})); // never settles
      const { lifecycle } = harness(undefined, { report });

      await expect(lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        new Error("boom"),
      )).resolves.toBeUndefined();

      expect(report).toHaveBeenCalledOnce();
    });

    it("marks the error as reported before the reporter's own sink settles, so the HTTP layer's dedup holds without awaiting it", async () => {
      const sink = { name: "slow-sink", record: vi.fn(() => new Promise<void>(() => {})) }; // never settles
      const realErrorReportingService = new (await import("../../src/shared/errors/errorReportingService.js")).ErrorReportingService({
        enabled: true,
        environment: "test",
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as any,
        service: "radioso-api",
        sinks: [sink],
      });
      const { lifecycle } = harness(undefined, realErrorReportingService);
      const error = new Error("boom");

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        error,
      );

      expect(realErrorReportingService.wasReported(error)).toBe(true);
    });

    it("carries the classified failure kind on chat.failed analytics", async () => {
      const auditService = {
        record: vi.fn(async () => {}),
        recordForLiveConversation: vi.fn(async () => {}),
      } as unknown as AuditService;
      const conversationRepository = { touch: vi.fn(async () => {}) } as unknown as ConversationRepositoryPort;
      const messageRepository = {} as unknown as MessageRepositoryPort;
      const track = vi.fn(async () => null);
      const lifecycle = new ChatTurnLifecycle(
        conversationRepository,
        messageRepository,
        auditService,
        { track },
      );

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: false },
        null,
        undefined,
        { status: 429, code: "rate_limit_exceeded" },
        undefined,
        { kind: "rate_limited", status: 429, code: "rate_limit_exceeded" },
      );

      expect(track).toHaveBeenCalledWith(expect.objectContaining({
        eventName: "chat.failed",
        properties: expect.objectContaining({
          failureKind: "rate_limited",
          providerStatus: 429,
          providerCode: "rate_limit_exceeded",
          // Bounded, not the raw { status, code } object's own message (it has none here,
          // but a real provider error's text can echo the customer's rejected prompt).
          errorMessage: "LLM provider call failed: rate_limited",
        }),
      }));
    });

    it("names an unclassified failure on chat.failed analytics by class and code, never by its own message", async () => {
      const visitorWords = "my daughter has asthma and needs the ground floor room";
      const auditService = {
        record: vi.fn(async () => {}),
        recordForLiveConversation: vi.fn(async () => {}),
      } as unknown as AuditService;
      const conversationRepository = { touch: vi.fn(async () => {}) } as unknown as ConversationRepositoryPort;
      const messageRepository = {} as unknown as MessageRepositoryPort;
      const track = vi.fn(async (_event: { properties?: Record<string, unknown> }) => null);
      const lifecycle = new ChatTurnLifecycle(conversationRepository, messageRepository, auditService, { track });
      const cause = Object.assign(new Error(`relation lookup failed near "${visitorWords}"`), { code: "ECONNRESET" });

      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_1", stream: true },
        null,
        undefined,
        Object.assign(new AppError(500, "internal_error", `Could not answer "${visitorWords}"`), { cause }),
      );
      await lifecycle.recordFailure(
        { workspaceId: "workspace_1", conversationId: "conv_2", stream: false },
        null,
        undefined,
        new TypeError(`Cannot read properties of "${visitorWords}"`),
      );

      expect(JSON.stringify(track.mock.calls)).not.toContain(visitorWords);
      expect(track.mock.calls.map(([event]) => event.properties?.errorMessage)).toEqual([
        "AppError [internal_error] caused by Error [ECONNRESET]",
        "TypeError",
      ]);
    });
  });
});
