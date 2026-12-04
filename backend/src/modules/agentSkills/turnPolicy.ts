import type { SkillExecution } from "../skills/public.js";
import { skillActsOutsideConversation } from "../retrieval/public.js";
import type { CapabilityPolicy } from "../../shared/domain/capabilityPolicy.js";
import type { ConversationDurability, SkillEffectPolicy } from "../../shared/domain/turnExecutionMode.js";
import type { AgentSkillKind, AgentSkillSpine } from "./domain.js";
import {
  agentSkillExecution,
  agentSkillKindRuntime,
  agentSkillRunDefinition,
  type AgentSkillKindRuntimes,
  type AgentSkillRunDefinition,
} from "./skillExecution.js";

/**
 * Skill kinds a directive binding may claim a chat turn with. Only `external_mcp`
 * executors settle with answer text the agent's reply can be written from;
 * `retrieve` deliberately returns raw contexts (the chat turn loop owns answer
 * composition — routing it through the retrieval composer is the route-steering
 * follow-up), and the action kinds (webhook, slack, email, notify) settle with
 * outputs only, which leave the reply nothing to be written from. `api_request`
 * runs only from routines, which collect its inputs and branch on its outputs.
 */
const TURN_BINDABLE_KINDS: ReadonlySet<AgentSkillKind> = new Set(["external_mcp"]);
/** Skill kinds a matched directive may stage as an agentic retrieval tool. */
const AGENTIC_STAGEABLE_KINDS: ReadonlySet<AgentSkillKind> = new Set(["retrieve"]);

/** How one agent skill takes part in a chat turn. */
export interface AgentSkillTurnOffer {
  /** The skill's kind and invocation mode let a directive binding claim a turn with it. */
  readonly turnCapable: boolean;
  /** The skill's kind and invocation mode let a matched directive stage it as an agentic retrieval tool. */
  readonly stagingCapable: boolean;
  /** The workspace denies a capability the skill's kind requires; checked only for an enabled skill the turn could run. */
  readonly capabilityDenied: boolean;
  /** The turn offers the skill to claim it. */
  readonly claimsTurn: boolean;
  /** The turn stages the skill as an agentic retrieval tool. */
  readonly stagesTool: boolean;
}

/**
 * Why a turn may not run a skill it offers: its skill effects are suppressed and the skill acts
 * outside the conversation, or the skill needs a durable conversation and this one is ephemeral.
 */
export type AgentSkillTurnRunDenial = "suppressed" | "requires_durable_conversation";

/** One run of an offered skill, as the turn's execution policy sees it. */
export interface AgentSkillTurnRun {
  readonly kind: AgentSkillKind;
  readonly definition: Pick<AgentSkillRunDefinition, "requiresDurableConversation"> & {
    readonly execution: SkillExecution;
  };
  readonly skillEffects: SkillEffectPolicy | undefined;
  readonly conversationDurability: ConversationDurability | undefined;
}

/** What a chat turn asks of agent skills: which ones it offers, what each runs as, and whether a run may go ahead. */
export interface AgentSkillTurnPolicyPort {
  offerFor(workspaceId: string, skill: AgentSkillSpine): Promise<AgentSkillTurnOffer>;
  /** Null for a skill whose kind has no declared runtime: the turn runs nothing for it. */
  skillDefinition(skill: AgentSkillSpine): AgentSkillRunDefinition | null;
  runDenial(run: AgentSkillTurnRun): AgentSkillTurnRunDenial | null;
}

export class AgentSkillTurnPolicy implements AgentSkillTurnPolicyPort {
  constructor(private readonly options: {
    kinds: AgentSkillKindRuntimes;
    capabilityPolicy: Pick<CapabilityPolicy, "can">;
  }) {}

  /**
   * A skill takes part only when it is enabled, agent-selectable, of a kind that may claim or be
   * staged into a turn, and the workspace grants every capability its kind requires — the same
   * requirement the routine dispatcher enforces, so a capability denial gates both alike.
   */
  async offerFor(workspaceId: string, skill: AgentSkillSpine): Promise<AgentSkillTurnOffer> {
    const selectable = skill.invocationMode === "agent_selectable";
    const turnCapable = selectable && TURN_BINDABLE_KINDS.has(skill.kind);
    const stagingCapable = selectable && AGENTIC_STAGEABLE_KINDS.has(skill.kind);
    if (!skill.enabled || (!turnCapable && !stagingCapable)) {
      return { turnCapable, stagingCapable, capabilityDenied: false, claimsTurn: false, stagesTool: false };
    }
    const capabilityDenied = await this.firstCapabilityDenied(workspaceId, skill.kind);
    return {
      turnCapable,
      stagingCapable,
      capabilityDenied,
      claimsTurn: turnCapable && !capabilityDenied,
      stagesTool: stagingCapable && !capabilityDenied,
    };
  }

  /** Fails closed: a kind with no declared runtime gets no definition, even when its config names an execution. */
  skillDefinition(skill: AgentSkillSpine): AgentSkillRunDefinition | null {
    const runtime = agentSkillKindRuntime(this.options.kinds, skill.kind);
    if (!runtime) {
      return null;
    }
    return agentSkillRunDefinition(skill, {
      description: "Agent-selectable skill routed through the skill executor registry.",
      supportedCallers: ["assistant"],
      requiredCapabilities: runtime.requiredCapabilities,
      execution: agentSkillExecution(skill, this.options.kinds),
      // Belt-and-suspenders: no kind that requires a durable conversation (notify) is
      // turn-bindable or agentic-stageable today, so the guard downstream never fires for it —
      // the live enforcement is the routine dispatcher. Kept so the flag stays true to the skill
      // if a future kind set makes such a kind selectable.
      requiresDurableConversation: runtime.requiresDurableConversation,
    });
  }

  /**
   * A turn whose skill effects are suppressed runs only the skills that stay inside the
   * conversation. A skill that declares `requiresDurableConversation` cannot run meaningfully
   * against an ephemeral (replay/test) conversation, because its executor resolves delivery or
   * state through the persisted conversation row. Suppression is checked first, so it stays the
   * reported reason when both apply.
   */
  runDenial(run: AgentSkillTurnRun): AgentSkillTurnRunDenial | null {
    if (
      run.skillEffects === "suppressed"
      && skillActsOutsideConversation({ retrieval: run.kind === "retrieve", execution: run.definition.execution })
    ) {
      return "suppressed";
    }
    if (run.conversationDurability === "ephemeral" && run.definition.requiresDurableConversation === true) {
      return "requires_durable_conversation";
    }
    return null;
  }

  /** Fails closed: a capability check that throws, or a kind with no declared runtime, counts as a denial. */
  private async firstCapabilityDenied(workspaceId: string, kind: AgentSkillKind): Promise<boolean> {
    const runtime = agentSkillKindRuntime(this.options.kinds, kind);
    if (!runtime) {
      return true;
    }
    for (const capability of runtime.requiredCapabilities) {
      try {
        const decision = await this.options.capabilityPolicy.can({ capability, workspaceId });
        if (!decision.allowed) {
          return true;
        }
      } catch {
        return true;
      }
    }
    return false;
  }
}
