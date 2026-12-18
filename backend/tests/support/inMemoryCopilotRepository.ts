import { randomUUID } from "node:crypto";

import type {
  CopilotConversation,
  CopilotMessage,
  CopilotProposal,
  CopilotProposalDraft,
  CopilotProposalApplyClaimGuard,
  CopilotProposalClaim,
  CopilotVersionedProposals,
  CopilotRepositoryPort,
  CopilotRetentionPort,
  CopilotPostState,
  CopilotPostedMessage,
  CopilotStoredCard,
  CopilotThreadHead,
  CopilotThreadStore,
} from "../../src/modules/operatorCopilot/public.js";

/**
 * In-memory {@link CopilotRepositoryPort} for tests that drive a whole copilot turn: the HTTP test
 * app, the service unit tests, and the Ray eval suite. The collections are public so a test can
 * assert on what a turn persisted without going through the port.
 */
export class InMemoryCopilotRepository implements CopilotRepositoryPort, CopilotVersionedProposals, CopilotRetentionPort, CopilotThreadStore {
  conversations: CopilotConversation[] = [];
  messages: CopilotMessage[] = [];
  cards: CopilotStoredCard[] = [];
  proposals: CopilotProposal[] = [];
  // Mirrors copilot_proposals.apply_started_at: kept out of the public CopilotProposal shape
  // (only claiming/finalizing needs it), the same narrowing the real repository does by not
  // including the column in `proposalColumns`.
  private readonly applyClaims = new Map<string, Date>();
  // Mirrors the grant/client an `operator_mcp_invocations` row binds a reviewed preparation to.
  // A proposal whose origin invocation was never registered here has no binding to check, which
  // keeps every existing non-MCP test that never calls this working unchanged.
  private readonly mcpPreparationBindings = new Map<string, { grantId: string; clientId: string }>();

  /** Mirrors the real sweep, including the cascade the FKs perform on the owning conversation. */
  async deleteConversationsUpdatedBefore(input: { cutoff: Date; limit: number }): Promise<number> {
    const expired = this.conversations
      .filter((conversation) => conversation.updatedAt < input.cutoff)
      .sort((left, right) => left.updatedAt.getTime() - right.updatedAt.getTime())
      .slice(0, input.limit);
    const ids = new Set(expired.map((conversation) => conversation.id));
    this.conversations = this.conversations.filter((conversation) => !ids.has(conversation.id));
    this.messages = this.messages.filter((message) => !ids.has(message.conversationId));
    this.cards = this.cards.filter((card) => !ids.has(card.conversationId));
    this.proposals = this.proposals.filter((proposal) => proposal.conversationId === null || !ids.has(proposal.conversationId));
    return ids.size;
  }

  async createConversation(input: { workspaceId: string; operatorUserId: string; title: string | null }): Promise<CopilotConversation> {
    const timestamp = new Date();
    const conversation: CopilotConversation = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      operatorUserId: input.operatorUserId,
      title: input.title,
      status: "idle",
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.conversations.push(conversation);
    return conversation;
  }

  async findConversation(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<CopilotConversation | null> {
    return (
      this.conversations.find(
        (conversation) =>
          conversation.id === input.id &&
          conversation.workspaceId === input.workspaceId &&
          conversation.operatorUserId === input.operatorUserId,
      ) ?? null
    );
  }

  async listConversations(input: { workspaceId: string; operatorUserId: string }): Promise<ReadonlyArray<CopilotConversation>> {
    return this.conversations
      .filter((conversation) => conversation.workspaceId === input.workspaceId && conversation.operatorUserId === input.operatorUserId)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  async deleteConversation(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<boolean> {
    const existing = await this.findConversation(input);
    if (!existing) return false;
    this.conversations = this.conversations.filter((conversation) => conversation.id !== existing.id);
    this.messages = this.messages.filter((message) => message.conversationId !== existing.id);
    this.cards = this.cards.filter((card) => card.conversationId !== existing.id);
    return true;
  }

  async createMessage(input: Omit<CopilotMessage, "id" | "createdAt">): Promise<CopilotMessage> {
    const message: CopilotMessage = { ...input, id: randomUUID(), createdAt: new Date() };
    this.messages.push(message);
    return message;
  }

  async listMessages(input: { conversationId: string }): Promise<ReadonlyArray<CopilotMessage>> {
    return this.messages.filter((message) => message.conversationId === input.conversationId).map((message) => ({
      ...message,
      proposals: this.proposals.filter((proposal) => proposal.messageId === message.id).map((proposal) => ({
        id: proposal.id,
        targetType: proposal.targetType,
        // Mirrors presentProposalCard's own name-bearing-vs-setting-bearing split (copilotRepository.ts):
        // every target type reads its label from payload.name except agent_setting, which reads
        // targetRef.settingKey.
        targetLabel: proposal.targetType !== "agent_setting" && proposal.payload && typeof proposal.payload === "object" && "name" in proposal.payload && typeof proposal.payload.name === "string" ? proposal.payload.name : proposal.targetType === "agent_setting" && proposal.targetRef && typeof proposal.targetRef === "object" && "settingKey" in proposal.targetRef && typeof proposal.targetRef.settingKey === "string" ? proposal.targetRef.settingKey : "",
        summary: proposal.payload && typeof proposal.payload === "object" && "rationale" in proposal.payload && typeof proposal.payload.rationale === "string" ? proposal.payload.rationale : proposal.targetType !== "agent_setting" && proposal.payload && typeof proposal.payload === "object" && "name" in proposal.payload && typeof proposal.payload.name === "string" ? proposal.payload.name : "",
        status: proposal.status,
        reason: proposal.reason ?? null,
        // Mirrors presentProposalCard's own removal discriminator: only an explicit
        // `op: "remove"` on a directive proposal's payload reads as a removal.
        ...(proposal.targetType === "directive" && proposal.payload && typeof proposal.payload === "object" && "op" in proposal.payload && proposal.payload.op === "remove" ? { removal: true as const } : {}),
      })),
    }));
  }

  async countOperatorMessages(input: { workspaceId: string; conversationIds: readonly string[] }): Promise<number> {
    const inWorkspace = new Set(this.conversations.filter((conversation) => conversation.workspaceId === input.workspaceId && input.conversationIds.includes(conversation.id)).map((conversation) => conversation.id));
    return this.messages.filter((message) => message.role === "operator" && inWorkspace.has(message.conversationId)).length;
  }

  async head(input: { workspaceId: string; operatorUserId: string; conversationId: string }): Promise<CopilotThreadHead | null> {
    const conversation = await this.findConversation({ id: input.conversationId, workspaceId: input.workspaceId, operatorUserId: input.operatorUserId });
    if (!conversation) return null;
    const latest = this.messages.filter((message) => message.conversationId === conversation.id).at(-1);
    return { latestMessageId: latest?.id ?? null, status: conversation.status };
  }

  async createCard(input: { workspaceId: string; conversationId: string; cardType: string; cardRef: Readonly<Record<string, unknown>> }): Promise<CopilotStoredCard> {
    const card: CopilotStoredCard = { id: randomUUID(), workspaceId: input.workspaceId, conversationId: input.conversationId, messageId: null, cardType: input.cardType, cardRef: input.cardRef, answeredAt: null, answerMessageId: null, createdAt: new Date() };
    this.cards.push(card);
    return card;
  }

  async attachCardsToMessage(input: { workspaceId: string; conversationId: string; cardIds: readonly string[]; messageId: string }): Promise<void> {
    this.replaceCards((card) => card.workspaceId === input.workspaceId && card.conversationId === input.conversationId && card.messageId === null && input.cardIds.includes(card.id), (card) => ({ ...card, messageId: input.messageId }));
  }

  async findCard(input: { workspaceId: string; conversationId: string; cardId: string }): Promise<CopilotStoredCard | null> {
    return this.cards.find((card) => card.id === input.cardId && card.workspaceId === input.workspaceId && card.conversationId === input.conversationId) ?? null;
  }

  async listCards(input: { workspaceId: string; conversationId: string }): Promise<ReadonlyArray<CopilotStoredCard>> {
    return this.cards.filter((card) => card.workspaceId === input.workspaceId && card.conversationId === input.conversationId);
  }

  async markCardAnswered(input: { workspaceId: string; cardId: string; answeredAt: Date }): Promise<void> {
    this.replaceCards((card) => card.id === input.cardId && card.workspaceId === input.workspaceId && card.answeredAt === null, (card) => ({ ...card, answeredAt: input.answeredAt }));
  }

  async recordCardAnswerMessage(input: { workspaceId: string; cardId: string; answerMessageId: string }): Promise<void> {
    this.replaceCards((card) => card.id === input.cardId && card.workspaceId === input.workspaceId, (card) => ({ ...card, answerMessageId: input.answerMessageId }));
  }

  async postState(input: { workspaceId: string; conversationId: string; messageId: string }): Promise<CopilotPostState> {
    const conversation = this.conversations.find((candidate) => candidate.id === input.conversationId && candidate.workspaceId === input.workspaceId);
    if (!conversation) return "conversation_gone";
    if (this.messages.some((message) => message.id === input.messageId && message.conversationId === input.conversationId)) return "posted";
    return conversation.status === "running" ? "turn_running" : "open";
  }

  async postMessage(input: CopilotPostedMessage): Promise<"posted" | "duplicate" | "conversation_gone" | "turn_running"> {
    const conversation = this.conversations.find((candidate) => candidate.id === input.conversationId && candidate.workspaceId === input.workspaceId);
    if (!conversation) return "conversation_gone";
    if (this.messages.some((message) => message.id === input.messageId)) return "duplicate";
    const carriedId = input.attach && "proposal" in input.attach ? input.attach.proposal.proposalId : null;
    const carried = this.proposals.find((proposal) => proposal.id === carriedId);
    if (carried?.messageId && carried.messageId !== input.messageId) return "duplicate";
    if (conversation.status === "running" && input.whileTurnRuns === "wait") return "turn_running";
    this.messages.push({ id: input.messageId, conversationId: input.conversationId, role: "copilot", content: input.content, outcome: "completed", activity: [], createdAt: new Date() });
    if (input.attach && "card" in input.attach) {
      const { cardId, cardType, cardRef } = input.attach.card;
      this.cards.push({ id: cardId, workspaceId: input.workspaceId, conversationId: input.conversationId, messageId: input.messageId, cardType, cardRef, answeredAt: null, answerMessageId: null, createdAt: new Date() });
    }
    if (input.attach && "proposal" in input.attach) {
      const { proposalId } = input.attach.proposal;
      this.proposals = this.proposals.map((proposal) => (proposal.id === proposalId && proposal.conversationId === input.conversationId && proposal.messageId === null ? { ...proposal, messageId: input.messageId } : proposal));
    }
    return "posted";
  }

  private replaceCards(match: (card: CopilotStoredCard) => boolean, change: (card: CopilotStoredCard) => CopilotStoredCard): void {
    this.cards = this.cards.map((card) => (match(card) ? change(card) : card));
  }

  async acquireTurn(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<CopilotConversation | "running" | null> {
    const conversation = await this.findConversation(input);
    if (!conversation) return null;
    if (conversation.status === "running") return "running";
    return this.replaceStatus(conversation, "running");
  }

  async finishTurn(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<void> {
    const conversation = await this.findConversation(input);
    if (conversation) this.replaceStatus(conversation, "idle");
  }

  async createProposal(input: CopilotProposalDraft): Promise<CopilotProposal> {
    const createdAt = new Date();
    const origin = input.origin ?? { type: "conversation", conversationId: input.conversationId } as const;
    const proposal: CopilotProposal = { ...input, origin, conversationId: origin.type === "conversation" ? origin.conversationId : null, operatorMcpInvocationId: origin.type === "operator_mcp_invocation" ? origin.invocationId : null, id: randomUUID(), executionInvocationId: null, messageId: null, reviewDigest: input.reviewDigest ?? null, reviewSnapshot: input.reviewSnapshot ?? null, expiresAt: input.expiresAt ?? null, confirmationRequirement: input.confirmationRequirement ?? null, changeEffect: input.changeEffect ?? null, approvedAt: null, approvedByUserId: null, approvalDigest: null, status: "pending", reason: null, appliedRef: null, createdAt, updatedAt: createdAt };
    this.proposals.push(proposal);
    return proposal;
  }

  async findLatestProposal(input: Parameters<CopilotVersionedProposals["findLatestProposal"]>[0]): Promise<CopilotProposal | null> {
    return [...this.proposals].reverse().find((proposal) => this.atVersion(proposal, input)) ?? null;
  }

  async createProposalUnlessPending(input: Parameters<CopilotVersionedProposals["createProposalUnlessPending"]>[0]): ReturnType<CopilotVersionedProposals["createProposalUnlessPending"]> {
    const pending = [...this.proposals].reverse().find((proposal) => this.atVersion(proposal, input) && proposal.status === "pending");
    if (pending) return { proposal: pending, created: false };
    return { proposal: await this.createProposal(input), created: true };
  }

  private atVersion(proposal: CopilotProposal, input: Parameters<CopilotVersionedProposals["findLatestProposal"]>[0]): boolean {
    return proposal.workspaceId === input.workspaceId && proposal.operatorUserId === input.operatorUserId && proposal.conversationId === input.conversationId
      && proposal.targetType === input.targetType && proposal.versionToken === input.versionToken && JSON.stringify(proposal.targetRef) === JSON.stringify(input.targetRef);
  }

  async findProposal(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<CopilotProposal | null> {
    return this.proposals.find((proposal) => proposal.id === input.id && proposal.workspaceId === input.workspaceId && proposal.operatorUserId === input.operatorUserId) ?? null;
  }

  /** Registers the grant/client a reviewed preparation's origin invocation was bound to, mirroring `operator_mcp_invocations`. */
  bindMcpPreparation(invocationId: string, binding: { grantId: string; clientId: string }): void {
    this.mcpPreparationBindings.set(invocationId, binding);
  }

  private mcpBindingMatches(proposal: CopilotProposal, grantId: string, clientId: string): boolean {
    const binding = proposal.operatorMcpInvocationId ? this.mcpPreparationBindings.get(proposal.operatorMcpInvocationId) : undefined;
    return !binding || (binding.grantId === grantId && binding.clientId === clientId);
  }

  async findMcpReviewedProposal(input: { id: string; workspaceId: string; operatorUserId: string; grantId: string; clientId: string }): Promise<CopilotProposal | null> {
    const proposal = await this.findProposal(input);
    if (!proposal || !proposal.reviewDigest) return null;
    return this.mcpBindingMatches(proposal, input.grantId, input.clientId) ? proposal : null;
  }

  async claimMcpReviewedProposalApply(input: { proposalId: string; executionInvocationId: string; reviewDigest: string; workspaceId: string; operatorUserId: string; grantId: string; clientId: string; now: Date; claimTtlSeconds: number }): ReturnType<CopilotRepositoryPort["claimMcpReviewedProposalApply"]> {
    const proposal = await this.findProposal({ id: input.proposalId, workspaceId: input.workspaceId, operatorUserId: input.operatorUserId });
    if (!proposal) return { status: "missing" as const };
    if (!this.mcpBindingMatches(proposal, input.grantId, input.clientId)) return { status: "binding_mismatch" as const };
    if (!proposal.reviewDigest || !proposal.expiresAt || proposal.reviewDigest !== input.reviewDigest) return { status: "digest_mismatch" as const };
    if (proposal.executionInvocationId === input.executionInvocationId && (proposal.status === "applied" || proposal.status === "stale" || proposal.status === "failed")) {
      return { status: "settled" as const, outcome: proposal.status, appliedRef: proposal.appliedRef, ...(proposal.reason ? { reason: proposal.reason } : {}) };
    }
    if (proposal.expiresAt <= input.now && proposal.executionInvocationId !== input.executionInvocationId) return { status: "expired" as const };
    if (proposal.status === "dismissed") return { status: "canceled" as const };
    if (proposal.status !== "pending") return { status: "not_prepared" as const };
    if (proposal.executionInvocationId && proposal.executionInvocationId !== input.executionInvocationId) return { status: "not_prepared" as const };
    if (proposal.confirmationRequirement === "signed_in_approval" && (proposal.approvedAt == null || proposal.approvalDigest !== proposal.reviewDigest)) return { status: "approval_required" as const };
    if (!this.isClaimFree(proposal.id, input.claimTtlSeconds) && proposal.executionInvocationId !== input.executionInvocationId) return { status: "claim_held" as const };
    const claimedAt = input.now;
    const previousAttemptStartedAt = this.applyClaims.get(proposal.id) ?? null;
    this.applyClaims.set(proposal.id, claimedAt);
    const claimed = { ...proposal, executionInvocationId: input.executionInvocationId, updatedAt: claimedAt };
    this.proposals[this.proposals.indexOf(proposal)] = claimed;
    return { status: "claimed" as const, claim: { proposal: claimed, claimedAt, previousAttemptStartedAt } };
  }

  async approveMcpReviewedProposal(input: { proposalId: string; workspaceId: string; operatorUserId: string; reviewDigest: string; now: Date }): Promise<
    | { readonly status: "approved"; readonly approvedAt: Date; readonly newlyRecorded: boolean }
    | { readonly status: "expired" | "not_pending" | "digest_mismatch" | "not_found" }
  > {
    const proposal = await this.findProposal({ id: input.proposalId, workspaceId: input.workspaceId, operatorUserId: input.operatorUserId });
    if (!proposal) return { status: "not_found" };
    if (proposal.reviewDigest !== input.reviewDigest) return { status: "digest_mismatch" };
    if (proposal.status !== "pending") return { status: "not_pending" };
    if (!proposal.expiresAt || proposal.expiresAt <= input.now) return { status: "expired" };
    if (proposal.confirmationRequirement !== "signed_in_approval") return { status: "not_pending" };
    if (proposal.approvedAt) return { status: "approved", approvedAt: proposal.approvedAt, newlyRecorded: false };
    const updated = { ...proposal, approvedAt: input.now, approvedByUserId: input.operatorUserId, approvalDigest: input.reviewDigest, updatedAt: input.now };
    this.proposals[this.proposals.indexOf(proposal)] = updated;
    return { status: "approved", approvedAt: input.now, newlyRecorded: true };
  }

  async findProposalWorkspace(input: { id: string; accountId: string; operatorUserId: string }): Promise<string | null> {
    return this.proposals.find((proposal) => proposal.id === input.id && proposal.operatorUserId === input.operatorUserId)?.workspaceId ?? null;
  }

  async attachProposalsToMessage(input: { proposalIds: ReadonlyArray<string>; messageId: string; conversationId: string }): Promise<void> {
    this.proposals = this.proposals.map((proposal) => input.proposalIds.includes(proposal.id) && proposal.conversationId === input.conversationId && proposal.messageId === null ? { ...proposal, messageId: input.messageId, updatedAt: new Date() } : proposal);
  }

  async updateProposalOutcome(input: { id: string; workspaceId: string; operatorUserId: string; status: CopilotProposal["status"]; appliedRef?: unknown; reason?: string | null; applyClaimGuard: CopilotProposalApplyClaimGuard }): Promise<CopilotProposal | null> {
    const proposal = await this.findProposal(input);
    if (!proposal || proposal.status !== "pending") return null;
    if (!this.satisfiesClaimGuard(proposal.id, input.applyClaimGuard)) return null;
    if (input.status === "dismissed" && proposal.executionInvocationId !== null) return null;
    const updated = { ...proposal, status: input.status, reason: input.reason ?? null, appliedRef: input.appliedRef ?? null, updatedAt: new Date() };
    this.proposals[this.proposals.indexOf(proposal)] = updated;
    this.applyClaims.delete(proposal.id);
    // Mirrors the repository: resolving a proposal is activity on its conversation, which is what
    // keeps retention from sweeping the thread out from under an operator who just dismissed one.
    this.conversations = this.conversations.map((conversation) =>
      conversation.id === proposal.conversationId ? { ...conversation, updatedAt: updated.updatedAt } : conversation);
    return updated;
  }

  async cancelPendingProposal(input: { id: string; workspaceId: string; operatorUserId: string }): Promise<CopilotProposal | null> {
    const proposal = await this.findProposal(input);
    if (!proposal || proposal.status !== "pending" || proposal.executionInvocationId !== null || this.applyClaims.has(proposal.id)) return null;
    const updated = { ...proposal, status: "dismissed" as const, reason: null, appliedRef: null, updatedAt: new Date() };
    this.proposals[this.proposals.indexOf(proposal)] = updated;
    return updated;
  }

  async claimProposalApply(input: { id: string; workspaceId: string; operatorUserId: string; claimTtlSeconds: number }): Promise<CopilotProposalClaim | null> {
    const proposal = await this.findProposal(input);
    if (!proposal || proposal.status !== "pending") return null;
    if (proposal.origin.type === "operator_mcp_invocation" && (proposal.reviewDigest !== null || proposal.executionInvocationId !== null)) return null;
    if (!this.isClaimFree(proposal.id, input.claimTtlSeconds)) return null;
    const claimedAt = new Date();
    const previousAttemptStartedAt = this.applyClaims.get(proposal.id) ?? null;
    this.applyClaims.set(proposal.id, claimedAt);
    // Mirrors the repository: claiming an apply re-dates the conversation, which is what keeps the
    // retention sweep from removing it while the apply is in flight.
    this.conversations = this.conversations.map((conversation) =>
      conversation.id === proposal.conversationId ? { ...conversation, updatedAt: claimedAt } : conversation);
    return { proposal, claimedAt, previousAttemptStartedAt };
  }

  /** Restores the row to what the exact claim this attempt was handed found, mirroring the real repository: unbinds a reviewed receipt unless an earlier attempt is still outstanding. */
  async releaseProposalApplyClaim(input: { id: string; workspaceId: string; operatorUserId: string; claimedAt: Date; previousAttemptStartedAt: Date | null }): Promise<boolean> {
    const proposal = await this.findProposal(input);
    if (!proposal || proposal.status !== "pending") return false;
    const claimedAt = this.applyClaims.get(proposal.id);
    if (!claimedAt || claimedAt.getTime() !== input.claimedAt.getTime()) return false;
    if (input.previousAttemptStartedAt) {
      this.applyClaims.set(proposal.id, input.previousAttemptStartedAt);
    } else {
      this.applyClaims.delete(proposal.id);
      this.proposals[this.proposals.indexOf(proposal)] = { ...proposal, executionInvocationId: null };
    }
    return true;
  }

  private isClaimFree(proposalId: string, claimTtlSeconds: number): boolean {
    const claimedAt = this.applyClaims.get(proposalId);
    return !claimedAt || Date.now() - claimedAt.getTime() >= claimTtlSeconds * 1000;
  }

  private satisfiesClaimGuard(proposalId: string, guard: CopilotProposalApplyClaimGuard): boolean {
    if (guard.state === "free") return this.isClaimFree(proposalId, guard.claimTtlSeconds);
    const claimedAt = this.applyClaims.get(proposalId);
    return claimedAt !== undefined && claimedAt.getTime() === guard.claimedAt.getTime();
  }

  private replaceStatus(conversation: CopilotConversation, status: CopilotConversation["status"]): CopilotConversation {
    const next: CopilotConversation = { ...conversation, status, updatedAt: new Date() };
    this.conversations[this.conversations.indexOf(conversation)] = next;
    return next;
  }
}
