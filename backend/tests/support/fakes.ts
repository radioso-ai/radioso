import { randomUUID } from "node:crypto";

import type { RoutineExportUse } from "../../src/shared/domain/skillTargetUses.js";
import type {
  AccountInvitationNotification,
  AccountInvitationNotifier,
  AccountInvitationNotificationResult,
} from "../../src/modules/account/contracts/accountInvitationNotifier.js";
import type {
  AccountMembershipRecord,
  AccountMembershipRepositoryPort,
  AccountMembershipRole,
  AccountMembershipStatus,
  AccountMembershipUserRecord,
} from "../../src/db/repositories/accountMembershipRepository.js";
import type {
  AccountInvitationRecord,
  AccountInvitationRole,
  AccountInvitationRepositoryPort,
  AccountInvitationStatus,
} from "../../src/db/repositories/accountInvitationRepository.js";
import type {
  WorkspaceGrantRecord,
  WorkspaceGrantRepositoryPort,
  WorkspaceGrantRole,
} from "../../src/db/repositories/workspaceGrantRepository.js";
import type { AccessGrantRepositoryPort } from "../../src/modules/accessGrants/ports.js";
import type {
  ClosingActivityKind,
  ClosingConversationActivityRecord,
  ConversationActivityEvent,
  ConversationActivityKind,
  ConversationActivityRecord,
  ConversationActivityRecorder,
} from "../../src/modules/conversationActivity/contracts/index.js";
import type { ConversationActivityStore } from "../../src/modules/conversationActivity/public.js";
import type { VisitorRecord } from "../../src/db/repositories/visitorRepository.js";
import type { AgentConverseSessionMappingPort } from "../../src/modules/settings/contracts/agentConverseSession.js";
import type {
  AccessGrantLifecycleUnitOfWorkPort,
  AccessGrantLifecycleResult,
  AccessGrantLifecycleSaveInput,
  AccessGrantLifecycleRotateInput,
} from "../../src/modules/accessGrants/ports.js";
import type {
  AccessGrant,
  AccessGrantChannel,
  AccessGrantRole,
  GrantPrincipalKind,
  OriginConstraint,
} from "../../src/modules/accessGrants/public.js";
import type {
  AccountRecord,
  AccountRepositoryPort,
  ActiveSession,
  FederatedIdentityRecord,
  FederatedIdentityRepositoryPort,
  SessionRecord,
  SessionRepositoryPort,
} from "../../src/modules/auth/services/authService.js";
import type { CreateUserParams, UserRecord, UserRepositoryPort } from "../../src/db/repositories/userRepository.js";
import type {
  AuthFunnelRepositoryPort,
  CredentialGeneration,
} from "../../src/modules/auth/services/authFunnelService.js";
import type {
  EndedSession,
  SessionSignOutRepositoryPort,
} from "../../src/modules/auth/services/sessionSignOutService.js";
import type { WorkspaceRecord } from "../../src/modules/settings/contracts/workspaceRecord.js";
import type { WorkspaceRepositoryPort } from "../../src/modules/workspace/contracts/workspaceRepository.js";
import type {
  AgentGreetingUpdateOptions,
  AgentProposalCasGuard,
  AgentProposalCasOutcome,
  AgentRepositoryPort,
} from "../../src/db/repositories/agentRepository.js";
import type {
  DocumentOriginKind,
  DocumentSourceRecord,
  DocumentSourceRepositoryPort,
} from "../../src/modules/documents/contracts/documentSources.js";
import type { DueWebsiteRecrawl, WebsiteRecrawlRepositoryPort } from "../../src/db/repositories/websiteRecrawlRepository.js";
import type { WebsiteHeldPageStore, WebsiteMissingPageStore } from "../../src/modules/websiteCrawler/missingPages.js";
import type { RecrawlCadence } from "../../src/modules/websiteCrawler/public.js";
import {
  mergeAgentSurfaceSettings,
  validateAgentInput,
  authoredDirectiveInputSchema,
  changedAgentProposalFields,
  type AgentGreetingSnapshot,
  type AgentInput,
  type AgentRecord,
  type AgentSkillSettingsRegistry,
  type AuthoredDirective,
  type AuthoredDirectiveInput,
} from "../../src/modules/agents/public.js";
import {
  AgentRevisionRuntimeResolver,
  type AgentRevision,
} from "../../src/modules/agents/public.js";
import type {
  BootstrapGreetingCacheRecord,
  BootstrapGreetingCacheRepositoryPort,
} from "../../src/db/repositories/bootstrapGreetingCacheRepository.js";
import {
  ABUSE_CONTROL_ENTRY_RETENTION_MS,
  type AbuseControlBatchConsumption,
  type AbuseControlConsumption,
  type AbuseControlConsumptionInput,
  type AbuseControlDecision,
  type AbuseControlEntry,
  type AbuseControlRepositoryPort,
} from "../../src/modules/security/contracts/abuseControl.js";
import type {
  WorkspaceCredentialProvider,
  WorkspaceProviderCredentialRecord,
  WorkspaceProviderCredentialSummary,
  WorkspaceProviderCredentialsRepositoryPort,
} from "../../src/db/repositories/workspaceProviderCredentialsRepository.js";
import type { OpenAIDataResidency } from "../../src/shared/infra/llm/providerTypes.js";
import type {
  WebhookDestinationRecord,
  WebhookDestinationRepositoryPort,
} from "../../src/modules/webhooks/public.js";
import type {
  WorkspaceLlmCapability,
  WorkspaceLlmCapabilityPreference,
  WorkspaceLlmCapabilityPreferenceInput,
} from "../../src/modules/settings/contracts/llmCapability.js";
import {
  routineDefinitionDraftInputSchema,
  type RoutineDefinition,
  type RoutineDefinitionDraftInput,
  type RoutineDefinitionRepositoryPort,
  routineMatchesDraft,
  type RoutineDefinitionDraftUpdate,
  type RoutineDefinitionWriteGuard,
} from "../../src/modules/routines/public.js";
import type {
  EmailVerificationTokenRecord,
  EmailVerificationTokenRepositoryPort,
} from "../../src/db/repositories/emailVerificationTokenRepository.js";
import type {
  PasswordResetTokenRecord,
  PasswordResetTokenRepositoryPort,
} from "../../src/db/repositories/passwordResetTokenRepository.js";
import type {
  ChunkRecord,
  ChunkRepositoryPort,
  DocumentCreateInput,
  DocumentDerivedContentUpdateInput,
  DocumentQueueUpdateInput,
  DocumentRecord,
  DocumentRepositoryPort,
  DocumentSummaryRecord,
  DocumentUpdateInput,
} from "../../src/modules/documents/services/documentIngestionService.js";
import type { DocumentInventoryListInput } from "../../src/modules/documents/contracts/index.js";
import type {
  DocumentProcessingJobRecord,
  DocumentProcessingQueueSnapshot,
  DocumentProcessingJobRepositoryPort,
  ReleaseOrFailExpiredClaimOutcome,
} from "../../src/db/repositories/documentProcessingJobRepository.js";
import type {
  WorkspaceCanonicalEmbeddingCoverage,
} from "../../src/modules/embeddingProfiles/contracts/embeddingCoverage.js";
import type { DocumentPageState, DocumentProcessingJobOptions } from "../../src/modules/documents/contracts/documentContracts.js";
import type {
  ConversationRecord,
  ConversationRepositoryPort,
  CreateConversationInput,
  GetOrCreateConversationResult,
} from "../../src/db/repositories/conversationRepository.js";
import { callerKindForSourceChannel, type ConversationSourceScope } from "../../src/shared/domain/conversationSource.js";
import type { ConversationOwnershipScope } from "../../src/modules/handoff/ownershipState.js";
import type {
  ConversationOwnershipHandBackInput,
  ConversationOwnershipMutationResult,
  ConversationOwnershipRecord,
  ConversationOwnershipRepository,
  ConversationOwnershipRequestHandoffInput,
  ConversationOwnershipRequestHandoffResult,
  ConversationOwnershipTakeOverInput,
  ConversationOwnershipTransferInput,
} from "../../src/db/repositories/conversationOwnershipRepository.js";
import type {
  AuditEventRecord,
  AuditEventRepositoryPort,
} from "../../src/db/repositories/auditEventRepository.js";
import type {
  HistoryItemsRepositoryPort,
  HistoryItemsSourceRecord,
} from "../../src/db/repositories/historyItemsRepository.js";
import type { ConversationAttributeFilter } from "../../src/modules/context-variables/public.js";
import type { AuditEventInput } from "../../src/modules/audit/contracts/index.js";
import {
  type MessageRecord,
  deriveMessageSourceFromRole,
  type ReplyInterruption,
  type ConversationMessageSummary,
  type MessageRepositoryPort,
} from "../../src/shared/domain/messageRecord.js";
import type { MessageSource } from "@radioso/conversation-contract";
import { ISO_INSTANT_PATTERN } from "../../src/db/repositories/messageRepository.js";
import type {
  OperatorReplyClaim,
  PendingOperatorReply,
  VoiceTurnFacts,
} from "../../src/modules/chat/contracts/index.js";
import { voiceTurnFactsSchema } from "../../src/modules/chat/contracts/voiceTurnFacts.js";
import { VOICE_BEHAVIOR } from "../../src/shared/domain/behaviorConfig.js";
import { isHumanAuthoredMessageSource } from "../../src/shared/domain/messageAuthorship.js";
import type {
  IngestionSettingsRecord,
  ValidatedIngestionSettingsInput,
} from "../../src/modules/settings/contracts/ingestion.js";
import {
  inferMetadataValueType,
  type MetadataFieldSuggestion,
  type MetadataValueType,
} from "../../src/modules/settings/contracts/retrieval.js";
import type {
  IngestionSettingsRepositoryPort,
  WorkspaceLlmCapabilityPreferencesRepositoryPort,
} from "../../src/modules/settings/contracts/services.js";
import { AuditService } from "../../src/modules/audit/services/auditService.js";
import { requestAuditMetadata } from "../../src/modules/audit/requestAuditContext.js";
import {
  WORKSPACE_STORAGE_ROOT,
  documentStorageObjectPath,
  workspaceStoragePrefix,
  type DocumentStorageAdapter,
  type DocumentStorageDeleteInput,
  type DocumentStorageReadInput,
  type DocumentStorageUploadInput,
} from "../../src/modules/documents/contracts/storage.js";
import { createWorkspacePublicRouteKey } from "../../src/modules/workspace/domain/publicRouteKey.js";
import type { CutReplyStore, CutReplyStoreInput } from "../../src/modules/chat/services/cutReplyMessage.js";
import { conflict, notFound } from "../../src/shared/domain/errors.js";
import {
  DEFAULT_DOCUMENT_TYPE_CATALOG_REVISION,
  type DocumentTypeCatalogRecord,
  type DocumentTypeCatalogRepositoryPort,
  type OperatorDocumentTypeDefinition,
  type RetiredDocumentTypeFieldIdentity,
} from "../../src/modules/documentTypes/contracts/documentTypeCatalog.js";
import { CursorPaginationError, decodeCursorWithKeys, encodeCursor } from "../../src/shared/domain/cursorPagination.js";
import { createLogger } from "../../src/shared/observability/logger.js";

interface InMemoryConnectorConfigRecord {
  id: string;
  workspaceId: string;
  connectorId: string;
  enabled: boolean;
  configData: Record<string, string>;
  errorStatus: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface InMemoryConnectorSyncStateRecord {
  workspaceId: string;
  connectorId: string;
  backfillCompletedAt: Date | null;
  syncRequestedAt: Date | null;
  syncStartedAt: Date | null;
  syncLockToken: string | null;
  lastRunAt: Date | null;
  lastModifiedAt: Date | null;
  lastIngestedCount: number | null;
  lastError: string | null;
}

export class InMemoryAccountRepository implements AccountRepositoryPort {
  private readonly items = new Map<string, AccountRecord>();

  async create(params: { name: string; email: string; passwordHash: string }): Promise<AccountRecord> {
    const record: AccountRecord = {
      id: randomUUID(),
      name: params.name,
      email: params.email,
      passwordHash: params.passwordHash,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    this.items.set(record.id, record);
    return record;
  }

  async findById(id: string): Promise<AccountRecord | null> {
    return this.items.get(id) ?? null;
  }

  async updateName(id: string, name: string): Promise<AccountRecord> {
    const existing = this.items.get(id);
    if (!existing) {
      throw notFound("Account not found");
    }

    const updated: AccountRecord = {
      ...existing,
      name,
      updatedAt: new Date(),
    };
    this.items.set(id, updated);
    return updated;
  }

  async deleteById(id: string): Promise<boolean> {
    return this.items.delete(id);
  }

}

export class InMemoryUserRepository implements UserRepositoryPort {
  private readonly items = new Map<string, UserRecord>();
  // `users.disabled_at` is set outside the user repository (staff tooling); tests set it here.
  private readonly disabledAtById = new Map<string, Date>();
  // Postgres answers `findByFederatedIdentity` by joining the link table; tests wire the links in.
  private federatedIdentities: Pick<InMemoryFederatedIdentityRepository, "findByProviderSubject"> | null = null;

  setFederatedIdentityRepository(
    federatedIdentities: Pick<InMemoryFederatedIdentityRepository, "findByProviderSubject">,
  ): void {
    this.federatedIdentities = federatedIdentities;
  }

  /** Stands in for the generation bump a reset or recovery makes inside its transaction. */
  advanceCredentialGeneration(id: string): number {
    const existing = this.items.get(id);
    if (!existing) {
      throw notFound("User not found");
    }
    const credentialGeneration = existing.credentialGeneration + 1;
    this.items.set(id, { ...existing, credentialGeneration, updatedAt: new Date() });
    return credentialGeneration;
  }

  disable(userId: string, at: Date = new Date()): void {
    this.disabledAtById.set(userId, at);
  }

  disabledAt(userId: string): Date | null {
    return this.disabledAtById.get(userId) ?? null;
  }

  async create(params: CreateUserParams): Promise<UserRecord> {
    const record: UserRecord = {
      id: params.id ?? randomUUID(),
      email: params.email,
      passwordHash: params.passwordHash,
      displayName: params.displayName ?? null,
      emailVerifiedAt: params.emailVerifiedAt === undefined ? new Date() : params.emailVerifiedAt,
      credentialGeneration: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    this.items.set(record.id, record);
    return record;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    return [...this.items.values()].find((item) => item.email === email) ?? null;
  }

  async findById(id: string): Promise<UserRecord | null> {
    return this.items.get(id) ?? null;
  }

  async findByFederatedIdentity(provider: string, subject: string): Promise<UserRecord | null> {
    if (!this.federatedIdentities) {
      throw new Error("InMemoryUserRepository: call setFederatedIdentityRepository before a federated lookup");
    }
    const link = await this.federatedIdentities.findByProviderSubject(provider, subject);
    return link ? this.items.get(link.userId) ?? null : null;
  }

  async findByIds(ids: readonly string[]): Promise<UserRecord[]> {
    return [...new Set(ids)].flatMap((id) => {
      const record = this.items.get(id);
      return record ? [record] : [];
    });
  }

  async updatePassword(id: string, passwordHash: string): Promise<UserRecord> {
    const existing = this.items.get(id);
    if (!existing) {
      throw notFound("User not found");
    }

    const updated: UserRecord = {
      ...existing,
      passwordHash,
      updatedAt: new Date(),
    };
    this.items.set(id, updated);
    return updated;
  }

  async updateDisplayName(id: string, displayName: string | null): Promise<UserRecord> {
    const existing = this.items.get(id);
    if (!existing) {
      throw notFound("User not found");
    }

    const updated: UserRecord = { ...existing, displayName, updatedAt: new Date() };
    this.items.set(id, updated);
    return updated;
  }

  async markEmailVerified(id: string, verifiedAt: Date): Promise<UserRecord> {
    const existing = this.items.get(id);
    if (!existing) {
      throw notFound("User not found");
    }

    const updated: UserRecord = {
      ...existing,
      emailVerifiedAt: existing.emailVerifiedAt ?? verifiedAt,
      updatedAt: new Date(),
    };
    this.items.set(id, updated);
    return updated;
  }

  async deleteById(id: string): Promise<boolean> {
    return this.items.delete(id);
  }
}

export class InMemoryAccessGrantRepository implements AccessGrantRepositoryPort {
  readonly items: AccessGrant[] = [];

  async findById(grantId: string): Promise<AccessGrant | null> {
    return this.items.find((item) => item.id === grantId) ?? null;
  }

  async findByTokenHash(tokenHash: string): Promise<AccessGrant | null> {
    return this.items.find((item) => item.tokenHash === tokenHash) ?? null;
  }

  async listByAgent(agentId: string, params: {
    workspaceId?: string;
    principalKind?: GrantPrincipalKind;
    channel?: AccessGrantChannel;
    limit?: number;
    cursor?: { createdAt: string; id: string };
  } = {}): Promise<{ grants: AccessGrant[]; nextCursor: { createdAt: string; id: string } | null }> {
    const now = Date.now();
    const matching = this.items
      .filter((item) => item.agentId === agentId)
      // Mirrors the repository: the inventory carries live grants only.
      .filter((item) => !item.revokedAt && (!item.expiresAt || item.expiresAt.getTime() > now))
      .filter((item) => !params.workspaceId || item.workspaceId === params.workspaceId)
      .filter((item) => !params.principalKind || item.principalKind === params.principalKind)
      .filter((item) => !params.channel || item.channel === params.channel)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id))
      .filter((item) => !params.cursor || item.createdAt.toISOString() > params.cursor.createdAt || (item.createdAt.toISOString() === params.cursor.createdAt && item.id > params.cursor.id));
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);
    const grants = matching.slice(0, limit);
    const last = matching.length > limit ? grants.at(-1) : undefined;
    return { grants, nextCursor: last ? { createdAt: last.createdAt.toISOString(), id: last.id } : null };
  }

  async save(params: {
    agentId: string;
    workspaceId: string;
    label?: string | null;
    principalKind: GrantPrincipalKind;
    role: AccessGrantRole;
    channel?: AccessGrantChannel;
    tokenPrefix: string;
    tokenHash: string;
    encryptedToken: string | null;
    originConstraint: OriginConstraint;
    enabled?: boolean;
    expiresAt?: Date | null;
  }): Promise<AccessGrant> {
    const existing = await this.findByTokenHash(params.tokenHash);
    if (existing) {
      return existing;
    }
    const now = new Date();
    const grant: AccessGrant = {
      id: randomUUID(),
      agentId: params.agentId,
      workspaceId: params.workspaceId,
      label: params.label ?? null,
      principalKind: params.principalKind,
      role: params.role,
      channel: params.channel ?? "public-link",
      tokenPrefix: params.tokenPrefix,
      tokenHash: params.tokenHash,
      encryptedToken: params.encryptedToken,
      originConstraint: params.originConstraint,
      enabled: params.enabled ?? true,
      expiresAt: params.expiresAt ?? null,
      createdAt: now,
      lastUsedAt: null,
      revokedAt: null,
    };
    this.items.push(grant);
    return grant;
  }

  async rotate(grantId: string, params: {
    tokenPrefix: string;
    tokenHash: string;
    encryptedToken: string | null;
    expectedTokenHash?: string;
    requireActiveAgentChannel?: boolean;
  }): Promise<AccessGrant | null> {
    const grant = await this.findById(grantId);
    if (!grant) {
      return null;
    }
    if (params.expectedTokenHash && grant.tokenHash !== params.expectedTokenHash) return null;
    if (
      params.requireActiveAgentChannel &&
      (grant.principalKind !== "agent-api" || grant.revokedAt || (grant.expiresAt && grant.expiresAt <= new Date()))
    ) return null;
    grant.tokenPrefix = params.tokenPrefix;
    grant.tokenHash = params.tokenHash;
    grant.encryptedToken = params.encryptedToken;
    grant.lastUsedAt = null;
    grant.revokedAt = null;
    return grant;
  }

  async revoke(grantId: string, revokedAt: Date): Promise<AccessGrant | null> {
    const grant = await this.findById(grantId);
    if (!grant) {
      return null;
    }
    grant.revokedAt ??= revokedAt;
    return grant;
  }

  async touch(grantId: string, lastUsedAt: Date): Promise<void> {
    const grant = await this.findById(grantId);
    if (grant && !grant.revokedAt) {
      grant.lastUsedAt = lastUsedAt;
    }
  }

  async updateConstraints(grantId: string, params: {
    originConstraint?: OriginConstraint;
    enabled?: boolean;
    label?: string | null;
  }): Promise<AccessGrant | null> {
    const grant = await this.findById(grantId);
    if (!grant) {
      return null;
    }
    grant.originConstraint = params.originConstraint ?? grant.originConstraint;
    grant.enabled = params.enabled ?? grant.enabled;
    grant.label = params.label === undefined ? grant.label : params.label;
    return grant;
  }
}

export class InMemoryAgentConverseSessionMappingRepository implements AgentConverseSessionMappingPort {
  private readonly publicSessionIds = new Map<string, string>();

  async resolvePublicSessionId(input: {
    grantId: string;
    grantVersion: string;
    proposedPublicSessionId: string;
  }): Promise<string> {
    const key = `${input.grantId}:${input.grantVersion}`;
    const existing = this.publicSessionIds.get(key);
    if (existing) return existing;
    this.publicSessionIds.set(key, input.proposedPublicSessionId);
    return input.proposedPublicSessionId;
  }
}

export class InMemoryAccessGrantLifecycleUnitOfWork implements AccessGrantLifecycleUnitOfWorkPort {
  constructor(private readonly repository: InMemoryAccessGrantRepository) {}

  async issue(input: {
    grant: AccessGrantLifecycleSaveInput;
    auditEvent: (grant: AccessGrant) => import("../../src/modules/accessGrants/ports.js").AccessGrantLifecycleAuditEvent;
  }): Promise<AccessGrantLifecycleResult> {
    const grant = await this.repository.save(input.grant);
    return { grant, auditEvent: input.auditEvent(grant) };
  }

  async rotate(input: {
    grant: AccessGrantLifecycleRotateInput;
    auditEvent: (grant: AccessGrant) => import("../../src/modules/accessGrants/ports.js").AccessGrantLifecycleAuditEvent;
  }): Promise<AccessGrantLifecycleResult | null> {
    const grant = await this.repository.rotate(input.grant.grantId, input.grant);
    return grant ? { grant, auditEvent: input.auditEvent(grant) } : null;
  }

  async revoke(input: {
    grantId: string;
    revokedAt: Date;
    auditEvent: (grant: AccessGrant) => import("../../src/modules/accessGrants/ports.js").AccessGrantLifecycleAuditEvent;
  }): Promise<AccessGrantLifecycleResult | null> {
    const grant = await this.repository.revoke(input.grantId, input.revokedAt);
    return grant ? { grant, auditEvent: input.auditEvent(grant) } : null;
  }
}

/** Where `InMemoryAuthFunnelRepository` records the sessions its guarded writes let through. */
interface InMemorySessionWriter {
  create(params: { userId: string; accountId: string; sessionTokenHash: string; expiresAt: Date }): Promise<unknown>;
  revokeAllForUser(userId: string, revokedAt: Date): Promise<number>;
}

export class InMemorySessionRepository implements SessionRepositoryPort, SessionSignOutRepositoryPort, InMemorySessionWriter {
  private readonly items = new Map<string, SessionRecord>();
  // Postgres joins the user into the session lookup, for the credential generation and to
  // drop disabled users; tests wire the users in.
  private users: Pick<InMemoryUserRepository, "findById" | "disabledAt"> | null = null;

  setUserRepository(users: Pick<InMemoryUserRepository, "findById" | "disabledAt">): void {
    this.users = users;
  }

  async create(params: { userId: string; accountId: string; sessionTokenHash: string; expiresAt: Date }): Promise<SessionRecord> {
    const record: SessionRecord = {
      id: randomUUID(),
      userId: params.userId,
      accountId: params.accountId,
      sessionTokenHash: params.sessionTokenHash,
      createdAt: new Date(Date.now() + this.items.size),
      expiresAt: params.expiresAt,
      lastSeenAt: new Date(),
      revokedAt: null,
    };

    this.items.set(record.id, record);
    return record;
  }

  async findActiveByTokenHash(sessionTokenHash: string, now: Date): Promise<ActiveSession | null> {
    if (!this.users) {
      throw new Error("InMemorySessionRepository: call setUserRepository before authenticating a session");
    }
    const session = [...this.items.values()].find(
      (item) => item.sessionTokenHash === sessionTokenHash && item.expiresAt > now && item.revokedAt === null,
    );
    const user = session && !this.users.disabledAt(session.userId)
      ? await this.users.findById(session.userId)
      : null;
    return session && user ? { ...session, userCredentialGeneration: user.credentialGeneration } : null;
  }

  async touch(sessionId: string, lastSeenAt: Date): Promise<void> {
    const item = this.items.get(sessionId);
    if (item) {
      item.lastSeenAt = lastSeenAt;
    }
  }

  async revokeByTokenHash(sessionTokenHash: string, revokedAt: Date): Promise<EndedSession | null> {
    const item = [...this.items.values()].find(
      (candidate) => candidate.sessionTokenHash === sessionTokenHash && candidate.revokedAt === null,
    );
    if (!item) {
      return null;
    }
    item.revokedAt = revokedAt;
    return { sessionId: item.id, userId: item.userId, accountId: item.accountId };
  }

  async revokeAllForUser(userId: string, revokedAt: Date): Promise<number> {
    let count = 0;
    for (const item of this.items.values()) {
      if (item.userId === userId && item.revokedAt === null) {
        item.revokedAt = revokedAt;
        count += 1;
      }
    }

    return count;
  }
}

export class InMemoryFederatedIdentityRepository implements FederatedIdentityRepositoryPort {
  readonly items: FederatedIdentityRecord[] = [];

  async findByProviderSubject(provider: string, subject: string): Promise<FederatedIdentityRecord | null> {
    return this.items.find((item) => item.provider === provider && item.subject === subject) ?? null;
  }

  async listForUser(userId: string): Promise<FederatedIdentityRecord[]> {
    return this.items.filter((item) => item.userId === userId);
  }

  async link(params: {
    userId: string;
    provider: string;
    subject: string;
    providerEmail: string;
    authenticatedAt: Date;
  }): Promise<FederatedIdentityRecord> {
    const record: FederatedIdentityRecord = {
      userId: params.userId,
      provider: params.provider,
      subject: params.subject,
      providerEmail: params.providerEmail,
      lastAuthenticatedAt: params.authenticatedAt,
    };
    // Mirrors the unique (provider, subject) constraint the table carries.
    const existing = this.items.findIndex(
      (item) => item.provider === params.provider && item.subject === params.subject,
    );
    if (existing === -1) {
      this.items.push(record);
    } else {
      this.items[existing] = record;
    }

    return record;
  }

  async deleteForUser(userId: string): Promise<number> {
    const remaining = this.items.filter((item) => item.userId !== userId);
    const removed = this.items.length - remaining.length;
    this.items.splice(0, this.items.length, ...remaining);
    return removed;
  }
}

export class InMemoryPasswordResetTokenRepository implements PasswordResetTokenRepositoryPort {
  readonly items = new Map<string, PasswordResetTokenRecord>();

  async create(params: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    requestIp?: string | null;
    requestUserAgent?: string | null;
  }): Promise<PasswordResetTokenRecord> {
    const record: PasswordResetTokenRecord = {
      id: randomUUID(),
      userId: params.userId,
      tokenHash: params.tokenHash,
      expiresAt: params.expiresAt,
      usedAt: null,
      createdAt: new Date(Date.now() + this.items.size),
    };
    this.items.set(record.id, record);
    return record;
  }

  async findByTokenHash(tokenHash: string): Promise<PasswordResetTokenRecord | null> {
    return [...this.items.values()].find((item) => item.tokenHash === tokenHash) ?? null;
  }

  async findLatestActiveForUser(userId: string, now: Date): Promise<PasswordResetTokenRecord | null> {
    return [...this.items.values()]
      .filter((item) => item.userId === userId && !item.usedAt && item.expiresAt > now)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0] ?? null;
  }

  async markUsed(id: string, usedAt: Date): Promise<number> {
    const existing = this.items.get(id);
    if (existing && !existing.usedAt) {
      this.items.set(id, { ...existing, usedAt });
      return 1;
    }
    return 0;
  }

  async markAllActiveUsedForUser(userId: string, usedAt: Date): Promise<number> {
    let count = 0;
    for (const item of this.items.values()) {
      if (item.userId === userId && !item.usedAt && item.expiresAt > usedAt) {
        this.items.set(item.id, { ...item, usedAt });
        count += 1;
      }
    }
    return count;
  }
}

export class InMemoryEmailVerificationTokenRepository implements EmailVerificationTokenRepositoryPort {
  readonly items = new Map<string, EmailVerificationTokenRecord>();

  async create(params: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    requestIp?: string | null;
    requestUserAgent?: string | null;
  }): Promise<EmailVerificationTokenRecord> {
    const record: EmailVerificationTokenRecord = {
      id: randomUUID(),
      userId: params.userId,
      tokenHash: params.tokenHash,
      expiresAt: params.expiresAt,
      usedAt: null,
      createdAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async createIfUnverified(params: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    requestIp?: string | null;
    requestUserAgent?: string | null;
  }): Promise<EmailVerificationTokenRecord | null> {
    return this.create(params);
  }

  async findByTokenHash(tokenHash: string): Promise<EmailVerificationTokenRecord | null> {
    return [...this.items.values()].find((item) => item.tokenHash === tokenHash) ?? null;
  }

  async findLatestActiveForUser(userId: string, now: Date): Promise<EmailVerificationTokenRecord | null> {
    return [...this.items.values()]
      .filter((item) => item.userId === userId && !item.usedAt && item.expiresAt > now)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0] ?? null;
  }

  async markUsed(id: string, usedAt: Date): Promise<void> {
    const existing = this.items.get(id);
    if (existing && !existing.usedAt) {
      this.items.set(id, { ...existing, usedAt });
    }
  }

  async markAllActiveUsedForUser(userId: string, usedAt: Date): Promise<number> {
    let count = 0;
    for (const item of this.items.values()) {
      if (item.userId === userId && !item.usedAt && item.expiresAt > usedAt) {
        this.items.set(item.id, { ...item, usedAt });
        count += 1;
      }
    }
    return count;
  }
}

export class InMemoryAuthFunnelRepository implements AuthFunnelRepositoryPort {
  private readonly tickets = new Map<string, {
    id: string;
    userId: string;
    accountId: string;
    tokenHash: string;
    expiresAt: Date;
    activatedAt: Date | null;
    usedAt: Date | null;
  }>();

  constructor(private readonly dependencies: {
    emailVerificationTokens: InMemoryEmailVerificationTokenRepository;
    users: InMemoryUserRepository;
    sessions: InMemorySessionWriter;
    listMemberships: (userId: string) => Promise<AccountMembershipRecord[]>;
    passwordResetTokens?: InMemoryPasswordResetTokenRepository;
    federatedIdentities?: Pick<FederatedIdentityRepositoryPort, "deleteForUser" | "link">;
  }) {}

  async createRegistrationChallenge(input: {
    userId: string;
    accountId: string;
    verificationTokenId: string;
    verificationTokenHash: string;
    verificationExpiresAt: Date;
    pendingTicketId: string;
    pendingTokenHash: string;
    pendingExpiresAt: Date;
    requestIp: string | null;
    requestUserAgent: string | null;
  }): Promise<boolean> {
    const user = await this.dependencies.users.findById(input.userId);
    if (!user || user.emailVerifiedAt || this.dependencies.users.disabledAt(input.userId)) return false;
    this.dependencies.emailVerificationTokens.items.set(input.verificationTokenId, {
      id: input.verificationTokenId,
      userId: input.userId,
      tokenHash: input.verificationTokenHash,
      expiresAt: input.verificationExpiresAt,
      usedAt: null,
      createdAt: new Date(),
    });
    this.tickets.set(input.pendingTicketId, {
      id: input.pendingTicketId,
      userId: input.userId,
      accountId: input.accountId,
      tokenHash: input.pendingTokenHash,
      expiresAt: input.pendingExpiresAt,
      activatedAt: null,
      usedAt: null,
    });
    return true;
  }

  async verifyEmailAndCreateSession(input: {
    verificationTokenHash: string;
    sessionId: string;
    sessionTokenHash: string;
    sessionExpiresAt: Date;
    now: Date;
  }): Promise<{ userId: string; accountId: string } | null> {
    const token = await this.dependencies.emailVerificationTokens.findByTokenHash(input.verificationTokenHash);
    if (!token || token.usedAt || token.expiresAt <= input.now) return null;
    const latest = await this.dependencies.emailVerificationTokens.findLatestActiveForUser(token.userId, input.now);
    if (latest?.id !== token.id) return null;
    const user = await this.dependencies.users.findById(token.userId);
    const membership = (await this.dependencies.listMemberships(token.userId))[0];
    if (!user || user.emailVerifiedAt || !membership) return null;
    await this.dependencies.users.markEmailVerified(user.id, input.now);
    await this.dependencies.emailVerificationTokens.markAllActiveUsedForUser(user.id, input.now);
    for (const ticket of this.tickets.values()) {
      if (ticket.userId === user.id && !ticket.usedAt && ticket.expiresAt > input.now) {
        ticket.activatedAt = input.now;
      }
    }
    await this.dependencies.sessions.create({
      userId: user.id,
      accountId: membership.accountId,
      sessionTokenHash: input.sessionTokenHash,
      expiresAt: input.sessionExpiresAt,
    });
    return { userId: user.id, accountId: membership.accountId };
  }

  async exchangePendingTicket(input: {
    pendingTokenHash: string;
    sessionId: string;
    sessionTokenHash: string;
    sessionExpiresAt: Date;
    now: Date;
  }): Promise<{ userId: string; accountId: string } | null> {
    const ticket = [...this.tickets.values()].find((candidate) => candidate.tokenHash === input.pendingTokenHash);
    if (!ticket || ticket.usedAt || !ticket.activatedAt || ticket.expiresAt <= input.now) return null;
    const user = await this.dependencies.users.findById(ticket.userId);
    const membership = (await this.dependencies.listMemberships(ticket.userId))
      .find((candidate) => candidate.accountId === ticket.accountId);
    if (!user?.emailVerifiedAt || !membership) return null;
    ticket.usedAt = input.now;
    await this.dependencies.sessions.create({
      userId: user.id,
      accountId: membership.accountId,
      sessionTokenHash: input.sessionTokenHash,
      expiresAt: input.sessionExpiresAt,
    });
    return { userId: user.id, accountId: membership.accountId };
  }

  async completePasswordReset(input: {
    resetTokenHash: string;
    passwordHash: string;
    now: Date;
  }): Promise<{
    userId: string;
    email: string;
    displayName: string | null;
    revokedFederatedIdentities: number;
    credentialGeneration: number;
  } | null> {
    const tokens = this.dependencies.passwordResetTokens;
    if (!tokens) throw new Error("Password reset repository is not configured");
    const token = await tokens.findByTokenHash(input.resetTokenHash);
    if (!token || token.usedAt || token.expiresAt <= input.now) return null;
    const latest = await tokens.findLatestActiveForUser(token.userId, input.now);
    if (latest?.id !== token.id) {
      await tokens.markUsed(token.id, input.now);
      return null;
    }
    const user = await this.dependencies.users.findById(token.userId);
    if (!user || await tokens.markUsed(token.id, input.now) !== 1) return null;
    const displayName = user.emailVerifiedAt ? user.displayName : null;
    await this.dependencies.users.updatePassword(user.id, input.passwordHash);
    await this.dependencies.users.updateDisplayName(user.id, displayName);
    await this.dependencies.users.markEmailVerified(user.id, input.now);
    const credentialGeneration = this.dependencies.users.advanceCredentialGeneration(user.id);
    await tokens.markAllActiveUsedForUser(user.id, input.now);
    await this.invalidateRecoveryCredentials(user.id, input.now);
    const revokedFederatedIdentities = await this.dependencies.federatedIdentities?.deleteForUser(user.id) ?? 0;
    return { userId: user.id, email: user.email, displayName, revokedFederatedIdentities, credentialGeneration };
  }

  async recoverFederatedUser(input: {
    userId: string;
    passwordHash: string;
    displayName: string | null;
    now: Date;
  }): ReturnType<AuthFunnelRepositoryPort["recoverFederatedUser"]> {
    const user = await this.dependencies.users.findById(input.userId);
    if (!user) return null;
    if (user.emailVerifiedAt) return { recovered: false, displayName: user.displayName };
    await this.dependencies.users.updatePassword(user.id, input.passwordHash);
    await this.dependencies.users.updateDisplayName(user.id, input.displayName);
    await this.dependencies.users.markEmailVerified(user.id, input.now);
    const credentialGeneration = this.dependencies.users.advanceCredentialGeneration(user.id);
    await this.invalidateRecoveryCredentials(user.id, input.now);
    return { recovered: true, displayName: input.displayName, credentialGeneration };
  }

  async createSessionForCredential(input: {
    credential: CredentialGeneration;
    accountId: string;
    sessionId: string;
    sessionTokenHash: string;
    sessionExpiresAt: Date;
  }): Promise<boolean> {
    if (!await this.holdsCredential(input.credential)) return false;
    await this.dependencies.sessions.create({
      userId: input.credential.userId,
      accountId: input.accountId,
      sessionTokenHash: input.sessionTokenHash,
      expiresAt: input.sessionExpiresAt,
    });
    return true;
  }

  async linkFederatedIdentityForCredential(input: {
    credential: CredentialGeneration;
    provider: string;
    subject: string;
    providerEmail: string;
    authenticatedAt: Date;
  }): Promise<boolean> {
    const federatedIdentities = this.dependencies.federatedIdentities;
    if (!federatedIdentities) throw new Error("Federated identity repository is not configured");
    if (!await this.holdsCredential(input.credential)) return false;
    await federatedIdentities.link({
      userId: input.credential.userId,
      provider: input.provider,
      subject: input.subject,
      providerEmail: input.providerEmail,
      authenticatedAt: input.authenticatedAt,
    });
    return true;
  }

  private async holdsCredential(credential: CredentialGeneration): Promise<boolean> {
    const user = await this.dependencies.users.findById(credential.userId);
    return user?.credentialGeneration === credential.generation;
  }

  private async invalidateRecoveryCredentials(userId: string, now: Date): Promise<void> {
    await this.dependencies.sessions.revokeAllForUser(userId, now);
    await this.dependencies.emailVerificationTokens.markAllActiveUsedForUser(userId, now);
    for (const ticket of this.tickets.values()) {
      if (ticket.userId === userId && !ticket.usedAt) {
        ticket.usedAt = now;
      }
    }
  }
}

export class InMemoryAccountMembershipRepository implements AccountMembershipRepositoryPort {
  private readonly items = new Map<string, AccountMembershipRecord>();
  private userRepository: (UserRepositoryPort & Partial<Pick<InMemoryUserRepository, "disabledAt">>) | null = null;

  setUserRepository(userRepository: UserRepositoryPort & Partial<Pick<InMemoryUserRepository, "disabledAt">>): void {
    this.userRepository = userRepository;
  }

  async create(params: {
    accountId: string;
    userId: string;
    role: AccountMembershipRole;
    status?: AccountMembershipStatus;
  }): Promise<AccountMembershipRecord> {
    const existing = [...this.items.values()].find(
      (item) => item.accountId === params.accountId && item.userId === params.userId,
    );
    if (existing) {
      return existing;
    }

    const record: AccountMembershipRecord = {
      id: randomUUID(),
      accountId: params.accountId,
      userId: params.userId,
      role: params.role,
      status: params.status ?? "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async findActiveByAccountAndUser(accountId: string, userId: string): Promise<AccountMembershipRecord | null> {
    return (
      [...this.items.values()].find(
        (item) => item.accountId === accountId && item.userId === userId && item.status === "active",
      ) ?? null
    );
  }

  async findById(id: string): Promise<AccountMembershipRecord | null> {
    return this.items.get(id) ?? null;
  }

  async listActiveByAccount(accountId: string): Promise<AccountMembershipUserRecord[]> {
    if (!this.userRepository) {
      throw new Error("User repository is required for membership listings");
    }

    const memberships = [...this.items.values()]
      .filter((item) => item.accountId === accountId && item.status === "active")
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());

    const users = await Promise.all(
      memberships.map(async (membership) => ({
        membership,
        user: await this.userRepository!.findById(membership.userId),
      })),
    );

    return users.map(({ membership, user }) => ({
      ...membership,
      email: user?.email ?? "unknown@example.com",
      displayName: user?.displayName ?? null,
      disabledAt: this.userRepository?.disabledAt?.(membership.userId) ?? null,
    }));
  }

  async findActiveUserByAccountAndUser(accountId: string, userId: string): Promise<AccountMembershipUserRecord | null> {
    return (await this.listActiveByAccount(accountId)).find((member) => member.userId === userId) ?? null;
  }

  async listActiveByUser(userId: string): Promise<AccountMembershipRecord[]> {
    return [...this.items.values()]
      .filter((item) => item.userId === userId && item.status === "active")
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  }

  async updateRole(id: string, role: AccountMembershipRole): Promise<AccountMembershipUserRecord> {
    const existing = this.items.get(id);
    if (!existing) {
      throw notFound("Membership not found");
    }
    const updated = {
      ...existing,
      role,
      updatedAt: new Date(),
    };
    this.items.set(id, updated);
    const user = await this.userRepository?.findById(updated.userId);
    return {
      ...updated,
      email: user?.email ?? "unknown@example.com",
      displayName: user?.displayName ?? null,
      disabledAt: this.userRepository?.disabledAt?.(updated.userId) ?? null,
    };
  }

  async deleteById(id: string): Promise<boolean> {
    return this.items.delete(id);
  }
}

export class InMemoryAccountInvitationRepository implements AccountInvitationRepositoryPort {
  private readonly items = new Map<string, AccountInvitationRecord>();

  async create(params: {
    accountId: string;
    email: string;
    invitedByMembershipId: string;
    tokenHash: string;
    role?: AccountInvitationRole;
    status?: AccountInvitationStatus;
    expiresAt: Date;
  }): Promise<AccountInvitationRecord> {
    const record: AccountInvitationRecord = {
      id: randomUUID(),
      accountId: params.accountId,
      email: params.email,
      invitedByMembershipId: params.invitedByMembershipId,
      tokenHash: params.tokenHash,
      status: params.status ?? "pending",
      expiresAt: params.expiresAt,
      acceptedAt: null,
      acceptedByUserId: null,
      role: params.role ?? "member",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async findById(id: string): Promise<AccountInvitationRecord | null> {
    return this.items.get(id) ?? null;
  }

  async findPendingByAccountAndEmail(accountId: string, email: string): Promise<AccountInvitationRecord | null> {
    return (
      [...this.items.values()].find(
        (item) => item.accountId === accountId && item.email === email && item.status === "pending",
      ) ?? null
    );
  }

  async findByTokenHash(tokenHash: string): Promise<AccountInvitationRecord | null> {
    return [...this.items.values()].find((item) => item.tokenHash === tokenHash) ?? null;
  }

  async listPendingByAccount(accountId: string): Promise<AccountInvitationRecord[]> {
    return [...this.items.values()]
      .filter((item) => item.accountId === accountId && item.status === "pending")
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }

  async update(params: {
    id: string;
    status: AccountInvitationStatus;
    acceptedAt?: Date | null;
    acceptedByUserId?: string | null;
  }): Promise<AccountInvitationRecord> {
    const existing = this.items.get(params.id);
    if (!existing) {
      throw notFound("Invitation not found");
    }

    const updated: AccountInvitationRecord = {
      ...existing,
      status: params.status,
      acceptedAt: params.acceptedAt ?? null,
      acceptedByUserId: params.acceptedByUserId ?? null,
      updatedAt: new Date(),
    };
    this.items.set(updated.id, updated);
    return updated;
  }

  async updateIfStatus(params: {
    id: string;
    currentStatus: AccountInvitationStatus;
    status: AccountInvitationStatus;
    acceptedAt?: Date | null;
    acceptedByUserId?: string | null;
  }): Promise<AccountInvitationRecord | null> {
    const existing = this.items.get(params.id);
    if (!existing || existing.status !== params.currentStatus) {
      return null;
    }

    return this.update(params);
  }
}

export class InMemoryWorkspaceGrantRepository implements WorkspaceGrantRepositoryPort {
  private readonly items = new Map<string, WorkspaceGrantRecord>();

  async upsert(input: {
    workspaceId: string;
    accountId: string;
    userId: string;
    role: WorkspaceGrantRole;
  }): Promise<WorkspaceGrantRecord> {
    const existing = [...this.items.values()].find(
      (item) => item.workspaceId === input.workspaceId && item.userId === input.userId,
    );
    const record: WorkspaceGrantRecord = {
      id: existing?.id ?? randomUUID(),
      workspaceId: input.workspaceId,
      accountId: input.accountId,
      userId: input.userId,
      role: input.role,
      createdAt: existing?.createdAt ?? new Date(),
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async findByWorkspaceAndUser(workspaceId: string, userId: string): Promise<WorkspaceGrantRecord | null> {
    return [...this.items.values()].find((item) => item.workspaceId === workspaceId && item.userId === userId) ?? null;
  }

  async listByAccount(accountId: string): Promise<WorkspaceGrantRecord[]> {
    return [...this.items.values()].filter((item) => item.accountId === accountId);
  }

  async listByWorkspace(workspaceId: string): Promise<WorkspaceGrantRecord[]> {
    return [...this.items.values()].filter((item) => item.workspaceId === workspaceId);
  }

  async deleteByAccountAndUser(accountId: string, userId: string): Promise<number> {
    const matches = [...this.items.values()].filter((item) => item.accountId === accountId && item.userId === userId);
    for (const match of matches) {
      this.items.delete(match.id);
    }
    return matches.length;
  }

  async deleteByWorkspaceAndUser(workspaceId: string, accountId: string, userId: string): Promise<boolean> {
    const existing = [...this.items.values()].find(
      (item) => item.workspaceId === workspaceId && item.accountId === accountId && item.userId === userId,
    );
    if (!existing) {
      return false;
    }
    return this.items.delete(existing.id);
  }
}

export class InMemoryWorkspaceRepository implements WorkspaceRepositoryPort {
  private readonly items = new Map<string, WorkspaceRecord>();

  async create(accountId: string, name: string, publicRouteKey?: string): Promise<WorkspaceRecord> {
    const record: WorkspaceRecord = {
      id: randomUUID(),
      accountId,
      name,
      publicRouteKey: publicRouteKey ?? createWorkspacePublicRouteKey(name, randomUUID),
      defaultAgentId: null,
      assistantName: "",
      greetingInstruction: "",
      assistantDefaultLocale: null,
      proactiveGreetingEnabled: false,
      anonymousChatEnabled: false,
      anonymousChatToken: null,
      anonymousRateLimit: 10,
      websiteEmbedEnabled: false,
      websiteEmbedToken: null,
      websiteEmbedAllowedOrigins: [],
      websiteEmbedLauncherLabel: "Chat with us",
      websiteEmbedLauncherPosition: "bottom-right",
      websiteEmbedTheme: {
        brand: "#0f172a",
        brandText: "#f8fafc",
        surface: "#ffffff",
        text: "#0f172a",
      },
      websiteEmbedCopy: {},
      websiteEmbedExpertOverrides: {},
      timeZone: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async findById(id: string): Promise<WorkspaceRecord | null> {
    return this.items.get(id) ?? null;
  }

  setTimeZone(id: string, timeZone: string | null): void {
    const record = this.items.get(id);
    if (record) this.items.set(id, { ...record, timeZone });
  }

  /** Test-harness seeding only: mirrors the persisted default-agent pointer. */
  setDefaultAgentForTest(workspaceId: string, agentId: string): void {
    const workspace = this.items.get(workspaceId);
    if (!workspace) {
      throw new Error(`Workspace ${workspaceId} not found`);
    }
    this.items.set(workspaceId, { ...workspace, defaultAgentId: agentId, updatedAt: new Date() });
  }

  async findByIdAndAccountId(workspaceId: string, accountId: string): Promise<WorkspaceRecord | null> {
    const item = this.items.get(workspaceId);
    return item && item.accountId === accountId ? item : null;
  }

  async findByPublicRouteKey(publicRouteKey: string): Promise<WorkspaceRecord | null> {
    return [...this.items.values()].find((w) => w.publicRouteKey === publicRouteKey) ?? null;
  }

  async findByAnonymousChatToken(token: string): Promise<WorkspaceRecord | null> {
    return [...this.items.values()].find((w) => w.anonymousChatToken === token) ?? null;
  }

  async findByWebsiteEmbedToken(token: string): Promise<WorkspaceRecord | null> {
    return [...this.items.values()].find((w) => w.websiteEmbedToken === token) ?? null;
  }

  async listByAccountId(accountId: string): Promise<WorkspaceRecord[]> {
    return [...this.items.values()].filter((w) => w.accountId === accountId);
  }

  async countByAccountId(accountId: string): Promise<number> {
    return [...this.items.values()].filter((w) => w.accountId === accountId).length;
  }

  async updateName(workspaceId: string, accountId: string, name: string): Promise<WorkspaceRecord> {
    const item = this.items.get(workspaceId);
    if (!item || item.accountId !== accountId) {
      throw new Error(`Workspace ${workspaceId} not found`);
    }
    const updated = { ...item, name, updatedAt: new Date() };
    this.items.set(workspaceId, updated);
    return updated;
  }

  async updateAnonymousChatSettings(
    workspaceId: string,
    enabled: boolean,
    token: string | null,
    rateLimit: number,
  ): Promise<WorkspaceRecord> {
    const item = this.items.get(workspaceId);
    if (!item) {
      throw new Error(`Workspace ${workspaceId} not found`);
    }
    const updated = {
      ...item,
      anonymousChatEnabled: enabled,
      anonymousChatToken: token,
      anonymousRateLimit: rateLimit,
      updatedAt: new Date(),
    };
    this.items.set(workspaceId, updated);
    return updated;
  }

  async updateAssistantBootstrapSettings(
    workspaceId: string,
    input: {
      assistantName?: string;
      greetingInstruction?: string;
      assistantDefaultLocale?: string | null;
      proactiveGreetingEnabled?: boolean;
    },
  ): Promise<WorkspaceRecord> {
    const item = this.items.get(workspaceId);
    if (!item) {
      throw new Error(`Workspace ${workspaceId} not found`);
    }

    const updated = {
      ...item,
      assistantName: input.assistantName?.trim().replace(/\s+/g, " ") ?? "",
      greetingInstruction: input.greetingInstruction?.trim().replace(/\s+/g, " ") ?? "",
      assistantDefaultLocale: input.assistantDefaultLocale?.trim() || null,
      proactiveGreetingEnabled: Boolean(input.proactiveGreetingEnabled),
      updatedAt: new Date(),
    };
    this.items.set(workspaceId, updated);
    return updated;
  }

  async updateGeneralSettings(
    workspaceId: string,
    input: {
      anonymousChatEnabled: boolean;
      anonymousChatToken: string | null;
      assistantName: string;
      greetingInstruction: string;
      assistantDefaultLocale: string | null;
      proactiveGreetingEnabled: boolean;
      websiteEmbedEnabled: boolean;
      websiteEmbedToken: string | null;
      websiteEmbedAllowedOrigins: string[];
      websiteEmbedLauncherLabel: string;
      websiteEmbedLauncherPosition: WorkspaceRecord["websiteEmbedLauncherPosition"];
    },
  ): Promise<WorkspaceRecord> {
    const item = this.items.get(workspaceId);
    if (!item) {
      throw new Error(`Workspace ${workspaceId} not found`);
    }
    const updated = {
      ...item,
      anonymousChatEnabled: input.anonymousChatEnabled,
      anonymousChatToken: input.anonymousChatToken,
      assistantName: input.assistantName,
      greetingInstruction: input.greetingInstruction,
      assistantDefaultLocale: input.assistantDefaultLocale,
      proactiveGreetingEnabled: input.proactiveGreetingEnabled,
      websiteEmbedEnabled: input.websiteEmbedEnabled,
      websiteEmbedToken: input.websiteEmbedToken,
      websiteEmbedAllowedOrigins: input.websiteEmbedAllowedOrigins,
      websiteEmbedLauncherLabel: input.websiteEmbedLauncherLabel,
      websiteEmbedLauncherPosition: input.websiteEmbedLauncherPosition,
      updatedAt: new Date(),
    };
    this.items.set(workspaceId, updated);
    return updated;
  }

  async deleteByIdAndAccountId(workspaceId: string, accountId: string): Promise<boolean> {
    const item = this.items.get(workspaceId);
    if (!item || item.accountId !== accountId) {
      return false;
    }
    return this.items.delete(workspaceId);
  }
}

export class InMemoryAgentRepository implements AgentRepositoryPort {
  readonly items = new Map<string, AgentRecord>();
  readonly directives = new Map<string, AuthoredDirective>();
  readonly draftGreetings = new Map<string, AgentGreetingSnapshot>();
  private defaultAgentIds = new Map<string, string>();

  constructor(
    private readonly skillSettings?: AgentSkillSettingsRegistry,
    /** Real Postgres agent creation inserts the initial `agent_drafts` row in the same
     * transaction as the `agents` row (see `AgentRepository#create`), so both the explicit
     * create route and workspace-bootstrap's default-agent creation get a draft for free. This
     * in-memory repository has no shared transaction to piggyback on, so a caller that needs
     * that same guarantee (a real `AgentRevisionRepositoryPort`-backed draft to mutate or
     * release) wires it here instead. */
    private readonly onAgentCreated?: (agent: AgentRecord) => Promise<void> | void,
    /** Mirrors `AgentRepository#updateDraftGreeting` writing through `withAgentDraftMutation`:
     * the real write bumps `agent_drafts.generation`, which is the fence Ray's greeting
     * proposal checks staleness against (see `createAgentGreetingCopilotProposalAdapter`). This
     * repository holds no draft-generation state of its own, so a caller that also constructs
     * an `InMemoryAgentRevisionRepository` wires this the same way it wires `onAgentCreated`. */
    private readonly onDraftGreetingUpdated?: (
      workspaceId: string,
      agentId: string,
      input: AgentGreetingSnapshot,
      options: AgentGreetingUpdateOptions,
    ) => Promise<AgentGreetingSnapshot>,
  ) {}

  async create(workspaceId: string, input: AgentInput): Promise<AgentRecord> {
    const normalized = validateAgentInput(input, { skillSettings: this.skillSettings });
    const record: AgentRecord = {
      id: randomUUID(),
      workspaceId,
      ...normalized,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    if (!this.defaultAgentIds.has(workspaceId)) {
      this.defaultAgentIds.set(workspaceId, record.id);
    }
    await this.onAgentCreated?.(record);
    return record;
  }

  async createDefaultIfAbsent(workspaceId: string, input: AgentInput): Promise<{ agent: AgentRecord; created: boolean }> {
    const existing = await this.findDefaultByWorkspaceId(workspaceId);
    if (existing) {
      return { agent: existing, created: false };
    }
    return { agent: await this.create(workspaceId, input), created: true };
  }

  async findByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<AgentRecord | null> {
    const item = this.items.get(agentId);
    return item && item.workspaceId === workspaceId ? item : null;
  }

  async findDefaultByWorkspaceId(workspaceId: string): Promise<AgentRecord | null> {
    const agentId = this.defaultAgentIds.get(workspaceId);
    return agentId ? this.findByIdAndWorkspaceId(agentId, workspaceId) : null;
  }

  async findByAnonymousChatToken(token: string): Promise<AgentRecord | null> {
    return [...this.items.values()].find((item) => item.surfaceSettings.anonymousChat.token === token) ?? null;
  }

  async findByWebsiteEmbedToken(token: string): Promise<AgentRecord | null> {
    return [...this.items.values()].find((item) => item.surfaceSettings.websiteEmbed.token === token) ?? null;
  }

  async findByPublicId(publicId: string): Promise<AgentRecord | null> {
    return [...this.items.values()].find((item) => item.publicId === publicId) ?? null;
  }

  async listByWorkspaceId(workspaceId: string): Promise<AgentRecord[]> {
    return [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id));
  }

  async listDirectives(agentId: string, workspaceId: string): Promise<AuthoredDirective[]> {
    const agent = await this.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!agent) {
      return [];
    }
    return [...this.directives.values()]
      .filter((directive) => directive.agentId === agentId)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id));
  }

  async createDirective(agentId: string, workspaceId: string, input: AuthoredDirectiveInput): Promise<AuthoredDirective> {
    const agent = await this.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!agent) {
      throw new Error(`Agent ${agentId} not found`);
    }
    const normalized = authoredDirectiveInputSchema.parse(input);
    this.throwDirectiveNameConflict(agentId, normalized.name);
    const now = new Date();
    const directive: AuthoredDirective = {
      id: randomUUID(),
      agentId,
      ...normalized,
      createdAt: now,
      updatedAt: now,
    };
    this.directives.set(directive.id, directive);
    agent.updatedAt = new Date(Math.max(Date.now(), agent.updatedAt.getTime() + 1));
    agent.authoredDirectives = await this.listDirectives(agentId, workspaceId);
    return directive;
  }

  async updateDirective(
    agentId: string,
    workspaceId: string,
    directiveId: string,
    input: Partial<AuthoredDirectiveInput>,
  ): Promise<AuthoredDirective> {
    const existing = this.directives.get(directiveId);
    const agent = await this.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!existing || !agent || existing.agentId !== agentId) {
      throw new Error(`Directive ${directiveId} not found`);
    }
    const normalized = authoredDirectiveInputSchema.parse({
      name: input.name ?? existing.name,
      condition: input.condition ?? existing.condition,
      action: input.action ?? existing.action,
      priority: Object.prototype.hasOwnProperty.call(input, "priority") ? input.priority : existing.priority,
      requiredCapabilities: input.requiredCapabilities ?? existing.requiredCapabilities,
      dependsOn: input.dependsOn ?? existing.dependsOn,
      excludes: input.excludes ?? existing.excludes,
      routes: input.routes ?? existing.routes,
      surfaces: input.surfaces ?? existing.surfaces,
      tags: input.tags ?? existing.tags,
      description: input.description ?? existing.description,
      binding: Object.prototype.hasOwnProperty.call(input, "binding") ? input.binding : existing.binding,
      lifecycle: Object.prototype.hasOwnProperty.call(input, "lifecycle") ? input.lifecycle : existing.lifecycle,
      coverageCriteria: Object.prototype.hasOwnProperty.call(input, "coverageCriteria")
        ? input.coverageCriteria
        : existing.coverageCriteria,
      enabled: Object.prototype.hasOwnProperty.call(input, "enabled") ? input.enabled : existing.enabled,
      metadata: input.metadata ?? existing.metadata,
    });
    this.throwDirectiveNameConflict(agentId, normalized.name, directiveId);
    const updated: AuthoredDirective = {
      ...existing,
      ...normalized,
      updatedAt: new Date(),
    };
    this.directives.set(directiveId, updated);
    agent.updatedAt = new Date(Math.max(Date.now(), agent.updatedAt.getTime() + 1));
    agent.authoredDirectives = await this.listDirectives(agentId, workspaceId);
    return updated;
  }

  private throwDirectiveNameConflict(agentId: string, name: string, excludeDirectiveId?: string): void {
    const duplicate = [...this.directives.values()].some((directive) =>
      directive.agentId === agentId &&
      directive.name === name &&
      directive.id !== excludeDirectiveId
    );
    if (duplicate) {
      throw conflict(`A directive named "${name}" already exists for this agent.`);
    }
  }

  async deleteDirective(agentId: string, workspaceId: string, directiveId: string): Promise<boolean> {
    const agent = await this.findByIdAndWorkspaceId(agentId, workspaceId);
    const existing = this.directives.get(directiveId);
    if (!agent || !existing || existing.agentId !== agentId) {
      return false;
    }
    const deleted = this.directives.delete(directiveId);
    if (deleted) agent.updatedAt = new Date(Math.max(Date.now(), agent.updatedAt.getTime() + 1));
    agent.authoredDirectives = await this.listDirectives(agentId, workspaceId);
    return deleted;
  }

  async updateDraftGreeting(agentId: string, workspaceId: string, input: AgentGreetingSnapshot, options: AgentGreetingUpdateOptions = {}): Promise<AgentGreetingSnapshot> {
    const agent = await this.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!agent) {
      throw new Error(`Agent ${agentId} not found`);
    }
    const greeting = this.onDraftGreetingUpdated
      ? await this.onDraftGreetingUpdated(workspaceId, agentId, input, options)
      : input;
    this.draftGreetings.set(agentId, greeting);
    return greeting;
  }

  async update(agentId: string, workspaceId: string, input: AgentInput): Promise<AgentRecord> {
    const current = await this.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!current) {
      throw new Error(`Agent ${agentId} not found`);
    }
    const normalized = validateAgentInput({
      ...current,
      ...input,
      surfaceSettings: mergeAgentSurfaceSettings(current.surfaceSettings, input.surfaceSettings),
    }, { skillSettings: this.skillSettings });
    const updated: AgentRecord = {
      ...current,
      ...normalized,
      updatedAt: new Date(),
    };
    this.items.set(agentId, updated);
    return updated;
  }

  async applyProposalPatch(
    agentId: string,
    workspaceId: string,
    input: AgentInput,
    guard: AgentProposalCasGuard,
  ): Promise<AgentProposalCasOutcome> {
    if (guard.expectedDefaultAgentId !== undefined && this.defaultAgentIds.get(workspaceId) !== guard.expectedDefaultAgentId) {
      return { outcome: "changed", fields: ["target"] };
    }
    const previous = await this.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!previous) return { outcome: "targetDeleted" };
    const changed = "expectedFields" in guard
      ? changedAgentProposalFields(previous, guard.expectedFields)
      : previous.updatedAt.getTime() === guard.expectedUpdatedAt.getTime() ? [] : ["target"];
    if (changed.length) return { outcome: "changed", fields: changed };
    const lockedInput = guard.normalizeLocked?.(previous) ?? input;
    const agent = await this.update(agentId, workspaceId, lockedInput);
    return { outcome: "applied", previous, agent };
  }

  async setDefault(workspaceId: string, agentId: string): Promise<void> {
    const agent = await this.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!agent) {
      throw new Error(`Agent ${agentId} not found`);
    }
    this.defaultAgentIds.set(workspaceId, agentId);
  }

  async deleteByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<boolean> {
    const agent = await this.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!agent) {
      return false;
    }
    this.items.delete(agentId);
    if (this.defaultAgentIds.get(workspaceId) === agentId) {
      this.defaultAgentIds.delete(workspaceId);
    }
    return true;
  }

  async countByWorkspaceId(workspaceId: string): Promise<number> {
    let count = 0;
    for (const item of this.items.values()) {
      if (item.workspaceId === workspaceId) {
        count += 1;
      }
    }
    return count;
  }
}

const nextInMemoryRoutineUpdatedAt = (current: Date): Date =>
  new Date(Math.max(Date.now(), current.getTime() + 1));

export class InMemoryRoutineDefinitionRepository implements RoutineDefinitionRepositoryPort {
  readonly items = new Map<string, RoutineDefinition>();

  constructor(
    /** Real Postgres routine writes project the canonical routine graph into the owning
     * agent's `agent_drafts.snapshot` in the same transaction (see `projectDraftSnapshot` in
     * `src/db/repositories/routineDefinitionRepository.ts`), so a candidate/release check
     * downstream sees a routine the moment it is authored. This in-memory repository has no
     * shared transaction with an `AgentRevisionRepositoryPort`, so a caller that needs that
     * same guarantee wires the projection here instead, run after each write that can change
     * the agent's canonical routine set. */
    private readonly onDraftChanged?: (workspaceId: string, agentId: string) => Promise<void>,
  ) {}

  /** One row per lineage — its highest version — mirroring the SQL repository's read surface. */
  private canonical(agentId: string): RoutineDefinition[] {
    const byLineage = new Map<string, RoutineDefinition>();
    for (const definition of this.items.values()) {
      if (definition.agentId !== agentId) continue;
      const held = byLineage.get(definition.lineageId);
      if (!held || definition.version > held.version) byLineage.set(definition.lineageId, definition);
    }
    return [...byLineage.values()];
  }

  async listActiveByAgent(agentId: string): Promise<RoutineDefinition[]> {
    return this.canonical(agentId)
      .filter((definition) => definition.enabled)
      .sort((left, right) =>
        right.activation.priority - left.activation.priority ||
        left.createdAt.getTime() - right.createdAt.getTime() ||
        left.id.localeCompare(right.id)
      );
  }

  async listByAgent(agentId: string): Promise<RoutineDefinition[]> {
    return this.canonical(agentId).sort((left, right) =>
      left.name.localeCompare(right.name) ||
      left.createdAt.getTime() - right.createdAt.getTime() ||
      left.id.localeCompare(right.id)
    );
  }

  async listVersionsByAgent(agentId: string): Promise<RoutineDefinition[]> {
    return [...this.items.values()]
      .filter((definition) => definition.agentId === agentId)
      .sort((left, right) =>
        left.name.localeCompare(right.name) ||
        left.version - right.version ||
        left.createdAt.getTime() - right.createdAt.getTime() ||
        left.id.localeCompare(right.id)
      );
  }

  async findById(agentId: string, id: string): Promise<RoutineDefinition | null> {
    const addressed = this.items.get(id);
    if (!addressed || addressed.agentId !== agentId) return null;
    return this.canonical(agentId).find((definition) => definition.lineageId === addressed.lineageId) ?? null;
  }

  /** Resume-only: the exact stored row, not its lineage's canonical one. */
  async findPinnedById(agentId: string, id: string): Promise<RoutineDefinition | null> {
    const item = this.items.get(id);
    return item && item.agentId === agentId ? item : null;
  }

  async createDraft(agentId: string, input: RoutineDefinitionDraftInput): Promise<RoutineDefinition> {
    const draft = routineDefinitionDraftInputSchema.parse(input);
    const now = new Date();
    const id = randomUUID();
    const definition: RoutineDefinition = {
      id,
      agentId,
      lineageId: id,
      version: 1,
      ...draft,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(definition.id, definition);
    return definition;
  }

  async updateDraft(
    agentId: string,
    id: string,
    input: RoutineDefinitionDraftInput,
    options: RoutineDefinitionWriteGuard = {},
  ): Promise<RoutineDefinition> {
    const existing = await this.findById(agentId, id);
    if (
      !existing ||
      (options.expectedUpdatedAt !== undefined && existing.updatedAt.getTime() !== options.expectedUpdatedAt.getTime())
    ) {
      // Mirrors the SQL repository's zero-row guard for a save racing another edit.
      throw new Error(`routine_definition_update_conflict:${id}`);
    }
    const draft = routineDefinitionDraftInputSchema.parse(input);
    const updated: RoutineDefinition = {
      ...existing,
      ...draft,
      updatedAt: nextInMemoryRoutineUpdatedAt(existing.updatedAt),
    };
    this.items.set(existing.id, updated);
    return updated;
  }

  /**
   * Mirrors the SQL repository: a lineage that could ever have served (more than one row, or a
   * currently enabled row, or a row touched since it was created) is disabled rather than
   * removed, so `findPinnedById` keeps resolving for it. Only a single untouched, disabled row —
   * one that never could have activated — is actually removed.
   */
  async deleteDraft(agentId: string, id: string, options: RoutineDefinitionWriteGuard = {}) {
    const existing = await this.findById(agentId, id);
    if (!existing) {
      return { outcome: "not_found" as const };
    }
    if (options.expectedUpdatedAt && existing.updatedAt.getTime() !== options.expectedUpdatedAt.getTime()) {
      return { outcome: "conflict" as const };
    }
    const lineageRows = [...this.items.values()].filter(
      (definition) => definition.agentId === agentId && definition.lineageId === existing.lineageId,
    );
    const neverServed = lineageRows.length === 1 &&
      !existing.enabled &&
      existing.createdAt.getTime() === existing.updatedAt.getTime();
    if (!neverServed) {
      this.items.set(existing.id, { ...existing, enabled: false, updatedAt: nextInMemoryRoutineUpdatedAt(existing.updatedAt) });
      return { outcome: "deleted" as const };
    }
    for (const definition of lineageRows) {
      this.items.delete(definition.id);
    }
    return { outcome: "deleted" as const };
  }

  // In-memory tests do not model SQL transactions; these preserve the authoring
  // service port while the Postgres repository owns the atomic draft projection. The optional
  // `onDraftChanged` hook (see the constructor) is this repository's own best-effort stand-in
  // for that projection, for a caller that needs one.
  async createDraftWithAgentDraft(workspaceId: string, agentId: string, input: RoutineDefinitionDraftInput): Promise<RoutineDefinition> {
    const definition = await this.createDraft(agentId, input);
    await this.onDraftChanged?.(workspaceId, agentId);
    return definition;
  }
  async updateDraftWithAgentDraft(workspaceId: string, agentId: string, id: string, input: RoutineDefinitionDraftInput, options?: RoutineDefinitionWriteGuard): Promise<RoutineDefinitionDraftUpdate> {
    const existing = await this.findById(agentId, id);
    const guardMatches = options?.expectedUpdatedAt === undefined || existing?.updatedAt.getTime() === options.expectedUpdatedAt.getTime();
    if (existing && guardMatches && routineMatchesDraft(existing, input)) return { routine: existing, changed: false };
    const definition = await this.updateDraft(agentId, id, input, options);
    await this.onDraftChanged?.(workspaceId, agentId);
    return { routine: definition, changed: true };
  }
  async setEnabledWithAgentDraft(workspaceId: string, agentId: string, id: string, enabled: boolean): Promise<RoutineDefinition | null> {
    const existing = await this.findById(agentId, id);
    if (!existing) return null;
    const updated: RoutineDefinition = { ...existing, enabled, updatedAt: nextInMemoryRoutineUpdatedAt(existing.updatedAt) };
    this.items.set(existing.id, updated);
    await this.onDraftChanged?.(workspaceId, agentId);
    return updated;
  }
  async deleteDraftWithAgentDraft(workspaceId: string, agentId: string, id: string, options?: RoutineDefinitionWriteGuard) {
    const result = await this.deleteDraft(agentId, id, options);
    if (result.outcome === "deleted") await this.onDraftChanged?.(workspaceId, agentId);
    return result;
  }

  async listRoutineExportUses(
    _workspaceId: string,
    destinationId: string,
  ): Promise<RoutineExportUse[]> {
    return [...this.items.values()]
      .filter((definition) =>
        definition.completionExport?.enabled &&
        definition.completionExport.destinationRef === destinationId
      )
      .map((definition) => ({
        agentId: definition.agentId,
        agentName: definition.agentId,
        routineName: definition.name,
        inDraft: true,
        inPublishedRelease: false,
      }))
      .sort((left, right) => left.routineName.localeCompare(right.routineName));
  }
}

export class InMemoryBootstrapGreetingCacheRepository implements BootstrapGreetingCacheRepositoryPort {
  readonly items = new Map<string, BootstrapGreetingCacheRecord>();

  async findByWorkspaceAgentAndFingerprint(
    workspaceId: string,
    agentId: string,
    fingerprint: string,
  ): Promise<BootstrapGreetingCacheRecord | null> {
    return this.items.get(`${workspaceId}:${agentId}:${fingerprint}`) ?? null;
  }

  async findById(workspaceId: string, id: string): Promise<BootstrapGreetingCacheRecord | null> {
    return [...this.items.values()].find((item) => item.workspaceId === workspaceId && item.id === id) ?? null;
  }

  async save(input: {
    workspaceId: string;
    agentId: string;
    fingerprint: string;
    localeUsed: string | null;
    greetingText: string;
    suggestions?: Record<string, unknown>[] | null;
  }): Promise<BootstrapGreetingCacheRecord> {
    const key = `${input.workspaceId}:${input.agentId}:${input.fingerprint}`;
    const existing = this.items.get(key);
    const record: BootstrapGreetingCacheRecord = {
      id: existing?.id ?? randomUUID(),
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      fingerprint: input.fingerprint,
      localeUsed: input.localeUsed,
      greetingText: input.greetingText,
      suggestions: input.suggestions ?? null,
      createdAt: existing?.createdAt ?? new Date(),
      updatedAt: new Date(),
    };
    this.items.set(key, record);
    return record;
  }
}

/** What an admitted attempt reports back, for tests that stub the limiter instead of running it. */
export const admittedAbuseControlDecision = (
  overrides: Partial<AbuseControlDecision> = {},
): AbuseControlDecision => ({
  limit: 100,
  remaining: 99,
  resetAtMs: Date.now() + 60_000,
  resetAfterSeconds: 60,
  ...overrides,
});

export class InMemoryAbuseControlRepository implements AbuseControlRepositoryPort {
  private readonly items = new Map<string, AbuseControlEntry>();

  async find(scope: string, subjectKey: string): Promise<AbuseControlEntry | null> {
    return this.items.get(`${scope}:${subjectKey}`) ?? null;
  }

  async save(input: {
    scope: string;
    subjectKey: string;
    attemptCount: number;
    windowStartedAt: Date;
    blockedUntil: Date | null;
  }): Promise<AbuseControlEntry> {
    const existing = this.items.get(`${input.scope}:${input.subjectKey}`);
    return this.store({ ...input, previousAttemptCount: existing?.previousAttemptCount ?? 0 });
  }

  /**
   * Mirrors the sliding window `consumeAbuseControlEntry` runs in Postgres: the expiring window's
   * count is carried while it still overlaps, and admission weighs it against the running window.
   * Windows sit end to end, so the expired one weighs by the share of it still inside the last window.
   */
  async consume(input: AbuseControlConsumptionInput): Promise<AbuseControlConsumption> {
    const existing = await this.find(input.scope, input.subjectKey);
    const elapsedMs = existing ? input.now.getTime() - existing.windowStartedAt.getTime() : 0;
    const activeBlock = Boolean(existing?.blockedUntil && existing.blockedUntil > input.now);
    const activeWindow = Boolean(existing && elapsedMs < input.windowMs);
    const held = activeBlock || activeWindow;
    const carried = !held && existing !== null && elapsedMs < 2 * input.windowMs;
    const attemptCount = activeBlock ? existing!.attemptCount : activeWindow ? existing!.attemptCount + 1 : 1;
    const previousAttemptCount = held
      ? existing?.previousAttemptCount ?? 0
      : carried
        ? existing.attemptCount
        : 0;
    const windowStartedAt = held
      ? existing!.windowStartedAt
      : carried
        ? new Date(existing.windowStartedAt.getTime() + input.windowMs)
        : input.now;
    const overlap = Math.max(0, 1 - (input.now.getTime() - windowStartedAt.getTime()) / input.windowMs);
    const weightedAttemptCount = previousAttemptCount * overlap + attemptCount;
    const blockedUntil = activeBlock
      ? existing!.blockedUntil
      : weightedAttemptCount > input.limit
        ? new Date(input.now.getTime() + input.blockMs)
        : null;
    const entry = this.store({
      scope: input.scope,
      subjectKey: input.subjectKey,
      attemptCount,
      previousAttemptCount,
      windowStartedAt,
      blockedUntil,
    });
    return {
      entry,
      evaluatedAt: input.now,
      blocked: Boolean(blockedUntil && blockedUntil > input.now),
      weightedAttemptCount,
    };
  }

  private store(input: {
    scope: string;
    subjectKey: string;
    attemptCount: number;
    previousAttemptCount: number;
    windowStartedAt: Date;
    blockedUntil: Date | null;
  }): AbuseControlEntry {
    const key = `${input.scope}:${input.subjectKey}`;
    const existing = this.items.get(key);
    const record: AbuseControlEntry = {
      ...input,
      createdAt: existing?.createdAt ?? new Date(),
      updatedAt: new Date(),
    };
    this.items.set(key, record);
    return record;
  }

  async consumeBatch(inputs: readonly AbuseControlConsumptionInput[]): Promise<AbuseControlBatchConsumption> {
    const original = new Map(this.items);
    const entries: AbuseControlConsumption[] = [];
    for (const input of inputs) {
      const consumed = await this.consume(input);
      if (consumed.blocked) {
        this.items.clear();
        for (const [key, entry] of original) this.items.set(key, entry);
        return { entries: [], rejected: consumed };
      }
      entries.push(consumed);
    }
    return { entries, rejected: null };
  }

  /** Mirrors the Postgres sweep: an entry goes once its block has ended and its retention has run out. */
  async deleteExpired(now: Date): Promise<void> {
    for (const [key, entry] of this.items.entries()) {
      const blockEnded = !entry.blockedUntil || entry.blockedUntil <= now;
      if (blockEnded && now.getTime() - entry.windowStartedAt.getTime() >= ABUSE_CONTROL_ENTRY_RETENTION_MS) {
        this.items.delete(key);
      }
    }
  }
}

export class InMemoryWorkspaceProviderCredentialsRepository
  implements WorkspaceProviderCredentialsRepositoryPort
{
  readonly items = new Map<string, WorkspaceProviderCredentialRecord>();

  async findByWorkspaceAndProvider(
    workspaceId: string,
    provider: WorkspaceCredentialProvider,
  ): Promise<WorkspaceProviderCredentialRecord | null> {
    return this.items.get(`${workspaceId}:${provider}`) ?? null;
  }

  async listByWorkspace(workspaceId: string): Promise<WorkspaceProviderCredentialSummary[]> {
    return [...this.items.values()]
      .filter((record) => record.workspaceId === workspaceId)
      .map((record) => ({
        workspaceId: record.workspaceId,
        provider: record.provider,
        residency: record.residency,
        updatedAt: record.updatedAt,
      }))
      .sort((a, b) => a.provider.localeCompare(b.provider));
  }

  async upsert(input: {
    workspaceId: string;
    provider: WorkspaceCredentialProvider;
    ciphertext: string;
    residency?: OpenAIDataResidency;
  }): Promise<WorkspaceProviderCredentialRecord> {
    const key = `${input.workspaceId}:${input.provider}`;
    const existing = this.items.get(key);
    const record: WorkspaceProviderCredentialRecord = {
      workspaceId: input.workspaceId,
      provider: input.provider,
      ciphertext: input.ciphertext,
      residency: input.residency ?? existing?.residency ?? "global",
      createdAt: existing?.createdAt ?? new Date(),
      updatedAt: new Date(),
    };
    this.items.set(key, record);
    return record;
  }

  async updateResidency(
    workspaceId: string,
    provider: WorkspaceCredentialProvider,
    residency: OpenAIDataResidency,
  ): Promise<WorkspaceProviderCredentialRecord | null> {
    const key = `${workspaceId}:${provider}`;
    const existing = this.items.get(key);
    if (!existing) {
      return null;
    }
    const record: WorkspaceProviderCredentialRecord = { ...existing, residency, updatedAt: new Date() };
    this.items.set(key, record);
    return record;
  }

  async remove(workspaceId: string, provider: WorkspaceCredentialProvider): Promise<boolean> {
    return this.items.delete(`${workspaceId}:${provider}`);
  }
}

export class InMemoryWebhookDestinationRepository implements WebhookDestinationRepositoryPort {
  readonly items = new Map<string, WebhookDestinationRecord>();

  async create(input: {
    workspaceId: string;
    name: string;
    url: string;
    secretCiphertext: string;
  }): Promise<WebhookDestinationRecord> {
    const duplicate = [...this.items.values()].some((item) =>
      item.workspaceId === input.workspaceId && item.name.toLowerCase() === input.name.toLowerCase()
    );
    if (duplicate) {
      const error = new Error("duplicate key value violates unique constraint");
      (error as Error & { code: string }).code = "23505";
      throw error;
    }
    const now = new Date();
    const record: WebhookDestinationRecord = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      name: input.name,
      url: input.url,
      secretCiphertext: input.secretCiphertext,
      lastDeliveryStatus: null,
      lastDeliveryAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(record.id, record);
    return record;
  }

  async listByWorkspace(workspaceId: string): Promise<WebhookDestinationRecord[]> {
    return [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId)
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  async findByIdAndWorkspace(id: string, workspaceId: string): Promise<WebhookDestinationRecord | null> {
    const item = this.items.get(id);
    return item && item.workspaceId === workspaceId ? item : null;
  }

  async update(
    id: string,
    workspaceId: string,
    input: { name: string; url: string },
  ): Promise<WebhookDestinationRecord | null> {
    const item = await this.findByIdAndWorkspace(id, workspaceId);
    if (!item) {
      return null;
    }
    const duplicate = [...this.items.values()].some((candidate) =>
      candidate.id !== id &&
      candidate.workspaceId === workspaceId &&
      candidate.name.toLowerCase() === input.name.toLowerCase()
    );
    if (duplicate) {
      const error = new Error("duplicate key value violates unique constraint");
      (error as Error & { code: string }).code = "23505";
      throw error;
    }
    const updated = { ...item, ...input, updatedAt: new Date() };
    this.items.set(id, updated);
    return updated;
  }

  async updateSecret(
    id: string,
    workspaceId: string,
    input: { secretCiphertext: string },
  ): Promise<WebhookDestinationRecord | null> {
    const item = await this.findByIdAndWorkspace(id, workspaceId);
    if (!item) {
      return null;
    }
    const updated = { ...item, ...input, updatedAt: new Date() };
    this.items.set(id, updated);
    return updated;
  }

  async recordDeliveryOutcome(id: string, workspaceId: string, status: string): Promise<void> {
    const item = await this.findByIdAndWorkspace(id, workspaceId);
    if (!item) {
      return;
    }
    this.items.set(id, {
      ...item,
      lastDeliveryStatus: status,
      lastDeliveryAt: new Date(),
      updatedAt: new Date(),
    });
  }

  async delete(id: string, workspaceId: string): Promise<boolean> {
    const item = await this.findByIdAndWorkspace(id, workspaceId);
    return item ? this.items.delete(id) : false;
  }
}

export class InMemoryRetrievalSettingsRepository
  implements WorkspaceLlmCapabilityPreferencesRepositoryPort
{
  private readonly rows = new Set<string>();
  readonly capabilityRows = new Map<string, Map<WorkspaceLlmCapability, WorkspaceLlmCapabilityPreference>>();

  async ensureRow(workspaceId: string): Promise<void> {
    this.rows.add(workspaceId);
  }

  async findByWorkspace(workspaceId: string): Promise<WorkspaceLlmCapabilityPreference[]> {
    const row = this.capabilityRows.get(workspaceId);
    return row ? [...row.values()] : [];
  }

  async setPreference(
    workspaceId: string,
    capability: WorkspaceLlmCapability,
    value: WorkspaceLlmCapabilityPreferenceInput | null,
  ): Promise<void> {
    if (!this.rows.has(workspaceId)) {
      throw new Error(`retrieval_settings row missing for workspace ${workspaceId}`);
    }
    const row = this.capabilityRows.get(workspaceId) ?? new Map();
    if (value === null) {
      row.delete(capability);
    } else {
      row.set(capability, {
        workspaceId,
        capability,
        provider: value.provider,
        model: value.model,
        updatedAt: new Date(),
      });
    }
    this.capabilityRows.set(workspaceId, row);
  }

}

export class InMemoryIngestionSettingsRepository implements IngestionSettingsRepositoryPort {
  private readonly items = new Map<string, IngestionSettingsRecord>();
  private readonly revisions = new Map<string, bigint>();

  async findByWorkspaceId(workspaceId: string): Promise<IngestionSettingsRecord | null> {
    return this.items.get(workspaceId) ?? null;
  }

  async findVersionedByWorkspaceId(workspaceId: string): Promise<{
    settings: IngestionSettingsRecord;
    revision: string;
  } | null> {
    const settings = this.items.get(workspaceId);
    if (!settings) {
      return null;
    }
    return {
      settings,
      revision: String(this.revisions.get(workspaceId) ?? 1n),
    };
  }

  async upsert(workspaceId: string, input: ValidatedIngestionSettingsInput): Promise<IngestionSettingsRecord> {
    const existing = this.items.get(workspaceId);
    const record: IngestionSettingsRecord = {
      workspaceId,
      chunkingStrategy: input.chunkingStrategy,
      embeddingModel: input.embeddingModel,
      pendingEmbeddingModel: input.pendingEmbeddingModel,
      documentEnrichmentEnabled: input.documentEnrichmentEnabled ?? false,
      pdfPageReadingEnabled: input.pdfPageReadingEnabled ?? true,
      manualDocumentEnrichmentOverride: input.manualDocumentEnrichmentOverride ?? "inherit",
      fixedWindowChunkSize: input.fixedWindowChunkSize,
      fixedWindowChunkOverlap: input.fixedWindowChunkOverlap,
      structuredMinChunkSize: input.structuredMinChunkSize,
      structuredMaxChunkSize: input.structuredMaxChunkSize,
      createdAt: existing?.createdAt ?? new Date(),
      updatedAt: new Date(),
    };
    this.items.set(workspaceId, record);
    this.revisions.set(
      workspaceId,
      (this.revisions.get(workspaceId) ?? 0n) + 1n,
    );
    return record;
  }

  async applyProposalPatch(input: {
    readonly workspaceId: string;
    readonly patch: Partial<ValidatedIngestionSettingsInput>;
    readonly validateMerged: (current: IngestionSettingsRecord) => ValidatedIngestionSettingsInput;
  } & (
    | { readonly expected: Partial<ValidatedIngestionSettingsInput> }
    | { readonly expectedUpdatedAt: Date }
  )): Promise<import("../../src/modules/settings/contracts/services.js").FieldScopedCasOutcome> {
    const current = this.items.get(input.workspaceId);
    if (!current) return { outcome: "targetDeleted" };
    const changed = "expected" in input
      ? Object.entries(input.expected)
        .filter(([field, value]) => JSON.stringify((current as unknown as Record<string, unknown>)[field]) !== JSON.stringify(value))
        .map(([field]) => field)
      : current.updatedAt.getTime() === input.expectedUpdatedAt.getTime() ? [] : ["target"];
    if (changed.length) return { outcome: "changed", fields: changed };
    await this.upsert(input.workspaceId, input.validateMerged(current));
    return { outcome: "applied" };
  }

  async clearPendingEmbeddingModel(
    workspaceId: string,
    expectedPendingEmbeddingModel: NonNullable<
      IngestionSettingsRecord["pendingEmbeddingModel"]
    >,
    expectedRevision: string,
  ): Promise<IngestionSettingsRecord | null> {
    const existing = this.items.get(workspaceId);
    const revision = this.revisions.get(workspaceId) ?? 1n;
    if (
      !existing
      || existing.pendingEmbeddingModel !== expectedPendingEmbeddingModel
      || String(revision) !== expectedRevision
    ) {
      return null;
    }
    const record = {
      ...existing,
      pendingEmbeddingModel: null,
      updatedAt: new Date(),
    };
    this.items.set(workspaceId, record);
    this.revisions.set(workspaceId, revision + 1n);
    return record;
  }

  async promotePendingEmbeddingModelIfReady(workspaceId: string): Promise<IngestionSettingsRecord | null> {
    const existing = this.items.get(workspaceId);
    if (!existing?.pendingEmbeddingModel) {
      return existing ?? null;
    }
    const record = {
      ...existing,
      embeddingModel: existing.pendingEmbeddingModel,
      pendingEmbeddingModel: null,
      updatedAt: new Date(),
    };
    this.items.set(workspaceId, record);
    this.revisions.set(
      workspaceId,
      (this.revisions.get(workspaceId) ?? 0n) + 1n,
    );
    return record;
  }
}

export class InMemoryConnectorDatabase {
  readonly configs = new Map<string, InMemoryConnectorConfigRecord>();
  readonly syncStates = new Map<string, InMemoryConnectorSyncStateRecord>();
  readonly evalSnapshots = new Map<string, Record<string, unknown>>();
  readonly evalRuns = new Map<string, Record<string, unknown>>();

  async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
    const sql = text.replace(/\s+/g, " ").trim();

    if (sql.startsWith("INSERT INTO eval_snapshots")) {
      const [
        id,
        workspaceId,
        sourceConversationId,
        sourceMessageId,
        fidelity,
        messages,
        originalInstructionBlock,
        originalModelId,
        originalRetrievalSettings,
        originalRetrievalResult,
        originalAgent,
        originalAgentConfig,
        sourceAgentId,
        capturedBy,
      ] = params;
      const row = {
        id,
        workspace_id: workspaceId,
        source_conversation_id: sourceConversationId,
        source_message_id: sourceMessageId,
        fidelity,
        messages: typeof messages === "string" ? JSON.parse(messages) : messages,
        original_instruction_block:
          typeof originalInstructionBlock === "string" ? JSON.parse(originalInstructionBlock) : originalInstructionBlock,
        original_model_id: originalModelId,
        original_retrieval_settings:
          typeof originalRetrievalSettings === "string" ? JSON.parse(originalRetrievalSettings) : originalRetrievalSettings,
        original_retrieval_result:
          typeof originalRetrievalResult === "string" ? JSON.parse(originalRetrievalResult) : originalRetrievalResult,
        original_agent: typeof originalAgent === "string" ? JSON.parse(originalAgent) : originalAgent,
        original_agent_config:
          typeof originalAgentConfig === "string" ? JSON.parse(originalAgentConfig) : originalAgentConfig,
        source_agent_id: sourceAgentId,
        captured_at: new Date(),
        captured_by: capturedBy,
      };
      this.evalSnapshots.set(id as string, row);
      return [row as T];
    }

    if (sql.startsWith("SELECT id, workspace_id, source_conversation_id, source_message_id, fidelity, messages") && sql.includes("FROM eval_snapshots")) {
      const [workspaceId, id] = params as [string, string];
      const row = this.evalSnapshots.get(id);
      return row?.workspace_id === workspaceId ? [row as T] : [];
    }

    if (sql.startsWith("INSERT INTO eval_runs")) {
      const [
        id,
        workspaceId,
        snapshotId,
        caseId,
        mode,
        overrides,
        resolvedConfig,
        observedOutput,
        assertionVerdicts,
        status,
        outcomeReason,
        completedAt,
      ] = params;
      const row = {
        id,
        workspace_id: workspaceId,
        snapshot_id: snapshotId,
        case_id: caseId,
        mode,
        overrides: typeof overrides === "string" ? JSON.parse(overrides) : overrides,
        resolved_config: typeof resolvedConfig === "string" ? JSON.parse(resolvedConfig) : resolvedConfig,
        observed_output: typeof observedOutput === "string" ? JSON.parse(observedOutput) : observedOutput,
        assertion_verdicts: typeof assertionVerdicts === "string" ? JSON.parse(assertionVerdicts) : assertionVerdicts,
        status,
        outcome_reason: outcomeReason,
        started_at: new Date(),
        completed_at: completedAt,
      };
      this.evalRuns.set(id as string, row);
      return [row as T];
    }

    if (sql.startsWith("SELECT connector_id, enabled, error_status FROM connector_configs WHERE workspace_id = $1")) {
      const [workspaceId] = params as [string];
      return [...this.configs.values()]
        .filter((config) => config.workspaceId === workspaceId)
        .map((config) => ({
          connector_id: config.connectorId,
          enabled: config.enabled,
          error_status: config.errorStatus,
        }) as T);
    }

    if (sql.startsWith("SELECT enabled, config_data, error_status FROM connector_configs WHERE workspace_id = $1 AND connector_id = $2")) {
      const [workspaceId, connectorId] = params as [string, string];
      const config = this.configs.get(this.key(workspaceId, connectorId));
      return config
        ? [
            {
              enabled: config.enabled,
              config_data: config.configData,
              error_status: config.errorStatus,
            } as T,
          ]
        : [];
    }

    if (sql.startsWith("SELECT enabled, config_data FROM connector_configs WHERE workspace_id = $1 AND connector_id = $2")) {
      const [workspaceId, connectorId] = params as [string, string];
      const config = this.configs.get(this.key(workspaceId, connectorId));
      return config
        ? [
            {
              enabled: config.enabled,
              config_data: config.configData,
            } as T,
          ]
        : [];
    }

    if (sql.startsWith("SELECT config_data FROM connector_configs WHERE workspace_id = $1 AND connector_id = $2")) {
      const [workspaceId, connectorId] = params as [string, string];
      const config = this.configs.get(this.key(workspaceId, connectorId));
      return config ? [{ config_data: config.configData } as T] : [];
    }

    if (sql.startsWith("SELECT backfill_completed_at::text AS backfill_completed_at")) {
      const connectorFirst = sql.includes("WHERE connector_id = $1 AND workspace_id = $2");
      const [workspaceId, connectorId] = connectorFirst
        ? [params[1] as string, params[0] as string]
        : [params[0] as string, params[1] as string];
      const state = this.syncStates.get(this.key(workspaceId, connectorId));
      return state
        ? [
            {
              backfill_completed_at: state.backfillCompletedAt?.toISOString() ?? null,
              sync_requested_at: state.syncRequestedAt?.toISOString() ?? null,
              sync_started_at: state.syncStartedAt?.toISOString() ?? null,
              last_run_at: state.lastRunAt?.toISOString() ?? null,
              last_modified_at: state.lastModifiedAt?.toISOString() ?? null,
              last_ingested_count: state.lastIngestedCount,
              last_error: state.lastError,
            } as T,
          ]
        : [];
    }

    if (sql.startsWith("SELECT workspace_id FROM connector_configs")) {
      const [connectorId, workspaceId, fieldKey, fieldValue] = params as [string, string, string, string];
      return [...this.configs.values()]
        .filter(
          (config) =>
            config.connectorId === connectorId &&
            config.enabled &&
            config.workspaceId !== workspaceId &&
            config.configData[fieldKey] === fieldValue,
        )
        .map((config) => ({ workspace_id: config.workspaceId }) as T);
    }

    if (sql.startsWith("INSERT INTO connector_configs")) {
      const [workspaceId, connectorId, rawConfig, errorStatus] = params as [string, string, string, string | null];
      const key = this.key(workspaceId, connectorId);
      const existing = this.configs.get(key);
      const insertsEnabledColumn = /^INSERT INTO connector_configs \([^)]*\benabled\b/.test(sql);
      const configData =
        typeof rawConfig === "string" ? (JSON.parse(rawConfig) as Record<string, string>) : (rawConfig as Record<string, string>);
      this.configs.set(key, {
        id: existing?.id ?? randomUUID(),
        workspaceId,
        connectorId,
        enabled: insertsEnabledColumn ? true : existing?.enabled ?? false,
        configData,
        errorStatus: errorStatus ?? null,
        createdAt: existing?.createdAt ?? new Date(),
        updatedAt: new Date(),
      });
      return [];
    }

    if (sql.startsWith("INSERT INTO connector_sync_state")) {
      const connectorFirst = sql.includes("(connector_id, workspace_id");
      const [workspaceId, connectorId] = connectorFirst
        ? [params[1] as string, params[0] as string]
        : [params[0] as string, params[1] as string];
      const existing = this.syncStates.get(this.key(workspaceId, connectorId));
      const setsLastIngestedCount = sql.includes("last_ingested_count");
      const ingestedCount = setsLastIngestedCount
        ? (params[3] as number | null)
        : existing?.lastIngestedCount ?? null;
      if (sql.includes("RETURNING workspace_id")) {
        if (existing?.syncRequestedAt || existing?.syncStartedAt) {
          return [];
        }
        this.syncStates.set(this.key(workspaceId, connectorId), {
          workspaceId,
          connectorId,
          backfillCompletedAt: existing?.backfillCompletedAt ?? null,
          syncRequestedAt: new Date(),
          syncStartedAt: existing?.syncStartedAt ?? null,
          syncLockToken: existing?.syncLockToken ?? null,
          lastRunAt: existing?.lastRunAt ?? null,
          lastModifiedAt: existing?.lastModifiedAt ?? null,
          lastIngestedCount: existing?.lastIngestedCount ?? null,
          lastError: existing?.lastError ?? null,
        });
        return [{ workspace_id: workspaceId } as T];
      }
      if (sql.includes("RETURNING sync_lock_token")) {
        if (existing?.syncStartedAt && !existing.syncRequestedAt) {
          return [];
        }
        const lockToken = params[2] as string;
        this.syncStates.set(this.key(workspaceId, connectorId), {
          workspaceId,
          connectorId,
          backfillCompletedAt: existing?.backfillCompletedAt ?? null,
          syncRequestedAt: null,
          syncStartedAt: new Date(),
          syncLockToken: lockToken,
          lastRunAt: new Date(),
          lastModifiedAt: existing?.lastModifiedAt ?? null,
          lastIngestedCount: existing?.lastIngestedCount ?? null,
          lastError: existing?.lastError ?? null,
        });
        return [{ sync_lock_token: lockToken } as T];
      }
      const lockToken = params[4] as string | undefined;
      if (sql.includes("WHERE connector_sync_state.sync_lock_token = $5") && existing?.syncLockToken !== lockToken) {
        return [];
      }
      this.syncStates.set(this.key(workspaceId, connectorId), {
        workspaceId,
        connectorId,
        backfillCompletedAt: sql.includes("backfill_completed_at")
          ? new Date()
          : existing?.backfillCompletedAt ?? null,
        syncRequestedAt: sql.includes("sync_requested_at") && !sql.includes("sync_requested_at = NULL")
          ? new Date()
          : sql.includes("sync_requested_at = NULL")
            ? null
            : existing?.syncRequestedAt ?? null,
        syncStartedAt: sql.includes("sync_started_at") && !sql.includes("sync_started_at = NULL")
          ? new Date()
          : sql.includes("sync_started_at = NULL")
            ? null
            : existing?.syncStartedAt ?? null,
        syncLockToken: sql.includes("sync_lock_token") && !sql.includes("sync_lock_token = NULL")
          ? lockToken ?? existing?.syncLockToken ?? null
          : null,
        lastRunAt: sql.includes("last_run_at")
          ? new Date()
          : existing?.lastRunAt ?? null,
        lastModifiedAt: sql.includes("last_modified_at")
          ? new Date()
          : existing?.lastModifiedAt ?? null,
        lastIngestedCount: ingestedCount,
        lastError: existing?.lastError ?? null,
      });
      return [];
    }

    if (/^UPDATE connector_sync_state\s+SET sync_started_at = NULL/.test(sql)) {
      const [connectorId, workspaceId, lockToken] = params as [string, string, string];
      const state = this.syncStates.get(this.key(workspaceId, connectorId));
      if (state && state.syncLockToken === lockToken) {
        state.syncStartedAt = null;
        state.syncLockToken = null;
      }
      return [];
    }

    if (/^UPDATE connector_sync_state\s+SET sync_started_at = NOW\(\)/.test(sql)) {
      const [connectorId, workspaceId, lockToken] = params as [string, string, string];
      const state = this.syncStates.get(this.key(workspaceId, connectorId));
      if (state && state.syncLockToken === lockToken) {
        state.syncStartedAt = new Date();
      }
      return [];
    }

    if (sql.startsWith("UPDATE connector_configs SET enabled = true")) {
      const [workspaceId, connectorId] = params as [string, string];
      const config = this.configs.get(this.key(workspaceId, connectorId));
      if (config) {
        config.enabled = true;
        config.errorStatus = null;
        config.updatedAt = new Date();
      }
      return [];
    }

    if (sql.startsWith("UPDATE connector_configs SET enabled = false")) {
      const [workspaceId, connectorId] = params as [string, string];
      const config = this.configs.get(this.key(workspaceId, connectorId));
      if (config) {
        config.enabled = false;
        config.updatedAt = new Date();
      }
      return [];
    }

    if (sql.startsWith("UPDATE connector_configs SET error_status = $3")) {
      const [workspaceId, connectorId, errorStatus] = params as [string, string, string | null];
      const config = this.configs.get(this.key(workspaceId, connectorId));
      if (config) {
        config.errorStatus = errorStatus;
        config.updatedAt = new Date();
      }
      return [];
    }

    if (/^UPDATE connector_configs\s+SET error_status = NULL/.test(sql)) {
      const [workspaceId, connectorId, errorStatus] = params as [string, string, string];
      const config = this.configs.get(this.key(workspaceId, connectorId));
      if (config?.errorStatus === errorStatus) {
        config.errorStatus = null;
        config.updatedAt = new Date();
      }
      return [];
    }

    return [];
  }

  private key(workspaceId: string, connectorId: string): string {
    return `${workspaceId}:${connectorId}`;
  }
}

export class InMemoryDocumentSourceRepository implements DocumentSourceRepositoryPort {
  readonly items = new Map<string, DocumentSourceRecord>();
  private documentRepository?: InMemoryDocumentRepository;

  setDocumentRepository(documentRepository: InMemoryDocumentRepository): void {
    this.documentRepository = documentRepository;
  }

  async findByIdAndWorkspaceId(sourceId: string, workspaceId: string): Promise<DocumentSourceRecord | null> {
    const source = this.items.get(sourceId);
    return source && source.workspaceId === workspaceId ? source : null;
  }

  async findExistingIdsByWorkspaceId(workspaceId: string, sourceIds: string[]): Promise<string[]> {
    const allowedIds = new Set(sourceIds);
    return [...this.items.values()]
      .filter((source) => source.workspaceId === workspaceId && allowedIds.has(source.id))
      .map((source) => source.id);
  }

  async listByWorkspaceIdWithDocumentCounts(workspaceId: string): Promise<Array<DocumentSourceRecord & { documentCount: number }>> {
    return [...this.items.values()]
      .filter((source) => source.workspaceId === workspaceId)
      .map((source) => ({
        ...source,
        documentCount: this.documentRepository
          ? [...this.documentRepository.items.values()].filter((document) =>
              document.workspaceId === workspaceId && document.sourceId === source.id,
            ).length
          : 0,
      }))
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id));
  }

  async countDocumentsBySource(sourceId: string, workspaceId: string): Promise<number> {
    if (!this.documentRepository) {
      return 0;
    }

    return [...this.documentRepository.items.values()]
      .filter((document) => document.workspaceId === workspaceId && document.sourceId === sourceId)
      .length;
  }

  async countDocumentsWithoutSource(workspaceId: string): Promise<number> {
    if (!this.documentRepository) {
      return 0;
    }

    return [...this.documentRepository.items.values()]
      .filter((document) => document.workspaceId === workspaceId && document.sourceId === null)
      .length;
  }

  async listByKindAndExternalIdPrefix(input: {
    workspaceId: string;
    kind: DocumentOriginKind;
    externalIdPrefix: string;
  }): Promise<DocumentSourceRecord[]> {
    return [...this.items.values()]
      .filter(
        (source) =>
          source.workspaceId === input.workspaceId &&
          source.kind === input.kind &&
          (source.externalId?.startsWith(input.externalIdPrefix) ?? false),
      )
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id));
  }

  async findByExternalId(input: { workspaceId: string; kind: DocumentOriginKind; externalId: string }): Promise<DocumentSourceRecord | null> {
    return [...this.items.values()].find(
      (item) => item.workspaceId === input.workspaceId && item.kind === input.kind && item.externalId === input.externalId,
    ) ?? null;
  }

  async upsertByExternalId(input: {
    workspaceId: string;
    kind: DocumentOriginKind;
    name: string;
    externalId: string;
    config?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
  }): Promise<DocumentSourceRecord> {
    const existing = [...this.items.values()].find(
      (item) =>
        item.workspaceId === input.workspaceId &&
        item.kind === input.kind &&
        item.externalId === input.externalId,
    );
    if (existing) {
      const updated: DocumentSourceRecord = {
        ...existing,
        name: input.name,
        config: {
          ...existing.config,
          ...(input.config ?? {}),
        },
        metadata: {
          ...existing.metadata,
          ...(input.metadata ?? {}),
        },
        updatedAt: new Date(),
      };
      this.items.set(updated.id, updated);
      return updated;
    }

    const source: DocumentSourceRecord = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      kind: input.kind,
      name: input.name,
      externalId: input.externalId,
      config: input.config ?? {},
      metadata: input.metadata ?? {},
      lastSyncStatus: null,
      lastSyncedAt: null,
      recrawlCadence: "off",
      nextRecrawlAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.items.set(source.id, source);
    return source;
  }

  async updateSyncState(input: {
    workspaceId: string;
    sourceId: string;
    status: string;
    syncedAt?: Date | null;
  }): Promise<void> {
    const source = await this.findByIdAndWorkspaceId(input.sourceId, input.workspaceId);
    if (!source) {
      return;
    }
    this.items.set(source.id, {
      ...source,
      lastSyncStatus: input.status,
      lastSyncedAt: input.syncedAt ?? source.lastSyncedAt,
      updatedAt: new Date(),
    });
  }

  async updateConfigByIdAndWorkspaceId(input: {
    sourceId: string;
    workspaceId: string;
    config: Record<string, unknown>;
  }): Promise<DocumentSourceRecord> {
    const source = await this.findByIdAndWorkspaceId(input.sourceId, input.workspaceId);
    if (!source) {
      throw new Error(`Document source ${input.sourceId} not found in workspace ${input.workspaceId}`);
    }
    const updated: DocumentSourceRecord = {
      ...source,
      config: input.config,
      updatedAt: new Date(),
    };
    this.items.set(updated.id, updated);
    return updated;
  }

  async deleteByIdAndWorkspaceId(sourceId: string, workspaceId: string): Promise<boolean> {
    const source = await this.findByIdAndWorkspaceId(sourceId, workspaceId);
    if (!source) {
      return false;
    }
    this.items.delete(sourceId);
    return true;
  }
}

export class InMemoryDocumentRepository implements DocumentRepositoryPort {
  readonly items = new Map<string, DocumentRecord>();
  private heldPages?: Pick<InMemoryWebsiteMissingPageStore, "pendingPageIds" | "forgetDocument" | "isKept">;

  constructor(private jobRepository?: InMemoryDocumentProcessingJobRepository) {}

  setJobRepository(jobRepository: InMemoryDocumentProcessingJobRepository): void {
    this.jobRepository = jobRepository;
  }

  /** The held-pages table `deleteHeldSourcePages` reads, as Postgres joins it. */
  setHeldPages(heldPages: Pick<InMemoryWebsiteMissingPageStore, "pendingPageIds" | "forgetDocument" | "isKept">): void {
    this.heldPages = heldPages;
  }

  async countReprocessCandidates(input: { workspaceId: string; sourceId?: string | null; documentIds?: readonly string[] }) {
    const documents = [...this.items.values()].filter((document) => document.workspaceId === input.workspaceId)
      .filter((document) => input.documentIds ? input.documentIds.includes(document.id) : input.sourceId === undefined || document.sourceId === input.sourceId);
    return {
      eligible: documents.filter((document) => document.status !== "queued" && document.status !== "processing").length,
      skipped: documents.filter((document) => document.status === "queued" || document.status === "processing").length,
    };
  }

  async hasReadyDocuments(workspaceId: string) {
    return [...this.items.values()].some((item) => item.workspaceId === workspaceId && item.status === "ready");
  }

  async summarizeWorkspace(workspaceId: string) {
    const documents = [...this.items.values()].filter((item) => item.workspaceId === workspaceId);
    const sampleDocuments = documents.filter((item) => item.metadata.sampleDocument === true);

    return {
      documentCount: documents.length,
      readyDocumentCount: documents.filter((item) => item.status === "ready").length,
      pendingDocumentCount: documents.filter((item) => item.status === "queued" || item.status === "processing").length,
      failedDocumentCount: documents.filter((item) => item.status === "failed").length,
      sampleDocumentCount: sampleDocuments.length,
      sampleDocumentSlugs: sampleDocuments
        .map((item) => item.metadata.sampleSlug)
        .filter((value): value is string => typeof value === "string"),
    };
  }

  async createAndQueue(input: DocumentCreateInput, options?: DocumentProcessingJobOptions | null): Promise<DocumentRecord> {
    const record: DocumentRecord = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      title: input.title,
      sourceContent: input.sourceContent,
      markdownContent: input.markdownContent,
      metadata: input.metadata ?? {},
      sourceId: input.sourceId ?? null,
      source: input.source ?? null,
      externalDocumentId: input.externalDocumentId ?? null,
      sourceKind: input.sourceKind ?? "inline_text",
      sourceFilename: input.sourceFilename ?? null,
      sourceMimeType: input.sourceMimeType ?? null,
      sourceStorageBucket: input.sourceStorageBucket ?? null,
      sourceStorageObject: input.sourceStorageObject ?? null,
      sourceStorageGeneration: input.sourceStorageGeneration ?? null,
      sourceSizeBytes: input.sourceSizeBytes ?? null,
      contentSizeBytes: input.contentSizeBytes ?? null,
      contentHash: input.contentHash ?? null,
      retrievalEnabled: true,
      retrievalExpiresAt: null,
      status: "queued",
      revision: 1,
      failureReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    if (record.externalDocumentId) {
      const existing = [...this.items.values()].find(
        (item) =>
          item.workspaceId === record.workspaceId &&
          item.externalDocumentId === record.externalDocumentId &&
          (record.sourceId
            ? item.sourceId === record.sourceId
            : !item.sourceId),
      );

      if (existing) {
        if (existing.sourceKind !== record.sourceKind) {
          throw conflict("Imported documents cannot be updated through the inline document API");
        }

        const updated: DocumentRecord = {
          ...existing,
          title: record.title,
          sourceContent: record.sourceContent,
          markdownContent: record.markdownContent,
          metadata: record.metadata,
          enrichment: null,
          sourceId: record.sourceId,
          source: record.source,
          status: "queued",
          revision: existing.revision + 1,
          failureReason: null,
          updatedAt: new Date(),
        };

        await this.jobRepository?.enqueue({
          documentId: updated.id,
          workspaceId: updated.workspaceId,
          documentRevision: updated.revision,
          options,
        });
        this.items.set(updated.id, updated);
        return updated;
      }
    }

    await this.jobRepository?.enqueue({
      documentId: record.id,
      workspaceId: record.workspaceId,
      documentRevision: record.revision,
      options,
    });
    this.items.set(record.id, record);
    return record;
  }

  async create(input: DocumentCreateInput & { status: string }): Promise<DocumentRecord> {
    const record: DocumentRecord = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      title: input.title,
      sourceContent: input.sourceContent,
      markdownContent: input.markdownContent,
      metadata: input.metadata ?? {},
      sourceId: input.sourceId ?? null,
      source: input.source ?? null,
      externalDocumentId: input.externalDocumentId ?? null,
      sourceKind: input.sourceKind ?? "inline_text",
      sourceFilename: input.sourceFilename ?? null,
      sourceMimeType: input.sourceMimeType ?? null,
      sourceStorageBucket: input.sourceStorageBucket ?? null,
      sourceStorageObject: input.sourceStorageObject ?? null,
      sourceStorageGeneration: input.sourceStorageGeneration ?? null,
      sourceSizeBytes: input.sourceSizeBytes ?? null,
      contentSizeBytes: input.contentSizeBytes ?? null,
      contentHash: input.contentHash ?? null,
      retrievalEnabled: true,
      retrievalExpiresAt: null,
      status: input.status,
      revision: 1,
      failureReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async listMetadataFieldSuggestions(workspaceId: string): Promise<MetadataFieldSuggestion[]> {
    const fields = new Map<string, MetadataValueType>();

    for (const document of this.items.values()) {
      if (document.workspaceId !== workspaceId) {
        continue;
      }

      for (const entry of collectMetadataPaths(document.metadata ?? {})) {
        const existing = fields.get(entry.path);
        fields.set(entry.path, existing && existing !== entry.inferredType ? "string" : entry.inferredType);
      }
    }

    return [...fields.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([field, inferredType]) => ({ field, inferredType }));
  }

  async listByWorkspaceId(workspaceId: string): Promise<DocumentRecord[]> {
    return [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async listSummariesByIdsAndWorkspaceId(workspaceId: string, documentIds: string[]): Promise<DocumentSummaryRecord[]> {
    const allowedIds = new Set(documentIds);

    return [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId && allowedIds.has(item.id))
      .map((item) => ({
        id: item.id,
        workspaceId: item.workspaceId,
        title: item.title,
        status: item.status,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        retrievalEnabled: item.retrievalEnabled,
        retrievalExpiresAt: item.retrievalExpiresAt,
        metadata: item.metadata,
        enrichment: item.enrichment ?? null,
        sourceId: item.sourceId ?? null,
        source: item.source ?? null,
        externalDocumentId: item.externalDocumentId ?? null,
        sourceKind: item.sourceKind,
        sourceFilename: item.sourceFilename,
        sourceMimeType: item.sourceMimeType,
        sourceStorageBucket: item.sourceStorageBucket,
        sourceStorageObject: item.sourceStorageObject,
        sourceStorageGeneration: item.sourceStorageGeneration,
        sourceSizeBytes: item.sourceSizeBytes,
        contentSizeBytes: item.contentSizeBytes ?? null,
        contentSize: item.contentSizeBytes ?? item.sourceSizeBytes ?? null,
      }));
  }

  async listSummariesByStatus(
    workspaceId: string,
    statuses: ReadonlyArray<string>,
    input: { limit: number },
  ): Promise<DocumentSummaryRecord[]> {
    const matching = [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId && statuses.includes(item.status))
      .sort((a, b) => (b.updatedAt.getTime() - a.updatedAt.getTime()) || b.id.localeCompare(a.id))
      .slice(0, input.limit);
    const summaries = new Map(
      (await this.listSummariesByIdsAndWorkspaceId(workspaceId, matching.map((item) => item.id)))
        .map((summary) => [summary.id, summary]),
    );

    return matching.flatMap((item) => summaries.get(item.id) ?? []);
  }

  async listSummaryPageByWorkspaceId(
    workspaceId: string,
    input: { limit: number; offset?: number; cursor?: string },
  ): Promise<{ documents: DocumentSummaryRecord[]; total: number; nextCursor: string | null; hasMore: boolean }> {
    const documents = [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId)
      .sort((a, b) => {
        const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
        return timeDiff !== 0 ? timeDiff : b.id.localeCompare(a.id);
      });

    const cursor = input.cursor ? decodeCursorWithKeys(input.cursor, ["createdAt", "id"]) : null;
    const startIndex = cursor
      ? documents.findIndex(
          (item) => item.createdAt.toISOString() === cursor.keys.createdAt && item.id === cursor.keys.id,
        ) + 1
      : (input.offset ?? 0);
    const slice = documents.slice(Math.max(0, startIndex), Math.max(0, startIndex) + input.limit);
    const hasMore = Math.max(0, startIndex) + input.limit < documents.length;
    const lastDocument = slice.at(-1);

    return {
      documents: slice,
      total: documents.length,
      nextCursor: hasMore && lastDocument
        ? encodeCursor({
            createdAt: lastDocument.createdAt.toISOString(),
            id: lastDocument.id,
          })
        : null,
      hasMore,
    };
  }

  async listInventoryPageByWorkspaceId(
    workspaceId: string,
    input: DocumentInventoryListInput,
  ): Promise<{ documents: DocumentSummaryRecord[]; total: number; nextCursor: string | null; hasMore: boolean }> {
    const externalDocumentIds = input.externalDocumentIds ? new Set(input.externalDocumentIds) : null;
    const expectedStatus = input.status === "indexed" ? "ready" : input.status;
    const documents = [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId)
      .filter((item) => input.sourceId === undefined || item.sourceId === input.sourceId)
      .filter((item) => expectedStatus === undefined || item.status === expectedStatus)
      .filter((item) => !externalDocumentIds || (typeof item.externalDocumentId === "string" && externalDocumentIds.has(item.externalDocumentId)))
      .filter((item) => input.titleContains === undefined || item.title.toLocaleLowerCase().includes(input.titleContains.toLocaleLowerCase()))
      .filter((item) => input.retrievalEnabled === undefined || item.retrievalEnabled === input.retrievalEnabled)
      .filter((item) => !input.metadata || Object.entries(input.metadata).every(([key, value]) => item.metadata[key] === value))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    const cursor = input.cursor ? decodeCursorWithKeys(input.cursor, ["createdAt", "id"]) : null;
    const startIndex = cursor
      ? documents.findIndex((item) => item.createdAt.toISOString() === cursor.keys.createdAt && item.id === cursor.keys.id) + 1
      : 0;
    const slice = documents.slice(Math.max(0, startIndex), Math.max(0, startIndex) + input.limit);
    const hasMore = Math.max(0, startIndex) + input.limit < documents.length;
    const lastDocument = slice.at(-1);
    return {
      documents: (await this.listSummariesByIdsAndWorkspaceId(workspaceId, slice.map((item) => item.id))),
      total: documents.length,
      nextCursor: hasMore && lastDocument
        ? encodeCursor({ createdAt: lastDocument.createdAt.toISOString(), id: lastDocument.id }, documents.length)
        : null,
      hasMore,
    };
  }

  async findByIdAndWorkspaceId(documentId: string, workspaceId: string): Promise<DocumentRecord | null> {
    const item = this.items.get(documentId);
    return item && item.workspaceId === workspaceId ? item : null;
  }

  async findByExternalDocumentId(
    workspaceId: string,
    externalDocumentId: string,
  ): Promise<DocumentRecord | null> {
    for (const item of this.items.values()) {
      if (item.workspaceId === workspaceId && item.externalDocumentId === externalDocumentId) {
        return item;
      }
    }
    return null;
  }

  async findBySourceAndExternalDocumentId(
    workspaceId: string,
    sourceId: string,
    externalDocumentId: string,
  ): Promise<DocumentRecord | null> {
    for (const item of this.items.values()) {
      if (
        item.workspaceId === workspaceId &&
        item.sourceId === sourceId &&
        item.externalDocumentId === externalDocumentId
      ) {
        return item;
      }
    }
    return null;
  }

  async setStatus(input: {
    documentId: string;
    workspaceId: string;
    status: string;
    failureReason?: string | null;
  }): Promise<DocumentRecord> {
    const existing = this.items.get(input.documentId);
    if (!existing || existing.workspaceId !== input.workspaceId) {
      throw new Error(`Document ${input.documentId} not found`);
    }

    const record: DocumentRecord = {
      ...existing,
      status: input.status,
      metadata: existing.metadata ?? {},
      failureReason: input.status === "failed" ? (input.failureReason ?? null) : null,
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async setStatusIfRevisionMatches(input: {
    documentId: string;
    workspaceId: string;
    revision: number;
    status: string;
    failureReason?: string | null;
  }): Promise<DocumentRecord | null> {
    const existing = this.items.get(input.documentId);
    if (!existing || existing.workspaceId !== input.workspaceId || existing.revision !== input.revision) {
      return null;
    }

    const record: DocumentRecord = {
      ...existing,
      status: input.status,
      metadata: existing.metadata ?? {},
      failureReason: input.status === "failed" ? (input.failureReason ?? null) : null,
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async update(input: DocumentUpdateInput): Promise<DocumentRecord> {
    const existing = this.items.get(input.documentId);
    if (!existing || existing.workspaceId !== input.workspaceId) {
      throw new Error(`Document ${input.documentId} not found`);
    }

    const record: DocumentRecord = {
      ...existing,
      title: input.title,
      sourceContent: input.sourceContent,
      markdownContent: input.markdownContent,
      metadata: input.metadata ?? existing.metadata ?? {},
      sourceId: input.sourceId ?? existing.sourceId ?? null,
      source: input.source ?? existing.source ?? null,
      externalDocumentId: input.externalDocumentId ?? existing.externalDocumentId ?? null,
      sourceKind: input.sourceKind ?? existing.sourceKind,
      sourceFilename: input.sourceFilename ?? existing.sourceFilename ?? null,
      sourceMimeType: input.sourceMimeType ?? existing.sourceMimeType ?? null,
      sourceStorageBucket: input.sourceStorageBucket ?? existing.sourceStorageBucket ?? null,
      sourceStorageObject: input.sourceStorageObject ?? existing.sourceStorageObject ?? null,
      sourceStorageGeneration: input.sourceStorageGeneration ?? existing.sourceStorageGeneration ?? null,
      sourceSizeBytes: input.sourceSizeBytes ?? existing.sourceSizeBytes ?? null,
      contentSizeBytes: input.contentSizeBytes ?? existing.contentSizeBytes ?? null,
      contentHash: input.contentHash ?? existing.contentHash ?? null,
      status: input.status,
      revision: existing.revision + 1,
      failureReason: null,
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async updateAndQueue(
    input: DocumentQueueUpdateInput,
    options?: DocumentProcessingJobOptions | null,
  ): Promise<DocumentRecord> {
    const existing = this.items.get(input.documentId);
    if (!existing || existing.workspaceId !== input.workspaceId) {
      throw notFound("Document not found");
    }

    if (input.externalDocumentId && input.externalDocumentId !== existing.externalDocumentId) {
      const claimedByOther = [...this.items.values()].find(
        (item) =>
          item.workspaceId === input.workspaceId &&
          item.id !== input.documentId &&
          item.externalDocumentId === input.externalDocumentId &&
          (input.sourceId ? item.sourceId === input.sourceId : !item.sourceId),
      );
      if (claimedByOther) {
        throw conflict("externalDocumentId is already used by another document in this workspace");
      }
    }

    const record: DocumentRecord = {
      ...existing,
      title: input.title,
      sourceContent: input.sourceContent,
      markdownContent: input.markdownContent,
      metadata: input.metadata ?? existing.metadata ?? {},
      ...(input.enrichment ? { enrichment: input.enrichment as unknown as DocumentRecord["enrichment"] } : {}),
      sourceId: input.sourceId ?? existing.sourceId ?? null,
      source: input.source ?? existing.source ?? null,
      externalDocumentId: input.externalDocumentId ?? existing.externalDocumentId ?? null,
      sourceKind: input.sourceKind ?? existing.sourceKind,
      sourceFilename: input.sourceFilename ?? existing.sourceFilename ?? null,
      sourceMimeType: input.sourceMimeType ?? existing.sourceMimeType ?? null,
      sourceStorageBucket: input.sourceStorageBucket ?? existing.sourceStorageBucket ?? null,
      sourceStorageObject: input.sourceStorageObject ?? existing.sourceStorageObject ?? null,
      sourceStorageGeneration: input.sourceStorageGeneration ?? existing.sourceStorageGeneration ?? null,
      sourceSizeBytes: input.sourceSizeBytes ?? existing.sourceSizeBytes ?? null,
      contentSizeBytes: input.contentSizeBytes ?? existing.contentSizeBytes ?? null,
      contentHash: input.contentHash ?? existing.contentHash ?? null,
      status: "queued",
      revision: existing.revision + 1,
      failureReason: null,
      updatedAt: new Date(),
    };

    await this.jobRepository?.enqueue({
      documentId: record.id,
      workspaceId: record.workspaceId,
      documentRevision: record.revision,
      options,
    });
    this.items.set(record.id, record);
    return record;
  }

  async updateRetrievalSettings(input: {
    documentId: string;
    workspaceId: string;
    metadata?: Record<string, unknown>;
    enrichment?: Record<string, unknown>;
    retrievalEnabled?: boolean;
    retrievalExpiresAt?: Date | null;
    expectedUpdatedAt?: Date;
  }): Promise<
    | { outcome: "updated"; document: DocumentRecord }
    | { outcome: "missing" }
    | { outcome: "conflict" }
  > {
    const existing = this.items.get(input.documentId);
    if (!existing || existing.workspaceId !== input.workspaceId) {
      return { outcome: "missing" };
    }
    if (
      input.expectedUpdatedAt !== undefined
      && existing.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()
    ) {
      return { outcome: "conflict" };
    }

    const replacesMetadata = input.metadata !== undefined;
    const record: DocumentRecord = {
      ...existing,
      ...(replacesMetadata
        ? {
            metadata: input.metadata!,
            status: "queued",
            revision: existing.revision + 1,
            failureReason: null,
          }
        : {}),
      ...(input.enrichment ? { enrichment: input.enrichment as unknown as DocumentRecord["enrichment"] } : {}),
      ...(input.retrievalEnabled !== undefined ? { retrievalEnabled: input.retrievalEnabled } : {}),
      ...(input.retrievalExpiresAt !== undefined ? { retrievalExpiresAt: input.retrievalExpiresAt } : {}),
      updatedAt: new Date(existing.updatedAt.getTime() + 1),
    };

    if (replacesMetadata) {
      await this.jobRepository?.enqueue({
        documentId: record.id,
        workspaceId: record.workspaceId,
        documentRevision: record.revision,
      });
    }
    this.items.set(record.id, record);
    return { outcome: "updated", document: record };
  }

  async requeue(documentId: string, workspaceId: string): Promise<DocumentRecord> {
    const existing = this.items.get(documentId);
    if (!existing || existing.workspaceId !== workspaceId) {
      throw new Error(`Document ${documentId} not found`);
    }

    const record: DocumentRecord = {
      ...existing,
      status: "queued",
      metadata: existing.metadata ?? {},
      revision: existing.revision + 1,
      failureReason: null,
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async requeueAndQueue(
    documentId: string,
    workspaceId: string,
    options?: DocumentProcessingJobOptions | null,
  ): Promise<DocumentRecord> {
    const existing = this.items.get(documentId);
    if (!existing || existing.workspaceId !== workspaceId) {
      throw notFound("Document not found");
    }

    const record: DocumentRecord = {
      ...existing,
      status: "queued",
      metadata: existing.metadata ?? {},
      revision: existing.revision + 1,
      failureReason: null,
      updatedAt: new Date(),
    };

    await this.jobRepository?.enqueue({
      documentId: record.id,
      workspaceId: record.workspaceId,
      documentRevision: record.revision,
      options,
    });
    this.items.set(record.id, record);
    return record;
  }

  async requeueEligibleAndQueue(
    documentId: string,
    workspaceId: string,
    options?: DocumentProcessingJobOptions | null,
  ): Promise<{ document: DocumentRecord; queued: boolean }> {
    const existing = this.items.get(documentId);
    if (!existing || existing.workspaceId !== workspaceId) {
      throw notFound("Document not found");
    }
    if (existing.status === "queued" || existing.status === "processing") {
      return { document: existing, queued: false };
    }

    const document = await this.requeueAndQueue(documentId, workspaceId, options);
    return { document, queued: true };
  }

  async updateDerivedContentForRevision(input: DocumentDerivedContentUpdateInput): Promise<DocumentRecord | null> {
    const existing = this.items.get(input.documentId);
    if (!existing || existing.workspaceId !== input.workspaceId || existing.revision !== input.revision) {
      return null;
    }

    const record: DocumentRecord = {
      ...existing,
      sourceContent: input.sourceContent,
      markdownContent: input.markdownContent,
      pageReading: input.pageReading,
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async updateMetadataForRevision(input: {
    documentId: string;
    workspaceId: string;
    revision: number;
    metadata: Record<string, unknown>;
    enrichment?: Record<string, unknown> | null;
  }): Promise<DocumentRecord | null> {
    const existing = this.items.get(input.documentId);
    if (!existing || existing.workspaceId !== input.workspaceId || existing.revision !== input.revision) {
      return null;
    }

    const record: DocumentRecord = {
      ...existing,
      metadata: input.metadata,
      ...(input.enrichment !== undefined
        ? { enrichment: input.enrichment as unknown as DocumentRecord["enrichment"] }
        : {}),
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async requeueAllEligibleAndQueue(workspaceId: string, options?: DocumentProcessingJobOptions | null): Promise<{
    queuedDocumentCount: number;
    skippedDocumentCount: number;
    queuedDocuments: Array<{ documentId: string; revision: number }>;
  }> {
    const documents = [...this.items.values()].filter((item) => item.workspaceId === workspaceId);
    let queuedDocumentCount = 0;
    let skippedDocumentCount = 0;
    const queuedDocuments: Array<{ documentId: string; revision: number }> = [];

    for (const document of documents) {
      if (document.status === "queued" || document.status === "processing") {
        skippedDocumentCount += 1;
        continue;
      }

      const record: DocumentRecord = {
        ...document,
        status: "queued",
        metadata: document.metadata ?? {},
        revision: document.revision + 1,
        failureReason: null,
        updatedAt: new Date(),
      };

      await this.jobRepository?.enqueue({
        documentId: record.id,
        workspaceId: record.workspaceId,
        documentRevision: record.revision,
        options,
      });
      this.items.set(record.id, record);
      queuedDocumentCount += 1;
      queuedDocuments.push({
        documentId: record.id,
        revision: record.revision,
      });
    }

    return {
      queuedDocumentCount,
      skippedDocumentCount,
      queuedDocuments,
    };
  }

  async requeueSourceEligibleAndQueue(input: {
    workspaceId: string;
    sourceId: string | null;
    options?: DocumentProcessingJobOptions | null;
  }): Promise<{
    queuedDocumentCount: number;
    skippedDocumentCount: number;
    queuedDocuments: Array<{ documentId: string; revision: number }>;
  }> {
    const documents = [...this.items.values()].filter(
      (item) => item.workspaceId === input.workspaceId && item.sourceId === input.sourceId,
    );
    let queuedDocumentCount = 0;
    let skippedDocumentCount = 0;
    const queuedDocuments: Array<{ documentId: string; revision: number }> = [];

    for (const document of documents) {
      if (document.status !== "ready" && document.status !== "failed") {
        skippedDocumentCount += 1;
        continue;
      }

      const record: DocumentRecord = {
        ...document,
        status: "queued",
        metadata: document.metadata ?? {},
        revision: document.revision + 1,
        failureReason: null,
        updatedAt: new Date(),
      };

      await this.jobRepository?.enqueue({
        documentId: record.id,
        workspaceId: record.workspaceId,
        documentRevision: record.revision,
        options: input.options,
      });
      this.items.set(record.id, record);
      queuedDocumentCount += 1;
      queuedDocuments.push({
        documentId: record.id,
        revision: record.revision,
      });
    }

    return {
      queuedDocumentCount,
      skippedDocumentCount,
      queuedDocuments,
    };
  }

  async deleteByIdAndWorkspaceId(
    documentId: string,
    workspaceId: string,
    options?: { expectedUpdatedAt?: Date },
  ): Promise<boolean> {
    const existing = this.items.get(documentId);
    if (!existing || existing.workspaceId !== workspaceId) {
      return false;
    }
    if (
      options?.expectedUpdatedAt !== undefined
      && existing.updatedAt.getTime() !== options.expectedUpdatedAt.getTime()
    ) {
      return false;
    }

    this.items.delete(documentId);
    return true;
  }

  async listSummaryPageBySourceId(
    workspaceId: string,
    sourceId: string | null,
    input: { limit: number; offset?: number; cursor?: string },
  ): Promise<{ documents: DocumentSummaryRecord[]; total: number; nextCursor: string | null; hasMore: boolean }> {
    const filtered = [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId && (sourceId === null ? !item.sourceId : item.sourceId === sourceId))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    const offset = input.offset ?? 0;
    const sliced = filtered.slice(offset, offset + input.limit + 1);
    const documents: DocumentSummaryRecord[] = sliced.slice(0, input.limit);
    return { documents, total: filtered.length, nextCursor: null, hasMore: sliced.length > input.limit };
  }

  async deleteBySourceIdAndWorkspaceId(sourceId: string, workspaceId: string): Promise<{
    count: number;
    storageRefs: Array<{ bucket: string; objectPath: string; generation: string | null }>;
  }> {
    let count = 0;
    const storageRefs: Array<{ bucket: string; objectPath: string; generation: string | null }> = [];
    for (const [id, doc] of this.items.entries()) {
      if (doc.sourceId === sourceId && doc.workspaceId === workspaceId) {
        if (doc.sourceKind === "uploaded_file" && doc.sourceStorageBucket && doc.sourceStorageObject) {
          storageRefs.push({
            bucket: doc.sourceStorageBucket,
            objectPath: doc.sourceStorageObject,
            generation: doc.sourceStorageGeneration ?? null,
          });
        }
        this.items.delete(id);
        count += 1;
      }
    }
    return { count, storageRefs };
  }

  async findActivePageState(input: {
    workspaceId: string;
    sourceId?: string | null;
    externalDocumentId: string;
  }): Promise<DocumentPageState | null> {
    const sourceId = input.sourceId ?? null;
    const match = [...this.items.values()].find((doc) =>
      doc.workspaceId === input.workspaceId &&
      doc.externalDocumentId === input.externalDocumentId &&
      doc.status !== "failed" &&
      (sourceId === null ? !doc.sourceId : doc.sourceId === sourceId),
    );
    if (!match) {
      return null;
    }
    return {
      documentId: match.id,
      revision: match.revision,
      contentSizeBytes: match.contentSizeBytes ?? null,
      contentHash: match.contentHash ?? null,
      title: match.title,
    };
  }

  /** Includes failed rows, unlike {@link findActivePageState}; mirrors DocumentRepository.findPageState. */
  async findPageState(input: {
    workspaceId: string;
    sourceId?: string | null;
    externalDocumentId: string;
  }): Promise<DocumentPageState | null> {
    const sourceId = input.sourceId ?? null;
    const match = [...this.items.values()].find((doc) =>
      doc.workspaceId === input.workspaceId &&
      doc.externalDocumentId === input.externalDocumentId &&
      (sourceId === null ? !doc.sourceId : doc.sourceId === sourceId),
    );
    if (!match) {
      return null;
    }
    return {
      documentId: match.id,
      revision: match.revision,
      contentSizeBytes: match.contentSizeBytes ?? null,
      contentHash: match.contentHash ?? null,
      title: match.title,
    };
  }

  async deleteMissingSourcePages(input: {
    workspaceId: string;
    sourceId: string;
    documentIds: readonly string[];
  }): Promise<{ deletedCount: number; deletedContentBytes: number }> {
    const listed = new Set(input.documentIds);
    let deletedCount = 0;
    let deletedContentBytes = 0;
    for (const [id, doc] of this.items.entries()) {
      if (
        doc.workspaceId === input.workspaceId &&
        doc.sourceId === input.sourceId &&
        listed.has(id) &&
        !this.heldPages?.isKept(id)
      ) {
        deletedContentBytes += doc.contentSizeBytes ?? 0;
        this.items.delete(id);
        deletedCount += 1;
      }
    }
    return { deletedCount, deletedContentBytes };
  }

  async deleteHeldSourcePages(input: {
    workspaceId: string;
    sourceId: string;
  }): Promise<{ deletedCount: number; deletedContentBytes: number }> {
    let deletedCount = 0;
    let deletedContentBytes = 0;
    for (const id of this.heldPages?.pendingPageIds(input) ?? []) {
      const doc = this.items.get(id);
      if (doc && doc.workspaceId === input.workspaceId && doc.sourceId === input.sourceId) {
        deletedContentBytes += doc.contentSizeBytes ?? 0;
        this.items.delete(id);
        this.heldPages?.forgetDocument(id);
        deletedCount += 1;
      }
    }
    return { deletedCount, deletedContentBytes };
  }
}

/** `setRecrawlSchedule` over the in-memory sources; the sweep's claim is exercised against Postgres. */
export class InMemoryWebsiteRecrawlRepository implements WebsiteRecrawlRepositoryPort {
  constructor(private readonly sources: InMemoryDocumentSourceRepository) {}

  async setRecrawlSchedule(input: {
    workspaceId: string;
    sourceId: string;
    recrawlCadence: RecrawlCadence;
    nextRecrawlAt: Date | null;
  }): Promise<DocumentSourceRecord | null> {
    const source = await this.sources.findByIdAndWorkspaceId(input.sourceId, input.workspaceId);
    if (!source || source.kind !== "website") return null;
    const updated = { ...source, recrawlCadence: input.recrawlCadence, nextRecrawlAt: input.nextRecrawlAt, updatedAt: new Date() };
    this.sources.items.set(updated.id, updated);
    return updated;
  }

  async claimDueRecrawls(): Promise<DueWebsiteRecrawl[]> {
    return [];
  }
}

/** Held and kept missing pages, keyed by document id. `hold` seeds pages a scheduled crawl held. */
export class InMemoryWebsiteMissingPageStore implements WebsiteMissingPageStore, WebsiteHeldPageStore {
  readonly pages = new Map<string, { workspaceId: string; sourceId: string; decision: "pending" | "kept" }>();

  hold(input: { workspaceId: string; sourceId: string; documentIds: readonly string[] }): void {
    for (const documentId of input.documentIds) {
      if (!this.pages.has(documentId)) this.pages.set(documentId, { workspaceId: input.workspaceId, sourceId: input.sourceId, decision: "pending" });
    }
  }

  async reviewMissingPages(): Promise<{ livePageCountBeforeCrawl: number; missingPages: [] }> {
    return { livePageCountBeforeCrawl: 0, missingPages: [] };
  }

  async holdMissingPages(input: { workspaceId: string; sourceId: string; documentIds: readonly string[] }): Promise<number> {
    const before = this.pages.size;
    this.hold(input);
    return this.pages.size - before;
  }

  pendingPageIds(input: { workspaceId: string; sourceId: string }): string[] {
    return [...this.pages.entries()]
      .filter(([, page]) => page.workspaceId === input.workspaceId && page.sourceId === input.sourceId && page.decision === "pending")
      .map(([documentId]) => documentId);
  }

  async keepHeldPages(input: { workspaceId: string; sourceId: string }): Promise<number> {
    const held = this.pendingPageIds(input);
    for (const documentId of held) this.pages.set(documentId, { ...this.pages.get(documentId)!, decision: "kept" });
    return held.length;
  }

  async countHeldPages(input: { workspaceId: string; sourceIds: readonly string[] }): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const page of this.pages.values()) {
      if (page.workspaceId === input.workspaceId && page.decision === "pending" && input.sourceIds.includes(page.sourceId)) {
        counts.set(page.sourceId, (counts.get(page.sourceId) ?? 0) + 1);
      }
    }
    return counts;
  }

  forgetDocument(documentId: string): void {
    this.pages.delete(documentId);
  }

  isKept(documentId: string): boolean {
    return this.pages.get(documentId)?.decision === "kept";
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isScalarMetadataValue = (value: unknown): boolean =>
  value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";

const collectMetadataPaths = (
  metadata: Record<string, unknown>,
  prefix = "",
): Array<{ path: string; inferredType: MetadataValueType }> => {
  const paths: Array<{ path: string; inferredType: MetadataValueType }> = [];

  for (const [key, value] of Object.entries(metadata)) {
    const nextPath = prefix ? `${prefix}.${key}` : key;

    if (isScalarMetadataValue(value)) {
      paths.push({
        path: nextPath,
        inferredType: inferMetadataValueType(value),
      });
      continue;
    }

    if (isPlainObject(value)) {
      paths.push(...collectMetadataPaths(value, nextPath));
    }
  }

  return paths;
};

export class InMemoryDocumentStorage implements DocumentStorageAdapter {
  /** An object with no `writtenAt` counts as written now, as the port treats an unknown write time. */
  readonly objects = new Map<string, { buffer: Buffer; generation: string; sizeBytes: number; writtenAt?: Date }>();
  deleteFailures = new Set<string>();

  async upload(input: DocumentStorageUploadInput) {
    const objectPath = documentStorageObjectPath(input);
    const generation = `${this.objects.size + 1}`;
    this.objects.set(objectPath, {
      buffer: Buffer.from(input.buffer),
      generation,
      sizeBytes: input.buffer.length,
      writtenAt: new Date(),
    });

    return {
      bucket: "test-document-imports",
      objectPath,
      generation,
      sizeBytes: input.buffer.length,
    };
  }

  locate(input: Pick<DocumentStorageUploadInput, "workspaceId" | "documentId" | "folder">): DocumentStorageReadInput {
    return { bucket: "test-document-imports", objectPath: documentStorageObjectPath(input), generation: null };
  }

  async read(input: DocumentStorageReadInput): Promise<Buffer> {
    const existing = this.objects.get(input.objectPath);
    if (!existing) {
      throw new Error(`Missing object ${input.objectPath}`);
    }

    return Buffer.from(existing.buffer);
  }

  async delete(input: DocumentStorageDeleteInput): Promise<void> {
    if (this.deleteFailures.has(input.objectPath)) {
      throw new Error(`Failed to delete ${input.objectPath}`);
    }

    this.objects.delete(input.objectPath);
  }

  /**
   * Places an object at any path, as an older layout or a stray write would have left it, written
   * long ago unless `writtenAt` says otherwise.
   */
  put(objectPath: string, options: { content?: string; writtenAt?: Date } = {}): void {
    const content = options.content ?? "stored";
    this.objects.set(objectPath, {
      buffer: Buffer.from(content),
      generation: `${this.objects.size + 1}`,
      sizeBytes: Buffer.byteLength(content),
      writtenAt: options.writtenAt ?? new Date(0),
    });
  }

  async summarizeWorkspaceObjects(input: { workspaceId: string }) {
    const prefix = workspaceStoragePrefix(input.workspaceId);
    const written = [...this.objects.entries()]
      .filter(([objectPath]) => objectPath.startsWith(prefix))
      .map(([, object]) => object.writtenAt?.getTime() ?? Date.now());
    return {
      objectCount: written.length,
      newestObjectAt: written.length === 0 ? null : new Date(Math.max(...written)),
    };
  }

  async listWorkspaceObjects(input: { workspaceId: string; limit: number }): Promise<DocumentStorageDeleteInput[]> {
    const prefix = workspaceStoragePrefix(input.workspaceId);
    return [...this.objects.keys()]
      .filter((objectPath) => objectPath.startsWith(prefix))
      .sort()
      .slice(0, input.limit)
      .map((objectPath) => ({ bucket: "test-document-imports", objectPath, generation: null }));
  }

  async listStoredWorkspaces(input: { cursor: string | null; limit: number }) {
    const workspaceIds = [...new Set([...this.objects.keys()]
      .filter((objectPath) => objectPath.startsWith(`${WORKSPACE_STORAGE_ROOT}/`))
      .map((objectPath) => objectPath.split("/")[1])
      .filter((workspaceId): workspaceId is string => Boolean(workspaceId)))]
      .sort()
      .filter((workspaceId) => input.cursor === null || workspaceId > input.cursor);
    const page = workspaceIds.slice(0, input.limit);
    return { workspaceIds: page, nextCursor: workspaceIds.length > page.length ? page.at(-1) ?? null : null };
  }
}

export class InMemoryChunkRepository implements ChunkRepositoryPort {
  readonly items = new Map<string, ChunkRecord[]>();
  readonly publications: Array<
    Parameters<ChunkRepositoryPort["publishForDocumentRevision"]>[0]
  > = [];

  constructor(private documentRepository?: InMemoryDocumentRepository) {}

  setDocumentRepository(documentRepository: InMemoryDocumentRepository): void {
    this.documentRepository = documentRepository;
  }

  async replaceForDocument(documentId: string, chunks: ChunkRecord[]): Promise<void> {
    this.items.set(documentId, chunks);
  }

  async publishForDocumentRevision(input: {
    documentId: string;
    workspaceId: string;
    revision: number;
    chunks: ChunkRecord[];
    embeddingSpace: Parameters<
      ChunkRepositoryPort["publishForDocumentRevision"]
    >[0]["embeddingSpace"];
    canonicalVersion: string;
  }): Promise<boolean> {
    if (this.documentRepository) {
      const document = this.documentRepository.items.get(input.documentId);
      if (!document || document.workspaceId !== input.workspaceId || document.revision !== input.revision) {
        return false;
      }

      this.documentRepository.items.set(input.documentId, {
        ...document,
        status: "ready",
        failureReason: null,
        updatedAt: new Date(),
      });
    }

    this.publications.push(input);
    this.items.set(input.documentId, input.chunks);
    return true;
  }

  async listForDocumentRevision(input: { documentId: string; workspaceId: string }) {
    const chunks = this.items.get(input.documentId) ?? [];
    return chunks
      .filter((chunk) => chunk.workspaceId === input.workspaceId)
      .slice()
      .sort((a, b) => a.chunkIndex - b.chunkIndex)
      .map((chunk) => ({
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        startOffset: chunk.startOffset,
        endOffset: chunk.endOffset,
        metadata: chunk.metadata ?? {},
      }));
  }

  async updateMetadataForDocumentRevision(input: {
    documentId: string;
    workspaceId: string;
    revision: number;
    patches: Array<{ chunkIndex: number; metadata: Record<string, unknown> }>;
  }): Promise<boolean> {
    const document = this.documentRepository?.items.get(input.documentId);
    if (!document || document.workspaceId !== input.workspaceId || document.revision !== input.revision) {
      return false;
    }

    const chunks = this.items.get(input.documentId) ?? [];
    const patchByIndex = new Map(input.patches.map((patch) => [patch.chunkIndex, patch.metadata]));
    this.items.set(
      input.documentId,
      chunks.map((chunk) =>
        patchByIndex.has(chunk.chunkIndex)
          ? { ...chunk, metadata: patchByIndex.get(chunk.chunkIndex)! }
          : chunk,
      ),
    );
    return true;
  }

  async listSummariesForDocument(input: { documentId: string; workspaceId: string }) {
    const chunks = this.items.get(input.documentId) ?? [];
    return chunks
      .filter((chunk) => chunk.workspaceId === input.workspaceId)
      .slice()
      .sort((a, b) => a.chunkIndex - b.chunkIndex)
      .map((chunk) => ({
        id: chunk.id,
        chunkIndex: chunk.chunkIndex,
        contentPreview: chunk.content.slice(0, 240),
        contentLength: chunk.content.length,
        startOffset: chunk.startOffset,
        endOffset: chunk.endOffset,
        dateFrom: typeof chunk.metadata?.dateFrom === "string" ? chunk.metadata.dateFrom : null,
        dateTo: typeof chunk.metadata?.dateTo === "string" ? chunk.metadata.dateTo : null,
      }));
  }

  async listPageForDocument(input: {
    documentId: string;
    workspaceId: string;
    startChunkIndex: number;
    limit: number;
  }) {
    if (this.documentRepository) {
      const document = this.documentRepository.items.get(input.documentId);
      if (!document || document.workspaceId !== input.workspaceId) {
        return null;
      }
    }
    const matchingChunks = (this.items.get(input.documentId) ?? [])
      .filter((chunk) => chunk.workspaceId === input.workspaceId)
      .slice()
      .sort((a, b) => a.chunkIndex - b.chunkIndex);
    const rows = matchingChunks
      .filter((chunk) => chunk.chunkIndex >= input.startChunkIndex)
      .slice(0, input.limit + 1);
    const page = rows.slice(0, input.limit);

    return {
      chunks: page.map((chunk) => ({
        id: chunk.id,
        documentId: chunk.documentId,
        workspaceId: chunk.workspaceId,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        searchText: chunk.searchText ?? null,
        startOffset: chunk.startOffset,
        endOffset: chunk.endOffset,
        metadata: chunk.metadata ?? {},
        dateFrom: typeof chunk.metadata?.dateFrom === "string" ? chunk.metadata.dateFrom : null,
        dateTo: typeof chunk.metadata?.dateTo === "string" ? chunk.metadata.dateTo : null,
        createdAt: chunk.createdAt,
        embeddingDimensions: chunk.embedding.length || null,
      })),
      totalChunks: matchingChunks.length,
      nextChunkIndex: rows.length > input.limit ? rows[input.limit].chunkIndex : null,
    };
  }

  async findByIdForDocument(input: { chunkId: string; documentId: string; workspaceId: string }) {
    const chunks = this.items.get(input.documentId) ?? [];
    const chunk = chunks.find(
      (entry) => entry.id === input.chunkId && entry.workspaceId === input.workspaceId,
    );
    if (!chunk) {
      return null;
    }
    return {
      id: chunk.id,
      documentId: chunk.documentId,
      workspaceId: chunk.workspaceId,
      chunkIndex: chunk.chunkIndex,
      content: chunk.content,
      searchText: chunk.searchText ?? null,
      startOffset: chunk.startOffset,
      endOffset: chunk.endOffset,
      metadata: chunk.metadata ?? {},
      createdAt: chunk.createdAt,
      embeddingDimensions: chunk.embedding.length,
    };
  }
}

const jobPriority = (kind: DocumentProcessingJobRecord["kind"]): number =>
  kind === "vectorize" ? 0 : kind === "embedding_profile" ? 1 : 2;

export class InMemoryDocumentProcessingJobRepository implements DocumentProcessingJobRepositoryPort {
  readonly items = new Map<string, DocumentProcessingJobRecord>();

  constructor(private documentRepository?: InMemoryDocumentRepository) {}

  setDocumentRepository(documentRepository: InMemoryDocumentRepository): void {
    this.documentRepository = documentRepository;
  }

  async enqueue(input: { documentId: string; workspaceId: string; documentRevision: number; kind?: DocumentProcessingJobRecord["kind"]; options?: DocumentProcessingJobRecord["options"] | null }): Promise<DocumentProcessingJobRecord> {
    const record: DocumentProcessingJobRecord = {
      id: randomUUID(),
      documentId: input.documentId,
      workspaceId: input.workspaceId,
      documentRevision: input.documentRevision,
      kind: input.kind ?? "vectorize",
      status: "queued",
      attemptCount: 0,
      lastError: null,
      availableAt: new Date(),
      claimedAt: null,
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      options: input.options ?? null,
    };
    this.items.set(record.id, record);
    return record;
  }

  async ensureFollowUpJob(input: {
    kind: "enrich" | "images";
    documentId: string;
    workspaceId: string;
    documentRevision: number;
    options?: DocumentProcessingJobRecord["options"] | null;
    requeueFinished?: boolean;
  }): Promise<DocumentProcessingJobRecord> {
    const existing = [...this.items.values()].find(
      (item) =>
        item.documentId === input.documentId &&
        item.documentRevision === input.documentRevision &&
        item.kind === input.kind,
    );
    if (existing) {
      if (input.requeueFinished && ["completed", "failed", "skipped"].includes(existing.status)) {
        Object.assign(existing, { status: "queued", attemptCount: 0, lastError: null, availableAt: new Date(), claimedAt: null, completedAt: null });
      }
      return existing;
    }
    return this.enqueue({ ...input, kind: input.kind });
  }

  async findById(jobId: string): Promise<DocumentProcessingJobRecord | null> {
    return this.items.get(jobId) ?? null;
  }

  async findByDocumentRevision(input: {
    documentId: string;
    workspaceId: string;
    documentRevision: number;
  }): Promise<DocumentProcessingJobRecord | null> {
    return [...this.items.values()]
      .filter((item) =>
        item.documentId === input.documentId
        && item.workspaceId === input.workspaceId
        && item.documentRevision === input.documentRevision
        && item.kind === "vectorize")
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())[0] ?? null;
  }

  async claimNext(now: Date = new Date()): Promise<DocumentProcessingJobRecord | null> {
    const next = [...this.items.values()]
      .filter((item) => item.status === "queued" && item.availableAt <= now)
      .sort((left, right) =>
        jobPriority(left.kind) - jobPriority(right.kind) ||
        left.createdAt.getTime() - right.createdAt.getTime())[0];

    if (!next) {
      return null;
    }

    const claimed: DocumentProcessingJobRecord = {
      ...next,
      status: "processing",
      attemptCount: next.attemptCount + 1,
      claimedAt: now,
      updatedAt: now,
    };
    this.items.set(claimed.id, claimed);
    return claimed;
  }

  async claimById(jobId: string, now: Date = new Date()): Promise<DocumentProcessingJobRecord | null> {
    const existing = this.items.get(jobId);
    if (!existing || existing.status !== "queued" || existing.availableAt > now) {
      return null;
    }

    const claimed: DocumentProcessingJobRecord = {
      ...existing,
      status: "processing",
      attemptCount: existing.attemptCount + 1,
      claimedAt: now,
      updatedAt: now,
    };
    this.items.set(claimed.id, claimed);
    return claimed;
  }

  async backfillMissingQueuedJobs(limit = 100): Promise<number> {
    const queuedDocuments = [...(this.documentRepository?.items.values() ?? [])]
      .filter((document) => document.status === "queued")
      .filter((document) =>
        ![...this.items.values()].some(
          (job) =>
            job.documentId === document.id &&
            job.documentRevision === document.revision &&
            job.kind === "vectorize",
        ),
      )
      .sort((left, right) => left.updatedAt.getTime() - right.updatedAt.getTime())
      .slice(0, limit);

    for (const document of queuedDocuments) {
      await this.enqueue({
        documentId: document.id,
        workspaceId: document.workspaceId,
        documentRevision: document.revision,
      });
    }

    return queuedDocuments.length;
  }

  async ensureEmbeddingProfileJobsForTransition(): Promise<number> {
    return 0;
  }

  async cancelEmbeddingProfileJobsForTransition(): Promise<number> {
    return 0;
  }

  async reconcileEmbeddingProfileJobsForWorkspace(): ReturnType<
    DocumentProcessingJobRepositoryPort["reconcileEmbeddingProfileJobsForWorkspace"]
  > {
    return { enqueuedJobs: [], skipped: 0 };
  }

  // Reports the canonical projection backlog, which this in-memory fake does not
  // model; the operator backfill that consumes it is covered by an integration test
  // against Postgres.
  async listWorkspaceCanonicalEmbeddingGaps(): Promise<
    Array<{
      workspaceId: string;
      missingChunks: number;
      hasEmbeddingProfile: boolean;
      failedJobs: number;
    }>
  > {
    return [];
  }

  // Coverage is a count over chunks and canonical rows, neither of which this fake
  // holds; the real query is covered by an integration test against Postgres. Tests
  // that need a non-empty reading set one here.
  readonly canonicalEmbeddingCoverage = new Map<
    string,
    Omit<WorkspaceCanonicalEmbeddingCoverage, "workspaceId">
  >();

  async getWorkspaceCanonicalEmbeddingCoverage(
    workspaceId: string,
  ): Promise<WorkspaceCanonicalEmbeddingCoverage> {
    const stored = this.canonicalEmbeddingCoverage.get(workspaceId);
    return {
      workspaceId,
      eligibleChunks: stored?.eligibleChunks ?? 0,
      coveredChunks: stored?.coveredChunks ?? 0,
      missingChunks: stored?.missingChunks ?? 0,
      hasEmbeddingProfile: stored?.hasEmbeddingProfile ?? false,
      queuedJobs: stored?.queuedJobs ?? 0,
      failedJobs: stored?.failedJobs ?? 0,
    };
  }

  async listQueuedEmbeddingProfileJobsForWorkspace(input: {
    workspaceId: string;
    embeddingSpaceId?: string;
    generation?: string;
    limit?: number;
  }): Promise<DocumentProcessingJobRecord[]> {
    return [...this.items.values()]
      .filter((item) =>
        item.workspaceId === input.workspaceId
        && item.kind === "embedding_profile"
        && item.status === "queued"
        && (!input.embeddingSpaceId || item.embeddingSpaceId === input.embeddingSpaceId)
        && (!input.generation || item.workspaceProfileGeneration === input.generation))
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
      .slice(0, input.limit);
  }

  async listProcessingJobs(): Promise<DocumentProcessingJobRecord[]> {
    return [...this.items.values()]
      .filter((item) => item.status === "processing")
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
  }

  async getQueueSnapshot(now: Date = new Date()): Promise<DocumentProcessingQueueSnapshot> {
    const queuedJobs = [...this.items.values()]
      .filter((item) => item.status === "queued" && item.availableAt <= now)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
    const processingJobs = [...this.items.values()].filter((item) => item.status === "processing");

    return {
      queuedJobCount: queuedJobs.length,
      processingJobCount: processingJobs.length,
      oldestQueuedJobCreatedAt: queuedJobs[0]?.createdAt ?? null,
    };
  }

  /** The job still processing under this claim, as the real repository's fence reads it. */
  private claimed(claim: { id: string; attemptCount: number }): DocumentProcessingJobRecord | undefined {
    const existing = this.items.get(claim.id);
    return existing && existing.status === "processing" && existing.attemptCount === claim.attemptCount ? existing : undefined;
  }

  async markCompleted(claim: { id: string; attemptCount: number }): Promise<boolean> {
    const jobId = claim.id;
    if (!this.claimed(claim)) {
      return false;
    }
    this.update(jobId, {
      status: "completed",
      completedAt: new Date(),
    });
    return true;
  }

  async requeueToContinue(claim: { id: string; attemptCount: number }): Promise<boolean> {
    const existing = this.claimed(claim);
    if (!existing) {
      return false;
    }
    this.update(claim.id, { status: "queued", attemptCount: existing.attemptCount - 1, availableAt: new Date(), claimedAt: null });
    return true;
  }

  async retryLater(claim: { id: string; attemptCount: number }, availableAt: Date, reason: string): Promise<boolean> {
    if (!this.claimed(claim)) {
      return false;
    }
    this.update(claim.id, { status: "queued", lastError: reason, availableAt, claimedAt: null });
    return true;
  }

  async markSkipped(claim: { id: string; attemptCount: number }, reason: string): Promise<void> {
    const jobId = claim.id;
    if (!this.claimed(claim)) {
      return;
    }
    this.update(jobId, {
      status: "skipped",
      lastError: reason,
      completedAt: new Date(),
    });
  }

  async markFailed(claim: { id: string; attemptCount: number }, errorMessage: string): Promise<boolean> {
    const jobId = claim.id;
    if (!this.claimed(claim)) {
      return false;
    }
    this.update(jobId, {
      status: "failed",
      lastError: errorMessage,
      completedAt: new Date(),
    });
    return true;
  }

  async markFailedIfDocumentMatches(input: {
    claim: { id: string; attemptCount: number };
    documentId: string;
    workspaceId: string;
    revision: number;
    errorMessage: string;
  }): Promise<boolean> {
    const documentRepository = this.documentRepository;
    // Mirrors the real repository: confirm the job is still ours to fail
    // before touching the document at all. A run that was not actually dead
    // can complete it first.
    if (!documentRepository || !this.claimed(input.claim)) {
      return false;
    }

    const document = documentRepository.items.get(input.documentId);
    if (!document || document.workspaceId !== input.workspaceId || document.revision !== input.revision) {
      return false;
    }

    documentRepository.items.set(input.documentId, {
      ...document,
      status: "failed",
      failureReason: input.errorMessage,
      updatedAt: new Date(),
    });

    this.update(input.claim.id, {
      status: "failed",
      lastError: input.errorMessage,
      completedAt: new Date(),
    });

    return true;
  }

  async reschedule(jobId: string, nextAttemptAt: Date, errorMessage: string): Promise<void> {
    this.update(jobId, {
      status: "queued",
      lastError: errorMessage,
      availableAt: nextAttemptAt,
      claimedAt: null,
    });
  }

  async releaseOrFailExpiredClaim(input: {
    jobId: string;
    claimedAtOrBefore: Date;
    maxAttempts: number;
    releasedReason: string;
    exhaustedReason: string;
  }): Promise<ReleaseOrFailExpiredClaimOutcome> {
    const existing = this.items.get(input.jobId);
    if (!existing || existing.status !== "processing" || !existing.claimedAt || existing.claimedAt > input.claimedAtOrBefore) {
      return { outcome: "not_claimed" };
    }

    if (existing.attemptCount >= input.maxAttempts) {
      // Exhausted: stays "processing" and only takes a fresh lease — see the
      // port's real implementation for why nothing terminal commits here.
      this.update(input.jobId, {
        lastError: input.exhaustedReason,
        claimedAt: new Date(),
      });
      return { outcome: "exhausted", job: this.items.get(input.jobId)! };
    }

    this.update(input.jobId, {
      status: "queued",
      lastError: input.releasedReason,
      availableAt: new Date(),
      claimedAt: null,
    });
    return { outcome: "released" };
  }

  private update(jobId: string, partial: Partial<DocumentProcessingJobRecord>): void {
    const existing = this.items.get(jobId);
    if (!existing) {
      return;
    }

    this.items.set(jobId, {
      ...existing,
      ...partial,
      updatedAt: new Date(),
    });
  }
}

/** Explicit immutable-release fixture wiring for chat unit tests. */
export const publishedRevisionResolverFor = (agent: AgentRecord): AgentRevisionRuntimeResolver => {
  const revision: AgentRevision = {
    id: randomUUID(),
    snapshot: {
      customInstruction: agent.customInstruction,
      directives: agent.authoredDirectives ?? [],
      routines: [],
      contextVariableEnablements: [],
    },
    sourceDraftGeneration: 1,
    sourceBasePublishedRevisionId: null,
    createdAt: new Date(),
    publishedAt: new Date(),
    publishedVersion: 1,
  };
  return new AgentRevisionRuntimeResolver({
    findCurrentPublished: async () => revision,
    findRevision: async () => revision,
  });
};

/**
 * Explicit release fixture for chat service suites which create several agents.
 * The revision id is deterministic so a test can pin an existing conversation to
 * the same immutable release through `conversationRepository.create({ ..., agentRevisionId })`.
 */
export const publishedRevisionIdFor = (agentId: string): string => `test-published-revision:${agentId}`;

export const publishedRevisionResolverFixture = (): AgentRevisionRuntimeResolver => {
  const revisionFor = (agentId: string): AgentRevision => ({
    id: publishedRevisionIdFor(agentId),
    snapshot: {
      customInstruction: "",
      directives: [],
      routines: [],
      contextVariableEnablements: [],
    },
    sourceDraftGeneration: 1,
    sourceBasePublishedRevisionId: null,
    createdAt: new Date(),
    publishedAt: new Date(),
    publishedVersion: 1,
  });
  return new AgentRevisionRuntimeResolver({
    findCurrentPublished: async ({ agentId }) => revisionFor(agentId),
    findRevision: async ({ agentId, revisionId }) =>
      revisionId === publishedRevisionIdFor(agentId) ? revisionFor(agentId) : null,
  });
};

/** Pins pre-existing in-memory conversations to the release fixture used by a chat suite. */
export const pinExistingConversationsToPublishedRevisions = (
  repository: InMemoryConversationRepository,
): void => {
  for (const conversation of repository.items.values()) {
    if (conversation.agentRevisionId) continue;
    repository.items.set(conversation.id, {
      ...conversation,
      agentRevisionId: publishedRevisionIdFor(conversation.agentId ?? conversation.workspaceId),
    });
  }
};

/**
 * Fake for the narrow `VisitorProfileReaderPort` `ChatHistoryService` depends on (spec 1277,
 * FR-040) — not the visitors module's fuller `VisitorRepositoryPort`. The test harness does not
 * wire a `VisitorResolver` (visitor resolution is exercised end-to-end in
 * `tests/integration/visitor-resolver.integration.test.ts` against real Postgres), so tests
 * that need a populated `visitor` on a conversation detail seed this map directly.
 */
export class InMemoryVisitorProfileRepository {
  readonly visitors = new Map<string, VisitorRecord>();

  async findById(workspaceId: string, visitorId: string): Promise<VisitorRecord | null> {
    const record = this.visitors.get(visitorId);
    return record && record.workspaceId === workspaceId ? record : null;
  }
}

export class InMemoryConversationRepository implements ConversationRepositoryPort {
  readonly items = new Map<string, ConversationRecord>();
  private messageRepository: InMemoryMessageRepository | null = null;
  private ownershipReader: Pick<InMemoryConversationOwnershipRepository, "load"> | null = null;

  setMessageRepository(messageRepository: InMemoryMessageRepository): void {
    this.messageRepository = messageRepository;
  }

  setOwnershipReader(ownershipReader: Pick<InMemoryConversationOwnershipRepository, "load">): void {
    this.ownershipReader = ownershipReader;
  }

  private holdsValue: ConversationValueMatcher = () => false;

  /** Lets the list read the conversations' attribute values, which another store keeps. */
  setAttributeValueMatcher(holdsValue: ConversationValueMatcher): void {
    this.holdsValue = holdsValue;
  }

  async getOrCreateByAnonymousSession(input: {
    workspaceId: string;
    agentId: string;
    sourceChannel: string;
    anonymousSessionId: string;
    sourceOrigin?: string | null;
  }): Promise<GetOrCreateConversationResult> {
    const existing = [...this.items.values()]
      .filter((item) =>
        item.workspaceId === input.workspaceId &&
        item.agentId === input.agentId &&
        item.sourceChannel === input.sourceChannel &&
        item.anonymousSessionId === input.anonymousSessionId
      )
      .sort((left, right) => {
        const updatedDiff = right.updatedAt.getTime() - left.updatedAt.getTime();
        if (updatedDiff !== 0) return updatedDiff;
        const createdDiff = right.createdAt.getTime() - left.createdAt.getTime();
        return createdDiff !== 0 ? createdDiff : right.id.localeCompare(left.id);
      })[0];
    if (existing) {
      return { record: existing, created: false };
    }
    return { record: await this.create({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      sourceChannel: input.sourceChannel,
      anonymousSessionId: input.anonymousSessionId,
      sourceOrigin: input.sourceOrigin ?? null,
    }), created: true };
  }

  async createIfAbsent(input: CreateConversationInput & { id: string }): Promise<boolean> {
    if (this.items.has(input.id)) {
      return false;
    }
    await this.create(input);
    return true;
  }

  async create(input: CreateConversationInput & { id?: string }): Promise<ConversationRecord> {
    const record: ConversationRecord = {
      id: input.id ?? randomUUID(),
      workspaceId: input.workspaceId,
      agentId: input.agentId ?? null,
      agentRevisionId: input.agentRevisionId ?? null,
      purpose: input.purpose ?? "production",
      agentName: null,
      agentInternalName: null,
      sourceChannel: input.sourceChannel ?? null,
      // The fake derives it the same way the repository does, so a test cannot see a caller kind
      // production would never produce.
      callerKind: callerKindForSourceChannel(input.sourceChannel),
      sourceOrigin: input.sourceOrigin ?? null,
      channelContext: input.channelContext ?? null,
      anonymousSessionId: input.anonymousSessionId ?? null,
      verifiedCustomerId: input.verifiedCustomerId ?? null,
      entryPageUrl: input.entryPageUrl ?? null,
      entryReferrer: input.entryReferrer ?? null,
      visitorId: input.visitorId ?? null,
      requestContext: input.requestContext ?? null,
      privacyNoticeVersion: input.privacyNoticeVersion ?? null,
      title: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.items.set(record.id, record);
    return record;
  }

  async bindAgentRevision(input: {
    conversationId: string;
    workspaceId: string;
    agentId: string;
    agentRevisionId: string;
  }): Promise<ConversationRecord | null> {
    const existing = await this.findByIdAndWorkspaceId(input.conversationId, input.workspaceId);
    if (!existing || existing.agentId !== input.agentId) return null;
    const bound = existing.agentRevisionId ? existing : { ...existing, agentRevisionId: input.agentRevisionId };
    this.items.set(bound.id, bound);
    return bound;
  }

  async findByIdAndWorkspaceId(conversationId: string, workspaceId: string): Promise<ConversationRecord | null> {
    const item = this.items.get(conversationId);
    return item && item.workspaceId === workspaceId ? item : null;
  }

  async listByWorkspaceId(workspaceId: string): Promise<ConversationRecord[]> {
    return [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId)
      .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime());
  }

  async countByWorkspaceId(workspaceId: string): Promise<number> {
    return [...this.items.values()].filter((item) => item.workspaceId === workspaceId).length;
  }

  async hasAnyForWorkspace(workspaceId: string): Promise<boolean> {
    return [...this.items.values()].some((item) => item.workspaceId === workspaceId);
  }

  async listPageByWorkspaceId(
    workspaceId: string,
    input: {
      limit: number;
      offset?: number;
      cursor?: string;
      sourceScope?: ConversationSourceScope;
      ownership?: ConversationOwnershipScope;
      agentId?: string | null;
      attribute?: ConversationAttributeFilter;
    } = { limit: 50, offset: 0 },
  ): Promise<{ conversations: ConversationRecord[]; total: number; nextCursor: string | null; hasMore: boolean }> {
    const workspaceConversations = [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId && (!input.agentId || item.agentId === input.agentId))
      .filter((item) => !input.attribute || this.holdsValue(input.attribute, item.id))
      .sort((left, right) => {
        const timeDiff = right.updatedAt.getTime() - left.updatedAt.getTime();
        return timeDiff !== 0 ? timeDiff : right.id.localeCompare(left.id);
      });
    const conversations = input.ownership === "human_owned" && this.ownershipReader
      ? (await Promise.all(workspaceConversations.map(async (conversation) => ({
          conversation,
          ownership: await this.ownershipReader!.load(conversation.id),
        })))).filter(({ ownership }) => ownership?.state === "human_owned").map(({ conversation }) => conversation)
      : workspaceConversations;

    const cursor = input.cursor ? decodeCursorWithKeys(input.cursor, ["updatedAt", "createdAt", "id"]) : null;
    const startIndex = cursor
      ? conversations.findIndex(
          (item) => item.updatedAt.toISOString() === cursor.keys.updatedAt && item.id === cursor.keys.id,
        ) + 1
      : (input.offset ?? 0);
    const slice = conversations.slice(Math.max(0, startIndex), Math.max(0, startIndex) + input.limit);
    const hasMore = Math.max(0, startIndex) + input.limit < conversations.length;
    const lastConversation = slice.at(-1);

    return {
      conversations: slice,
      total: conversations.length,
      nextCursor: hasMore && lastConversation
        ? encodeCursor({
            updatedAt: lastConversation.updatedAt.toISOString(),
            createdAt: lastConversation.createdAt.toISOString(),
            id: lastConversation.id,
          })
        : null,
      hasMore,
    };
  }

  async listByAnonymousSession(workspaceId: string, anonymousSessionId: string): Promise<ConversationRecord[]> {
    return [...this.items.values()]
      .filter((item) => item.workspaceId === workspaceId && item.anonymousSessionId === anonymousSessionId)
      .sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime());
  }

  async listPageByAnonymousSession(
    workspaceId: string,
    anonymousSessionId: string,
    input: { limit: number; offset?: number; cursor?: string; agentId?: string | null } = { limit: 50, offset: 0 },
  ): Promise<{ conversations: ConversationRecord[]; total: number; nextCursor: string | null; hasMore: boolean }> {
    const conversations = [...this.items.values()]
      .filter((item) =>
        item.workspaceId === workspaceId &&
        item.anonymousSessionId === anonymousSessionId &&
        (!input.agentId || item.agentId === input.agentId)
      )
      .sort((left, right) => {
        const timeDiff = right.updatedAt.getTime() - left.updatedAt.getTime();
        return timeDiff !== 0 ? timeDiff : right.id.localeCompare(left.id);
      });

    const cursor = input.cursor ? decodeCursorWithKeys(input.cursor, ["updatedAt", "createdAt", "id"]) : null;
    const startIndex = cursor
      ? conversations.findIndex(
          (item) => item.updatedAt.toISOString() === cursor.keys.updatedAt && item.id === cursor.keys.id,
        ) + 1
      : (input.offset ?? 0);
    const slice = conversations.slice(Math.max(0, startIndex), Math.max(0, startIndex) + input.limit);
    const hasMore = Math.max(0, startIndex) + input.limit < conversations.length;
    const lastConversation = slice.at(-1);

    return {
      conversations: slice,
      total: conversations.length,
      nextCursor: hasMore && lastConversation
        ? encodeCursor({
            updatedAt: lastConversation.updatedAt.toISOString(),
            createdAt: lastConversation.createdAt.toISOString(),
            id: lastConversation.id,
          })
        : null,
      hasMore,
    };
  }

  async listPageByVisitorId(
    workspaceId: string,
    visitorId: string,
    input: { limit: number; offset?: number; cursor?: string; excludeConversationId?: string | null } = { limit: 50 },
  ): Promise<{ conversations: ConversationRecord[]; total: number; nextCursor: string | null; hasMore: boolean }> {
    const conversations = [...this.items.values()]
      .filter((item) =>
        item.workspaceId === workspaceId &&
        item.visitorId === visitorId &&
        item.purpose === "production" &&
        (!input.excludeConversationId || item.id !== input.excludeConversationId)
      )
      .sort((left, right) => {
        const timeDiff = right.updatedAt.getTime() - left.updatedAt.getTime();
        return timeDiff !== 0 ? timeDiff : right.id.localeCompare(left.id);
      });

    const cursor = input.cursor ? decodeCursorWithKeys(input.cursor, ["updatedAt", "createdAt", "id"]) : null;
    const startIndex = cursor
      ? conversations.findIndex(
          (item) => item.updatedAt.toISOString() === cursor.keys.updatedAt && item.id === cursor.keys.id,
        ) + 1
      : (input.offset ?? 0);
    const slice = conversations.slice(Math.max(0, startIndex), Math.max(0, startIndex) + input.limit);
    const hasMore = Math.max(0, startIndex) + input.limit < conversations.length;
    const lastConversation = slice.at(-1);

    return {
      conversations: slice,
      total: conversations.length,
      nextCursor: hasMore && lastConversation
        ? encodeCursor({
            updatedAt: lastConversation.updatedAt.toISOString(),
            createdAt: lastConversation.createdAt.toISOString(),
            id: lastConversation.id,
          })
        : null,
      hasMore,
    };
  }

  async findByIdAndAnonymousSession(
    conversationId: string,
    workspaceId: string,
    anonymousSessionId: string,
    agentId?: string | null,
  ): Promise<ConversationRecord | null> {
    const item = this.items.get(conversationId);
    return item &&
      item.workspaceId === workspaceId &&
      item.anonymousSessionId === anonymousSessionId &&
      (!agentId || item.agentId === agentId)
      ? item
      : null;
  }

  async touch(conversationId: string, workspaceId: string): Promise<void> {
    const item = this.items.get(conversationId);
    if (item && item.workspaceId === workspaceId) {
      item.updatedAt = new Date();
    }
  }

  async setVerifiedCustomerId(conversationId: string, workspaceId: string, customerId: string): Promise<void> {
    const item = this.items.get(conversationId);
    if (item && item.workspaceId === workspaceId && !item.verifiedCustomerId) {
      this.items.set(conversationId, { ...item, verifiedCustomerId: customerId, updatedAt: new Date() });
    }
  }

  async setTitle(conversationId: string, workspaceId: string, title: string): Promise<void> {
    const item = this.items.get(conversationId);
    if (item && item.workspaceId === workspaceId && item.title !== title) {
      this.items.set(conversationId, { ...item, title });
    }
  }

  async getTitle(conversationId: string, workspaceId: string): Promise<string | null> {
    const item = this.items.get(conversationId);
    return item && item.workspaceId === workspaceId ? (item.title ?? null) : null;
  }
}

/** Records action outbox writes; the drain never runs in the in-memory app. */
export class InMemoryActionOutbox {
  readonly items: Array<{
    type: string;
    payload: Record<string, unknown>;
    workspaceId?: string | null;
    accountId?: string | null;
    conversationId?: string | null;
    idempotencyKey?: string | null;
  }> = [];

  async enqueue(input: InMemoryActionOutbox["items"][number]): Promise<{ id: string; duplicate: boolean }> {
    const existing = input.idempotencyKey
      ? this.items.findIndex((item) => item.idempotencyKey === input.idempotencyKey)
      : -1;
    if (existing >= 0) {
      return { id: `action-${existing}`, duplicate: true };
    }
    this.items.push(input);
    return { id: `action-${this.items.length - 1}`, duplicate: false };
  }
}

/**
 * Conversation activity kept in memory. There are no transactions to record into, so `record`
 * ignores the one it is handed; atomicity with the change is covered against Postgres.
 */
export class InMemoryConversationActivityStore implements ConversationActivityRecorder, ConversationActivityStore {
  readonly items: ConversationActivityRecord[] = [];

  constructor(private readonly titles: (conversationId: string) => Promise<string | null> = async () => null) {}

  async record(_db: unknown, event: ConversationActivityEvent): Promise<void> {
    this.items.push({
      id: randomUUID(),
      conversationId: event.conversationId,
      workspaceId: event.workspaceId,
      kind: event.kind,
      actorUserId: event.actorUserId,
      subjectUserId: event.kind === "reassigned" ? event.subjectUserId : null,
      detail: "detail" in event ? { ...event.detail } : {},
      createdAt: new Date(Date.now() + this.items.length),
    });
  }

  /** The recorder bound to a unit of work's transaction, as composition binds it. */
  writer(): { record(event: ConversationActivityEvent): Promise<void> } {
    return { record: (event) => this.record(undefined, event) };
  }

  async listForConversation(
    workspaceId: string,
    conversationId: string,
    options: { kinds: readonly ConversationActivityKind[]; recordedAfter?: Date },
  ): Promise<{ records: ConversationActivityRecord[]; readAt: Date }> {
    const readAt = new Date();
    const records = this.items
      .filter((item) => item.workspaceId === workspaceId && item.conversationId === conversationId)
      .filter((item) => options.kinds.includes(item.kind))
      .filter((item) => !options.recordedAfter || item.createdAt > options.recordedAfter)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());
    return { records, readAt };
  }

  async listRecentClosing(
    workspaceId: string,
    limit: number,
    kinds: readonly ClosingActivityKind[],
  ): Promise<ClosingConversationActivityRecord[]> {
    const closing = this.items
      .flatMap((item) => {
        const kind = kinds.find((candidate) => candidate === item.kind);
        return item.workspaceId === workspaceId && kind ? [{ ...item, kind }] : [];
      })
      .reverse()
      .slice(0, limit);
    return Promise.all(closing.map(async (item) => ({ ...item, conversationTitle: await this.titles(item.conversationId) })));
  }
}

/** For tests that do not look at conversation activity: records nothing. */
export const unrecordedConversationActivity: ConversationActivityRecorder = {
  async record() {},
};

export class InMemoryConversationOwnershipRepository implements Pick<
  ConversationOwnershipRepository,
  "load" | "loadForUpdate" | "loadByConversationIds" | "requestHandoff" | "takeOver" | "transfer" | "handBack"
> {
  readonly items = new Map<string, ConversationOwnershipRecord>();

  async load(conversationId: string): Promise<ConversationOwnershipRecord | null> {
    return this.items.get(conversationId) ?? null;
  }

  // The in-memory store has no transactions to lock within; the lock is covered against Postgres.
  async loadForUpdate(conversationId: string): Promise<ConversationOwnershipRecord | null> {
    return this.items.get(conversationId) ?? null;
  }

  async loadByConversationIds(
    conversationIds: string[],
  ): Promise<Map<string, ConversationOwnershipRecord>> {
    const result = new Map<string, ConversationOwnershipRecord>();
    for (const conversationId of conversationIds) {
      const record = this.items.get(conversationId);
      if (record) {
        result.set(conversationId, record);
      }
    }
    return result;
  }

  async requestHandoff(input: ConversationOwnershipRequestHandoffInput): Promise<ConversationOwnershipRequestHandoffResult> {
    const existing = this.items.get(input.conversationId);
    if (existing?.state === "human_owned") {
      return { record: existing, changed: false };
    }

    const record = this.createRecord({
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      state: "human_owned",
      ownerAccountId: null,
      ownerUserId: null,
      ownerStoredLabel: null,
      reason: input.reason,
      version: existing ? existing.version + 1 : 1,
      takenOverAt: null,
      createdAt: existing?.createdAt,
    });
    this.items.set(input.conversationId, record);
    return { record, changed: true };
  }

  async takeOver(input: ConversationOwnershipTakeOverInput): Promise<ConversationOwnershipMutationResult> {
    const existing = this.items.get(input.conversationId);
    if (!existing) {
      const record = this.createRecord({
        conversationId: input.conversationId,
        workspaceId: input.workspaceId,
        state: "human_owned",
        ownerAccountId: input.accountId,
        ownerUserId: input.userId,
        ownerStoredLabel: input.displayName,
        reason: "operator_takeover",
        version: 1,
        takenOverAt: new Date(),
      });
      this.items.set(input.conversationId, record);
      return { ok: true, changed: true, record };
    }

    if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
      return { ok: false, changed: false, record: existing };
    }

    if (existing.state !== "ai_owned" && existing.ownerUserId !== null) {
      return { ok: false, changed: false, record: existing };
    }

    const record = this.createRecord({
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      state: "human_owned",
      ownerAccountId: input.accountId,
      ownerUserId: input.userId,
      ownerStoredLabel: input.displayName,
      reason: "operator_takeover",
      version: existing.version + 1,
      takenOverAt: new Date(),
      createdAt: existing.createdAt,
    });
    this.items.set(input.conversationId, record);
    return { ok: true, changed: true, record };
  }

  async transfer(input: ConversationOwnershipTransferInput): Promise<ConversationOwnershipMutationResult> {
    const existing = this.items.get(input.conversationId);
    if (!existing || existing.state !== "human_owned" || existing.version !== input.expectedVersion) {
      return { ok: false, changed: false, record: existing ?? null };
    }
    if (existing.ownerAccountId === input.accountId && existing.ownerUserId === input.userId) {
      return { ok: true, changed: false, record: existing };
    }

    const record = this.createRecord({
      ...existing,
      ownerAccountId: input.accountId,
      ownerUserId: input.userId,
      ownerStoredLabel: input.displayName,
      takenOverAt: existing.ownerUserId === null ? new Date() : existing.takenOverAt,
      version: existing.version + 1,
      createdAt: existing.createdAt,
    });
    this.items.set(input.conversationId, record);
    return { ok: true, changed: true, record };
  }

  async handBack(input: ConversationOwnershipHandBackInput): Promise<ConversationOwnershipMutationResult> {
    const existing = this.items.get(input.conversationId);
    if (!existing || existing.version !== input.expectedVersion) {
      return { ok: false, changed: false, record: existing ?? null };
    }
    if (existing.ownerUserId !== null && existing.ownerUserId !== input.actingUserId) {
      return { ok: false, changed: false, record: existing };
    }
    if (existing.state === "ai_owned" && existing.ownerAccountId === null && existing.ownerUserId === null
      && existing.ownerStoredLabel === null) {
      return { ok: true, changed: false, record: existing };
    }

    const record = this.createRecord({
      ...existing,
      state: "ai_owned",
      ownerAccountId: null,
      ownerUserId: null,
      ownerStoredLabel: null,
      version: existing.version + 1,
      createdAt: existing.createdAt,
    });
    this.items.set(input.conversationId, record);
    return { ok: true, changed: true, record };
  }

  private createRecord(input: {
    conversationId: string;
    workspaceId: string;
    state: ConversationOwnershipRecord["state"];
    ownerAccountId: string | null;
    ownerUserId: string | null;
    ownerStoredLabel: string | null;
    reason: ConversationOwnershipRecord["reason"];
    version: number;
    takenOverAt: Date | null;
    createdAt?: Date;
  }): ConversationOwnershipRecord {
    const now = new Date();
    return {
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      state: input.state,
      ownerAccountId: input.ownerAccountId,
      ownerUserId: input.ownerUserId,
      // The in-memory store keeps no user profiles; owners are named by the stored label.
      ownerProfile: null,
      ownerStoredLabel: input.ownerStoredLabel,
      reason: input.reason,
      version: input.version,
      takenOverAt: input.takenOverAt,
      createdAt: input.createdAt ?? now,
      updatedAt: now,
    };
  }
}

export class InMemoryMessageRepository implements MessageRepositoryPort {
  readonly items = new Map<string, MessageRecord[]>();
  private nextCreatedAtMs = Date.now();

  cursorFor(message: MessageRecord): string {
    return encodeCursor({
      createdAt: message.createdAt.toISOString(),
      id: message.id,
    });
  }

  async findByIdAndWorkspaceId(workspaceId: string, messageId: string): Promise<MessageRecord | null> {
    for (const messages of this.items.values()) {
      const message = messages.find((candidate) => candidate.workspaceId === workspaceId && candidate.id === messageId);
      if (message) return message;
    }
    return null;
  }

  async hasOtherItemSelectionFrom(input: { workspaceId: string; conversationId: string; messageId: string; itemKey: string }): Promise<boolean> {
    return (this.items.get(input.conversationId) ?? []).some((message) =>
      message.workspaceId === input.workspaceId
      && message.role === "user"
      && message.inputMetadata?.method === "item_select"
      && message.inputMetadata.selection?.messageId === input.messageId
      && message.inputMetadata.selection.itemKey !== input.itemKey);
  }

  async deleteUserMessage(input: { workspaceId: string; conversationId: string; messageId: string }): Promise<boolean> {
    const messages = this.items.get(input.conversationId) ?? [];
    const kept = messages.filter((message) =>
      !(message.workspaceId === input.workspaceId && message.id === input.messageId && message.role === "user"));
    this.items.set(input.conversationId, kept);
    return kept.length < messages.length;
  }

  async listByConversationId(workspaceId: string, conversationId: string): Promise<MessageRecord[]> {
    return [...(this.items.get(conversationId) ?? [])].filter((message) => message.workspaceId === workspaceId);
  }

  async listRecentByConversationId(
    workspaceId: string,
    conversationId: string,
    limit: number,
    options: { roles?: readonly MessageRecord["role"][]; answeredOnly?: boolean } = {},
  ): Promise<MessageRecord[]> {
    const messages = (this.items.get(conversationId) ?? []).filter((message) => message.workspaceId === workspaceId);
    const answeredUntil = Math.max(...messages.filter((message) => message.role === "assistant").map((message) => message.createdAt.getTime()));
    return [...messages]
      .filter((message) => !options.roles || options.roles.includes(message.role))
      .filter((message) => !options.answeredOnly || message.createdAt.getTime() <= answeredUntil)
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
      .slice(-limit);
  }

  async listBeforeByConversationId(
    workspaceId: string,
    conversationId: string,
    input: { beforeMessageId: string; limit: number },
  ): Promise<MessageRecord[]> {
    if (input.limit <= 0) return [];
    const messages = [...(this.items.get(conversationId) ?? [])].filter((message) => message.workspaceId === workspaceId);
    const target = messages.find((message) => message.id === input.beforeMessageId);
    if (!target) return [];
    const boundary = target.createdAt.getTime();
    return messages
      .filter((message) => message.createdAt.getTime() < boundary
        || (message.createdAt.getTime() === boundary && message.id < target.id))
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id))
      .slice(-input.limit);
  }

  async countByConversationId(workspaceId: string, conversationId: string): Promise<number> {
    return (this.items.get(conversationId) ?? []).filter((message) => message.workspaceId === workspaceId).length;
  }

  async listWindowByConversationId(
    workspaceId: string,
    conversationId: string,
    input: { limit: number; offset?: number; cursor?: string } = { limit: 50, offset: 0 },
  ): Promise<{ messages: MessageRecord[]; total: number; nextCursor: string | null; hasMore: boolean }> {
    const messages = [...(this.items.get(conversationId) ?? [])].filter((message) => message.workspaceId === workspaceId);
    const latestFirst = [...messages].sort((left, right) => {
      const timeDiff = right.createdAt.getTime() - left.createdAt.getTime();
      return timeDiff !== 0 ? timeDiff : right.id.localeCompare(left.id);
    });
    const cursor = input.cursor ? decodeCursorWithKeys(input.cursor, ["createdAt", "id"]) : null;
    // Mirrors the real repository: the boundary is resolved by the cursor's id, scoped to this
    // conversation, not by matching its createdAt text. A boundary id no longer in the
    // conversation (an erased message, or another conversation's id) has no match here, so the
    // window is empty rather than silently restarting from the newest page.
    let startIndex: number;
    if (cursor) {
      const boundaryIndex = latestFirst.findIndex((item) => item.id === cursor.keys.id);
      if (boundaryIndex === -1) {
        return { messages: [], total: messages.length, nextCursor: null, hasMore: false };
      }
      startIndex = boundaryIndex + 1;
    } else {
      startIndex = input.offset ?? 0;
    }
    const slice = latestFirst.slice(startIndex, startIndex + input.limit);
    const hasMore = startIndex + input.limit < latestFirst.length;
    const oldestFetched = slice.at(-1);

    return {
      messages: [...slice].reverse(),
      total: messages.length,
      nextCursor: hasMore && oldestFetched
        ? encodeCursor({
            createdAt: oldestFetched.createdAt.toISOString(),
            id: oldestFetched.id,
          })
        : null,
      hasMore,
    };
  }

  async listSinceByConversationId(
    workspaceId: string,
    conversationId: string,
    input: { sinceCreatedAt?: string; sinceId?: string; limit: number },
  ): Promise<{ messages: MessageRecord[]; latestCursor: string | null }> {
    const messages = [...(this.items.get(conversationId) ?? [])]
      .filter((message) => message.workspaceId === workspaceId)
      .sort((left, right) => {
        const timeDiff = left.createdAt.getTime() - right.createdAt.getTime();
        return timeDiff !== 0 ? timeDiff : left.id.localeCompare(right.id);
      });
    const latest = messages.at(-1);
    const latestCursor = latest
      ? encodeCursor({
          createdAt: latest.createdAt.toISOString(),
          id: latest.id,
        })
      : null;

    if (!input.sinceCreatedAt || !input.sinceId) {
      const newest = messages.slice(-input.limit);
      const lastReturned = newest.at(-1);
      return {
        messages: newest,
        latestCursor: lastReturned ? this.cursorFor(lastReturned) : latestCursor,
      };
    }

    // Mirrors MessageRepository.preciseTimestamptz: a caller-supplied cursor is format-checked
    // before use, so a malformed one answers the cursor's own 400 rather than reaching a cast
    // error on the real repository (#1518 follow-up).
    if (!ISO_INSTANT_PATTERN.test(input.sinceCreatedAt)) {
      throw new CursorPaginationError("Cursor createdAt is not a valid timestamp");
    }

    // The in-memory store only ever creates millisecond-precision `Date`s, so comparing the
    // cursor's text by parsing it back to a `Date` (unlike the real, Postgres-backed repository)
    // loses nothing here.
    const sinceCreatedAtMs = new Date(input.sinceCreatedAt).getTime();
    const newer = messages
      .filter((message) =>
        message.createdAt.getTime() > sinceCreatedAtMs ||
        (message.createdAt.getTime() === sinceCreatedAtMs && message.id > input.sinceId!)
      )
      .slice(0, input.limit);

    return {
      messages: newer,
      latestCursor: newer.at(-1)
        ? encodeCursor({
            createdAt: newer.at(-1)!.createdAt.toISOString(),
            id: newer.at(-1)!.id,
          })
        : latestCursor,
    };
  }

  async summarizeByConversationIds(
    workspaceId: string,
    conversationIds: string[],
  ): Promise<Map<string, ConversationMessageSummary>> {
    const summaries = new Map<string, ConversationMessageSummary>();

    for (const conversationId of conversationIds) {
      const messages = (this.items.get(conversationId) ?? []).filter((message) => message.workspaceId === workspaceId);
      const firstUserMessage = messages.find(
        (message) => message.role === "user" && message.content.trim().length > 0,
      );
      const latestMessage = firstUserMessage ?? [...messages].reverse().find((message) => message.content.trim().length > 0);
      const normalized = latestMessage?.content.replace(/\s+/g, " ").trim() ?? "";
      summaries.set(conversationId, {
        messageCount: messages.length,
        userMessageCount: messages.filter((message) => message.role === "user").length,
        assistantMessageCount: messages.filter((message) => message.role === "assistant").length,
        preview: normalized.length === 0 ? null : normalized.length > 140 ? `${normalized.slice(0, 137)}...` : normalized,
        previewPhotoCount: 0,
      });
    }

    return summaries;
  }

  async create(input: {
    id?: string;
    conversationId: string;
    workspaceId: string;
    role: "user" | "assistant" | "system";
    content: string;
    source?: MessageSource;
    operatorAccountId?: string;
    operatorUserId?: string;
    operatorDisplayName?: string;
    pendingSpeech?: boolean;
    interruption?: ReplyInterruption;
    inputMetadata?: MessageRecord["inputMetadata"];
    metadata?: Record<string, unknown>;
    skillName?: string;
    skillOutcome?: string;
    skillStatus?: string;
  }): Promise<MessageRecord> {
    const metadata = input.metadata ?? (input.inputMetadata ? { ...input.inputMetadata } : undefined);
    const metadataWithOperator = input.operatorAccountId || input.operatorUserId || input.operatorDisplayName
      ? {
          ...(metadata ?? {}),
          humanAgent: {
            accountId: input.operatorAccountId,
            userId: input.operatorUserId,
            displayName: input.operatorDisplayName,
          },
        }
      : metadata;
    const record: MessageRecord = {
      id: input.id ?? randomUUID(),
      conversationId: input.conversationId,
      workspaceId: input.workspaceId,
      role: input.role,
      source: input.source ?? deriveMessageSourceFromRole(input.role),
      content: input.content,
      metadata: metadataWithOperator,
      inputMetadata: input.inputMetadata,
      skillName: input.skillName,
      skillOutcome: input.skillOutcome,
      skillStatus: input.skillStatus,
      ...(input.pendingSpeech ? { speech: { state: "pending" as const } } : {}),
      ...(input.interruption ? { interruption: { ...input.interruption } } : {}),
      createdAt: new Date(this.nextCreatedAtMs++),
    };
    const items = this.items.get(input.conversationId) ?? [];
    items.push(record);
    this.items.set(input.conversationId, items);
    return record;
  }

  async markReplyInterrupted(input: { workspaceId: string; conversationId: string; messageId: string } & Omit<ReplyInterruption, "partial">): Promise<boolean> {
    const reply = (this.items.get(input.conversationId) ?? [])
      .find((message) => message.id === input.messageId && message.workspaceId === input.workspaceId && message.role === "assistant");
    if (!reply) return false;
    reply.interruption ??= { heardCharacterCount: input.heardCharacterCount, spokenCharacterCount: input.spokenCharacterCount, partial: false };
    return true;
  }

  /**
   * The first facts recorded on a reply stay, under `metadata.voice`, as the Postgres repository
   * keeps them: parsed by the same schema, so facts outside the contract fail here first.
   */
  async recordVoiceTurnFacts(input: { workspaceId: string; conversationId: string; messageId: string } & VoiceTurnFacts): Promise<boolean> {
    const facts = voiceTurnFactsSchema.parse(input);
    const reply = (this.items.get(input.conversationId) ?? [])
      .find((message) => message.id === input.messageId && message.workspaceId === input.workspaceId && message.role === "assistant");
    if (!reply) return false;
    if (!reply.metadata?.voice || typeof reply.metadata.voice !== "object") {
      reply.metadata = { ...reply.metadata, voice: { ...facts, recordedAt: new Date().toISOString() } };
    }
    return true;
  }

  /** Claims on teammate replies by message id, as the Postgres repository keeps them in `speech`. */
  private readonly speechClaims = new Map<string, { claimTurnId: string; claimedAtMs: number }>();

  /** The conversation's teammate replies, as the Postgres repository orders them: oldest first, then by id. */
  private teammateReplies(input: { workspaceId: string; conversationId: string }): MessageRecord[] {
    return (this.items.get(input.conversationId) ?? [])
      .filter((message) => message.workspaceId === input.workspaceId && message.role === "assistant" && isHumanAuthoredMessageSource(message.source))
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id));
  }

  /** Pending, or claimed by a turn that never settled it within the expiry. */
  private awaitsSpeech(message: MessageRecord): boolean {
    if (message.speech?.state !== "pending") return false;
    const claim = this.speechClaims.get(message.id);
    return !claim || Date.now() - claim.claimedAtMs > VOICE_BEHAVIOR.operatorReplyClaimExpiryMs;
  }

  private claimedBy(message: MessageRecord, claimTurnId: string): boolean {
    return message.speech?.state === "pending" && this.speechClaims.get(message.id)?.claimTurnId === claimTurnId;
  }

  async claimPendingOperatorReplies(input: { workspaceId: string; conversationId: string; claimTurnId: string }): Promise<PendingOperatorReply[]> {
    return this.teammateReplies(input)
      .filter((message) => this.awaitsSpeech(message))
      .map((message) => {
        this.speechClaims.set(message.id, { claimTurnId: input.claimTurnId, claimedAtMs: Date.now() });
        return { messageId: message.id, text: message.content };
      });
  }

  async markOperatorRepliesSpoken(input: OperatorReplyClaim): Promise<string[]> {
    return this.replaceSpeech(input, { state: "spoken", spokenAt: new Date().toISOString() });
  }

  async skipOperatorReplies(input: OperatorReplyClaim): Promise<string[]> {
    return this.replaceSpeech(input, { state: "skipped" });
  }

  async releaseOperatorReplies(input: OperatorReplyClaim): Promise<string[]> {
    return this.replaceSpeech(input, { state: "pending" });
  }

  /** Replaces the speech of those of `messageIds` the turn still holds. */
  private replaceSpeech(input: OperatorReplyClaim, next: NonNullable<MessageRecord["speech"]>): string[] {
    const replaced: string[] = [];
    for (const message of this.teammateReplies(input)) {
      if (input.messageIds.includes(message.id) && this.claimedBy(message, input.claimTurnId)) {
        this.speechClaims.delete(message.id);
        message.speech = next;
        replaced.push(message.id);
      }
    }
    return replaced;
  }
}

/**
 * The Postgres turn persistence's cut-reply store over the in-memory repositories: the heard part
 * of a reply cut off mid-stream, the conversation's touch, and the turn's audit events.
 */
export class InMemoryCutReplyStore implements CutReplyStore {
  constructor(
    private readonly messages: Pick<InMemoryMessageRepository, "create">,
    private readonly conversations: Pick<ConversationRepositoryPort, "touch">,
    private readonly auditEvents: Pick<InMemoryAuditEventRepository, "create">,
  ) {}

  async storeCutReply(input: CutReplyStoreInput): Promise<void> {
    await this.messages.create(input.assistantMessage);
    await this.conversations.touch(input.conversationId, input.workspaceId);
    for (const auditEvent of input.auditEvents) {
      await this.auditEvents.create(auditEvent);
    }
  }
}

export class InMemoryAuditEventRepository implements AuditEventRepositoryPort {
  readonly items: AuditEventRecord[] = [];

  /**
   * Stands in for the Postgres lock a real erasure holds on the conversation row. Defaults to
   * "still there"; a test simulating an erased conversation overrides it to return false.
   */
  conversationExists: (workspaceId: string, conversationId: string) => boolean = () => true;

  async create(input: {
    accountId?: string | null;
    workspaceId?: string | null;
    eventType: string;
    eventStatus: string;
    metadata?: Record<string, unknown>;
  }): Promise<AuditEventRecord> {
    const record: AuditEventRecord = {
      id: randomUUID(),
      accountId: input.accountId ?? null,
      workspaceId: input.workspaceId ?? null,
      eventType: input.eventType,
      eventStatus: input.eventStatus,
      metadata: input.metadata ?? {},
      createdAt: new Date(),
    };
    this.items.push(record);
    return record;
  }

  /** The in-memory store keeps no organizations or workspaces to check: every subject counts as present. */
  async createNamingGoneSubjects(input: {
    accountId: string;
    workspaceId: string;
    eventType: string;
    eventStatus: string;
    metadata: readonly Record<string, unknown>[];
  }): Promise<void> {
    for (const metadata of input.metadata) await this.create({ ...input, metadata });
  }

  async createIfConversationLive(input: {
    accountId?: string | null;
    workspaceId: string;
    conversationId: string;
    eventType: string;
    eventStatus: string;
    metadata?: Record<string, unknown>;
  }): Promise<AuditEventRecord | null> {
    if (!this.conversationExists(input.workspaceId, input.conversationId)) {
      return null;
    }
    return this.create(input);
  }

  async listChatAnswerEventsByConversationId(workspaceId: string, conversationId: string): Promise<AuditEventRecord[]> {
    return this.items.filter((event) => {
      return (
        event.workspaceId === workspaceId &&
        event.eventType === "chat.answer" &&
        event.metadata.conversationId === conversationId
      );
    });
  }

  async listUnansweredChatAnswerEventsByUserMessageIds(
    workspaceId: string,
    conversationId: string,
    userMessageIds: string[],
  ): Promise<AuditEventRecord[]> {
    const ids = new Set(userMessageIds);
    if (ids.size === 0) {
      return [];
    }
    return this.items.filter((event) => {
      return (
        event.workspaceId === workspaceId &&
        event.eventType === "chat.answer" &&
        (event.eventStatus === "failure" || event.eventStatus === "cancelled") &&
        event.metadata.conversationId === conversationId &&
        typeof event.metadata.userMessageId === "string" &&
        ids.has(event.metadata.userMessageId) &&
        (event.metadata.assistantMessageId === undefined || event.metadata.assistantMessageId === null)
      );
    });
  }

  async findLatestChatAnswerEventByConversationId(
    workspaceId: string,
    conversationId: string,
    status?: "success" | "failure",
  ): Promise<AuditEventRecord | null> {
    const matches = this.items
      .filter((event) => {
        return (
          event.workspaceId === workspaceId &&
          event.eventType === "chat.answer" &&
          event.metadata.conversationId === conversationId &&
          (!status || event.eventStatus === status)
        );
      })
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id));

    return matches[0] ?? null;
  }

  async updateChatAnswerSuggestions(input: {
    workspaceId: string;
    conversationId: string;
    assistantMessageId: string;
    suggestions: unknown[];
  }): Promise<boolean> {
    const match = this.items
      .filter((event) => {
        return (
          event.workspaceId === input.workspaceId &&
          event.eventType === "chat.answer" &&
          event.eventStatus === "success" &&
          event.metadata.conversationId === input.conversationId &&
          event.metadata.assistantMessageId === input.assistantMessageId
        );
      })
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id))[0];

    if (!match) {
      return false;
    }

    match.metadata = {
      ...match.metadata,
      suggestions: input.suggestions,
    };

    return true;
  }

  async listChatTurnEventsByAssistantMessageIds(
    workspaceId: string,
    conversationId: string,
    assistantMessageIds: string[],
  ): Promise<AuditEventRecord[]> {
    return this.items.filter((event) => {
      return (
        event.workspaceId === workspaceId &&
        (event.eventType === "chat.answer" || event.eventType === "chat.suspended") &&
        event.metadata.conversationId === conversationId &&
        typeof event.metadata.assistantMessageId === "string" &&
        assistantMessageIds.includes(event.metadata.assistantMessageId)
      );
    });
  }

  async listDocumentSearchEventsByWorkspaceId(workspaceId: string): Promise<AuditEventRecord[]> {
    return this.items
      .filter((event) => event.workspaceId === workspaceId && event.eventType === "document.search")
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }

  async listDocumentSearchEventPageByWorkspaceId(
    workspaceId: string,
    input: { limit: number; offset?: number; cursor?: string } = { limit: 50, offset: 0 },
  ): Promise<{ events: AuditEventRecord[]; total: number; nextCursor: string | null; hasMore: boolean }> {
    const events = this.items
      .filter((event) => event.workspaceId === workspaceId && event.eventType === "document.search")
      .sort((left, right) => {
        const timeDiff = right.createdAt.getTime() - left.createdAt.getTime();
        return timeDiff !== 0 ? timeDiff : right.id.localeCompare(left.id);
      });
    const cursor = input.cursor ? decodeCursorWithKeys(input.cursor, ["createdAt", "id"]) : null;
    const startIndex = cursor
      ? events.findIndex((item) => item.createdAt.toISOString() === cursor.keys.createdAt && item.id === cursor.keys.id) + 1
      : (input.offset ?? 0);
    const slice = events.slice(Math.max(0, startIndex), Math.max(0, startIndex) + input.limit);
    const hasMore = Math.max(0, startIndex) + input.limit < events.length;
    const lastEvent = slice.at(-1);

    return {
      events: slice,
      total: events.length,
      nextCursor: hasMore && lastEvent
        ? encodeCursor({
            createdAt: lastEvent.createdAt.toISOString(),
            id: lastEvent.id,
          })
        : null,
      hasMore,
    };
  }

  async findDocumentSearchEventBySearchId(workspaceId: string, searchId: string): Promise<AuditEventRecord | null> {
    return (
      this.items.find((event) => {
        return (
          event.workspaceId === workspaceId &&
          event.eventType === "document.search" &&
          event.metadata.searchId === searchId
        );
      }) ?? null
    );
  }
}

/** Whether a conversation's own value of the filter's variable is the filter's key; the attribute filter of the history lists. */
export type ConversationValueMatcher = (filter: ConversationAttributeFilter, conversationId: string) => boolean;

export class InMemoryHistoryItemsRepository implements HistoryItemsRepositoryPort {
  constructor(
    private readonly conversationRepository: InMemoryConversationRepository,
    _auditEventRepository: InMemoryAuditEventRepository,
    private readonly holdsValue: ConversationValueMatcher = () => false,
  ) {}

  async listPageByWorkspaceId(
    workspaceId: string,
    input: { limit: number; offset?: number; sourceScope?: ConversationSourceScope; agentId?: string | null; q?: string; attribute?: ConversationAttributeFilter } = { limit: 50, offset: 0 },
  ): Promise<{ items: HistoryItemsSourceRecord[]; total: number; hasMore: boolean }> {
    const offset = input.offset ?? 0;
    // Matches the title only; the Postgres repository also matches the first user message.
    const search = input.q?.toLowerCase();
    const conversations: HistoryItemsSourceRecord[] = [...this.conversationRepository.items.values()]
      .filter((conversation) => conversation.workspaceId === workspaceId && (!input.agentId || conversation.agentId === input.agentId))
      .filter((conversation) => !search || (conversation.title ?? "").toLowerCase().includes(search))
      .filter((conversation) => !input.attribute || this.holdsValue(input.attribute, conversation.id))
      .map((conversation) => ({
        kind: "chat" as const,
        id: conversation.id,
        sortAt: conversation.updatedAt,
        conversation,
      }));
    const items = conversations.sort((left, right) => {
      const timeDiff = right.sortAt.getTime() - left.sortAt.getTime();
      return timeDiff !== 0 ? timeDiff : right.id.localeCompare(left.id);
    });
    const pageItems = items.slice(offset, offset + input.limit);

    return {
      items: pageItems,
      total: items.length,
      hasMore: offset + pageItems.length < items.length,
    };
  }
}

export class InMemoryAuditService extends AuditService {
  readonly events: AuditEventInput[] = [];

  async record(event: AuditEventInput): Promise<void> {
    await super.record(event);
  }

  override logRecorded(event: AuditEventInput): void {
    const contextualMetadata = requestAuditMetadata(event.eventType);
    this.events.push(contextualMetadata
      ? { ...event, metadata: { ...event.metadata, ...contextualMetadata } }
      : event);
  }
}

export const createAuditService = (
  repository: AuditEventRepositoryPort = new InMemoryAuditEventRepository(),
): InMemoryAuditService => new InMemoryAuditService(createLogger("silent"), repository);

/**
 * In-memory document type catalog store. Mirrors the conditional-write contract
 * of the Postgres repository: a save built on a stale revision resolves null.
 */
export class InMemoryDocumentTypeCatalogRepository implements DocumentTypeCatalogRepositoryPort {
  readonly items = new Map<string, DocumentTypeCatalogRecord>();

  async findByWorkspaceId(workspaceId: string): Promise<DocumentTypeCatalogRecord | null> {
    return this.items.get(workspaceId) ?? null;
  }

  async save(input: {
    workspaceId: string;
    expectedRevision: string;
    types: readonly OperatorDocumentTypeDefinition[];
    retiredFields: readonly RetiredDocumentTypeFieldIdentity[];
    disabledBuiltInTypeKeys: readonly string[];
  }): Promise<DocumentTypeCatalogRecord | null> {
    const existing = this.items.get(input.workspaceId);
    const currentRevision = existing?.revision ?? DEFAULT_DOCUMENT_TYPE_CATALOG_REVISION;
    if (currentRevision !== input.expectedRevision) {
      return null;
    }

    const record: DocumentTypeCatalogRecord = {
      workspaceId: input.workspaceId,
      revision: String(BigInt(currentRevision) + 1n),
      types: input.types.map((type) => ({ ...type, fields: type.fields.map((field) => ({ ...field })) })),
      retiredFields: input.retiredFields.map((identity) => ({ ...identity })),
      disabledBuiltInTypeKeys: [...input.disabledBuiltInTypeKeys],
    };
    this.items.set(input.workspaceId, record);
    return record;
  }
}

export class RecordingAccountInvitationNotifier implements AccountInvitationNotifier {
  readonly notifications: AccountInvitationNotification[] = [];

  constructor(private readonly outcome: AccountInvitationNotificationResult = { delivered: true }) {}

  async notifyInvited(notification: AccountInvitationNotification): Promise<AccountInvitationNotificationResult> {
    this.notifications.push(notification);
    return this.outcome;
  }
}
