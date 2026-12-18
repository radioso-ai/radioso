import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { JobDescriptionPayload, OnboardingBundle } from "../../../src/modules/onboarding/public.js";
import {
  OperatorCopilotService,
  presentProposalCard,
  type CopilotModeContribution,
  type CopilotProposalAdapter,
  type CopilotToolDescriptor,
  type CopilotToolInvocationContext,
} from "../../../src/modules/operatorCopilot/public.js";
import { createOnboardingBundleProposalAdapter } from "../../../src/modules/operatorCopilot/onboardingBundleProposalAdapter.js";
import { proposalCardFromTrace } from "../../../src/modules/operatorCopilot/proposalCard.js";
import { noContributedCopilotProposals } from "../../../src/modules/operatorCopilot/proposalContribution.js";
import { createOnboardingCopilotTools } from "../../../src/modules/operatorCopilot/tools/onboarding.js";
import { createOnboardingThreadMessages } from "../../../src/app/composition/onboardingCopilot.js";
import { AppError } from "../../../src/shared/domain/errors.js";
import { InMemoryCopilotRepository } from "../../support/inMemoryCopilotRepository.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const ACCOUNT = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const THREAD = "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b";
const BRIEF = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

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

const item = (itemKey: string, kind: JobDescriptionPayload["items"][number]["kind"], excludable: boolean, lifecycle: "draft" | "live" | "fixed" = "draft") =>
  ({ itemKey, kind, lifecycle, excludable, line: null, origin: null, sourceRef: null, exactText: null, nameTaken: false });

const payload: JobDescriptionPayload = {
  name: "Mira",
  summary: "Mira answers guests' questions about stays at Stillwater Retreat and takes booking changes for the team.",
  presentation: { agentPublished: false, routineDrafted: true },
  briefId: BRIEF,
  briefVersion: 12,
  items: [item("name", "name", false, "live"), item("instruction", "instruction", false), item("greeting", "greeting", true), item("rule:directive-1", "rule", true), item("routine", "routine", true), item("hand_off", "hand_off", false, "fixed")],
};

const bundlePort = () => ({
  draft: vi.fn<OnboardingBundle["draft"]>(async () => ({ state: "ready", payload, versionToken: "jd1.a.b.c" })),
  versionToken: vi.fn<OnboardingBundle["versionToken"]>(async () => "jd1.a.b.c"),
  apply: vi.fn<OnboardingBundle["apply"]>(async () => ({
    outcome: "applied",
    appliedRef: { briefId: BRIEF, agentId: "agent", directiveIds: ["directive"], routineId: null, excludedItemKeys: ["routine"], notesQueued: false },
  })),
});

describe("the onboarding bundle proposal", () => {
  it("reads its token through the brief, so its card goes stale once the brief or the agent moves", async () => {
    const bundle = bundlePort();
    const adapter = createOnboardingBundleProposalAdapter({ bundle });
    const { service, repository } = rayOver(adapter);
    const proposal = await repository.createProposal({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: THREAD, targetType: "onboarding_bundle", targetRef: { briefId: BRIEF }, payload, versionToken: "jd1.a.b.c", evidence: null });

    await expect(service.getProposal({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, proposalId: proposal.id })).resolves.toMatchObject({ currentVersionMatches: true, preview: { targetLabel: "Mira", proposed: payload } });
    bundle.versionToken.mockResolvedValue("jd1.moved.b.c");
    await expect(service.getProposal({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, proposalId: proposal.id })).resolves.toMatchObject({ currentVersionMatches: false });
    expect(bundle.versionToken).toHaveBeenCalledWith({ workspaceId: WORKSPACE, briefId: BRIEF });
  });

  it("takes only the items its card lets the operator untick", () => {
    const adapter = createOnboardingBundleProposalAdapter({ bundle: bundlePort() });

    expect(adapter.acceptsSelection?.(payload, { excludedItemKeys: ["greeting", "rule:directive-1", "routine"] })).toBe(true);
    expect(adapter.acceptsSelection?.(payload, { excludedItemKeys: ["name"] })).toBe(false);
    expect(adapter.acceptsSelection?.(payload, { excludedItemKeys: ["rule:directive-9"] })).toBe(false);
    expect(adapter.acceptsSelection?.({ name: "Mira" }, { excludedItemKeys: ["greeting"] })).toBe(false);
  });

  it("signs through the brief with the proposal, the operator and the unticked items, and records them on the applied ref", async () => {
    const bundle = bundlePort();
    const { service, repository } = rayOver(createOnboardingBundleProposalAdapter({ bundle }));
    const proposal = await repository.createProposal({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: THREAD, targetType: "onboarding_bundle", targetRef: { briefId: BRIEF }, payload, versionToken: "jd1.a.b.c", evidence: null });

    await expect(apply(service, proposal.id, ["routine"])).resolves.toMatchObject({ status: "applied", appliedRef: { excludedItemKeys: ["routine"] } });

    expect(bundle.apply).toHaveBeenCalledWith({ workspaceId: WORKSPACE, briefId: BRIEF, versionToken: "jd1.a.b.c", excludedItemKeys: ["routine"], proposalId: proposal.id, accountId: ACCOUNT, operatorUserId: OPERATOR });
    expect((await repository.findProposal({ id: proposal.id, workspaceId: WORKSPACE, operatorUserId: OPERATOR }))?.appliedRef).toMatchObject({ excludedItemKeys: ["routine"] });
  });

  it.each([
    [{ outcome: "stale", reason: "agent_draft_changed" } as const, { status: "stale", reason: "agent_draft_changed" }],
    [{ outcome: "refused", reason: "name_taken" } as const, { status: "failed", reason: "name_taken" }],
    [{ outcome: "applied", appliedRef: { briefId: BRIEF, agentId: "agent", directiveIds: [], routineId: null, excludedItemKeys: [], notesQueued: true }, followUp: "side_effects_incomplete" } as const, { status: "applied", reason: "side_effects_incomplete" }],
  ])("names what the signing met: %o", async (signed, outcome) => {
    const bundle = bundlePort();
    bundle.apply.mockResolvedValue(signed);
    const { service, repository } = rayOver(createOnboardingBundleProposalAdapter({ bundle }));
    const proposal = await repository.createProposal({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: THREAD, targetType: "onboarding_bundle", targetRef: { briefId: BRIEF }, payload, versionToken: "jd1.a.b.c", evidence: null });

    await expect(apply(service, proposal.id)).resolves.toMatchObject(outcome);
  });
});

describe("propose_job_description", () => {
  const invocation: CopilotToolInvocationContext = {
    workspaceId: WORKSPACE, accountId: ACCOUNT, operatorUserId: OPERATOR, surface: "dashboard", copilotConversationId: THREAD,
    currentAuthorization: { hasAllPermissions: async () => true },
    pageContext: { view: "other", agentId: null, conversationId: null, selection: null, entities: [] },
  };
  type OnboardingPort = CopilotModeContribution["tools"]["onboarding"];
  const toolOver = (jobDescription: OnboardingPort["jobDescription"]) => {
    const repository = new InMemoryCopilotRepository();
    const audit = { record: vi.fn(async () => undefined) };
    const onboarding = { addSource: vi.fn(), recordAnswer: vi.fn(), cardFor: vi.fn(), jobDescription } as unknown as OnboardingPort;
    const descriptor = createOnboardingCopilotTools({ onboarding, onboardingCards: repository, proposalRepository: repository, auditService: audit })
      .find((tool) => tool.name === "propose_job_description") as CopilotToolDescriptor;
    const invoke = () => descriptor.createTool(invocation).invoke(descriptor.inputSchema.parse({}), { signal: new AbortController().signal } as never);
    return { descriptor, invoke, repository, audit };
  };

  it("is the onboarding thread's one proposal, asking what signing writes", () => {
    const { descriptor } = toolOver(vi.fn());

    expect(descriptor).toMatchObject({ shape: "propose", modes: ["onboarding"], surfaces: ["dashboard"], requiredPermissions: ["workspace.agents.manage", "workspace.documents.manage"] });
    expect(descriptor.verificationCost({})).toBe(0);
    expect(descriptor.inputSchema.safeParse({ briefId: BRIEF }).success).toBe(false);
  });

  it("drafts the brief's job description as one proposal whose live card is the card a reload shows", async () => {
    const jobDescription = vi.fn<OnboardingPort["jobDescription"]>(async () => ({ state: "ready", briefId: BRIEF, payload, versionToken: "jd1.a.b.c" }));
    const { invoke, repository, audit } = toolOver(jobDescription);

    const output = await invoke();

    expect(jobDescription).toHaveBeenCalledWith({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: THREAD });
    expect(output).toEqual({ proposalId: expect.any(String), targetType: "onboarding_bundle", targetLabel: "Mira", summary: payload.summary });
    const stored = repository.proposals[0];
    expect(stored).toMatchObject({ targetType: "onboarding_bundle", targetRef: { briefId: BRIEF }, payload, versionToken: "jd1.a.b.c", conversationId: THREAD });
    const live = proposalCardFromTrace({ kind: "tool_call_completed", callId: "call", toolName: "propose_job_description", output } as never);
    expect(live).toEqual({ id: stored.id, targetType: "onboarding_bundle", targetLabel: "Mira", summary: payload.summary, status: "pending" });
    expect(presentProposalCard(stored)).toEqual({ ...live, reason: null });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ eventType: "copilot.proposal.created", metadata: expect.objectContaining({ proposalId: stored.id, targetType: "onboarding_bundle", surface: "dashboard" }) }));
  });

  it("hands back the proposal pending at the same version instead of drafting another, and drafts anew once the version moves", async () => {
    let versionToken = "jd1.a.b.c";
    const { invoke, repository, audit } = toolOver(async () => ({ state: "ready", briefId: BRIEF, payload, versionToken }));

    const first = await invoke();
    await expect(invoke()).resolves.toEqual(first);
    expect(repository.proposals).toHaveLength(1);
    expect(audit.record).toHaveBeenCalledTimes(1);

    versionToken = "jd1.a.b.d";
    await expect(invoke()).resolves.not.toEqual(first);
    expect(repository.proposals).toHaveLength(2);
  });

  it("says a pending proposal already in the thread is there, so its card neither streams again nor moves", async () => {
    const { invoke, repository } = toolOver(async () => ({ state: "ready", briefId: BRIEF, payload, versionToken: "jd1.a.b.c" }));
    const first = await invoke() as { proposalId: string };
    const reply = await repository.createMessage({ conversationId: THREAD, role: "copilot", content: "Here it is." });
    await repository.attachProposalsToMessage({ proposalIds: [first.proposalId], messageId: reply.id, conversationId: THREAD });

    const again = await invoke();

    expect(again).toEqual({ status: "already_proposed", proposalId: first.proposalId });
    expect(proposalCardFromTrace({ kind: "tool_call_completed", callId: "call", toolName: "propose_job_description", output: again } as never)).toBeNull();
    expect(repository.proposals).toHaveLength(1);
  });

  it("says what the job description still waits for, and drafts nothing", async () => {
    const { invoke, repository } = toolOver(async () => ({ state: "not_ready", waitingFor: ["assemble", "identity_options"] }));

    await expect(invoke()).resolves.toEqual({ status: "not_ready", waitingFor: ["assemble", "identity_options"] });
    expect(repository.proposals).toEqual([]);
  });

  it("hands the brief's refusal back as a result", async () => {
    const { invoke } = toolOver(async () => { throw new AppError(409, "job_description_signed", "The job description is signed already."); });

    await expect(invoke()).resolves.toEqual({ refused: { code: "job_description_signed", reason: "The job description is signed already." } });
  });
});

describe("the job description offered once its wait ends", () => {
  const offered = {
    workspaceId: WORKSPACE, conversationId: THREAD, operatorUserId: OPERATOR, language: "de",
    eventId: `onboarding.job_description_ready:${BRIEF}:jd1.a.b.c`,
    event: { kind: "onboarding.job_description_ready", facts: { items: 6, excludable: 3, agentPublished: false } },
    draft: { briefId: BRIEF, payload, versionToken: "jd1.a.b.c" },
  };
  const threadOver = () => {
    const repository = new InMemoryCopilotRepository();
    const audit = { record: vi.fn(async () => undefined) };
    const poster = { post: vi.fn(async (_input: unknown) => undefined) };
    const thread = createOnboardingThreadMessages(repository, { proposals: { proposalRepository: repository, auditService: audit }, accountOf: async () => ACCOUNT });
    thread.bind(poster);
    return { messages: thread.messages, repository, audit, poster };
  };

  it("stores it as Ray's proposal and posts it into the thread under the event the brief names", async () => {
    const { messages, repository, audit, poster } = threadOver();

    await messages.offerJobDescription(offered);

    const [proposal] = repository.proposals;
    expect(proposal).toMatchObject({ targetType: "onboarding_bundle", targetRef: { briefId: BRIEF }, conversationId: THREAD, versionToken: "jd1.a.b.c", payload: { name: "Mira" } });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ accountId: ACCOUNT, eventType: "copilot.proposal.created" }));
    const { draft: _draft, ...post } = offered;
    expect(poster.post).toHaveBeenCalledWith({ ...post, attach: { proposal: { proposalId: proposal.id } } });
  });

  it("offers the same proposal under the same event when a retried job offers it again", async () => {
    const { messages, repository, audit, poster } = threadOver();

    await messages.offerJobDescription(offered);
    await messages.offerJobDescription(offered);

    expect(repository.proposals).toHaveLength(1);
    expect(audit.record).toHaveBeenCalledTimes(1);
    const [first, second] = poster.post.mock.calls.map(([input]) => input);
    expect(second).toEqual(first);
  });

  it("posts nothing once the proposal is on a message, such as Ray's reply that proposed it first", async () => {
    const { messages, repository, poster } = threadOver();
    const { proposal } = await repository.createProposalUnlessPending({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: THREAD, targetType: "onboarding_bundle", targetRef: { briefId: BRIEF }, payload, versionToken: "jd1.a.b.c", evidence: null });
    const reply = await repository.createMessage({ conversationId: THREAD, role: "copilot", content: "Here it is." });
    await repository.attachProposalsToMessage({ proposalIds: [proposal.id], messageId: reply.id, conversationId: THREAD });

    await messages.offerJobDescription(offered);

    expect(poster.post).not.toHaveBeenCalled();
    expect(repository.proposals).toHaveLength(1);
  });
});

