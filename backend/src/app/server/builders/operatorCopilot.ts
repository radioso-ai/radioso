import { CopilotThreadRepository } from "../../../db/repositories/copilotThreadRepository.js";
import { OperatorMcpAuthorizationRepository } from "../../../db/repositories/operatorMcpAuthorizationRepository.js";
import type { AccountAccessService } from "../../../modules/account/public.js";
import { OperatorCopilotService } from "../../../modules/operatorCopilot/public.js";
import type { Db } from "../../../shared/infra/kysely/types.js";
import { loadPromptTemplate } from "../../../shared/infra/prompts/promptLoader.js";

type OperatorCopilotServiceDeps = ConstructorParameters<typeof OperatorCopilotService>[0];

/**
 * Ray's service over Postgres: the turn loop's thread store, the prompt section each mode adds,
 * the OAuth owner that attributes reviewed approvals, and the workspace authorization every
 * protected hook re-reads.
 */
export const buildOperatorCopilotService = (
  input: Omit<OperatorCopilotServiceDeps, "threads" | "modePrompts" | "reviewedGrantClient" | "currentAuthorization"> & {
    readonly db: Db;
    readonly accountAccessService: Pick<AccountAccessService, "hasAllWorkspacePermissions">;
  },
): OperatorCopilotService => {
  const { db, accountAccessService, ...deps } = input;
  return new OperatorCopilotService({
    ...deps,
    threads: new CopilotThreadRepository(db),
    modePrompts: { onboarding: loadPromptTemplate("copilot/onboarding.md") },
    reviewedGrantClient: new OperatorMcpAuthorizationRepository(db),
    currentAuthorization: {
      hasAllPermissions: ({ workspaceId, accountId, operatorUserId, requiredPermissions }) =>
        accountAccessService.hasAllWorkspacePermissions({
          accountId,
          userId: operatorUserId,
          principal: { type: "session_user", userId: operatorUserId },
          workspaceId,
          permissions: requiredPermissions,
        }),
    },
  });
};
