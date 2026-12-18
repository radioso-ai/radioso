import type { ConfiguredContactDeliveryResolver } from "../../modules/chat/composition.js";
import { SetupOutcomesService, type AgentLiveSurface, type HandOffDestinationPort, type SetupOutcomesReader } from "../../modules/onboarding/public.js";
import { SetupOutcomeFactsRepository } from "../../db/repositories/setupOutcomeFactsRepository.js";
import type { AgentRepositoryPort } from "../../db/repositories/agentRepository.js";
import type { Database } from "../../shared/infra/database.js";

/**
 * Whether a hand-off would reach someone, asked of the resolver that delivers the notice. The
 * workspace owner counts: a notice with no configured recipient still goes to them, so "no hand-off"
 * means the resolver found nobody at all.
 */
export const buildHandOffDestinationPort = (resolver: Pick<ConfiguredContactDeliveryResolver, "resolveForAgent">): HandOffDestinationPort => ({
  hasDestination: async ({ workspaceId, agentId }) => {
    const target = await resolver.resolveForAgent({ workspaceId, agentId, skillName: null });
    return target.emails.length > 0 || target.webhook !== null;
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
    handOff: buildHandOffDestinationPort(input.contactDeliveryResolver),
  });

/** Whether one agent is published and has a public door: what the go-live card checks its click against. */
export const buildAgentLiveSurface = (input: {
  readonly database: Database;
  readonly agentRepository: Pick<AgentRepositoryPort, "findByIdAndWorkspaceId">;
}): AgentLiveSurface => {
  const facts = new SetupOutcomeFactsRepository(input.database.kysely, input.agentRepository);
  return { read: ({ workspaceId, agentId }) => facts.liveSurface(workspaceId, agentId) };
};
