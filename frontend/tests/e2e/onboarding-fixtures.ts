import type { Page, Route } from "@playwright/test";

import { basePlatformSettings, defaultAgentId, installDashboardApiMocks, nowIso, seedDashboardStorage } from "./dashboard-fixtures";

// A fake onboarding backend for the onboarding view: the brief, Ray's thread with its cards, the
// head and sync reads the view polls, and the document import. Each spec scripts what Ray and the
// workers do through the world's hooks. Ray's lines here are invented test data; in the product
// they come from the model.

type Json = Record<string, unknown>

const briefId = "6b1d3f0e-0000-4000-8000-000000000001";
const rayConversationId = "6b1d3f0e-0000-4000-8000-000000000002";

let idCounter = 100;
export const nextId = () => `6b1d3f0e-0000-4000-8000-${String(idCounter++).padStart(12, "0")}`;

export interface CardRow {
  cardId: string;
  cardType: string;
  data: Json;
  answeredAt: string | null;
  answerMessageId: string | null;
}

export interface TurnBody {
  conversationId: string | null;
  message: string;
  cardAnswer?: { cardId: string; answer: Json };
}

/** A response the fake server sends instead of running a turn or taking a file. */
export interface Refusal {
  status: number;
  body: Json;
}

export interface OnboardingWorld {
  brief: Json & { sources: Json[]; slots: Json[]; outcomes: Json[]; waiting: Json[]; firstAnswer: Json };
  messages: Json[];
  turns: TurnBody[];
  startRequests: Json[];
  imports: Array<{ fileName: string; documentId: string }>;
  /** Whether a turn runs on the thread, as the head and the conversation read report it. */
  conversationStatus: "idle" | "running";
  conversationReads: number;
  /** Refuses a turn before its stream starts; the turn is still recorded in `turns`. */
  refuseTurn?: (turn: TurnBody, world: OnboardingWorld) => Refusal | null;
  /** Refuses a file the document import receives. */
  refuseImport?: (fileName: string) => Refusal | null;
  /** Ray's reply to a turn and the cards it carries; it may change the brief. */
  onTurn: (turn: TurnBody, world: OnboardingWorld) => { reply: string; cards?: CardRow[] };
  /** Runs before every head read: where a spec posts a message Ray writes on its own. */
  onHead?: (world: OnboardingWorld) => void;
  /** Runs on every sync: where a spec lets the workers move the brief on. */
  onSync?: (world: OnboardingWorld) => void;
  /** The job description proposals the thread carries, by id: their detail as the proposal route reads it. */
  proposals: Map<string, Json>;
  /** Applies a proposal: where a spec signs the brief, as the server does. */
  onApply?: (proposalId: string, body: Json | null, world: OnboardingWorld) => Json;
  /** What the setup-state read answers when it differs from the workspace summary's: a setup that finished or was skipped since the dashboard read the summary. */
  setupState?: Json;
  /** The setup-state changes the operator made, in order. */
  setupPatches: Json[];
  /** The body the signing arrived with. */
  signedWith?: unknown;
  /** The agent routes a click on Go live calls, in the order the server received them. */
  agentCalls: string[];
  /** Refuses one of those calls ("publish" or "link") with a status instead of letting the fixtures answer it. */
  refuseAgentCall?: (call: string) => number | null;
  /** Whether the agent has a published revision; Go live sets it. */
  published: boolean;
  /** The publish takes effect but its response is lost, once. */
  losePublishResponse?: boolean;
}

export const outcomes = (states: Partial<Record<string, [string, Json | null]>> = {}): Json[] =>
  ["job_description_signed", "material_read", "hand_off_tested", "live", "first_conversation"].map((id) => ({
    id,
    state: states[id]?.[0] ?? (id === "hand_off_tested" ? "in_progress" : "todo"),
    detail: states[id]?.[1] ?? (id === "hand_off_tested" ? { kind: "destination_only" } : null),
  }));

const freshBrief = (operatorLanguage: string | null = "en"): OnboardingWorld["brief"] => ({
  id: briefId,
  agentId: defaultAgentId,
  version: 1,
  operatorLanguage,
  agentLanguage: null,
  copilotConversationId: rayConversationId,
  signed: false,
  setupCompleted: false,
  sources: [],
  slots: [],
  firstAnswer: { state: "waiting", waitingFor: [{ kind: "first_question" }] },
  outcomes: outcomes(),
  waiting: [],
});

export const sourcesCard = (): CardRow => ({
  cardId: nextId(),
  cardType: "sources",
  data: { given: [], accepts: { website: true, pastedTextMaxChars: 20000, filesPerSource: 10 } },
  answeredAt: null,
  answerMessageId: null,
});

export const questionCard = (slot: "first_question" | "procedure", chips: string[]): CardRow => ({
  cardId: nextId(),
  cardType: "question",
  data: { slot, status: "pending", chips: chips.map((text, index) => ({ index, text })) },
  answeredAt: null,
  answerMessageId: null,
});

export const firstAnswerCard = (data: Json): CardRow => ({
  cardId: nextId(),
  cardType: "first_answer",
  data: { testSessionId: nextId(), stillReading: false, verdict: null, ...data },
  answeredAt: null,
  answerMessageId: null,
});

const launchCard = (cardType: string, data: Json): CardRow => ({ cardId: nextId(), cardType, data, answeredAt: null, answerMessageId: null });

export const voiceCard = (): CardRow => launchCard("voice", {
  status: "pending",
  noVoiceInSource: false,
  voices: [
    { index: 0, label: "Warm host", line: "Friendly and unhurried, like the front desk.", greeting: "Welcome to Stillwater! How can I help?", sample: "Guests park for free behind the main house.", sourceRef: { kind: "page", documentId: null, url: "https://stillwater.example/about" } },
    { index: 1, label: "Plain and brief", line: "Short answers, no small talk.", greeting: "Hello. What would you like to know?", sample: "Parking is free behind the main house.", sourceRef: null },
  ],
  chosen: null,
});

export const nameCard = (): CardRow => launchCard("name", {
  status: "pending",
  names: [{ index: 0, text: "Mira", reason: "Short, easy to say in any language" }, { index: 1, text: "Juniper", reason: "Echoes the retreat's cedar grounds" }],
  businessName: "Stillwater Retreat",
  chosen: null,
});

export const goLiveCard = (data: Json = {}): CardRow => launchCard("go_live", {
  agentId: defaultAgentId,
  assistantName: "Mira",
  published: false,
  publicDoor: false,
  linkSwitchDefault: true,
  guestsGet: { rules: 2, routineName: "Take a booking request", greeting: true },
  ...data,
});

export const firstConversationCard = (result: Json, extra: Json = {}): CardRow => launchCard("first_conversation", {
  conversationId: nextId(),
  startedAt: nowIso,
  channel: "anonymous",
  routine: { routineId: nextId(), outcome: "handoff" },
  result,
  answeredBy: null,
  ...extra,
});

/** The job description as the `onboarding_bundle` adapter presents it: a snapshot of the brief. */
const bundlePayload = (agentPublished = false): Json => ({
  name: "Mira",
  summary: "Answers guests of Stillwater Retreat and takes booking requests.",
  presentation: { agentPublished, routineDrafted: true },
  briefId,
  briefVersion: 4,
  items: [
    { itemKey: "name", kind: "name", lifecycle: "live", excludable: false, line: null, origin: "operator_choice", sourceRef: null, exactText: null, nameTaken: false },
    { itemKey: "ai_disclosure", kind: "ai_disclosure", lifecycle: "fixed", excludable: false, line: null, origin: null, sourceRef: null, exactText: null, nameTaken: false },
    { itemKey: "instruction", kind: "instruction", lifecycle: "draft", excludable: false, line: "Answers from the retreat's own pages, in a warm and unhurried voice.", origin: "generated", sourceRef: null, exactText: null, nameTaken: false },
    { itemKey: "greeting", kind: "greeting", lifecycle: "draft", excludable: true, line: "Welcome to Stillwater! How can I help?", origin: "operator_choice", sourceRef: null, exactText: "Welcome to Stillwater! How can I help?", nameTaken: false },
    { itemKey: "rule-1", kind: "rule", lifecycle: "draft", excludable: true, line: "Never quote a price that is not on the site", origin: "generated", sourceRef: null, exactText: null, nameTaken: false },
    { itemKey: "rule-2", kind: "rule", lifecycle: "draft", excludable: true, line: "Never promise a room is free", origin: "generated", sourceRef: null, exactText: null, nameTaken: false },
    { itemKey: "routine", kind: "routine", lifecycle: "draft", excludable: true, line: "Take a booking request", origin: "generated", sourceRef: null, exactText: null, nameTaken: false },
    { itemKey: "hand_off", kind: "hand_off", lifecycle: "fixed", excludable: false, line: null, origin: "assumed", sourceRef: null, exactText: null, nameTaken: false },
  ],
});

/** A Ray message offering the job description, and the proposal detail the card reads. */
export const bundleMessage = (world: OnboardingWorld, options: { agentPublished?: boolean; currentVersionMatches?: boolean } = {}): Json => {
  const id = nextId();
  const payload = bundlePayload(options.agentPublished);
  world.proposals.set(id, {
    id,
    targetType: "onboarding_bundle",
    targetLabel: "Mira",
    summary: payload.summary,
    status: "pending",
    workspaceId: "workspace-1",
    preview: { current: null, proposed: payload },
    currentVersionMatches: options.currentVersionMatches ?? true,
    evidenceCases: null,
  });
  const message = rayMessage("Here is the job description. Tick what stays and sign it off when it reads right.");
  message.proposals = [{ id, targetType: "onboarding_bundle", targetLabel: "Mira", summary: payload.summary, status: "pending" }];
  return message;
};

export const rayMessage = (content: string, cards: CardRow[] = []): Json => ({
  id: nextId(),
  role: "copilot",
  content,
  createdAt: nowIso,
  outcome: "completed",
  activity: [],
  proposals: [],
  cards,
});

export const createWorld = (overrides: Partial<OnboardingWorld> = {}): OnboardingWorld => ({
  brief: freshBrief(),
  messages: [],
  turns: [],
  startRequests: [],
  imports: [],
  conversationStatus: "idle",
  conversationReads: 0,
  proposals: new Map(),
  setupPatches: [],
  agentCalls: [],
  published: false,
  onTurn: () => ({ reply: "Noted." }),
  ...overrides,
});

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const freshWorkspaceSummary = {
  documentCount: 0,
  readyDocumentCount: 0,
  pendingDocumentCount: 0,
  sampleDocumentCount: 0,
  sampleDocumentSlugs: [],
  conversationCount: 0,
  hasDocuments: false,
  hasPendingDocuments: false,
  hasReadyDocuments: false,
  hasCompletedChat: false,
  sampleDocumentsImported: false,
  websiteCrawlerEnabled: true,
  setup: {
    purpose: null,
    dismissed: false,
    skippedSteps: [],
    skippedOutcomes: [],
    shouldShowFirstRun: true,
    hasDirectivesOrRoutines: false,
    hasNotifyDestination: false,
    hasNotifyDeliveryConfirmed: false,
    hasCredential: false,
    agentId: defaultAgentId,
    outcomes: outcomes(),
    onboarding: { state: "eligible", briefId: null },
  },
};

const sse = (events: Array<[string, unknown]>) =>
  events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}`).join("\n\n") + "\n\n";

/** Settles a card the way the server does: answered, with the operator message that answered it as its receipt. */
const settleCard = (world: OnboardingWorld, cardId: string, answerMessageId: string) => {
  for (const message of world.messages) {
    for (const card of (message.cards as CardRow[] | undefined) ?? []) {
      if (card.cardId === cardId) Object.assign(card, { answeredAt: nowIso, answerMessageId });
    }
  }
};

export const installOnboardingMocks = async (page: Page, world: OnboardingWorld, options: { extraAgents?: Array<{ settings: Json }>; chatLinkOn?: boolean } = {}) => {
  await seedDashboardStorage(page);
  // An agent whose chat link is on already, as the dashboard fixtures build it with the link switched on.
  const platformSettings = options.chatLinkOn ? { ...basePlatformSettings(), channels: { ...basePlatformSettings().channels, anonymousChatEnabled: true } } : undefined;
  await installDashboardApiMocks(page, { workspaceSummary: freshWorkspaceSummary, ...(platformSettings ? { platformSettings } : {}), ...(options.extraAgents ? { extraAgents: options.extraAgents as never } : {}) });

  await page.route("**/backend/api/v1/workspace/setup-state", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") world.setupPatches.push(request.postDataJSON() as Json);
    if (request.method() === "GET" && world.setupState) {
      setupStateServed = true;
      await json(route, world.setupState);
      return;
    }
    await route.fallback();
  });
  // Once the setup state has been read as something else, the summary agrees: both are the server's one answer.
  let setupStateServed = false;
  await page.route("**/backend/api/v1/workspace/summary", async (route) => {
    if (setupStateServed && world.setupState) await json(route, { ...freshWorkspaceSummary, setup: world.setupState });
    else await route.fallback();
  });

  await page.route("**/backend/api/v1/onboarding/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/backend/api/v1", "");
    if (path === "/onboarding/briefs" && request.method() === "POST") {
      const body = request.postDataJSON() as Json;
      world.startRequests.push(body);
      world.brief.operatorLanguage = typeof body.operatorLanguage === "string" ? body.operatorLanguage : null;
      await json(route, { brief: world.brief }, 201);
      return;
    }
    if (path === `/onboarding/briefs/${briefId}/sync` && request.method() === "POST") {
      world.onSync?.(world);
      await json(route, { brief: world.brief });
      return;
    }
    await route.fallback();
  });

  await page.route("**/backend/api/v1/copilot/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/backend/api/v1", "");
    if (path === "/copilot/availability") {
      await json(route, { available: true, reason: "ok", canManage: true, applyableProposalTargets: ["onboarding_bundle"] });
      return;
    }
    if (path === `/copilot/conversations/${rayConversationId}/head`) {
      world.onHead?.(world);
      await json(route, { latestMessageId: (world.messages.at(-1)?.id as string | undefined) ?? null, status: world.conversationStatus });
      return;
    }
    if (path === `/copilot/conversations/${rayConversationId}` && request.method() === "GET") {
      world.conversationReads += 1;
      await json(route, { id: rayConversationId, title: null, status: world.conversationStatus, createdAt: nowIso, updatedAt: nowIso, messages: world.messages });
      return;
    }
    const proposalPath = /^\/copilot\/proposals\/([^/]+)(\/apply|\/dismiss)?$/u.exec(path);
    if (proposalPath) {
      const [, proposalId, action] = proposalPath;
      const detail = world.proposals.get(proposalId);
      if (!detail) {
        await json(route, { error: { code: "not_found", message: "Copilot proposal not found" } }, 404);
        return;
      }
      if (!action) {
        await json(route, detail);
        return;
      }
      if (action === "/dismiss") {
        Object.assign(detail, { status: "dismissed" });
        await json(route, { status: "dismissed" });
        return;
      }
      const body = request.postData() ? (request.postDataJSON() as Json) : null;
      const result = world.onApply?.(proposalId, body, world) ?? { status: "applied" };
      if (result.status === "applied") Object.assign(detail, { status: "applied" });
      await json(route, result);
      return;
    }
    if (path === "/copilot/turns" && request.method() === "POST") {
      const turn = request.postDataJSON() as TurnBody;
      world.turns.push(turn);
      const refusal = world.refuseTurn?.(turn, world);
      if (refusal) {
        await json(route, refusal.body, refusal.status);
        return;
      }
      const operatorId = nextId();
      if (turn.cardAnswer) settleCard(world, turn.cardAnswer.cardId, operatorId);
      const { reply, cards = [] } = world.onTurn(turn, world);
      world.messages.push({ id: operatorId, role: "operator", content: turn.message, createdAt: nowIso }, rayMessage(reply, cards));
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: sse([
          ["conversation", { conversationId: rayConversationId, turnId: nextId() }],
          ...cards.map((card): [string, unknown] => ["card", card]),
          ["chunk", { text: reply }],
          ["outcome", { status: "completed" }],
          ["done", {}],
        ]),
      });
      return;
    }
    await route.fallback();
  });

  // The routes Go live calls, recorded in order. They fall through to the dashboard fixtures' agent, which answers them.
  await page.route(/\/backend\/api\/v1\/agents\/[^/]+(\/revisions\/[^/]+\/publish|\/revisions\/candidates|\/revision-state)?$/u, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/revision-state")) {
      const published = { id: "rev-live", label: "Version 1", kind: "published", createdAt: nowIso, publishedAt: nowIso, versionNumber: 1 };
      await json(route, { agentId: defaultAgentId, status: world.published ? "draft_clean" : "unpublished", draft: { generation: 7, basePublishedRevisionId: null, updatedAt: nowIso }, publishedRevision: world.published ? published : null, canPublish: true });
      return;
    }
    const call = path.endsWith("/publish") ? "publish" : path.endsWith("/candidates") ? "candidate"
      : request.method() === "PUT" && (request.postDataJSON() as { surfaceSettings?: { anonymousChat?: { enabled?: boolean } } }).surfaceSettings?.anonymousChat?.enabled === true ? "link" : null;
    if (call && request.method() !== "GET") {
      world.agentCalls.push(call);
      const status = world.refuseAgentCall?.(call);
      if (status) {
        await json(route, { error: { code: "refused", message: "Refused" } }, status);
        return;
      }
      if (call === "publish") {
        world.published = true;
        if (world.losePublishResponse) {
          world.losePublishResponse = false;
          await json(route, { error: { code: "bad_gateway", message: "Response lost" } }, 502);
          return;
        }
      }
    }
    await route.fallback();
  });

  await page.route("**/backend/api/v1/document/import", async (route) => {
    const fileName = /filename="([^"]+)"/u.exec(route.request().postDataBuffer()?.toString("latin1") ?? "")?.[1] ?? "file";
    const refusal = world.refuseImport?.(fileName);
    if (refusal) {
      await json(route, refusal.body, refusal.status);
      return;
    }
    const documentId = nextId();
    world.imports.push({ fileName, documentId });
    await json(route, { documentId, status: "processing" }, 202);
  });
};

/** Wakes the view's polls at once, as returning to the tab does, instead of waiting out their interval. */
export const pollNow = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
