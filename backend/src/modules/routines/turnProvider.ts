import { DefaultRoutineRunner } from "@radioso/conversation-engine";
import type {
  AnswerCoverageCriteria,
  ConversationModelGateway,
  ConversationCoverageRoutineActivator,
  ConversationRoutineActivator,
  ConversationRoutineReentryGate,
  ConversationRoutineRunner,
  ConversationRoutineSlotCorrection,
  Routine,
  TurnContext,
} from "@radioso/conversation-contract";
import {
  RoutineConsentReplyReader,
  RoutineConsentUnclearAnswerer,
  RoutineRegistry,
  startableRoutineRegistrations,
  RoutineNextStepSelector,
  RoutineReentryGate,
  RoutineSlotCorrector,
  RoutineStepRenderer,
  type RoutineGroundedAnswerRenderer,
  type RoutineRegistration,
} from "@radioso/conversation-defaults";

import { ConversationSkills, countLiveSkillFallbacks, type AgentSkillRepositoryPort } from "../agentSkills/public.js";
import type { ConversationSkillSet } from "../../shared/domain/conversationSkills.js";
import { routineContextRenderer } from "../context-variables/public.js";
import type { ClusteringEmbeddingPort } from "../embeddingProfiles/contracts/embeddingConsumers.js";
import type { CapabilityPolicy } from "../../shared/domain/capabilityPolicy.js";
import { registeredCapabilityNames } from "../../shared/domain/capabilityPolicy.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import { routineInvocableSkillNamesByKind, type SkillExecutorRegistry } from "../skills/public.js";
import { RoutineSkillExecutorDispatcher } from "./skillDispatcher.js";
import { ApprovalResumeEffectJournalDispatcher, type ApprovalResumeEffectJournal } from "./approvalResumeEffectJournal.js";
import type { ConversationDurability, SkillEffectPolicy } from "../../shared/domain/turnExecutionMode.js";
import { createRoutineSkillResolverChain } from "./routineSkillResolverChain.js";
import type { RoutineTriggerEmbeddingService } from "./routineTriggerEmbeddingService.js";
import { createRoutineActivationPrefilter } from "./routineActivationPrefilter.js";
import { createRoutineActionResults } from "./routineActionResults.js";
import { createRoutineTurnReporter } from "./routineTurnReporter.js";
import { startableRoutineCapabilities, type RoutineCapability } from "./routineCapabilities.js";
import { itemPickTelemetry } from "./itemPickTelemetry.js";
import { routineRankingTelemetry } from "./routineRankingTelemetry.js";
import { selectorCompletionTelemetry } from "./selectorCompletionTelemetry.js";
import { loadPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import { setTraceAttributes } from "../../shared/observability/tracing/operations.js";
import type { RoutineTurnReporter } from "./turnReport.js";
import { createDirectInvocationTurnPorts } from "./exposure/directInvocationTurn.js";
import type { RoutineInvocation } from "./exposure/routineInvocationValidator.js";
import {
  createRoutineConsentTurnPort,
  type RoutineConsentStore,
  type RoutineConsentTurnFacts,
} from "./consent/consentTurnPort.js";

interface RoutineRegistrationSource {
  load(input: { agentId: string; workspaceId?: string; agentRevisionId?: string }): Promise<RoutineRegistration[]>;
  loadPinned(input: { agentId: string; workspaceId?: string; agentRevisionId?: string; routineIds: string[] }): Promise<RoutineRegistration[]>;
  loadPreview(input: { agentId: string; routineIds: string[] }): Promise<RoutineRegistration[]>;
}

interface RoutineTurnPlanAdapters {
  activator(input: {
    handle?: unknown;
    registry: RoutineRegistry;
    fallback: ConversationRoutineActivator;
  }): ConversationRoutineActivator;
  reentryGate(input: {
    handle?: unknown;
    fallback: ConversationRoutineReentryGate;
  }): ConversationRoutineReentryGate;
  slotCorrection(input: {
    handle?: unknown;
    fallback: ConversationRoutineSlotCorrection;
  }): ConversationRoutineSlotCorrection;
}

interface RoutineTurnProviderDependencies {
  agentSkillRepository: Pick<AgentSkillRepositoryPort, "listByAgent">;
  capabilityPolicy: Pick<CapabilityPolicy, "can">;
  clusteringEmbeddings: ClusteringEmbeddingPort;
  embeddingModelForWorkspace: (workspaceId: string) => Promise<string>;
  logger: Pick<AppLogger, "debug" | "warn">;
  metricsRegistry?: MetricsRegistry | null;
  publishedRoutineSource: RoutineRegistrationSource;
  routineDefinitionRepository: Parameters<typeof createRoutineActivationPrefilter>[0]["routineDefinitionRepository"];
  routineRegistrations: readonly RoutineRegistration[];
  routineTriggerEmbeddingService: Pick<RoutineTriggerEmbeddingService, "persistPublished">;
  skillExecutorRegistry: SkillExecutorRegistry;
  approvalResumeEffectJournal: ApprovalResumeEffectJournal;
  turnPlanAdapters: RoutineTurnPlanAdapters;
  /**
   * What durable conversations recorded of their consents (#1544), never read for one no row is
   * kept for. Absent, no consent can be asked: a routine that reaches one takes its decline path.
   */
  consentStore?: RoutineConsentStore;
}

interface RoutineTurnScope {
  agentId: string;
  agentRevisionId?: string;
  workspaceId?: string;
  pinnedRoutineIds?: string[];
  previewRoutineIds?: string[];
}

interface RoutineTurnProvider {
  /**
   * The reporter `forTurn` would return, over the same routines, for a turn the
   * routine attempt is bypassed on (a routine suspended awaiting a decision keeps
   * the turn without running). Nothing is activated or resumed; null when the
   * agent has no routine at all.
   */
  reporterFor(input: RoutineTurnScope & { routineInvocation?: RoutineInvocation }): Promise<RoutineTurnReporter | null>;
  /**
   * The routines this conversation could start, by name and trigger, for a reply about what the
   * agent can do: the registrations `forTurn` activates through, narrowed by the same
   * eligibility gates and completed-routine suppression the routine registry ranks after. It
   * throws when the agent's routines cannot be read, so a caller never mistakes that for none.
   */
  describeStartable(input: RoutineTurnScope & { turn: TurnContext; completedRoutineIds: readonly string[] }): Promise<RoutineCapability[]>;
  forTurn(input: {
    modelGateway: ConversationModelGateway;
    agentId: string;
    agentRevisionId?: string;
    workspaceId?: string;
    accountId?: string;
    pinnedRoutineIds?: string[];
    previewRoutineIds?: string[];
    /**
     * A tool call naming one exposed routine. When present the turn admits that
     * routine directly (no prefilter, ranked match, coverage activation, reentry
     * gate, or slot correction) with the input as its initial variables.
     */
    routineInvocation?: RoutineInvocation;
    responseLanguage?: string | Promise<string | undefined>;
    groundedAnswerRenderer?: RoutineGroundedAnswerRenderer;
    throwIfCancelled?: () => void;
    turnPlan?: unknown;
    skillEffects?: SkillEffectPolicy;
    conversationDurability?: ConversationDurability;
    approvalResume?: { pendingDecisionId: string; optionId: string; payloadDigest: string };
    /**
     * Includes each filled slot's value on the routine sub-trace this turn's runner
     * produces. Absent/false for every live conversation; only a private replay (Test
     * Chat, eval) sets this.
     */
    includeSlotValues?: boolean;
    /**
     * The skills the conversation runs: the release's (`authoredAgentSkills` of the turn's agent).
     * Absent when the release recorded none, which reads the agent's live skills.
     */
    conversationSkills?: ConversationSkillSet;
    /** The conversation as consents read it (#1544); absent, no consent can be asked this turn. */
    consent?: RoutineConsentTurnFacts;
    /**
     * The consents of a conversation no row is kept for, held by its own session (Test Chat).
     * Absent, a durable conversation's consents are the workspace's records, and one no row is
     * kept for asks none.
     */
    consentStore?: RoutineConsentStore;
  }): Promise<{
    routines?: readonly Routine[];
    activator: ConversationRoutineActivator;
    /** Runs only after the engine has attached an assessed coverage signal. */
    coverageActivator?: ConversationCoverageRoutineActivator;
    runner: ConversationRoutineRunner;
    slotCorrection?: ConversationRoutineSlotCorrection;
    reentryGate?: ConversationRoutineReentryGate;
    /** Describes this turn's routine state for the reply envelope over the same routines. */
    reporter?: RoutineTurnReporter;
  } | null>;
}

const routineActivationPolicy = { floor: 0.4, margin: 0.15, askMargin: 0.15, maxOptions: 4 };

/**
 * Records on the turn spine what became of a message after a routine ended (#1714): `correction`,
 * `invalid_value` when the engine refused the new value for its type, or why no correction was
 * offered (`not_held`, `already_sent`, `new_request`, ...). The engine claims every correction
 * the corrector offers, since both read the slot through `correctableSlots`, so the value type
 * is the one check left that can turn an offer down, and it always does so through
 * `rejectInvalid`. An attribute on the active span, never a new span; never a value.
 */
const SLOT_CORRECTION_DECISION = "routine.slot_correction.decision";
const tracedSlotCorrection = (corrector: ConversationRoutineSlotCorrection): ConversationRoutineSlotCorrection => ({
  detect: async (input) => {
    const detection = await corrector.detect(input);
    setTraceAttributes({ [SLOT_CORRECTION_DECISION]: detection.kind === "correction" ? "correction" : detection.reason });
    return detection;
  },
  confirm: (input) => corrector.confirm(input),
  rejectInvalid: (input) => {
    setTraceAttributes({ [SLOT_CORRECTION_DECISION]: "invalid_value" });
    return corrector.rejectInvalid(input);
  },
});

const coverageCriteriaMatches = (criteria: AnswerCoverageCriteria, turn: TurnContext): boolean => {
  const assessment = turn.metadata?.answerCoverage;
  if (!assessment || typeof assessment !== "object" || !("availability" in assessment)) {
    return false;
  }
  if (assessment.availability !== "assessed" || !("coverage" in assessment) || !("reason" in assessment)) {
    return false;
  }
  const coverage = assessment.coverage;
  const reason = assessment.reason;
  return typeof coverage === "string"
    && typeof reason === "string"
    && criteria.coverage.includes(coverage as AnswerCoverageCriteria["coverage"][number])
    && (criteria.reasons === undefined || criteria.reasons.includes(reason as NonNullable<AnswerCoverageCriteria["reasons"]>[number]));
};

/**
 * The pinned ids the authored catalog must resolve. A built-in routine is served by
 * the process, never frozen into an agent revision or stored as a definition, so a pin
 * on one (an active or completed built-in routine) resolves to its registration and is
 * never looked up in the release. A pinned authored routine the release lacks stays the
 * source's integrity failure.
 */
const authoredPinnedRoutineIds = (
  pinnedRoutineIds: readonly string[],
  builtInRegistrations: readonly RoutineRegistration[],
): string[] => {
  const builtInRoutineIds = new Set(builtInRegistrations.map((registration) => registration.routine.id));
  return pinnedRoutineIds.filter((routineId) => !builtInRoutineIds.has(routineId));
};

/**
 * The routines one turn can see: the release's published definitions (gated by
 * workspace capability), with pinned and preview definitions replacing the same
 * routine id for every runtime path. Precedence is resolved here, once, so a
 * turn's activator, runner, and reporter all read one list.
 */
const loadEffectiveRegistrations = async (
  dependencies: Pick<RoutineTurnProviderDependencies, "capabilityPolicy" | "logger" | "publishedRoutineSource" | "routineRegistrations">,
  { agentId, agentRevisionId, workspaceId, pinnedRoutineIds = [], previewRoutineIds = [] }: RoutineTurnScope,
  // Strict, an unreadable published or pinned set throws instead of reading as no routines.
  { strict = false }: { strict?: boolean } = {},
): Promise<RoutineRegistration[]> => {
  let publishedRegistrations: RoutineRegistration[];
  try {
    publishedRegistrations = await dependencies.publishedRoutineSource.load({ agentId, workspaceId, agentRevisionId });
  } catch (error) {
    if (agentRevisionId || strict) throw error;
    dependencies.logger.warn(
      { agentId, err: error },
      "Published routine definitions failed to load; continuing without DB-backed routines",
    );
    publishedRegistrations = [];
  }

  // Operator-only workbench test override: make specific draft (or any-status)
  // definitions eligible this turn so an author can test-run an unpublished routine.
  let previewRegistrations: RoutineRegistration[] = [];
  if (previewRoutineIds.length > 0) {
    try {
      previewRegistrations = await dependencies.publishedRoutineSource.loadPreview({
        agentId,
        routineIds: previewRoutineIds,
      });
    } catch (error) {
      dependencies.logger.warn(
        { agentId, routineIds: previewRoutineIds, err: error },
        "Preview routine definitions failed to load; continuing without workbench draft routines",
      );
    }
  }

  // A pinned built-in stays under the capability gate below, the same gate its activation
  // passed: a workspace that loses the capability loses the built-in feature mid-routine too.
  const authoredPins = authoredPinnedRoutineIds(pinnedRoutineIds, dependencies.routineRegistrations);
  let pinnedRegistrations: RoutineRegistration[];
  try {
    pinnedRegistrations = await dependencies.publishedRoutineSource.loadPinned({
      agentId,
      workspaceId,
      agentRevisionId,
      routineIds: authoredPins,
    });
  } catch (error) {
    if (agentRevisionId || strict) throw error;
    dependencies.logger.warn(
      { agentId, routineIds: authoredPins, err: error },
      "Pinned routine definitions failed to load; continuing without resume-only DB-backed routines",
    );
    pinnedRegistrations = [];
  }

  const registrations = [
    ...dependencies.routineRegistrations,
    ...publishedRegistrations,
    ...previewRegistrations,
  ];
  const gatedRegistrations: RoutineRegistration[] = [];
  for (const registration of registrations) {
    const gateRef = registration.trigger.gateRef;
    if (!gateRef || !registeredCapabilityNames.has(gateRef)) {
      gatedRegistrations.push(registration);
      continue;
    }
    const decision = await dependencies.capabilityPolicy.can({ capability: gateRef, workspaceId });
    if (decision.allowed) {
      gatedRegistrations.push(registration);
    }
  }

  // Pinned and preview definitions replace the same routine ID for every
  // runtime path. Partition only after this precedence is resolved, otherwise
  // a coverage rule from an older version can leak into pre-evidence reentry.
  const effectiveRegistrationsById = new Map(
    gatedRegistrations.map((registration) => [registration.routine.id, registration] as const),
  );
  for (const registration of pinnedRegistrations) {
    effectiveRegistrationsById.set(registration.routine.id, registration);
  }
  for (const registration of previewRegistrations) {
    effectiveRegistrationsById.set(registration.routine.id, registration);
  }
  return [...effectiveRegistrationsById.values()];
};

export const createRoutineTurnProvider = (
  dependencies: RoutineTurnProviderDependencies,
): RoutineTurnProvider => {
  const skillsForTurn = new ConversationSkills({
    live: dependencies.agentSkillRepository,
    onLiveFallback: countLiveSkillFallbacks(dependencies.metricsRegistry),
  });
  return {
  async reporterFor({ routineInvocation, ...scope }) {
    const effectiveRegistrations = await loadEffectiveRegistrations(dependencies, scope);
    if (effectiveRegistrations.length === 0) {
      return null;
    }
    const routines = effectiveRegistrations.map((registration) => registration.routine);
    // The activator never runs on a bypassed turn, so a tool call it carried started nothing.
    return createRoutineTurnReporter(routines, routineInvocation
      ? { invocation: { toolName: routineInvocation.toolName, outcome: () => null } }
      : {});
  },
  async describeStartable({ turn, completedRoutineIds, ...scope }) {
    const registrations = await loadEffectiveRegistrations(dependencies, scope, { strict: true });
    return startableRoutineCapabilities(startableRoutineRegistrations(registrations, turn, completedRoutineIds));
  },
  async forTurn({
    modelGateway,
    agentId,
    agentRevisionId,
    workspaceId,
    accountId,
    pinnedRoutineIds = [],
    previewRoutineIds = [],
    routineInvocation,
    responseLanguage,
    groundedAnswerRenderer,
    throwIfCancelled,
    turnPlan,
    skillEffects,
    conversationDurability,
    approvalResume,
    includeSlotValues,
    conversationSkills,
    consent,
    consentStore = consent?.durable ? dependencies.consentStore : undefined,
  }) {
    const effectiveRegistrations = await loadEffectiveRegistrations(dependencies, {
      agentId,
      agentRevisionId,
      workspaceId,
      pinnedRoutineIds,
      previewRoutineIds,
    });

    const activationPrefilter = workspaceId
      ? createRoutineActivationPrefilter({
          accountId,
          clusteringEmbeddings: dependencies.clusteringEmbeddings,
          embeddingModelForWorkspace: dependencies.embeddingModelForWorkspace,
          logger: dependencies.logger,
          routineDefinitionRepository: dependencies.routineDefinitionRepository,
          selfHealTriggerEmbedding: ({ routineId, description, embedding, model }) => {
            void dependencies.routineTriggerEmbeddingService.persistPublished({
              workspaceId,
              agentId,
              routine: { id: routineId, activation: { triggerDescription: description } },
              precomputed: { embedding, model },
            });
          },
          workspaceId,
        })
      : undefined;
    const routineRegistryOptions = {
      policy: routineActivationPolicy,
      promptTemplate: loadPromptTemplate("chat/routine-ranked-activation.md"),
      ...(activationPrefilter ? { activationPrefilter } : {}),
      onRankings: routineRankingTelemetry({
        logger: dependencies.logger,
        metricsRegistry: dependencies.metricsRegistry ?? null,
        agentId,
        workspaceId,
      }),
    };
    // Coverage-gated candidates are already narrowed to a structural, coverage-
    // criteria match before this ranking step runs. The legacy ranked-activation
    // prompt asks whether the user's message "wants to start" a routine, which a
    // state-triggered fallback (its trigger describes a coverage gap, not a
    // topic) can never satisfy in its own words, so this path uses a differently
    // framed prompt. The embedding prefilter is deliberately omitted here too: it
    // scores cosine similarity between the user's message and the routine's
    // trigger description, which is a meaningful topic signal for legacy,
    // intent-phrased triggers but not for a coverage-gated trigger, which
    // describes a system state ("no answer found"), not a topic. No wording of
    // that trigger can make it embed close to an arbitrary unanswered question,
    // so running it through the same prefilter only produces false negatives.
    const coverageRoutineRegistryOptions = {
      policy: routineActivationPolicy,
      promptTemplate: loadPromptTemplate("chat/routine-coverage-ranked-activation.md"),
    };
    // A coverage-gated routine is deliberately absent from the historical
    // pre-retrieval registry. Its activation decision is made only after the
    // engine attaches the assessed signal to a turn with admitted evidence.
    const legacyRegistrations = effectiveRegistrations.filter(
      (registration) => registration.routine.activation?.coverageCriteria === undefined,
    );
    const coverageRegistrations = effectiveRegistrations.filter(
      (registration) => registration.routine.activation?.coverageCriteria !== undefined,
    );
    const routineRegistry = new RoutineRegistry(legacyRegistrations, routineRegistryOptions);
    const routines = effectiveRegistrations.map((registration) => registration.routine);
    if (routineRegistry.isEmpty && routines.length === 0) {
      return null;
    }

    // The skills this conversation runs: the release's, so a skill edit since that release changes
    // neither which names a routine resolves nor the row its executor reads. One set serves every
    // resolver in the chain and the executors the dispatcher reaches.
    let turnSkills: ConversationSkillSet | undefined = conversationSkills;
    try {
      if (!turnSkills && workspaceId) {
        turnSkills = await skillsForTurn.forTurn({ workspaceId, id: agentId });
      }
    } catch (error) {
      dependencies.logger.warn(
        { agentId, err: error },
        "Agent skills failed to load for routine routing; continuing without skill-backed steps",
      );
    }
    const byKind = routineInvocableSkillNamesByKind(turnSkills ?? []);
    const emailSkillNames = [...byKind.customer_email];
    const webhookSkillNames = [...byKind.webhook];
    const slackSkillNames = [...byKind.slack];
    // One set serves retrieve, notify and API request: each applies its own
    // enabled && routine_named filter (matching the authoring catalog).
    const retrieveSkills = (turnSkills ?? [])
      .filter((skill) => skill.kind === "retrieve")
      .map((skill) => ({
        skillName: skill.skillName,
        enabled: skill.enabled,
        invocationMode: skill.invocationMode,
        config: skill.config,
      }));
    const notifySkills = (turnSkills ?? [])
      .filter((skill) => skill.kind === "notify")
      .map((skill) => ({
        skillName: skill.skillName,
        enabled: skill.enabled,
        invocationMode: skill.invocationMode,
      }));
    const apiRequestSkills = (turnSkills ?? [])
      .filter((skill) => skill.kind === "api_request")
      .map((skill) => ({
        skillName: skill.skillName,
        enabled: skill.enabled,
        invocationMode: skill.invocationMode,
        config: skill.config,
      }));

    const reentryGate = dependencies.turnPlanAdapters.reentryGate({
      handle: turnPlan,
      fallback: new RoutineReentryGate(routines, modelGateway, {
        promptTemplate: loadPromptTemplate("chat/routine-reentry-gate.md"),
      }),
    });
    const legacyRoutineIds = new Set(legacyRegistrations.map((registration) => registration.routine.id));
    const preEvidenceReentryGate: ConversationRoutineReentryGate = {
      decide: (reentryInput) => legacyRoutineIds.has(reentryInput.completedState.routineId)
        ? reentryGate.decide(reentryInput)
        : Promise.resolve({ kind: "suppress" }),
    };
    const coverageReentryGate: ConversationRoutineReentryGate = {
      decide: (reentryInput) => {
        const registration = coverageRegistrations.find(
          (candidate) => candidate.routine.id === reentryInput.completedState.routineId,
        );
        return registration && coverageCriteriaMatches(registration.routine.activation!.coverageCriteria!, reentryInput.turn)
          ? reentryGate.decide(reentryInput)
          : Promise.resolve({ kind: "suppress" });
      },
    };

    const actionResults = createRoutineActionResults(routines);
    const direct = routineInvocation
      ? createDirectInvocationTurnPorts({
        registrations: effectiveRegistrations,
        routines,
        invocation: routineInvocation,
        actionResults,
        // Outcomes are counted where the reply reports them (the chat turn
        // lifecycle), so a call another routine kept from starting counts too.
        onOutcome: (outcome) => {
          if (outcome.kind === "unknown_tool") {
            dependencies.logger.warn(
              { agentId, agentRevisionId, toolName: routineInvocation.toolName },
              "Routine invocation named a tool no routine of this turn's release carries; answering normally",
            );
          }
        },
      })
      : null;

    const runner = new DefaultRoutineRunner(
      routines,
      new RoutineNextStepSelector(modelGateway, {
        promptTemplate: loadPromptTemplate("chat/routine-next-step.md"),
        slotsPromptTemplate: loadPromptTemplate("chat/routine-next-step-slots.md"),
        filledSlotsPromptTemplate: loadPromptTemplate("chat/routine-next-step-filled-slots.md"),
        dateRulePromptTemplate: loadPromptTemplate("chat/routine-next-step-date-rule.md"),
        relativeDatePromptTemplate: loadPromptTemplate("chat/routine-next-step-relative-date.md"),
        itemRulePromptTemplate: loadPromptTemplate("chat/routine-next-step-item-rule.md"),
        earlierSlotsPromptTemplate: loadPromptTemplate("chat/routine-next-step-earlier-slots.md"),
        slotFallbackPromptTemplate: loadPromptTemplate("chat/routine-next-step-slot-fallback.md"),
        openingMessagePromptTemplate: loadPromptTemplate("chat/routine-next-step-opening-message.md"),
        onCompletion: selectorCompletionTelemetry({
          logger: dependencies.logger,
          metricsRegistry: dependencies.metricsRegistry ?? null,
          agentId,
          workspaceId,
        }),
      }),
      new RoutineStepRenderer(modelGateway, {
        promptTemplate: loadPromptTemplate("chat/routine-step-reply.md"),
        terminalHandoffWithMessagePromptTemplate: loadPromptTemplate("chat/routine-step-terminal-handoff-with-message.md"),
        terminalHandoffDefaultPromptTemplate: loadPromptTemplate("chat/routine-step-terminal-handoff-default.md"),
        reaskPromptTemplate: loadPromptTemplate("chat/routine-step-reask.md"),
        reaskUnansweredPromptTemplate: loadPromptTemplate("chat/routine-step-reask-unanswered.md"),
        reaskUnreadablePromptTemplate: loadPromptTemplate("chat/routine-step-reask-unreadable.md"),
        reaskGapPromptTemplate: loadPromptTemplate("chat/routine-step-reask-gap.md"),
        reaskExhaustedGapPromptTemplate: loadPromptTemplate("chat/routine-step-reask-exhausted-gap.md"),
        reaskMissingSlotsPromptTemplate: loadPromptTemplate("chat/routine-step-reask-missing-slots.md"),
        reaskExhaustedPromptTemplate: loadPromptTemplate("chat/routine-step-reask-exhausted.md"),
        stuckHandoffPromptTemplate: loadPromptTemplate("chat/routine-step-stuck-handoff.md"),
        stepProgressPromptTemplate: loadPromptTemplate("chat/routine-step-progress.md"),
        stepEndingPromptTemplate: loadPromptTemplate("chat/routine-step-ending.md"),
        stepLookupPromptTemplate: loadPromptTemplate("chat/routine-step-lookup.md"),
        stepLookupUnsettledPromptTemplate: loadPromptTemplate("chat/routine-step-lookup-unsettled.md"),
        stepLookupStepOnlyPromptTemplate: loadPromptTemplate("chat/routine-step-lookup-step-only.md"),
        stepLookupAnswerPromptTemplate: loadPromptTemplate("chat/routine-step-lookup-answer.md"),
        stepToolResultsPromptTemplate: loadPromptTemplate("chat/routine-step-tool-results.md"),
        contextEvidencePromptTemplate: loadPromptTemplate("chat/routine-step-context-evidence.md"),
        stepSourcesPromptTemplate: loadPromptTemplate("chat/routine-step-sources.md"),
        stepSourcesToolResultsPromptTemplate: loadPromptTemplate("chat/routine-step-sources-tool-results.md"),
        stepSourcesNonePromptTemplate: loadPromptTemplate("chat/routine-step-sources-none.md"),
        responseLanguage,
        groundedAnswerRenderer,
        steeringPromptTemplate: loadPromptTemplate("chat/routine-step-steering.md"),
      }),
      actionResults.collectFrom((() => {
        const dispatcher = new RoutineSkillExecutorDispatcher(
          createRoutineSkillResolverChain({
            webhookSkillNames,
            emailSkillNames,
            slackSkillNames,
            retrieveSkills,
            notifySkills,
            apiRequestSkills,
          }),
          dependencies.skillExecutorRegistry,
          {
            workspaceId,
            ...(accountId ? { accountId } : {}),
            capabilityGate: (capability) => dependencies.capabilityPolicy.can({ capability, workspaceId }),
            metricsRegistry: dependencies.metricsRegistry ?? null,
            throwIfCancelled,
            skillEffects,
            conversationDurability,
            ...(turnSkills ? { conversationSkills: turnSkills } : {}),
          },
        );
        return approvalResume
          ? new ApprovalResumeEffectJournalDispatcher(
            dispatcher,
            dependencies.approvalResumeEffectJournal,
            approvalResume,
            dependencies.metricsRegistry ?? null,
          )
          : dispatcher;
      })()),
      // `{{context.<name>}}` in a step instruction reads staged visitor context through
      // the context-variables module, which owns what each variable may show.
      {
        contextRenderer: routineContextRenderer,
        includeSlotValues,
        onItemPick: itemPickTelemetry({ logger: dependencies.logger, metricsRegistry: dependencies.metricsRegistry ?? null, agentId, workspaceId }),
        ...(consent && consentStore
          ? {
              consent: createRoutineConsentTurnPort({
                facts: consent,
                store: consentStore,
                reader: new RoutineConsentReplyReader(modelGateway, {
                  promptTemplate: loadPromptTemplate("chat/routine-consent-reply.md"),
                }),
                answerer: new RoutineConsentUnclearAnswerer(modelGateway, {
                  promptTemplate: loadPromptTemplate("chat/routine-consent-unclear-answer.md"),
                }),
              }),
            }
          : {}),
        ...direct?.runnerOptions,
      },
    );

    if (routineInvocation && direct) {
      // Attributes on the turn spine (the active span), never a new span; counts only.
      setTraceAttributes({
        "routine.invocation.tool_name": routineInvocation.toolName,
        "routine.invocation.slot_count": direct.routine?.slots?.length ?? 0,
        "routine.invocation.prefilled_count": Object.keys(routineInvocation.input).length,
      });
      return {
        routines,
        reporter: direct.reporter,
        activator: direct.activator,
        slotCorrection: direct.slotCorrection,
        reentryGate: direct.reentryGate,
        runner,
      };
    }

    return {
      routines,
      reporter: createRoutineTurnReporter(routines, { actionResults }),
      activator: routineRegistry.isEmpty
        ? { activate: async () => null }
        : dependencies.turnPlanAdapters.activator({
            handle: turnPlan,
            registry: routineRegistry,
            fallback: routineRegistry.activator(modelGateway),
          }),
      ...(coverageRegistrations.length > 0
        ? {
            coverageActivator: {
              evaluateCandidates: ({ turn, suppressedRoutineIds = [] }) => {
                const suppressed = new Set(suppressedRoutineIds);
                return coverageRegistrations
                  .filter((registration) => coverageCriteriaMatches(registration.routine.activation!.coverageCriteria!, turn))
                  .map((registration) => {
                    const isSuppressed = suppressed.has(registration.routine.id)
                      && registration.routine.activation?.reentryMode !== "always";
                    return {
                      routineId: registration.routine.id,
                      decision: isSuppressed ? "suppressed" as const : "candidate" as const,
                      reasonCode: isSuppressed ? "completed_routine_suppressed" : "coverage_criteria_candidate",
                    };
                  });
              },
              activate: async (activationInput) => {
                const matchedRegistrations = coverageRegistrations.filter((registration) =>
                  coverageCriteriaMatches(registration.routine.activation!.coverageCriteria!, activationInput.turn),
                );
                if (matchedRegistrations.length === 0) {
                  return null;
                }
                return new RoutineRegistry(matchedRegistrations, coverageRoutineRegistryOptions)
                  .activator(modelGateway)
                  .activate(activationInput);
              },
              reentryGate: coverageReentryGate,
            },
          }
        : {}),
      slotCorrection: dependencies.turnPlanAdapters.slotCorrection({
        handle: turnPlan,
        fallback: tracedSlotCorrection(new RoutineSlotCorrector(routines, modelGateway, {
          detectPromptTemplate: loadPromptTemplate("chat/routine-slot-correction-detect.md"),
          confirmPromptTemplate: loadPromptTemplate("chat/routine-slot-correction-confirm.md"),
          invalidPromptTemplate: loadPromptTemplate("chat/routine-slot-correction-invalid.md"),
        })),
      }),
      reentryGate: preEvidenceReentryGate,
      runner,
    };
  },
  };
};
