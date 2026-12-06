import { AppError, notFound } from "../../../shared/domain/errors.js";
import type { AgentRecord } from "../public.js";
import { withContactHumanSkill } from "../contactHumanSkill.js";
import type { AgentRevision, AgentRevisionSnapshot, ContextVariableEnablementSnapshot } from "../agentRevision.js";
import type { AgentSkillSpine } from "../../agentSkills/public.js";

/**
 * Runtime-only revision read surface. Authoring owns candidates and publication;
 * chat only needs the selected immutable release, scoped by workspace and agent.
 */
export interface AgentRevisionRuntimeReaderPort {
  findCurrentPublished(input: { workspaceId: string; agentId: string }): Promise<AgentRevision | null>;
  findRevision(input: { workspaceId: string; agentId: string; revisionId: string }): Promise<AgentRevision | null>;
}

/**
 * The context-variable enablements one release froze, without the rest of its snapshot: what a
 * reader that only asks which variables a release selects needs. Null when the agent has no such
 * release.
 */
export interface AgentRevisionEnablementReader {
  findRevisionEnablements(input: { workspaceId: string; agentId: string; revisionId: string }): Promise<ContextVariableEnablementSnapshot[] | null>;
}

/**
 * Whether an agent has a published release, which every new conversation runs on. An agent that
 * has never been published can answer nothing, so a channel that offers it to a visitor asks
 * first, rather than learning it from the first turn.
 */
export interface AgentPublicationReader {
  isPublished(input: { workspaceId: string; agentId: string }): Promise<boolean>;
}

/**
 * The error code of a turn, or a public chat session, refused because the agent has never been
 * published: a 404 like a gone link, with its own code, so a channel can tell the visitor the
 * agent is not available yet rather than that the link is dead.
 */
const AGENT_NOT_PUBLISHED_ERROR_CODE = "agent_not_published";

export const agentNotPublished = (): AppError => new AppError(404, AGENT_NOT_PUBLISHED_ERROR_CODE, "Agent is not published");

interface ResolvedAgentRevision {
  revisionId: string;
  revision: AgentRevision;
  contextVariableEnablements: AgentRevisionSnapshot["contextVariableEnablements"];
  /** Live agent auth/capability state with revision-scoped behavior projected over it. */
  agent: AgentRecord;
}

export const applyAgentRevisionSnapshot = (agent: AgentRecord, revision: AgentRevision): AgentRecord => ({
  // The contact switch and delivery follow the release's `contact_human` skill, not the live one
  // the agent was read with, so the contact routine's gate matches the skill that will deliver.
  ...withContactHumanSkill(agent, revision.snapshot.agentSkills?.find((skill) => skill.skillName === "contact_human")),
  customInstruction: revision.snapshot.customInstruction ?? "",
  authoredDirectives: revision.snapshot.directives,
  // `agentSkills` is absent on snapshots predating skill tracking (see
  // agentRevision.ts); leave `authoredAgentSkills` undefined in that case so
  // the agent-skill turn provider (ConversationSkills.forTurn) knows to fall back
  // to a live lookup instead of treating an absent field as "no skills". The
  // snapshot's `kind`/`invocationMode` are validated-shape-but-open strings (see
  // agentRevision.ts for why); every element was already validated against the
  // narrower AgentSkillSpine shape by AgentSkillsService before it was ever
  // written to agent_skills, so this cast is safe the same way this repository
  // family already casts a raw DB column to AgentSkillKind elsewhere.
  ...(revision.snapshot.agentSkills !== undefined
    ? { authoredAgentSkills: revision.snapshot.agentSkills as unknown as AgentSkillSpine[] }
    : {}),
});

/**
 * Resolves the release a chat turn is allowed to use. It deliberately never reads
 * drafts or mutable scoped resource rows: a missing release is a product error,
 * not permission to substitute the current authoring state.
 */
export class AgentRevisionRuntimeResolver {
  constructor(private readonly reader: AgentRevisionRuntimeReaderPort) {}

  async resolveNew(input: { workspaceId: string; agent: AgentRecord }): Promise<ResolvedAgentRevision> {
    const revision = await this.reader.findCurrentPublished({
      workspaceId: input.workspaceId,
      agentId: input.agent.id,
    });
    if (!revision) {
      throw agentNotPublished();
    }
    return {
      revisionId: revision.id,
      revision,
      contextVariableEnablements: revision.snapshot.contextVariableEnablements,
      agent: applyAgentRevisionSnapshot(input.agent, revision),
    };
  }

  async resolvePinned(input: {
    workspaceId: string;
    agent: AgentRecord;
    revisionId: string;
    /** Candidate revisions are reachable only through the trusted operator-test runner. */
    allowCandidate?: boolean;
  }): Promise<ResolvedAgentRevision> {
    const revision = await this.reader.findRevision({
      workspaceId: input.workspaceId,
      agentId: input.agent.id,
      revisionId: input.revisionId,
    });
    if (!revision) {
      throw notFound("Agent revision is unavailable");
    }
    if (!revision.publishedAt && !input.allowCandidate) {
      throw notFound("Agent revision is not published");
    }
    return {
      revisionId: revision.id,
      revision,
      contextVariableEnablements: revision.snapshot.contextVariableEnablements,
      agent: applyAgentRevisionSnapshot(input.agent, revision),
    };
  }
}
