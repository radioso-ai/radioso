import { AccountInvitationRepository } from "../../../db/repositories/accountInvitationRepository.js";
import { AccountMembershipRepository } from "../../../db/repositories/accountMembershipRepository.js";
import { AccountRepository } from "../../../db/repositories/accountRepository.js";
import { AccessGrantRepository } from "../../../db/repositories/accessGrantRepository.js";
import { AgentConverseSessionMappingRepository } from "../../../db/repositories/agentConverseSessionMappingRepository.js";
import { AgentRepository } from "../../../db/repositories/agentRepository.js";
import { AgentRevisionRepository } from "../../../db/repositories/agentRevisionRepository.js";
import { AgentBundleImportRepository } from "../../../db/repositories/agentBundleImportRepository.js";
import { IdentityNonceRepository } from "../../../db/repositories/identityNonceRepository.js";
import { RoutineDefinitionRepository } from "../../../db/repositories/routineDefinitionRepository.js";
import type { AgentSkillSettingsRegistry, AgentSurfaceExtensionRegistry } from "../../../modules/agents/public.js";
import { AuditEventRepository } from "../../../db/repositories/auditEventRepository.js";
import { BootstrapGreetingCacheRepository } from "../../../db/repositories/bootstrapGreetingCacheRepository.js";
import { ConversationRepository } from "../../../db/repositories/conversationRepository.js";
import { ConversationActivityRepository } from "../../../db/repositories/conversationActivityRepository.js";
import { ConversationOwnershipRepository } from "../../../db/repositories/conversationOwnershipRepository.js";
import { DocumentProcessingJobRepository } from "../../../db/repositories/documentProcessingJobRepository.js";
import { EmbeddingProfileJobRepository } from "../../../db/repositories/embeddingProfileJobRepository.js";
import { EmbeddingProfileCleanupRepository } from "../../../db/repositories/embeddingProfileCleanupRepository.js";
import { DocumentEnrichmentReplyRepository } from "../../../db/repositories/documentEnrichmentReplyRepository.js";
import { DocumentRepository } from "../../../db/repositories/documentRepository.js";
import { DocumentSourceRepository } from "../../../db/repositories/documentSourceRepository.js";
import { EmbeddingProfileRepository } from "../../../db/repositories/embeddingProfileRepository.js";
import { FacetExtractionJobRepository } from "../../../db/repositories/facetExtractionJobRepository.js";
import { VectorIndexWorkRepository } from "../../../db/repositories/vectorIndexWorkRepository.js";
import { EmailVerificationTokenRepository } from "../../../db/repositories/emailVerificationTokenRepository.js";
import { AuthFunnelRepository } from "../../../db/repositories/authFunnelRepository.js";
import { HistoryItemsRepository } from "../../../db/repositories/historyItemsRepository.js";
import { IngestionSettingsRepository } from "../../../db/repositories/ingestionSettingsRepository.js";
import { DocumentTypeCatalogRepository } from "../../../db/repositories/documentTypeCatalogRepository.js";
import { MessageFacetRepository } from "../../../db/repositories/messageFacetRepository.js";
import { MessageRepository } from "../../../db/repositories/messageRepository.js";
import { PasswordResetTokenRepository } from "../../../db/repositories/passwordResetTokenRepository.js";
import { RetrievalSettingsRepository } from "../../../db/repositories/retrievalSettingsRepository.js";
import { SessionRepository } from "../../../db/repositories/sessionRepository.js";
import { UserFederatedIdentityRepository } from "../../../db/repositories/userFederatedIdentityRepository.js";
import { UserRepository } from "../../../db/repositories/userRepository.js";
import { WebsiteCrawlJobRepository } from "../../../db/repositories/websiteCrawlJobRepository.js";
import { WebsiteMissingPageRepository } from "../../../db/repositories/websiteMissingPageRepository.js";
import { WebsiteRecrawlRepository } from "../../../db/repositories/websiteRecrawlRepository.js";
import { WorkspaceGrantRepository } from "../../../db/repositories/workspaceGrantRepository.js";
import { WorkspaceRepository } from "../../../db/repositories/workspaceRepository.js";
import { WorkspaceSetupStateRepository } from "../../../db/repositories/workspaceSetupStateRepository.js";
import { MachineAccessRepository } from "../../../db/repositories/machineAccessRepository.js";
import { PersonalCredentialLifecycleRepository } from "../../../db/repositories/personalCredentialLifecycleRepository.js";
import { AuditService } from "../../../modules/audit/composition.js";
import { type ApplicationComposition } from "../../composition/index.js";
import { releaseVoiceRuntimesOfDeletedWorkspaces } from "../../composition/voiceChannel.js";
import { createWorkspaceDeletionHooks } from "../../composition/workspaceDeletion.js";
import { DocumentStorageOwnerRepository } from "../../../db/repositories/documentStorageOwnerRepository.js";
import type { BackgroundJobQueue } from "../../../shared/background-jobs/index.js";
import type { VendorHeldConversationDataEraser } from "../../../shared/domain/conversationDataErasure.js";
import type { Db } from "../../../shared/infra/kysely/types.js";
import { ChunkRepository, DocumentImageRepository, DocumentPageReadingRepository } from "../../../modules/documents/composition.js";
import { AbuseControlRepository } from "../../../db/repositories/abuseControlRepository.js";
import {
  WorkspaceProviderCredentialsRepository,
} from "../../../db/repositories/workspaceProviderCredentialsRepository.js";
import { WebhookDestinationRepository } from "../../../db/repositories/webhookDestinationRepository.js";
import { CustomerEmailConnectionRepository } from "../../../db/repositories/customerEmailConnectionRepository.js";
import { EmailSkillDefinitionRepository } from "../../../db/repositories/emailSkillDefinitionRepository.js";
import { EmailSkillActivityRepository } from "../../../db/repositories/emailSkillActivityRepository.js";
import { WebhookSkillDefinitionRepository } from "../../../db/repositories/webhookSkillDefinitionRepository.js";
import { buildWorkspaceEventLog, documentEventEraser, workspaceEventRecorder } from "../../composition/workspaceEventLog.js";
import { IntegrationConnectionRepository } from "../../../modules/integrationConnections/public.js";
import { SlackChannelBindingRepository, SlackInstallationRepository } from "../../../modules/slack/public.js";
import { SlackSkillDefinitionRepository } from "../../../modules/slackSkills/public.js";
import { writeAgentSkillIntoDraft } from "../../../modules/agentSkills/public.js";
import { CopilotRepository } from "../../../db/repositories/copilotRepository.js";
import type { CopilotProposalTargetTypeSet } from "../../../modules/operatorCopilot/public.js";
import { TestExecutionRepository } from "../../../db/repositories/testExecutionRepository.js";
import { ProductAnalyticsService } from "../../../shared/analytics/productAnalyticsService.js";
import { NoopDocumentCapacityReadPort, NoopUsageLimitPolicy } from "../../../shared/domain/usageLimitPolicy.js";
import { NoopManagedModelPolicy } from "../../../shared/domain/managedModelPolicy.js";
import { NoopVoicePlatformPolicy } from "../../../shared/domain/voicePlatformPolicy.js";
import { DurableUsageEventRecorder } from "../../../shared/infra/usage/durableUsageEventRecorder.js";
import { ErrorReportingService } from "../../../shared/errors/errorReportingService.js";
import { Database } from "../../../shared/infra/database.js";
import { PostgresNotificationListener } from "../../../shared/infra/postgresNotificationListener.js";
import { createMailService } from "../../../modules/mail/public.js";
import { createLogger, type AppLogger } from "../../../shared/observability/logger.js";
import { buildOpsEventSinks } from "../../../shared/observability/opsEvents/buildOpsEventSinks.js";
import { TelemetryService } from "../../../shared/observability/telemetry/telemetryService.js";
import {
  createDefaultAnalyticsSinks,
  createDefaultErrorSinks,
  createDefaultTelemetrySinks,
} from "../../composition/index.js";
import type { Env } from "../../config/env.js";




export const buildInfrastructure = (input: {
  env: Env;
  logger: AppLogger;
  composition: ApplicationComposition;
}) => {
  const { env, logger, composition } = input;
  const { metricsRegistry, sinks: defaultTelemetrySinks } = createDefaultTelemetrySinks(env);
  const database = new Database(env.DATABASE_URL, {
    poolMax: env.DB_POOL_MAX,
    idleTimeoutMs: env.DB_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMs: env.DB_POOL_CONNECTION_TIMEOUT_MS,
    statementTimeoutMs: env.DB_STATEMENT_TIMEOUT_MS,
    queryTimeoutMs: env.DB_QUERY_TIMEOUT_MS,
    applicationName: `radioso-${env.NODE_ENV}`,
    logger,
  });
  // The process's one LISTEN session, shared by every channel it hears (chat turns, visitor
  // events). It opens with the first subscription and closes after the pool's idle timeout.
  const notificationListener = new PostgresNotificationListener({
    connectionString: env.DATABASE_URL,
    applicationName: `radioso-${env.NODE_ENV}-listener`,
    connectionTimeoutMs: env.DB_POOL_CONNECTION_TIMEOUT_MS,
    idleCloseMs: env.DB_POOL_IDLE_TIMEOUT_MS,
    logger,
  });
  const auditEventRepository = new AuditEventRepository(database.kysely);
  const auditService = new AuditService(logger, auditEventRepository);
  const telemetryService = new TelemetryService({
    enabled: env.OBSERVABILITY_ENABLED,
    environment: env.OBSERVABILITY_ENVIRONMENT,
    logger,
    service: env.OBSERVABILITY_SERVICE_NAME,
    sinks: [...defaultTelemetrySinks, ...composition.telemetrySinks],
    version: env.OBSERVABILITY_VERSION,
  });
  const opsEventSinks = buildOpsEventSinks({ env, logger });
  const productAnalyticsService = new ProductAnalyticsService({
    enabled: env.OBSERVABILITY_ENABLED,
    logger,
    sinks: [
      ...createDefaultAnalyticsSinks({
        auditService,
        env,
        metricsRegistry,
        opsEventSink: opsEventSinks.analytics,
      }),
      ...composition.productAnalyticsSinks,
    ],
  });
  const errorReportingService = new ErrorReportingService({
    enabled: env.OBSERVABILITY_ENABLED,
    environment: env.OBSERVABILITY_ENVIRONMENT,
    logger,
    service: env.OBSERVABILITY_SERVICE_NAME,
    version: env.OBSERVABILITY_VERSION,
    sinks: [
      ...createDefaultErrorSinks({
        auditService,
        env,
        metricsRegistry,
        opsEventSink: opsEventSinks.error,
      }),
      ...composition.errorSinks,
    ],
  });
  const usageLimitPolicy = !composition.usageLimitPolicyRegistration
    ? new NoopUsageLimitPolicy()
    : typeof composition.usageLimitPolicyRegistration === "function"
      ? composition.usageLimitPolicyRegistration({ database, logger })
      : composition.usageLimitPolicyRegistration;
  const documentCapacityReader = !composition.documentCapacityReaderRegistration
    ? new NoopDocumentCapacityReadPort()
    : typeof composition.documentCapacityReaderRegistration === "function"
      ? composition.documentCapacityReaderRegistration({ database, logger })
      : composition.documentCapacityReaderRegistration;
  const managedModelPolicy = !composition.managedModelPolicyRegistration
    ? new NoopManagedModelPolicy()
    : typeof composition.managedModelPolicyRegistration === "function"
      ? composition.managedModelPolicyRegistration({ database, logger })
      : composition.managedModelPolicyRegistration;
  const voicePlatformPolicy = !composition.voicePlatformPolicyRegistration
    ? new NoopVoicePlatformPolicy()
    : typeof composition.voicePlatformPolicyRegistration === "function"
      ? composition.voicePlatformPolicyRegistration({ database, logger, audit: auditService })
      : composition.voicePlatformPolicyRegistration;
  // OSS default: durable usage accounting out of the box (FR-027). A module may
  // still override the recorder by registering its own.
  const usageEventRecorder = !composition.usageEventRecorderRegistration
    ? new DurableUsageEventRecorder(database.kysely, logger)
    : typeof composition.usageEventRecorderRegistration === "function"
      ? composition.usageEventRecorderRegistration({ database, logger })
      : composition.usageEventRecorderRegistration;
  const mailService = createMailService(process.env);

  return {
    auditEventRepository,
    auditService,
    database,
    errorReportingService,
    mailService,
    metricsRegistry,
    notificationListener,
    productAnalyticsService,
    telemetryService,
    usageLimitPolicy,
    documentCapacityReader,
    managedModelPolicy,
    voicePlatformPolicy,
    usageEventRecorder,
    // The workspace event log: the recorder every owning module is handed, and its read side.
    workspaceEvents: workspaceEventRecorder,
    workspaceEventLog: buildWorkspaceEventLog(database.kysely, metricsRegistry),
  };
};

/**
 * Workspace and organization deletion, with what each deletion does beyond its cascade: the
 * hand-offs to the background-job worker (the recordings vendors hold, the stored files) inside its
 * own transaction, and the release of the vendor agents on Radioso's own account once it committed.
 */
export const buildPersonalCredentialLifecycleRepository = (
  database: Database,
  deps: {
    backgroundJobs: Pick<BackgroundJobQueue, "enqueueInTransaction" | "wake">;
    vendorHeld: (trx: Db) => VendorHeldConversationDataEraser;
    /** Radioso's own voice vendor accounts, which a deleted workspace's vendor agents on them are released from. */
    voiceVendors: Parameters<typeof releaseVoiceRuntimesOfDeletedWorkspaces>[0];
  },
): PersonalCredentialLifecycleRepository => {
  const workspaceDeletion = createWorkspaceDeletionHooks({
    queue: deps.backgroundJobs,
    vendorHeld: deps.vendorHeld,
    vendorAgents: releaseVoiceRuntimesOfDeletedWorkspaces(deps.voiceVendors),
  });
  return new PersonalCredentialLifecycleRepository(database.kysely, workspaceDeletion.inTransaction);
};

export const buildRepositories = (
  database: Database,
  options: {
    agentSurfaceExtensions?: AgentSurfaceExtensionRegistry;
    agentSkillSettings?: AgentSkillSettingsRegistry;
    /** The Ray proposal target types this deployment stores, reads, and applies. */
    copilotProposalTargetTypes: CopilotProposalTargetTypeSet;
    /** Where the copilot repository reports a stored card it skips. */
    logger: Pick<AppLogger, "warn">;
  },
) => ({
  accountMembershipRepository: new AccountMembershipRepository(database.kysely),
  accountRepository: new AccountRepository(database.kysely),
  accessGrantRepository: new AccessGrantRepository(database.kysely),
  agentConverseSessionMappingRepository: new AgentConverseSessionMappingRepository(database.kysely),
  agentRepository: new AgentRepository(database.kysely, options.agentSurfaceExtensions, options.agentSkillSettings),
  /** The same agent repository bound to a caller's transaction, for composition-owned atomic writes. */
  agentRepositoryOn: (db: Db) => new AgentRepository(db, options.agentSurfaceExtensions, options.agentSkillSettings),
  agentRevisionRepository: new AgentRevisionRepository(database.kysely),
  agentBundleImportRepository: new AgentBundleImportRepository(database.kysely),
  bootstrapGreetingCacheRepository: new BootstrapGreetingCacheRepository(database.kysely),
  chunkRepository: new ChunkRepository(database),
  documentImageRepository: new DocumentImageRepository(database.kysely),
  documentPageReadingRepository: new DocumentPageReadingRepository(database.kysely),
  conversationRepository: new ConversationRepository(database.kysely, workspaceEventRecorder),
  conversationActivityRepository: new ConversationActivityRepository(database.kysely),
  conversationOwnershipRepository: new ConversationOwnershipRepository(database.kysely),
  documentProcessingJobRepository: new DocumentProcessingJobRepository(database.kysely, workspaceEventRecorder),
  documentEnrichmentReplyRepository: new DocumentEnrichmentReplyRepository(database.kysely),
  documentRepository: new DocumentRepository(database.kysely, documentEventEraser),
  documentSourceRepository: new DocumentSourceRepository(database.kysely),
  embeddingProfileRepository: new EmbeddingProfileRepository(database.kysely),
  facetExtractionJobRepository: new FacetExtractionJobRepository(database.kysely),
  vectorIndexWorkRepository: new VectorIndexWorkRepository(database.kysely),
  embeddingProfileJobRepository: new EmbeddingProfileJobRepository(database.kysely),
  embeddingProfileCleanupRepository: new EmbeddingProfileCleanupRepository(database.kysely),
  emailVerificationTokenRepository: new EmailVerificationTokenRepository(database.kysely),
  authFunnelRepository: new AuthFunnelRepository(database.kysely),
  historyItemsRepository: new HistoryItemsRepository(database.kysely),
  ingestionSettingsRepository: new IngestionSettingsRepository(database.kysely),
  documentTypeCatalogRepository: new DocumentTypeCatalogRepository(database.kysely),
  messageFacetRepository: new MessageFacetRepository(database.kysely),
  messageRepository: new MessageRepository(database.kysely),
  passwordResetTokenRepository: new PasswordResetTokenRepository(database.kysely),
  retrievalSettingsRepository: new RetrievalSettingsRepository(database.kysely),
  routineDefinitionRepository: new RoutineDefinitionRepository(database.kysely),
  sessionRepository: new SessionRepository(database.kysely),
  userFederatedIdentityRepository: new UserFederatedIdentityRepository(database.kysely),
  userRepository: new UserRepository(database.kysely),
  websiteCrawlJobRepository: new WebsiteCrawlJobRepository(database.kysely),
  websiteMissingPageRepository: new WebsiteMissingPageRepository(database.kysely),
  websiteRecrawlRepository: new WebsiteRecrawlRepository(database.kysely),
  workspaceGrantRepository: new WorkspaceGrantRepository(database.kysely),
  workspaceRepository: new WorkspaceRepository(database.kysely),
  workspaceSetupStateRepository: new WorkspaceSetupStateRepository(database.kysely),
  machineAccessRepository: new MachineAccessRepository(database.kysely),
  documentStorageOwnerRepository: new DocumentStorageOwnerRepository(database.kysely),
  abuseControlRepository: new AbuseControlRepository(database.kysely),
  accountInvitationRepository: new AccountInvitationRepository(database.kysely),
  workspaceProviderCredentialsRepository: new WorkspaceProviderCredentialsRepository(database.kysely),
  webhookDestinationRepository: new WebhookDestinationRepository(database.kysely),
  // customer-email connections moved onto the integration_connections spine (#751) after
  // this Kysely migration began; that repo still targets the spine via raw SQL and will be
  // migrated to Kysely in a later pass, so it keeps the raw Database here.
  customerEmailConnectionRepository: new CustomerEmailConnectionRepository(database.kysely),
  integrationConnectionRepository: new IntegrationConnectionRepository(database.kysely),
  identityNonceRepository: new IdentityNonceRepository(database.kysely),
  slackInstallationRepository: new SlackInstallationRepository(database.kysely),
  slackChannelBindingRepository: new SlackChannelBindingRepository(database.kysely),
  emailSkillDefinitionRepository: new EmailSkillDefinitionRepository(database.kysely),
  emailSkillActivityRepository: new EmailSkillActivityRepository(database.kysely),
  webhookSkillDefinitionRepository: new WebhookSkillDefinitionRepository(database.kysely),
  slackSkillDefinitionRepository: new SlackSkillDefinitionRepository(database.kysely, writeAgentSkillIntoDraft),
  copilotRepository: new CopilotRepository(database.kysely, options.copilotProposalTargetTypes, options.logger),
  testExecutionRepository: new TestExecutionRepository(database.kysely),
});

export const buildLogger = (): AppLogger => createLogger();

// Compatibility export for existing focused tests; the algorithm itself belongs
// to the routines module rather than application composition.
