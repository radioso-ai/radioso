import {
  agentSkillExecution,
  type AgentSkillKindRuntimes,
  type AgentSkillRepositoryPort,
} from "../../../modules/agentSkills/public.js";
import {
  withConversationSkills,
  type ConversationSkill,
  type ConversationSkillSet,
} from "../../../shared/domain/conversationSkills.js";
import type {
  ContextResolverPort,
  ContextVariableScope,
} from "../../../modules/context-variables/public.js";
import {
  noopSkillEmitPort,
  type SkillDefinition,
  type SkillDispatchResult,
  type SkillExecution,
  type SkillExecutorRegistry,
  type SkillOutcome,
} from "../../../modules/skills/public.js";
import { agentSkillKindRuntimes } from "../agentSkillKindRuntimes.js";

/**
 * The kinds whose default execution may resolve a context variable. API request skills run from
 * routines only, so a context variable is never resolved through that kind's default; a resolver
 * skill whose config names an execution still runs it, whatever its kind.
 */
const contextResolverKinds: Partial<AgentSkillKindRuntimes> = { ...agentSkillKindRuntimes, api_request: undefined };

interface SkillBackedContextResolverOptions {
  agentSkills: Pick<AgentSkillRepositoryPort, "findById">;
  skillExecutorRegistry: SkillExecutorRegistry;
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
  }): Promise<{ value: unknown } | null> {
    // A conversation's release decides which resolver skill runs and how it is set; the live row
    // answers only for a conversation whose release recorded no skills.
    const agentSkill = input.conversationSkills
      ? input.conversationSkills.find((skill) => skill.id === input.resolverSkillId) ?? null
      : await this.options.agentSkills.findById(input.workspaceId, input.agentId, input.resolverSkillId);
    if (!agentSkill?.enabled) {
      return null;
    }

    const skill = skillDefinitionForAgentSkill(agentSkill);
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

type RuntimeSkillDefinition = SkillDefinition & {
  displayName?: string;
  execution?: SkillExecution;
  diagnostics?: Record<string, unknown>;
  steps?: unknown[];
  metadata?: Record<string, unknown>;
};

const skillDefinitionForAgentSkill = (agentSkill: ConversationSkill): RuntimeSkillDefinition => {
  return {
    name: agentSkill.skillName,
    displayName: agentSkill.skillName,
    description: "Context variable resolver skill routed through the skill executor registry.",
    owner: "platform",
    executionClass: "interactive",
    supportedCallers: [],
    requiredCapabilities: [],
    contractReferences: [],
    execution: agentSkillExecution(agentSkill, contextResolverKinds),
    diagnostics: {
      defined: true,
      shapeAware: false,
      strategyAware: false,
    },
    steps: [],
    metadata: {
      agentSkillId: agentSkill.id,
      agentSkillKind: agentSkill.kind,
      ...(agentSkill.kind === "retrieve" ? { retrieveConfig: agentSkill.config ?? {} } : {}),
    },
  };
};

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
