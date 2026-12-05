import type { AgentSkillKindRuntime } from "../../shared/domain/agentSkillKindRuntime.js";
import { capabilityNames } from "../../shared/domain/capabilityPolicy.js";
import type { RoutineSkillResolver } from "../routines/public.js";
import type { SkillDefinition } from "../skills/public.js";
import { CUSTOMER_EMAIL_SKILLS_ADAPTER } from "./executor/emailSkillExecutor.js";

/** What running a customer email skill needs, whether a routine step or a chat turn runs it. */
export const customerEmailSkillRuntime = {
  executorAdapter: CUSTOMER_EMAIL_SKILLS_ADAPTER,
  requiredCapabilities: [capabilityNames.externalSkills.invoke],
  resolvesContextVariables: true,
} as const satisfies AgentSkillKindRuntime;

const customerEmailRoutineSkillDefinition = (name: string): SkillDefinition => ({
  name,
  displayName: name,
  description: "Customer email skill routed through the skill executor registry.",
  owner: "platform",
  executionClass: "interactive",
  supportedCallers: [],
  requiredCapabilities: [...customerEmailSkillRuntime.requiredCapabilities],
  contractReferences: [],
  execution: { kind: "internal", adapter: customerEmailSkillRuntime.executorAdapter, enqueue: false },
  diagnostics: {
    defined: true,
    shapeAware: false,
    strategyAware: false,
  },
  steps: [],
});

export class CustomerEmailRoutineSkillResolver implements RoutineSkillResolver {
  private readonly skillNames: Set<string>;

  constructor(skillNames: Iterable<string>, private readonly delegate: RoutineSkillResolver | null = null) {
    this.skillNames = new Set(skillNames);
  }

  resolve(skillName: string): SkillDefinition | null {
    if (this.skillNames.has(skillName)) return customerEmailRoutineSkillDefinition(skillName);
    return this.delegate?.resolve(skillName) ?? null;
  }
}
