import type { RoutineSkillResolver } from "../routines/public.js";
import type { SkillDefinition } from "../skills/public.js";
import type { AgentSkillKindRuntime } from "../../shared/domain/agentSkillKindRuntime.js";
import { capabilityNames } from "../../shared/domain/capabilityPolicy.js";
import { EXTERNAL_SKILLS_ADAPTER } from "./executor/mcpSkillExecutor.js";

/** What running an external MCP skill needs, whether a routine step or a chat turn runs it. */
export const externalSkillRuntime = {
  executorAdapter: EXTERNAL_SKILLS_ADAPTER,
  requiredCapabilities: [capabilityNames.externalSkills.invoke],
  resolvesContextVariables: true,
} as const satisfies AgentSkillKindRuntime;

export const externalSkillRoutineDefinition = (name: string): SkillDefinition => ({
  name,
  displayName: name,
  description: "External skill routed through the skill executor registry.",
  owner: "mcp",
  executionClass: "interactive",
  supportedCallers: [],
  requiredCapabilities: [...externalSkillRuntime.requiredCapabilities],
  contractReferences: [],
  execution: { kind: "internal", adapter: externalSkillRuntime.executorAdapter, enqueue: false },
  diagnostics: {
    defined: true,
    shapeAware: false,
    strategyAware: false,
  },
  steps: [],
});

/**
 * Resolves routine skill names to the external-skills executor descriptor.
 * This is only the routing half; McpSkillExecutor enforces per-agent existence
 * and enabled-state checks, failing closed for non-authored skill names.
 */
export class ExternalSkillRoutineSkillResolver implements RoutineSkillResolver {
  resolve(skillName: string): SkillDefinition {
    return externalSkillRoutineDefinition(skillName);
  }
}
