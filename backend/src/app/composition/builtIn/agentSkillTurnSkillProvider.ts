import { AgentSkillTurnPolicy } from "../../../modules/agentSkills/public.js";
import { RepositoryAgentSkillTurnSkillProvider } from "../../../modules/chat/composition.js";
import type { CapabilityPolicy } from "../../../shared/domain/capabilityPolicy.js";
import { agentSkillKindRuntimes } from "../agentSkillKindRuntimes.js";

type ProviderOptions = ConstructorParameters<typeof RepositoryAgentSkillTurnSkillProvider>[0];

/**
 * The agent-skill turn provider chat runs: agentSkills' turn policy over each kind's declared
 * runtime and the workspace's capability policy, handed to chat's provider.
 */
export const createAgentSkillTurnSkillProvider = ({
  capabilityPolicy,
  ...options
}: Omit<ProviderOptions, "turnPolicy"> & { capabilityPolicy: CapabilityPolicy }): RepositoryAgentSkillTurnSkillProvider =>
  new RepositoryAgentSkillTurnSkillProvider({
    ...options,
    turnPolicy: new AgentSkillTurnPolicy({ kinds: agentSkillKindRuntimes, capabilityPolicy }),
  });
