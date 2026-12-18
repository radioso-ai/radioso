import { CopilotThreadRepository } from "../../../db/repositories/copilotThreadRepository.js";
import { OperatorMcpAuthorizationRepository } from "../../../db/repositories/operatorMcpAuthorizationRepository.js";
import type { AccountAccessService } from "../../../modules/account/public.js";
import { OperatorCopilotService, createCopilotProactiveMessageHandler } from "../../../modules/operatorCopilot/public.js";
import type { BackgroundJobHandlerRegistration } from "../../../shared/background-jobs/index.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";
import type { Db } from "../../../shared/infra/kysely/types.js";
import { loadPromptTemplate } from "../../../shared/infra/prompts/promptLoader.js";

type OperatorCopilotServiceDeps = ConstructorParameters<typeof OperatorCopilotService>[0];

/**
 * Ray's service over Postgres, and the job that posts Ray's lines outside a turn: the turn loop's
 * thread store, the prompt section each mode adds, the OAuth owner that attributes reviewed
 * approvals, and the workspace authorization every protected hook re-reads.
 */
export const buildOperatorCopilot = (
  input: Omit<OperatorCopilotServiceDeps, "threads" | "modePrompts" | "reviewedGrantClient" | "reviewedApprovalMetrics" | "currentAuthorization"> & {
    readonly db: Db;
    readonly accountAccessService: Pick<AccountAccessService, "hasAllWorkspacePermissions">;
    readonly metricsRegistry: MetricsRegistry | null;
  },
): { readonly service: OperatorCopilotService; readonly proactiveMessageHandler: BackgroundJobHandlerRegistration } => {
  const { db, accountAccessService, metricsRegistry, ...deps } = input;
  const threads = new CopilotThreadRepository(db);
  const service = new OperatorCopilotService({
    ...deps,
    threads,
    modePrompts: { onboarding: loadPromptTemplate("copilot/onboarding.md") },
    reviewedGrantClient: new OperatorMcpAuthorizationRepository(db),
    reviewedApprovalMetrics: metricsRegistry,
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
  const proactiveMessageHandler = createCopilotProactiveMessageHandler({
    repository: deps.repository,
    threads,
    capabilityRunner: deps.capabilityRunner,
    prompt: deps.prompt,
    workspaceRouteKeyResolver: deps.workspaceRouteKeyResolver,
    metrics: metricsRegistry,
    logger: deps.logger ?? null,
  });
  return { service, proactiveMessageHandler };
};
