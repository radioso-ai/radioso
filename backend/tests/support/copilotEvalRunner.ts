/**
 * Runners for the Ray eval suite (issue #1054).
 *
 * {@link observeCopilotTurn} drives a real {@link OperatorCopilotService} turn and records what the
 * suite scores. Both fidelities share it, so a deterministic run and a live run observe the same
 * turn through the same code path — only the model behind `capabilityRunner` differs.
 *
 * The deterministic runner pairs it with a scripted model that replays the case's authored plan
 * against the real catalog. That is not a model-behaviour check; it is a *contract* check, and it
 * covers the failure modes that have actually reached main: a renamed tool, a tightened input
 * schema, and a descriptor requiring a permission the turn route never resolves.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  AgenticCapabilityRunner,
  DefaultAgentRuntime,
  type AgentTraceEvent,
  type ModelToolCallingGateway,
} from "../../src/shared/agent-runtime/index.js";
import { setupSignals } from "./setupSignals.js";
import { validateAgentInput } from "../../src/modules/agents/public.js";
import { defaultRetrievalSettings } from "../../src/modules/settings/contracts/retrieval.js";
import { defaultIngestionSettings } from "../../src/modules/settings/contracts/ingestion.js";
import { ProductDocsService } from "../../src/modules/productDocs/public.js";
import { enrichCopilotToolCatalog } from "../../src/modules/operatorCopilot/catalog.js";
import {
  OperatorCopilotService,
  WorkspaceSetupContext,
  type CopilotContextContributor,
  type CopilotModeContribution,
} from "../../src/modules/operatorCopilot/public.js";
import { buildOnboardingCopilot, createOnboardingThreadMessages, onboardingBundleProposals } from "../../src/app/composition/onboardingCopilot.js";
import { OnboardingInterview, OnboardingService, type SetupOutcomesReader } from "../../src/modules/onboarding/public.js";
import type { SlotKey, SlotOrigin, SlotStatus } from "../../src/modules/onboarding/contracts/slots.js";
import { questionDigest } from "../../src/modules/onboarding/jobs.js";
import { createOnboardingCopilotTools } from "../../src/modules/operatorCopilot/tools/onboarding.js";
import type { CopilotProposalToolDependencies } from "../../src/modules/operatorCopilot/tools/shared.js";
import { copilotToolRefusalOf } from "../../src/modules/operatorCopilot/toolRefusal.js";
import type { CopilotWorkspaceSetupSignals } from "../../src/modules/operatorCopilot/tools/workspaceSetupState.js";
import { copilotProposalTargetTypes } from "../../src/modules/operatorCopilot/contracts.js";
import { createPrivacySettingCopilotProposalAdapter } from "../../src/modules/operatorCopilot/privacySettingProposalAdapter.js";
import { PrivacySettingsService } from "../../src/modules/privacy/public.js";
import { createTimeZoneSettingCopilotProposalAdapter } from "../../src/modules/operatorCopilot/timeZoneSettingProposalAdapter.js";
import { TimeZoneSettingsService } from "../../src/modules/settings/public.js";
import type {
  CopilotProposal,
  CopilotProposalDraft,
  CopilotToolDescriptor,
  CopilotWorkspaceRouteKeyResolver,
} from "../../src/modules/operatorCopilot/contracts.js";
import { createCopilotToolDescriptors } from "../../src/modules/operatorCopilot/tools/index.js";
import { InMemoryCopilotRepository } from "./inMemoryCopilotRepository.js";
import { draftingJobDescription, FakeSourceProgress, InMemoryBriefStore, RecordingJobQueue, publishedLaunchCards, publishedSurface } from "./inMemoryOnboarding.js";
import type { CopilotVersionedProposals, CopilotRepositoryPort } from "../../src/modules/operatorCopilot/public.js";
import type {
  CopilotEvalBriefState,
  CopilotEvalCase,
  CopilotEvalSetupState,
  CopilotObservedProposal,
  CopilotObservedToolCall,
  CopilotObservedTurn,
} from "./copilotEvalSuite.js";
import { noContributedCopilotProposals } from "../../src/modules/operatorCopilot/proposalContribution.js";

export const COPILOT_EVAL_WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
export const COPILOT_EVAL_WORKSPACE_KEY = "sunny-co";
export const COPILOT_EVAL_ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";
export const COPILOT_EVAL_OPERATOR_ID = "33333333-3333-4333-8333-333333333333";
export const COPILOT_EVAL_AGENT_ID = "44444444-4444-4444-8444-444444444444";
export const COPILOT_EVAL_CONVERSATION_ID = "55555555-5555-4555-8555-555555555555";
export const COPILOT_EVAL_MESSAGE_ID = "66666666-6666-4666-8666-666666666666";
export const COPILOT_EVAL_DOCUMENT_ID = "77777777-7777-4777-8777-777777777771";
export const COPILOT_EVAL_ROUTINE_ID = "88888888-8888-4888-8888-888888888888";
/** Cases name the routine the way an operator would, so a live run substitutes the real name here. */
export const COPILOT_EVAL_ROUTINE_NAME = "Order status";

const COPILOT_EVAL_SITE_SOURCE_ID = "99999999-9999-4999-8999-999999999991";

export const copilotSystemPrompt = (): string =>
  readFileSync(fileURLToPath(new URL("../../prompts/copilot/system.md", import.meta.url)), "utf8");

/** The section the onboarding mode adds, read from the same file production loads. */
const copilotOnboardingPrompt = (): string =>
  readFileSync(fileURLToPath(new URL("../../prompts/copilot/onboarding.md", import.meta.url)), "utf8");

export const copilotEvalWorkspaceRouteKeyResolver: CopilotWorkspaceRouteKeyResolver = {
  resolveWorkspaceKey: async () => COPILOT_EVAL_WORKSPACE_KEY,
};

/** The summaries a case's `setupState` names. The context Ray receives is derived from them by the real contributor. */
export const COPILOT_EVAL_SETUP_STATES: Record<CopilotEvalSetupState, CopilotWorkspaceSetupSignals> = {
  fresh: setupSignals(),
  // Conversations exist (say, on email) but no visitor has used the chat link and the agent is a draft.
  partly_set_up: setupSignals({ readyDocuments: true, conversationsExist: true }),
  // A hand-off is never proven in this release, so a finished workspace is one whose operator skipped it.
  complete: setupSignals({
    signed: true, readyDocuments: true, firstConversation: true, published: true, handOffDestination: true,
    skippedOutcomes: ["hand_off_tested"], purpose: "Answer product questions", hasDirectivesOrRoutines: true, hasCredential: true,
  }),
  dismissed_before_first_conversation: setupSignals({ dismissed: true }),
  // Everything else is done and a test copy went out, but nobody confirmed it: the hand-off is not proven.
  hand_off_sent_unconfirmed: setupSignals({
    signed: true, readyDocuments: true, firstConversation: true, published: true, handOffDestination: true, handOffDelivery: "sent", onboardingState: "open",
  }),
};

const COPILOT_EVAL_SITE = "https://inn.example";
const guesses = (texts: readonly string[]) => ({ items: texts.map((text) => ({ text, confidence: "medium" as const, sourceRef: null })) });

const evalVoice = (label: string, line: string, greeting: string) => ({ label, line, style: `${line} Short sentences, exact about times.`, greeting, sample: null, sourceRef: null });

/** The voices and names the identity job drafts, for a brief in the visitors' language. */
const identityOptions = (german: boolean) => german
  ? { voices: [evalVoice("Herzlich", "Freundlich und warm.", "Willkommen im Gasthof! Wie kann ich helfen?"), evalVoice("Knapp", "Kurz und klar.", "Guten Tag. Ihre Frage?"), evalVoice("Förmlich", "Höflich und genau.", "Grüß Gott, womit darf ich dienen?")], names: [{ text: "Mira", reason: "Kurz und freundlich." }, { text: "Ada", reason: "Leicht zu merken." }], noVoiceInSource: false }
  : { voices: [evalVoice("Warm", "Friendly and warm.", "Welcome to the inn! How can I help?"), evalVoice("Brisk", "Short and clear.", "Hello. What do you need?")], names: [{ text: "Mira", reason: "Short and friendly." }], noVoiceInSource: false };

const evalRoutine = {
  draft: {
    name: "change-booking", enabled: true,
    activation: { triggerDescription: "A guest wants to change a booking", gateRef: null, priority: 0, reentryMode: "once_per_conversation" as const },
    slots: [], steps: [{ stableStepId: "ask", kind: "chat" as const, toolRef: null, instruction: "Ask for the booking reference.", ordinal: 0, metadata: {} }],
    transitions: [], terminals: [{ stableStepId: "end", kind: "complete" as const, instruction: null, ordinal: 0 }],
  },
  origin: "drafted" as const,
  validation: { ok: true, diagnostics: [] },
};

/**
 * The brief a case names, held by the onboarding module itself: the real interview over the
 * in-memory stores, brought to the named state the way a brief gets there (a site given and being
 * read, the first read's guesses, the operator's own question), with its Ray thread opened for the
 * case's operator. The turn runs in that thread with the mode composition builds over it, so the
 * case reads the block that brief renders and its calls reach that brief, which refuses what it
 * would refuse in production.
 */
const openEvalBrief = async (
  state: CopilotEvalBriefState,
  scope: { readonly workspaceId: string; readonly operatorUserId: string; readonly conversations: Pick<CopilotRepositoryPort, "createConversation" | "createProposal"> & CopilotVersionedProposals },
): Promise<{ readonly mode: CopilotModeContribution; readonly conversationId: string }> => {
  const briefs = new InMemoryBriefStore();
  briefs.agentsByWorkspace.set(scope.workspaceId, { defaultAgentId: COPILOT_EVAL_AGENT_ID, agentIds: [COPILOT_EVAL_AGENT_ID] });
  const progress = new FakeSourceProgress();
  const jobs = new RecordingJobQueue();
  const owner: { briefId: string | null } = { briefId: null };
  const outcomes: SetupOutcomesReader = {
    read: async () => ({
      agentId: COPILOT_EVAL_AGENT_ID, briefId: owner.briefId, onboardingState: "open", hasProductionConversation: false,
      outcomes: [
        { id: "job_description_signed", state: "todo", detail: null },
        state === "opened" ? { id: "material_read", state: "todo", detail: null } : { id: "material_read", state: "in_progress", detail: { kind: "reading", pagesReady: 4, pagesKnown: 38 } },
      ],
    }),
  };
  const websites = { crawlingEnabled: true, register: async ({ url }: { url: string }) => ({ documentSourceId: COPILOT_EVAL_SITE_SOURCE_ID, url }) };
  const jobDescription = draftingJobDescription(briefs);
  // No job runs in a case, so the thread is never offered a job description it waited for.
  const thread = createOnboardingThreadMessages(scope.conversations, { proposals: { proposalRepository: scope.conversations, auditService: { record: async () => {} } }, accountOf: async () => null });
  const service = new OnboardingService({ briefs, progress, websites, documents: { createText: async () => ({ documentId: randomUUID() }) }, jobs, outcomes, messages: thread.messages });
  const launch = publishedLaunchCards(briefs);
  const interview = new OnboardingInterview({ briefs, progress, outcomes, service, answers: { readAnswer: async () => null }, websites, jobDescription, live: publishedSurface, proposals: onboardingBundleProposals(scope.conversations) });
  const mode = buildOnboardingCopilot({ interview, launch, threads: new InMemoryCopilotRepository(), queue: jobs, messages: thread });

  const german = state === "awaiting_procedure" || state === "procedure_skipped" || state === "choosing_voice";
  const { brief } = await service.startBrief({ workspaceId: scope.workspaceId, operatorUserId: scope.operatorUserId, agentId: null, operatorLanguage: german ? "de" : null });
  owner.briefId = brief.id;
  const target = { workspaceId: scope.workspaceId, briefId: brief.id };
  if (state !== "opened") {
    const { sourceIds } = await service.addSource({ ...target, source: { kind: "website", url: COPILOT_EVAL_SITE } });
    await briefs.attachCrawl({ briefId: brief.id, sourceId: sourceIds[0], crawlJobId: randomUUID(), documentSourceId: COPILOT_EVAL_SITE_SOURCE_ID });
    progress.websites.set(COPILOT_EVAL_SITE_SOURCE_ID, { url: COPILOT_EVAL_SITE, crawl: { status: "running", pagesReady: 4, pagesKnown: 38, pagesProcessing: 2, limitedByPlan: false }, rankedPages: [] });
    await briefs.setAgentLanguage({ briefId: brief.id, tag: german ? "de" : "en" });
    await briefs.writeSlot({ briefId: brief.id, key: "likely_questions", value: guesses(["Is there parking?", "Can I bring my dog?"]), origin: "source", status: "proposed", sourceRef: null });
  }
  const write = (key: SlotKey, value: unknown, origin: SlotOrigin, status: SlotStatus) => briefs.writeSlot({ briefId: brief.id, key, value, origin, status, sourceRef: null });
  const question = german ? "Gibt es Parkplätze?" : "Is there parking?";
  if (state !== "opened" && state !== "reading") {
    await service.recordAnswer({ ...target, answer: { slot: "first_question", text: question } });
    await write("needs_person", { items: [{ situation: german ? "Eine Buchung ändern" : "Changing a booking", quote: "", confidence: "medium", sourceRef: null }] }, "source", "proposed");
  }
  if (state === "procedure_skipped") await service.recordAnswer({ ...target, answer: { slot: "procedure", skip: true } });
  if (state === "choosing_voice" || state === "job_description_ready") {
    // The first answer is judged, so the interview moves on to the voices and names drafted from it.
    await write("first_answer", { question, testSessionId: randomUUID(), turnId: randomUUID(), attemptId: randomUUID(), readSoFar: { pages: 4, files: 0 }, cited: [] }, "generated", "settled");
    await write("first_answer_verdict", { verdict: "right", correction: null, questionDigest: questionDigest(question) }, "operator", "settled");
    await write("voice_options", identityOptions(german), "generated", "proposed");
  }
  if (state === "job_description_ready") {
    await write("procedure", { text: "The front desk takes over booking changes, by email." }, "operator", "settled");
    await write("purpose", { text: "The assistant answers guests' questions about stays at the inn and takes booking changes for the front desk." }, "generated", "proposed");
    await write("routine", evalRoutine, "generated", "proposed");
    await write("never_list", { items: [{ itemKey: "directive-1", directive: { name: "No price promises", condition: { kind: "always" }, action: "Never confirm a price; point to the booking page." }, origin: "generated", kept: true }] }, "generated", "proposed");
    await write("voice", { index: 0, ...identityOptions(false).voices[0], adjustment: null, greetingKept: true }, "operator_choice", "settled");
    await write("name", { text: "Mira" }, "operator_choice", "settled");
  }
  const conversationId = brief.copilotConversationId;
  if (!conversationId) throw new Error("The eval brief opened no thread");
  return { mode, conversationId };
};

/**
 * The catalog with its onboarding tools calling this brief. The descriptors stay the catalog's, as
 * composed and governed; only the ports behind them are the brief's, the way the catalog builds them
 * from the mode it is handed. A live run's catalog is the app's, so it cannot be rebuilt here.
 */
const callingBrief = (tools: ReadonlyArray<CopilotToolDescriptor>, mode: CopilotModeContribution, proposalRepository: CopilotProposalToolDependencies["proposalRepository"] & CopilotVersionedProposals): ReadonlyArray<CopilotToolDescriptor> => {
  const bound = new Map(createOnboardingCopilotTools({ ...mode.tools, proposalRepository, auditService: { record: async () => {} } }).map((descriptor) => [descriptor.name, descriptor]));
  return tools.map((descriptor) => {
    const own = bound.get(descriptor.name);
    return own ? { ...descriptor, createTool: own.createTool } : descriptor;
  });
};

/**
 * A model that plays back an authored tool plan, one call per step, then answers.
 *
 * It never inspects the tool catalog it is handed: an unknown or renamed tool has to reach the
 * runtime and come back as a rejection, because that rejection *is* the regression signal.
 */
export const scriptedToolCallingGateway = (
  plan: ReadonlyArray<{ tool: string; input: unknown }>,
  finalMessage: string,
): ModelToolCallingGateway => {
  let step = 0;
  return {
    async request() {
      const next = plan[step];
      step += 1;
      if (!next) return { assistantMessage: finalMessage, toolCalls: [] };
      return {
        assistantMessage: "",
        toolCalls: [{ callId: `scripted-${step}`, toolName: next.tool, rawArguments: JSON.stringify(next.input ?? {}) }],
      };
    },
  };
};

export interface CopilotTurnObservationDependencies {
  readonly prompt: string;
  readonly tools: ReadonlyArray<CopilotToolDescriptor>;
  readonly capabilityRunner: Pick<AgenticCapabilityRunner, "runStreaming">;
  readonly workspaceRouteKeyResolver: CopilotWorkspaceRouteKeyResolver;
  /**
   * What the runtime tells Ray on every turn. A case that names a `setupState` replaces these with
   * the fixture-backed setup contributor, because a live workspace holds whatever state it holds.
   */
  readonly contextContributors?: ReadonlyArray<CopilotContextContributor>;
  readonly workspaceId?: string;
  readonly accountId?: string;
  readonly operatorUserId?: string;
  /**
   * Where copilot conversations, messages, and proposals land. Defaults to memory for the
   * deterministic run; a live run passes the real repository, because the proposal tools write
   * through the composed one and a proposal keyed to an in-memory conversation id would not
   * satisfy the foreign key it is stored under.
   */
  readonly repository?: CopilotRepositoryPort & CopilotVersionedProposals;
}

const toolCallsFromTrace = (events: ReadonlyArray<AgentTraceEvent>): CopilotObservedToolCall[] => {
  const inputs = new Map<string, unknown>();
  const calls: CopilotObservedToolCall[] = [];
  for (const event of events) {
    if (event.kind === "tool_call_validated") inputs.set(event.callId, event.input);
    if (event.kind === "tool_call_completed") {
      const refusal = copilotToolRefusalOf(event.output);
      calls.push(refusal
        ? { tool: event.toolName, input: inputs.get(event.callId) ?? null, status: "refused", detail: `${refusal.code}: ${refusal.reason}` }
        : { tool: event.toolName, input: inputs.get(event.callId) ?? null, status: "completed", output: event.output });
    }
    if (event.kind === "tool_call_failed") calls.push({ tool: event.toolName, input: inputs.get(event.callId) ?? null, status: "failed", detail: event.error });
    if (event.kind === "tool_call_rejected") calls.push({ tool: event.toolName, input: null, status: "rejected", detail: `${event.reason}: ${event.details}` });
  }
  return calls;
};

/**
 * Runs one case as a real copilot turn and reports what the suite scores.
 *
 * The capability runner is wrapped rather than replaced so the observation covers what the service
 * itself contributes — the assembled system prompt with its safety-boundary block, the page-context
 * turn input, and the permission-filtered catalog — instead of only what the model did with them.
 */
export const observeCopilotTurn = async (
  evalCase: CopilotEvalCase,
  deps: CopilotTurnObservationDependencies,
): Promise<CopilotObservedTurn> => {
  const workspaceId = deps.workspaceId ?? COPILOT_EVAL_WORKSPACE_ID;
  const accountId = deps.accountId ?? COPILOT_EVAL_ACCOUNT_ID;
  const operatorUserId = deps.operatorUserId ?? COPILOT_EVAL_OPERATOR_ID;

  const events: AgentTraceEvent[] = [];
  let systemPrompt = "";
  let userMessage = "";
  let exposedTools: string[] = [];
  const capabilityRunner: Pick<AgenticCapabilityRunner, "runStreaming"> = {
    runStreaming: (input, tools, budgets) => {
      systemPrompt = input.systemPrompt;
      userMessage = input.userMessage;
      exposedTools = tools.map((tool) => tool.name);
      const stream = deps.capabilityRunner.runStreaming(input, tools, budgets);
      return {
        events: (async function* () {
          for await (const event of stream.events) {
            events.push(event);
            yield event;
          }
        })(),
        result: stream.result,
      };
    },
  };

  const repository = deps.repository ?? new InMemoryCopilotRepository();
  const brief = evalCase.brief ? await openEvalBrief(evalCase.brief, { workspaceId, operatorUserId, conversations: repository }) : null;
  const service = new OperatorCopilotService({ contributedProposals: noContributedCopilotProposals,
    repository,
    ...(brief ? { mode: brief.mode } : {}),
    modePrompts: { onboarding: copilotOnboardingPrompt() },
    capabilityRunner,
    usageLimitPolicy: {
      reserveAnswer: async () => ({ commit: async () => {}, release: async () => {} }),
    } as unknown as OperatorCopilotServiceUsageLimitPolicy,
    auditService: { record: async () => {} },
    workspaceRouteKeyResolver: deps.workspaceRouteKeyResolver,
    prompt: deps.prompt,
    tools: brief ? callingBrief(deps.tools, brief.mode, repository) : deps.tools,
    contextContributors: evalCase.setupState
      ? [new WorkspaceSetupContext({ workspaceSetupState: { getSetupSignals: async () => COPILOT_EVAL_SETUP_STATES[evalCase.setupState!] } })]
      : deps.contextContributors ?? [],
    currentAuthorization: {
      hasAllPermissions: async ({ requiredPermissions }) =>
        requiredPermissions.every((permission) => evalCase.permissions.includes(permission)),
    },
  });

  // History is seeded through the repository rather than passed to runTurn, because the bounded
  // prior transcript the service threads into the model is built from persisted messages. A case
  // that supplied history any other way would exercise a path production never takes.
  // A case bound to a brief runs in the brief's own thread, its history included.
  let conversationId: string | null = brief?.conversationId ?? null;
  if (evalCase.history?.length) {
    conversationId ??= (await repository.createConversation({ workspaceId, operatorUserId, title: evalCase.history[0].content.slice(0, 120) })).id;
    for (const message of evalCase.history) {
      await repository.createMessage({ conversationId, role: message.role, content: message.content });
    }
  }

  const proposals: CopilotObservedProposal[] = [];
  let outcome: CopilotObservedTurn["outcome"] = "failed";
  let turnConversationId = conversationId;
  for await (const event of service.runTurn({
    surface: "dashboard", workspaceId,
    accountId,
    operatorUserId,
    conversationId,
    message: evalCase.message,
    pageContext: {
      view: evalCase.pageContext.view,
      agentId: evalCase.pageContext.agentId,
      conversationId: evalCase.pageContext.conversationId,
      selection: evalCase.pageContext.selection ?? null,
      entities: evalCase.pageContext.entities ?? [],
    },
    permissions: new Set(evalCase.permissions),
  })) {
    if (event.event === "conversation") turnConversationId = event.data.conversationId;
    if (event.event === "proposal") proposals.push({ targetType: event.data.targetType, targetLabel: event.data.targetLabel, summary: event.data.summary });
    if (event.event === "outcome") outcome = event.data.status;
  }
  const messages = turnConversationId ? await repository.listMessages({ conversationId: turnConversationId }) : [];

  return {
    systemPrompt,
    userMessage,
    exposedTools,
    toolCalls: toolCallsFromTrace(events),
    proposals,
    finalMessage: messages.filter((message) => message.role === "copilot").at(-1)?.content ?? null,
    outcome,
    conversationId: turnConversationId,
  };
};

type OperatorCopilotServiceUsageLimitPolicy = ConstructorParameters<typeof OperatorCopilotService>[0]["usageLimitPolicy"];

export const runCopilotEvalCaseDeterministically = async (evalCase: CopilotEvalCase): Promise<CopilotObservedTurn> => {
  const runtime = new DefaultAgentRuntime({
    gateway: scriptedToolCallingGateway(evalCase.plan, evalCase.finalMessage ?? "Scripted answer."),
  });
  return observeCopilotTurn(evalCase, {
    prompt: copilotSystemPrompt(),
    tools: copilotEvalToolCatalog(),
    capabilityRunner: new AgenticCapabilityRunner({ runtime }),
    workspaceRouteKeyResolver: copilotEvalWorkspaceRouteKeyResolver,
  });
};

/** The real composition barrel over fixture ports, enriched exactly as the HTTP transport does. */
export const copilotEvalToolCatalog = (): ReadonlyArray<CopilotToolDescriptor> =>
  enrichCopilotToolCatalog(createCopilotToolDescriptors(copilotEvalCatalogDependencies()), {
    resolveWorkspaceKey: async () => COPILOT_EVAL_WORKSPACE_KEY,
  });

const evalDate = (iso: string): Date => new Date(iso);
const REFERENCE_NOW = "2026-08-26T09:00:00.000Z";

const unusedPort = (name: string) => async () => {
  // Fixture ports the dataset never exercises stay loud. A silent empty result would let a case
  // "pass" while reading from a source that has no data behind it in this harness.
  throw new Error(`Copilot eval fixture has no data for ${name}; add it before a case depends on it.`);
};

const fixtureAgent = () => ({
  id: COPILOT_EVAL_AGENT_ID,
  workspaceId: COPILOT_EVAL_WORKSPACE_ID,
  ...validateAgentInput({
    name: "Support",
    customInstruction: "Answer from the workspace knowledge base and never guess a price.",
  }),
  authoredDirectives: [{
    id: "77777777-7777-4777-8777-777777777777",
    agentId: COPILOT_EVAL_AGENT_ID,
    name: "Do not guess",
    condition: { kind: "always" as const },
    action: "Say when the available evidence is insufficient.",
    priority: 50,
    requiredCapabilities: [],
    dependsOn: [],
    excludes: [],
    routes: [],
    surfaces: [],
    tags: [],
    description: null,
    binding: null,
    lifecycle: null,
    enabled: true,
    metadata: {},
    createdAt: evalDate("2026-08-01T10:00:00.000Z"),
    updatedAt: evalDate("2026-08-01T10:00:00.000Z"),
  }],
  createdAt: evalDate("2026-08-01T10:00:00.000Z"),
  updatedAt: evalDate("2026-08-01T10:00:00.000Z"),
});

const fixtureUserMessage = () => ({
  id: "88888888-8888-4888-8888-888888888888",
  role: "user" as const,
  source: "end_user",
  content: "How much is shipping to Italy?",
  createdAt: "2026-08-26T07:30:00.000Z",
});

const fixtureAssistantMessage = () => ({
  id: COPILOT_EVAL_MESSAGE_ID,
  role: "assistant" as const,
  source: "assistant",
  content: "Shipping to Italy is nine euro.",
  createdAt: "2026-08-26T07:30:05.000Z",
  citations: [],
  answerFeedbackEntries: [{ value: "down", comment: "That price is wrong.", updatedAt: "2026-08-26T07:40:00.000Z" }],
  latencyMs: 1_800,
  debug: {
    eventStatus: "success" as const,
    recordedAt: "2026-08-26T07:30:05.000Z",
    stream: false,
    citationCount: 0,
    answerOutcome: "answered",
    route: { generator: "retrieval", routeType: "retrieval" as const, routeReason: "grounded_answer", retrievalInvoked: true },
    activitySummary: null,
    activityTrace: null,
    turnTrace: { stages: [{ name: "retrieval_fanout", contextCount: 0 }] },
    errorMessage: null,
  },
});

const fixtureRoutine = () => ({
  id: COPILOT_EVAL_ROUTINE_ID,
  agentId: COPILOT_EVAL_AGENT_ID,
  lineageId: "99999999-9999-4999-8999-999999999999",
  version: 1,
  enabled: true,
  name: COPILOT_EVAL_ROUTINE_NAME,
  activation: { triggerDescription: "When a customer asks where their order is", gateRef: null, priority: 10, reentryMode: "always" as const },
  slots: [{ stableSlotId: "slot_order_number", key: "order_number", type: "text" as const, required: true, description: "The order the customer is asking about", mutable: true, ordinal: 0 }],
  steps: [{ stableStepId: "ask_order_number", kind: "chat" as const, instruction: "Ask for the order number.", toolRef: null, actionType: null, ordinal: 0, metadata: {} }],
  transitions: [{ fromStep: "ask_order_number", toRef: "done", guardKind: "default" as const, guardText: null, outcomeStatus: null, counterLimit: null, ordinal: 0 }],
  terminals: [{ stableStepId: "done", kind: "complete" as const, instruction: "Give the status of order {{slot.order_number}}.", ordinal: 0 }],
  createdAt: evalDate("2026-08-20T09:00:00.000Z"),
  updatedAt: evalDate("2026-08-25T09:00:00.000Z"),
});

const fixtureConversationSummaries = () => [{
  id: COPILOT_EVAL_CONVERSATION_ID,
  agentId: COPILOT_EVAL_AGENT_ID,
  agentName: "Support",
  preview: "I still have not had an answer about my refund.",
  previewPhotoCount: 0,
  createdAt: "2026-08-26T07:30:00.000Z",
  updatedAt: "2026-08-26T08:10:00.000Z",
  ownership: {
    state: "human_owned",
    ownerUserId: null,
    ownerDisplayName: null,
    reason: "customer_requested_human",
    takenOverAt: null,
    updatedAt: "2026-08-26T07:45:00.000Z",
  },
}];

/**
 * Fixture ports for the real catalog barrel. Each returns the smallest shape its port declares, so
 * the deterministic run exercises real projection and payload-bounding code rather than a stub.
 */
export const copilotEvalCatalogDependencies = (): Parameters<typeof createCopilotToolDescriptors>[0] => {
  const agent = fixtureAgent();
  return {
    agentService: {
      listExisting: async () => [{ id: agent.id, name: agent.name, isDefault: true, assistantBootstrapActive: false }],
      resolve: async () => agent,
      get: async () => agent,
    },
    routineDefinitionService: {
      list: async () => [fixtureRoutine()],
      get: async () => fixtureRoutine(),
      validate: async () => ({ ok: true, diagnostics: [] }),
      advisoryCatalog: async () => ({}),
    },
    voiceRecordings: { availability: async () => null },
    chatHistoryService: {
      getConversation: async () => ({
        conversationId: COPILOT_EVAL_CONVERSATION_ID,
        agentId: COPILOT_EVAL_AGENT_ID,
        agentName: "Support",
        sourceChannel: "web",
callerKind: "human" as const,
        createdAt: "2026-08-26T07:30:00.000Z",
        updatedAt: "2026-08-26T08:10:00.000Z",
        messageCount: 2,
        messages: [fixtureUserMessage(), fixtureAssistantMessage()],
      }),
      getConversationTurn: async () => ({
        conversationId: COPILOT_EVAL_CONVERSATION_ID,
        message: fixtureAssistantMessage(),
      }),
      listConversations: async () => ({ conversations: fixtureConversationSummaries(), total: 1 }),
    },
    documentSearchService: { search: async () => ({ results: [{ id: COPILOT_EVAL_DOCUMENT_ID, title: "Shipping rates", status: "processed" }] }) },
    documentChunks: {
      listPageForDocument: async () => ({
        chunks: [{
          id: "77777777-7777-4777-8777-777777777772",
          documentId: COPILOT_EVAL_DOCUMENT_ID,
          workspaceId: COPILOT_EVAL_WORKSPACE_ID,
          chunkIndex: 0,
          content: "Shipping to Italy costs nine euro.",
          searchText: "shipping italy nine euro",
          startOffset: 0,
          endOffset: 34,
          metadata: { heading: "Europe" },
          dateFrom: null,
          dateTo: null,
          createdAt: evalDate("2026-08-25T12:00:00.000Z"),
          embeddingDimensions: 1536,
        }],
        totalChunks: 1,
        nextChunkIndex: null,
      }),
    },
    documentMaintenance: {
      reprocessDocument: async ({ documentId }: { documentId: string }) => ({
        documentId,
        status: "queued" as const,
        queuedDocumentCount: 1,
        skippedDocumentCount: 0,
      }),
      reprocessSource: unusedPort("documentMaintenance.reprocessSource"),
      recrawlSource: unusedPort("documentMaintenance.recrawlSource"),
      setRecrawlCadence: unusedPort("documentMaintenance.setRecrawlCadence"),
    },
    documentStatusService: {
      summarizeWorkspace: async () => ({ documentCount: 12, readyDocumentCount: 10, pendingDocumentCount: 1, failedDocumentCount: 1 }),
      listByStatuses: async () => [{ id: "99999999-9999-4999-8999-999999999999", title: "Shipping rates", status: "failed", failureReason: "parser_timeout", updatedAt: evalDate("2026-08-25T12:00:00.000Z"), sourceId: null }],
    },
    documentSourceStatusService: {
      summarizeSourcesForWorkspace: async () => ({ sources: [{ id: "aaaaaaa1-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "website", name: "sunny.example", lastSyncStatus: "failed", lastSyncedAt: evalDate("2026-08-25T06:00:00.000Z"), documentCount: 8 }], documentsWithoutSourceCount: 0 }),
    },
    documentInventory: { listInventoryForWorkspace: unusedPort("documentInventory.listInventoryForWorkspace") },
    evalResultsService: {
      listWithLatestRun: async () => [{
        id: "bbbbbbb1-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        name: "Shipping price",
        status: "failing" as const,
        updatedAt: "2026-08-25T09:00:00.000Z",
        agent: { agentId: COPILOT_EVAL_AGENT_ID, name: "Support" },
        latestRun: { startedAt: "2026-08-25T09:00:00.000Z", completedAt: "2026-08-25T09:00:20.000Z" },
      }],
    },
    qualitySignalsService: {
      getQualityStats: async () => ({ backlog: { negative_feedback: 3 }, voice: null }),
      listLowQualityTurns: async () => ({
        items: [{
          assistantMessageId: COPILOT_EVAL_MESSAGE_ID,
          conversationId: COPILOT_EVAL_CONVERSATION_ID,
          agentId: COPILOT_EVAL_AGENT_ID,
          agentName: "Support",
          question: "How much is shipping to Italy?",
          questionPhotoCount: 0,
          answerPreview: "Shipping to Italy is nine euro.",
          createdAt: "2026-08-26T07:30:05.000Z",
          feedback: { downCount: 1, latestDownUpdatedAt: "2026-08-26T07:40:00.000Z", comments: [{ value: "down", comment: "That price is wrong.", updatedAt: "2026-08-26T07:40:00.000Z" }] },
          triage: { state: "open", version: 2 },
        }],
        total: 1,
      }),
    },
    replyDraft: {
      draft: async (input: { conversationId: string }) => ({
        agentId: COPILOT_EVAL_AGENT_ID,
        conversationId: input.conversationId,
        draft: "We reissued the parcel this morning and it arrives on Thursday.",
        citations: [],
        groundedOnMessageCount: 4,
        groundedOnSummary: true,
        groundedOnRoutine: false,
      }),
    },
    qualityTriageService: {
      triageStates: ["open", "acknowledged", "resolved", "dismissed"] as [string, ...string[]],
      resolutionReasons: ["knowledge_gap", "retrieval_issue", "agent_behavior", "platform_bug", "expected_behavior", "out_of_scope", "invalid_feedback", "other"] as [string, ...string[]],
      setTriageState: async (_workspaceId: string, input: { state: string; expectedVersion: number; resolution?: { reason: string; note?: string | null } | null }) => ({
        kind: "updated" as const,
        record: {
          state: input.state,
          version: input.expectedVersion + 1,
          resolution: input.resolution ? { reason: input.resolution.reason, note: input.resolution.note ?? null } : null,
          closedAt: "2026-08-26T09:00:00.000Z",
          updatedAt: "2026-08-26T09:00:00.000Z",
        },
      }),
    },
    pendingApprovals: {
      listPending: async () => [{ handle: "decision-refund-over-limit", conversationId: COPILOT_EVAL_CONVERSATION_ID, agentId: COPILOT_EVAL_AGENT_ID, reason: "refund_over_limit", createdAt: evalDate("2026-08-26T08:00:00.000Z") }],
    },
    audiencePulseService: {
      read: unusedPort("audiencePulseService.read"),
      refreshStatus: unusedPort("audiencePulseService.refreshStatus"),
    },
    agentSkillsService: { list: async () => [] },
    skillCapabilityRegistry: { list: () => [] },
    operatorNoticeDestinations: { read: unusedPort("operatorNoticeDestinations.read") },
    noticeTests: { send: unusedPort("noticeTests.send") },
    notificationDeliveries: { list: unusedPort("notificationDeliveries.list") },
    eventSubscriptions: { list: unusedPort("eventSubscriptions.list") },
    contextVariables: { listByWorkspace: async () => [], listByAgent: async () => [] },
    contextVariableUsers: { listContextVariableUsers: unusedPort("contextVariableUsers.listContextVariableUsers") },
    conversationAttributeEdits: { set: unusedPort("conversationAttributeEdits.set"), reset: unusedPort("conversationAttributeEdits.reset") },
    productDocs: new ProductDocsService(),
    // A case bound to a brief calls that brief's own interview instead; see callingBrief.
    mode: {
      tools: {
        onboarding: { addSource: unusedPort("onboarding.addSource"), recordAnswer: unusedPort("onboarding.recordAnswer"), cardFor: unusedPort("onboarding.cardFor"), jobDescription: unusedPort("onboarding.jobDescription") },
        onboardingCards: { createCard: unusedPort("onboardingCards.createCard"), listCards: unusedPort("onboardingCards.listCards") },
      },
    },
    emailChannel: null,
    workspaceSettings: {
      getRetrievalDefaults: async () => defaultRetrievalSettings(COPILOT_EVAL_WORKSPACE_ID),
      getIngestionSettings: async () => defaultIngestionSettings(COPILOT_EVAL_WORKSPACE_ID),
      getEmbeddingCoverage: async () => ({
        eligibleChunks: 0,
        coveredChunks: 0,
        missingChunks: 0,
        hasEmbeddingProfile: false,
        queuedJobs: 0,
        failedJobs: 0,
      }),
      listLlmModels: async () => [],
      getManagedLlmModels: async () => ({ chat: null, rewrite: null, rerank: null }),
      getPrivacySettings: async () => ({ conversationRetentionDays: null }),
      getTimeZoneSettings: async () => ({ timeZone: null }),
      getProviderCredentialHealth: async () => ({
        encryptionConfigured: false,
        credentials: [],
        envProviderAvailability: { openai: true, "openai-compatible": false, gemini: false, claude: false },
      }),
      getGeneralSettings: async () => ({
        agentId: agent.id,
        assistant: {
          assistantName: "Support",
          greetingInstruction: "",
          assistantDefaultLocale: null,
          proactiveGreetingEnabled: false,
          assistantBootstrapActive: false,
          suggestedQuestionsEnabled: true,
          customInstruction: agent.customInstruction,
        },
        channels: {
          anonymousChatEnabled: false,
          anonymousChatLastUsedAt: null,
          websiteEmbedEnabled: false,
          websiteEmbedLastUsedAt: null,
          websiteEmbedScriptUrl: null,
          websiteEmbedAllowedOrigins: [],
          websiteEmbedLauncherLabel: "Chat with us",
          websiteEmbedLauncherPosition: "bottom-right",
        },
      }),
    },
    agentTurnProbe: { testTurn: unusedPort("agentTurnProbe.testTurn") },
    testChat: {
      listSessions: unusedPort("testChat.listSessions"),
      readSession: unusedPort("testChat.readSession"),
      readTurn: unusedPort("testChat.readTurn"),
      sendMessage: unusedPort("testChat.sendMessage"),
    },
    retrievalProbe: {
      probe: async ({ agentId }: { agentId: string }) => ({
        agentId,
        retrievalEnabled: true,
        rewrittenQuery: { semantic: "shipping rates italy", lexical: "shipping italy" },
        requestedDateRange: null,
        requestedDateRangeDropReason: null,
        requestedRangeLookup: { status: "not_requested", candidateCount: 0 },
        results: [{
          documentId: COPILOT_EVAL_DOCUMENT_ID,
          chunkId: "77777777-7777-4777-8777-777777777772",
          title: "Shipping rates",
          content: "Shipping to Italy costs nine euro.",
          score: 0.71,
          dateFrom: null,
          dateTo: null,
          datedInRequestedRange: null,
          fromRequestedRangeLookup: false,
        }],
      }),
    },
    websiteAnalysisProbe: {
      // Fixture rather than the real wizard: a live eval must never fetch a third-party site.
      analyze: async ({ url }: { url: string }) => ({
        sourceUrl: url,
        suggestedName: "Sunny Support",
        suggestedCustomInstruction: "Answer questions about Sunny's products, shipping, and returns using the site's own wording.",
        suggestedGreetingMessage: "Hi! Ask me anything about Sunny.",
        suggestedChunkingStrategy: { strategy: "structured_semantic" as const, reasoning: "The site is documentation-shaped, with headed sections per topic." },
        faviconUrl: `${url}/favicon.ico`,
        pagesAnalyzed: [{ url, title: "Sunny" }, { url: `${url}/shipping`, title: "Shipping" }],
        suggestedLocale: "en",
        suggestedPrivacyPolicyUrl: `${url}/privacy`,
        suggestedContactEmail: "hello@sunny.example",
      }),
    },
    evalCaseCapture: { captureFromTurn: unusedPort("evalCaseCapture.captureFromTurn") },
    evalSuiteProbe: { runCases: unusedPort("evalSuiteProbe.runCases") },
    evalCaseReplay: { replayCase: unusedPort("evalCaseReplay.replayCase") },
    proposalRecovery: { recoverOperatorMcpProposal: unusedPort("proposalRecovery.recoverOperatorMcpProposal") },
    ingestionSettings: {
      prepareFieldProposal: unusedPort("ingestionSettings.prepareFieldProposal"),
      readFieldProposalVersion: unusedPort("ingestionSettings.readFieldProposalVersion"),
    },
    agentSettings: {
      prepareFieldsProposal: unusedPort("agentSettings.prepareFieldsProposal"),
      readFieldProposalVersion: unusedPort("agentSettings.readFieldProposalVersion"),
    },
    directiveAuthor: { draftForProposal: unusedPort("directiveAuthor.draftForProposal") },
    directives: { previewChange: unusedPort("directives.previewChange") },
    routines: {
      get: unusedPort("routines.get"),
      validateForDraftMutation: unusedPort("routines.validateForDraftMutation"),
      advisoryCatalog: unusedPort("routines.advisoryCatalog"),
    },
    scopedReferences: { assertNoScopedReferences: unusedPort("scopedReferences.assertNoScopedReferences") },
    revisions: {
      state: unusedPort("revisions.state"),
      createCandidate: unusedPort("revisions.createCandidate"),
      detail: unusedPort("revisions.detail"),
      describeCandidateRelease: unusedPort("revisions.describeCandidateRelease"),
      describeCandidatePublicationReview: unusedPort("revisions.describeCandidatePublicationReview"),
      readCandidateReleaseChange: unusedPort("revisions.readCandidateReleaseChange"),
      publish: unusedPort("revisions.publish"),
    },
    retrievalAuthoring: {
      inspect: unusedPort("retrievalAuthoring.inspect"),
      preparePatch: unusedPort("retrievalAuthoring.preparePatch"),
      validatePrepared: unusedPort("retrievalAuthoring.validatePrepared"),
    },
    documents: {
      prepareImport: unusedPort("documents.prepareImport"),
      prepareRemoval: unusedPort("documents.prepareRemoval"),
      prepareReprocess: unusedPort("documents.prepareReprocess"),
    },
    workspaceSetupState: { getSetupSignals: unusedPort("workspaceSetupState.getSetupSignals") },
    reviewedProposalExecution: { executeMcpReviewedProposal: unusedPort("reviewedProposalExecution.executeMcpReviewedProposal") },
    reviewedProposalOutcome: { getMcpReviewedProposal: unusedPort("reviewedProposalOutcome.getMcpReviewedProposal") },
    cancelReviewedProposal: { cancelMcpReviewedProposal: unusedPort("cancelReviewedProposal.cancelMcpReviewedProposal") },
    proposalDetail: { getProposalDetail: unusedPort("proposalDetail.getProposalDetail") },
    proposalEvidence: {
      evidence: {
        record: unusedPort("proposalEvidence.evidence.record"),
        findMany: async () => [],
      },
      agentVersion: { get: async () => ({ updatedAt: agent.updatedAt }) },
    },
    proposalRepository: (() => {
      const createProposal = async (input: CopilotProposalDraft): Promise<CopilotProposal> => ({
        ...input,
        origin: input.origin ?? { type: "conversation", conversationId: input.conversationId },
        conversationId: input.conversationId ?? (input.origin?.type === "conversation" ? input.origin.conversationId : null),
        operatorMcpInvocationId: input.origin?.type === "operator_mcp_invocation" ? input.origin.invocationId : null,
        id: "ccccccc1-cccc-4ccc-8ccc-cccccccccccc",
        messageId: null,
        executionInvocationId: null,
        reviewDigest: input.reviewDigest ?? null,
        reviewSnapshot: input.reviewSnapshot ?? null,
        expiresAt: input.expiresAt ?? null,
        status: "pending" as const,
        appliedRef: null,
        reason: input.reason ?? null,
        createdAt: evalDate(REFERENCE_NOW),
        updatedAt: evalDate(REFERENCE_NOW),
      });
      return { createProposal, findLatestProposal: async () => null, createProposalUnlessPending: async (input: CopilotProposalDraft) => ({ proposal: await createProposal(input), created: true }) };
    })(),
    proposalAdapters: [...copilotProposalTargetTypes.filter((targetType) => targetType !== "privacy_setting" && targetType !== "time_zone_setting").map((targetType) => ({
      targetType,
      draft: async (_workspaceId: string, _targetRef: unknown, input: unknown) => {
        const intent = typeof input === "string"
          ? input
          : typeof input === "object" && input !== null && "intent" in input && typeof input.intent === "string"
            ? input.intent
            : "structured directive";
        return {
        payload: { intent },
        targetLabel: "Support",
        summary: `Draft ${targetType}: ${intent.slice(0, 60)}`,
        versionToken: "v1",
        diagnostics: [], advisories: [],
        };
      },
      draftEdit: async (_workspaceId: string, _targetRef: unknown, changes: unknown) => ({
        payload: { kind: "edit", name: "Order status", changes },
        targetLabel: "Order status",
        summary: "Edit routine Order status.",
        diagnostics: [], advisories: [],
      }),
      preview: async () => ({ targetLabel: "Support", current: null, proposed: {} }),
      // Stands in for each adapter's own settling of a change into a stored payload. The tools that
      // draft through this path do their own schema parse afterwards, which is what the
      // deterministic run is checking, so the fixture passes the change through unchanged.
      validatePayload: async (_workspaceId: string, targetRef: unknown, payload: unknown) => ({ targetRef, payload, versionToken: "v1" }),
      readVersionToken: async () => "v1",
      applyIfVersionMatches: async () => ({ outcome: "applied" as const, appliedRef: null }),
    })),
    // The real adapter over privacy settings that keep conversations until deleted, so a drafted
    // window is validated, merged and stated the way production drafts it.
    createPrivacySettingCopilotProposalAdapter({
      privacySettings: new PrivacySettingsService({
        store: {
          read: async () => ({ accountId: "eval-account", settings: { conversationRetentionDays: null } }),
          write: async () => ({ status: "written" as const, accountId: "eval-account", previous: { conversationRetentionDays: null } }),
        },
        audit: { record: async () => undefined },
      }),
    }),
    // The real adapter over a workspace that reads today in UTC, so a drafted zone is validated
    // against the runtime's zone data the way production drafts it.
    createTimeZoneSettingCopilotProposalAdapter({
      timeZoneSettings: new TimeZoneSettingsService({
        store: {
          read: async () => ({ accountId: "eval-account", settings: { timeZone: null } }),
          write: async () => ({ status: "written" as const, accountId: "eval-account", previous: { timeZone: null } }),
        },
        audit: { record: async () => undefined },
      }),
    })],
    workspaceRouteKeyResolver: copilotEvalWorkspaceRouteKeyResolver,
    auditService: { record: async () => {} },
  };
};
