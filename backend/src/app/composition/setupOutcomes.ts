import type { ConfiguredContactDeliveryResolver } from "../../modules/chat/composition.js";
import { SetupOutcomesService, type AgentLiveSurface, type HandOffDestinationPort, type JobDescriptionHandOffReader, type SetupOutcomesReader } from "../../modules/onboarding/public.js";
import { AgentSkillRepository, type AgentSkillRepositoryPort } from "../../modules/agentSkills/repository.js";
import { webhookHost } from "../../modules/operatorNotifications/public.js";
import { AgentLiveSurfaceRepository } from "../../db/repositories/agentLiveSurfaceRepository.js";
import { SetupOutcomeFactsRepository } from "../../db/repositories/setupOutcomeFactsRepository.js";
import type { AgentRepositoryPort } from "../../db/repositories/agentRepository.js";
import type { Database } from "../../shared/infra/database.js";

/**
 * Where a hand-off goes now, asked of the resolver that delivers the notice. The workspace owner
 * counts: a notice with no configured recipient still goes to them, so "no hand-off" means the
 * resolver found nobody at all. `changedAt` is when the skill that resolved the destination last
 * changed, so proof older than the change stops counting; the owner fallback and the agent's own
 * setting carry no change time.
 */
export const buildHandOffDestinationPort = (input: {
  readonly resolver: Pick<ConfiguredContactDeliveryResolver, "resolveForAgent">;
  readonly skills: Pick<AgentSkillRepositoryPort, "findByName">;
}): HandOffDestinationPort => ({
  describe: async ({ workspaceId, agentId }) => {
    const target = await input.resolver.resolveForAgent({ workspaceId, agentId, skillName: null });
    const skill = target.via === "contact_human" ? await input.skills.findByName(workspaceId, agentId, "contact_human") : null;
    return {
      emails: target.emails,
      emailsFromOwner: target.via === "workspace_owner" || target.recipientsFromWorkspaceOwner,
      webhookHost: target.webhook === null ? null : webhookHost(target.webhook.url),
      changedAt: skill?.updatedAt ?? null,
      via: target.via,
    };
  },
});

/** The setup outcomes every setup consumer reads, over the rows and the delivery resolver. */
export const buildSetupOutcomesReader = (input: {
  readonly database: Database;
  readonly agentRepository: Pick<AgentRepositoryPort, "findByIdAndWorkspaceId">;
  readonly contactDeliveryResolver: Pick<ConfiguredContactDeliveryResolver, "resolveForAgent">;
}): SetupOutcomesReader =>
  new SetupOutcomesService({
    facts: new SetupOutcomeFactsRepository(input.database.kysely, input.agentRepository),
    handOff: buildHandOffDestinationPort({ resolver: input.contactDeliveryResolver, skills: new AgentSkillRepository(input.database.kysely) }),
  });

/** Whether one agent is published and has a public door: what the go-live card checks its click against. */
export const buildAgentLiveSurface = (input: {
  readonly database: Database;
  readonly agentRepository: Pick<AgentRepositoryPort, "findByIdAndWorkspaceId">;
}): AgentLiveSurface => new AgentLiveSurfaceRepository(input.database.kysely, input.agentRepository);

/**
 * Where the agent's notices go, and whether the setup outcome calls the hand-off tested, for the
 * hand-off line of a drafted job description. Addresses and the webhook's host only.
 */
export const buildJobDescriptionHandOff = (input: {
  readonly destination: HandOffDestinationPort;
  readonly outcomes: SetupOutcomesReader;
}): JobDescriptionHandOffReader => ({
  read: async ({ workspaceId, agentId }) => {
    const [destination, snapshot] = await Promise.all([
      input.destination.describe({ workspaceId, agentId }),
      input.outcomes.read({ workspaceId, dismissed: false }),
    ]);
    // The outcomes describe the setup agent; another agent's description claims no test.
    const handOff = snapshot.agentId === agentId ? snapshot.outcomes.find((outcome) => outcome.id === "hand_off_tested") : undefined;
    return {
      places: [...destination.emails, ...(destination.webhookHost === null ? [] : [destination.webhookHost])],
      tested: handOff?.state === "done",
      checkedAt: new Date(),
    };
  },
});
