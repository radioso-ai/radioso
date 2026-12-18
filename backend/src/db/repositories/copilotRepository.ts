import { randomUUID } from "node:crypto";

import { sql } from "kysely";

import type { Db } from "../../shared/infra/kysely/types.js";
import { nowMinusSeconds } from "../../shared/infra/kysely/sqlHelpers.js";
import type { CopilotConversation, CopilotMcpProposalRecoveryPort, CopilotMessage, CopilotProposal, CopilotProposalApplyClaimGuard, CopilotProposalCard, CopilotProposalClaim, CopilotProposalDraft, CopilotProposalEvidence, CopilotVersionedProposals, CopilotProposalTargetTypeSet, CopilotRepositoryPort, CopilotRetentionPort } from "../../modules/operatorCopilot/public.js";
import { presentProposalCard } from "../../modules/operatorCopilot/public.js";

interface CopilotConversationRow { id: string; workspace_id: string; operator_user_id: string; title: string | null; status: string; created_at: Date; updated_at: Date; }
interface CopilotMessageRow { id: string; conversation_id: string; role: string; content: string; outcome: string | null; activity: unknown; created_at: Date; }
interface CopilotProposalRow { id: string; workspace_id: string; operator_user_id: string; conversation_id: string | null; operator_mcp_invocation_id: string | null; execution_invocation_id: string | null; message_id: string | null; target_type: string; target_ref: unknown; payload: unknown; version_token: string; evidence: unknown; review_digest: string | null; review_snapshot: unknown; expires_at: Date | null; confirmation_requirement: string | null; change_effect: unknown; approved_at: Date | null; approved_by_user_id: string | null; approval_digest: string | null; status: string; failure_reason: string | null; applied_ref: unknown; created_at: Date; updated_at: Date; }
interface RecoverableOperatorMcpInvocationRow { id: string; grant_id: string; workspace_id: string; user_id: string; operation_id: string | null; descriptor_name: string | null; input_digest: string; proof_consumed_at: Date | null; status: string; }
const conversationColumns = ["id", "workspace_id", "operator_user_id", "title", "status", "created_at", "updated_at"] as const;
const messageColumns = ["id", "conversation_id", "role", "content", "outcome", "activity", "created_at"] as const;
const proposalColumns = ["id", "workspace_id", "operator_user_id", "conversation_id", "operator_mcp_invocation_id", "execution_invocation_id", "message_id", "target_type", "target_ref", "payload", "version_token", "evidence", "review_digest", "review_snapshot", "expires_at", "confirmation_requirement", "change_effect", "approved_at", "approved_by_user_id", "approval_digest", "status", "failure_reason", "applied_ref", "created_at", "updated_at"] as const;
const narrowStatus = (status: string): CopilotConversation["status"] => (status === "running" ? "running" : "idle");
const narrowOutcome = (outcome: string | null): CopilotMessage["outcome"] | undefined =>
  outcome === "completed" || outcome === "budget_exhausted" || outcome === "failed" ? outcome : undefined;
const mapConversation = (row: CopilotConversationRow): CopilotConversation => ({ id: row.id, workspaceId: row.workspace_id, operatorUserId: row.operator_user_id, title: row.title, status: narrowStatus(row.status), createdAt: row.created_at, updatedAt: row.updated_at });
const mapMessage = (row: CopilotMessageRow): CopilotMessage => ({ id: row.id, conversationId: row.conversation_id, role: row.role === "copilot" ? "copilot" : "operator", content: row.content, ...(narrowOutcome(row.outcome) ? { outcome: narrowOutcome(row.outcome) } : {}), ...(Array.isArray(row.activity) ? { activity: row.activity as CopilotMessage["activity"] } : {}), createdAt: row.created_at });
/**
 * A stored type outside the deployment's assembled set has no adapter to read or apply it with.
 * Reading or claiming one proposal by id refuses it; a conversation's card list skips it instead
 * (see `listMessages`).
 */
const narrowTargetType = (targetType: string, targetTypes: CopilotProposalTargetTypeSet): CopilotProposal["targetType"] => {
  if (targetTypes.has(targetType)) return targetType;
  throw new Error(`Unknown copilot proposal target type: ${targetType}`);
};
const narrowProposalStatus = (status: string): CopilotProposal["status"] => status === "applied" || status === "dismissed" || status === "failed" || status === "stale" ? status : "pending";
const mapProposal = (row: CopilotProposalRow, targetTypes: CopilotProposalTargetTypeSet): CopilotProposal => ({ id: row.id, workspaceId: row.workspace_id, operatorUserId: row.operator_user_id, origin: row.conversation_id ? { type: "conversation", conversationId: row.conversation_id } : { type: "operator_mcp_invocation", invocationId: row.operator_mcp_invocation_id! }, conversationId: row.conversation_id, operatorMcpInvocationId: row.operator_mcp_invocation_id, executionInvocationId: row.execution_invocation_id, messageId: row.message_id, targetType: narrowTargetType(row.target_type, targetTypes), targetRef: row.target_ref, payload: row.payload, versionToken: row.version_token, evidence: narrowEvidence(row.evidence), reviewDigest: row.review_digest, reviewSnapshot: row.review_snapshot, expiresAt: row.expires_at, confirmationRequirement: row.confirmation_requirement === "conversation" || row.confirmation_requirement === "signed_in_approval" ? row.confirmation_requirement : null, changeEffect: row.change_effect as CopilotProposal["changeEffect"], approvedAt: row.approved_at, approvedByUserId: row.approved_by_user_id, approvalDigest: row.approval_digest, status: narrowProposalStatus(row.status), reason: row.failure_reason, appliedRef: row.applied_ref, createdAt: row.created_at, updatedAt: row.updated_at });
/** Stored as JSONB, so a row written before evidence existed reads as unmeasured, not as empty. */
const narrowEvidence = (value: unknown): CopilotProposalEvidence | null => {
  const record = asRecord(value);
  return Array.isArray(record.cases) ? { cases: record.cases as CopilotProposalEvidence["cases"] } : null;
};
const asRecord = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Where `listMessages` reports a card it skipped. Join keys only: never a payload or a target ref. */
interface CopilotRepositoryWarningLog {
  warn(fields: { proposalId: string; targetType: string }, message: string): void;
}

/** A target's proposals in a conversation at one version, any status. */
const proposalsAtVersion = (db: Db, input: Parameters<CopilotVersionedProposals["findLatestProposal"]>[0]) =>
  db.selectFrom("copilot_proposals").select(proposalColumns)
    .where("workspace_id", "=", input.workspaceId).where("operator_user_id", "=", input.operatorUserId)
    .where("conversation_id", "=", input.conversationId).where("target_type", "=", input.targetType)
    .where("version_token", "=", input.versionToken)
    .where(sql<boolean>`target_ref = ${JSON.stringify(input.targetRef)}::jsonb`);

const insertConversationProposal = async (db: Db, targetTypes: CopilotProposalTargetTypeSet, input: CopilotProposalDraft, conversationId: string): Promise<CopilotProposal> => {
  const row = await db.insertInto("copilot_proposals").values({
    id: randomUUID(),
    workspace_id: input.workspaceId,
    operator_user_id: input.operatorUserId,
    conversation_id: conversationId,
    operator_mcp_invocation_id: null,
    target_type: input.targetType,
    target_ref: JSON.stringify(input.targetRef),
    payload: JSON.stringify(input.payload),
    version_token: input.versionToken,
    evidence: input.evidence ? JSON.stringify(input.evidence) : null,
    review_digest: input.reviewDigest ?? null,
    review_snapshot: input.reviewSnapshot ? JSON.stringify(input.reviewSnapshot) : null,
    expires_at: input.expiresAt ?? null,
    confirmation_requirement: input.confirmationRequirement ?? null,
    change_effect: input.changeEffect ? JSON.stringify(input.changeEffect) : null,
  }).returning(proposalColumns).executeTakeFirstOrThrow();
  return mapProposal(row, targetTypes);
};

export class CopilotRepository implements CopilotRepositoryPort, CopilotVersionedProposals, CopilotRetentionPort, CopilotMcpProposalRecoveryPort {
  constructor(
    private readonly db: Db,
    /** The deployment's assembled set, so a contributed target type reads back like a first-party one. */
    private readonly targetTypes: CopilotProposalTargetTypeSet,
    /** Absent for a repository opened inside another unit of work, which never lists a conversation. */
    private readonly log?: CopilotRepositoryWarningLog,
  ) {}
  async createConversation(input: { workspaceId: string; operatorUserId: string; title: string | null }): Promise<CopilotConversation> { const row = await this.db.insertInto("copilot_conversations").values({ id: randomUUID(), workspace_id: input.workspaceId, operator_user_id: input.operatorUserId, title: input.title }).returning(conversationColumns).executeTakeFirstOrThrow(); return mapConversation(row); }
  async findConversation(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<CopilotConversation | null> { const row = await this.db.selectFrom("copilot_conversations").select(conversationColumns).where("id", "=", input.id).where("workspace_id", "=", input.workspaceId).where("operator_user_id", "=", input.operatorUserId).executeTakeFirst(); return row ? mapConversation(row) : null; }
  async listConversations(input: { workspaceId: string; operatorUserId: string }): Promise<ReadonlyArray<CopilotConversation>> { return (await this.db.selectFrom("copilot_conversations").select(conversationColumns).where("workspace_id", "=", input.workspaceId).where("operator_user_id", "=", input.operatorUserId).orderBy("updated_at", "desc").execute()).map(mapConversation); }
  /**
   * Deletes by id from a bounded, ordered subquery rather than by predicate: an unqualified
   * `DELETE ... WHERE updated_at < cutoff` locks every matching row in one statement, and the
   * first sweep after this ships is the largest one the deployment will ever run.
   *
   * The cutoff is repeated on the outer delete, not left to the subquery. The subquery chooses
   * which rows this batch considers; the predicate is the policy, and Postgres rechecks the outer
   * qual against the current row version when a concurrent transaction updated it. Without the
   * repeat, an operator who resumed a long-idle conversation in the moment between the subquery's
   * snapshot and the delete acquiring its row lock would have it deleted mid-turn, taking its
   * messages and proposals with it.
   */
  async deleteConversationsUpdatedBefore(input: { cutoff: Date; limit: number }): Promise<number> {
    const result = await this.db
      .deleteFrom("copilot_conversations")
      .where("updated_at", "<", input.cutoff)
      .where("id", "in", (eb) => eb
        .selectFrom("copilot_conversations")
        .select("id")
        .where("updated_at", "<", input.cutoff)
        .orderBy("updated_at", "asc")
        .limit(input.limit))
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }
  async deleteExpiredOperatorMcpRecords(input: { now: Date; limit: number }): Promise<number> {
    if (!Number.isInteger(input.limit) || input.limit < 1) throw new Error("retention limit must be a positive integer");
    return this.db.transaction().execute(async (trx) => {
      const selected = await sql<{ id: string }>`
        SELECT id
        FROM operator_mcp_invocations
        WHERE retained_until < ${input.now}
        ORDER BY retained_until ASC, id ASC
        LIMIT ${input.limit}
        FOR UPDATE SKIP LOCKED
      `.execute(trx);
      const ids = selected.rows.map((row) => row.id);
      if (ids.length === 0) return 0;
      const idList = sql.join(ids.map((id) => sql`${id}`));

      await sql`
        UPDATE copilot_proposals
        SET status = 'stale', updated_at = ${input.now}
        WHERE operator_mcp_invocation_id IN (${idList}) AND status = 'pending'
      `.execute(trx);
      await sql`
        DELETE FROM copilot_replay_evidence AS evidence
        WHERE evidence.operator_mcp_invocation_id IN (${idList})
          AND (
            evidence.proposal_id IS NULL
            OR EXISTS (
              SELECT 1 FROM copilot_proposals AS proposal
              WHERE proposal.id = evidence.proposal_id AND proposal.status <> 'pending'
            )
          )
      `.execute(trx);
      await sql`
        DELETE FROM copilot_proposals
        WHERE operator_mcp_invocation_id IN (${idList}) AND status <> 'pending'
      `.execute(trx);
      const deleted = await sql<{ id: string }>`
        DELETE FROM operator_mcp_invocations AS invocation
        WHERE invocation.id IN (${idList})
          AND NOT EXISTS (
            SELECT 1 FROM copilot_proposals AS proposal
            WHERE proposal.operator_mcp_invocation_id = invocation.id
          )
          AND NOT EXISTS (
            SELECT 1 FROM copilot_replay_evidence AS evidence
            WHERE evidence.operator_mcp_invocation_id = invocation.id
          )
        RETURNING invocation.id
      `.execute(trx);
      return deleted.rows.length;
    });
  }
  async deleteConversation(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<boolean> { const result = await this.db.deleteFrom("copilot_conversations").where("id", "=", input.id).where("workspace_id", "=", input.workspaceId).where("operator_user_id", "=", input.operatorUserId).executeTakeFirst(); return Number(result.numDeletedRows) > 0; }
  async createMessage(input: Omit<CopilotMessage, "id" | "createdAt">): Promise<CopilotMessage> { const row = await this.db.insertInto("copilot_messages").values({ id: randomUUID(), conversation_id: input.conversationId, role: input.role, content: input.content, outcome: input.outcome ?? null, activity: input.activity ? JSON.stringify(input.activity) : null }).returning(messageColumns).executeTakeFirstOrThrow(); return mapMessage(row); }
  /**
   * A card whose target type the deployment no longer knows is left out rather than failing the
   * whole conversation. That happens once a contributing module is removed or renamed, after a
   * rollback, or while the previous revision still serves during a rollout; the conversation, the
   * transcript a new turn reads, and every other card stay readable.
   */
  async listMessages(input: { conversationId: string }): Promise<ReadonlyArray<CopilotMessage>> {
    const [messages, proposals] = await Promise.all([this.db.selectFrom("copilot_messages").select(messageColumns).where("conversation_id", "=", input.conversationId).orderBy("created_at", "asc").execute(), this.db.selectFrom("copilot_proposals").select(proposalColumns).where("conversation_id", "=", input.conversationId).where("message_id", "is not", null).orderBy("created_at", "asc").execute()]);
    const cardsByMessage = new Map<string, CopilotProposalCard[]>();
    for (const row of proposals) {
      if (!this.targetTypes.has(row.target_type)) {
        this.log?.warn({ proposalId: row.id, targetType: row.target_type }, "copilot_proposal_card_skipped_unknown_target_type");
        continue;
      }
      const proposal = mapProposal(row, this.targetTypes);
      if (proposal.messageId) cardsByMessage.set(proposal.messageId, [...(cardsByMessage.get(proposal.messageId) ?? []), presentProposalCard(proposal)]);
    }
    return messages.map((row) => { const message = mapMessage(row); const cards = cardsByMessage.get(message.id); return cards ? { ...message, proposals: cards } : message; });
  }
  async acquireTurn(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<CopilotConversation | "running" | null> { const conversation = await this.findConversation(input); if (!conversation) return null; if (conversation.status === "running") return "running"; const row = await this.db.updateTable("copilot_conversations").set({ status: "running", updated_at: new Date() }).where("id", "=", input.id).where("workspace_id", "=", input.workspaceId).where("operator_user_id", "=", input.operatorUserId).where("status", "=", "idle").returning(conversationColumns).executeTakeFirst(); return row ? mapConversation(row) : "running"; }
  async finishTurn(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<void> { await this.db.updateTable("copilot_conversations").set({ status: "idle", updated_at: new Date() }).where("id", "=", input.id).where("workspace_id", "=", input.workspaceId).where("operator_user_id", "=", input.operatorUserId).execute(); }
  async createProposal(input: CopilotProposalDraft): Promise<CopilotProposal> {
    const origin = input.origin ?? { type: "conversation" as const, conversationId: input.conversationId };
    const id = randomUUID();
    if (origin.type === "operator_mcp_invocation") {
      const result = await sql<CopilotProposalRow>`
        WITH current_authorization AS (
          SELECT invocation.id
          FROM operator_mcp_invocations invocation
          JOIN operator_mcp_grants oauth_grant ON oauth_grant.id = invocation.grant_id
          JOIN operator_mcp_access_credentials credential ON credential.id = invocation.credential_id
          JOIN operator_mcp_clients client ON client.id = oauth_grant.client_id
          JOIN account_memberships membership ON membership.id = oauth_grant.membership_id
          JOIN users account_user ON account_user.id = oauth_grant.user_id
          JOIN operator_mcp_deployment_credential_state deployment ON deployment.resource = oauth_grant.resource
          WHERE invocation.id = ${origin.invocationId}
            AND invocation.workspace_id = ${input.workspaceId}
            AND invocation.user_id = ${input.operatorUserId}
            AND invocation.status = 'running'
            AND invocation.shape = 'propose'
            AND oauth_grant.status = 'active'
            AND oauth_grant.version = invocation.grant_version
            AND 'operator:propose' = ANY(oauth_grant.tool_scopes)
            AND membership.status = 'active'
            AND membership.id = oauth_grant.membership_id
            AND account_user.disabled_at IS NULL
            AND client.status = 'active'
            AND client.version = oauth_grant.client_version
            AND credential.grant_id = oauth_grant.id
            AND credential.issued_grant_version = oauth_grant.version
            AND credential.issued_client_version = oauth_grant.client_version
            AND credential.issued_client_metadata_snapshot_id = oauth_grant.client_metadata_snapshot_id
            AND credential.issued_credential_epoch = oauth_grant.credential_epoch
            AND credential.expires_at > NOW()
            AND deployment.credential_epoch = oauth_grant.credential_epoch
          FOR UPDATE OF invocation, oauth_grant, credential, client, membership, account_user, deployment
        )
        INSERT INTO copilot_proposals (
          id, workspace_id, operator_user_id, conversation_id, operator_mcp_invocation_id,
          target_type, target_ref, payload, version_token, evidence, review_digest, review_snapshot, expires_at, confirmation_requirement, change_effect
        )
        SELECT ${id}, ${input.workspaceId}, ${input.operatorUserId}, NULL, ${origin.invocationId},
          ${input.targetType}, ${JSON.stringify(input.targetRef)}::jsonb, ${JSON.stringify(input.payload)}::jsonb,
          ${input.versionToken}, ${input.evidence ? JSON.stringify(input.evidence) : null}::jsonb,
          ${input.reviewDigest ?? null}, ${input.reviewSnapshot ? JSON.stringify(input.reviewSnapshot) : null}::jsonb, ${input.expiresAt ?? null}, ${input.confirmationRequirement ?? null}, ${input.changeEffect ? JSON.stringify(input.changeEffect) : null}::jsonb
        FROM current_authorization
        RETURNING *
      `.execute(this.db);
      const row = result.rows[0];
      if (!row) throw new Error("Operator MCP proposal authorization is no longer current");
      return mapProposal(row, this.targetTypes);
    }
    return insertConversationProposal(this.db, this.targetTypes, input, origin.conversationId);
  }
  async recoverOperatorMcpProposal(input: Parameters<CopilotMcpProposalRecoveryPort["recoverOperatorMcpProposal"]>[0]): ReturnType<CopilotMcpProposalRecoveryPort["recoverOperatorMcpProposal"]> {
    return this.db.transaction().execute(async (trx) => {
      // createProposal locks this same invocation before inserting. Taking that lock first makes
      // "proposal exists" versus "safe to release" an atomic decision across backend replicas.
      const selected = await sql<RecoverableOperatorMcpInvocationRow>`
        SELECT id, grant_id, workspace_id, user_id, operation_id, descriptor_name, input_digest,
          proof_consumed_at, status
        FROM operator_mcp_invocations
        WHERE id = ${input.invocationId}
        FOR UPDATE
      `.execute(trx);
      const invocation = selected.rows[0];
      if (!invocation
        || invocation.grant_id !== input.grantId
        || invocation.workspace_id !== input.workspaceId
        || invocation.user_id !== input.operatorUserId
        || invocation.operation_id !== input.operationId
        || invocation.descriptor_name !== input.descriptorName
        || invocation.input_digest !== input.inputDigest) {
        return { status: "conflict" as const };
      }

      const proposals = await sql<CopilotProposalRow>`
        SELECT ${sql.join(proposalColumns.map((column) => sql.ref(column)))}
        FROM copilot_proposals
        WHERE operator_mcp_invocation_id = ${input.invocationId}
          AND workspace_id = ${input.workspaceId}
          AND operator_user_id = ${input.operatorUserId}
        LIMIT 2
      `.execute(trx);
      if (proposals.rows.length === 1) {
        return { status: "recovered" as const, proposal: mapProposal(proposals.rows[0], this.targetTypes) };
      }
      if (proposals.rows.length > 1) return { status: "conflict" as const };
      if (invocation.status !== "admitted" && invocation.status !== "running") {
        return { status: "retry_prepare" as const };
      }
      if (!invocation.proof_consumed_at) return { status: "conflict" as const };
      if (new Date(invocation.proof_consumed_at).getTime() > input.staleBefore.getTime()) {
        return { status: "in_progress" as const };
      }

      await sql`
        UPDATE operator_mcp_invocations
        SET status = 'refused', safe_outcome_code = 'abandoned_before_effect',
          budget_reserved_at = NULL, completed_at = ${input.now}
        WHERE id = ${input.invocationId} AND status IN ('admitted', 'running')
      `.execute(trx);
      return { status: "retry_prepare" as const };
    });
  }
  async findLatestProposal(input: Parameters<CopilotVersionedProposals["findLatestProposal"]>[0]): Promise<CopilotProposal | null> {
    const row = await proposalsAtVersion(this.db, input).orderBy("created_at", "desc").executeTakeFirst();
    return row ? mapProposal(row, this.targetTypes) : null;
  }
  async createProposalUnlessPending(input: Parameters<CopilotVersionedProposals["createProposalUnlessPending"]>[0]): ReturnType<CopilotVersionedProposals["createProposalUnlessPending"]> {
    return this.db.transaction().execute(async (trx) => {
      // Held to the commit, so a second caller reads the proposal the first one inserted. No unique index stands in for it.
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`copilot_proposal_target:${input.targetType}:`} || ${JSON.stringify(input.targetRef)}::jsonb::text, 0))`.execute(trx);
      const pending = await proposalsAtVersion(trx, input).where("status", "=", "pending").orderBy("created_at", "desc").executeTakeFirst();
      if (pending) return { proposal: mapProposal(pending, this.targetTypes), created: false };
      return { proposal: await insertConversationProposal(trx, this.targetTypes, input, input.conversationId), created: true };
    });
  }
  async findProposal(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<CopilotProposal | null> { const row = await this.db.selectFrom("copilot_proposals").select(proposalColumns).where("id", "=", input.id).where("workspace_id", "=", input.workspaceId).where("operator_user_id", "=", input.operatorUserId).executeTakeFirst(); return row ? mapProposal(row, this.targetTypes) : null; }
  async findMcpReviewedProposal(input: { id: string; workspaceId: string; operatorUserId: string; grantId: string; clientId: string }): Promise<CopilotProposal | null> {
    const result = await sql<CopilotProposalRow>`
      SELECT ${sql.join(proposalColumns.map((column) => sql.ref(`proposal.${column}`)))}
      FROM copilot_proposals AS proposal
      JOIN operator_mcp_invocations AS preparation ON preparation.id = proposal.operator_mcp_invocation_id
      WHERE proposal.id = ${input.id}
        AND proposal.workspace_id = ${input.workspaceId}
        AND proposal.operator_user_id = ${input.operatorUserId}
        AND preparation.grant_id = ${input.grantId}
        AND preparation.client_id = ${input.clientId}
        AND proposal.review_digest IS NOT NULL
      LIMIT 1
    `.execute(this.db);
    return result.rows[0] ? mapProposal(result.rows[0], this.targetTypes) : null;
  }
  async findProposalWorkspace(input: { id: string; accountId: string; operatorUserId: string }): Promise<string | null> {
    const row = await this.db
      .selectFrom("copilot_proposals as proposal")
      .innerJoin("workspaces as workspace", "workspace.id", "proposal.workspace_id")
      .select("proposal.workspace_id as workspace_id")
      .where("proposal.id", "=", input.id)
      .where("proposal.operator_user_id", "=", input.operatorUserId)
      .where("workspace.account_id", "=", input.accountId)
      .executeTakeFirst();
    return row?.workspace_id ?? null;
  }
  async findProposalWorkspaceInAnotherMemberAccount(input: { id: string; accountId: string; operatorUserId: string }): Promise<{ workspaceId: string; accountId: string; accountName: string } | null> {
    const row = await this.db
      .selectFrom("copilot_proposals as proposal")
      .innerJoin("workspaces as workspace", "workspace.id", "proposal.workspace_id")
      .innerJoin("account_memberships as membership", (join) => join
        .onRef("membership.account_id", "=", "workspace.account_id")
        .on("membership.user_id", "=", input.operatorUserId)
        .on("membership.status", "=", "active"))
      .innerJoin("accounts as account", "account.id", "workspace.account_id")
      .select(["proposal.workspace_id as workspace_id", "workspace.account_id as account_id", "account.name as account_name"])
      .where("proposal.id", "=", input.id)
      .where("proposal.operator_user_id", "=", input.operatorUserId)
      .where("workspace.account_id", "!=", input.accountId)
      .executeTakeFirst();
    return row ? { workspaceId: row.workspace_id, accountId: row.account_id, accountName: row.account_name } : null;
  }
  /** A proposal stays on the first message that carried it, so one handed back again is not moved onto a later reply. */
  async attachProposalsToMessage(input: { proposalIds: ReadonlyArray<string>; messageId: string; conversationId: string }): Promise<void> { if (input.proposalIds.length === 0) return; await this.db.updateTable("copilot_proposals").set({ message_id: input.messageId, updated_at: new Date() }).where("id", "in", input.proposalIds).where("conversation_id", "=", input.conversationId).where("message_id", "is", null).execute(); }
  async updateProposalOutcome(input: { id: string; workspaceId: string; operatorUserId: string; status: CopilotProposal["status"]; appliedRef?: unknown; reason?: string | null; applyClaimGuard: CopilotProposalApplyClaimGuard }): Promise<CopilotProposal | null> {
    let query = this.db.updateTable("copilot_proposals")
      .set({ status: input.status, failure_reason: input.reason ?? null, applied_ref: input.appliedRef === undefined ? null : JSON.stringify(input.appliedRef), updated_at: new Date() })
      .where("id", "=", input.id)
      .where("workspace_id", "=", input.workspaceId)
      .where("operator_user_id", "=", input.operatorUserId)
      .where("status", "=", "pending");
    // `held` finalizes only the exact claim it was handed — a claim superseded by a later
    // recovery reclaim no longer matches, so a crashed writer's late finalize is a no-op rather
    // than a write on behalf of whichever attempt now holds the row. `free` (dismiss) must not
    // race an active apply, but a claim old enough to count as abandoned must not block it either.
    const applyClaimGuard = input.applyClaimGuard;
    query = applyClaimGuard.state === "held"
      ? query.where("apply_started_at", "=", applyClaimGuard.claimedAt)
      : query.where((eb) => eb.or([eb("apply_started_at", "is", null), eb("apply_started_at", "<=", nowMinusSeconds(applyClaimGuard.claimTtlSeconds))]));
    // A reviewed execution receipt may still reconcile with its owner after its lease expires.
    // Dismissal must never turn that uncertain effect into a cancellation; legacy cards have no
    // execution receipt and retain the established dashboard-dismiss behavior.
    if (input.status === "dismissed") query = query.where("execution_invocation_id", "is", null);
    const row = await query.returning(proposalColumns).executeTakeFirst();
    if (!row) return null;
    // Resolving a proposal — dismissing it, or finalizing an apply — is activity on its
    // conversation, and retention deletes by the conversation's own last-activity date. Without
    // this, an operator who cleared a stale proposal today would watch the thread it belongs to
    // disappear on the next sweep. Claiming an apply re-dates it too, so an apply lands here
    // already fresh and this is a harmless second touch.
    if (row.conversation_id) {
      await this.db.updateTable("copilot_conversations")
        .set({ updated_at: new Date() })
        .where("id", "=", row.conversation_id)
        .execute();
    }
    return mapProposal(row, this.targetTypes);
  }

  async cancelPendingProposal(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<CopilotProposal | null> {
    const row = await this.db.updateTable("copilot_proposals")
      .set({ status: "dismissed", failure_reason: null, applied_ref: null, updated_at: new Date() })
      .where("id", "=", input.id).where("workspace_id", "=", input.workspaceId).where("operator_user_id", "=", input.operatorUserId)
      .where("status", "=", "pending").where("apply_started_at", "is", null)
      // A receipt stays bound while an attempt under it may have landed, and only that receipt
      // can reconcile it; a proposal with no bound receipt has nothing in flight to cancel.
      .where("execution_invocation_id", "is", null)
      .returning(proposalColumns).executeTakeFirst();
    return row ? mapProposal(row, this.targetTypes) : null;
  }

  /**
   * The composition-owned authoring coordinator calls this on the same Kysely transaction as an
   * owner CAS. It intentionally knows only the generic receipt fence and safe reference, never
   * the routine graph it accompanies.
   *
   * The `claimedAt` fence already names the receipt's attempt: a reviewed claim and its denied
   * release move the proposal's start time and the receipt's attempt together, so only the attempt
   * holding the receipt still matches it.
   */
  async settleMcpAppliedOn(input: {
    readonly proposalId: string;
    readonly executionInvocationId: string;
    readonly workspaceId: string;
    readonly operatorUserId: string;
    readonly claimedAt: Date;
    readonly appliedRef: unknown;
    readonly now: Date;
  }, db: Db): Promise<boolean> {
    const proposal = await db.updateTable("copilot_proposals")
      .set({ status: "applied", applied_ref: JSON.stringify(input.appliedRef), apply_started_at: null, updated_at: input.now })
      .where("id", "=", input.proposalId)
      .where("workspace_id", "=", input.workspaceId)
      .where("operator_user_id", "=", input.operatorUserId)
      .where("execution_invocation_id", "=", input.executionInvocationId)
      .where("status", "=", "pending")
      .where("apply_started_at", "=", input.claimedAt)
      .returning("id")
      .executeTakeFirst();
    if (!proposal) return false;
    const invocation = await db.updateTable("operator_mcp_invocations")
      .set({ status: "completed", safe_outcome_code: "completed", result_reference: input.proposalId, completed_at: input.now })
      .where("id", "=", input.executionInvocationId)
      .where("status", "in", ["admitted", "running"])
      .returning("id")
      .execute();
    if (invocation.length !== 1) throw new Error("reviewed_proposal_execution_receipt_conflict");
    return true;
  }

  /**
   * Claims a pending proposal for apply, refusing a concurrent claim while the current one is
   * still fresh. Also reclaims a claim older than `claimTtlSeconds` — a process that crashed
   * after claiming (before its write, or after it but before the outcome was recorded) leaves
   * exactly that: a claim timestamp nothing ever moves again. Recovery is the same relaxed
   * predicate for both crash windows, and `previousAttemptStartedAt` is what tells them apart
   * afterwards: set, an earlier attempt reached at least as far as claiming, and the service
   * refuses to retry an effect whose adapter cannot recognise its own first attempt.
   *
   * The read is locking and in the same transaction as the claim, so the value reported is the one
   * this claim actually replaced rather than whatever the row held a round trip earlier.
   *
   * `claimedAt` is a JS `Date` written as-is (not SQL `now()`), so it round-trips through
   * Postgres at the millisecond precision it started at — the exact value `updateProposalOutcome`
   * can later match against as a fencing token, with no truncation to reconcile.
   */
  async claimProposalApply(input: { id: string; workspaceId: string; operatorUserId: string; claimTtlSeconds: number }): Promise<CopilotProposalClaim | null> {
    const claimedAt = new Date();
    return this.db.transaction().execute(async (trx) => {
      const previous = await trx.selectFrom("copilot_proposals")
        .select("apply_started_at")
        .where("id", "=", input.id)
        .where("workspace_id", "=", input.workspaceId)
        .where("operator_user_id", "=", input.operatorUserId)
        .forUpdate()
        .executeTakeFirst();
      const row = await trx.updateTable("copilot_proposals")
        .set({ apply_started_at: claimedAt, updated_at: claimedAt })
        .where("id", "=", input.id)
        .where("workspace_id", "=", input.workspaceId)
        .where("operator_user_id", "=", input.operatorUserId)
        .where("status", "=", "pending")
        // The dashboard's generic claimant has no execution receipt. Do not let it take a
        // reviewed MCP lease even if a concurrent caller bypasses the service-level policy.
        .where((eb) => eb.or([
          eb("operator_mcp_invocation_id", "is", null),
          eb.and([eb("review_digest", "is", null), eb("execution_invocation_id", "is", null)]),
        ]))
        .where((eb) => eb.or([eb("apply_started_at", "is", null), eb("apply_started_at", "<=", nowMinusSeconds(input.claimTtlSeconds))]))
        .returning(proposalColumns)
        .executeTakeFirst();
      if (!row) return null;
      // Applying is activity on the conversation, and re-dating it here is what keeps retention
      // from deleting the row mid-apply: the domain mutation happens after this transaction
      // commits, and the delete rechecks its cutoff against the current version of this row. In
      // the same transaction as the claim so the two cannot be observed apart.
      if (row.conversation_id) {
        await trx.updateTable("copilot_conversations")
          .set({ updated_at: claimedAt })
          .where("id", "=", row.conversation_id)
          .execute();
      }
      return { proposal: mapProposal(row, this.targetTypes), claimedAt, previousAttemptStartedAt: previous?.apply_started_at ?? null };
    });
  }

  /**
   * Hands back the exact claim this attempt was given, after a pre-mutation authorization denial,
   * leaving the row as the claim found it. Fenced the same way `updateProposalOutcome`'s `held`
   * guard is: a claim already superseded by a later TTL reclaim no longer matches, so a crashed
   * writer's late release cannot clear an unrelated, currently active claim. Restoring the earlier
   * start time also lets that earlier attempt, if it was only slow, still settle what it applied.
   *
   * A reviewed receipt stays bound only while an earlier attempt may have landed, because only
   * that receipt can reconcile it. With no such attempt the denied one changed nothing, so the
   * binding is dropped too; otherwise every later execution receipt would answer `not_prepared`
   * until the proposal expired.
   *
   * The receipt's attempt goes back to the request the claim took it from, in the same transaction,
   * so the attempt whose start time is restored can also record its own outcome on the receipt.
   */
  async releaseProposalApplyClaim(input: { id: string; workspaceId: string; operatorUserId: string; claimedAt: Date; previousAttemptStartedAt: Date | null; receiptAttempt?: CopilotProposalClaim["receiptAttempt"] }): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx.updateTable("copilot_proposals")
        .set({
          apply_started_at: input.previousAttemptStartedAt,
          ...(input.previousAttemptStartedAt ? {} : { execution_invocation_id: null }),
          updated_at: new Date(),
        })
        .where("id", "=", input.id)
        .where("workspace_id", "=", input.workspaceId)
        .where("operator_user_id", "=", input.operatorUserId)
        .where("status", "=", "pending")
        .where("apply_started_at", "=", input.claimedAt)
        .returning("id")
        .executeTakeFirst();
      if (!row) return false;
      if (input.receiptAttempt) {
        await trx.updateTable("operator_mcp_invocations")
          .set({ attempt_invocation_id: input.receiptAttempt.previousAttemptInvocationId })
          .where("id", "=", input.receiptAttempt.executionInvocationId)
          .where("attempt_invocation_id", "=", input.receiptAttempt.attemptInvocationId)
          .execute();
      }
      return true;
    });
  }

  async claimMcpReviewedProposalApply(input: { proposalId: string; executionInvocationId: string; reviewDigest: string; workspaceId: string; operatorUserId: string; grantId: string; clientId: string; now: Date; claimTtlSeconds: number; attemptInvocationId?: string }): Promise<
    | { readonly status: "claimed"; readonly claim: CopilotProposalClaim }
    /** The proposal already reached this terminal outcome through this same execution receipt. */
    | { readonly status: "settled"; readonly outcome: "applied" | "stale" | "failed"; readonly appliedRef: unknown; readonly reason?: string }
    /** This same execution receipt holds the apply claim and its lease has not expired. */
    | { readonly status: "claim_held" }
    | { readonly status: "missing" | "binding_mismatch" | "digest_mismatch" | "expired" | "canceled" | "not_prepared" | "approval_required" }
  > {
    return this.db.transaction().execute(async (trx) => {
      const proposal = await trx.selectFrom("copilot_proposals").select([...proposalColumns, "apply_started_at"])
        .where("id", "=", input.proposalId).where("workspace_id", "=", input.workspaceId)
        .where("operator_user_id", "=", input.operatorUserId).forUpdate().executeTakeFirst();
      if (!proposal) return { status: "missing" as const };
      const lockedNow = (await trx.selectNoFrom(sql<Date>`clock_timestamp()`.as("now")).executeTakeFirstOrThrow()).now;
      const prepared = await trx.selectFrom("operator_mcp_invocations").select(["grant_id", "client_id", "workspace_id", "user_id"])
        .where("id", "=", proposal.operator_mcp_invocation_id!).executeTakeFirst();
      // Locked so the attempt read here is the one the reopen below replaces, and the one a denied
      // release hands the receipt back to.
      const execution = await trx.selectFrom("operator_mcp_invocations").select(["grant_id", "client_id", "workspace_id", "user_id", "attempt_invocation_id"])
        .where("id", "=", input.executionInvocationId).forUpdate().executeTakeFirst();
      if (!prepared || !execution || prepared.grant_id !== input.grantId || prepared.client_id !== input.clientId
        || prepared.workspace_id !== input.workspaceId || prepared.user_id !== input.operatorUserId
        || execution.grant_id !== prepared.grant_id || execution.client_id !== prepared.client_id
        || execution.workspace_id !== prepared.workspace_id || execution.user_id !== prepared.user_id) return { status: "binding_mismatch" as const };
      if (!proposal.review_digest || !proposal.expires_at || proposal.review_digest !== input.reviewDigest) return { status: "digest_mismatch" as const };
      if (proposal.execution_invocation_id === input.executionInvocationId
        && (proposal.status === "applied" || proposal.status === "stale" || proposal.status === "failed")) {
        return { status: "settled" as const, outcome: proposal.status, appliedRef: proposal.applied_ref, ...(proposal.failure_reason ? { reason: proposal.failure_reason } : {}) };
      }
      // Expiry denies a first or replacement execution, but cannot strand the one receipt that
      // already crossed the claim boundary: it may need owner reconciliation after a crash.
      if (proposal.expires_at && proposal.expires_at <= lockedNow && proposal.execution_invocation_id !== input.executionInvocationId) return { status: "expired" as const };
      if (proposal.status === "dismissed") return { status: "canceled" as const };
      if (proposal.status !== "pending") return { status: "not_prepared" as const };
      if (proposal.execution_invocation_id && proposal.execution_invocation_id !== input.executionInvocationId) return { status: "not_prepared" as const };
      if (proposal.confirmation_requirement === "signed_in_approval" && (proposal.approved_at === null || proposal.approval_digest !== proposal.review_digest)) return { status: "approval_required" as const };
      // A request whose receipt a retry took over never takes it back, even once that retry's lease
      // lapses: only a later retry replaces the attempt. Each request then holds the receipt at most
      // once, so a write fenced on the attempt it observed cannot land on a later run.
      const attemptInvocationId = input.attemptInvocationId ?? input.executionInvocationId;
      if (attemptInvocationId === input.executionInvocationId
        && execution.attempt_invocation_id !== null && execution.attempt_invocation_id !== attemptInvocationId) {
        return { status: "claim_held" as const };
      }
      const claimedAt = lockedNow;
      const previousAttemptStartedAt = proposal.apply_started_at;
      const claimed = await trx.updateTable("copilot_proposals")
        .set({ execution_invocation_id: input.executionInvocationId, apply_started_at: claimedAt, updated_at: claimedAt })
        .where("id", "=", input.proposalId).where("status", "=", "pending")
        // Mirrors the pre-check above: expiry blocks a first or replacement claim, but the receipt
        // that already crossed this boundary may still reopen its own stale lease past expiry.
        .where((eb) => eb.or([eb("expires_at", ">", lockedNow), eb("execution_invocation_id", "=", input.executionInvocationId)]))
        .where((eb) => eb.or([eb("execution_invocation_id", "is", null), eb("execution_invocation_id", "=", input.executionInvocationId)]))
        .where((eb) => eb.or([eb("apply_started_at", "is", null), eb("apply_started_at", "<=", nowMinusSeconds(input.claimTtlSeconds))]))
        .returning(proposalColumns).executeTakeFirst();
      // The row is locked and still pending, so a failed claim by the bound receipt means its lease is live.
      if (!claimed) return { status: proposal.execution_invocation_id === input.executionInvocationId ? "claim_held" as const : "not_prepared" as const };
      // A retry owns the original, digest-bound receipt, not the fresh transport invocation.
      // Reopen only that receipt while its matching proposal is still pending and locked here.
      // This makes the owner transaction's existing admitted/running settlement fence usable
      // after a lost response recorded the receipt as failed or completed-uncertain. The claiming
      // request becomes the receipt's attempt, so whatever a request it replaced writes later is
      // dropped instead of overwriting this run.
      const receipt = await trx.updateTable("operator_mcp_invocations")
        .set({ status: "running", safe_outcome_code: null, result_reference: null, completed_at: null, attempt_invocation_id: attemptInvocationId })
        .where("id", "=", input.executionInvocationId)
        .where("grant_id", "=", input.grantId)
        .where("client_id", "=", input.clientId)
        .where("workspace_id", "=", input.workspaceId)
        .where("user_id", "=", input.operatorUserId)
        .where("method", "=", "tools/call")
        .where("descriptor_name", "=", "execute_reviewed_proposal")
        .where("status", "in", ["admitted", "running", "failed", "completed"])
        .returning("id").executeTakeFirst();
      if (!receipt) throw new Error("reviewed_proposal_execution_receipt_conflict");
      return {
        status: "claimed" as const,
        claim: {
          proposal: mapProposal(claimed, this.targetTypes), claimedAt, previousAttemptStartedAt,
          receiptAttempt: { executionInvocationId: input.executionInvocationId, attemptInvocationId, previousAttemptInvocationId: execution.attempt_invocation_id },
        },
      };
    });
  }

  async approveMcpReviewedProposal(input: { proposalId: string; workspaceId: string; operatorUserId: string; reviewDigest: string; now: Date }): Promise<
    | { readonly status: "approved"; readonly approvedAt: Date; readonly newlyRecorded: boolean }
    | { readonly status: "expired" | "not_pending" | "digest_mismatch" | "not_found" }
  > {
    return this.db.transaction().execute(async (trx) => {
      const proposal = await trx.selectFrom("copilot_proposals").select(proposalColumns).where("id", "=", input.proposalId).where("workspace_id", "=", input.workspaceId).where("operator_user_id", "=", input.operatorUserId).forUpdate().executeTakeFirst();
      if (!proposal) return { status: "not_found" as const };
      const lockedNow = (await trx.selectNoFrom(sql<Date>`clock_timestamp()`.as("now")).executeTakeFirstOrThrow()).now;
      if (proposal.review_digest !== input.reviewDigest) return { status: "digest_mismatch" as const };
      if (proposal.status !== "pending") return { status: "not_pending" as const };
      if (!proposal.expires_at || proposal.expires_at <= lockedNow) return { status: "expired" as const };
      if (proposal.confirmation_requirement !== "signed_in_approval") return { status: "not_pending" as const };
      // Idempotent: a repeat of an already-recorded approval returns the row's original timestamp
      // rather than moving it, so the caller can tell a replay from the first recording and audit
      // only the transition.
      if (proposal.approved_at) return { status: "approved" as const, approvedAt: proposal.approved_at, newlyRecorded: false };
      const approved = await trx.updateTable("copilot_proposals").set({ approved_at: lockedNow, approved_by_user_id: input.operatorUserId, approval_digest: input.reviewDigest, updated_at: lockedNow }).where("id", "=", input.proposalId).where("status", "=", "pending").where("expires_at", ">", lockedNow).where("approved_at", "is", null).returning("id").executeTakeFirst();
      return approved ? { status: "approved" as const, approvedAt: lockedNow, newlyRecorded: true } : { status: "expired" as const };
    });
  }
}
