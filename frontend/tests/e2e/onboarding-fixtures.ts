import type { Page, Route } from "@playwright/test";

import { defaultAgentId, installDashboardApiMocks, nowIso, seedDashboardStorage } from "./dashboard-fixtures";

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

export const installOnboardingMocks = async (page: Page, world: OnboardingWorld) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { workspaceSummary: freshWorkspaceSummary });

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
      await json(route, { available: true, reason: "ok", canManage: true, applyableProposalTargets: [] });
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
