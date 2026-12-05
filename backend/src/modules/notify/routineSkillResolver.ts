import type { RoutineSkillResolver } from "../routines/public.js";
import type { SkillDefinition } from "../skills/public.js";
import type { AgentSkillKindRuntime } from "../../shared/domain/agentSkillKindRuntime.js";
import { isRoutineNamedSkill } from "../../shared/domain/routineNamedSkill.js";
import { NOTIFY_SKILLS_ADAPTER } from "./notifyExecutor.js";

export interface NotifyRoutineSkillRecord {
  skillName: string;
  enabled: boolean;
  invocationMode: string;
}

/** What running a notify skill needs, whether a routine step or a chat turn runs it. */
export const notifySkillRuntime = {
  executorAdapter: NOTIFY_SKILLS_ADAPTER,
  requiredCapabilities: [],
  // ConfiguredContactDeliveryResolver resolves delivery through the persisted
  // conversation row; an ephemeral (replay/test) conversation has none to resolve.
  requiresDurableConversation: true,
  // A resolver hands its skill the visitor's scope, never the conversation a contact request is for.
  resolvesContextVariables: false,
} as const satisfies AgentSkillKindRuntime;

const notifyRoutineSkillDefinition = (name: string): SkillDefinition => ({
  name,
  displayName: name,
  description: "Notify skill routed through the skill executor registry.",
  owner: "platform",
  executionClass: "interactive",
  supportedCallers: [],
  requiredCapabilities: [...notifySkillRuntime.requiredCapabilities],
  contractReferences: [],
  execution: { kind: "internal", adapter: notifySkillRuntime.executorAdapter, enqueue: false },
  diagnostics: {
    defined: true,
    shapeAware: false,
    strategyAware: false,
  },
  steps: [],
  requiresDurableConversation: notifySkillRuntime.requiresDurableConversation,
});

/**
 * Resolves a routine tool step's `toolRef` to a notify skill's execution
 * descriptor. Filters on `enabled && invocationMode === "routine_named"` —
 * the same filter `SkillAuthoringCatalogService` applies when it lists notify
 * skills for routine authoring (`skillAuthoringCatalog.ts`), so a name the
 * catalog offers an author is always a name this resolver can route, and vice
 * versa. Modelled on `RetrieveRoutineSkillResolver`, the other resolver that
 * mirrors the catalog's own filter rather than accepting any enabled row.
 */
export class NotifyRoutineSkillResolver implements RoutineSkillResolver {
  private readonly skillNames: Set<string>;

  constructor(
    records: Iterable<NotifyRoutineSkillRecord>,
    private readonly delegate: RoutineSkillResolver | null = null,
  ) {
    this.skillNames = new Set(
      [...records]
        .filter(isRoutineNamedSkill)
        .map((record) => record.skillName),
    );
  }

  resolve(skillName: string): SkillDefinition | null {
    if (this.skillNames.has(skillName)) return notifyRoutineSkillDefinition(skillName);
    return this.delegate?.resolve(skillName) ?? null;
  }
}
