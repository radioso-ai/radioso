import type { CopilotOnboardingContextPort } from "../contracts/onboardingAuthoring.js";
import type { CopilotContextBlock, CopilotContextContributor, CopilotContextScope } from "./contributor.js";

/** The permission that reads a brief over HTTP; the block withholds what that route would refuse. */
const ONBOARDING_CONTEXT_PERMISSION = "workspace.agents.read";

/**
 * Hands Ray the brief its onboarding thread is bound to, once per turn, so the slot it asks about,
 * the guess it offers and the cards it may show never depend on the model deciding to look. In the
 * default mode it has nothing to say.
 */
export class OnboardingContext implements CopilotContextContributor {
  readonly id = "onboarding";

  constructor(private readonly deps: { readonly onboarding: CopilotOnboardingContextPort }) {}

  async contribute(scope: CopilotContextScope): Promise<CopilotContextBlock | null> {
    if (scope.mode.mode !== "onboarding" || !scope.permissions.has(ONBOARDING_CONTEXT_PERMISSION)) return null;
    const data = await this.deps.onboarding.context({ workspaceId: scope.workspaceId, briefId: scope.mode.briefId });
    return data === null ? null : { id: this.id, data };
  }
}
