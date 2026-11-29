import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { defaultAgentVoiceSettings } from "../../src/modules/agents/public.js";
import type { ChatStreamEvent } from "../../src/modules/chat/contracts/index.js";
import type { VoiceSessionRef, VoiceTurnEvent, VoiceTurnInput } from "../../src/modules/voiceChannel/domain.js";
import {
  PostgresVoiceSessionMemoryStore,
  PostgresVoiceSessionNotices,
  VoiceSessionMemoryRetention,
} from "../../src/modules/voiceChannel/persistence/postgresVoiceSessionMemoryStore.js";
import { VoiceSessionEraser } from "../../src/modules/voiceChannel/persistence/voiceSessionEraser.js";
import { VoiceSessionRepository } from "../../src/modules/voiceChannel/persistence/voiceSessionRepository.js";
import {
  utteranceDigest,
  VoiceSessionMemory,
  type VoiceExchange,
} from "../../src/modules/voiceChannel/services/voiceSessionMemory.js";
import {
  CrossInstanceVoiceSessionSharing,
  type VoiceSessionMemoryStore,
  type VoiceSessionNotices,
} from "../../src/modules/voiceChannel/services/voiceSessionSharing.js";
import { VoiceTurnService, type VoiceChatTurnRequest } from "../../src/modules/voiceChannel/services/voiceTurnService.js";
import { Database } from "../../src/shared/infra/database.js";
import { PostgresNotificationListener } from "../../src/shared/infra/postgresNotificationListener.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const windows = { replayWindowMs: 30_000, bridgeAfterMs: 2_500 };

/** Notices as one instance heard them, after the sharing handled each. */
class RecordingNotices implements VoiceSessionNotices {
  superseded = 0;
  interrupted = 0;
  listening = 0;

  constructor(private readonly inner: VoiceSessionNotices) {}

  subscribe(handlers: Parameters<VoiceSessionNotices["subscribe"]>[0]) {
    return this.inner.subscribe({
      superseded: (request) => {
        handlers.superseded(request);
        this.superseded += 1;
      },
      listening: () => {
        handlers.listening();
        this.listening += 1;
      },
      interrupted: () => {
        handlers.interrupted();
        this.interrupted += 1;
      },
    });
  }
}

interface TestInstance {
  name: string;
  database: Database;
  listenerApplicationName: string;
  notices: RecordingNotices;
  sharing: CrossInstanceVoiceSessionSharing;
  memory: VoiceSessionMemory;
  logger: ReturnType<typeof fakeLogger>;
  close(): Promise<void>;
}

const fakeLogger = () => ({ info: vi.fn<(...args: unknown[]) => void>(), warn: vi.fn<(...args: unknown[]) => void>() });

/** The store with its arrivals held until `gate` opens, as a saturated pool holds them. */
const delayArrivals = (inner: VoiceSessionMemoryStore, gate: Promise<void>): VoiceSessionMemoryStore => ({
  arrive: async (input) => {
    await gate;
    return inner.arrive(input);
  },
  bridgeSpoken: (input) => inner.bridgeSpoken(input),
  settle: (input) => inner.settle(input),
  markUnheard: (input) => inner.markUnheard(input),
  claimNote: (input) => inner.claimNote(input),
  releaseNote: (input) => inner.releaseNote(input),
  supersededAmong: (requests) => inner.supersededAmong(requests),
});

const startInstance = (
  name: string,
  options: {
    reconnectDelayMs?: number;
    store?: (inner: VoiceSessionMemoryStore) => VoiceSessionMemoryStore;
    /** The instance's clock, which may run ahead of the others'. */
    now?: () => number;
  } = {},
): TestInstance => {
  const instanceId = `${name}-${randomUUID()}`;
  const listenerApplicationName = `radioso-voice-listener-${instanceId}`.slice(0, 63);
  const database = new Database(integrationDatabaseUrl, { applicationName: `radioso-voice-test-${name}` });
  const logger = fakeLogger();
  const listener = new PostgresNotificationListener({
    connectionString: integrationDatabaseUrl,
    applicationName: listenerApplicationName,
    idleCloseMs: 0,
    reconnectDelay: { initialMs: options.reconnectDelayMs ?? 20, maxMs: options.reconnectDelayMs ?? 200 },
    logger,
  });
  const notices = new RecordingNotices(new PostgresVoiceSessionNotices(listener, logger));
  const store = new PostgresVoiceSessionMemoryStore(database.kysely, logger);
  const sharing = new CrossInstanceVoiceSessionSharing({
    store: options.store ? options.store(store) : store,
    notices,
    logger,
    instanceId,
    ...(options.now ? { now: options.now } : {}),
  });
  return {
    name,
    database,
    listenerApplicationName,
    notices,
    sharing,
    memory: new VoiceSessionMemory(windows, sharing),
    logger,
    async close() {
      await sharing.idle();
      await listener.close();
      await database.close();
    },
  };
};

const done = (conversationId: string, assistantMessageId: string, answer: string): ChatStreamEvent => ({
  type: "done",
  conversationId,
  assistantMessageId,
  answer,
  activitySummary: { stages: [] },
  activityTrace: { events: [] },
  route: { type: "direct", reason: "social_only" },
} as unknown as ChatStreamEvent);

const collect = async (events: AsyncIterable<VoiceTurnEvent>): Promise<VoiceTurnEvent[]> => {
  const collected: VoiceTurnEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
};

describeIntegration("voice session memory shared across instances on Postgres", () => {
  const admin = new Database(integrationDatabaseUrl);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  let a: TestInstance;
  let b: TestInstance;
  let session: VoiceSessionRef;
  let sessionKey: string;

  const insertConversation = async (): Promise<string> => {
    const conversationId = randomUUID();
    await admin.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, source_channel) VALUES ($1, $2, $3, 'voice')",
      [conversationId, workspaceId, agentId],
    );
    return conversationId;
  };

  const exchangeIn = (conversationId: string, overrides: Partial<VoiceExchange> = {}): VoiceExchange => ({
    utteranceDigest: utteranceDigest("When do you open?"),
    conversationId,
    reply: { messageId: randomUUID(), text: "We open at nine. See you then!" },
    spoken: { operatorReplies: [], bridge: null, answer: ["We open at nine. ", "See you then!"] },
    cutOffAt: null,
    ...overrides,
  });

  const memoryRow = async () => (await admin.query<{
    arrivals: string;
    requests: Record<string, unknown>;
    last_exchange_sequence: string | null;
    last_exchange: unknown;
  }>(
    "SELECT arrivals, requests, last_exchange_sequence, last_exchange FROM voice_session_memories WHERE agent_id = $1 AND vendor = $2 AND session_key = $3",
    [agentId, session.vendor, session.sessionKey],
  ))[0];

  beforeAll(async () => {
    await admin.query(
      "INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)",
      [accountId, "Voice Memory Test Co", `voice-memory-${accountId}@example.com`, "hash"],
    );
    await admin.query(
      "INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)",
      [workspaceId, accountId, "Voice Memory Workspace", `voice-memory-${workspaceId}`],
    );
    await admin.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, $3)", [agentId, workspaceId, "Voice Agent"]);
  });

  afterAll(async () => {
    await admin.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await admin.close().catch(() => undefined);
  });

  beforeEach(() => {
    a = startInstance("a");
    b = startInstance("b");
    session = { workspaceId, agentId, vendor: "elevenlabs", sessionKey: `conv_${randomUUID()}` };
    sessionKey = JSON.stringify([session.workspaceId, session.agentId, session.vendor, session.sessionKey]);
  });

  afterEach(async () => {
    await a.close();
    await b.close();
  });

  it("replays on one instance the answer another instance stored after the runtime hung up", async () => {
    const conversationId = await insertConversation();
    const now = Date.now();
    const first = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(first);
    first.hungUpAt = now + 400;
    a.memory.settle(sessionKey, first, now + 900, exchangeIn(conversationId, { cutOffAt: now + 400 }));
    await a.sharing.idle();

    const again = b.memory.arrive(sessionKey, now + 1_500, session);
    await b.memory.shared(again);

    expect(b.memory.replayFor(sessionKey, again, " When do you  open? ", now + 1_500)).toMatchObject({
      conversationId,
      reply: { text: "We open at nine. See you then!" },
    });
    expect(b.memory.logFieldsOf(again, "replayed")).toEqual({ replayedFrom: "shared_memory" });
    // The utterance is kept only as its digest.
    expect(JSON.stringify((await memoryRow())?.last_exchange)).not.toContain("When do you open");
  });

  it("marks the request another instance's newer request overtook superseded, and stops its bridge", async () => {
    const now = Date.now();
    const older = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(older);

    const newer = b.memory.arrive(sessionKey, now + 300, session);
    await b.memory.shared(newer);

    await vi.waitFor(() => expect(older.supersededAt).not.toBeNull());
    expect(older.lost.signal.aborted).toBe(true);
    expect(a.memory.mayBridge(sessionKey, older, Date.now())).toBe(false);
    expect(a.memory.logFieldsOf(older, "superseded")).toEqual({ supersededBy: "another_instance" });
    expect(newer.supersededAt).toBeNull();
    expect(b.memory.mayBridge(sessionKey, newer, now + 300)).toBe(true);
  });

  it("numbers a session's requests in the order the database takes them, whichever instance runs each", async () => {
    const now = Date.now();
    const onA = a.memory.arrive(sessionKey, now, session);
    const onB = b.memory.arrive(sessionKey, now, session);
    await Promise.all([a.memory.shared(onA), b.memory.shared(onB)]);

    await vi.waitFor(() => expect([onA, onB].filter((claim) => claim.supersededAt !== null)).toHaveLength(1));
    const row = await memoryRow();
    expect(row?.arrivals).toBe("2");
    expect(Object.keys(row?.requests ?? {}).sort()).toEqual(["1", "2"]);
  });

  it("supersedes this instance's own previous request at once, with no notice", async () => {
    const now = Date.now();
    const older = a.memory.arrive(sessionKey, now, session);
    const newer = a.memory.arrive(sessionKey, now + 100, session);

    expect(older.supersededAt).toBe(now + 100);
    await a.memory.shared(newer);
    expect(a.notices.superseded).toBe(0);
  });

  it("speaks no second bridge right after another instance's overtaken request bridged", async () => {
    const now = Date.now();
    const older = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(older);
    a.memory.bridgeSpoken(sessionKey, older, now + 100);
    await a.sharing.idle();

    const newer = b.memory.arrive(sessionKey, now + 600, session);
    await b.memory.shared(newer);

    expect(b.memory.mayBridge(sessionKey, newer, now + 650)).toBe(false);
    expect(b.memory.mayBridge(sessionKey, newer, now + 100 + windows.bridgeAfterMs)).toBe(true);
  });

  it("forgets an idle session's exchange at its next arrival, on every instance", async () => {
    const conversationId = await insertConversation();
    const now = Date.now();
    const first = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(first);
    first.hungUpAt = now + 100;
    a.memory.settle(sessionKey, first, now + 200, exchangeIn(conversationId, { cutOffAt: now + 100 }));
    await a.sharing.idle();

    const later = now + 200 + windows.replayWindowMs + 1;
    const onB = b.memory.arrive(sessionKey, later, session);
    await b.memory.shared(onB);
    const onA = a.memory.arrive(sessionKey, later + 10, session);
    await a.memory.shared(onA);

    expect(b.memory.replayFor(sessionKey, onB, "When do you open?", later)).toBeNull();
    expect(a.memory.replayFor(sessionKey, onA, "When do you open?", later + 10)).toBeNull();
    expect(await memoryRow()).toMatchObject({ last_exchange_sequence: null, last_exchange: null });
  });

  it("deletes the rows of sessions idle past the window as other sessions settle", async () => {
    const now = Date.now();
    const idle = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(idle);
    a.memory.settle(sessionKey, idle, now + 100, undefined);
    await a.sharing.idle();
    expect(await memoryRow()).toBeDefined();

    const other = { ...session, sessionKey: `conv_${randomUUID()}` };
    const otherKey = JSON.stringify([other.workspaceId, other.agentId, other.vendor, other.sessionKey]);
    const later = now + 100 + windows.replayWindowMs + 1;
    const claim = b.memory.arrive(otherKey, later, other);
    await b.memory.shared(claim);
    b.memory.settle(otherKey, claim, later + 100, undefined);
    await b.sharing.idle();

    expect(await memoryRow()).toBeUndefined();
  });

  it("reads back a supersession it missed while its notice connection was down", async () => {
    await a.close();
    a = startInstance("a", { reconnectDelayMs: 800 });
    const now = Date.now();
    const older = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(older);
    await vi.waitFor(() => expect(a.notices.listening).toBeGreaterThan(0));

    await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1", [a.listenerApplicationName]);
    await vi.waitFor(() => expect(a.notices.interrupted).toBe(1));
    const newer = b.memory.arrive(sessionKey, now + 300, session);
    await b.memory.shared(newer);
    expect(older.supersededAt).toBeNull();

    await vi.waitFor(() => expect(older.supersededAt).not.toBeNull(), { timeout: 5_000 });
    expect(a.notices.superseded).toBe(0);
  });

  it("records a reply's interruption note once, whichever instances the reports reach", async () => {
    const conversationId = await insertConversation();
    const now = Date.now();
    const first = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(first);
    a.memory.settle(sessionKey, first, now + 200, exchangeIn(conversationId));
    await a.sharing.idle();

    const onB = b.memory.arrive(sessionKey, now + 400, session);
    await b.memory.shared(onB);
    const reservations = [a.memory.reserveInterruption(sessionKey, "We open at nine. See"), b.memory.reserveInterruption(sessionKey, "We open at nine. See")];
    const confirmed = await Promise.all(reservations.map((reservation) => reservation?.confirmed ?? Promise.resolve(false)));

    expect(confirmed.filter(Boolean)).toHaveLength(1);
    reservations[confirmed.indexOf(true)]?.recorded();
    await Promise.all([a.sharing.idle(), b.sharing.idle()]);
    const onA = a.memory.arrive(sessionKey, now + 600, session);
    await a.memory.shared(onA);
    await expect(a.memory.reserveInterruption(sessionKey, "We open at nine. See")?.confirmed ?? Promise.resolve(false)).resolves.toBe(false);
  });

  it("goes with its conversation", async () => {
    const conversationId = await insertConversation();
    const now = Date.now();
    const claim = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(claim);
    a.memory.settle(sessionKey, claim, now + 100, exchangeIn(conversationId));
    await a.sharing.idle();
    expect(await memoryRow()).toBeDefined();

    await admin.query("DELETE FROM conversations WHERE id = $1", [conversationId]);

    expect(await memoryRow()).toBeUndefined();
  });

  it("lets no arrival that reached the database after its wait overtake the newer request another instance registered", async () => {
    await a.close();
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => { openGate = resolve; });
    a = startInstance("a", { store: (inner) => delayArrivals(inner, gate) });
    const now = Date.now();
    const older = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(older);
    expect(a.memory.logFieldsOf(older, "completed")).toEqual({ sessionMemory: "unshared" });

    const newer = b.memory.arrive(sessionKey, now + 300, session);
    await b.memory.shared(newer);
    openGate();
    await vi.waitFor(() => expect(older.supersededAt).not.toBeNull());
    await a.sharing.idle();
    // A notice the late arrival sent would reach B within milliseconds.
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(a.memory.logFieldsOf(older, "superseded")).toEqual({ sessionMemory: "unshared", supersededBy: "another_instance" });
    expect(newer.supersededAt).toBeNull();
    expect(b.notices.superseded).toBe(0);
    const row = await memoryRow();
    expect(row?.arrivals).toBe("1");
    expect(Object.keys(row?.requests ?? {})).toEqual(["1"]);
  });

  it("runs a request stamped before another instance's overtaken request once the session's newest request settled", async () => {
    const now = Date.now();
    const overtaken = b.memory.arrive(sessionKey, now + 2_000, session);
    await b.memory.shared(overtaken);
    const newest = b.memory.arrive(sessionKey, now + 2_100, session);
    await b.memory.shared(newest);
    b.memory.settle(sessionKey, newest, now + 2_200, undefined);
    await b.sharing.idle();

    const next = a.memory.arrive(sessionKey, now + 1_000, session);
    await a.memory.shared(next);
    await a.sharing.idle();

    expect(next.supersededAt).toBeNull();
    expect(a.memory.logFieldsOf(next, "completed")).toEqual({});
    expect((await memoryRow())?.arrivals).toBe("3");
  });

  it("overtakes another instance's running request stamped more than three seconds after it, and warns that the clocks disagree", async () => {
    const now = Date.now();
    const ahead = b.memory.arrive(sessionKey, now + 5_000, session);
    await b.memory.shared(ahead);

    const behind = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(behind);
    await vi.waitFor(() => expect(ahead.supersededAt).not.toBeNull());

    expect(behind.supersededAt).toBeNull();
    expect(b.notices.superseded).toBe(1);
    expect((await memoryRow())?.arrivals).toBe("2");
    expect(a.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "voice.session_memory_clock_skew", aheadMs: 5_000 }),
      expect.any(String),
    );
  });

  it("writes a reply's interruption note on its own instance once a newer exchange took the reply's place", async () => {
    const conversationId = await insertConversation();
    const now = Date.now();
    const first = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(first);
    a.memory.settle(sessionKey, first, now + 200, exchangeIn(conversationId));
    await a.sharing.idle();
    const second = b.memory.arrive(sessionKey, now + 400, session);
    await b.memory.shared(second);
    b.memory.settle(sessionKey, second, now + 600, exchangeIn(conversationId, {
      reply: { messageId: randomUUID(), text: "We close at six. Bye!" },
      spoken: { operatorReplies: [], bridge: null, answer: ["We close at six. ", "Bye!"] },
    }));
    await b.sharing.idle();

    const reservation = a.memory.reserveInterruption(sessionKey, "We open at nine. See");

    await expect(reservation?.confirmed).resolves.toBe(true);
  });

  it("warns and reads no exchange when the stored one cannot be read", async () => {
    const conversationId = await insertConversation();
    const now = Date.now();
    const first = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(first);
    first.hungUpAt = now + 100;
    a.memory.settle(sessionKey, first, now + 200, exchangeIn(conversationId, { cutOffAt: now + 100 }));
    await a.sharing.idle();
    await admin.query(
      "UPDATE voice_session_memories SET last_exchange = '{\"utteranceDigest\": 5}'::jsonb WHERE agent_id = $1 AND session_key = $2",
      [agentId, session.sessionKey],
    );

    const again = b.memory.arrive(sessionKey, now + 400, session);
    await b.memory.shared(again);

    expect(b.memory.replayFor(sessionKey, again, "When do you open?", now + 400)).toBeNull();
    expect(b.logger.warn).toHaveBeenCalledWith(
      { event: "voice.session_memory_exchange_unreadable" },
      "Voice session memory exchange could not be read; the arrival goes on without it",
    );
  });

  it("is deleted by the retention sweep five minutes after its session was last touched, while a session in use stays", async () => {
    const conversationId = await insertConversation();
    const now = Date.now();
    const claim = a.memory.arrive(sessionKey, now, session);
    await a.memory.shared(claim);
    a.memory.settle(sessionKey, claim, now + 100, exchangeIn(conversationId));
    const inUse = { ...session, sessionKey: `conv_${randomUUID()}` };
    const inUseKey = JSON.stringify([inUse.workspaceId, inUse.agentId, inUse.vendor, inUse.sessionKey]);
    const later = now + 6 * 60_000;
    const live = b.memory.arrive(inUseKey, later, inUse);
    await b.memory.shared(live);
    await Promise.all([a.sharing.idle(), b.sharing.idle()]);
    const retention = new VoiceSessionMemoryRetention(admin.kysely);

    expect(await retention.enforce({ now: new Date(now + 60_000), limit: 1_000 })).toBe(0);
    expect(await memoryRow()).toBeDefined();
    expect(await retention.enforce({ now: new Date(later), limit: 1_000 })).toBeGreaterThanOrEqual(1);

    expect(await memoryRow()).toBeUndefined();
    const kept = await admin.query("SELECT 1 FROM voice_session_memories WHERE agent_id = $1 AND session_key = $2", [agentId, inUse.sessionKey]);
    expect(kept).toHaveLength(1);
  });

  describe("erased with its call", () => {
    const remembered = async () => {
      const claim = a.memory.arrive(sessionKey, Date.now(), session);
      await a.memory.shared(claim);
      a.memory.settle(sessionKey, claim, Date.now(), undefined);
      await a.sharing.idle();
      expect(await memoryRow()).toMatchObject({ last_exchange: null });
    };

    it("goes with the voice session of an erased conversation, though no exchange links the conversation", async () => {
      const conversationId = await insertConversation();
      await admin.query(
        "INSERT INTO voice_sessions (workspace_id, agent_id, vendor, session_key, conversation_id) VALUES ($1, $2, $3, $4, $5)",
        [workspaceId, agentId, session.vendor, session.sessionKey, conversationId],
      );
      await remembered();

      await new VoiceSessionEraser(admin.kysely).erase({ kind: "conversations", workspaceId, conversationIds: [conversationId] });

      expect(await memoryRow()).toBeUndefined();
    });

    it("goes with a call an erased visitor started", async () => {
      const visitorKey = `visitor_${randomUUID()}`;
      await admin.query(
        "INSERT INTO voice_sessions (workspace_id, agent_id, vendor, session_key, started_visitor_key) VALUES ($1, $2, $3, $4, $5)",
        [workspaceId, agentId, session.vendor, session.sessionKey, visitorKey],
      );
      await remembered();

      await new VoiceSessionEraser(admin.kysely).eraseVisitorKey({ workspaceId, visitorKey });

      expect(await memoryRow()).toBeUndefined();
    });
  });

  describe("voice turns on two instances", () => {
    const utterance = "When do you open?";
    const answer = "We open at nine.";

    const turnInput = (overrides: Partial<VoiceTurnInput> = {}): VoiceTurnInput => ({
      session,
      transport: "web",
      utterance,
      streamsSpeech: true,
      ...overrides,
    });

    /** A chat that answers every turn on the conversation, after `gate` when one is set. */
    const chatOn = (conversationId: string, gate?: Promise<void>) => {
      const requests: VoiceChatTurnRequest[] = [];
      return {
        requests,
        streamTurn: (request: VoiceChatTurnRequest): AsyncIterable<ChatStreamEvent> => {
          requests.push(request);
          return (async function* () {
            yield { type: "conversation", conversationId };
            await gate;
            yield { type: "chunk", text: answer };
            yield done(conversationId, randomUUID(), answer);
          })();
        },
      };
    };

    const turnService = (
      instance: TestInstance,
      chat: ReturnType<typeof chatOn>,
      agents?: { findVoiceProfile: () => Promise<unknown> },
      now?: () => number,
    ) =>
      new VoiceTurnService({
        ...(now ? { now } : {}),
        sessions: new VoiceSessionRepository(instance.database.kysely),
        chat,
        agents: (agents ?? { findVoiceProfile: async () => ({ voice: defaultAgentVoiceSettings(), defaultLocale: null }) }) as never,
        routines: { isRoutineActive: async () => false },
        ownership: { isHumanOwned: async () => false },
        operatorReplies: {
          claims: {
            claimPendingOperatorReplies: async () => [],
            markOperatorRepliesSpoken: async () => [],
            skipOperatorReplies: async () => [],
            releaseOperatorReplies: async () => [],
          },
          newClaimTurnId: randomUUID,
        },
        sharing: instance.sharing,
        logger: instance.logger,
      });

    it("answers an identical re-request on another instance with the reply the first instance stored, and no new turn", async () => {
      const conversationId = await insertConversation();
      await new VoiceSessionRepository(admin.kysely).bind(session, conversationId);
      let release!: () => void;
      const chatA = chatOn(conversationId, new Promise<void>((resolve) => { release = resolve; }));
      const chatB = chatOn(conversationId);
      const hangUp = new AbortController();

      const first = collect(turnService(a, chatA).runTurn(turnInput(), new AbortController().signal, hangUp.signal));
      await vi.waitFor(() => expect(chatA.requests).toHaveLength(1));
      hangUp.abort();
      release();
      await first;
      await vi.waitFor(async () => expect((await memoryRow())?.last_exchange_sequence).toBe("1"));

      const replayed = await collect(turnService(b, chatB).runTurn(turnInput({ utterance: ` ${utterance}` }), new AbortController().signal));

      expect(replayed).toEqual([
        { type: "conversation", conversationId },
        { type: "speech", text: answer, last: true },
        { type: "outcome", outcome: { kind: "continue" } },
      ]);
      expect(chatB.requests).toHaveLength(0);
      expect(b.logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ result: "replayed", replayedFrom: "shared_memory" }),
        "Voice turn finished",
      );
    });

    it("runs one chat turn for a burst split across instances: the older request still setting up ends unanswered", async () => {
      const conversationId = await insertConversation();
      await new VoiceSessionRepository(admin.kysely).bind(session, conversationId);
      let releaseProfile!: () => void;
      const profileRead = new Promise<void>((resolve) => { releaseProfile = resolve; });
      const slowProfile = {
        findVoiceProfile: vi.fn(async () => {
          await profileRead;
          return { voice: defaultAgentVoiceSettings(), defaultLocale: null };
        }),
      };
      const chatA = chatOn(conversationId);
      const chatB = chatOn(conversationId);

      const older = collect(turnService(a, chatA, slowProfile).runTurn(turnInput({ utterance: "When do you" }), new AbortController().signal));
      await vi.waitFor(() => expect(slowProfile.findVoiceProfile).toHaveBeenCalled());
      const newer = await collect(turnService(b, chatB).runTurn(turnInput(), new AbortController().signal));
      await vi.waitFor(() => expect(a.notices.superseded).toBe(1));
      releaseProfile();

      expect(await older).toEqual([{ type: "outcome", outcome: { kind: "continue" } }]);
      expect(newer.filter((event) => event.type === "speech")).toEqual([{ type: "speech", text: answer, last: true }]);
      expect(chatA.requests).toHaveLength(0);
      expect(chatB.requests.map((request) => request.message)).toEqual([utterance]);
      expect(a.logger.info).toHaveBeenCalledWith(
        expect.objectContaining({ result: "superseded", supersededAt: "before_speech", supersededBy: "another_instance" }),
        "Voice turn finished",
      );
    });

    it("answers the caller's next request on an instance whose clock runs behind, once another instance answered the one before", async () => {
      const conversationId = await insertConversation();
      await new VoiceSessionRepository(admin.kysely).bind(session, conversationId);
      await b.close();
      const clockAhead = () => Date.now() + 2_000;
      b = startInstance("b", { now: clockAhead });
      const chatA = chatOn(conversationId);
      const chatB = chatOn(conversationId);

      const first = await collect(turnService(b, chatB, undefined, clockAhead).runTurn(turnInput(), new AbortController().signal));
      await b.sharing.idle();
      expect((await memoryRow())?.requests).toEqual({});
      const next = await collect(turnService(a, chatA).runTurn(turnInput({ utterance: "And on Sundays?" }), new AbortController().signal));

      expect(first.filter((event) => event.type === "speech")).toEqual([{ type: "speech", text: answer, last: true }]);
      expect(next.filter((event) => event.type === "speech")).toEqual([{ type: "speech", text: answer, last: true }]);
      expect(chatA.requests.map((request) => request.message)).toEqual(["And on Sundays?"]);
      expect(a.logger.info).toHaveBeenCalledWith(expect.objectContaining({ result: "completed" }), "Voice turn finished");
      expect(a.logger.warn).not.toHaveBeenCalled();
    });
  });
});
