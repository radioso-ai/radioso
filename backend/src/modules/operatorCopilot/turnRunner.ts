import { randomUUID } from "node:crypto";

import type { AgenticCapabilityRunner, AgentTool, AgentTraceEvent } from "../../shared/agent-runtime/index.js";
import { isReportableFault, usageLimitExceeded } from "../../shared/domain/errors.js";
import type { AnswerUsageKind, UsageLimitPolicy, UsageLimitReservation } from "../../shared/domain/usageLimitPolicy.js";
import { setTraceAttributes, traceAsyncIterable } from "../../shared/observability/tracing/operations.js";
import {
  COPILOT_ALREADY_RECORDED,
  withCopilotActor,
  type CopilotActor,
  type CopilotAuditPort,
  type CopilotCurrentAuthorizationPort,
  type CopilotEntityReference,
  type CopilotMode,
  type CopilotPageContext,
  type CopilotProposalCard,
  type CopilotSseEvent,
  type CopilotSurface,
  type CopilotToolDescriptor,
  type CopilotTurnOutcome,
  type CopilotWorkspaceRouteKeyResolver,
} from "./contracts.js";
import { hasAllCopilotToolPermissions, hasCurrentCopilotToolPermissions, isCopilotToolInMode } from "./catalog.js";
import { collectCopilotContext, type CopilotContextContributor } from "./context/contributor.js";
import type { CopilotModeContribution, CopilotTurnMode } from "./contracts/onboardingAuthoring.js";
import { CopilotConflictError, CopilotNotFoundError } from "./errors.js";
import { copilotCardAfterAnswer, copilotCardFromTrace, settleCopilotCardAnswer, type CopilotCardAfterAnswer } from "./messageCards.js";
import { COPILOT_PROBE_BUDGET_PER_TURN_DEFAULT, createCopilotProbeBudget, meteredCopilotTool, type CopilotProbeBudget } from "./probeBudget.js";
import { proposalCardFromTrace } from "./proposalCard.js";
import type { ResolvedCopilotProposalContributions } from "./proposalContribution.js";
import type { CopilotConversation, CopilotRepositoryPort } from "./service.js";
import { mapCopilotTraceEvent, outcomeFromTerminatedReason } from "./sse.js";
import { copilotToolFailureCode, copilotToolRefusalOf, thrownErrorCode } from "./toolRefusal.js";
import type { CopilotStoredCard, CopilotThreadStore } from "./threadStore.js";
import { COPILOT_TURN_BUDGET } from "./turnBudget.js";
import { buildCopilotSystemPrompt, buildCopilotTurnInput, type CopilotAnsweredCardTurn } from "./turnPrompt.js";

const TITLE_MAX_LENGTH = 120;
// Bounded history keeps follow-up turns anchored without letting long copilot
// conversations grow the model context unboundedly (spec 104 edge case).
const HISTORY_MESSAGE_LIMIT = 12;
const HISTORY_MESSAGE_CHARS = 2_000;

type TurnActivity = Array<{ tool: string; outcome: "completed" | "failed"; entity?: CopilotEntityReference }>;

const DEFAULT_MODE: CopilotTurnMode = { mode: "default" };

/** What prices a turn in each mode: onboarding is free on every plan, bounded by its own turn cap. */
const MODE_USAGE: Readonly<Record<CopilotMode, AnswerUsageKind>> = { default: "copilot_turn", onboarding: "onboarding" };

export interface CopilotTurnInput {
  readonly workspaceId: string;
  readonly accountId: string;
  readonly operatorUserId: string;
  readonly surface: CopilotSurface;
  readonly conversationId: string | null;
  readonly message: string;
  readonly pageContext: CopilotPageContext;
  readonly permissions: ReadonlySet<string>;
  /** A click on a card in this conversation, settled before the model runs. */
  readonly cardAnswer?: { readonly cardId: string; readonly answer: unknown };
}

/** A turn the operator is told no (a busy or missing thread, a spent allowance, a bad card answer): the request's answer, not the span's failure. */
const isCopilotTurnRefusal = (error: unknown): boolean =>
  error instanceof CopilotConflictError || error instanceof CopilotNotFoundError || !isReportableFault(error);

export interface CopilotTurnRunnerDeps {
  readonly repository: CopilotRepositoryPort;
  readonly capabilityRunner: Pick<AgenticCapabilityRunner, "runStreaming">;
  readonly usageLimitPolicy: UsageLimitPolicy;
  readonly auditService: CopilotAuditPort;
  readonly workspaceRouteKeyResolver: CopilotWorkspaceRouteKeyResolver;
  readonly prompt: string;
  /** The section each mode adds between the system prompt and the context; the default mode has none. */
  readonly modePrompts?: Readonly<Partial<Record<CopilotMode, string>>>;
  /**
   * The onboarding mode: which turns run in it, the card types it registers (a card of any other
   * type is neither shown nor answered) and the block its turns read. Its tools are in `tools`.
   * Without it every turn runs in the default mode and no card is shown.
   */
  readonly mode?: Pick<CopilotModeContribution, "cards" | "modes" | "context">;
  /** The cards on Ray's messages and what the onboarding cap counts. Without it no card is shown and the cap is not enforced. */
  readonly threads?: CopilotThreadStore;
  readonly tools: ReadonlyArray<CopilotToolDescriptor>;
  /** Facts the runtime reads for Ray on every turn, so they hold in every answer. */
  readonly contextContributors?: ReadonlyArray<CopilotContextContributor>;
  /** Existing workspace authorization is mandatory for every protected Ray hook. */
  readonly currentAuthorization: CopilotCurrentAuthorizationPort;
  /** The assembled target-type set with the contributed adapters behind it, one input so the two cannot disagree. */
  readonly contributedProposals: ResolvedCopilotProposalContributions;
  /** Probe calls one turn may spend; see {@link COPILOT_PROBE_BUDGET_PER_TURN_DEFAULT}. */
  readonly probeBudgetPerTurn?: number;
  readonly now?: () => Date;
  /**
   * Records the owner error behind a reviewed MCP execution answered `uncertain`; the proposal and
   * its audit carry no error, so this is where support finds it.
   */
  readonly logger?: { warn(fields: Record<string, unknown>, message: string): void };
}

/**
 * One Ray turn, end to end: the conversation lock, the answer reservation, the context and tools
 * the model gets, the streamed events, and what the turn leaves behind. The service delegates here
 * so the turn loop reads top to bottom in one place.
 */
export class CopilotTurnRunner {
  constructor(private readonly deps: CopilotTurnRunnerDeps) {}

  async *run(input: CopilotTurnInput): AsyncGenerator<CopilotSseEvent> {
    yield* traceAsyncIterable({
      name: "copilot.turn",
      attributes: { "radioso.workspace_id": input.workspaceId, "copilot.surface": input.surface },
      createIterable: () => this.runInSpan(input),
      isRefusal: isCopilotTurnRefusal,
    });
  }

  private async *runInSpan(input: CopilotTurnInput): AsyncGenerator<CopilotSseEvent> {
    const conversation = await this.openConversation(input);
    if (conversation === "running") throw new CopilotConflictError();
    if (conversation === null) throw new CopilotNotFoundError();
    const turnId = randomUUID();
    const now = this.deps.now ?? (() => new Date());
    const startedAt = now();
    const { mode, reservation, answeredCard, modeEnded } = await this.admit(input, conversation.id);
    let terminalPersisted = false;
    const activity: TurnActivity = [];
    const labels = new Map(this.deps.tools.map((tool) => [tool.name, tool.uiLabel]));
    // One budget per turn, created here rather than per conversation: the operator reads the answer
    // and decides whether more verification is worth another turn. Denominated in replayed turns,
    // not in tool calls, because one call can replay several cases.
    const probeBudget = createCopilotProbeBudget(this.deps.probeBudgetPerTurn ?? COPILOT_PROBE_BUDGET_PER_TURN_DEFAULT);
    const descriptors = new Map(this.deps.tools.map((tool) => [tool.name, tool]));
    const entitiesByToolCall = new Map<string, CopilotEntityReference>();
    const proposals: CopilotProposalCard[] = [];
    const cardIds: string[] = [];
    const failures: TurnFailures = { thrown: new Map(), codes: [] };
    try {
      const priorTranscript = await this.buildPriorTranscript(conversation.id);
      const operatorMessage = await this.deps.repository.createMessage({ conversationId: conversation.id, role: "operator", content: input.message });
      if (answeredCard) await this.deps.threads?.recordCardAnswerMessage({ workspaceId: input.workspaceId, cardId: answeredCard.id, answerMessageId: operatorMessage.id });
      // Resolved after the operator message exists, not before: a tool that reads or records
      // through usage (document_search's retrieval pipeline) needs this turn's own message id on
      // its invocation context the same way the turn's own model calls already carry it.
      const tools = this.resolveTools({ ...input, copilotConversationId: conversation.id, copilotMessageId: operatorMessage.id }, { mode, answersCard: answeredCard !== null }, probeBudget, failures.thrown);
      await this.audit(input, {
        accountId: input.accountId,
        workspaceId: input.workspaceId,
        eventType: "copilot.turn.started",
        eventStatus: "success",
        metadata: { conversationId: conversation.id, turnId, mode: mode.mode },
      });
      yield { event: "conversation", data: { conversationId: conversation.id, turnId } };
      // The card the brief asks next comes with the reply to the one answered, so the interview never waits on Ray to ask for it.
      const nextCard = answeredCard ? await this.cardAfterAnswer(input, conversation.id, answeredCard) : null;
      if (nextCard?.placement === "shown") {
        cardIds.push(nextCard.view.cardId);
        yield { event: "card", data: nextCard.view };
      }
      const workspaceKey = await this.deps.workspaceRouteKeyResolver.resolveWorkspaceKey(input.workspaceId);
      const context = await collectCopilotContext(
        [...(this.deps.contextContributors ?? []), ...(this.deps.mode ? [this.deps.mode.context] : [])],
        { workspaceId: input.workspaceId, workspaceKey, permissions: input.permissions, conversationId: conversation.id, mode },
        (contributorId, error) => this.deps.logger?.warn({ err: error, contributorId, workspaceId: input.workspaceId }, "operator_copilot_context_contributor_failed"),
      );
      const stream = this.deps.capabilityRunner.runStreaming(
        {
          systemPrompt: buildCopilotSystemPrompt(this.deps.prompt, workspaceKey, context, this.deps.modePrompts?.[mode.mode] ?? null),
          userMessage: buildCopilotTurnInput(input.pageContext, priorTranscript, input.message, answeredCard ? answeredCardTurn(answeredCard.cardType, nextCard, modeEnded) : null),
          usageContext: {
            workspaceId: input.workspaceId,
            // Ray's own conversation and this turn's operator message -- never conversationId or
            // messageId, which are foreign-keyed to the assistant's conversations/messages and must
            // never hold a Ray id (see durableUsageEventRecorder.ts).
            copilotConversationId: conversation.id,
            copilotMessageId: operatorMessage.id,
            requestId: turnId,
            surface: "operator_copilot",
            attemptKey: "copilot_turn",
          },
          // The operator reads this answer, so a turn that gives up mid-loop still owes them a
          // sentence rather than a blank card.
          requireFinalMessage: true,
        },
        tools,
        COPILOT_TURN_BUDGET,
      );
      for await (const trace of stream.events) {
        if (trace.kind === "tool_call_validated") {
          const describedEntity = await this.describeActivityEntity(descriptors.get(trace.toolName), trace.input, input);
          if (describedEntity) entitiesByToolCall.set(trace.callId, describedEntity);
        }
        // The runtime suppresses a failed closing call so the run still ends on its own terms, but
        // the operator is left with a blank turn. Audited rather than only traced: the trace dies
        // with the request, and support otherwise cannot tell a failed recovery from a model that
        // said nothing. The error message only — never a prompt or a completion.
        if (trace.kind === "model_call_failed") {
          await this.audit(input, {
            accountId: input.accountId,
            workspaceId: input.workspaceId,
            eventType: "copilot.turn.recovery_failed",
            eventStatus: "failure",
            metadata: { conversationId: conversation.id, turnId, phase: trace.phase, error: trace.error },
          });
        }
        const event = mapCopilotTraceEvent(trace, labels, entitiesByToolCall);
        trackActivity(trace, labels, entitiesByToolCall, activity);
        const failure = copilotToolFailureCode(trace, failures.thrown);
        if (failure && failures.codes.length < TOOL_FAILURE_CODES_MAX) failures.codes.push(failure);
        if (event) yield event;
        const card = this.deps.threads && this.deps.mode
          ? await copilotCardFromTrace({ threads: this.deps.threads, cards: this.deps.mode.cards }, trace, { workspaceId: input.workspaceId, conversationId: conversation.id }, (error) => this.deps.logger?.warn({ err: error, workspaceId: input.workspaceId, conversationId: conversation.id }, "operator_copilot_card_present_failed"))
          : null;
        // A card goes on the turn's reply once, however often a tool hands it back.
        if (card && !cardIds.includes(card.cardId)) {
          cardIds.push(card.cardId);
          yield { event: "card", data: card };
        }
        const proposal = proposalCardFromTrace(trace, this.deps.contributedProposals.targetTypes);
        if (proposal) {
          proposals.push(proposal);
          yield { event: "proposal", data: { proposalId: proposal.id, targetType: proposal.targetType, targetLabel: proposal.targetLabel, summary: proposal.summary, ...(proposal.evidence ? { evidence: proposal.evidence } : {}), ...(proposal.removal ? { removal: true as const } : {}), ...(proposal.reach ? { reach: true as const } : {}), ...(proposal.presentation ? { presentation: proposal.presentation } : {}) } };
        }
      }
      const result = await stream.result;
      const outcome = outcomeFromTerminatedReason(result.terminatedReason);
      const reply = result.finalMessage ?? "";
      await this.persistTerminal(conversation, reply, outcome, activity, proposals, cardIds);
      terminalPersisted = true;
      await reservation.commit();
      await this.recordTerminal(input, { conversationId: conversation.id, turnId, mode }, outcome, startedAt, now(), activity, failures.codes);
      // The reply streams once, as the message a reload reads.
      if (reply.length > 0) yield { event: "chunk", data: { text: reply } };
      yield { event: "outcome", data: { status: outcome } };
    } catch {
      if (!terminalPersisted) {
        await this.persistTerminal(conversation, "", "failed", activity, proposals, cardIds);
        terminalPersisted = true;
        await reservation.commit();
        await this.recordTerminal(input, { conversationId: conversation.id, turnId, mode }, "failed", startedAt, now(), activity, failures.codes);
      }
      yield { event: "outcome", data: { status: "failed" } };
    } finally {
      if (!terminalPersisted) await reservation.release();
      await this.deps.repository.finishTurn({ id: conversation.id, workspaceId: input.workspaceId, operatorUserId: input.operatorUserId });
      yield { event: "done", data: {} };
    }
  }

  /**
   * What a turn settles before it streams: its mode, the onboarding cap and the answer reservation.
   * A card answer settles after the reservation, and an answer that ends the mode (the last card of
   * onboarding) decides the mode again: the closing turn runs in the mode the thread has now, with
   * that mode's tools and prompt. It stays priced as the onboarding turn it was admitted as, so the
   * reservation, the onboarding cap and the usage it commits agree.
   * A refusal here reaches the operator as the request's error, so the conversation is freed first;
   * a held lock would answer every later turn on it with a conflict.
   */
  private async admit(input: CopilotTurnInput, conversationId: string): Promise<{ mode: CopilotTurnMode; reservation: UsageLimitReservation; answeredCard: CopilotStoredCard | null; modeEnded: boolean }> {
    let reservation: UsageLimitReservation | null = null;
    try {
      const mode = this.deps.mode
        ? await this.deps.mode.modes.modeFor({ workspaceId: input.workspaceId, operatorUserId: input.operatorUserId, conversationId })
        : DEFAULT_MODE;
      setTraceAttributes({ "copilot.mode": mode.mode, "radioso.copilot_conversation_id": conversationId });
      if (mode.mode === "onboarding") await this.assertOnboardingRoom(input, conversationId, mode.threadIds);
      reservation = await this.deps.usageLimitPolicy.reserveAnswer({
        accountId: input.accountId,
        workspaceId: input.workspaceId,
        surface: "operator_copilot",
        usage: MODE_USAGE[mode.mode],
      });
      const answeredCard = input.cardAnswer ? await this.settleCardAnswer(input, conversationId, input.cardAnswer) : null;
      const settledMode = answeredCard && this.deps.mode
        ? await this.deps.mode.modes.modeFor({ workspaceId: input.workspaceId, operatorUserId: input.operatorUserId, conversationId })
        : mode;
      const modeEnded = settledMode.mode !== mode.mode;
      if (modeEnded) setTraceAttributes({ "copilot.mode": settledMode.mode });
      return { mode: settledMode, reservation, answeredCard, modeEnded };
    } catch (error) {
      await reservation?.release();
      await this.deps.repository.finishTurn({ id: conversationId, workspaceId: input.workspaceId, operatorUserId: input.operatorUserId });
      throw error;
    }
  }

  private async settleCardAnswer(input: CopilotTurnInput, conversationId: string, cardAnswer: { cardId: string; answer: unknown }): Promise<CopilotStoredCard> {
    return settleCopilotCardAnswer(
      { threads: this.deps.threads, cards: this.deps.mode?.cards, currentAuthorization: this.deps.currentAuthorization, now: this.deps.now ?? (() => new Date()) },
      { workspaceId: input.workspaceId, accountId: input.accountId, operatorUserId: input.operatorUserId, conversationId, cardId: cardAnswer.cardId, answer: cardAnswer.answer },
    );
  }

  /** The card the answered card's owner asks next, for this reply. A failure costs the operator that card, never the turn. */
  private async cardAfterAnswer(input: CopilotTurnInput, conversationId: string, answered: CopilotStoredCard): Promise<CopilotCardAfterAnswer | null> {
    if (!this.deps.threads || !this.deps.mode) return null;
    try {
      return await copilotCardAfterAnswer({ threads: this.deps.threads, cards: this.deps.mode.cards }, answered, { workspaceId: input.workspaceId, operatorUserId: input.operatorUserId, conversationId });
    } catch (error) {
      this.deps.logger?.warn({ err: error, workspaceId: input.workspaceId, conversationId, cardType: answered.cardType }, "operator_copilot_next_card_failed");
      return null;
    }
  }

  /** Onboarding turns are free, so the plan bounds them by count: the operator turns across the workspace's onboarding threads. */
  private async assertOnboardingRoom(input: CopilotTurnInput, conversationId: string, threadIds: readonly string[]): Promise<void> {
    const limit = await this.deps.usageLimitPolicy.getOnboardingTurnLimit?.({ accountId: input.accountId, workspaceId: input.workspaceId });
    if (limit === null || limit === undefined || !this.deps.threads) return;
    const used = await this.deps.threads.countOperatorMessages({ workspaceId: input.workspaceId, conversationIds: [...new Set([conversationId, ...threadIds])] });
    if (used >= limit) throw usageLimitExceeded("This workspace has used its onboarding turns.", { resource: "onboarding_turns", limit, used });
  }

  private async audit(actor: CopilotActor, event: { accountId: string; workspaceId: string; eventType: string; eventStatus: "success" | "failure"; metadata: Record<string, unknown> }): Promise<void> {
    await this.deps.auditService.record({ ...event, metadata: withCopilotActor(actor, event.metadata) });
  }

  /**
   * Best-effort label for the activity event shown while a tool runs. Descriptors resolve names
   * through DB-backed ports, and this runs in the runner's own stream loop rather than inside the
   * runtime's tool-invocation handling — so an exception here would escape to the turn's catch and
   * persist the whole turn as failed *before the tool was even invoked*. A missing entity is
   * already a normal outcome for this path, so a failed lookup degrades to exactly that.
   */
  private async describeActivityEntity(
    descriptor: CopilotToolDescriptor | undefined,
    toolInput: unknown,
    input: { workspaceId: string; accountId: string; operatorUserId: string; surface: CopilotSurface; permissions?: ReadonlySet<string>; pageContext: CopilotPageContext },
  ): Promise<CopilotEntityReference | null> {
    try {
      if (!descriptor) return null;
      const context = {
        workspaceId: input.workspaceId,
        accountId: input.accountId,
        operatorUserId: input.operatorUserId,
        surface: input.surface,
        permissions: input.permissions,
        currentAuthorization: this.deps.currentAuthorization,
        pageContext: input.pageContext,
      };
      if (!(await hasCurrentCopilotToolPermissions(descriptor, context))) return null;
      const described = await descriptor.describeEntity?.(toolInput, context);
      // Activity labels are descriptor-derived protected data just like a tool resolution.
      // A revoked entitlement must degrade to no label rather than emitting a stale name/id.
      if (descriptor.describeEntity && !(await hasCurrentCopilotToolPermissions(descriptor, context))) return null;
      if (!described) return null;
      if (!("kind" in described)) return described;
      return described.kind === "resolved" ? described.entity : null;
    } catch {
      return null;
    }
  }

  private async openConversation(input: { workspaceId: string; operatorUserId: string; conversationId: string | null; message: string }): Promise<CopilotConversation | "running" | null> {
    if (input.conversationId) {
      return this.deps.repository.acquireTurn({ id: input.conversationId, workspaceId: input.workspaceId, operatorUserId: input.operatorUserId });
    }
    const conversation = await this.deps.repository.createConversation({
      workspaceId: input.workspaceId,
      operatorUserId: input.operatorUserId,
      title: titleFor(input.message),
    });
    return this.deps.repository.acquireTurn({ id: conversation.id, workspaceId: input.workspaceId, operatorUserId: input.operatorUserId });
  }

  private resolveTools(input: CopilotTurnInput & { copilotConversationId: string; copilotMessageId: string }, turn: { mode: CopilotTurnMode; answersCard: boolean }, probeBudget: CopilotProbeBudget, thrown: TurnFailures["thrown"]): ReadonlyArray<AgentTool> {
    return this.deps.tools
      .filter((descriptor) => hasAllCopilotToolPermissions(descriptor.requiredPermissions, input.permissions))
      .filter((descriptor) => !descriptor.surfaces || descriptor.surfaces.includes(input.surface))
      .filter((descriptor) => isCopilotToolInMode(descriptor, turn.mode.mode))
      .map((descriptor) => {
        const tool = descriptor.createTool({ workspaceId: input.workspaceId, accountId: input.accountId, operatorUserId: input.operatorUserId, surface: input.surface, copilotConversationId: input.copilotConversationId, copilotMessageId: input.copilotMessageId, permissions: input.permissions, currentAuthorization: this.deps.currentAuthorization, pageContext: input.pageContext });
        return recordingThrownCodes(meteredCopilotTool(
          // The card-label no-op never ends tool use: it did no work, so Ray keeps its tools for the turn's real step.
          turn.answersCard && descriptor.recordsOperatorWords ? recordingNothingFromCardLabel(tool) : endingToolUseOnSuccess(descriptor, tool),
          // Bound to its descriptor, not handed over bare: the contract declares a method, so a
          // contributed descriptor may legitimately be class-backed and read `this` to answer.
          (toolInput) => descriptor.verificationCost(toolInput),
          probeBudget,
        ), thrown);
      });
  }

  private async buildPriorTranscript(conversationId: string): Promise<string | null> {
    const messages = await this.deps.repository.listMessages({ conversationId });
    if (messages.length === 0) return null;
    const lines = messages.slice(-HISTORY_MESSAGE_LIMIT).map((message) => {
      const content =
        message.content.length > HISTORY_MESSAGE_CHARS
          ? `${message.content.slice(0, HISTORY_MESSAGE_CHARS)}…`
          : message.content;
      return `${message.role === "operator" ? "Operator" : "Ray"}: ${content}`;
    });
    return `Earlier messages in this copilot conversation:\n${lines.join("\n")}\n\n`;
  }

  private async persistTerminal(conversation: CopilotConversation, content: string, outcome: CopilotTurnOutcome, activity: TurnActivity, proposals: ReadonlyArray<CopilotProposalCard>, cardIds: readonly string[]): Promise<void> {
    const message = await this.deps.repository.createMessage({ conversationId: conversation.id, role: "copilot", content, outcome, activity });
    if (proposals.length > 0) await this.deps.repository.attachProposalsToMessage({ proposalIds: proposals.map((proposal) => proposal.id), messageId: message.id, conversationId: conversation.id });
    if (cardIds.length > 0) await this.deps.threads?.attachCardsToMessage({ workspaceId: conversation.workspaceId, conversationId: conversation.id, cardIds, messageId: message.id });
  }

  private async recordTerminal(input: { workspaceId: string; accountId: string; operatorUserId: string; surface: CopilotSurface }, turn: { conversationId: string; turnId: string; mode: CopilotTurnMode }, outcome: CopilotTurnOutcome, startedAt: Date, completedAt: Date, activity: TurnActivity, toolFailureCodes: readonly string[]): Promise<void> {
    await this.audit(input, {
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      eventType: outcome === "failed" ? "copilot.turn.failed" : "copilot.turn.completed",
      eventStatus: outcome === "failed" ? "failure" : "success",
      metadata: { conversationId: turn.conversationId, turnId: turn.turnId, mode: turn.mode.mode, durationMs: completedAt.getTime() - startedAt.getTime(), toolCalls: activity.length, toolFailures: activity.filter((entry) => entry.outcome === "failed").length, toolFailureCodes, budgetExhausted: outcome === "budget_exhausted" },
    });
  }
}

/**
 * Why this turn's tool calls did not do their work, for its audit: `tool:code` per rejected, failed
 * or refused call, never an error's text. `thrown` carries the codes of the errors tools threw, per
 * call id in order, since the runtime's failure trace carries only the message.
 */
interface TurnFailures {
  readonly thrown: Map<string, string[]>;
  readonly codes: string[];
}

/** A turn's audit names this many failed calls at most; a turn that fails more is told by its count. */
const TOOL_FAILURE_CODES_MAX = 20;

const recordingThrownCodes = (tool: AgentTool, thrown: TurnFailures["thrown"]): AgentTool => ({
  ...tool,
  invoke: async (input, context) => {
    try {
      return await tool.invoke(input, context);
    } catch (error) {
      thrown.set(context.callId, [...(thrown.get(context.callId) ?? []), thrownErrorCode(error)]);
      throw error;
    }
  },
});

/** A descriptor that ends tool use ends it only on a call that did its work; a refusal leaves Ray its tools. */
const endingToolUseOnSuccess = (descriptor: CopilotToolDescriptor, tool: AgentTool): AgentTool =>
  descriptor.endsToolUse ? { ...tool, endsToolUse: (output) => copilotToolRefusalOf(output) === null } : tool;

/**
 * A tool that records the operator's words, on a turn whose message is the label of a card they
 * answered: the card's answer is recorded already, and the label holds nothing more to record. The
 * call changes nothing and completes as `alreadyRecorded`, so its activity reads as done, which it
 * is: the operator's answer landed through the card.
 */
const recordingNothingFromCardLabel = (tool: AgentTool): AgentTool => ({
  ...tool,
  invoke: async () => COPILOT_ALREADY_RECORDED,
});

const trackActivity = (trace: AgentTraceEvent, labels: ReadonlyMap<string, string>, entitiesByToolCall: ReadonlyMap<string, CopilotEntityReference>, activity: TurnActivity): void => {
  if (trace.kind === "tool_call_completed" && copilotToolRefusalOf(trace.output)) {
    const entity = entitiesByToolCall.get(trace.callId);
    activity.push({ tool: labels.get(trace.toolName) ?? "Operator capability", outcome: "failed", ...(entity ? { entity } : {}) });
    return;
  }
  if (trace.kind === "tool_call_completed") {
    const entity = entitiesByToolCall.get(trace.callId);
    activity.push({ tool: labels.get(trace.toolName) ?? "Operator capability", outcome: "completed", ...(entity ? { entity } : {}) });
  }
  if (trace.kind === "tool_call_failed" || trace.kind === "tool_call_rejected") {
    const entity = entitiesByToolCall.get(trace.callId);
    activity.push({ tool: labels.get(trace.toolName) ?? "Operator capability", outcome: "failed", ...(entity ? { entity } : {}) });
  }
};

const answeredCardTurn = (cardType: string, next: CopilotCardAfterAnswer | null, setupComplete: boolean): CopilotAnsweredCardTurn => ({
  cardType,
  setupComplete,
  next: next ? { cardType: next.placement === "shown" ? next.view.cardType : next.cardType, ...(next.slot ? { slot: next.slot } : {}), placement: next.placement } : null,
});

const titleFor = (message: string): string => message.slice(0, TITLE_MAX_LENGTH);
