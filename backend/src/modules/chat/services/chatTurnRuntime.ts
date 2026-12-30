import type { ChatGateway } from "../contracts/chatGateway.js";
import { AssistantSuggestionExpansionService } from "./assistantSuggestionExpansionService.js";
import { ChatAnswerSupport } from "./chatAnswerSupport.js";
import {
  ChatAnswerPresenter,
  type SkillOutcomeCapabilityProvider,
} from "./chatAnswerPresenter.js";
import type { ChatActionSuggestionService } from "./actionSuggestions/chatActionSuggestionService.js";
import type { FallbackReplyComposer } from "./fallbackReplyComposer.js";
import type { TurnOutcomeRenderer, TurnSkill } from "./turnOutcome.js";
import { AssistantReplyComposer } from "./assistantReplyComposer.js";
import { RetrievalAnswerComposer, createRetrievalTurnSkill } from "./retrievalTurnSkill.js";
import { DIRECT_REPLY_CONFIG, createDirectTurnSkill } from "./directTurnSkill.js";
import { SKILL_RESULT_REPLY_CONFIG, createSkillResultTurnRenderer } from "./skillResultTurnRenderer.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import { CONTEXT_VARIABLES_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import type { EarlierActionResultStore } from "../contracts/earlierActionResults.js";
import { EarlierActionResults } from "./actionResults/earlierActionResults.js";
import type { ReplyBlockTurnFactory } from "./replyBlocks/replyBlockTurn.js";
import type { SkillResultReplyBlocks } from "./replyBlocks/skillResultReplyBlocks.js";
import type { RoutinePresentingSteps } from "./routines/routinePresentingStepRenderer.js";
import {
  createDirectiveAdherenceSideChannel,
  type DirectiveAdherenceTally,
} from "../../../shared/domain/directiveAdherence.js";
import type {
  DirectiveWithholdChecking,
  WithholdReviewFailure,
} from "../../../shared/domain/directiveWithholdReview.js";
import type { DirectiveWithholdCheckSummary } from "@radioso/conversation-contract";
import { setTraceAttributes } from "../../../shared/observability/tracing/operations.js";

export interface ChatTurnRuntimeDependencies {
  chatGateway: ChatGateway;
  fallbackReplyComposer: FallbackReplyComposer;
  chatActionSuggestionService?: ChatActionSuggestionService;
  skillOutcomeCapabilities: SkillOutcomeCapabilityProvider;
  metrics?: Pick<MetricsRegistry, "incrementCounter" | "observeHistogram"> | null;
  logger?: Pick<AppLogger, "debug" | "warn">;
  /** Composition's quick-reply kill switch (default true): false, every direct turn is composed. */
  quickReplyLaneEnabled?: boolean;
  /** Offers grounded answers the `present` head; without it, answers carry no reply blocks. */
  replyBlocks?: Pick<ReplyBlockTurnFactory, "forTurn">;
  /** Offers a skill's records the `present` head; without it, skill-result replies carry no reply blocks. */
  skillResultReplyBlocks?: Pick<SkillResultReplyBlocks, "offerFor">;
  /**
   * Checks a grounded answer whose plan withholds something for one of the agent's own
   * directives before it ships (#1959); without it, every answer ships as written.
   */
  withholdCheck?: DirectiveWithholdChecking;
  /**
   * Where a stored conversation keeps the action results its replies told the visitor (#2045);
   * without it, only a conversation that carries them in its messages can repeat one.
   */
  earlierActionResults?: EarlierActionResultStore;
}

/**
 * The per-turn collaborators a chat host consumes to answer: the answer presenter
 * (it owns suggestion expansion) and the registered terminal-answer skills. Built
 * once and handed to the host; the host never re-assembles it. Each skill owns its
 * own generation, presentation, and grounded-miss reconcile, so the host needs
 * neither the answer-support helpers nor the fallback composer the skills are wired
 * with — those stay internal to this factory.
 */
export interface ChatTurnRuntime {
  chatAnswerPresenter: ChatAnswerPresenter;
  turnSkills: TurnSkill[];
  /**
   * Renders a directive-bound agent skill's completed result as the agent's own reply.
   * Composition hands it to the agent-skill turn provider, whose turn skills render
   * through it.
   */
  skillResultRenderer: TurnOutcomeRenderer;
  /** Writes a routine step that shows a skill step's results, and counts how each came out (#1763). */
  presentingSteps: RoutinePresentingSteps;
  metrics?: Pick<MetricsRegistry, "incrementCounter" | "observeHistogram"> | null;
}

const DIRECTIVE_ADHERENCE_VERDICT_LABELS: Record<keyof DirectiveAdherenceTally, string> = {
  satisfied: "satisfied",
  unsatisfied: "unsatisfied",
  notApplicable: "not_applicable",
  ungraded: "ungraded",
};

/**
 * One count per rendered directive rule per grounded answer, by the answer's own
 * verdict: `ungraded` is a rule the answer was shown and returned no grade for
 * (#1575). The verdict is the only label, so the series stays four wide.
 */
const recordDirectiveAdherenceTally = (
  metrics: ChatTurnRuntimeDependencies["metrics"],
  tally: DirectiveAdherenceTally,
): void => {
  for (const [key, verdict] of Object.entries(DIRECTIVE_ADHERENCE_VERDICT_LABELS) as Array<[keyof DirectiveAdherenceTally, string]>) {
    if (tally[key] > 0) {
      metrics?.incrementCounter("chat_directive_adherence_verdicts_total", {
        help: "Directive rules rendered into grounded answers, by the answer's own adherence verdict",
        labels: { verdict },
        value: tally[key],
      });
    }
  }
};

/** The outcomes whose shipped answer a check never confirmed kept its commitments. */
const UNCONFIRMED_WITHHOLD_OUTCOMES: ReadonlySet<DirectiveWithholdCheckSummary["outcome"]> = new Set([
  "regenerated_broken",
  "regeneration_failed",
  "check_failed",
  "regenerated_check_failed",
]);

/**
 * One count and one latency per checked answer, by outcome (six values), and the outcome on
 * the turn's span. A shipped answer that still breaks a commitment, a regeneration that failed,
 * or a check that returned no verdict is logged at warn with why; the rest at debug. Enum,
 * counts, and time only (#1959).
 */
const recordWithholdCheckOutcome = (
  deps: Pick<ChatTurnRuntimeDependencies, "metrics" | "logger">,
  summary: DirectiveWithholdCheckSummary,
  failure: WithholdReviewFailure | undefined,
): void => {
  const labels = { outcome: summary.outcome };
  deps.metrics?.incrementCounter("chat_directive_withhold_checks_total", {
    help: "Grounded answers checked against their withhold commitments, by outcome",
    labels,
  });
  deps.metrics?.observeHistogram("chat_directive_withhold_check_duration_ms", {
    help: "Time spent checking a grounded answer's withhold commitments, including any regeneration",
    labels,
    value: summary.latencyMs,
  });
  setTraceAttributes({ "directive.withhold_check.outcome": summary.outcome });
  const payload = {
    event: "directive_withhold_check",
    outcome: summary.outcome,
    checkedCount: summary.checkedDirectives.length,
    brokenCount: summary.brokenDirectives.length,
    latencyMs: summary.latencyMs,
    ...(failure ? { failure } : {}),
  };
  if (UNCONFIRMED_WITHHOLD_OUTCOMES.has(summary.outcome)) {
    deps.logger?.warn(payload, "A grounded answer's withhold check did not confirm the answer kept its commitments");
  } else {
    deps.logger?.debug(payload, "Checked a grounded answer against its withhold commitments");
  }
};

/**
 * Assembles the chat module's turn runtime. Composition supplies the external
 * collaborators (gateway, fallback composer, suggestion service, capability
 * provider); this factory owns which terminal-answer capabilities exist
 * (retrieval, direct), the renderer for a bound skill's result, and how their
 * composers are wired. Adding a capability is a registration here, not a branch
 * in the host's turn loop — the host receives `turnSkills` and selects among them
 * by route.
 */
export const buildChatTurnRuntime = (
  deps: ChatTurnRuntimeDependencies,
): ChatTurnRuntime => {
  const answerSupport = new ChatAnswerSupport(CONTEXT_VARIABLES_BEHAVIOR.renderBound, deps.logger);
  const chatAnswerPresenter = new ChatAnswerPresenter(
    new AssistantSuggestionExpansionService(),
    deps.chatActionSuggestionService,
    deps.skillOutcomeCapabilities,
    deps.metrics,
  );
  const turnSkills: TurnSkill[] = [
    createRetrievalTurnSkill(
      new RetrievalAnswerComposer(
        answerSupport,
        deps.chatGateway,
        chatAnswerPresenter,
        deps.fallbackReplyComposer,
        deps.metrics,
        // Directive adherence is wired in here, at composition — the composer only
        // sees the capability-neutral side-channel port, never the directive domain.
        {
          forSteeringRules: (rules) => createDirectiveAdherenceSideChannel(rules, {
            ...(deps.logger ? { logger: deps.logger } : {}),
            onTally: (tally) => recordDirectiveAdherenceTally(deps.metrics, tally),
            ...(deps.withholdCheck
              ? {
                  withhold: {
                    ...deps.withholdCheck,
                    onOutcome: (summary, failure) => recordWithholdCheckOutcome(deps, summary, failure),
                  },
                }
              : {}),
          }),
        },
        deps.replyBlocks,
        new EarlierActionResults(deps.earlierActionResults, deps.logger),
      ),
    ),
    createDirectTurnSkill(
      new AssistantReplyComposer(
        answerSupport,
        deps.chatGateway,
        chatAnswerPresenter,
        deps.fallbackReplyComposer,
        DIRECT_REPLY_CONFIG,
        deps.metrics,
      ),
      {
        presenter: chatAnswerPresenter,
        logger: deps.logger,
        metrics: deps.metrics,
        quickReplyLaneEnabled: deps.quickReplyLaneEnabled ?? true,
      },
    ),
  ];
  const skillResultRenderer = createSkillResultTurnRenderer(
    new AssistantReplyComposer(
      answerSupport,
      deps.chatGateway,
      chatAnswerPresenter,
      deps.fallbackReplyComposer,
      SKILL_RESULT_REPLY_CONFIG,
      deps.metrics,
    ),
    { logger: deps.logger, replyBlocks: deps.skillResultReplyBlocks },
  );
  return {
    chatAnswerPresenter,
    turnSkills,
    skillResultRenderer,
    presentingSteps: { skillResultRenderer, metrics: deps.metrics },
    metrics: deps.metrics,
  };
};
