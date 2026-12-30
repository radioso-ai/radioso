import type {
  ConversationEngine,
  ConversationRoutineDecisionResult,
  ConversationTrace,
  Routine,
  RoutineState,
} from "@radioso/conversation-contract";

import { CHAT_TURN_ROUTE } from "../../../shared/domain/chatTurnRoute.js";
import type { ConversationChannelPersonKeys } from "../../../shared/domain/channelPersonKey.js";
import { RETRIEVAL_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";
import type { ConversationRepositoryPort } from "../../../db/repositories/conversationRepository.js";
import type { MessageRepositoryPort } from "../../../shared/domain/messageRecord.js";
import type { PendingDecisionRecord } from "../../../db/repositories/pendingDecisionRepository.js";
import type { AgentRevisionRuntimeResolver, AgentService } from "../../agents/public.js";
import type { ApprovalResumeResult, ResumeRunner } from "../../approvals/public.js";
import type { ChatGateway } from "../contracts/chatGateway.js";
import type { ChatAnswerPresenter } from "./chatAnswerPresenter.js";
import { ChatAnswerSupport } from "./chatAnswerSupport.js";
import type { ChatTurnLifecycle } from "./chatTurnLifecycle.js";
import type { ChatRoutineProvider } from "../contracts/routineProvider.js";
import type { ChatSessionPreparer, PreparedSession } from "./chatSessionPreparer.js";
import { routineEndingEffectsForTurn } from "./routineEndingEffects.js";
import { RoutineChatModelGateway } from "./routines/routineChatModelGateway.js";
import {
  createRoutineGroundedAnswerRenderer,
  presentRoutineRenderableAnswer,
} from "./routines/routineGroundedAnswerRenderer.js";
import type { RoutinePresentingSteps } from "./routines/routinePresentingStepRenderer.js";
import { asksConsentField, type CapturedRoutineTransition } from "./routines/deferredRoutineStore.js";
import { routineRunEventFields } from "./routines/routineRunEvents.js";
import { routineAwaitingDecisionEffects } from "./routines/routinePendingDecision.js";
import { routineConsentTurnFacts } from "./routines/routineConsentTurn.js";
import { routineStepLookupPorts, withRoutineStepLookupStages } from "./routines/routineStepLookup.js";
import {
  buildChatTurnContext,
  toConversationAgentConfig,
  toPreparedStagedContext,
} from "./conversationContractMappers.js";
import { resolveContextForTurn } from "../../context-variables/public.js";
import {
  type ConversationTurnLease,
  type ConversationTurnRegistry,
  type ConversationTurnStage,
} from "./conversationTurnRegistry.js";
import {
  createModelCallTraceCollector,
  runWithModelCallTrace,
  type ModelCallTraceCollector,
} from "../../../shared/observability/tracing/modelCallTraceContext.js";
import type { TurnSkill } from "./turnOutcome.js";
import type { WorkspaceTimeZoneReader } from "../../retrieval/public.js";
import { turnChannelPersonKey } from "./turnChannelPersonKey.js";
import {
  recordedVisitorTimeZone,
  referenceTimeZoneTraceStage,
  resolveTurnReferenceTimeZone,
} from "./turnReferenceTimeZone.js";

export interface SuspendedRoutineReader {
  loadSuspended(input: { sessionId: string }): Promise<RoutineState | null>;
}

type ApprovalResumeTurnInput = Parameters<ResumeRunner["resume"]>[0];

interface ApprovalResumeTurnOptions {
  conversationRepository: Pick<ConversationRepositoryPort, "findByIdAndWorkspaceId">;
  messageRepository: Pick<MessageRepositoryPort, "listRecentByConversationId">;
  agentService?: Pick<AgentService, "resolve">;
  /** Projects the conversation's release over the agent, as a live turn does. */
  agentRevisionRuntimeResolver?: Pick<AgentRevisionRuntimeResolver, "resolvePinned">;
  chatGateway: ChatGateway;
  chatAnswerPresenter: ChatAnswerPresenter;
  chatAnswerSupport?: ChatAnswerSupport;
  /** Searches for a fact the step after the decision needs. */
  chatSessionPreparer: Pick<ChatSessionPreparer, "lookUpRetrieval">;
  metrics?: Pick<MetricsRegistry, "incrementCounter"> | null;
  turnSkills: TurnSkill[];
  /** Writes a routine step that shows a skill step's results after the decision (#1763). */
  presentingSteps?: RoutinePresentingSteps;
  conversationEngine: ConversationEngine;
  chatTurnLifecycle: Pick<ChatTurnLifecycle, "completeAssistantTurn">;
  conversationTurnRegistry: Pick<ConversationTurnRegistry, "start">;
  routineProvider?: ChatRoutineProvider;
  suspendedRoutineReader?: SuspendedRoutineReader;
  /** Read for the resumed turn's zone when the conversation recorded none. */
  workspaceTimeZones?: WorkspaceTimeZoneReader;
  /** The person the conversation's channel keeps, whom the resumed turn runs as. */
  channelPersonKeys?: ConversationChannelPersonKeys;
  detectResponseLanguage(input: {
    workspaceId: string;
    accountId?: string;
    query: string;
  }, session: PreparedSession): Promise<string | undefined>;
  logger?: Pick<AppLogger, "warn">;
}

interface ResumeCoordination {
  lease: ConversationTurnLease;
}

/** Owns the durable HITL decision-resume turn, including its lease and trace. */
/**
 * The routine state an approval resume commits. The decision is the turn's trigger, so the
 * routine carries on (parked at its next gate, perhaps) or ends, and an ending is kept as a
 * completed run (#1457). Anything else fails the resume, so the decision's transaction rolls
 * back and the decision stays pending, rather than wiping the routine (#1460).
 */
const approvalResumeTransition = (
  result: ConversationRoutineDecisionResult,
  routines: readonly Routine[] | undefined,
): CapturedRoutineTransition => {
  if (result.yielded) {
    throw new Error("approval_resume_yielded");
  }
  const keptState = result.nextState ?? (result.terminal ? result.completedState : undefined);
  if (!keptState) {
    throw new Error("approval_resume_without_routine_state");
  }
  return {
    kind: "save",
    state: keptState,
    ...asksConsentField(routines, keptState.routineId),
    ...routineRunEventFields(routines, keptState),
  };
};

export class ApprovalResumeTurn {
  private readonly answerSupport: ChatAnswerSupport;

  constructor(private readonly options: ApprovalResumeTurnOptions) {
    this.answerSupport = options.chatAnswerSupport ?? new ChatAnswerSupport();
  }

  async resume(
    input: ApprovalResumeTurnInput,
  ): Promise<ApprovalResumeResult> {
    const requestReceivedAt = Date.now();
    const coordination: ResumeCoordination = {
      lease: this.options.conversationTurnRegistry.start(input.record.conversationId),
    };
    try {
      await coordination.lease.waitForPredecessor();
      const modelCallTrace = createModelCallTraceCollector();
      return await runWithModelCallTrace(
        modelCallTrace,
        () => this.resumeWithinTrace(input, coordination, modelCallTrace, requestReceivedAt),
      );
    } catch (error) {
      let preferredError = error;
      try {
        this.checkTurnCancellation(coordination);
      } catch (cancellationError) {
        preferredError = cancellationError;
      }
      throw preferredError;
    } finally {
      coordination.lease.complete();
    }
  }

  asRunner(): ResumeRunner {
    return {
      resume: (input) => this.resume(input),
    };
  }

  private async resumeWithinTrace(
    input: ApprovalResumeTurnInput,
    coordination: ResumeCoordination,
    modelCallTrace: ModelCallTraceCollector,
    requestReceivedAt: number,
  ): Promise<ApprovalResumeResult> {
    if (!this.options.routineProvider || !this.options.suspendedRoutineReader) {
      throw new Error("approval_resume_routine_provider_missing");
    }
    if (!this.options.agentService) {
      throw new Error("approval_resume_agent_service_missing");
    }

    this.checkTurnCancellation(coordination, "preparing");
    let session = await this.prepareDecisionResumeSession(input.record);
    // A resumed routine renders its own reply, so it needs the same response-language guard
    // as every other turn — otherwise the renderer falls back to a weak hint and a routine
    // step authored in another language leaks through (issue #755).
    this.checkTurnCancellation(coordination, "routing");
    session = this.withResponseLanguage(session, await this.options.detectResponseLanguage({
      workspaceId: input.record.workspaceId,
      accountId: input.decidedBy,
      query: session.userMessage.content,
    }, session));
    const suspendedState = await this.options.suspendedRoutineReader.loadSuspended({
      sessionId: input.record.sessionId,
    });
    session.routineStartMessageId = suspendedState?.startedMessageId;
    this.checkTurnCancellation(coordination, "routing");
    // Its own usage key: a resume usually reuses the suspending turn's user message, whose
    // routine calls metered under `routine_turn`, and a shared key drops usage (#1378).
    const modelGateway = new RoutineChatModelGateway(this.options.chatGateway, {
      workspaceContext: this.answerSupport.buildChatWorkspaceContext(session),
      usageContext: this.answerSupport.buildChatUsageContext(session, input.decidedBy, "routine_resume_turn"),
    });
    const routineTurnPorts = await this.options.routineProvider.forTurn({
      modelGateway,
      agentId: session.agent.id,
      agentRevisionId: session.conversation.agentRevisionId ?? undefined,
      workspaceId: session.conversation.workspaceId,
      accountId: input.decidedBy,
      pinnedRoutineIds: [input.record.routineId],
      ...(session.agent.authoredAgentSkills ? { conversationSkills: session.agent.authoredAgentSkills } : {}),
      approvalResume: input.approvalResume,
      responseLanguage: session.responseLanguage,
      groundedAnswerRenderer: createRoutineGroundedAnswerRenderer({
        session,
        accountId: input.decidedBy,
        responseLanguage: session.responseLanguage,
        turnSkills: this.options.turnSkills,
        presentingSteps: this.options.presentingSteps,
        chatAnswerPresenter: this.options.chatAnswerPresenter,
        // No coverage recorder: the decision is the turn's trigger, so no visitor question is counted.
        lookup: routineStepLookupPorts(session, {
          chatSessionPreparer: this.options.chatSessionPreparer, logger: this.options.logger, metrics: this.options.metrics,
        }),
      }),
      throwIfCancelled: () => this.checkTurnCancellation(coordination, "routing"),
      consent: routineConsentTurnFacts(session, session.responseLanguage),
    });
    this.checkTurnCancellation(coordination, "routing");
    if (!routineTurnPorts) {
      throw new Error("approval_resume_routine_ports_missing");
    }

    this.checkTurnCancellation(coordination, "routing");
    const answerStartedAt = Date.now();
    const result = await this.options.conversationEngine.resumeAwaitingDecision({
      agent: toConversationAgentConfig(session.agent),
      turn: buildChatTurnContext(session),
      sessionId: input.record.sessionId,
      decision: {
        handle: input.record.handle,
        optionId: input.optionId,
        ...(input.payload !== undefined ? { payload: input.payload } : {}),
        ...(input.skillDispatchIdempotencyKey
          ? { idempotencyKey: input.skillDispatchIdempotencyKey }
          : {}),
      },
      suspendedReader: {
        loadSuspended: async () => suspendedState,
      },
      routineRunner: routineTurnPorts.runner,
    });
    this.checkTurnCancellation(coordination, "rendering");

    if (!result.resumed) {
      throw new Error("approval_resume_suspended_state_missing");
    }

    const routineStateTransition = approvalResumeTransition(result, routineTurnPorts.routines);
    const presentation = presentRoutineRenderableAnswer(this.options.chatAnswerPresenter, result.response, {
      logger: this.options.logger,
      conversation: session.conversation,
    });
    const routineEnding = routineEndingEffectsForTurn({
      session,
      workspaceId: input.record.workspaceId,
      turn: { handoff: result.handoff, operatorNotice: result.operatorNotice, actions: result.actions },
    });
    // Parked at its next gate, the routine asks operators for that decision as a live turn does.
    const decisionEffects = routineAwaitingDecisionEffects({
      session,
      awaitingDecision: result.hostEffects?.awaitingDecision,
      routineStateTransition,
      actions: routineEnding.actions,
    });

    // The decision's transaction takes its id here, after every model call and skill dispatch: an
    // open one holds back the workspace event log. `commit` writes the resolution before the turn's
    // writes, which may open the same gate's next decision (#1460).
    const completed = await input.commit((transaction) => {
      this.beginTurnEmission(coordination);
      return this.options.chatTurnLifecycle.completeAssistantTurn({
        workspaceId: input.record.workspaceId,
        accountId: input.decidedBy,
        session,
        presentation,
        requestReceivedAt,
        answerStartedAt,
        stream: false,
        engineTrace: withRoutineStepLookupStages(
          result.trace ? conversationTraceWithRoutineTrace(session.turnTrace, result.trace) : session.turnTrace,
          session,
        ),
        modelCallTrace,
        actions: decisionEffects.actions,
        ownershipHandoff: routineEnding.ownershipHandoff,
        routineStateTransition,
        // Marks the resumed reply when the routine holds a sensitive value, as a live turn's is (#1543).
        routineReporter: routineTurnPorts.reporter,
        pendingDecisionTransition: decisionEffects.pendingDecisionTransition,
        // A walk on from the decision can show the next consent, or pass one the channel never asks.
        consentEvents: result.hostEffects?.consentEvents,
        suspended: Boolean(result.hostEffects?.awaitingDecision),
        additionalAuditEvent: {
          accountId: input.decidedBy,
          workspaceId: input.record.workspaceId,
          eventType: "hitl.decision",
          eventStatus: "success",
          metadata: {
            handle: input.record.handle,
            conversationId: input.record.conversationId,
            agentId: input.record.agentId,
            routineId: input.record.routineId,
            stepId: input.record.stepId,
            optionId: input.optionId,
          },
        },
        transaction,
      });
    });

    return {
      conversationId: input.record.conversationId,
      resumed: true,
      assistantMessageId: completed.assistantMessageId,
      postCommitReceipt: completed.postCommitReceipt,
      ...(completed.postCommitWake ? { postCommitWake: completed.postCommitWake } : {}),
    };
  }

  private checkTurnCancellation(
    coordination: ResumeCoordination,
    stage?: ConversationTurnStage,
  ): void {
    if (stage) {
      coordination.lease.setStage(stage);
    }
    coordination.lease.throwIfCancelled();
  }

  private beginTurnEmission(coordination: ResumeCoordination): void {
    coordination.lease.beginEmission();
  }

  private withResponseLanguage(
    session: PreparedSession,
    responseLanguage: string | undefined,
  ): PreparedSession {
    return { ...session, responseLanguage };
  }

  private async prepareDecisionResumeSession(record: PendingDecisionRecord): Promise<PreparedSession> {
    const conversation = await this.options.conversationRepository.findByIdAndWorkspaceId(
      record.conversationId,
      record.workspaceId,
    );
    if (!conversation || conversation.agentId !== record.agentId) {
      throw new Error("approval_resume_conversation_not_found");
    }
    const agent = await this.resolveConversationAgent(
      record,
      await this.options.agentService!.resolve(record.workspaceId, record.agentId),
      conversation.agentRevisionId,
    );
    const history = await this.options.messageRepository.listRecentByConversationId(
      record.workspaceId,
      record.conversationId,
      RETRIEVAL_BEHAVIOR.rewriteConversationContextMaxMessages,
    );
    const userMessage = [...history].reverse().find((message) => message.role === "user");
    if (!userMessage) {
      throw new Error("approval_resume_user_message_missing");
    }
    const retrieval = this.directDecisionResumeRetrieval(record, agent);
    // No visitor request is live on a resume, so the zone is the one the conversation last ran in,
    // then the workspace's: the routine reads the same "today" it was parked in.
    const referenceTimeZone = await resolveTurnReferenceTimeZone(this.options.workspaceTimeZones, {
      workspaceId: record.workspaceId,
      conversationTimeZone: recordedVisitorTimeZone(userMessage.metadata),
    });
    // Nothing live attests a person on a resume, so it is the one the conversation's channel keeps.
    const channelPersonKey = await turnChannelPersonKey(this.options.channelPersonKeys, { workspaceId: record.workspaceId }, conversation);
    const startedAt = new Date().toISOString();
    return {
      agent,
      conversation,
      channelPersonKey,
      history,
      retrieval,
      turnRoute: CHAT_TURN_ROUTE.DIRECT,
      turnFraming: { isIdentityQuestion: false },
      userMessage,
      effectiveQuery: userMessage.content,
      pageContext: null,
      referenceTimeZone,
      stagedContext: [toPreparedStagedContext(retrieval)],
      resolvedContext: resolveContextForTurn(null),
      turnTrace: {
        traceId: `approval-resume-${record.handle}`,
        startedAt,
        stages: [referenceTimeZoneTraceStage(referenceTimeZone, startedAt)],
        links: [],
      },
    };
  }

  /**
   * The agent as the conversation's release froze it, so the resumed routine runs that release's
   * skills and contact switch, not draft edits made while it waited for the decision. The release
   * id is the one stored on the conversation, never a caller's, so a Test Chat conversation pinned
   * to its candidate resumes on that candidate.
   */
  private async resolveConversationAgent(
    record: PendingDecisionRecord,
    agent: PreparedSession["agent"],
    agentRevisionId: string | null | undefined,
  ): Promise<PreparedSession["agent"]> {
    if (!agentRevisionId || !this.options.agentRevisionRuntimeResolver) {
      return agent;
    }
    const pinned = await this.options.agentRevisionRuntimeResolver.resolvePinned({
      workspaceId: record.workspaceId,
      agent,
      revisionId: agentRevisionId,
      allowCandidate: true,
    });
    return pinned.agent;
  }

  private directDecisionResumeRetrieval(
    record: PendingDecisionRecord,
    agent: PreparedSession["agent"],
  ): PreparedSession["retrieval"] {
    const now = new Date().toISOString();
    return {
      rewrittenQuery: "",
      contexts: [],
      systemPrompt: "",
      prompt: "",
      citations: [],
      responseIdentity: agent.name.trim() ? { name: agent.name.trim() } : null,
      responseSettings: {
        citationDisplayEnabled: false,
        suggestedQuestionsEnabled: agent.suggestedQuestionsEnabled,
        suggestedQuestionsCount: 0,
        customInstruction: agent.customInstruction,
        responseLanguagePolicy: "match_user_question",
        responseLanguage: agent.assistantDefaultLocale ?? undefined,
      },
      diagnostics: {
        execution: {
          surface: "assistant",
          path: "assistant_direct",
          retrievalInvoked: false,
        },
        rewriteStatus: "skipped",
        rerankStatus: "skipped",
        originalCandidateCount: 0,
        rewrittenCandidateCount: 0,
        lexicalCandidateCount: 0,
        normalizedCandidateCount: 0,
        finalContextCount: 0,
        retrievalSkipped: true,
        candidateFallbackApplied: false,
        fallbackApplied: false,
        rewriteEligible: false,
        rewriteRan: false,
        materialDisagreement: false,
        rewriteProposal: {
          rewrittenQuery: "",
          semanticQuery: "",
          lexicalQuery: "",
          responseLanguagePolicy: "match_user_question",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0,
        },
        triggerAnalysis: {
          status: "skipped_non_retrieval",
          consideredRules: [],
          matchedRuleIds: [],
          unmatchedRuleIds: [],
          matchCount: 0,
          matcherVersion: "approval_resume",
        },
      },
      trace: {
        traceId: `approval-resume-${record.handle}`,
        startedAt: now,
        completedAt: now,
        totalDurationMs: 0,
        stages: [],
        links: [],
      },
    };
  }
}

const conversationTraceWithRoutineTrace = (
  trace: ConversationTrace,
  routineTrace: NonNullable<Awaited<ReturnType<ConversationEngine["resumeAwaitingDecision"]>>["trace"]>,
): ConversationTrace => ({
  ...trace,
  stages: [
    ...trace.stages,
    {
      id: `routine-decision:${routineTrace.routineId}`,
      kind: "routine",
      status: "applied",
      startedAt: new Date().toISOString(),
      outputs: {
        routineId: routineTrace.routineId,
        filledSlotKeys: routineTrace.filledSlotKeys,
        steps: routineTrace.steps.map((step) => ({
          stepId: step.stepId,
          kind: step.kind,
          event: step.event,
        })),
      },
    },
  ],
});
