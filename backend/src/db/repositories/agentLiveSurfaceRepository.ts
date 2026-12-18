import type { AgentLiveSurface, LiveSurface } from "../../modules/onboarding/contracts/setupOutcomes.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import type { AgentRepositoryPort } from "./agentRepository.js";

/** Whether an agent has a published revision and a public door open: the hosted link or the website embed. */
export class AgentLiveSurfaceRepository implements AgentLiveSurface {
  constructor(
    private readonly db: Db,
    private readonly agents: Pick<AgentRepositoryPort, "findByIdAndWorkspaceId">,
  ) {}

  async read({ workspaceId, agentId }: { workspaceId: string; agentId: string }): Promise<LiveSurface> {
    const agent = await this.agents.findByIdAndWorkspaceId(agentId, workspaceId);
    const published = await this.db
      .selectFrom("agents as a")
      .innerJoin("agent_revisions as r", (join) => join
        .onRef("r.id", "=", "a.published_revision_id")
        .onRef("r.agent_id", "=", "a.id")
        .onRef("r.workspace_id", "=", "a.workspace_id"))
      .select("r.id")
      .where("a.workspace_id", "=", workspaceId)
      .where("a.id", "=", agentId)
      .executeTakeFirst();
    const surfaces = agent?.surfaceSettings;
    return {
      published: published !== undefined,
      hasPublicDoor: surfaces !== undefined && (surfaces.anonymousChat.enabled === true || surfaces.websiteEmbed.enabled === true),
    };
  }
}
