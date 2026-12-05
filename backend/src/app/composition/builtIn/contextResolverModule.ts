import {
  contextResolverSkillRun,
  type AgentSkillRepositoryPort,
} from "../../../modules/agentSkills/public.js";
import type { CapabilityPolicy } from "../../../shared/domain/capabilityPolicy.js";
import {
  withConversationSkills,
  type ConversationSkillSet,
} from "../../../shared/domain/conversationSkills.js";
import type {
  ContextResolution,
  ContextResolverPort,
  ContextVariableScope,
} from "../../../modules/context-variables/public.js";
import {
  noopSkillEmitPort,
  type SkillDispatchResult,
  type SkillExecutorRegistry,
  type SkillOutcome,
} from "../../../modules/skills/public.js";
import { agentSkillKindRuntimes } from "../agentSkillKindRuntimes.js";

interface SkillBackedContextResolverOptions {
  agentSkills: Pick<AgentSkillRepositoryPort, "findById">;
  skillExecutorRegistry: SkillExecutorRegistry;
  /** The workspace's capability policy, which decides whether the resolver skill may run at all. */
  capabilityPolicy: Pick<CapabilityPolicy, "can">;
}

export class SkillBackedContextResolver implements ContextResolverPort {
  constructor(private readonly options: SkillBackedContextResolverOptions) {}

  async resolve(input: {
    workspaceId: string;
    agentId: string;
    resolverSkillId: string;
    variableName: string;
    scope: ContextVariableScope;
    signal?: AbortSignal;
    conversationSkills?: ConversationSkillSet;
  }): Promise<ContextResolution> {
    // A conversation's release decides which resolver skill runs and how it is set; the live row
    // answers only for a conversation whose release recorded no skills.
    const agentSkill = input.conversationSkills
      ? input.conversationSkills.find((skill) => skill.id === input.resolverSkillId) ?? null
      : await this.options.agentSkills.findById(input.workspaceId, input.agentId, input.resolverSkillId);
    if (!agentSkill?.enabled) {
      return null;
    }

    const run = await contextResolverSkillRun(input.workspaceId, agentSkill, {
      kinds: agentSkillKindRuntimes,
      capabilityPolicy: this.options.capabilityPolicy,
    });
    if ("refused" in run) {
      return run;
    }
    const skill = run.definition;
    if (!skill.execution) {
      return null;
    }

    const executor = this.options.skillExecutorRegistry.resolve(skill.execution);
    if (!executor) {
      return null;
    }

    let result: SkillDispatchResult;
    try {
      result = await executor.dispatch({
        skill,
        collected: {
          variableName: input.variableName,
          scope: input.scope,
        },
        context: {
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          sessionId: input.scope.id,
          variableName: input.variableName,
          ...withConversationSkills(input.conversationSkills),
        },
        emit: noopSkillEmitPort,
        signal: input.signal,
      });
    } catch {
      return null;
    }

    if (result.disposition !== "settled" || !isSuccessfulOutcome(result.outcome)) {
      return null;
    }
    return extractResolverValue(result.outcome);
  }
}

const isSuccessfulOutcome = (outcome: SkillOutcome): boolean => {
  const status = outcome.status as string;
  return status === "completed" || status === "delivered";
};

const extractResolverValue = (outcome: SkillOutcome): { value: unknown } | null => {
  const outputs = outcome.outputs;
  if (!outputs) {
    return null;
  }
  if (Object.prototype.hasOwnProperty.call(outputs, "value")) {
    return { value: outputs.value };
  }
  if (Object.prototype.hasOwnProperty.call(outputs, "data")) {
    return { value: outputs.data };
  }
  if (Object.keys(outputs).length > 0) {
    return { value: outputs };
  }
  return null;
};
