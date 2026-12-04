import { z } from "zod";

import {
  ConversationSkills,
  countLiveSkillFallbacks,
  type AgentSkillRepositoryPort,
  type AgentSkillRunDefinition,
  type AgentSkillSpine,
  type AgentSkillTurnPolicyPort,
} from "../../agentSkills/public.js";
import { skillContextSnapshot } from "../../context-variables/public.js";
import {
  buildSnippet,
  readRetrievalResult,
  type AgenticRetrievalToolFactory,
  type FinalPromptContext,
  type RegisteredChunk,
} from "../../retrieval/public.js";
import {
  noopSkillEmitPort,
  type SkillDispatchResult,
  type SkillExecution,
  type SkillExecutorRegistry,
} from "../../skills/public.js";
import { withConversationSkills, type ConversationSkillSet } from "../../../shared/domain/conversationSkills.js";
import type { ConversationDurability, SkillEffectPolicy, TurnExecutionMode } from "../../../shared/domain/turnExecutionMode.js";
import {
  skillEffectSuppressionReason,
  type SkillEffectSuppressionReason,
  type SkillEffectSuppressionSite,
  type SuppressedSkillEffect,
  type SuppressedSkillEffectsSource,
} from "../../../shared/domain/suppressedSkillEffect.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import {
  AGENT_SKILL_OUTCOME_KIND,
  hasRenderableResult,
  type AgentSkillTurnRuntime,
  type AgentSkillTurnSkillProvider,
} from "./agentSkillTurnSkillProvider.js";
import type { PreparedSession } from "./chatSessionPreparer.js";
import {
  toConversationAgentConfig,
  toConversationInputEvent,
  toConversationMessages,
  turnReferenceTimeZone,
} from "./conversationContractMappers.js";
import { buildPreparedTurnOutcome } from "./preparedTurnOutcome.js";
import type { TurnOutcome, TurnOutcomeRenderer, TurnSkill } from "./turnOutcome.js";

interface RepositoryAgentSkillTurnSkillProviderOptions {
  agentSkills: Pick<AgentSkillRepositoryPort, "listByAgent">;
  executorRegistry: SkillExecutorRegistry;
  /** Which skills a turn offers, what each runs as, and whether a run may go ahead (agentSkills). */
  turnPolicy: AgentSkillTurnPolicyPort;
  /**
   * Chat's renderer for a completed skill result (`ChatTurnRuntime.skillResultRenderer`):
   * the agent's model writes the visitor's reply from the text the bound skill returned.
   */
  skillResultRenderer: TurnOutcomeRenderer;
  metricsRegistry?: Pick<MetricsRegistry, "incrementCounter"> | null;
  logger?: Pick<AppLogger, "warn">;
}

const STAGED_TOOL_NAME_PREFIX = "skill_";
const STAGED_TOOL_NAME_MAX_LENGTH = 64;

const stagedToolInputSchema = z.object({
  query: z.string().trim().min(1).optional(),
}).strict();

const stagedToolOutputSchema = z.object({
  ok: z.boolean(),
  skillName: z.string(),
  directiveNames: z.array(z.string()),
  status: z.string().optional(),
  error: z.string().optional(),
  found: z.boolean().optional(),
  sourceCount: z.number().int().nonnegative().optional(),
  results: z.array(z.object({
    chunkId: z.string(),
    documentId: z.string(),
    title: z.string(),
    snippet: z.string(),
    score: z.number(),
  })).optional(),
});

type StagedToolInput = z.infer<typeof stagedToolInputSchema>;
type StagedToolOutput = z.infer<typeof stagedToolOutputSchema>;

const shortHash = (value: string): string => {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  }
  return Math.abs(hash).toString(36);
};

const stagedToolNameForSkill = (skillName: string): string => {
  const full = `${STAGED_TOOL_NAME_PREFIX}${skillName}`;
  if (full.length <= STAGED_TOOL_NAME_MAX_LENGTH) {
    return full;
  }
  const suffix = shortHash(skillName);
  const prefixLength = STAGED_TOOL_NAME_MAX_LENGTH - suffix.length - 1;
  return `${full.slice(0, prefixLength)}_${suffix}`;
};

const outcomeFor = (
  session: PreparedSession,
  skillName: string,
  outcome: TurnOutcome["outcome"],
): TurnOutcome => ({
  ...buildPreparedTurnOutcome(session, { kind: AGENT_SKILL_OUTCOME_KIND, skillName }),
  outcome,
});

/**
 * A dispatch that did not produce an answer. The reason rides both on `outputs`, which the
 * routine and replay views read, and on the contract's generic `error.code`, which the
 * engine records on the dispatch stage. The message is for operators, never the visitor.
 */
const settledFailure = (session: PreparedSession, skillName: string, reason: string): TurnOutcome =>
  outcomeFor(session, skillName, {
    status: "failed",
    outputs: { skill: skillName, reason },
    error: { code: reason, message: `Agent skill "${skillName}" did not answer the turn (${reason}).` },
  });

/**
 * Records one directive-bound dispatch that failed for a reason this provider decided. An
 * outcome the executor settled is logged by the executor; a policy outcome (suppression,
 * an ephemeral conversation) is the turn working as configured and is not logged here.
 */
type ReportDispatchFailure = (
  session: PreparedSession,
  agentSkill: AgentSkillSpine,
  reason: string,
  error?: unknown,
) => void;

/**
 * Identity and reason only: never the collected input, the tool's result, or the error's
 * message, which the logger's `err` serializer reduces to its class and code.
 */
const dispatchFailureReporter = (logger: Pick<AppLogger, "warn"> | undefined): ReportDispatchFailure =>
  (session, agentSkill, reason, error) => {
    logger?.warn({
      event: "agent_skill_turn_dispatch_failed",
      workspaceId: session.agent.workspaceId,
      agentId: session.agent.id,
      conversationId: session.conversation.id,
      skillName: agentSkill.skillName,
      kind: agentSkill.kind,
      reason,
      ...(error === undefined ? {} : { err: error }),
    }, "Agent skill turn dispatch failed");
  };

const collectedTurnInput = (session: PreparedSession): Record<string, unknown> => ({
  query: session.effectiveQuery,
  message: session.userMessage.content,
  pageContext: session.pageContext ?? null,
  context: skillContextSnapshot(session.resolvedContext),
});

const registeredChunkFromContext = (
  context: FinalPromptContext,
  snippetChars?: number,
): RegisteredChunk => ({
  chunkId: context.chunkId,
  documentId: context.documentId,
  title: context.title,
  snippet: buildSnippet(context, snippetChars),
  fullContent: context.content,
  similarity: context.relevanceScore,
  metadata: context.metadata,
  chunkIndex: context.chunkIndex,
  searchText: context.searchText,
});

/** The turn's execution policy, as one offered skill's runs check it. */
interface TurnRunPolicy {
  turnPolicy: AgentSkillTurnPolicyPort;
  skillEffects: SkillEffectPolicy | undefined;
  conversationDurability: ConversationDurability | undefined;
}

const runDenial = (
  policy: TurnRunPolicy,
  agentSkill: AgentSkillSpine,
  skill: AgentSkillRunDefinition,
  execution: SkillExecution,
) => policy.turnPolicy.runDenial({
  kind: agentSkill.kind,
  definition: { execution, requiresDurableConversation: skill.requiresDurableConversation },
  skillEffects: policy.skillEffects,
  conversationDurability: policy.conversationDurability,
});

const recordSafeTestSuppression = (
  metricsRegistry: Pick<MetricsRegistry, "incrementCounter"> | null | undefined,
  kind: AgentSkillSpine["kind"],
  surface: SkillEffectSuppressionSite,
): void => {
  metricsRegistry?.incrementCounter("agent_skill_safe_test_dispatch_total", {
    help: "Agent-skill executions suppressed by the safe-test execution policy.",
    labels: {
      outcome: "suppressed",
      reason: "suppressed_for_safe_test",
      skill_kind: kind,
      surface,
    },
  });
};

/** Records one suppressed run and returns the reason it settles with. */
type RecordSkillEffectSuppression = (
  agentSkill: AgentSkillSpine,
  site: SkillEffectSuppressionSite,
) => SkillEffectSuppressionReason;

/**
 * Counts a suppression by execution mode and site, adds it to the turn's collector, and
 * keeps the safe-test counter counting safe-test suppressions exactly as before.
 */
const skillEffectSuppressionRecorder = (
  metricsRegistry: Pick<MetricsRegistry, "incrementCounter"> | null | undefined,
  suppressedEffects: SuppressedSkillEffect[],
  executionMode: TurnExecutionMode | undefined,
): RecordSkillEffectSuppression => {
  const reason = skillEffectSuppressionReason(executionMode);
  return (agentSkill, site) => {
    metricsRegistry?.incrementCounter("agent_skill_effect_suppressed_total", {
      help: "Agent-skill executions a turn's execution mode suppressed, by mode and suppression site.",
      labels: { mode: executionMode ?? "live", site },
    });
    if (reason === "suppressed_for_safe_test") {
      recordSafeTestSuppression(metricsRegistry, agentSkill.kind, site);
    }
    suppressedEffects.push({ skillName: agentSkill.skillName, site });
    return reason;
  };
};

const turnSkillForAgentSkill = (
  agentSkill: AgentSkillSpine,
  executorRegistry: SkillExecutorRegistry,
  throwIfCancelled: () => void,
  runPolicy: TurnRunPolicy,
  recordSuppression: RecordSkillEffectSuppression,
  reportFailure: ReportDispatchFailure,
  renderer: TurnOutcomeRenderer,
  conversationSkills: ConversationSkillSet,
): TurnSkill => {
  const skill = runPolicy.turnPolicy.skillDefinition(agentSkill);
  const conversationDurability = runPolicy.conversationDurability;
  return {
    definition: { name: agentSkill.skillName, outcomeKinds: [AGENT_SKILL_OUTCOME_KIND] },
    selects: () => false,
    async dispatch(session) {
      const fail = (reason: string, error?: unknown): TurnOutcome => {
        reportFailure(session, agentSkill, reason, error);
        return settledFailure(session, agentSkill.skillName, reason);
      };
      // A skill the policy gives no definition (its kind declares no runtime) runs nothing.
      if (!skill?.execution) {
        return fail("no_execution");
      }
      // Suppression and an ephemeral conversation are the turn's execution policy, not
      // failures; suppression's counters record it.
      const denial = runDenial(runPolicy, agentSkill, skill, skill.execution);
      if (denial === "suppressed") {
        return settledFailure(session, agentSkill.skillName, recordSuppression(agentSkill, "turn"));
      }
      if (denial === "requires_durable_conversation") {
        return settledFailure(session, agentSkill.skillName, "requires_durable_conversation");
      }
      const executor = executorRegistry.resolve(skill.execution);
      if (!executor) {
        return fail("no_executor");
      }
      throwIfCancelled();
      let result: SkillDispatchResult;
      try {
        result = await executor.dispatch({
          skill,
          collected: collectedTurnInput(session),
          context: {
            workspaceId: session.agent.workspaceId,
            agentId: session.agent.id,
            sessionId: session.conversation.id,
            conversationId: session.conversation.id,
            conversationDurability: conversationDurability ?? "durable",
            messageId: session.userMessage.id,
            ...withConversationSkills(conversationSkills),
            turn: {
              agent: toConversationAgentConfig(session.agent),
              sessionId: session.conversation.id,
              inputEvent: {
                ...toConversationInputEvent(session.userMessage),
                content: session.effectiveQuery,
              },
              history: toConversationMessages(session.history),
              stagedContext: session.stagedContext,
              steering: session.directiveSteering?.rules ?? [],
              ...turnReferenceTimeZone(session),
            },
          },
          emit: noopSkillEmitPort,
        });
      } catch (error) {
        return fail("executor_error", error);
      }
      if (result.disposition !== "settled") {
        return fail("deferred");
      }
      // The executor logs the outcomes it settles (`external_skill_dispatch_failed`).
      if (result.outcome.status !== "completed") {
        return outcomeFor(session, agentSkill.skillName, result.outcome);
      }
      // The visitor's reply is written from the skill's text, or from its records where it shows cards.
      if (!hasRenderableResult(result.outcome, session)) {
        return fail("empty_answer");
      }
      return outcomeFor(session, agentSkill.skillName, result.outcome);
    },
    renderer,
  };
};

const matchedDirectiveNamesForSkill = (session: PreparedSession, skillName: string): string[] =>
  [...new Set((session.directiveSteering?.matches ?? [])
    .filter((match) => match.directive.binding?.kind === "skill" && match.directive.binding.skillName === skillName)
    .map((match) => match.directive.name))];

const stagedToolFactoryForAgentSkill = (
  agentSkill: AgentSkillSpine,
  executorRegistry: SkillExecutorRegistry,
  session: PreparedSession,
  directiveNames: readonly string[],
  throwIfCancelled: () => void,
  runPolicy: TurnRunPolicy,
  recordSuppression: RecordSkillEffectSuppression,
  conversationSkills: ConversationSkillSet,
): AgenticRetrievalToolFactory => ({ registry, snippetChars }) => {
  const skill = runPolicy.turnPolicy.skillDefinition(agentSkill);
  const conversationDurability = runPolicy.conversationDurability;
  const toolName = stagedToolNameForSkill(agentSkill.skillName);
  return [{
    name: toolName,
    description: [
      `Run the directive-staged lookup skill "${agentSkill.skillName}" and return workspace-grounded snippets.`,
      directiveNames.length > 0 ? `Matched directives: ${directiveNames.join(", ")}.` : "",
      "Use this when the current question needs this directive-specific lookup before finalizing evidence.",
    ].filter(Boolean).join(" "),
    inputSchema: stagedToolInputSchema,
    outputSchema: stagedToolOutputSchema,
    async invoke(input: StagedToolInput): Promise<StagedToolOutput> {
      if (!skill?.execution) {
        return { ok: false, skillName: agentSkill.skillName, directiveNames: [...directiveNames], error: "no_execution" };
      }
      const denial = runDenial(runPolicy, agentSkill, skill, skill.execution);
      if (denial === "suppressed") {
        return {
          ok: false,
          skillName: agentSkill.skillName,
          directiveNames: [...directiveNames],
          error: recordSuppression(agentSkill, "staged_tool"),
        };
      }
      if (denial === "requires_durable_conversation") {
        return {
          ok: false,
          skillName: agentSkill.skillName,
          directiveNames: [...directiveNames],
          error: "requires_durable_conversation",
        };
      }
      const executor = executorRegistry.resolve(skill.execution);
      if (!executor) {
        return { ok: false, skillName: agentSkill.skillName, directiveNames: [...directiveNames], error: "no_executor" };
      }
      const query = input.query?.trim() || session.effectiveQuery || session.userMessage.content;
      throwIfCancelled();
      const result = await executor.dispatch({
        skill,
        collected: {
          ...collectedTurnInput(session),
          query,
        },
        context: {
          workspaceId: session.agent.workspaceId,
          agentId: session.agent.id,
          sessionId: session.conversation.id,
          conversationId: session.conversation.id,
          conversationDurability: conversationDurability ?? "durable",
          messageId: session.userMessage.id,
          ...withConversationSkills(conversationSkills),
          turn: {
            agent: toConversationAgentConfig(session.agent),
            sessionId: session.conversation.id,
            inputEvent: {
              ...toConversationInputEvent(session.userMessage),
              content: query,
            },
            history: toConversationMessages(session.history),
            stagedContext: session.stagedContext,
            steering: session.directiveSteering?.rules ?? [],
            ...turnReferenceTimeZone(session),
          },
        },
        emit: noopSkillEmitPort,
      }).catch(() => null);
      if (!result) {
        return { ok: false, skillName: agentSkill.skillName, directiveNames: [...directiveNames], error: "executor_error" };
      }
      if (result.disposition !== "settled") {
        return {
          ok: false,
          skillName: agentSkill.skillName,
          directiveNames: [...directiveNames],
          status: "deferred",
          error: "deferred",
        };
      }
      const retrieval = readRetrievalResult(result.outcome);
      if (!retrieval) {
        return {
          ok: false,
          skillName: agentSkill.skillName,
          directiveNames: [...directiveNames],
          status: result.outcome.status,
          error: "missing_retrieval_result",
        };
      }
      const registered = retrieval.contexts.map((context) => registeredChunkFromContext(context, snippetChars));
      registry.record(registered);
      return {
        ok: true,
        skillName: agentSkill.skillName,
        directiveNames: [...directiveNames],
        status: result.outcome.status,
        found: registered.length > 0,
        sourceCount: registered.length,
        results: registered.map((chunk) => ({
          chunkId: chunk.chunkId,
          documentId: chunk.documentId,
          title: chunk.title,
          snippet: chunk.snippet,
          score: chunk.similarity,
        })),
      };
    },
    estimatedResultTokens: () => 800,
  }];
};

/**
 * Offers a turn the agent's directive-bindable skills as turn skills and its stageable ones as
 * agentic retrieval tools, and runs them through the skill executor registry. Which skills take
 * part, what each runs as, and whether a run may go ahead are agentSkills' turn policy.
 */
export class RepositoryAgentSkillTurnSkillProvider implements AgentSkillTurnSkillProvider {
  private readonly conversationSkills: ConversationSkills;

  constructor(private readonly options: RepositoryAgentSkillTurnSkillProviderOptions) {
    this.conversationSkills = new ConversationSkills({
      live: options.agentSkills,
      onLiveFallback: countLiveSkillFallbacks(options.metricsRegistry),
    });
  }

  async forSession(
    session: PreparedSession,
    coordination?: { throwIfCancelled?: () => void },
  ): Promise<AgentSkillTurnRuntime & SuppressedSkillEffectsSource> {
    const throwIfCancelled = coordination?.throwIfCancelled ?? (() => undefined);
    const suppressedEffects: SuppressedSkillEffect[] = [];
    const recordSuppression = skillEffectSuppressionRecorder(
      this.options.metricsRegistry,
      suppressedEffects,
      session.executionMode,
    );
    const reportFailure = dispatchFailureReporter(this.options.logger);
    const runPolicy: TurnRunPolicy = {
      turnPolicy: this.options.turnPolicy,
      skillEffects: session.skillEffects,
      conversationDurability: session.conversationDurability,
    };
    // Directives read from the conversation's frozen revision snapshot
    // (session.agent.authoredDirectives) so a pinned turn cannot see an operator's
    // in-flight live edit. Skills are frozen the same way: the release's set decides which
    // skills this turn offers, and every executor a skill reaches reads its row from that set
    // (carried on the invocation), live only when the release recorded no skills.
    const records = await this.conversationSkills.forTurn(session.agent);
    const skillStates = new Map<string, { enabled: boolean; turnCapable: boolean; stagingCapable: boolean; capabilityDenied?: boolean }>();
    const turnSkills: TurnSkill[] = [];
    const stagedRecords: AgentSkillSpine[] = [];
    for (const record of records) {
      const offer = await this.options.turnPolicy.offerFor(session.agent.workspaceId, record);
      skillStates.set(record.skillName, {
        enabled: record.enabled,
        turnCapable: offer.turnCapable,
        stagingCapable: offer.stagingCapable,
        ...(offer.capabilityDenied ? { capabilityDenied: true } : {}),
      });
      if (offer.claimsTurn) {
        turnSkills.push(turnSkillForAgentSkill(
          record,
          this.options.executorRegistry,
          throwIfCancelled,
          runPolicy,
          recordSuppression,
          reportFailure,
          this.options.skillResultRenderer,
          records,
        ));
      }
      if (offer.stagesTool) {
        stagedRecords.push(record);
      }
    }
    return {
      turnSkills,
      skillStates,
      agenticRetrievalToolFactories: (currentSession) => stagedRecords.flatMap((record) => {
        const directiveNames = matchedDirectiveNamesForSkill(currentSession, record.skillName);
        return directiveNames.length > 0
          ? [stagedToolFactoryForAgentSkill(
              record,
              this.options.executorRegistry,
              currentSession,
              directiveNames,
              throwIfCancelled,
              runPolicy,
              recordSuppression,
              records,
            )]
          : [];
      }),
      suppressedEffects: () => [...suppressedEffects],
    };
  }
}
