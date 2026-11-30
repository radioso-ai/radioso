export {
  addressesSurface,
  effectiveSurfaces,
  resolveRenderSurfaces,
  steeringForSurface,
} from "./generationSurface.js";
import type {
  AttemptRoutineInput,
  ConversationEngine,
  ConversationEvent,
  AwaitingSkillInput,
  ConversationSkillInputResolution,
  ConversationTraceStage,
  Directive,
  DirectiveMatch,
  ProcessTurnInput,
  ProcessTurnResult,
  ProcessTurnStreamEvent,
  ProcessTurnStreamInput,
  RenderableTurn,
  ResumeAwaitingDecisionInput,
  ConversationRoutineDecisionResult,
  ConversationRoutineTurnClaim,
  RoutineTurnDecline,
  RoutineTurnYield,
  SelectionDecision,
  SkillDefinition,
  SelectedSkill,
  SteeringRule,
  TurnContext,
  TurnOutcome,
} from "@radioso/conversation-contract";

import { resumeAwaitingDecision } from "./awaitingDecision.js";
import { attemptRoutine, claimRoutine } from "./routineActivation.js";
import { createCoverageVerdictSink, type CoverageVerdictSinkDeps } from "./coverageVerdictSink.js";
import { dispatchStageOutputs, fallbackSelectionFor } from "./skillFallback.js";
import { buildResolvedSteering, resolveDirectiveMatches } from "./steering.js";
import {
  createInputEvent,
  createProcessTurnResult,
  createResponseEvent,
  createTrace,
  historyGatherStage,
  reportProgress,
  routineDeclineStage,
  routineYieldStage,
  skillInputResolutionStage,
  stage,
  timedStage,
} from "./traceStages.js";
import {
  composeAdherenceLinks,
  composeOutputsFor,
  composeTraceMetricsFor,
  findSkill,
  guidanceToSteering,
  mergeStagedContext,
  missingSkillOutcome,
  skillInputSteering,
  summarizeInterpretation,
} from "./traceSummaries.js";

interface PreparedTurnRun {
  stages: ConversationTraceStage[];
  events: ConversationEvent[];
  decision: SelectionDecision;
  outcomes: TurnOutcome[];
  composeTurn: TurnContext;
  awaitingSkillInput?: AwaitingSkillInput[];
  /** Directives without a coverage gate — passed through to coverage routine activation unchanged. */
  legacyDirectives: readonly Directive[];
  /** Every coverage directive that passed the contextual matcher, unfiltered by classification (#1260). */
  coverageDirectiveMatches: readonly DirectiveMatch[];
  /** The turn's final resolved steering, kept for the coverage verdict sink's applicability checks. */
  directiveSteering: readonly SteeringRule[];
  /** Directive ids that survived conflict resolution into the rendered steering set. */
  appliedCoverageDirectiveIds: ReadonlySet<string>;
}

const mergePostEvidenceRoutineResult = (
  input: ProcessTurnInput | ProcessTurnStreamInput,
  prepared: PreparedTurnRun,
  routineResult: ProcessTurnResult,
): ProcessTurnResult => {
  const stageIds = new Set(prepared.stages.map((entry) => entry.id));
  const routineStages = routineResult.trace.stages.filter((entry) => {
      if (stageIds.has(entry.id)) return false;
      stageIds.add(entry.id);
      return true;
    });
  // The coverage verdict sink runs from inside compose, so by the time a routine
  // claims the turn every stage this turn has produced so far (through the
  // compose stage itself) already sits in `prepared.stages`; the routine's own
  // stages land straight after it.
  const stages = [...prepared.stages, ...routineStages];
  const eventIds = new Set(prepared.events.flatMap((event) => event.id ? [event.id] : []));
  const events = [
    ...prepared.events,
    ...routineResult.events.filter((event) => {
      if (!event.id) return true;
      if (eventIds.has(event.id)) return false;
      eventIds.add(event.id);
      return true;
    }),
  ];
  return createProcessTurnResult({
    sessionId: input.sessionId,
    events,
    decision: routineResult.decision,
    outcomes: routineResult.outcomes,
    response: routineResult.response,
    trace: createTrace(stages, routineResult.trace.links),
    actions: routineResult.actions,
    handoff: routineResult.handoff,
    operatorNotice: routineResult.operatorNotice,
    routineExecution: routineResult.routineExecution,
    routineClarificationRoutineIds: routineResult.routineClarificationRoutineIds,
    hostEffects: routineResult.hostEffects,
    skillsWithExternalEffects: routineResult.skillsWithExternalEffects,
    awaitingSkillInput: routineResult.awaitingSkillInput,
  });
};

const coverageVerdictSinkDeps = (
  input: ProcessTurnInput | ProcessTurnStreamInput,
  prepared: PreparedTurnRun,
  composeStartedAt: number,
): CoverageVerdictSinkDeps => ({
  attemptRoutineInput: input,
  composeTurn: prepared.composeTurn,
  legacyDirectives: prepared.legacyDirectives,
  coverageDirectiveMatches: prepared.coverageDirectiveMatches,
  directiveSteering: prepared.directiveSteering,
  appliedCoverageDirectiveIds: prepared.appliedCoverageDirectiveIds,
  stages: prepared.stages,
  composeStartedAt,
});

/** What the routine pass left for the answer: the active routine's yield, or an activation decline. */
interface RoutinePassReport {
  routineYield?: RoutineTurnYield;
  routineDecline?: RoutineTurnDecline;
}

type OpenedTurn =
  | { claimed: ProcessTurnResult }
  | ({ claimed: null } & RoutinePassReport);

/** A handed-back yield or decline counts only for the turn it was taken on. */
const isForTurn = (
  report: RoutineTurnYield | RoutineTurnDecline,
  input: ProcessTurnInput | ProcessTurnStreamInput,
): boolean =>
  report.sessionId === input.sessionId
  && report.inputEventId !== undefined
  && report.inputEventId === input.inputEvent.id;

export class DefaultConversationEngine implements ConversationEngine {
  /**
   * The routine pass that opens a turn. A host that ran it before preparing the turn
   * passes the yield in, so the routine is not asked about the same message twice, and
   * any decline its activation reported; one taken on any other turn is ignored and the
   * routine is asked as usual.
   */
  private async openTurn(input: ProcessTurnInput | ProcessTurnStreamInput): Promise<OpenedTurn> {
    const handedBack: RoutinePassReport = input.routineDecline && isForTurn(input.routineDecline, input)
      ? { routineDecline: input.routineDecline }
      : {};
    if (input.routineYield && isForTurn(input.routineYield, input)) {
      return { claimed: null, routineYield: input.routineYield, ...handedBack };
    }
    const observed: RoutinePassReport = {};
    const claimed = await this.attemptRoutine({
      ...input,
      routineYieldSink: {
        yielded: (routineYield) => { observed.routineYield = routineYield; },
        declined: (routineDecline) => { observed.routineDecline = routineDecline; },
      },
    });
    return claimed ? { claimed } : { claimed: null, ...handedBack, ...observed };
  }

  private async prepareTurn(
    input: ProcessTurnInput | ProcessTurnStreamInput,
    { routineYield, routineDecline }: RoutinePassReport = {},
  ): Promise<PreparedTurnRun> {
    const stages: ConversationTraceStage[] = [];
    const events: ConversationEvent[] = [];
    const history = await input.stores.loadHistory({ sessionId: input.sessionId });
    const inputEvent = createInputEvent(input);
    await input.stores.appendEvent(inputEvent);
    events.push(inputEvent);

    const baseTurn: TurnContext = {
      agent: input.agent,
      sessionId: input.sessionId,
      inputEvent: input.inputEvent,
      history,
      stagedContext: [],
      steering: [],
      ...(input.referenceTimeZone ? { referenceTimeZone: input.referenceTimeZone } : {}),
    };
    // Record a structural reference to the input event so the debug UI can
    // resolve the actual text from the chat message record. The content itself
    // never lands in the trace (audit/debug surface).
    stages.push(stage({
      id: "message",
      kind: "message",
      status: "applied",
      outputs: {
        eventId: input.inputEvent.id,
        kind: input.inputEvent.kind,
        contentLength: input.inputEvent.content.length,
        locale: input.inputEvent.locale ?? undefined,
      },
    }));

    // Tail of the loaded history is represented as structural references only;
    // the UI resolves message text from the authorized conversation records.
    stages.push(historyGatherStage(history));
    if (routineYield) {
      stages.push(routineYieldStage(routineYield));
    }
    if (routineDecline) {
      stages.push(routineDeclineStage(routineDecline));
    }

    const interpretationStartedAt = Date.now();
    if (input.turnInterpreter) {
      reportProgress(input, "interpreting");
    }
    const interpretation = input.turnInterpreter
      ? await input.turnInterpreter.interpret({ turn: baseTurn })
      : null;
    const interpretationCompletedAt = Date.now();
    if (interpretation) {
      stages.push(timedStage(interpretationStartedAt, interpretationCompletedAt, {
        id: "turn_interpretation",
        kind: "turn_interpretation",
        status: "applied",
        outputs: summarizeInterpretation(interpretation),
      }));
    }

    const interpretedTurn: TurnContext = interpretation
      ? {
          ...baseTurn,
          metadata: {
            ...(baseTurn.metadata ?? {}),
            turnInterpretation: interpretation,
            turnRoute: interpretation.route,
          },
        }
      : baseTurn;

    const directives = input.directives ?? [];
    const legacyDirectives = directives.filter((directive) => directive.coverageCriteria === undefined);
    const coverageDirectives = directives.filter((directive) => directive.coverageCriteria !== undefined);
    const resolveDirectives = (candidates: ProcessTurnInput["directives"]) => buildResolvedSteering({
      turn: interpretedTurn,
      directives: candidates,
      directiveMatcher: input.directiveMatcher,
      steeringResolver: input.steeringResolver,
    });
    // Keep every legacy directive's existing decision ahead of retrieval.
    const legacyResolved = await resolveDirectives(legacyDirectives);
    const shouldRunRetrieval = Boolean(input.retrievalWork && interpretation?.route === "retrieval");
    const retrievalStartedAt = Date.now();
    if (shouldRunRetrieval) {
      reportProgress(input, "retrieving");
    }
    const retrievalResult = shouldRunRetrieval
      ? await input.retrievalWork!.run({ turn: interpretedTurn, interpretation: interpretation! })
      : null;
    const retrievalCompletedAt = Date.now();
    if (input.retrievalWork && interpretation) {
      stages.push(timedStage(retrievalStartedAt, retrievalCompletedAt, {
        id: "retrieval_fanout",
        kind: "retrieval_fanout",
        status: shouldRunRetrieval ? "applied" : "skipped",
        outputs: {
          route: interpretation.route,
          stagedContextCount: retrievalResult?.stagedContext?.length ?? 0,
          steeringCount: retrievalResult?.steering?.length ?? 0,
          hasTrace: Boolean(retrievalResult?.trace || retrievalResult?.subTrace),
        },
        ...(retrievalResult?.subTrace ? { subTrace: retrievalResult.subTrace } : {}),
      }));
    }
    const retrievedTurn: TurnContext = {
      ...interpretedTurn,
      stagedContext: retrievalResult?.stagedContext ?? [],
    };
    // Coverage directives are matched contextually here, before the verdict exists
    // (#1260): the matcher runs on every coverage directive regardless of its
    // criteria, and each resulting rule renders conditionally on the classification
    // the answer model is about to emit. Applicability against the actual verdict
    // is judged once it arrives, at compose time (see `coverageVerdictSink.ts`).
    // Gated on the retrieval route (review F2): a coverage classification only
    // ever exists after retrieval ran, so matching and rendering the conditional
    // phrasing on any other route would be a condition the turn can never resolve.
    const coverageEligibleRoute = interpretation?.route === "retrieval";
    const coverageResolved = coverageDirectives.length > 0 && coverageEligibleRoute
      ? await buildResolvedSteering({
          turn: retrievedTurn,
          directives: coverageDirectives,
          directiveMatcher: input.directiveMatcher,
          steeringResolver: input.steeringResolver,
          traceKind: "coverage_directive_match",
        })
      : null;
    const directiveMatches = [...legacyResolved.directiveMatches, ...(coverageResolved?.directiveMatches ?? [])];
    const directiveSteering = resolveDirectiveMatches({
      turn: retrievedTurn,
      directiveMatches,
      steeringResolver: input.steeringResolver,
    });
    const appliedCoverageDirectiveIds = new Set(
      directiveSteering
        .filter((rule) => rule.source === "directive" && rule.id !== undefined)
        .map((rule) => rule.id!),
    );
    stages.push(legacyResolved.traceStage);
    if (coverageResolved) stages.push(coverageResolved.traceStage);

    const selectedTurn: TurnContext = {
      ...retrievedTurn,
      stagedContext: retrievalResult?.stagedContext ?? [],
      steering: [...directiveSteering, ...(retrievalResult?.steering ?? [])],
    };
    const selectionStartedAt = Date.now();
    reportProgress(input, "selecting");
    const decision = await input.selector.select({
      turn: selectedTurn,
      skills: input.skills,
      directives: directiveMatches,
    });
    const selectionCompletedAt = Date.now();
    stages.push(timedStage(selectionStartedAt, selectionCompletedAt, {
      id: "selection",
      kind: "skill_selection",
      status: decision.selected.length > 0 ? "applied" : "skipped",
      outputs: {
        selectedSkills: decision.selected.map((selected) => selected.skillName),
        reason: decision.reason,
        // The full candidate pool the selector chose from (every skill it
        // looked at), so the user can see what was *not* selected.
        candidates: input.skills.map((skill) => ({
          name: skill.name,
          description: skill.description,
          selected: decision.selected.some((picked) => picked.skillName === skill.name),
        })),
        // Per-candidate rationale when the selector recorded it.
        considered: decision.considered,
      },
    }));

    // Every resolver call gets its own copy of the pre-dispatch turn. Sharing one object
    // would let a host resolver mutate what it was handed and change what the next
    // resolver sees, which is precisely the cross-skill coupling D1 exists to prevent.
    // Element objects are still shared with the dispatch path, so this bounds container
    // mutation rather than deep-freezing state the rest of the turn also reads.
    const preDispatchSnapshot = (): TurnContext => ({
      ...selectedTurn,
      history: [...selectedTurn.history],
      stagedContext: [...selectedTurn.stagedContext],
      steering: [...selectedTurn.steering],
    });
    const resolvedSelections: Array<{ skill: SkillDefinition; selected: SelectedSkill; resolution?: ConversationSkillInputResolution }> = [];
    const awaitingSkillInput: AwaitingSkillInput[] = [];
    const preflightOutcomes: TurnOutcome[] = [];
    let hasFailedResolution = false;

    for (const selected of decision.selected) {
      const resolutionStartedAt = Date.now();
      const skill = findSkill(input.skills, selected.skillName);
      if (!skill) {
        const resolution: ConversationSkillInputResolution = {
          kind: "failed",
          code: "skill_not_found",
          fields: [],
        };
        stages.push(skillInputResolutionStage({
          skillName: selected.skillName,
          resolution,
          startedAtMs: resolutionStartedAt,
          completedAtMs: Date.now(),
        }));
        const failed = missingSkillOutcome(selected.skillName, selectedTurn.steering);
        preflightOutcomes.push(failed);
        stages.push(...failed.trace.stages);
        hasFailedResolution = true;
        continue;
      }
      // A skill that declares no fields has nothing to resolve, so it emits no stage.
      // FR-015 keeps such a skill behaving exactly as it did before this feature, and a
      // stage reporting "nothing to do" on every turn would be trace noise for the many
      // hosts that declare no fields at all.
      if ((skill.inputSchema?.fields.length ?? 0) === 0) {
        resolvedSelections.push({ skill, selected });
        continue;
      }
      const resolution = input.skillInputResolver
        ? await input.skillInputResolver.resolve({ skill, selected, turn: preDispatchSnapshot() })
        : { kind: "failed", code: "skill_input_resolver_unavailable", fields: [] } as ConversationSkillInputResolution;
      stages.push(skillInputResolutionStage({
        skillName: selected.skillName,
        resolution,
        startedAtMs: resolutionStartedAt,
        completedAtMs: Date.now(),
      }));
      if (resolution.kind === "failed") {
        hasFailedResolution = true;
        continue;
      }
      if (resolution.kind === "needs_input") {
        awaitingSkillInput.push({ skillName: selected.skillName, fields: resolution.outstanding });
        continue;
      }
      resolvedSelections.push({ skill, selected: { ...selected, input: resolution.input }, resolution });
    }

    // A turn either asks for missing input or it does not, and the reported
    // `awaitingSkillInput` must describe what was actually asked. A failed resolution is
    // not an ask (D11): it composes an ordinary reply. So when a failure and a
    // needs-input land in the same turn, the failure dominates and nothing is reported as
    // awaited — otherwise the result would claim the turn asked for fields it never
    // mentioned. Per-field detail stays visible on the resolution trace stage either way.
    // Both the steering and the report read this one flag so they cannot diverge.
    const asksForSkillInput = !hasFailedResolution && awaitingSkillInput.length > 0;
    const outcomes: TurnOutcome[] = [...preflightOutcomes];
    let mergedSteering = [...selectedTurn.steering];
    // Dispatches one skill against the turn as it stands, records its stage, and folds its
    // guidance into the steering every later dispatch and compose see.
    const dispatchSkill = async (
      skill: SkillDefinition,
      selected: SelectedSkill,
      fallbackFor?: string,
    ): Promise<TurnOutcome> => {
      const turnForSkill: TurnContext = {
        ...selectedTurn,
        stagedContext: [...selectedTurn.stagedContext, ...mergeStagedContext(outcomes)],
        steering: mergedSteering,
      };
      const dispatchStartedAt = Date.now();
      reportProgress(input, "dispatching");
      const outcome = await input.dispatcher.dispatch({
        skill,
        turn: turnForSkill,
        selected,
      });
      const dispatchCompletedAt = Date.now();
      const skillGuidance = (outcome.outcome.guidance ?? []).map((guidance) =>
        guidanceToSteering(guidance, outcome.outcome.control?.lifespan === "session" ? 100 : undefined)
      );
      mergedSteering = [...mergedSteering, ...skillGuidance];
      stages.push(timedStage(dispatchStartedAt, dispatchCompletedAt, {
        id: `dispatch:${selected.skillName}`,
        kind: "skill_dispatch",
        status: outcome.outcome.status === "completed" ? "applied" : "fallback",
        outputs: dispatchStageOutputs({
          skillName: selected.skillName,
          outcome,
          guidanceCount: skillGuidance.length,
          fallbackFor,
        }),
        // A capability's domain trace rides through opaquely; the engine never inspects it.
        ...(outcome.subTrace ? { subTrace: outcome.subTrace } : {}),
      }));
      return { ...outcome, steering: [...outcome.steering, ...skillGuidance] };
    };
    if (!hasFailedResolution && awaitingSkillInput.length === 0) {
      for (const { skill, selected } of resolvedSelections) {
        const outcome = await dispatchSkill(skill, selected);
        // A skill that settles without completing stays visible on its own dispatch stage;
        // the fallback's outcome takes its place among the outcomes compose renders.
        const fallback = fallbackSelectionFor(input.skills, selected, outcome);
        outcomes.push(fallback
          ? await dispatchSkill(fallback.skill, fallback.selected, selected.skillName)
          : outcome);
      }
    } else if (asksForSkillInput) {
      mergedSteering = [...mergedSteering, skillInputSteering(awaitingSkillInput)];
    }

    const composeTurn: TurnContext = {
      ...selectedTurn,
      stagedContext: [...selectedTurn.stagedContext, ...mergeStagedContext(outcomes)],
      steering: mergedSteering,
    };
    return {
      stages,
      events,
      decision: {
        ...decision,
        steeringConsidered: mergedSteering,
      },
      outcomes,
      composeTurn,
      legacyDirectives,
      coverageDirectiveMatches: coverageResolved?.directiveMatches ?? [],
      directiveSteering,
      appliedCoverageDirectiveIds,
      ...(asksForSkillInput ? { awaitingSkillInput } : {}),
    };
  }

  /** Runs the routine path before ordinary skill selection when the host wires it. */
  async attemptRoutine(input: AttemptRoutineInput): Promise<ProcessTurnResult | null> {
    return attemptRoutine(input);
  }

  /** The routine path of {@link attemptRoutine}, stopped before the reply is generated. */
  async claimRoutine(input: AttemptRoutineInput): Promise<ConversationRoutineTurnClaim | null> {
    return claimRoutine(input);
  }

  async resumeAwaitingDecision(input: ResumeAwaitingDecisionInput): Promise<ConversationRoutineDecisionResult> {
    return resumeAwaitingDecision({
      suspendedReader: input.suspendedReader,
      routineRunner: input.routineRunner,
      turn: input.turn,
      sessionId: input.sessionId,
      decision: input.decision,
      ...(input.steeringResolver ? { steeringResolver: input.steeringResolver } : {}),
    });
  }

  async processTurn(input: ProcessTurnInput): Promise<ProcessTurnResult> {
    const opened = await this.openTurn(input);
    if (opened.claimed) {
      return opened.claimed;
    }
    const prepared = await this.prepareTurn(input, opened);
    const composeStartedAt = Date.now();
    const coverageVerdict = createCoverageVerdictSink(coverageVerdictSinkDeps(input, prepared, composeStartedAt));
    const response = await input.composer.compose({
      turn: prepared.composeTurn,
      outcomes: prepared.outcomes,
      decision: prepared.decision,
      coverageVerdict: coverageVerdict.sink,
    });
    const composeCompletedAt = Date.now();
    prepared.stages.push(timedStage(composeStartedAt, composeCompletedAt, {
      id: "compose",
      kind: "compose",
      status: "applied",
      outputs: composeOutputsFor(response, prepared.outcomes, { streamed: false }),
    }));

    if (response.yielded) {
      const routineResult = coverageVerdict.getRoutineResult();
      if (routineResult) {
        return mergePostEvidenceRoutineResult(input, prepared, routineResult);
      }
      // The composer claims it yielded the turn, but the sink never approved a
      // yield — a composer contract violation. Record it rather than silently
      // falling through to a normal turn with whatever response the composer gave.
      prepared.stages.push(stage({
        id: "answer_coverage_yield_without_routine",
        kind: "answer_coverage_yield_without_routine",
        status: "fallback",
        outputs: { reason: "composer_yielded_without_routine_result" },
      }));
    }

    const responseEvent = createResponseEvent(input.sessionId, response);
    await input.stores.appendEvent(responseEvent);
    prepared.events.push(responseEvent);

    return createProcessTurnResult({
      sessionId: input.sessionId,
      events: prepared.events,
      decision: prepared.decision,
      outcomes: prepared.outcomes,
      response,
      trace: createTrace(prepared.stages, composeAdherenceLinks(response)),
      awaitingSkillInput: prepared.awaitingSkillInput,
    });
  }

  async *processTurnStream(input: ProcessTurnStreamInput): AsyncIterable<ProcessTurnStreamEvent> {
    const opened = await this.openTurn(input);
    if (opened.claimed) {
      const resumed = opened.claimed;
      const chunks = input.composer.streamCommitted?.(resumed.response)
        ?? (resumed.response.answer ? [resumed.response.answer] : []);
      for (const text of chunks) {
        if (text) {
          yield { type: "delta", sessionId: input.sessionId, text };
        }
      }
      yield { type: "final", result: resumed };
      return;
    }
    const prepared = await this.prepareTurn(input, opened);
    let response: RenderableTurn | null = null;
    let finalMetadata: Record<string, unknown> | undefined;
    const composeStartedAt = Date.now();
    reportProgress(input, "composing");
    const coverageVerdict = createCoverageVerdictSink(coverageVerdictSinkDeps(input, prepared, composeStartedAt));

    for await (const event of input.composer.stream({
      turn: prepared.composeTurn,
      outcomes: prepared.outcomes,
      decision: prepared.decision,
      coverageVerdict: coverageVerdict.sink,
    })) {
      if (response) {
        throw new Error("conversation_stream_event_after_final");
      }
      if (event.type === "delta") {
        yield {
          type: "delta",
          sessionId: input.sessionId,
          text: event.text,
          metadata: event.metadata,
        };
        continue;
      }
      response = event.response;
      finalMetadata = event.metadata;
    }

    if (!response) {
      throw new Error("conversation_stream_missing_final");
    }

    const composeCompletedAt = Date.now();
    prepared.stages.push(timedStage(composeStartedAt, composeCompletedAt, {
      id: "compose",
      kind: "compose",
      status: "applied",
      outputs: composeOutputsFor(response, prepared.outcomes, { streamed: true }),
      metrics: composeTraceMetricsFor(response),
    }));

    if (response.yielded) {
      const routineResult = coverageVerdict.getRoutineResult();
      if (routineResult) {
        const result = mergePostEvidenceRoutineResult(input, prepared, routineResult);
        const chunks = input.composer.streamCommitted?.(routineResult.response)
          ?? (routineResult.response.answer ? [routineResult.response.answer] : []);
        for (const text of chunks) {
          if (text) yield { type: "delta", sessionId: input.sessionId, text };
        }
        yield { type: "final", result };
        return;
      }
      // The composer claims it yielded the turn, but the sink never approved a
      // yield — a composer contract violation. Record it rather than silently
      // falling through to a normal turn with whatever response the composer gave.
      prepared.stages.push(stage({
        id: "answer_coverage_yield_without_routine",
        kind: "answer_coverage_yield_without_routine",
        status: "fallback",
        outputs: { reason: "composer_yielded_without_routine_result" },
      }));
    }

    const responseEvent = createResponseEvent(input.sessionId, response);
    await input.stores.appendEvent(responseEvent);
    prepared.events.push(responseEvent);

    yield {
      type: "final",
      result: createProcessTurnResult({
        sessionId: input.sessionId,
        events: prepared.events,
        decision: prepared.decision,
        outcomes: prepared.outcomes,
        response,
        trace: createTrace(prepared.stages, composeAdherenceLinks(response)),
        awaitingSkillInput: prepared.awaitingSkillInput,
      }),
      metadata: finalMetadata,
    };
  }
}

export const createConversationEngine = (): ConversationEngine => new DefaultConversationEngine();

export { answerCoverageHeadParseOutcome } from "./coverageVerdictSink.js";

export { DefaultRoutineRunner } from "./routineRunner.js";
export { declaredSlotVariables, sensitiveSlotKeys } from "./routineSlotValues.js";
export {
  collectedSlotsForStep,
  isSlotCollectionStepSatisfied,
} from "./slotCollectionStep.js";
export { resumeAwaitingDecision } from "./awaitingDecision.js";
export {
  coverageCriteriaMatches,
  DefaultSteeringResolver,
  directiveMatchToSteering,
  isDirectiveEligibleForTurn,
  steeringForKnownVerdict,
} from "./steering.js";
export {
  correctableSlots,
  verifySlotCorrection,
  type SlotCorrectionResult,
  type SlotCorrectionRejection,
} from "./slotCorrection.js";
export { completedRunSentValues, endedRunTerminalKind } from "./routineEnding.js";
export { checkSlotValue } from "./slotValue.js";
export type { RoutineItemPickEvent, RoutineItemPickObserver } from "./itemSelection.js";
export {
  clarificationStage,
  decideClarification,
  orderClarificationCandidates,
  resolvePendingClarification,
  type ClarificationDecisionContext,
  type PendingClarificationResolution,
} from "./clarification.js";
