import type {
  ConversationEngine,
  ConversationProgressPhase,
  ConversationProgressPort,
  ConversationClarificationStore,
  ConversationCoverageRoutineActivator,
  ConversationCoverageReactionRecorder,
  ConversationCoverageVerdictSink,
  ConversationClarifier,
  Directive,
  ConversationRoutineActivator,
  ConversationRoutineReentryGate,
  ConversationRoutineSlotCorrection,
  ConversationRoutineRunner,
  ConversationRoutineStore,
  ConversationRetrievalWorkPort,
  ConversationRoutineTurnClaim,
  ConversationSkillDispatcher,
  AttemptRoutineInput,
  ConversationTrace,
  ConversationTurnInterpreter,
  ProcessTurnResult,
  RenderableTurn,
  RoutineTerminalKind,
  SelectedSkill,
  RoutineTurnEffects,
} from "@radioso/conversation-contract";

import type { ChatAnswerPresenter, ChatPresentedAnswer } from "./chatAnswerPresenter.js";
import type { PreparedSession } from "./chatSessionPreparer.js";
import {
  createAttemptRoutineInput,
  createChatProcessTurnInput,
  createChatProcessTurnStreamInput,
} from "./conversationProcessTurnInput.js";
import type { RouteScopedDirectiveRuntime } from "./routeScopedDirectiveSteering.js";
import type { DirectiveStateStore } from "../../directives/public.js";
import {
  buildTurnRendererRegistry,
  committedAnswerChunks,
  getUnstreamedFinalAnswerRemainder,
  type TurnSkill,
  type TurnStreamResult,
  type TurnStreamSuggestions,
} from "./turnOutcome.js";
import type { ChatTurnSkillSelector } from "./turnSkillSelector.js";
import type { ChatStatusStage } from "../contracts/streamEvents.js";
import { presentRoutineRenderableAnswer } from "./routines/routineGroundedAnswerRenderer.js";
import { withPlannerReplySource } from "./turnPlanQuickReply.js";
import { directiveAdherenceMetadataOf } from "../../../shared/domain/directiveAdherence.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import { turnSkillUnavailableRule } from "./turnSkillFallbackSteering.js";

interface RunPreparedChatTurnWithConversationEngineInput {
  engine: ConversationEngine;
  session: PreparedSession;
  chatAnswerPresenter: ChatAnswerPresenter;
  /** The shared seam that resolves which terminal skill claims this turn. */
  turnSkillSelector: ChatTurnSkillSelector;
  /** The registered turn skills the engine selects, dispatches, and renders. */
  turnSkills: TurnSkill[];
  /** Route-scoped directive catalog + matcher used by the engine's directive port. */
  directiveRuntime?: RouteScopedDirectiveRuntime;
  /** Durable per-conversation directive firing memory for lifecycle suppression (#865). */
  directiveStateStore?: DirectiveStateStore;
  query: string;
  userExpectedLocale?: string | null;
  accountId?: string;
  turnInterpreter?: ConversationTurnInterpreter;
  retrievalWork?: ConversationRetrievalWorkPort;
  getSession?: () => PreparedSession;
  beforeRender?: () => Promise<void>;
  signal?: AbortSignal;
  coverageReactionRecorder?: ConversationCoverageReactionRecorder;
  coverageRoutineActivator?: ConversationCoverageRoutineActivator;
  /**
   * Decorates the engine's coverage verdict sink with host-owned persistence
   * and/or the #1260 shadow assessor before it reaches the skill. The engine
   * builds and owns the sink's decision (proceed/yield); this wrapper only
   * observes `report()` calls around that decision — it never replaces it.
   */
  coverageVerdictWrapper?: (sink: ConversationCoverageVerdictSink) => ConversationCoverageVerdictSink;
  routineStore?: ConversationRoutineStore;
  routineRunner?: ConversationRoutineRunner;
  clarifier?: ConversationClarifier;
  clarificationStore?: ConversationClarificationStore;
  /**
   * One info line per fallback dispatch, and a warning when a routine reply's blocks cannot be
   * restored: identifiers and reason codes, never content.
   */
  logger?: Pick<AppLogger, "info" | "warn">;
}

interface RunPreparedChatTurnWithConversationEngineResult {
  /** The Radioso-rendered presentation the host persists and returns. */
  presentation: ChatPresentedAnswer;
  /** The engine's turn result — its selection/dispatch trace and events. */
  result: ProcessTurnResult;
}

export type RunPreparedChatTurnStreamWithConversationEngineEvent =
  | { type: "status"; stage: ChatStatusStage }
  | {
      type: "chunk";
      text: string;
      deliveryMode: "live" | "committed" | "bounded_decline";
      route: "direct" | "retrieval" | "other";
    }
  | {
      type: "final";
      presentation: ChatPresentedAnswer;
      suggestions: TurnStreamSuggestions;
      result: ProcessTurnResult;
      engineTrace: ConversationTrace;
    };

const toChatStatusStage = (phase: ConversationProgressPhase): ChatStatusStage => {
  switch (phase) {
    case "preparing":
    case "interpreting":
      return "interpreting";
    case "retrieving":
      return "searching";
    case "selecting":
    case "dispatching":
    case "composing":
    case "routine":
      return "composing";
  }
};

type QueuedEngineEvent =
  | RunPreparedChatTurnStreamWithConversationEngineEvent
  | { type: "error"; error: unknown };

const toRenderableTurn = (
  presentation: ChatPresentedAnswer,
  traceMetrics?: Record<string, number>,
): RenderableTurn => ({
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
    ...(traceMetrics ? { traceMetrics } : {}),
  },
  ...(presentation.yielded ? { yielded: true as const } : {}),
});

/**
 * Reads `.yielded` through a plain function boundary rather than directly off
 * the mutable `rendered` binding. TypeScript's flow analysis cannot see that
 * `engine.processTurn` invokes the `compose` callback that assigns `rendered`
 * (that happens inside an opaque call), so it treats `rendered` as still `null`
 * at the read site and narrows the property access to `never`. A function
 * parameter gets its own, unnarrowed type instead of inheriting that stale flow.
 */
const wasYieldedBySkill = (presentation: ChatPresentedAnswer | null): boolean =>
  presentation?.yielded === true;

/**
 * Before the default skill answers in place of a bound skill that did not, the answer is
 * told that skill was not consulted. The note goes on the session's directive steering
 * because that is what the answer renderers read; a session without directive steering
 * has no answer steering to carry it.
 */
const noteTurnSkillFallback = (
  session: PreparedSession,
  fallbackSkillName: string,
  fallback: NonNullable<SelectedSkill["fallbackFor"]>,
  logger: RunPreparedChatTurnWithConversationEngineInput["logger"],
): void => {
  if (session.directiveSteering) {
    session.directiveSteering.rules = [...session.directiveSteering.rules, turnSkillUnavailableRule(fallback.skillName)];
  }
  logger?.info({
    event: "chat_turn_skill_fallback",
    workspaceId: session.agent.workspaceId,
    agentId: session.agent.id,
    conversationId: session.conversation.id,
    skillName: fallback.skillName,
    fallbackSkillName,
    ...(fallback.failureReason ? { failureReason: fallback.failureReason } : {}),
  }, "Chat turn answered by the fallback skill");
};

interface TurnSkillDispatch {
  dispatcher: ConversationSkillDispatcher;
  /** Marks a rendered answer as written in place of the bound skill a fallback replaced, if one did. */
  withFallbackFor(presentation: ChatPresentedAnswer): ChatPresentedAnswer;
}

/** Dispatches the registered turn skill the engine selected, on both the streamed and whole paths. */
const turnSkillDispatch = (
  input: Pick<RunPreparedChatTurnWithConversationEngineInput, "turnSkills" | "logger">,
  readSession: () => PreparedSession,
): TurnSkillDispatch => {
  const skillsByName = new Map(input.turnSkills.map((skill) => [skill.definition.name, skill]));
  let fallbackFor: SelectedSkill["fallbackFor"];
  return {
    dispatcher: {
      async dispatch({ skill, selected }) {
        const turnSkill = skillsByName.get(skill.name);
        if (!turnSkill) {
          throw new Error(`conversation_engine_no_turn_skill_for_${skill.name}`);
        }
        const session = readSession();
        if (selected.fallbackFor) {
          fallbackFor = selected.fallbackFor;
          noteTurnSkillFallback(session, skill.name, selected.fallbackFor, input.logger);
        }
        return turnSkill.dispatch(session);
      },
    },
    withFallbackFor: (presentation) => (fallbackFor ? { ...presentation, fallbackFor } : presentation),
  };
};

/**
 * Once `processTurn` has answered, the engine has recorded the routine's yield (or the
 * activation's decline) and the answer has led back to its step, so the session drops it. A
 * failed turn keeps it, so a retry of the same turn hands it back rather than asking the
 * routine again.
 */
const releaseRoutineYield = (...sessions: PreparedSession[]): void => {
  for (const session of sessions) {
    delete session.routineYield;
    delete session.routineDecline;
  }
};

/**
 * Runs a prepared Radioso chat turn through a conversation-engine implementation
 * while preserving Radioso-owned rendering. The engine selects (via the existing
 * TurnSelectionStrategy) and dispatches a terminal answer skill from the injected
 * `turnSkills`, then renders the outcome through that skill's renderer.
 *
 * This adapter is skill-agnostic: it references no specific skill, only the
 * skill-shaped input it is given. Concrete skills (e.g. retrieval) are registered
 * by the host. Persistence, billing, streaming, and HTTP stay outside it;
 * ChatService still owns session prep and the intake path.
 */
export const runPreparedChatTurnWithConversationEngine = async (
  input: RunPreparedChatTurnWithConversationEngineInput,
): Promise<RunPreparedChatTurnWithConversationEngineResult> => {
  let rendered: ChatPresentedAnswer | null = null;
  const readSession = input.getSession ?? (() => input.session);
  const renderers = buildTurnRendererRegistry(input.turnSkills);
  const dispatch = turnSkillDispatch(input, readSession);
  const processTurnInput = createChatProcessTurnInput({
    session: input.session,
    getSession: readSession,
    accountId: input.accountId,
    skills: input.turnSkills.map((skill) => skill.definition),
    directiveRuntime: input.directiveRuntime,
    directiveStateStore: input.directiveStateStore,
    turnInterpreter: input.turnInterpreter,
    retrievalWork: input.retrievalWork,
    coverageReactionRecorder: input.coverageReactionRecorder,
    coverageRoutineActivator: input.coverageRoutineActivator,
    routineStore: input.routineStore,
    routineRunner: input.routineRunner,
    clarifier: input.clarifier,
    clarificationStore: input.clarificationStore,
    selector: {
      async select() {
        const { decision } = input.turnSkillSelector.select(readSession());
        return decision;
      },
    },
    dispatcher: dispatch.dispatcher,
    composer: {
      async compose({ outcomes, coverageVerdict }) {
        const outcome = outcomes[0];
        if (!outcome) {
          throw new Error("conversation_engine_dispatched_no_outcome");
        }
        await input.beforeRender?.();
        rendered = dispatch.withFallbackFor(await renderers.resolve(outcome).render(outcome, {
          session: readSession(),
          query: input.query,
          userExpectedLocale: input.userExpectedLocale,
          accountId: input.accountId,
          signal: input.signal,
          coverageVerdict: input.coverageVerdictWrapper && coverageVerdict
            ? input.coverageVerdictWrapper(coverageVerdict)
            : coverageVerdict,
        }));
        return toRenderableTurn(rendered);
      },
    },
  });

  const result = await input.engine.processTurn(processTurnInput);
  releaseRoutineYield(input.session, readSession());
  // A coverage verdict sink yielded the turn before any answer text was released:
  // the skill's own (empty) presentation is not what the visitor sees — the
  // post-evidence routine result the engine substituted for `result.response` is.
  if (wasYieldedBySkill(rendered)) {
    rendered = null;
  }
  if (!rendered && (result.routineExecution || result.routineClarificationRoutineIds)) {
    rendered = presentRoutineRenderableAnswer(
      input.chatAnswerPresenter,
      result.response,
      { logger: input.logger, conversation: input.session.conversation },
    );
  }
  if (!rendered) {
    throw new Error("conversation_engine_rendered_no_chat_presentation");
  }
  return { presentation: rendered, result: withPlannerReplySource(result, rendered.metadata) };
};

export const runPreparedChatTurnStreamWithConversationEngine = async function* (
  input: RunPreparedChatTurnWithConversationEngineInput,
): AsyncIterable<RunPreparedChatTurnStreamWithConversationEngineEvent> {
  const readSession = input.getSession ?? (() => input.session);
  const renderers = buildTurnRendererRegistry(input.turnSkills);
  const dispatch = turnSkillDispatch(input, readSession);
  const streamState: { result?: TurnStreamResult } = {};
  const queued: QueuedEngineEvent[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  let pumpDone = false;
  let lastStatus: ChatStatusStage | undefined;
  const enqueue = (event: QueuedEngineEvent): void => {
    if (closed) {
      return;
    }
    queued.push(event);
    wake?.();
    wake = undefined;
  };

  const processTurnInput = createChatProcessTurnStreamInput({
    session: input.session,
    getSession: readSession,
    accountId: input.accountId,
    skills: input.turnSkills.map((skill) => skill.definition),
    directiveRuntime: input.directiveRuntime,
    directiveStateStore: input.directiveStateStore,
    turnInterpreter: input.turnInterpreter,
    retrievalWork: input.retrievalWork,
    coverageReactionRecorder: input.coverageReactionRecorder,
    coverageRoutineActivator: input.coverageRoutineActivator,
    routineStore: input.routineStore,
    routineRunner: input.routineRunner,
    clarifier: input.clarifier,
    clarificationStore: input.clarificationStore,
    progress: {
      report({ phase }) {
        if (input.signal?.aborted) {
          return;
        }
        const stage = toChatStatusStage(phase);
        if (stage === lastStatus) {
          return;
        }
        lastStatus = stage;
        enqueue({ type: "status", stage });
      },
    },
    selector: {
      async select() {
        const { decision } = input.turnSkillSelector.select(readSession());
        return decision;
      },
    },
    dispatcher: dispatch.dispatcher,
    composer: {
      async compose() {
        throw new Error("conversation_engine_stream_used_non_streaming_compose");
      },
      streamCommitted(response) {
        return committedAnswerChunks(response.answer);
      },
      async *stream({ outcomes, coverageVerdict }) {
        const outcome = outcomes[0];
        if (!outcome) {
          throw new Error("conversation_engine_dispatched_no_outcome");
        }
        await input.beforeRender?.();
        const answerStream = renderers.stream(outcome, {
          session: readSession(),
          query: input.query,
          userExpectedLocale: input.userExpectedLocale,
          accountId: input.accountId,
          signal: input.signal,
          coverageVerdict: input.coverageVerdictWrapper && coverageVerdict
            ? input.coverageVerdictWrapper(coverageVerdict)
            : coverageVerdict,
        });
        const hasLiveRenderer = Boolean(renderers.resolve(outcome).stream);
        let streamStep = await answerStream.next();
        while (!streamStep.done) {
          yield {
            type: "delta",
            text: streamStep.value,
            metadata: { deliveryMode: hasLiveRenderer ? "live" : "committed" },
          };
          streamStep = await answerStream.next();
        }
        streamState.result = {
          ...streamStep.value,
          finalPresentation: dispatch.withFallbackFor(streamStep.value.finalPresentation),
        };
        const remainingAnswer = getUnstreamedFinalAnswerRemainder(streamState.result);
        if (remainingAnswer) {
          yield {
            type: "delta",
            text: remainingAnswer,
            metadata: {
              deliveryMode: streamState.result.deliveryMode
                ?? (streamState.result.hasStreamedAnswer ? "live" : "committed"),
            },
          };
        }
        yield {
          type: "final",
          response: toRenderableTurn(streamState.result.finalPresentation, streamState.result.traceMetrics),
        };
      },
    },
  });

  const engineEvents = input.engine.processTurnStream(processTurnInput)[Symbol.asyncIterator]();
  const closeForAbort = () => {
    if (closed) {
      return;
    }
    queued.length = 0;
    closed = true;
    queued.push({ type: "error", error: input.signal?.reason ?? new Error("chat_turn_aborted") });
    wake?.();
    wake = undefined;
  };
  if (input.signal?.aborted) {
    closeForAbort();
  } else {
    input.signal?.addEventListener("abort", closeForAbort, { once: true });
  }

  void (async () => {
    try {
      while (!closed) {
        const step = await engineEvents.next();
        if (step.done) {
          break;
        }
        const event = step.value;
        if (event.type === "delta") {
          const deliveryMode = event.metadata?.deliveryMode;
          // A coverage-routine takeover (#1260) substitutes the routine's own reply for
          // the yielded skill's (empty) answer once `streamState.result` settles below —
          // that substituted text never belongs to the skill's route, whatever the
          // session was routed to before the routine claimed the turn.
          const takeover = streamState.result?.yielded === true;
          const turnRoute = readSession().turnRoute;
          enqueue({
            type: "chunk",
            text: event.text,
            deliveryMode: deliveryMode === "live" || deliveryMode === "bounded_decline"
              ? deliveryMode
              : "committed",
            route: !takeover && (turnRoute === "direct" || turnRoute === "retrieval") ? turnRoute : "other",
          });
          continue;
        }
        const result = event.result;
        const streamResult = streamState.result;
        // A coverage verdict sink yielded the turn before any answer text streamed:
        // the skill's own (empty) presentation is not what the visitor sees — the
        // post-evidence routine result the engine substituted for `result.response` is.
        const skillPresentation = streamResult && !streamResult.yielded ? streamResult.finalPresentation : null;
        const presentation = skillPresentation ?? (result.routineExecution || result.routineClarificationRoutineIds
          ? presentRoutineRenderableAnswer(
              input.chatAnswerPresenter,
              result.response,
              { logger: input.logger, conversation: input.session.conversation },
            )
          : null);
        if (!presentation) {
          throw new Error("conversation_engine_stream_missing_chat_result");
        }
        releaseRoutineYield(input.session, readSession());
        const tracedResult = withPlannerReplySource(result, presentation.metadata);
        enqueue({
          type: "final",
          presentation,
          suggestions: (streamResult && !streamResult.yielded ? streamResult.suggestions : undefined)
            ?? { mode: "presentation" },
          result: tracedResult,
          engineTrace: tracedResult.trace,
        });
      }
    } catch (error) {
      enqueue({ type: "error", error });
    } finally {
      // The pump is the sole owner of engine iterator shutdown. This cannot
      // preempt an already-running stage beyond the engine's cooperative signal
      // checks and provider aborts; that pre-existing zombie-stage window is #868.
      try {
        await engineEvents.return?.();
      } catch {
        // Iterator cleanup is best-effort and must never become an unhandled
        // rejection after the consumer has already received cancellation.
      }
      pumpDone = true;
      wake?.();
      wake = undefined;
    }
  })();

  try {
    while ((!closed && !pumpDone) || queued.length > 0) {
      if (queued.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      const event = queued.shift()!;
      if (event.type === "error") {
        throw event.error;
      }
      yield event;
    }
  } finally {
    input.signal?.removeEventListener("abort", closeForAbort);
    if (!closed) {
      queued.length = 0;
      closed = true;
      wake?.();
      wake = undefined;
    }
  }
};

/**
 * Attempts a routine for this turn *before* grounding — the routine is a multi-turn
 * skill selected ahead of retrieval. Returns the routine's rendered reply when it
 * claims the turn, or null when no routine is active/activates or it yields (off-topic),
 * so ChatService can fall through to grounding. Routine resume/activation never runs
 * selection, dispatch, or composition, so this passes only the narrow routine input —
 * no stub selector/dispatcher/composer.
 */
/** A routine turn the engine claimed, its reply still to generate, whole or streamed. */
export interface RoutineTurnWithConversationEngineClaim {
  effects: RoutineTurnEffects;
  reply: {
    render(): Promise<RunPreparedChatTurnWithConversationEngineResult>;
    stream?(): AsyncGenerator<string, RunPreparedChatTurnWithConversationEngineResult>;
  };
}

const ROUTINE_TERMINAL_KINDS: ReadonlySet<string> = new Set<RoutineTerminalKind>(["complete", "handoff", "action", "stuck", "consent_declined"]);

const isRoutineTerminalKind = (value: unknown): value is RoutineTerminalKind =>
  typeof value === "string" && ROUTINE_TERMINAL_KINDS.has(value);

/** How the turn's routine ended, as its routine trace stage records it; absent when it did not end. */
const routineTerminalKind = (result: ProcessTurnResult): RoutineTerminalKind | undefined => {
  const routineId = result.routineExecution?.routineId;
  const terminalKind = routineId
    ? result.trace.stages.find((stage) => stage.id === `routine:${routineId}`)?.outputs?.terminalKind
    : undefined;
  return isRoutineTerminalKind(terminalKind) ? terminalKind : undefined;
};

/** The effects a settled routine turn reports, in the shape a claim reports them before its reply exists. */
const routineTurnEffectsOf = (result: ProcessTurnResult): RoutineTurnEffects => {
  const terminalKind = routineTerminalKind(result);
  return {
    ...(result.routineExecution ? { routineExecution: result.routineExecution } : {}),
    ...(terminalKind ? { terminalKind } : {}),
    ...(result.actions ? { actions: result.actions } : {}),
    ...(result.hostEffects ? { hostEffects: result.hostEffects } : {}),
    ...(result.handoff ? { handoff: result.handoff } : {}),
    ...(result.operatorNotice ? { operatorNotice: result.operatorNotice } : {}),
    ...(result.skillsWithExternalEffects ? { skillsWithExternalEffects: result.skillsWithExternalEffects } : {}),
  };
};

/**
 * An engine that cannot claim a routine turn attempts it whole; its claim carries the
 * finished turn, has no stream, and reports the effects that turn's result reports.
 */
const renderedRoutineClaim = async (
  engine: ConversationEngine,
  input: AttemptRoutineInput,
): Promise<ConversationRoutineTurnClaim | null> => {
  const result = await engine.attemptRoutine(input);
  if (!result) {
    return null;
  }
  return {
    effects: routineTurnEffectsOf(result),
    reply: { render: async () => result.response },
    settle: async () => result,
  };
};

export const claimRoutineTurnWithConversationEngine = async (input: {
  engine: ConversationEngine;
  session: PreparedSession;
  accountId?: string;
  directives?: Directive[];
  directiveRuntime?: RouteScopedDirectiveRuntime;
  directiveStateStore?: DirectiveStateStore;
  routineStore: ConversationRoutineStore;
  routineRunner: ConversationRoutineRunner;
  routineActivator: ConversationRoutineActivator;
  routineSlotCorrection?: ConversationRoutineSlotCorrection;
  routineReentryGate?: ConversationRoutineReentryGate;
  clarifier?: ConversationClarifier;
  clarificationStore?: ConversationClarificationStore;
  loopGuardCandidateIds?: string[];
  suppressNewClarification?: boolean;
  progress?: ConversationProgressPort;
  presentRoutineReply: (response: RenderableTurn) => ChatPresentedAnswer;
}): Promise<RoutineTurnWithConversationEngineClaim | null> => {
  const attemptInput = createAttemptRoutineInput({
    session: input.session,
    accountId: input.accountId,
    directives: input.directives,
    directiveRuntime: input.directiveRuntime,
    directiveStateStore: input.directiveStateStore,
    routineStore: input.routineStore,
    routineRunner: input.routineRunner,
    routineActivator: input.routineActivator,
    routineSlotCorrection: input.routineSlotCorrection,
    routineReentryGate: input.routineReentryGate,
    clarifier: input.clarifier,
    clarificationStore: input.clarificationStore,
    loopGuardCandidateIds: input.loopGuardCandidateIds,
    suppressNewClarification: input.suppressNewClarification,
    progress: input.progress,
  });
  const claim = input.engine.claimRoutine
    ? await input.engine.claimRoutine(attemptInput)
    : await renderedRoutineClaim(input.engine, attemptInput);
  if (!claim) {
    return null;
  }
  const settled = async (response: RenderableTurn): Promise<RunPreparedChatTurnWithConversationEngineResult> => {
    const result = await claim.settle(response);
    return { presentation: input.presentRoutineReply(result.response), result };
  };
  const stream = claim.reply.stream?.bind(claim.reply);
  return {
    effects: claim.effects,
    reply: {
      render: async () => settled(await claim.reply.render()),
      ...(stream
        ? {
            stream: async function* () {
              return settled(yield* stream());
            },
          }
        : {}),
    },
  };
};
