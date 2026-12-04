import { conflict, forbidden, notFound, unauthorized } from "../../../shared/domain/errors.js";
import type {
  AccountMembershipRecord,
  AccountMembershipRepositoryPort,
  AccountMembershipRole,
  AccountMembershipUserRecord,
} from "../../../db/repositories/accountMembershipRepository.js";
import type {
  WorkspaceGrantRecord,
  WorkspaceGrantRepositoryPort,
  WorkspaceGrantRole,
} from "../../../db/repositories/workspaceGrantRepository.js";
import type { AuditService } from "../../audit/contracts/index.js";
import {
  transactionalLifecycleAuditEvent,
  type PersonalCredentialLifecyclePort,
} from "../../machineAccess/public.js";

export type AccountPermission =
  | "account.users.manage"
  | "account.membership.remove"
  | "account.membership.role.update"
  | "account.organization.rename"
  | "account.organization.delete"
  | "workspace.create"
  | "workspace.summary.read"
  | "workspace.rename"
  | "workspace.delete"
  | "workspace.chat.use"
  | "workspace.conversation.takeover"
  | "workspace.retrieval.query"
  | "workspace.history.read"
  | "workspace.history.delete"
  | "workspace.events.read"
  | "workspace.event_subscriptions.manage"
  | "workspace.quality.read"
  | "workspace.quality.manage"
  | "workspace.skills.read"
  | "workspace.agents.read"
  | "workspace.agents.manage"
  | "workspace.notification_recipients.manage"
  | "workspace.settings.manage"
  | "workspace.settings.read"
  | "workspace.api_access.personal.manage"
  | "workspace.api_access.personal.audit"
  | "workspace.api_access.service.manage"
  | "workspace.credentials.manage"
  | "workspace.llm-models.manage"
  | "workspace.documents.manage"
  | "workspace.documents.read"
  | "workspace.agents.delete";

export type WorkspaceMachineRole = "admin" | "member";
export type PublicAccessRole = "public" | "agent";
type PrincipalAccessRole = WorkspaceMachineRole | PublicAccessRole;

export type PublicChatPermission =
  | "public_chat.turn.create"
  | "public_chat.session.read.own"
  | "public_chat.history.read.own"
  | "public_chat.feedback.write.own"
  | "public_chat.retrieval.query"
  | "public_chat.documents.read.scoped";

export type Permission = AccountPermission | PublicChatPermission;

export const PUBLIC_CHAT_PERMISSIONS: ReadonlySet<PublicChatPermission> = new Set([
  "public_chat.turn.create",
  "public_chat.session.read.own",
  "public_chat.history.read.own",
  "public_chat.feedback.write.own",
]);

export const AGENT_CONVERSE_PERMISSIONS: ReadonlySet<PublicChatPermission> = new Set([
  ...PUBLIC_CHAT_PERMISSIONS,
  "public_chat.retrieval.query",
  "public_chat.documents.read.scoped",
]);

export type AuthenticatedPrincipal =
  | {
    type: "session_user";
    userId: string;
  }
  | {
    type: "personal_api_credential";
    userId: string;
    credentialId: string;
    role: WorkspaceMachineRole;
    workspaceId: string;
  }
  | {
    type: "service_account_credential";
    serviceAccountId: string;
    credentialId: string;
    role: WorkspaceMachineRole;
    workspaceId: string;
  }
  | {
    type: "public_chat_session";
    role: PublicAccessRole;
    workspaceId: string;
    agentId?: string | null;
    publicSessionId: string;
  };

interface WorkspaceGrantSummary {
  workspaceId: string;
  userId: string;
  role: WorkspaceGrantRole;
  createdAt: string;
  updatedAt: string;
}

/** A narrow outbound signal; account access never learns credential persistence. */
interface PersonalCredentialTenureTerminationPort {
  endMembership(input: { accountId: string; membershipId: string; actorUserId?: string | null }): Promise<void>;
}

const roleRank: Record<AccountMembershipRole, number> = {
  member: 1,
  admin: 2,
  owner: 3,
};

const grantRank: Record<WorkspaceGrantRole, number> = {
  member: 1,
  admin: 2,
};

/** A workspace grant can only raise a member's role on that workspace, never lower it. */
const effectiveWorkspaceRole = (
  accountRole: AccountMembershipRole,
  grant: Pick<WorkspaceGrantRecord, "role"> | null,
): AccountMembershipRole => {
  if (!grant) {
    return accountRole;
  }
  const effectiveRank = Math.max(roleRank[accountRole], grantRank[grant.role]);
  if (effectiveRank >= roleRank.owner) {
    return "owner";
  }
  if (effectiveRank >= roleRank.admin) {
    return "admin";
  }
  return "member";
};

/**
 * Whether a teammate whose effective role on a workspace is `role` holds `permission` there: the
 * one rule every authorization by role goes through, exported for a caller that already holds the
 * role a check resolved.
 */
export const workspaceRoleAllows = (role: AccountMembershipRole, permission: Permission): boolean => {
  if (permission.startsWith("public_chat.")) {
    return false;
  }

  if (role === "owner") {
    return true;
  }

  if (role === "admin") {
    return permission !== "account.membership.remove"
      && permission !== "account.organization.delete";
  }

  return [
    "workspace.summary.read",
    "workspace.chat.use",
    "workspace.conversation.takeover",
    "workspace.retrieval.query",
    "workspace.history.read",
    "workspace.events.read",
    "workspace.event_subscriptions.manage",
    "workspace.skills.read",
    "workspace.agents.read",
    "workspace.agents.manage",
    "workspace.settings.manage",
    "workspace.settings.read",
    "workspace.api_access.personal.manage",
    "workspace.documents.manage",
    "workspace.documents.read",
  ].includes(permission);
};

/** A permission decision, and the effective role it was made by when the caller is a teammate. */
interface PermissionDecision {
  allowed: boolean;
  role: AccountMembershipRole | null;
}

/** Whether a workspace belongs to an account: the workspaces repository answers with the workspace, or null. */
interface AccountWorkspaceLookup {
  findByIdAndAccountId(workspaceId: string, accountId: string): Promise<{ id: string } | null>;
}

export class AccountAccessService {
  constructor(
    private readonly membershipRepository: AccountMembershipRepositoryPort,
    private readonly auditService: AuditService,
    private readonly workspaceGrantRepository?: WorkspaceGrantRepositoryPort,
    private readonly workspaceRepository?: AccountWorkspaceLookup,
    private readonly personalCredentialTenureTermination?: PersonalCredentialTenureTerminationPort,
    private readonly personalCredentialLifecycle?: Pick<PersonalCredentialLifecyclePort, "removeMembership">,
  ) {}

  async findActiveMembership(accountId: string, userId: string): Promise<AccountMembershipRecord | null> {
    return this.membershipRepository.findActiveByAccountAndUser(accountId, userId);
  }

  async requireActiveMembership(accountId: string, userId: string): Promise<AccountMembershipRecord> {
    const membership = await this.findActiveMembership(accountId, userId);
    if (!membership) {
      throw unauthorized("Active account membership is required");
    }

    return membership;
  }

  async resolveLoginAccount(userId: string, preferredAccountId?: string | null): Promise<AccountMembershipRecord> {
    const memberships = await this.membershipRepository.listActiveByUser(userId);
    if (memberships.length === 0) {
      throw unauthorized("No active account membership found");
    }

    if (preferredAccountId) {
      const preferredMembership = memberships.find((membership) => membership.accountId === preferredAccountId);
      if (preferredMembership) {
        return preferredMembership;
      }
    }

    return memberships.at(-1)!;
  }

  async listAccountUsers(accountId: string): Promise<AccountMembershipUserRecord[]> {
    return this.membershipRepository.listActiveByAccount(accountId);
  }

  /** One active member of the account with their user, or null when the user is not one. */
  async findAccountUser(accountId: string, userId: string): Promise<AccountMembershipUserRecord | null> {
    return this.membershipRepository.findActiveUserByAccountAndUser(accountId, userId);
  }

  /**
   * The account's active members whose user is not disabled and who hold `permission` on the
   * workspace, with the same role and grant rules as {@link hasPermission}. One membership read and
   * one grant read however many members there are.
   */
  async listMembersWithWorkspacePermission(input: {
    accountId: string;
    workspaceId: string;
    permission: AccountPermission;
  }): Promise<AccountMembershipUserRecord[]> {
    const [members, grants] = await Promise.all([
      this.membershipRepository.listActiveByAccount(input.accountId),
      this.workspaceGrantRepository?.listByWorkspace(input.workspaceId) ?? Promise.resolve([]),
    ]);
    const grantByUser = new Map(grants.map((grant) => [grant.userId, grant]));
    return members.filter((member) => member.disabledAt === null
      && workspaceRoleAllows(effectiveWorkspaceRole(member.role, grantByUser.get(member.userId) ?? null), input.permission));
  }

  async listWorkspaceGrants(accountId: string): Promise<WorkspaceGrantSummary[]> {
    if (!this.workspaceGrantRepository) {
      return [];
    }

    const grants = await this.workspaceGrantRepository.listByAccount(accountId);
    return grants.map((grant) => ({
      workspaceId: grant.workspaceId,
      userId: grant.userId,
      role: grant.role,
      createdAt: grant.createdAt.toISOString(),
      updatedAt: grant.updatedAt.toISOString(),
    }));
  }

  async listUserMemberships(userId: string): Promise<AccountMembershipRecord[]> {
    return this.membershipRepository.listActiveByUser(userId);
  }

  async ensureMembership(params: {
    accountId: string;
    userId: string;
    role: AccountMembershipRole;
  }): Promise<AccountMembershipRecord> {
    const existing = await this.membershipRepository.findActiveByAccountAndUser(params.accountId, params.userId);
    if (existing) {
      return existing;
    }

    return this.membershipRepository.create(params);
  }

  async removeMembershipIfExists(accountId: string, userId: string): Promise<void> {
    const membership = await this.membershipRepository.findActiveByAccountAndUser(accountId, userId);
    if (membership) {
      if (this.personalCredentialLifecycle) {
        await this.personalCredentialLifecycle.removeMembership({
          accountId,
          membershipId: membership.id,
          userId: membership.userId,
        });
        return;
      }
      await this.personalCredentialTenureTermination?.endMembership({ accountId, membershipId: membership.id });
      await this.membershipRepository.deleteById(membership.id);
    }
  }

  async requireMembershipById(id: string): Promise<AccountMembershipRecord> {
    const membership = await this.membershipRepository.findById(id);
    if (!membership || membership.status !== "active") {
      throw notFound("Membership not found");
    }

    return membership;
  }

  /** Named tenure lookup for credentials bound to one uninterrupted membership. */
  async findActiveMembershipById(id: string): Promise<AccountMembershipRecord | null> {
    const membership = await this.membershipRepository.findById(id);
    return membership?.status === "active" ? membership : null;
  }

  async removeUserAccess(input: {
    accountId: string;
    actorUserId: string;
    membershipId: string;
  }): Promise<void> {
    await this.requireActiveMembership(input.accountId, input.actorUserId);
    const targetMembership = await this.requireMembershipById(input.membershipId);

    if (targetMembership.accountId !== input.accountId) {
      throw notFound("Membership not found");
    }

    if (!(await this.hasPermission({
      accountId: input.accountId,
      userId: input.actorUserId,
      permission: "account.membership.remove",
    }))) {
      await this.auditService.record({
        accountId: input.accountId,
        eventType: "account.membership.remove",
        eventStatus: "failure",
        metadata: {
          actorUserId: input.actorUserId,
          targetMembershipId: input.membershipId,
          reason: "actor_not_owner",
        },
      });
      throw forbidden("Only account owners can remove user access");
    }

    if (targetMembership.userId === input.actorUserId) {
      await this.auditService.record({
        accountId: input.accountId,
        eventType: "account.membership.remove",
        eventStatus: "failure",
        metadata: {
          actorUserId: input.actorUserId,
          targetMembershipId: input.membershipId,
          reason: "self_removal_forbidden",
        },
      });
      throw conflict("Account owners cannot remove their own access");
    }

    if (targetMembership.role === "owner") {
      await this.auditService.record({
        accountId: input.accountId,
        eventType: "account.membership.remove",
        eventStatus: "failure",
        metadata: {
          actorUserId: input.actorUserId,
          targetMembershipId: input.membershipId,
          reason: "owner_removal_forbidden",
        },
      });
      throw conflict("Owner access cannot be removed");
    }

    const auditEvent = transactionalLifecycleAuditEvent({
      accountId: input.accountId,
      eventType: "account.membership.remove",
      eventStatus: "success",
      metadata: {
        actorUserId: input.actorUserId,
        removedUserId: targetMembership.userId,
        targetMembershipId: targetMembership.id,
      },
    });
    if (this.personalCredentialLifecycle) {
      const removed = await this.personalCredentialLifecycle.removeMembership({
        accountId: input.accountId,
        membershipId: targetMembership.id,
        userId: targetMembership.userId,
        actorUserId: input.actorUserId,
        auditEvent,
      });
      if (!removed) throw notFound("Membership not found");
      this.auditService.logRecorded?.(auditEvent);
      return;
    }
    if (this.workspaceGrantRepository) {
      await this.workspaceGrantRepository.deleteByAccountAndUser(input.accountId, targetMembership.userId);
    }
    await this.personalCredentialTenureTermination?.endMembership({
      accountId: input.accountId,
      membershipId: targetMembership.id,
      actorUserId: input.actorUserId,
    });
    await this.membershipRepository.deleteById(targetMembership.id);
    await this.auditService.record(auditEvent);
  }

  async updateMembershipRole(input: {
    accountId: string;
    actorUserId: string;
    membershipId: string;
    role: Exclude<AccountMembershipRole, "owner">;
  }): Promise<AccountMembershipUserRecord> {
    await this.requirePermission({
      accountId: input.accountId,
      userId: input.actorUserId,
      permission: "account.membership.role.update",
    });
    const targetMembership = await this.requireMembershipById(input.membershipId);
    if (targetMembership.accountId !== input.accountId) {
      throw notFound("Membership not found");
    }
    if (targetMembership.userId === input.actorUserId) {
      throw conflict("Users cannot change their own role");
    }
    if (targetMembership.role === "owner") {
      throw conflict("Owner roles cannot be changed in this release");
    }
    const updated = await this.membershipRepository.updateRole(targetMembership.id, input.role);
    await this.auditService.record({
      accountId: input.accountId,
      eventType: "account.membership.role.update",
      eventStatus: "success",
      metadata: {
        actorUserId: input.actorUserId,
        targetMembershipId: input.membershipId,
        previousRole: targetMembership.role,
        role: input.role,
      },
    });

    return updated;
  }

  async setWorkspaceGrant(input: {
    accountId: string;
    actorUserId: string;
    workspaceId: string;
    userId: string;
    role: WorkspaceGrantRole;
  }): Promise<WorkspaceGrantRecord> {
    if (!this.workspaceGrantRepository) {
      throw new Error("Workspace grant repository is not configured");
    }
    await this.requireWorkspaceInAccount(input.accountId, input.workspaceId);
    await this.requirePermission({
      accountId: input.accountId,
      userId: input.actorUserId,
      permission: "account.membership.role.update",
      workspaceId: input.workspaceId,
    });
    if (input.userId === input.actorUserId) {
      throw conflict("Users cannot change their own workspace access");
    }
    const targetMembership = await this.requireActiveMembership(input.accountId, input.userId);
    const grant = await this.workspaceGrantRepository.upsert({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      userId: targetMembership.userId,
      role: input.role,
    });
    await this.auditService.record({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      eventType: "workspace.grant.update",
      eventStatus: "success",
      metadata: {
        actorUserId: input.actorUserId,
        userId: input.userId,
        role: input.role,
      },
    });

    return grant;
  }

  async removeWorkspaceGrant(input: {
    accountId: string;
    actorUserId: string;
    workspaceId: string;
    userId: string;
  }): Promise<void> {
    if (!this.workspaceGrantRepository) {
      return;
    }
    await this.requireWorkspaceInAccount(input.accountId, input.workspaceId);
    await this.requirePermission({
      accountId: input.accountId,
      userId: input.actorUserId,
      permission: "account.membership.role.update",
      workspaceId: input.workspaceId,
    });
    if (input.userId === input.actorUserId) {
      throw conflict("Users cannot change their own workspace access");
    }
    await this.requireActiveMembership(input.accountId, input.userId);
    await this.workspaceGrantRepository.deleteByWorkspaceAndUser(input.workspaceId, input.accountId, input.userId);
    await this.auditService.record({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      eventType: "workspace.grant.remove",
      eventStatus: "success",
      metadata: {
        actorUserId: input.actorUserId,
        userId: input.userId,
      },
    });
  }

  /**
   * Refuses a caller without `permission`. Returns the teammate's effective role on `workspaceId`
   * (their account role without one) that allowed it, so a request can weigh further permissions
   * by {@link workspaceRoleAllows} without resolving the role again; null for a credential or
   * public session, whose permissions come with the principal.
   */
  async requirePermission(input: {
    accountId?: string;
    userId?: string | null;
    principal?: AuthenticatedPrincipal | null;
    permission: Permission;
    workspaceId?: string | null;
  }): Promise<AccountMembershipRole | null> {
    if (
      input.principal?.type !== "public_chat_session" &&
      input.workspaceId &&
      input.accountId &&
      !(await this.workspaceBelongsToAccount(input.accountId, input.workspaceId))
    ) {
      throw notFound("Workspace not found");
    }

    const decision = await this.decidePermission(input);
    if (decision.allowed) {
      return decision.role;
    }

    await this.auditService.record({
      accountId: input.accountId,
      workspaceId: input.workspaceId ?? undefined,
      eventType: "authorization.permission",
      eventStatus: "failure",
      metadata: {
        userId: input.userId ?? null,
        principalType: input.principal?.type ?? null,
        permission: input.permission,
        reason: "permission_denied",
      },
    });
    throw forbidden("You do not have permission to perform this action");
  }

  async hasPermission(input: {
    accountId?: string;
    userId?: string | null;
    principal?: AuthenticatedPrincipal | null;
    permission: Permission;
    workspaceId?: string | null;
  }): Promise<boolean> {
    return (await this.decidePermission(input)).allowed;
  }

  private async decidePermission(input: {
    accountId?: string;
    userId?: string | null;
    principal?: AuthenticatedPrincipal | null;
    permission: Permission;
    workspaceId?: string | null;
  }): Promise<PermissionDecision> {
    if (input.principal?.type === "public_chat_session") {
      return { allowed: this.principalRoleAllows(input.principal.role, input.permission), role: null };
    }

    if (this.isMachinePrincipal(input.principal)) {
      return {
        allowed: input.workspaceId === input.principal.workspaceId
          && this.principalRoleAllows(input.principal.role, input.permission),
        role: null,
      };
    }

    const userId = input.principal?.type === "session_user" ? input.principal.userId : input.userId;
    if (!userId || !input.accountId) {
      return { allowed: false, role: null };
    }

    const membership = await this.findActiveMembership(input.accountId, userId);
    if (!membership) {
      return { allowed: false, role: null };
    }

    const effectiveRole = input.workspaceId
      ? await this.resolveEffectiveWorkspaceRole(membership, input.workspaceId)
      : membership.role;
    return { allowed: workspaceRoleAllows(effectiveRole, input.permission), role: effectiveRole };
  }

  /** Resolve one effective role, then evaluate the whole all-of vector against that snapshot. */
  async hasAllWorkspacePermissions(input: {
    accountId?: string;
    userId?: string | null;
    principal?: AuthenticatedPrincipal | null;
    workspaceId?: string | null;
    permissions: readonly AccountPermission[];
  }): Promise<boolean> {
    if (input.permissions.length === 0) return true;
    if (input.principal?.type === "public_chat_session") return false;
    const principal = input.principal;
    if (this.isMachinePrincipal(principal)) {
      return input.permissions.every((permission) => this.tokenRoleAllows(principal.role, permission));
    }
    const userId = input.principal?.type === "session_user" ? input.principal.userId : input.userId;
    if (!userId || !input.accountId) return false;
    const membership = await this.findActiveMembership(input.accountId, userId);
    if (!membership) return false;
    const effectiveRole = input.workspaceId
      ? await this.resolveEffectiveWorkspaceRole(membership, input.workspaceId)
      : membership.role;
    return input.permissions.every((permission) => workspaceRoleAllows(effectiveRole, permission));
  }

  /** The single production role authority for consumers that need an exhaustive permission vector. */
  permissionsForWorkspaceRole(
    role: AccountMembershipRole,
    candidates: readonly AccountPermission[],
  ): ReadonlySet<AccountPermission> {
    return new Set(candidates.filter((permission) => workspaceRoleAllows(role, permission)));
  }

  async resolveWorkspaceRole(input: {
    accountId?: string;
    userId?: string | null;
    principal?: {
      type: string;
      role?: WorkspaceMachineRole | PublicAccessRole;
      userId?: string;
      workspaceId?: string;
    } | null;
    workspaceId: string;
  }): Promise<AccountMembershipRole | null> {
    if (this.isMachinePrincipal(input.principal)) {
      if (input.principal.workspaceId !== input.workspaceId) {
        return null;
      }
      return input.principal.role === "admin" || input.principal.role === "member"
        ? input.principal.role
        : null;
    }
    if (input.principal?.type === "public_chat_session") {
      return null;
    }

    const userId = input.principal?.type === "session_user" ? input.principal.userId : input.userId;
    if (!input.accountId || !userId) {
      return null;
    }

    const membership = await this.findActiveMembership(input.accountId, userId);
    if (!membership) {
      return null;
    }

    return this.resolveEffectiveWorkspaceRole(membership, input.workspaceId);
  }

  private async resolveEffectiveWorkspaceRole(
    membership: AccountMembershipRecord,
    workspaceId: string,
  ): Promise<AccountMembershipRole> {
    if (!this.workspaceGrantRepository) {
      return membership.role;
    }

    const grant = await this.workspaceGrantRepository.findByWorkspaceAndUser(workspaceId, membership.userId);
    return effectiveWorkspaceRole(membership.role, grant);
  }

  private async requireWorkspaceInAccount(accountId: string, workspaceId: string): Promise<void> {
    if (!(await this.workspaceBelongsToAccount(accountId, workspaceId))) {
      throw notFound("Workspace not found");
    }
  }

  private async workspaceBelongsToAccount(accountId: string, workspaceId: string): Promise<boolean> {
    if (!this.workspaceRepository) {
      return true;
    }

    return Boolean(await this.workspaceRepository.findByIdAndAccountId(workspaceId, accountId));
  }

  private principalRoleAllows(role: PrincipalAccessRole, permission: Permission): boolean {
    if (role === "public") {
      return PUBLIC_CHAT_PERMISSIONS.has(permission as PublicChatPermission);
    }
    if (role === "agent") {
      return AGENT_CONVERSE_PERMISSIONS.has(permission as PublicChatPermission);
    }

    return this.tokenRoleAllows(role, permission);
  }

  private tokenRoleAllows(role: WorkspaceMachineRole, permission: Permission): boolean {
    if (!permission.startsWith("workspace.")) {
      return false;
    }

    return workspaceRoleAllows(role, permission);
  }

  private isMachinePrincipal(principal: { type: string; role?: WorkspaceMachineRole | PublicAccessRole; workspaceId?: string } | null | undefined): principal is { type: string; role: WorkspaceMachineRole; workspaceId: string } {
    return principal?.type === "personal_api_credential"
      || principal?.type === "service_account_credential";
  }

}
