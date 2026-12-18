import { describe, expect, it, vi } from "vitest";

import { buildOnboardingCopilot, createOnboardingThreadMessages, onboardingBundleProposals } from "../../../src/app/composition/onboardingCopilot.js";
import { LaunchCards, OnboardingInterview, OnboardingService, interviewCardTypes, launchCardTypes, type SetupOutcomesReader } from "../../../src/modules/onboarding/public.js";
import { questionDigest } from "../../../src/modules/onboarding/jobs.js";
import {
  COPILOT_ALREADY_RECORDED,
  OperatorCopilotService,
  type CopilotModeContribution,
  type CopilotToolDescriptor,
  type CopilotToolInvocationContext,
} from "../../../src/modules/operatorCopilot/public.js";
import { copilotCardFromTrace, withCopilotCards, type CopilotCardView } from "../../../src/modules/operatorCopilot/messageCards.js";
import { copilotProactiveMessageJob, createCopilotProactiveMessageHandler } from "../../../src/modules/operatorCopilot/proactiveMessages.js";
import { createOnboardingCopilotTools } from "../../../src/modules/operatorCopilot/tools/onboarding.js";
import { noContributedCopilotProposals } from "../../../src/modules/operatorCopilot/proposalContribution.js";
import { AgenticCapabilityRunner, DefaultAgentRuntime, TextRoutedToolCallingGateway, type ModelToolCallingGateway, type ModelToolCallRequest, type ModelToolCallResponse } from "../../../src/shared/agent-runtime/index.js";
import { AppError } from "../../../src/shared/domain/errors.js";
import type { TextGenerationClient } from "../../../src/shared/infra/llm/providerTypes.js";
import { scriptedToolCallingGateway } from "../../support/copilotEvalRunner.js";
import { InMemoryCopilotRepository } from "../../support/inMemoryCopilotRepository.js";
import { streamResult, textResult } from "../../support/llmStubs.js";
import { draftingJobDescription, FakeSourceProgress, InMemoryBriefStore, RecordingJobQueue } from "../../support/inMemoryOnboarding.js";
import { FakeFirstConversations } from "../../support/inMemoryFirstConversation.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const ACCOUNT = "7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const THREAD = "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b";
const SESSION = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const TURN = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const QUESTION = "Is there parking, and a shuttle from the station?";
const MANAGE = ["workspace.agents.read", "workspace.agents.manage", "workspace.documents.manage"];

/** The typed result a refused call returns; the reason is the tool's sentence for Ray. */
const refused = (code: string) => ({ refused: { code, reason: expect.any(String) as unknown as string } });

const pageContext = { view: "other" as const, agentId: null, conversationId: null, selection: null, entities: [] };

const invocation = (copilotConversationId: string | null = THREAD): CopilotToolInvocationContext => ({
  workspaceId: WORKSPACE,
  accountId: ACCOUNT,
  operatorUserId: OPERATOR,
  surface: "dashboard",
  currentAuthorization: { hasAllPermissions: async () => true },
  ...(copilotConversationId ? { copilotConversationId } : {}),
  pageContext,
});

type CopilotOnboardingPort = CopilotModeContribution["tools"]["onboarding"];

const recordingPort = () => ({
  addSource: vi.fn<CopilotOnboardingPort["addSource"]>(async () => ({ sourceId: SESSION, kind: "website", state: "reading", alreadyOnBrief: false })),
  recordAnswer: vi.fn<CopilotOnboardingPort["recordAnswer"]>(async (_thread, answer) => ({ slot: answer.slot, status: "settled", origin: "operator", nextCards: [{ card: "question", slot: "procedure" }], openCard: { card: "question", slot: "procedure" }, jobDescription: { next: "wait" } })),
  cardFor: vi.fn<CopilotOnboardingPort["cardFor"]>(async () => ({ cardType: "question", cardRef: { briefId: SESSION, slot: "first_question" } })),
  jobDescription: vi.fn<CopilotOnboardingPort["jobDescription"]>(async () => ({ state: "not_ready", waitingFor: ["procedure"] })),
});

const toolsOver = (port: CopilotOnboardingPort, repository = new InMemoryCopilotRepository()) => {
  const tools = new Map(createOnboardingCopilotTools({ onboarding: port, onboardingCards: repository, proposalRepository: repository, auditService: { record: async () => {} } }).map((tool) => [tool.name, tool]));
  const invoke = async (name: string, input: unknown, context = invocation()) => {
    const descriptor = tools.get(name) as CopilotToolDescriptor;
    return descriptor.createTool(context).invoke(descriptor.inputSchema.parse(input), { signal: new AbortController().signal } as never);
  };
  return { tools, invoke, repository };
};

describe("Ray's onboarding tools", () => {
  it("each name the brief's thread, never a brief the model picks, and refuse outside a dashboard thread", async () => {
    const port = recordingPort();
    const { invoke } = toolsOver(port);

    await invoke("add_brief_source", { kind: "url", url: "https://inn.example" });
    expect(port.addSource).toHaveBeenCalledWith({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: THREAD }, { kind: "url", url: "https://inn.example" });
    await expect(invoke("record_brief_answer", { slot: "first_question", text: QUESTION }, invocation(null))).resolves.toEqual(refused("not_onboarding_thread"));
    expect(port.recordAnswer).not.toHaveBeenCalled();
  });

  it("ends the turn's tool use with the card it shows or the job description it proposes, never with a source or an answer", () => {
    const { tools } = toolsOver(recordingPort());

    expect([...tools.values()].filter((descriptor) => descriptor.endsToolUse).map((descriptor) => descriptor.name).sort()).toEqual(["propose_job_description", "show_onboarding_card"]);
  });

  it("each tool that records the operator's words admits the result a turn that answers a card returns", () => {
    const { tools } = toolsOver(recordingPort());
    const recording = [...tools.values()].filter((tool) => tool.recordsOperatorWords);
    expect(recording.map((tool) => tool.name).sort()).toEqual(["add_brief_source", "record_brief_answer"]);
    for (const tool of recording) expect(tool.outputSchema.safeParse(COPILOT_ALREADY_RECORDED).success).toBe(true);
  });

  it("maps pasted text with its title and the operator's choice to describe the business", async () => {
    const port = recordingPort();
    const { invoke } = toolsOver(port);

    await invoke("add_brief_source", { kind: "text", text: "Breakfast runs from seven to ten.", title: "House rules" });
    await invoke("add_brief_source", { kind: "tell_myself" });

    expect(port.addSource.mock.calls.map(([, source]) => source)).toEqual([
      { kind: "text", text: "Breakfast runs from seven to ten.", title: "House rules" },
      { kind: "tell_myself" },
    ]);
  });

  it("takes a source only with what its kind needs, refusing one without it as a result, and pasted text up to the brief's own limit", async () => {
    const port = recordingPort();
    const { tools, invoke } = toolsOver(port);
    const input = tools.get("add_brief_source")!.inputSchema;

    await expect(invoke("add_brief_source", { kind: "url" })).resolves.toEqual(refused("url_required"));
    await expect(invoke("add_brief_source", { kind: "text" })).resolves.toEqual(refused("text_required"));
    expect(port.addSource).not.toHaveBeenCalled();
    expect(input.safeParse({ kind: "text", text: "x".repeat(20_000) }).success).toBe(true);
    expect(input.safeParse({ kind: "text", text: "x".repeat(20_001) }).success).toBe(false);
    expect(input.safeParse({ kind: "file", documentIds: [SESSION] }).success).toBe(false);
  });

  it("records an answer as words or a skip, never both, and returns the cards that may follow", async () => {
    const port = recordingPort();
    const { tools, invoke } = toolsOver(port);
    const input = tools.get("record_brief_answer")!.inputSchema;

    // A call with nothing to record is how Ray once tried to ask the next question: it comes back as a result Ray reads.
    await expect(invoke("record_brief_answer", { slot: "procedure" })).resolves.toEqual(refused("answer_missing"));
    await expect(invoke("record_brief_answer", { slot: "procedure", text: "Call the desk", skip: true })).resolves.toEqual(refused("answer_and_skip"));
    expect(port.recordAnswer).not.toHaveBeenCalled();
    expect(input.safeParse({ slot: "name", text: "Ava" }).success).toBe(false);
    await expect(invoke("record_brief_answer", { slot: "procedure", skip: true })).resolves.toEqual({
      slot: "procedure", status: "settled", origin: "operator", nextCards: [{ card: "question", slot: "procedure" }],
      openCard: { card: "question", slot: "procedure" }, jobDescription: { next: "wait" },
    });
    expect(port.recordAnswer).toHaveBeenCalledWith(expect.objectContaining({ conversationId: THREAD }), { slot: "procedure", skip: true });
  });

  it("records the operator's verdict on the first answer, with what was wrong as its correction", async () => {
    const port = recordingPort();
    const { tools, invoke } = toolsOver(port);
    const input = tools.get("record_brief_answer")!.inputSchema;

    await expect(invoke("record_brief_answer", { slot: "first_answer" })).resolves.toEqual(refused("verdict_missing"));
    await expect(invoke("record_brief_answer", { slot: "first_answer", verdict: "right", skip: true })).resolves.toEqual(refused("verdict_not_skippable"));
    await expect(invoke("record_brief_answer", { slot: "procedure", verdict: "right" })).resolves.toEqual(refused("verdict_only_for_first_answer"));
    expect(input.safeParse({ slot: "voice_adjustment", text: "Warmer." }).success).toBe(true);
    await invoke("record_brief_answer", { slot: "first_answer", verdict: "right" });
    await invoke("record_brief_answer", { slot: "first_answer", verdict: "not_quite", text: "The shuttle runs on weekends only." });

    expect(port.recordAnswer.mock.calls.map(([, answer]) => answer)).toEqual([
      { slot: "first_answer", verdict: "right" },
      { slot: "first_answer", verdict: "not_quite", correction: "The shuttle runs on weekends only." },
    ]);
  });

  it("shows a card by creating its row in this thread from the brief's answer, and returns its id", async () => {
    const port = recordingPort();
    const { invoke, repository } = toolsOver(port);

    const output = await invoke("show_onboarding_card", { card: "question" }) as { cardId: string; cardType: string };

    // The brief picks the question: Ray names the card, never its slot.
    expect(port.cardFor).toHaveBeenCalledWith(expect.objectContaining({ conversationId: THREAD }), "question");
    expect(output).toMatchObject({ cardType: "question", slot: "first_question", alreadyOpen: false });
    expect(repository.cards).toEqual([expect.objectContaining({ id: output.cardId, conversationId: THREAD, cardType: "question", cardRef: { briefId: SESSION, slot: "first_question" } })]);
  });

  it("points at the same card while it is unanswered instead of showing it twice, and shows a new one once it is answered", async () => {
    const { invoke, repository } = toolsOver(recordingPort());
    const show = () => invoke("show_onboarding_card", { card: "question" }) as Promise<{ cardId: string; alreadyOpen: boolean }>;

    const first = await show();
    // The turn that showed it ends with its reply carrying it.
    await repository.attachCardsToMessage({ workspaceId: WORKSPACE, conversationId: THREAD, cardIds: [first.cardId], messageId: (await repository.createMessage({ conversationId: THREAD, role: "copilot", content: "Here is the question." })).id });
    const again = await show();
    await repository.markCardAnswered({ workspaceId: WORKSPACE, cardId: first.cardId, answeredAt: new Date() });
    const after = await show();

    expect(again).toEqual({ ...first, alreadyOpen: true });
    expect(first.alreadyOpen).toBe(false);
    expect(after.cardId).not.toBe(first.cardId);
    expect(repository.cards).toHaveLength(2);
  });

  it("shows a card once a turn: the same card again in that turn is refused, and a later turn points at it", async () => {
    const { tools, repository } = toolsOver(recordingPort());
    const descriptor = tools.get("show_onboarding_card") as CopilotToolDescriptor;
    const turnTool = descriptor.createTool(invocation());
    const show = (tool = turnTool) => tool.invoke({ card: "question" }, { signal: new AbortController().signal } as never) as Promise<{ cardId: string; alreadyOpen: boolean }>;

    const first = await show();
    const again = await show();
    await repository.attachCardsToMessage({ workspaceId: WORKSPACE, conversationId: THREAD, cardIds: [first.cardId], messageId: (await repository.createMessage({ conversationId: THREAD, role: "copilot", content: "Here is the question." })).id });
    const nextTurn = await show(descriptor.createTool(invocation()));

    expect(again).toEqual(refused("card_already_shown"));
    expect(nextTurn).toEqual({ ...first, alreadyOpen: true });
    expect(repository.cards).toHaveLength(1);
  });

  it("creates no card the brief refuses, and names only the cards the brief can show", async () => {
    const port = recordingPort();
    port.cardFor.mockRejectedValueOnce(new AppError(409, "card_not_allowed", "The interview does not ask that card now."));
    const { invoke, repository, tools } = toolsOver(port);

    await expect(invoke("show_onboarding_card", { card: "question" })).resolves.toEqual({ refused: { code: "card_not_allowed", reason: "The interview does not ask that card now." } });
    expect(repository.cards).toEqual([]);
    const input = tools.get("show_onboarding_card")!.inputSchema;
    // The first answer's and the first conversation's cards arrive with the events that report them.
    expect(input.safeParse({ card: "first_answer" }).success).toBe(false);
    expect(input.safeParse({ card: "first_conversation" }).success).toBe(false);
    expect(input.safeParse({ card: "go_live" }).success).toBe(true);
    expect(input.safeParse({ card: "question", slot: "procedure" }).success).toBe(false);
    expect(input.safeParse({ card: "voice" }).success).toBe(true);
    expect(input.safeParse({ card: "sources" }).success).toBe(true);
  });

  it("returns only the brief's own refusals as results, and lets any other failure fail the call", async () => {
    const port = recordingPort();
    port.recordAnswer.mockRejectedValueOnce(new Error("connection reset"));
    port.addSource.mockRejectedValueOnce(new AppError(503, "crawler_unavailable", "The crawler is down."));
    const { invoke } = toolsOver(port);

    await expect(invoke("record_brief_answer", { slot: "procedure", text: "Call the desk" })).rejects.toThrow("connection reset");
    await expect(invoke("add_brief_source", { kind: "url", url: "https://inn.example" })).rejects.toMatchObject({ code: "crawler_unavailable" });
  });
});

const outcomesReader = (snapshot: { briefId: string | null }): SetupOutcomesReader => ({
  read: async () => ({ agentId: AGENT, briefId: snapshot.briefId, onboardingState: "open", hasProductionConversation: false, outcomes: [] }),
});

/** The brief and Ray wired the way composition wires them, over memory. */
const composed = (runtimeReply = "Your assistant is reading your site.") => {
  const briefs = new InMemoryBriefStore();
  briefs.agentsByWorkspace.set(WORKSPACE, { defaultAgentId: AGENT, agentIds: [AGENT] });
  const progress = new FakeSourceProgress();
  const jobs = new RecordingJobQueue();
  const repository = new InMemoryCopilotRepository();
  const snapshot: { briefId: string | null } = { briefId: null };
  const outcomes = outcomesReader(snapshot);
  const websites = { crawlingEnabled: true, register: vi.fn(async ({ url }: { url: string }) => ({ documentSourceId: SESSION, url })) };
  const jobDescription = draftingJobDescription(briefs);
  const threadMessages = createOnboardingThreadMessages(repository, { proposals: { proposalRepository: repository, auditService: { record: async () => {} } }, accountOf: async () => ACCOUNT });
  // Pasted text becomes one document, held under the key it was stored with.
  const createText = async ({ title, key }: { title: string; key?: string }) => {
    progress.documentsById.set(SESSION, { documentId: SESSION, title, status: "processing", failure: null });
    if (key) progress.keysById.set(SESSION, key);
    return { documentId: SESSION };
  };
  const service = new OnboardingService({ briefs, progress, websites, documents: { createText }, jobs, outcomes, messages: threadMessages.messages });
  const answers = { readAnswer: vi.fn(async (): Promise<string | null> => "Yes: twelve spaces behind the barn.") };
  const live = { published: true, hasPublicDoor: true };
  const conversations = new FakeFirstConversations();
  const launchAudit = { record: vi.fn(async () => undefined) };
  const launch = new LaunchCards({ briefs, live: { read: async () => live }, conversations, audit: launchAudit });
  const interview = new OnboardingInterview({ briefs, progress, outcomes, service, answers, websites, jobDescription, live: { read: async () => live }, proposals: onboardingBundleProposals(repository) });
  const copilot = buildOnboardingCopilot({ interview, launch, threads: repository, queue: jobs, messages: threadMessages });
  const proactive = createCopilotProactiveMessageHandler({
    threads: repository,
    cards: copilot.cards,
    capabilityRunner: { runStreaming: () => ({ events: (async function* () {})(), result: Promise.resolve({ terminatedReason: "completed" as const, finalMessage: runtimeReply, stepsTaken: 1, toolResultTokensUsed: 0, wallTimeMs: 1 }) }) },
    prompt: "You are Ray.",
    workspaceRouteKeyResolver: { resolveWorkspaceKey: async () => "inn" },
    metrics: null,
    logger: null,
  });
  /** Runs every queued proactive message, the way the worker would. */
  const deliver = async () => {
    for (const request of jobs.requests.filter((queued) => queued.kind === copilotProactiveMessageJob.kind)) {
      await proactive.run(copilotProactiveMessageJob.payload.parse(request.payload), { jobId: "job", attempt: 1, signal: new AbortController().signal });
    }
  };
  const start = async () => {
    const { brief } = await service.startBrief({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, agentId: null, operatorLanguage: "de" });
    snapshot.briefId = brief.id;
    return brief;
  };
  const audits: Array<{ eventType: string; metadata: Record<string, unknown> }> = [];
  const reservations: string[] = [];
  const copilotServiceOver = (gateway: ModelToolCallingGateway) => new OperatorCopilotService({
    contributedProposals: noContributedCopilotProposals,
    repository,
    threads: repository,
    mode: copilot,
    modePrompts: { onboarding: "Onboarding section." },
    capabilityRunner: new AgenticCapabilityRunner({ runtime: new DefaultAgentRuntime({ gateway }) }),
    usageLimitPolicy: { reserveAnswer: async (input: { usage: string }) => { reservations.push(input.usage); return { commit: async () => {}, release: async () => {} }; } } as unknown as ConstructorParameters<typeof OperatorCopilotService>[0]["usageLimitPolicy"],
    auditService: { record: async (event) => { audits.push({ eventType: event.eventType, metadata: event.metadata }); } },
    workspaceRouteKeyResolver: { resolveWorkspaceKey: async () => "inn" },
    prompt: "You are Ray.",
    tools: createOnboardingCopilotTools({ ...copilot.tools, proposalRepository: repository, auditService: { record: async () => {} } }),
    contextContributors: [],
    currentAuthorization: { hasAllPermissions: async () => true },
  });
  const copilotService = (plan: ReadonlyArray<{ tool: string; input: unknown }>) => copilotServiceOver(scriptedToolCallingGateway(plan, "Here is the first question."));
  const turn = async (service: OperatorCopilotService, conversationId: string, extra: { message?: string; cardAnswer?: { cardId: string; answer: unknown } } = {}) => {
    const events: Array<{ event: string; data: unknown }> = [];
    for await (const event of service.runTurn({
      surface: "dashboard", workspaceId: WORKSPACE, accountId: ACCOUNT, operatorUserId: OPERATOR, conversationId,
      message: extra.message ?? "Which question comes first?", pageContext, permissions: new Set(MANAGE),
      ...(extra.cardAnswer ? { cardAnswer: extra.cardAnswer } : {}),
    })) events.push(event);
    return events;
  };
  return { briefs, progress, jobs, repository, copilot, service, interview, start, deliver, copilotService, copilotServiceOver, audits, turn, answers, live, conversations, launchAudit, reservations };
};

describe("the onboarding thread as composition wires it", () => {
  it("reads the job description's proposal at a version as pending, dismissed, or neither", async () => {
    const repository = new InMemoryCopilotRepository();
    const proposals = onboardingBundleProposals(repository);
    const at = { workspaceId: WORKSPACE, conversationId: THREAD, operatorUserId: OPERATOR, briefId: SESSION, versionToken: "jd1.a.b.c" };
    const draft = { workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: THREAD, targetType: "onboarding_bundle" as const, targetRef: { briefId: SESSION }, payload: {}, versionToken: "jd1.a.b.c", evidence: null };
    const settle = (id: string, status: "dismissed" | "failed") => repository.updateProposalOutcome({ id, workspaceId: WORKSPACE, operatorUserId: OPERATOR, status, applyClaimGuard: { state: "free", claimTtlSeconds: 60 } });

    expect(await proposals.stateAt(at)).toBeNull();
    const { proposal } = await repository.createProposalUnlessPending(draft);
    expect(await proposals.stateAt(at)).toBe("pending");
    await settle(proposal.id, "dismissed");
    expect(await proposals.stateAt(at)).toBe("dismissed");
    // Asked for again, it is drafted anew; one whose apply failed is drafted again too.
    const { proposal: again } = await repository.createProposalUnlessPending(draft);
    expect(await proposals.stateAt(at)).toBe("pending");
    await settle(again.id, "failed");
    expect(await proposals.stateAt(at)).toBeNull();
  });

  it("registers exactly the brief's card types", () => {
    expect([...composed().copilot.cards.keys()].sort()).toEqual([...interviewCardTypes, ...launchCardTypes].sort());
  });

  it("opens the brief's Ray thread and posts the sources card there as a Ray line", async () => {
    const world = composed();
    const brief = await world.start();
    await world.deliver();

    const thread = brief.copilotConversationId!;
    const reloaded = await world.copilotService([]).get(WORKSPACE, OPERATOR, thread);
    expect(reloaded?.messages).toEqual([expect.objectContaining({ role: "copilot", content: "Your assistant is reading your site.", cards: [expect.objectContaining({ cardType: "sources", data: { given: [], accepts: { website: true, pastedTextMaxChars: 20_000, filesPerSource: 10 } } })] })]);
  });

  it("runs the bound thread in onboarding mode and every other thread in the default mode", async () => {
    const world = composed();
    const brief = await world.start();
    const other = await world.repository.createConversation({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, title: null });

    await expect(world.copilot.modes.modeFor({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: brief.copilotConversationId! }))
      .resolves.toEqual({ mode: "onboarding", briefId: brief.id, threadIds: [brief.copilotConversationId] });
    await expect(world.copilot.modes.modeFor({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: other.id })).resolves.toEqual({ mode: "default" });
  });

  it("streams a shown question card that is the card a reload shows, and settles its answer on the brief", async () => {
    const world = composed();
    const brief = await world.start();
    await world.briefs.writeSlot({ briefId: brief.id, key: "likely_questions", value: { items: [{ text: "Is there parking?", confidence: "medium", sourceRef: null }] }, origin: "source", status: "proposed", sourceRef: null });
    const thread = brief.copilotConversationId!;
    const service = world.copilotService([{ tool: "show_onboarding_card", input: { card: "question" } }]);

    const events = await world.turn(service, thread);

    const streamed = events.filter((event) => event.event === "card").map((event) => event.data as CopilotCardView);
    expect(streamed).toEqual([expect.objectContaining({ cardType: "question", data: { slot: "first_question", status: "pending", chips: [{ index: 0, text: "Is there parking?" }] } })]);
    const reloaded = await service.get(WORKSPACE, OPERATOR, thread);
    expect(reloaded?.messages.at(-1)?.cards).toEqual(streamed);

    await world.turn(world.copilotService([]), thread, { message: "Is there parking?", cardAnswer: { cardId: streamed[0].cardId, answer: { chip: 0, text: "Is there parking?" } } });
    expect((await world.briefs.listSlots(brief.id)).find((slot) => slot.key === "first_question")).toMatchObject({ status: "settled", origin: "operator", value: { text: "Is there parking?" } });
  });

  it("ends the turn's tool use once a card is shown, so a second ask for it never runs and the turn replies", async () => {
    const world = composed();
    const brief = await world.start();
    const show = { tool: "show_onboarding_card", input: { card: "question" } };

    const events = await world.turn(world.copilotService([show, show]), brief.copilotConversationId!);

    expect(events.filter((event) => event.event === "card")).toHaveLength(1);
    expect(events.filter((event) => event.event === "activity").map((event) => (event.data as { stage: string }).stage)).toEqual(["started", "completed"]);
    expect(events).toContainEqual({ event: "chunk", data: { text: "Here is the first question." } });
    expect(events).toContainEqual({ event: "outcome", data: { status: "completed" } });
  });

  it("tells Ray that text it gives again is already on the brief, and keeps one source", async () => {
    const world = composed();
    const brief = await world.start();
    const tool = createOnboardingCopilotTools({ ...world.copilot.tools, proposalRepository: world.repository, auditService: { record: async () => {} } }).find((descriptor) => descriptor.name === "add_brief_source")!;
    const add = () => tool.createTool(invocation(brief.copilotConversationId)).invoke(tool.inputSchema.parse({ kind: "text", text: "Breakfast runs from seven to ten." }), { signal: new AbortController().signal } as never);

    const first = await add();
    const again = await add();

    expect(first).toMatchObject({ kind: "text", alreadyOnBrief: false });
    expect(again).toEqual({ ...(first as object), alreadyOnBrief: true });
    expect(tool.outputSchema.safeParse(again).success).toBe(true);
    expect(await world.briefs.listSources(brief.id)).toHaveLength(1);
  });

  it("records nothing more from a turn that answers a card, so text pasted on the sources card is added once and nothing reads as failed", async () => {
    const world = composed();
    const brief = await world.start();
    await world.deliver();
    const thread = brief.copilotConversationId!;
    const opening = (await world.repository.listCards({ workspaceId: WORKSPACE, conversationId: thread }))[0];
    // What Ray sent live: the paste added again, with words made up from the card's label.
    const service = world.copilotService([{ tool: "add_brief_source", input: { kind: "text", text: "Guest guide", title: "Guest guide" } }]);

    const events = await world.turn(service, thread, { message: "Pasted text: Guest guide", cardAnswer: { cardId: opening.id, answer: { text: "Breakfast runs from seven to ten.", title: "Guest guide" } } });

    expect((await world.briefs.listSources(brief.id)).map((source) => source.kind)).toEqual(["text"]);
    expect(events).toContainEqual({ event: "outcome", data: { status: "completed" } });
    expect(events.filter((event) => event.event === "activity").map((event) => (event.data as { stage: string }).stage)).toEqual(["started", "completed"]);
    expect(world.audits.find((audit) => audit.eventType === "copilot.turn.completed")?.metadata).toMatchObject({ toolCalls: 1, toolFailures: 0, toolFailureCodes: [] });
    const reloaded = await world.copilotService([]).get(WORKSPACE, OPERATOR, thread);
    expect(reloaded?.messages.at(-1)?.activity).toEqual([{ tool: "Adding material to the brief", outcome: "completed" }]);

    // A message the operator writes is theirs to record.
    await world.turn(world.copilotService([{ tool: "add_brief_source", input: { kind: "text", text: "Check-out is at eleven." } }]), thread, { message: "Check-out is at eleven." });
    expect((await world.briefs.listSources(brief.id)).map((source) => source.kind)).toEqual(["text", "text"]);
  });

  it("keeps Ray's tools after a record a card's answer made a no-op, so the card it shows next still runs", async () => {
    const world = composed();
    const brief = await world.start();
    await world.deliver();
    const thread = brief.copilotConversationId!;
    const opening = (await world.repository.listCards({ workspaceId: WORKSPACE, conversationId: thread }))[0];
    const service = world.copilotService([
      { tool: "add_brief_source", input: { kind: "url", url: "https://inn.example" } },
      { tool: "show_onboarding_card", input: { card: "sources" } },
    ]);

    const events = await world.turn(service, thread, { message: "Here is our site.", cardAnswer: { cardId: opening.id, answer: { url: "https://inn.example" } } });

    expect(events.filter((event) => event.event === "activity").map((event) => (event.data as { tool: string; stage: string }).stage)).toEqual(["started", "completed", "started", "completed"]);
    // The question the brief asks next comes with the reply, and the sources card Ray shows follows it.
    expect(events.filter((event) => event.event === "card").map((event) => (event.data as CopilotCardView).cardType)).toEqual(["question", "sources"]);
    expect(events).toContainEqual({ event: "outcome", data: { status: "completed" } });
  });

  /** A model that answers every step with this line and calls nothing, keeping what each step was told. */
  const listeningGateway = (line: string) => {
    const requests: ModelToolCallRequest[] = [];
    const gateway: ModelToolCallingGateway = { request: async (request) => { requests.push(request); return { assistantMessage: line, toolCalls: [] }; } };
    const toldFirst = () => requests[0]?.transcript.filter((entry) => entry.role === "user").map((entry) => entry.content).join("\n") ?? "";
    return { gateway, toldFirst };
  };

  it("shows the card the brief asks next with the reply to a card answer, and tells Ray which card it is", async () => {
    const world = composed();
    const brief = await world.start();
    await world.briefs.writeSlot({ briefId: brief.id, key: "likely_questions", value: { items: [{ text: "Is there parking?", confidence: "medium", sourceRef: null }] }, origin: "source", status: "proposed", sourceRef: null });
    await world.deliver();
    const thread = brief.copilotConversationId!;
    const opening = (await world.repository.listCards({ workspaceId: WORKSPACE, conversationId: thread }))[0];
    const { gateway, toldFirst } = listeningGateway("Thanks. Now the question your guests ask most.");

    const events = await world.turn(world.copilotServiceOver(gateway), thread, { message: "Here is our site.", cardAnswer: { cardId: opening.id, answer: { url: "https://inn.example" } } });

    const shown = events.filter((event) => event.event === "card").map((event) => event.data as CopilotCardView);
    expect(shown).toEqual([expect.objectContaining({ cardType: "question", data: expect.objectContaining({ slot: "first_question", chips: [{ index: 0, text: "Is there parking?" }] }) })]);
    expect(toldFirst()).toContain(`The card of type "question" (the brief's "first_question" question) is shown with your reply`);
    const reloaded = await world.copilotService([]).get(WORKSPACE, OPERATOR, thread);
    expect(reloaded?.messages.at(-1)).toMatchObject({ role: "copilot", content: "Thanks. Now the question your guests ask most.", cards: shown });

    // The card shown with the reply is the brief's question: answering it records the first question.
    await world.turn(world.copilotServiceOver(listeningGateway("Noted.").gateway), thread, { message: "Is there parking?", cardAnswer: { cardId: shown[0].cardId, answer: { chip: 0, text: "Is there parking?" } } });
    expect((await world.briefs.listSlots(brief.id)).find((slot) => slot.key === "first_question")).toMatchObject({ status: "settled", value: { text: "Is there parking?" } });
  });

  it("tells Ray that the card the server shows with this reply is on it, not above, when Ray asks for it too", async () => {
    const world = composed();
    const brief = await world.start();
    await world.deliver();
    const thread = brief.copilotConversationId!;
    const opening = (await world.repository.listCards({ workspaceId: WORKSPACE, conversationId: thread }))[0];
    const requests: ModelToolCallRequest[] = [];
    const steps: ModelToolCallResponse[] = [
      { assistantMessage: "", toolCalls: [{ callId: "show", toolName: "show_onboarding_card", rawArguments: JSON.stringify({ card: "question" }) }] },
      { assistantMessage: "Now the question your guests ask most.", toolCalls: [] },
    ];
    const gateway: ModelToolCallingGateway = { request: async (request) => { requests.push(request); return steps.shift() ?? { assistantMessage: "Done.", toolCalls: [] }; } };

    const events = await world.turn(world.copilotServiceOver(gateway), thread, { message: "Here is our site.", cardAnswer: { cardId: opening.id, answer: { url: "https://inn.example" } } });

    expect(events.filter((event) => event.event === "card").map((event) => (event.data as CopilotCardView).cardType)).toEqual(["question"]);
    const result = requests[1]?.transcript.find((entry) => entry.role === "tool");
    expect(JSON.parse(result?.content ?? "{}")).toMatchObject({ cardType: "question", alreadyOpen: false });
  });

  it("points Ray at the card the brief asks next while it is still open above, instead of showing it twice", async () => {
    const world = composed();
    const brief = await world.start();
    await world.deliver();
    const thread = brief.copilotConversationId!;
    const opening = (await world.repository.listCards({ workspaceId: WORKSPACE, conversationId: thread }))[0];
    await world.turn(world.copilotServiceOver(listeningGateway("Thanks.").gateway), thread, { message: "Here is our site.", cardAnswer: { cardId: opening.id, answer: { url: "https://inn.example" } } });
    const more = (await world.turn(world.copilotService([{ tool: "show_onboarding_card", input: { card: "sources" } }]), thread, { message: "I have a guide too." }))
      .filter((event) => event.event === "card").map((event) => event.data as CopilotCardView);
    const { gateway, toldFirst } = listeningGateway("Added. The question is still above.");

    const events = await world.turn(world.copilotServiceOver(gateway), thread, { message: "Pasted text: Guest guide", cardAnswer: { cardId: more[0].cardId, answer: { text: "Breakfast runs from seven to ten.", title: "Guest guide" } } });

    expect(events.filter((event) => event.event === "card")).toEqual([]);
    expect(toldFirst()).toContain(`The card of type "question" (the brief's "first_question" question) is still open above`);
    // Ray is told to name what the brief asks, not to describe the card as a question already answered.
    expect(toldFirst()).toContain("names what the context's `openCard` asks");
    const questionCards = (await world.repository.listCards({ workspaceId: WORKSPACE, conversationId: thread })).filter((card) => card.cardType === "question");
    expect(questionCards).toHaveLength(1);
  });

  it("shows nothing with the reply to a card answer the brief asks nothing after", async () => {
    const world = composed();
    const { brief, thread, card } = await firstAnswerCard(world);
    await world.briefs.writeSlot({ briefId: brief.id, key: "procedure", value: { text: "The front desk takes over, by email." }, origin: "operator", status: "settled", sourceRef: null });
    const { gateway, toldFirst } = listeningGateway("Thanks.");

    const events = await world.turn(world.copilotServiceOver(gateway), thread, { message: "That's right", cardAnswer: { cardId: card.id, answer: { verdict: "right" } } });

    expect(events.filter((event) => event.event === "card")).toEqual([]);
    expect(toldFirst()).not.toContain("shown with your reply");
    expect(toldFirst()).not.toContain("still open above");
  });

  it("shows the sources card again once the opening one is answered, so files can follow a site", async () => {
    const world = composed();
    const brief = await world.start();
    await world.deliver();
    const thread = brief.copilotConversationId!;
    const opening = (await world.repository.listCards({ workspaceId: WORKSPACE, conversationId: thread }))[0];
    await world.turn(world.copilotService([]), thread, { message: "Here is our site.", cardAnswer: { cardId: opening.id, answer: { url: "https://inn.example" } } });

    const events = await world.turn(world.copilotService([{ tool: "show_onboarding_card", input: { card: "sources" } }]), thread, { message: "I also have a brochure." });
    const shown = events.filter((event) => event.event === "card").map((event) => event.data as CopilotCardView);
    world.progress.documentsById.set(SESSION, { documentId: SESSION, title: "brochure.pdf", status: "processing", failure: null });
    await world.turn(world.copilotService([]), thread, { message: "Uploaded.", cardAnswer: { cardId: shown[0].cardId, answer: { documentIds: [SESSION] } } });

    expect(shown).toEqual([expect.objectContaining({ cardType: "sources", data: expect.objectContaining({ given: [{ kind: "website", state: "waiting_to_start" }] }) })]);
    expect(shown[0].cardId).not.toBe(opening.id);
    expect((await world.briefs.listSources(brief.id)).map((source) => source.kind)).toEqual(["website", "file"]);
  });

  /** A brief whose first answer is ready, and the card its thread shows it on. */
  const firstAnswerCard = async (world: ReturnType<typeof composed>) => {
    const brief = await world.start();
    await world.service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "tell_myself" } });
    await world.briefs.writeSlot({ briefId: brief.id, key: "first_question", value: { text: QUESTION, language: null }, origin: "operator", status: "settled", sourceRef: null });
    await world.briefs.writeSlot({ briefId: brief.id, key: "first_answer", value: { question: QUESTION, testSessionId: SESSION, turnId: TURN, attemptId: TURN, readSoFar: { pages: 2, files: 0 }, cited: [] }, origin: "generated", status: "settled", sourceRef: null });
    await world.start();
    await world.deliver();
    const thread = brief.copilotConversationId!;
    const card = (await world.repository.listCards({ workspaceId: WORKSPACE, conversationId: thread })).find((row) => row.cardType === "first_answer")!;
    return { brief, thread, card };
  };

  it("answers the first-answer card, records nothing more from its turn, and streams its reply once", async () => {
    const world = composed();
    const { brief, thread, card } = await firstAnswerCard(world);
    const reply = "Noted that the first answer is right. What should happen when a guest needs a person?";
    // What Ray sent live: its reply alongside a record of the next question that holds no answer, twice over.
    // The turn answers a card, so each record records nothing and reads as done.
    const askingThroughTheTool: ModelToolCallResponse = { assistantMessage: reply, toolCalls: [{ callId: "record-procedure", toolName: "record_brief_answer", rawArguments: JSON.stringify({ slot: "procedure" }) }] };
    const steps = [askingThroughTheTool, askingThroughTheTool, { assistantMessage: reply, toolCalls: [] }];
    const gateway: ModelToolCallingGateway = { request: async () => steps.shift() ?? { assistantMessage: reply, toolCalls: [] } };

    const events = await world.turn(world.copilotServiceOver(gateway), thread, { message: "That's right", cardAnswer: { cardId: card.id, answer: { verdict: "right" } } });

    expect(events.filter((event) => event.event === "chunk")).toEqual([{ event: "chunk", data: { text: reply } }]);
    expect(events.filter((event) => event.event === "activity").map((event) => (event.data as { stage: string }).stage)).toEqual(["started", "completed", "started", "completed"]);
    expect(events).toContainEqual({ event: "outcome", data: { status: "completed" } });
    expect(world.audits.find((audit) => audit.eventType === "copilot.turn.completed")?.metadata).toMatchObject({
      toolFailures: 0, toolFailureCodes: [],
    });
    const reloaded = await world.copilotService([]).get(WORKSPACE, OPERATOR, thread);
    expect(reloaded?.messages.at(-1)).toMatchObject({ role: "copilot", content: reply, outcome: "completed" });
    const slots = await world.briefs.listSlots(brief.id);
    expect(slots.find((slot) => slot.key === "first_answer_verdict")?.value).toMatchObject({ verdict: "right" });
    expect(slots.find((slot) => slot.key === "procedure")).toBeUndefined();

    const followUp = await world.turn(world.copilotService([{ tool: "record_brief_answer", input: { slot: "procedure", text: "The front desk takes over, by email." } }]), thread, { message: "The front desk takes over, by email." });

    expect(followUp).toContainEqual({ event: "outcome", data: { status: "completed" } });
    expect(followUp.filter((event) => event.event === "activity").map((event) => (event.data as { stage: string }).stage)).toEqual(["started", "completed"]);
    expect((await world.briefs.listSlots(brief.id)).find((slot) => slot.key === "procedure")).toMatchObject({ status: "settled", value: { text: "The front desk takes over, by email." } });
  });

  it("stores the reply a model wrote inside the protocol's own object as its words, never as the object", async () => {
    const world = composed();
    const { thread, card } = await firstAnswerCard(world);
    // What Ray stored live after "That's right": its reply and a record of the verdict, written as the text of a reply that called nothing.
    const meant = {
      text: "Got it.\n\nWhat should your assistant do when a guest needs a person: **transfer to you**, **collect a message**, or something else?",
      tool_calls: [{ id: "record1", name: "record_brief_answer", arguments: { slot: "first_answer", verdict: "right" } }],
    };
    const reply = "Thanks. What should your assistant do when a guest needs a person?";
    const completions = [JSON.stringify({ text: JSON.stringify(meant), tool_calls: [] }), JSON.stringify({ text: reply, tool_calls: [] })];
    const model: TextGenerationClient = {
      metadata: { capability: "chat", provider: "openai", model: "test-model" },
      complete: async () => textResult(completions.shift() ?? JSON.stringify({ text: reply, tool_calls: [] })),
      stream: () => streamResult([]),
    };

    const events = await world.turn(world.copilotServiceOver(new TextRoutedToolCallingGateway(model)), thread, { message: "That's right", cardAnswer: { cardId: card.id, answer: { verdict: "right" } } });

    expect(events.filter((event) => event.event === "chunk")).toEqual([{ event: "chunk", data: { text: reply } }]);
    expect(world.audits.find((audit) => audit.eventType === "copilot.turn.completed")?.metadata).toMatchObject({ toolCalls: 1, toolFailures: 0, toolFailureCodes: [] });
    const reloaded = await world.copilotService([]).get(WORKSPACE, OPERATOR, thread);
    expect(reloaded?.messages.at(-1)).toMatchObject({ role: "copilot", content: reply, outcome: "completed" });
  });

  it("presents each of the brief's cards live exactly as a reload presents it", async () => {
    const world = composed();
    const brief = await world.start();
    await world.briefs.writeSlot({ briefId: brief.id, key: "first_question", value: { text: QUESTION, language: null }, origin: "operator", status: "settled", sourceRef: null });
    await world.briefs.writeSlot({ briefId: brief.id, key: "first_answer", value: { question: QUESTION, testSessionId: SESSION, turnId: TURN, attemptId: TURN, readSoFar: { pages: 2, files: 0 }, cited: [] }, origin: "generated", status: "settled", sourceRef: null });
    const voice = { label: "Calm", line: "Calm and warm.", style: "Speak calmly.", greeting: "Welcome.", sample: null, sourceRef: null };
    await world.briefs.writeSlot({ briefId: brief.id, key: "voice_options", value: { voices: [voice], names: [{ text: "Mira", reason: "Short." }], noVoiceInSource: true }, origin: "generated", status: "settled", sourceRef: null });
    const thread = brief.copilotConversationId!;
    const message = await world.repository.createMessage({ conversationId: thread, role: "copilot", content: "Cards." });
    const identityRef = async (card: "voice" | "name") => (await world.copilot.tools.onboarding.cardFor({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: thread }, card)).cardRef;
    const refs = {
      sources: { briefId: brief.id },
      question: { briefId: brief.id, slot: "procedure" },
      first_answer: { briefId: brief.id, questionDigest: questionDigest(QUESTION) },
      voice: await identityRef("voice"),
      name: await identityRef("name"),
    };
    const deps = { threads: world.repository, cards: world.copilot.cards };
    const scope = { workspaceId: WORKSPACE, conversationId: thread };

    const live: CopilotCardView[] = [];
    for (const cardType of interviewCardTypes) {
      const card = await world.repository.createCard({ ...scope, cardType, cardRef: refs[cardType] });
      const view = await copilotCardFromTrace(deps, { kind: "tool_call_completed", callId: card.id, toolName: "show_onboarding_card", output: { cardId: card.id, cardType } } as never, scope, (error) => { throw error; });
      await world.repository.attachCardsToMessage({ ...scope, cardIds: [card.id], messageId: message.id });
      live.push(view!);
    }
    const reloaded = await withCopilotCards(deps, scope, [message], (error) => { throw error; });

    expect(live.map((view) => view.cardType)).toEqual(["sources", "question", "first_answer", "voice", "name"]);
    expect(live.find((view) => view.cardType === "name")?.data).toMatchObject({ names: [{ index: 0, text: "Mira", reason: "Short." }], chosen: null });
    expect(live.find((view) => view.cardType === "first_answer")?.data).toMatchObject({ question: QUESTION, answer: "Yes: twelve spaces behind the barn.", testSessionId: SESSION });
    expect(reloaded[0].cards).toEqual(live);
  });
});

describe("the cards that close the onboarding thread as composition wires them", () => {
  const CONVERSATION = "5c4d3e2f-1a0b-4c9d-8e7f-6a5b4c3d2e1f";
  const signedBrief = async (world: ReturnType<typeof composed>) => {
    const brief = await world.start();
    world.briefs.briefs.set(brief.id, { ...world.briefs.briefs.get(brief.id)!, signedAt: new Date("2026-12-01T10:00:00Z") });
    return { brief, thread: brief.copilotConversationId! };
  };
  const deliverySeen = (world: ReturnType<typeof composed>, latestDelivery: string | null) => world.conversations.byId.set(CONVERSATION, {
    conversationId: CONVERSATION, startedAt: new Date("2026-12-02T09:30:00Z"), channel: "anonymous", routine: { routineId: "change-a-booking", outcome: "handoff" }, routineHandedOff: true, latestDelivery,
  });

  it("shows the go-live card once the job description is signed, live exactly as a reload shows it", async () => {
    const world = composed();
    world.live.published = false;
    world.live.hasPublicDoor = false;
    const { brief, thread } = await signedBrief(world);
    const service = world.copilotService([{ tool: "show_onboarding_card", input: { card: "go_live" } }]);

    const events = await world.turn(service, thread);

    const streamed = events.filter((event) => event.event === "card").map((event) => event.data as CopilotCardView);
    expect(streamed).toEqual([expect.objectContaining({ cardType: "go_live", data: expect.objectContaining({ agentId: AGENT, published: false, publicDoor: false, linkSwitchDefault: true }) })]);
    expect((await service.get(WORKSPACE, OPERATOR, thread))?.messages.at(-1)?.cards).toEqual(streamed);
    expect(brief.copilotConversationId).toBe(thread);
  });

  it("answers the go-live card against the agent's real state: refused until published, then taken", async () => {
    const world = composed();
    world.live.published = false;
    const { thread } = await signedBrief(world);
    await world.turn(world.copilotService([{ tool: "show_onboarding_card", input: { card: "go_live" } }]), thread);
    const [card] = (await world.repository.listCards({ workspaceId: WORKSPACE, conversationId: thread }));
    const answer = { cardId: card.id, answer: { published: true, linkEnabled: true } };
    const attempt = async () => {
      try {
        await world.turn(world.copilotService([]), thread, { message: "Gone live", cardAnswer: answer });
        return "turn ran";
      } catch (error) {
        return (error as { code?: string }).code;
      }
    };

    expect(await attempt()).toBe("go_live_not_published");
    world.live.published = true;
    expect(await attempt()).toBe("turn ran");
  });

  it("leaves the onboarding mode once the operator answers whose the first conversation was", async () => {
    const world = composed();
    const { brief, thread } = await signedBrief(world);
    await world.briefs.recordFirstConversation({ briefId: brief.id, conversationId: CONVERSATION });
    deliverySeen(world, "not_dispatched");
    const message = await world.repository.createMessage({ conversationId: thread, role: "copilot", content: "Someone just used your link." });
    const card = await world.repository.createCard({ workspaceId: WORKSPACE, conversationId: thread, cardType: "first_conversation", cardRef: { briefId: brief.id, conversationId: CONVERSATION } });
    await world.repository.attachCardsToMessage({ workspaceId: WORKSPACE, conversationId: thread, cardIds: [card.id], messageId: message.id });
    const scope = { workspaceId: WORKSPACE, operatorUserId: OPERATOR, conversationId: thread };
    await expect(world.copilot.modes.modeFor(scope)).resolves.toMatchObject({ mode: "onboarding" });

    const events = await world.turn(world.copilotService([]), thread, { message: "That was me", cardAnswer: { cardId: card.id, answer: { by: "operator" } } });

    expect(events).toContainEqual({ event: "outcome", data: { status: "completed" } });
    await expect(world.copilot.modes.modeFor(scope)).resolves.toEqual({ mode: "default" });
    expect(world.briefs.briefs.get(brief.id)).toMatchObject({ firstConversationBy: "operator" });
    expect(world.launchAudit.record).toHaveBeenCalledWith({ workspaceId: WORKSPACE, briefId: brief.id, conversationId: CONVERSATION, operatorUserId: OPERATOR, by: "operator" });
    const reloaded = (await world.copilotService([]).get(WORKSPACE, OPERATOR, thread))?.messages[0]?.cards;
    expect(reloaded).toEqual([expect.objectContaining({ cardType: "first_conversation", answeredAt: expect.any(String), data: expect.objectContaining({ answeredBy: "operator", result: { kind: "mail_not_sent" } }) })]);
  });

  it("runs the turn that answers the first-conversation card in the default mode: no onboarding tools, the default prompt, and setup said to be complete", async () => {
    const world = composed();
    const { brief, thread } = await signedBrief(world);
    await world.briefs.recordFirstConversation({ briefId: brief.id, conversationId: CONVERSATION });
    deliverySeen(world, "sent");
    const message = await world.repository.createMessage({ conversationId: thread, role: "copilot", content: "Someone just used your link." });
    const card = await world.repository.createCard({ workspaceId: WORKSPACE, conversationId: thread, cardType: "first_conversation", cardRef: { briefId: brief.id, conversationId: CONVERSATION } });
    await world.repository.attachCardsToMessage({ workspaceId: WORKSPACE, conversationId: thread, cardIds: [card.id], messageId: message.id });
    const requests: ModelToolCallRequest[] = [];
    const gateway: ModelToolCallingGateway = { request: async (request) => { requests.push(request); return { assistantMessage: "You are all set.", toolCalls: [] }; } };

    const events = await world.turn(world.copilotServiceOver(gateway), thread, { message: "That was me", cardAnswer: { cardId: card.id, answer: { by: "operator" } } });

    const first = requests[0];
    expect(first.systemPrompt).not.toContain("Onboarding section.");
    const offered = first.toolSchemas.map((schema) => schema.name);
    expect(offered).not.toContain("record_brief_answer");
    expect(offered).not.toContain("show_onboarding_card");
    expect(first.transcript.filter((entry) => entry.role === "user").map((entry) => entry.content).join("\n")).toContain("Setup is complete");
    expect(events.filter((event) => event.event === "activity")).toEqual([]);
    expect(events).toContainEqual({ event: "outcome", data: { status: "completed" } });
    expect(world.audits.find((audit) => audit.eventType === "copilot.turn.started")?.metadata).toMatchObject({ mode: "default" });
    // Admitted and priced as the onboarding turn it ends, so the reserved kind and the cap count agree.
    expect(world.reservations).toEqual(["onboarding"]);
  });

  it("presents the first-conversation card live exactly as a reload presents it", async () => {
    const world = composed();
    const { brief, thread } = await signedBrief(world);
    deliverySeen(world, null);
    const scope = { workspaceId: WORKSPACE, conversationId: thread };
    const message = await world.repository.createMessage({ conversationId: thread, role: "copilot", content: "Someone just used your link." });
    const card = await world.repository.createCard({ ...scope, cardType: "first_conversation", cardRef: { briefId: brief.id, conversationId: CONVERSATION } });
    const deps = { threads: world.repository, cards: world.copilot.cards };
    const live = await copilotCardFromTrace(deps, { kind: "tool_call_completed", callId: card.id, toolName: "show_onboarding_card", output: { cardId: card.id, cardType: "first_conversation" } } as never, scope, (error) => { throw error; });
    await world.repository.attachCardsToMessage({ ...scope, cardIds: [card.id], messageId: message.id });

    const reloaded = await withCopilotCards(deps, scope, [message], (error) => { throw error; });

    expect(live?.data).toMatchObject({ result: { kind: "notice_queued" }, channel: "anonymous" });
    expect(reloaded[0].cards).toEqual([live]);
  });
});

