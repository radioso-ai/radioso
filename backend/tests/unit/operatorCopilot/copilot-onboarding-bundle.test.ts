import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { OperatorCopilotService, type CopilotProposalAdapter } from "../../../src/modules/operatorCopilot/public.js";
import { noContributedCopilotProposals } from "../../../src/modules/operatorCopilot/proposalContribution.js";
import { InMemoryCopilotRepository } from "../../support/inMemoryCopilotRepository.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const ACCOUNT = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const THREAD = "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b";

const rayOver = (adapter: CopilotProposalAdapter, repository = new InMemoryCopilotRepository()) => {
  const audits: Array<{ eventType: string; metadata: Record<string, unknown> }> = [];
  const service = new OperatorCopilotService({
    contributedProposals: noContributedCopilotProposals,
    repository,
    capabilityRunner: { runStreaming: vi.fn() },
    usageLimitPolicy: { reserveAnswer: async () => ({ commit: async () => {}, release: async () => {} }) } as unknown as ConstructorParameters<typeof OperatorCopilotService>[0]["usageLimitPolicy"],
    auditService: { record: async (event) => { audits.push({ eventType: event.eventType, metadata: event.metadata }); } },
    workspaceRouteKeyResolver: { resolveWorkspaceKey: async () => "inn" },
    prompt: "You are Ray.",
    tools: [],
    proposalAdapters: [adapter],
    currentAuthorization: { hasAllPermissions: async () => true },
  });
  return { service, repository, audits };
};

const pendingProposal = (repository: InMemoryCopilotRepository, targetType: string) => repository.createProposal({
  workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: THREAD, targetType, targetRef: { briefId: randomUUID() },
  payload: { name: "Mira", summary: "Answers guests' questions.", items: [{ itemKey: "greeting", excludable: true }] }, versionToken: "token", evidence: null,
});

const apply = (service: OperatorCopilotService, proposalId: string, excludedItemKeys?: readonly string[]) =>
  service.applyProposal({ workspaceId: WORKSPACE, accountId: ACCOUNT, operatorUserId: OPERATOR, surface: "dashboard", proposalId, ...(excludedItemKeys ? { excludedItemKeys } : {}) });

describe("applying a proposal with unticked items", () => {
  const adapterOf = (fields: Partial<CopilotProposalAdapter> = {}) => ({
    targetType: "directive",
    readVersionToken: vi.fn(async () => "token"),
    preview: vi.fn(async () => ({ targetLabel: "Mira", current: null, proposed: null })),
    applyIfVersionMatches: vi.fn<CopilotProposalAdapter["applyIfVersionMatches"]>(async () => ({ outcome: "applied", appliedRef: { done: true } })),
    ...fields,
  });

  it("refuses unticked items for a proposal whose adapter takes none, before claiming it, so it stays appliable", async () => {
    const adapter = adapterOf();
    const { service, repository } = rayOver(adapter);
    const proposal = await pendingProposal(repository, "directive");

    await expect(apply(service, proposal.id, ["greeting"])).rejects.toMatchObject({ statusCode: 400, code: "selection_not_accepted" });

    expect(adapter.applyIfVersionMatches).not.toHaveBeenCalled();
    await expect(apply(service, proposal.id)).resolves.toEqual({ status: "applied", appliedRef: { done: true } });
  });

  it("applies with no unticked items, or an empty list, for any adapter, handing it no selection", async () => {
    const adapter = adapterOf();
    const { service, repository } = rayOver(adapter);
    const proposal = await pendingProposal(repository, "directive");

    await expect(apply(service, proposal.id, [])).resolves.toMatchObject({ status: "applied" });

    expect(adapter.applyIfVersionMatches).toHaveBeenCalledWith(WORKSPACE, proposal.targetRef, proposal.payload, "token", { surface: "dashboard", accountId: ACCOUNT, proposalId: proposal.id, operatorUserId: OPERATOR });
  });

  it("hands the unticked items to an adapter that takes them, and records how many in the applied audit", async () => {
    const acceptsSelection = vi.fn(() => true);
    const adapter = adapterOf({ acceptsSelection });
    const { service, repository, audits } = rayOver(adapter);
    const proposal = await pendingProposal(repository, "directive");

    await expect(apply(service, proposal.id, ["greeting"])).resolves.toMatchObject({ status: "applied" });

    expect(acceptsSelection).toHaveBeenCalledWith(proposal.payload, { excludedItemKeys: ["greeting"] });
    expect(adapter.applyIfVersionMatches).toHaveBeenCalledWith(WORKSPACE, proposal.targetRef, proposal.payload, "token", expect.objectContaining({ selection: { excludedItemKeys: ["greeting"] }, proposalId: proposal.id, operatorUserId: OPERATOR }));
    expect(audits.find((audit) => audit.eventType === "copilot.proposal.applied")?.metadata).toMatchObject({ proposalId: proposal.id, excludedItemCount: 1 });
  });

  it("refuses unticked items the proposal does not hold or cannot leave out, before claiming it", async () => {
    const adapter = adapterOf({ acceptsSelection: () => false });
    const { service, repository } = rayOver(adapter);
    const proposal = await pendingProposal(repository, "directive");

    await expect(apply(service, proposal.id, ["name"])).rejects.toMatchObject({ statusCode: 400, code: "selection_invalid" });

    expect(adapter.applyIfVersionMatches).not.toHaveBeenCalled();
    expect((await repository.findProposal({ id: proposal.id, workspaceId: WORKSPACE, operatorUserId: OPERATOR }))?.status).toBe("pending");
  });
});
