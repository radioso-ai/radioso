import { AccountMembershipRepository } from "../../../db/repositories/accountMembershipRepository.js";
import { ConversationRepository } from "../../../db/repositories/conversationRepository.js";
import { DocumentRepository } from "../../../db/repositories/documentRepository.js";
import { WorkspaceRepository } from "../../../db/repositories/workspaceRepository.js";
import { WorkspaceSetupStateRepository } from "../../../db/repositories/workspaceSetupStateRepository.js";
import type { PersonalCredentialLifecycleRepository } from "../../../db/repositories/personalCredentialLifecycleRepository.js";
import { AccountAccessService, AccountInvitationService } from "../../../modules/account/public.js";
import { AccessGrantService, DefaultOriginMatcher } from "../../../modules/accessGrants/public.js";
import { AuditService } from "../../../modules/audit/composition.js";
import type { AuditPort } from "../../../modules/audit/contracts/index.js";
import type { ProductAnalyticsPort } from "../../../shared/analytics/productAnalyticsService.js";
import { AuthService } from "../../../modules/auth/services/authService.js";
import { PostgresOrganizationProvisioner } from "../../../modules/auth/infra/postgresOrganizationProvisioner.js";
import { EmailVerificationService } from "../../../modules/auth/services/emailVerificationService.js";
import { AuthFunnelService } from "../../../modules/auth/services/authFunnelService.js";
import { SessionSignOutService } from "../../../modules/auth/services/sessionSignOutService.js";
import { PasswordResetService } from "../../../modules/auth/services/passwordResetService.js";
import { WorkspaceSessionService } from "../../../modules/auth/services/workspaceSessionService.js";
import {
  type WorkspaceProviderCredentialsRepositoryPort,
} from "../../../db/repositories/workspaceProviderCredentialsRepository.js";
import {
  WorkspaceProviderCredentialsService,
} from "../../../modules/security/credentials/services/workspaceProviderCredentialsService.js";
import { WorkspaceService, WorkspaceSummaryService } from "../../../modules/workspace/public.js";
import type { OrganizationCreationGuard } from "../../../shared/domain/organizationCreationGuard.js";
import type { ChatReadiness } from "../../../shared/infra/llm/chatReadiness.js";
import type { AccessGrantLifecycleUnitOfWorkPort } from "../../../modules/accessGrants/ports.js";
import { type AppLogger } from "../../../shared/observability/logger.js";
import type { Database } from "../../../shared/infra/database.js";
import { connectorEncryptionKeys, type Env } from "../../config/env.js";
import { createMailAccountInvitationNotifier } from "../../composition/accountInvitationNotifier.js";
import { buildInfrastructure, buildRepositories } from "./infra.js";
import type { SetupOutcomesReader } from "../../../modules/onboarding/public.js";
import {
  ApiPrincipalAuthenticator,
  CredentialExpiryWarningService,
  PersonalCredentialService,
  PersonalCredentialTenureService,
  ServiceAccountService,
  type MachineAccessSecurityObserver,
} from "../../../modules/machineAccess/public.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";


export const buildAccessServices = (input: {
  auditService: AuditService;
  env: Pick<Env, "WORKSPACE_TOKEN_SECRET" | "APP_BASE_URL">;
  infrastructure: Pick<ReturnType<typeof buildInfrastructure>, "mailService">;
  logger: Pick<AppLogger, "warn">;
  metricsRegistry?: Pick<MetricsRegistry, "incrementCounter"> | null;
  repositories: ReturnType<typeof buildRepositories>;
  /** Workspace and organization deletion, with the hand-offs composition gave it. */
  personalCredentialLifecycle: PersonalCredentialLifecycleRepository;
  lifecycleUnitOfWork: AccessGrantLifecycleUnitOfWorkPort;
}) => {
  const { auditService, env, infrastructure, logger, metricsRegistry, repositories, personalCredentialLifecycle, lifecycleUnitOfWork } = input;
  const machineAccessSecurityObserver: MachineAccessSecurityObserver = {
    recordAuthentication(event) {
      metricsRegistry?.incrementCounter("machine_access_authentication_total", {
        help: "Machine API credential authentication outcomes",
        labels: {
          outcome: event.outcome,
          principal_kind: event.principalKind,
          reason: event.reason,
        },
      });
    },
    recordAuthorizationDenial(event) {
      metricsRegistry?.incrementCounter("machine_access_authorization_denials_total", {
        help: "Machine API credential authorization denials",
        labels: {
          principal_kind: event.principalKind,
          reason: event.reason,
        },
      });
    },
    recordLastUsePersistenceFailure() {
      metricsRegistry?.incrementCounter("machine_access_last_use_persistence_failures_total", {
        help: "Machine API credential last-use persistence failures",
        labels: {},
      });
      logger.warn({ machineAccess: { operation: "last_use_persistence" } }, "machine_access_last_use_persistence_failed");
    },
  };
  const accessGrantUsageObserver = {
    recordLastUsePersistenceFailure() {
      metricsRegistry?.incrementCounter("access_grant_last_use_persistence_failures_total", {
        help: "Access grant last-use persistence failures",
        labels: {},
      });
      logger.warn({ accessGrant: { operation: "last_use_persistence" } }, "access_grant_last_use_persistence_failed");
    },
  };
  const agentChannelChatAuditObserver = {
    recordCompletedAuditPersistenceFailure() {
      metricsRegistry?.incrementCounter("agent_channel_chat_completed_audit_persistence_failures_total", {
        help: "Completed agent channel chat audit persistence failures",
        labels: {},
      });
      logger.warn({ agentChannelChat: { operation: "completed_audit_persistence" } }, "agent_channel_chat_completed_audit_persistence_failed");
    },
  };
  const accessGrantService = new AccessGrantService({
    repository: repositories.accessGrantRepository,
    originMatcher: new DefaultOriginMatcher(),
    workspaceTokenSecret: env.WORKSPACE_TOKEN_SECRET,
    auditService,
    usageObserver: accessGrantUsageObserver,
    chatAuditObserver: agentChannelChatAuditObserver,
    lifecycleUnitOfWork,
  });
  const personalCredentialTenureService = new PersonalCredentialTenureService({
    repository: repositories.machineAccessRepository,
    audit: auditService,
  });
  const accountAccessService = new AccountAccessService(
    repositories.accountMembershipRepository,
    auditService,
    repositories.workspaceGrantRepository,
    repositories.workspaceRepository,
    personalCredentialTenureService,
    personalCredentialLifecycle,
  );
  const accountInvitationService = new AccountInvitationService(
    repositories.accountInvitationRepository,
    repositories.userRepository,
    accountAccessService,
    auditService,
    createMailAccountInvitationNotifier({
      env,
      mailService: infrastructure.mailService,
      logger,
    }),
  );

  return {
    accessGrantService,
    accountAccessService,
    accountInvitationService,
    apiPrincipalAuthenticator: new ApiPrincipalAuthenticator({
      repository: repositories.machineAccessRepository,
      accountAccess: accountAccessService,
      authenticationObserver: machineAccessSecurityObserver,
    }),
    machineAccessSecurityObserver,
    personalCredentialTenureService,
    personalCredentialLifecycle,
    credentialExpiryWarningLifecycle: new CredentialExpiryWarningService({
      repository: repositories.machineAccessRepository,
      audit: auditService,
      logger,
    }),
    personalCredentialService: new PersonalCredentialService({
      repository: repositories.machineAccessRepository,
      accountAccess: accountAccessService,
      audit: auditService,
    }),
    serviceAccountService: new ServiceAccountService({
      repository: repositories.machineAccessRepository,
      accountAccess: accountAccessService,
      audit: auditService,
    }),
  };
};

export const buildWorkspaceProviderCredentialsService = (input: {
  auditService: AuditPort;
  env: Pick<Env, "CONNECTOR_ENCRYPTION_KEY" | "CONNECTOR_ENCRYPTION_PREVIOUS_KEYS">;
  logger: Pick<AppLogger, "warn">;
  repositories: { workspaceProviderCredentialsRepository: WorkspaceProviderCredentialsRepositoryPort; documentProcessingJobRepository?: { requeueProviderCredentialFailures(workspaceId: string): Promise<number> } };
}): WorkspaceProviderCredentialsService => {
  const service = new WorkspaceProviderCredentialsService(
    input.repositories.workspaceProviderCredentialsRepository,
    input.auditService,
    { key: connectorEncryptionKeys(input.env) },
    input.logger,
    input.repositories.documentProcessingJobRepository,
  );
  service.onDecryptError((error, provider) => {
    input.logger.warn(
      {
        err: error,
        provider,
        remediation:
          "Stored credential ciphertext could not be decrypted with CONNECTOR_ENCRYPTION_KEY or any key in CONNECTOR_ENCRYPTION_PREVIOUS_KEYS. If CONNECTOR_ENCRYPTION_KEY was rotated, add the key it replaced to CONNECTOR_ENCRYPTION_PREVIOUS_KEYS (see credential key rotation in the self-hosting operations docs), or re-enter the API key for this provider.",
      },
      "Workspace provider credential decrypt failed",
    );
  });
  if (!service.isEncryptionConfigured()) {
    input.logger.warn(
      {
        remediation: "Set CONNECTOR_ENCRYPTION_KEY before saving workspace provider API keys.",
      },
      "Workspace provider credential encryption is not configured; credential writes will be rejected until this is fixed",
    );
  }
  return service;
};

/**
 * Ray's view of the workspace's provider credentials: whether keys can be stored, which providers
 * have one, and which the deployment's environment already provides. Never a key or a ciphertext.
 */
export const readProviderCredentialHealth = (
  credentials: Pick<WorkspaceProviderCredentialsService, "isEncryptionConfigured" | "listConfigured">,
  env: Pick<Env, "OPENAI_API_KEY" | "OPENAI_COMPATIBLE_API_KEY" | "GEMINI_API_KEY" | "ANTHROPIC_API_KEY">,
) => async (workspaceId: string) => ({
  encryptionConfigured: credentials.isEncryptionConfigured(),
  credentials: await credentials.listConfigured(workspaceId),
  envProviderAvailability: {
    openai: Boolean(env.OPENAI_API_KEY),
    "openai-compatible": Boolean(env.OPENAI_COMPATIBLE_API_KEY ?? env.OPENAI_API_KEY),
    gemini: Boolean(env.GEMINI_API_KEY),
    claude: Boolean(env.ANTHROPIC_API_KEY),
  },
});

export const buildWorkspaceServices = (input: {
  accountMembershipRepository: AccountMembershipRepository;
  auditService: AuditService;
  conversationRepository: ConversationRepository;
  documentRepository: DocumentRepository;
  env: Env;
  personalCredentialTermination?: import("../../../modules/workspace/services/workspaceService.js").WorkspacePersonalCredentialTerminationPort;
  personalCredentialLifecycle?: import("../../../modules/machineAccess/public.js").PersonalCredentialLifecyclePort;
  workspaceRepository: WorkspaceRepository;
  workspaceSetupStateRepository: WorkspaceSetupStateRepository;
  chatReadiness: Pick<ChatReadiness, "isChatConfigured">;
  setupOutcomes: SetupOutcomesReader;
}) => {
  const workspaceService = new WorkspaceService(
    input.workspaceRepository,
    input.auditService,
    input.accountMembershipRepository,
    input.personalCredentialTermination,
    input.personalCredentialLifecycle,
  );
  return {
    workspaceService,
    workspaceSessionService: new WorkspaceSessionService(workspaceService),
    workspaceSummaryService: new WorkspaceSummaryService(input.documentRepository, input.conversationRepository, input.workspaceSetupStateRepository, {
      websiteCrawlerEnabled: input.env.WEBSITE_CRAWLER_ENABLED,
      chatReadiness: input.chatReadiness,
      setupOutcomes: input.setupOutcomes,
    }),
  };
};

export const buildAuthService = (input: {
  access: ReturnType<typeof buildAccessServices>;
  auditService: AuditService;
  database: Database;
  env: Env;
  logger: Pick<AppLogger, "warn">;
  organizationCreationGuard: OrganizationCreationGuard;
  onAccountCreated?: (input: { accountId: string }) => Promise<void>;
  productAnalytics?: ProductAnalyticsPort;
  repositories: ReturnType<typeof buildRepositories>;
  workspaceService: WorkspaceService;
}): AuthService =>
  new AuthService({
    env: input.env,
    accountRepository: input.repositories.accountRepository,
    userRepository: input.repositories.userRepository,
    sessionRepository: input.repositories.sessionRepository,
    federatedIdentityRepository: input.repositories.userFederatedIdentityRepository,
    authFunnelRepository: input.repositories.authFunnelRepository,
    workspaceService: input.workspaceService,
    accountAccessService: input.access.accountAccessService,
    accountInvitationService: input.access.accountInvitationService,
    onAccountCreated: input.onAccountCreated,
    organizationCreationGuard: input.organizationCreationGuard,
    organizationProvisioner: new PostgresOrganizationProvisioner(input.database, input.auditService),
    auditService: input.auditService,
    productAnalytics: input.productAnalytics,
    apiPrincipalAuthenticator: input.access.apiPrincipalAuthenticator,
    personalCredentialTermination: input.access.personalCredentialTenureService,
    personalCredentialLifecycle: input.access.personalCredentialLifecycle,
    logger: input.logger,
  });

export const buildPasswordResetService = (input: {
  access: ReturnType<typeof buildAccessServices>;
  auditService: AuditService;
  env: Env;
  infrastructure: ReturnType<typeof buildInfrastructure>;
  logger: AppLogger;
  repositories: ReturnType<typeof buildRepositories>;
  workspaceService: WorkspaceService;
}): PasswordResetService =>
  new PasswordResetService({
    env: input.env,
    userRepository: input.repositories.userRepository,
    accountRepository: input.repositories.accountRepository,
    accountAccessService: input.access.accountAccessService,
    workspaceService: input.workspaceService,
    authFunnelRepository: input.repositories.authFunnelRepository,
    passwordResetTokenRepository: input.repositories.passwordResetTokenRepository,
    mailService: input.infrastructure.mailService,
    auditService: input.auditService,
    logger: input.logger,
  });

export const buildEmailVerificationService = (input: {
  auditService: AuditService;
  env: Env;
  infrastructure: ReturnType<typeof buildInfrastructure>;
  logger: AppLogger;
  repositories: ReturnType<typeof buildRepositories>;
}): EmailVerificationService =>
  new EmailVerificationService({
    env: input.env,
    userRepository: input.repositories.userRepository,
    emailVerificationTokenRepository: input.repositories.emailVerificationTokenRepository,
    mailService: input.infrastructure.mailService,
    auditService: input.auditService,
    logger: input.logger,
  });

/** The services that begin a session outside a password sign-in (the verification funnel) and end one (sign-out). */
export const buildAuthSessionServices = (input: {
  auditService: AuditService;
  env: Env;
  repositories: ReturnType<typeof buildRepositories>;
}): { authFunnelService: AuthFunnelService; sessionSignOutService: SessionSignOutService } => ({
  authFunnelService: new AuthFunnelService({
    env: input.env,
    repository: input.repositories.authFunnelRepository,
    auditService: input.auditService,
  }),
  sessionSignOutService: new SessionSignOutService({
    sessionRepository: input.repositories.sessionRepository,
    auditService: input.auditService,
  }),
});
