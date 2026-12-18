import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { CopilotRepository } from "../../src/db/repositories/copilotRepository.js";
import { Database } from "../../src/shared/infra/database.js";
import { copilotProposalTargetTypes, type CopilotProposal } from "../../src/modules/operatorCopilot/public.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";
import { firstPartyCopilotProposalTargetTypes } from "../../src/modules/operatorCopilot/proposalContribution.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("CopilotRepository apply-claim recovery (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const repository = new CopilotRepository(database.kysely, firstPartyCopilotProposalTargetTypes);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const operatorUserId = randomUUID();
  const otherAccountId = randomUUID();
  const otherWorkspaceId = randomUUID();

  beforeAll(async () => {
    await database.query(`INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)`, [
      accountId,
      "Copilot Claim Co",
      `copilot-claim-${accountId}@example.com`,
      "hash",
    ]);
    await database.query(`INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)`, [
      workspaceId,
      accountId,
      "Copilot Claim Workspace",
      `route-${workspaceId}`,
    ]);
    await database.query(`INSERT INTO users (id, email, password_hash) VALUES ($1,$2,$3)`, [
      operatorUserId,
      `copilot-claim-operator-${operatorUserId}@example.com`,
      "hash",
    ]);
    await database.query(`INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)`, [otherAccountId, "Other Copilot Account", `copilot-other-${otherAccountId}@example.com`, "hash"]);
    await database.query(`INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)`, [otherWorkspaceId, otherAccountId, "Other Copilot Workspace", `route-${otherWorkspaceId}`]);
    await database.query(`INSERT INTO account_memberships (id, account_id, user_id, role, status) VALUES ($1,$2,$3,'member','active')`, [randomUUID(), otherAccountId, operatorUserId]);
  });

  afterAll(async () => {
    await database.query(`DELETE FROM copilot_conversations WHERE workspace_id = $1`, [workspaceId]).catch(() => undefined);
    await database.query(`DELETE FROM copilot_conversations WHERE workspace_id = $1`, [otherWorkspaceId]).catch(() => undefined);
    await database.query(`DELETE FROM account_memberships WHERE user_id = $1`, [operatorUserId]).catch(() => undefined);
    await database.query(`DELETE FROM users WHERE id = $1`, [operatorUserId]).catch(() => undefined);
    await database.query(`DELETE FROM workspaces WHERE id = $1`, [otherWorkspaceId]).catch(() => undefined);
    await database.query(`DELETE FROM accounts WHERE id = $1`, [otherAccountId]).catch(() => undefined);
    await database.query(`DELETE FROM workspaces WHERE id = $1`, [workspaceId]).catch(() => undefined);
    await database.query(`DELETE FROM accounts WHERE id = $1`, [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  const createPendingProposal = async (): Promise<CopilotProposal> => {
    const conversation = await repository.createConversation({ workspaceId, operatorUserId, title: "Claim recovery" });
    return repository.createProposal({
      workspaceId,
      operatorUserId,
      conversationId: conversation.id,
      targetType: "agent_setting",
      targetRef: { agentId: randomUUID(), settingKey: "retrievalEnabled" },
      payload: { value: true },
      versionToken: "v1",
      evidence: null,
    });
  };

  it("refuses a concurrent claim while the first is fresh, but reclaims once it is older than the TTL", async () => {
    const proposal = await createPendingProposal();

    const firstClaim = await repository.claimProposalApply({ id: proposal.id, workspaceId, operatorUserId, claimTtlSeconds: 300 });
    expect(firstClaim).not.toBeNull();

    // A concurrent apply on the same still-fresh claim must be refused — this is the exclusivity
    // the claim exists to guarantee, and recovery must not weaken it during normal operation.
    const concurrentClaim = await repository.claimProposalApply({ id: proposal.id, workspaceId, operatorUserId, claimTtlSeconds: 300 });
    expect(concurrentClaim).toBeNull();

    // Simulate a process that claimed and then crashed: back-date the claim past the TTL,
    // exactly what a real crash leaves behind (a claim timestamp nothing ever moves again).
    await database.query(`UPDATE copilot_proposals SET apply_started_at = $1 WHERE id = $2`, [
      new Date(Date.now() - 10_000),
      proposal.id,
    ]);

    const recoveredClaim = await repository.claimProposalApply({ id: proposal.id, workspaceId, operatorUserId, claimTtlSeconds: 5 });
    expect(recoveredClaim).not.toBeNull();
    expect(recoveredClaim!.proposal.id).toBe(proposal.id);
  });

  it("resolves a proposal workspace only for its owning operator and account", async () => {
    const proposal = await createPendingProposal();

    await expect(repository.findProposalWorkspace({
      id: proposal.id,
      accountId,
      operatorUserId,
    })).resolves.toBe(workspaceId);
    await expect(repository.findProposalWorkspace({
      id: proposal.id,
      accountId: randomUUID(),
      operatorUserId,
    })).resolves.toBeNull();
    await expect(repository.findProposalWorkspace({
      id: proposal.id,
      accountId,
      operatorUserId: randomUUID(),
    })).resolves.toBeNull();
  });

  it("reveals a proposal's other account only to its active member", async () => {
    const conversation = await repository.createConversation({ workspaceId: otherWorkspaceId, operatorUserId, title: "Other account" });
    const proposal = await repository.createProposal({
      workspaceId: otherWorkspaceId, operatorUserId, conversationId: conversation.id, targetType: "agent_setting",
      targetRef: { agentId: randomUUID(), settingKey: "retrievalEnabled" }, payload: { value: true }, versionToken: "v1", evidence: null,
    });

    await expect(repository.findProposalWorkspaceInAnotherMemberAccount({ id: proposal.id, accountId, operatorUserId }))
      .resolves.toEqual({ workspaceId: otherWorkspaceId, accountId: otherAccountId, accountName: "Other Copilot Account" });
    await expect(repository.findProposalWorkspaceInAnotherMemberAccount({ id: proposal.id, accountId, operatorUserId: randomUUID() })).resolves.toBeNull();
  });

  it("finalizes an outcome only for the exact claim it holds, so a superseded claim cannot overwrite a newer one's result", async () => {
    const proposal = await createPendingProposal();
    const claim = await repository.claimProposalApply({ id: proposal.id, workspaceId, operatorUserId, claimTtlSeconds: 300 });
    expect(claim).not.toBeNull();

    // A stale/foreign claim timestamp (as a crashed writer's late finalize would carry after
    // recovery reclaimed the row out from under it) must not be able to record an outcome.
    const rejected = await repository.updateProposalOutcome({
      id: proposal.id,
      workspaceId,
      operatorUserId,
      status: "applied",
      appliedRef: { ok: true },
      applyClaimGuard: { state: "held", claimedAt: new Date(claim!.claimedAt.getTime() - 1) },
    });
    expect(rejected).toBeNull();
    expect((await repository.findProposal({ id: proposal.id, workspaceId, operatorUserId }))?.status).toBe("pending");

    const accepted = await repository.updateProposalOutcome({
      id: proposal.id,
      workspaceId,
      operatorUserId,
      status: "applied",
      appliedRef: { ok: true },
      applyClaimGuard: { state: "held", claimedAt: claim!.claimedAt },
    });
    expect(accepted?.status).toBe("applied");
  });

  it("keeps dismiss blocked while a claim is active, but recovers it once the claim is stale — the operator is never stuck with no action", async () => {
    const activelyClaimed = await createPendingProposal();
    await repository.claimProposalApply({ id: activelyClaimed.id, workspaceId, operatorUserId, claimTtlSeconds: 300 });

    const blockedDismiss = await repository.updateProposalOutcome({
      id: activelyClaimed.id,
      workspaceId,
      operatorUserId,
      status: "dismissed",
      appliedRef: null,
      applyClaimGuard: { state: "free", claimTtlSeconds: 300 },
    });
    expect(blockedDismiss).toBeNull();

    const staleClaimed = await createPendingProposal();
    await repository.claimProposalApply({ id: staleClaimed.id, workspaceId, operatorUserId, claimTtlSeconds: 300 });
    await database.query(`UPDATE copilot_proposals SET apply_started_at = $1 WHERE id = $2`, [
      new Date(Date.now() - 10_000),
      staleClaimed.id,
    ]);

    const recoveredDismiss = await repository.updateProposalOutcome({
      id: staleClaimed.id,
      workspaceId,
      operatorUserId,
      status: "dismissed",
      appliedRef: null,
      applyClaimGuard: { state: "free", claimTtlSeconds: 5 },
    });
    expect(recoveredDismiss?.status).toBe("dismissed");

    const neverClaimed = await createPendingProposal();
    const plainDismiss = await repository.updateProposalOutcome({
      id: neverClaimed.id,
      workspaceId,
      operatorUserId,
      status: "dismissed",
      appliedRef: null,
      applyClaimGuard: { state: "free", claimTtlSeconds: 300 },
    });
    expect(plainDismiss?.status).toBe("dismissed");
  });

  // copilot_proposals.target_type carries a CHECK constraint, so a target type added to the runtime
  // list without a migration widening it drafts fine against every in-memory test double and then
  // fails on the first real write. Driving this from the list itself means the next target type
  // cannot forget the migration.
  it("stores a proposal for every declared target type", async () => {
    for (const targetType of copilotProposalTargetTypes) {
      const conversation = await repository.createConversation({ workspaceId, operatorUserId, title: `Target ${targetType}` });
      const proposal = await repository.createProposal({
        workspaceId,
        operatorUserId,
        conversationId: conversation.id,
        targetType,
        targetRef: { probe: targetType },
        payload: { name: targetType },
        versionToken: "v1",
        evidence: null,
      });
      expect(proposal.targetType).toBe(targetType);
    }
  });

  // A module removed or renamed, a rollback, or the previous revision serving mid-rollout all leave
  // stored proposals whose type this deployment no longer knows. The conversation they sit in, and
  // the transcript a new turn reads from it, must stay readable.
  it("loads a conversation holding a card of a target type the deployment no longer knows, without that card", async () => {
    const warn = vi.fn();
    const knowing = new CopilotRepository(database.kysely, firstPartyCopilotProposalTargetTypes, { warn });
    const conversation = await knowing.createConversation({ workspaceId, operatorUserId, title: "Retired module" });
    const message = await knowing.createMessage({ conversationId: conversation.id, role: "copilot", content: "Two proposals to review.", outcome: "completed", activity: [] });
    const known = await knowing.createProposal({ workspaceId, operatorUserId, conversationId: conversation.id, targetType: "agent_setting", targetRef: { settingKey: "retrievalEnabled" }, payload: { summary: "Turn retrieval on." }, versionToken: "v1", evidence: null });
    // Written as a deployment that knew the type wrote it.
    const retiredId = randomUUID();
    await database.query(
      `INSERT INTO copilot_proposals (id, workspace_id, operator_user_id, conversation_id, target_type, target_ref, payload, version_token) VALUES ($1, $2, $3, $4, 'retired_alert_threshold', '{}'::jsonb, '{"name":"Alert","summary":"Alert."}'::jsonb, 'create')`,
      [retiredId, workspaceId, operatorUserId, conversation.id],
    );
    await knowing.attachProposalsToMessage({ proposalIds: [known.id, retiredId], messageId: message.id, conversationId: conversation.id });

    const messages = await knowing.listMessages({ conversationId: conversation.id });

    expect(messages.find((candidate) => candidate.id === message.id)?.proposals?.map((card) => card.id)).toEqual([known.id]);
    expect(warn).toHaveBeenCalledWith({ proposalId: retiredId, targetType: "retired_alert_threshold" }, "copilot_proposal_card_skipped_unknown_target_type");
    // Reading or claiming that one proposal by id still refuses it: nothing can apply it.
    await expect(knowing.findProposal({ id: retiredId, workspaceId, operatorUserId })).rejects.toThrow(/Unknown copilot proposal target type/u);
  });

  const bundleDraft = (conversationId: string, briefId: string, versionToken = "jd1.a.b.c") => ({
    workspaceId, operatorUserId, conversationId, targetType: "onboarding_bundle" as const, targetRef: { briefId }, payload: { name: "Mira", summary: "Answers guests.", items: [] }, versionToken, evidence: null,
  });

  it("creates one proposal for a target at a version however many callers ask at once, and hands the pending one back", async () => {
    const conversation = await repository.createConversation({ workspaceId, operatorUserId, title: "Job description" });
    const draft = bundleDraft(conversation.id, randomUUID());

    const results = await Promise.all(Array.from({ length: 5 }, () => repository.createProposalUnlessPending(draft)));

    expect(new Set(results.map((result) => result.proposal.id)).size).toBe(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    const stored = await database.query<{ id: string }>("SELECT id FROM copilot_proposals WHERE conversation_id = $1", [conversation.id]);
    expect(stored).toHaveLength(1);
    // Another version of the target is another proposal.
    expect((await repository.createProposalUnlessPending({ ...draft, versionToken: "jd1.a.b.d" })).created).toBe(true);
  });

  it("reads the latest proposal for a target at a version whatever its status, and creates a new one once it is not pending", async () => {
    const conversation = await repository.createConversation({ workspaceId, operatorUserId, title: "Job description" });
    const draft = bundleDraft(conversation.id, randomUUID());
    const lookup = { workspaceId, operatorUserId, conversationId: conversation.id, targetType: "onboarding_bundle" as const, targetRef: draft.targetRef, versionToken: draft.versionToken };
    expect(await repository.findLatestProposal(lookup)).toBeNull();
    const { proposal } = await repository.createProposalUnlessPending(draft);

    await repository.updateProposalOutcome({ id: proposal.id, workspaceId, operatorUserId, status: "dismissed", applyClaimGuard: { state: "free", claimTtlSeconds: 60 } });

    expect(await repository.findLatestProposal(lookup)).toMatchObject({ id: proposal.id, status: "dismissed" });
    const again = await repository.createProposalUnlessPending(draft);
    expect(again).toMatchObject({ created: true });
    expect(await repository.findLatestProposal(lookup)).toMatchObject({ id: again.proposal.id, status: "pending" });
  });

  it("keeps a proposal on the first message that carried it", async () => {
    const conversation = await repository.createConversation({ workspaceId, operatorUserId, title: "Job description" });
    const { proposal } = await repository.createProposalUnlessPending(bundleDraft(conversation.id, randomUUID()));
    const first = await repository.createMessage({ conversationId: conversation.id, role: "copilot", content: "Here it is." });
    const later = await repository.createMessage({ conversationId: conversation.id, role: "copilot", content: "It is above." });

    await repository.attachProposalsToMessage({ proposalIds: [proposal.id], messageId: first.id, conversationId: conversation.id });
    await repository.attachProposalsToMessage({ proposalIds: [proposal.id], messageId: later.id, conversationId: conversation.id });

    expect((await repository.findProposal({ id: proposal.id, workspaceId, operatorUserId }))?.messageId).toBe(first.id);
  });
});
