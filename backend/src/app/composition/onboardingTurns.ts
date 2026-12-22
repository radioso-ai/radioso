import { OnboardingTurnLedgerRepository } from "../../db/repositories/onboardingTurnLedgerRepository.js";
import type { OnboardingTurnRoom } from "../../modules/onboarding/public.js";
import type { WorkspaceRepositoryPort } from "../../modules/workspace/contracts/workspaceRepository.js";
import type { UsageLimitPolicy } from "../../shared/domain/usageLimitPolicy.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/**
 * The onboarding turn cap as one count. Ray's turns and onboarding's probe turns both spend from
 * the plan's `getOnboardingTurnLimit`, so the copilot asks `used` and a probe claims through
 * `room`, over the same ledger: what one reads is what the other spent.
 */
export const buildOnboardingTurns = (input: {
  readonly db: Db;
  readonly workspaces: Pick<WorkspaceRepositoryPort, "findById">;
  /** The plan policy; a deployment without a cap reads `getOnboardingTurnLimit` as absent. */
  readonly usageLimitPolicy: Partial<Pick<UsageLimitPolicy, "getOnboardingTurnLimit">> | object;
}): { readonly room: OnboardingTurnRoom; readonly onboardingTurnsUsed: (workspaceId: string) => Promise<number> } => {
  const ledger = new OnboardingTurnLedgerRepository(input.db);
  return {
    onboardingTurnsUsed: (workspaceId) => ledger.used(workspaceId),
    room: {
      claim: async ({ workspaceId, briefId, key }) => {
        const accountId = (await input.workspaces.findById(workspaceId))?.accountId ?? null;
        const limit = (await (input.usageLimitPolicy as Partial<Pick<UsageLimitPolicy, "getOnboardingTurnLimit">>).getOnboardingTurnLimit?.({ accountId, workspaceId })) ?? null;
        return ledger.claim({ workspaceId, briefId, key, limit });
      },
    },
  };
};
