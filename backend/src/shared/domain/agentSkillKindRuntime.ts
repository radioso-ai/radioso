/**
 * What running one kind of agent skill needs, whether a routine step or a chat turn runs it. Each
 * kind's own module declares it beside its routine skill resolver, which reads the same
 * declaration, and composition assembles the per-kind table the agentSkills module reads.
 *
 * The contract lives here, below the modules, because the kind modules sit on the far side of
 * the module cycle agentSkills is in, and one of them (apiRequestSkills) imports no other module.
 */
export interface AgentSkillKindRuntime {
  /** The executor adapter a skill of this kind runs through when its config names no execution. */
  readonly executorAdapter: string;
  /** The workspace capabilities running a skill of this kind requires. */
  readonly requiredCapabilities: readonly string[];
  /** The kind's executor resolves delivery or state through the persisted conversation row. */
  readonly requiresDurableConversation?: boolean;
  /**
   * A skill of this kind can resolve a context variable: its executor answers from the variable's
   * name and the visitor's scope, the only inputs a resolver hands it.
   */
  readonly resolvesContextVariables: boolean;
}

/**
 * Why a context variable's resolver skill runs nothing: its kind never resolves a context variable
 * (or no runtime declares the kind), or the workspace denies a capability the kind requires.
 */
export type ContextResolverSkillRefusal = "kind_not_resolvable" | "capability_denied";
