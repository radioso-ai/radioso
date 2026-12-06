import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  utteranceDigest,
  VoiceSessionMemory,
  type VoiceExchange,
} from "../../src/modules/voiceChannel/services/voiceSessionMemory.js";
import {
  CrossInstanceVoiceSessionSharing,
  type StoredVoiceArrival,
  type VoiceSessionMemoryStore,
  type VoiceSessionNotices,
} from "../../src/modules/voiceChannel/services/voiceSessionSharing.js";

const session = { workspaceId: "11111111-1111-4111-8111-111111111111", agentId: "22222222-2222-4222-8222-222222222222", vendor: "elevenlabs", sessionKey: "conv_abc" };
const sessionKey = "conv_abc";
const windows = { replayWindowMs: 30_000, bridgeAfterMs: 2_500 };
const conversationId = "55555555-5555-4555-8555-555555555555";

const exchange = (overrides: Partial<VoiceExchange> = {}): VoiceExchange => ({
  utteranceDigest: utteranceDigest("When do you open?"),
  conversationId,
  reply: { messageId: "66666666-6666-4666-8666-666666666666", text: "We open at nine." },
  spoken: { operatorReplies: [], bridge: null, answer: ["We open at nine."] },
  cutOffAt: null,
  ...overrides,
});

const arrival = (overrides: Partial<StoredVoiceArrival> = {}): StoredVoiceArrival => ({
  overtaken: false,
  sessionId: "77777777-7777-4777-8777-777777777777",
  sequence: "1",
  inFlightElsewhere: false,
  lastBridge: null,
  lastExchange: null,
  skewedAheadMs: null,
  ...overrides,
});

/** A store that answers every call as told, and records them. */
const stubStore = (overrides: Partial<VoiceSessionMemoryStore> = {}): VoiceSessionMemoryStore & { [K in keyof VoiceSessionMemoryStore]: ReturnType<typeof vi.fn> } => ({
  arrive: vi.fn(async () => arrival()),
  bridgeSpoken: vi.fn(async () => undefined),
  settle: vi.fn(async () => undefined),
  markUnheard: vi.fn(async () => undefined),
  claimNote: vi.fn(async () => "claimed" as const),
  releaseNote: vi.fn(async () => undefined),
  supersededAmong: vi.fn(async () => []),
  ...overrides,
}) as never;

/** Notices the test sends by hand. */
type NoticeHandlers = Parameters<VoiceSessionNotices["subscribe"]>[0];

const stubNotices = () => {
  let handlers: NoticeHandlers | null = null;
  const notices: VoiceSessionNotices & { readonly send: NoticeHandlers | null } = {
    subscribe: (subscribed) => {
      handlers = subscribed;
      queueMicrotask(() => subscribed.listening());
      return () => {
        handlers = null;
      };
    },
    get send() {
      return handlers;
    },
  };
  return notices;
};

const fakeLogger = () => ({ info: vi.fn(), warn: vi.fn() });
const fakeMetrics = () => ({ observeHistogram: vi.fn(), incrementCounter: vi.fn() });

const memoryOver = (store: VoiceSessionMemoryStore, options: { now?: () => number } = {}) => {
  const logger = fakeLogger();
  const metrics = fakeMetrics();
  const notices = stubNotices();
  const sharing = new CrossInstanceVoiceSessionSharing({ store, notices, logger, metrics, instanceId: "instance-a", now: options.now ?? (() => 1_000) });
  return { memory: new VoiceSessionMemory(windows, sharing), sharing, logger, metrics, notices };
};

describe("VoiceSessionMemory shared through a store", () => {
  it("supersedes this instance's previous request the moment a newer one arrives, before the store answers", () => {
    const { memory } = memoryOver(stubStore({ arrive: vi.fn(() => new Promise<never>(() => undefined)) }));

    const first = memory.arrive(sessionKey, 1_000, session);
    const second = memory.arrive(sessionKey, 1_200, session);

    expect(first.supersededAt).toBe(1_200);
    expect(first.lost.signal.aborted).toBe(true);
    expect(second.supersededAt).toBeNull();
  });

  it("hands this process's arrivals of one session to the store in arrival order", async () => {
    const answers: Array<(value: StoredVoiceArrival) => void> = [];
    const store = stubStore({ arrive: vi.fn(() => new Promise<StoredVoiceArrival>((resolve) => answers.push(resolve))) });
    const { memory } = memoryOver(store);

    memory.arrive(sessionKey, 1_000, session);
    memory.arrive(sessionKey, 1_100, session);
    await vi.waitFor(() => expect(store.arrive).toHaveBeenCalledTimes(1));
    answers[0]?.(arrival({ sequence: "1" }));

    await vi.waitFor(() => expect(store.arrive).toHaveBeenCalledTimes(2));
    expect(store.arrive.mock.calls.map(([call]) => (call as { now: number }).now)).toEqual([1_000, 1_100]);
  });

  it("replays an exchange another instance stored once the arrival brings it", async () => {
    const stored = exchange({ cutOffAt: 900 });
    const store = stubStore({
      arrive: vi.fn(async () => arrival({ sequence: "4", lastExchange: { sequence: "3", exchange: stored, note: "none" } })),
    });
    const { memory } = memoryOver(store);

    const claim = memory.arrive(sessionKey, 1_000, session);
    await memory.shared(claim);

    expect(memory.replayFor(sessionKey, claim, " When do you open? ", 1_000)).toMatchObject({ conversationId, reply: stored.reply });
    expect(memory.logFieldsOf(claim, "replayed")).toEqual({ replayedFrom: "shared_memory" });
  });

  it("replays nothing while a request of the session is in flight on another instance", async () => {
    const store = stubStore({
      arrive: vi.fn(async () => arrival({
        sequence: "4",
        inFlightElsewhere: true,
        lastExchange: { sequence: "3", exchange: exchange({ cutOffAt: 900 }), note: "none" },
      })),
    });
    const { memory } = memoryOver(store);

    const claim = memory.arrive(sessionKey, 1_000, session);
    await memory.shared(claim);

    expect(memory.replayFor(sessionKey, claim, "When do you open?", 1_000)).toBeNull();
  });

  it("speaks no bridge while another instance's request that lost its caller bridged within the bridge delay", async () => {
    const store = stubStore({
      arrive: vi.fn(async () => arrival({ sequence: "2", lastBridge: { atMs: 800, cutOff: null } })),
    });
    const { memory } = memoryOver(store);

    const claim = memory.arrive(sessionKey, 1_000, session);
    await memory.shared(claim);

    expect(memory.mayBridge(sessionKey, claim, 1_050)).toBe(false);
    expect(memory.mayBridge(sessionKey, claim, 800 + windows.bridgeAfterMs)).toBe(true);
  });

  it("marks a request superseded when another instance's newer request overtakes it, and says so on its log", async () => {
    const { memory, notices } = memoryOver(stubStore({ arrive: vi.fn(async () => arrival({ sequence: "7" })) }));

    const claim = memory.arrive(sessionKey, 1_000, session);
    await memory.shared(claim);
    notices.send?.superseded({ sessionId: arrival().sessionId, sequence: "7" });

    expect(claim.supersededAt).toBe(1_000);
    expect(claim.lost.signal.aborted).toBe(true);
    expect(memory.mayBridge(sessionKey, claim, 1_000)).toBe(false);
    expect(memory.logFieldsOf(claim, "superseded")).toEqual({ supersededBy: "another_instance" });
  });

  it("applies a supersession heard before the request's own arrival came back", async () => {
    let answer!: (value: StoredVoiceArrival) => void;
    const store = stubStore({ arrive: vi.fn(() => new Promise<StoredVoiceArrival>((resolve) => { answer = resolve; })) });
    const { memory, notices } = memoryOver(store);

    const claim = memory.arrive(sessionKey, 1_000, session);
    await vi.waitFor(() => expect(store.arrive).toHaveBeenCalled());
    notices.send?.superseded({ sessionId: arrival().sessionId, sequence: "9" });
    answer(arrival({ sequence: "9" }));
    await memory.shared(claim);

    expect(claim.supersededAt).not.toBeNull();
  });

  it("reads back the supersessions it may have missed while its notice connection was down", async () => {
    const store = stubStore({
      arrive: vi.fn(async () => arrival({ sequence: "5" })),
      supersededAmong: vi.fn(async (requests: Array<{ sessionId: string; sequence: string }>) => requests),
    });
    const { memory, notices } = memoryOver(store);

    const claim = memory.arrive(sessionKey, 1_000, session);
    await memory.shared(claim);
    const handlers = notices.send!;
    handlers.interrupted();
    handlers.listening();

    await vi.waitFor(() => expect(claim.supersededAt).not.toBeNull());
    expect(store.supersededAmong).toHaveBeenCalledWith([{ sessionId: arrival().sessionId, sequence: "5" }]);
  });

  it("ends a request whose arrival reached the store after another instance's later request, and writes nothing for it", async () => {
    const store = stubStore({ arrive: vi.fn(async () => ({ overtaken: true as const })) });
    const { memory, sharing } = memoryOver(store);

    const claim = memory.arrive(sessionKey, 1_000, session);
    await memory.shared(claim);

    expect(claim.supersededAt).toBe(1_000);
    expect(memory.logFieldsOf(claim, "superseded")).toEqual({ supersededBy: "another_instance" });
    memory.bridgeSpoken(sessionKey, claim, 1_100);
    memory.settle(sessionKey, claim, 1_200, exchange());
    await sharing.idle();
    expect(store.bridgeSpoken).not.toHaveBeenCalled();
    expect(store.settle).not.toHaveBeenCalled();
  });

  it("runs a request another instance's running request was stamped too far after to refuse, and warns and counts the clock skew", async () => {
    const store = stubStore({ arrive: vi.fn(async () => arrival({ skewedAheadMs: 5_000 })) });
    const { memory, sharing, logger, metrics } = memoryOver(store);

    const claim = memory.arrive(sessionKey, 1_000, session);
    await memory.shared(claim);
    memory.settle(sessionKey, claim, 1_200, exchange());
    await sharing.idle();

    expect(claim.supersededAt).toBeNull();
    expect(store.settle).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { event: "voice.session_memory_clock_skew", agentId: session.agentId, vendor: "elevenlabs", aheadMs: 5_000, windowMs: 3_000 },
      "Voice session memory found another instance's running request stamped further ahead than a late arrival can be; their clocks disagree, so this request overtakes it",
    );
    expect(metrics.incrementCounter).toHaveBeenCalledWith("voice_session_memory_clock_skew_total", expect.any(Object));
  });

  it("still settles a request whose view could not be taken in, and stops listening once nothing is in flight", async () => {
    const store = stubStore();
    const notices = stubNotices();
    const logger = fakeLogger();
    const sharing = new CrossInstanceVoiceSessionSharing({ store, notices, logger, instanceId: "instance-a", now: () => 1_000 });

    const request = sharing.arrive(
      { session, now: 1_000, forgetAfterMs: 30_000 },
      { arrived: () => { throw new TypeError("unexpected view"); }, superseded: () => undefined },
    );
    await request.ready;
    request.settle({ now: 1_200, cutOff: false, exchange: null });
    await sharing.idle();

    expect(request.unshared).toBe(true);
    expect(store.settle).toHaveBeenCalledWith(expect.objectContaining({ request: { sessionId: arrival().sessionId, sequence: "1" } }));
    expect(notices.send).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ operation: "arrive", errorClass: "TypeError" }), expect.any(String));
  });

  it("lets a supersession heard before the arrival came back lapse after a second, and reads an arrival that slow back from the store", async () => {
    let clock = 1_000;
    let answer!: (value: StoredVoiceArrival) => void;
    let readBack!: (value: Array<{ sessionId: string; sequence: string }>) => void;
    const store = stubStore({
      arrive: vi.fn(() => new Promise<StoredVoiceArrival>((resolve) => { answer = resolve; })),
      supersededAmong: vi.fn(() => new Promise<Array<{ sessionId: string; sequence: string }>>((resolve) => { readBack = resolve; })),
    });
    const { memory, notices } = memoryOver(store, { now: () => clock });

    const claim = memory.arrive(sessionKey, 1_000, session);
    await vi.waitFor(() => expect(store.arrive).toHaveBeenCalled());
    notices.send?.superseded({ sessionId: arrival().sessionId, sequence: "9" });
    clock += 1_500;
    answer(arrival({ sequence: "9" }));
    await memory.shared(claim);

    expect(claim.supersededAt).toBeNull();
    await vi.waitFor(() => expect(store.supersededAmong).toHaveBeenCalledWith([{ sessionId: arrival().sessionId, sequence: "9" }]));
    readBack([{ sessionId: arrival().sessionId, sequence: "9" }]);
    await vi.waitFor(() => expect(claim.supersededAt).toBe(2_500));
  });

  describe("when the store cannot be reached", () => {
    it("runs the turn on this instance's memory, warns with the failure's class only, and counts it", async () => {
      const store = stubStore({ arrive: vi.fn(async () => { throw new Error("connect ECONNREFUSED 10.0.0.1:5432"); }) });
      const { memory, logger, metrics } = memoryOver(store);

      const first = memory.arrive(sessionKey, 1_000, session);
      await expect(memory.shared(first)).resolves.toBeUndefined();
      first.hungUpAt = 1_500;
      memory.settle(sessionKey, first, 2_000, exchange({ cutOffAt: 1_500 }));
      const second = memory.arrive(sessionKey, 2_100, session);
      await memory.shared(second);

      // This instance still replays what it stored itself.
      expect(memory.replayFor(sessionKey, second, "When do you open?", 2_100)).toMatchObject({ conversationId });
      expect(memory.logFieldsOf(second, "replayed")).toEqual({ sessionMemory: "unshared" });
      expect(logger.warn).toHaveBeenCalledWith(
        { event: "voice.session_memory_unshared", operation: "arrive", agentId: session.agentId, vendor: "elevenlabs", errorClass: "Error" },
        "Voice session memory could not be shared; this instance's own memory stands",
      );
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("ECONNREFUSED");
      // The settle of a request the store never registered writes nothing.
      expect(store.settle).not.toHaveBeenCalled();
      expect(metrics.incrementCounter).toHaveBeenCalledWith("voice_session_memory_unshared_total", expect.objectContaining({ labels: { operation: "arrive" } }));
    });

    describe("on a clock", () => {
      beforeEach(() => {
        vi.useFakeTimers();
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it("waits no longer than the bound for an arrival, then merges the late answer for the session's next requests", async () => {
        let answer!: (value: StoredVoiceArrival) => void;
        const store = stubStore({ arrive: vi.fn(() => new Promise<StoredVoiceArrival>((resolve) => { answer = resolve; })) });
        const { memory, logger } = memoryOver(store);

        const claim = memory.arrive(sessionKey, 1_000, session);
        let ready = false;
        void memory.shared(claim).then(() => { ready = true; });
        await vi.advanceTimersByTimeAsync(249);
        expect(ready).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(ready).toBe(true);
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ event: "voice.session_memory_unshared", operation: "arrive", reason: "timeout" }),
          "Voice session memory could not be shared; this instance's own memory stands",
        );
        expect(memory.logFieldsOf(claim, "completed")).toEqual({ sessionMemory: "unshared" });

        answer(arrival({ sequence: "2", lastExchange: { sequence: "1", exchange: exchange({ cutOffAt: 900 }), note: "none" } }));
        await vi.advanceTimersByTimeAsync(0);
        memory.settle(sessionKey, claim, 1_400, undefined);
        const next = memory.arrive(sessionKey, 1_500, session);
        expect(memory.replayFor(sessionKey, next, "When do you open?", 1_500)).toMatchObject({ conversationId });
      });

      it("stops asking the store for five seconds after three arrivals in a row did not come back in time, then asks again", async () => {
        let clock = 1_000;
        const store = stubStore({ arrive: vi.fn(() => new Promise<never>(() => undefined)) });
        const { memory, logger, metrics } = memoryOver(store, { now: () => clock });
        const sessionNamed = (key: string) => ({ ...session, sessionKey: key });

        for (const key of ["conv_1", "conv_2", "conv_3"]) {
          const claim = memory.arrive(key, clock, sessionNamed(key));
          const ready = memory.shared(claim);
          await vi.advanceTimersByTimeAsync(250);
          await ready;
        }
        expect(store.arrive).toHaveBeenCalledTimes(3);

        const paused = memory.arrive("conv_4", clock, sessionNamed("conv_4"));
        await memory.shared(paused);
        expect(store.arrive).toHaveBeenCalledTimes(3);
        expect(memory.logFieldsOf(paused, "completed")).toEqual({ sessionMemory: "unshared" });
        expect(logger.warn).toHaveBeenCalledWith(
          { event: "voice.session_memory_paused", pauseMs: 5_000 },
          "Voice session memory paused after arrivals the store did not answer in time; turns run on this instance's memory",
        );
        expect(metrics.incrementCounter).toHaveBeenCalledWith("voice_session_memory_paused_total", expect.any(Object));
        expect(logger.warn.mock.calls.filter(([fields]) => (fields as { event: string }).event === "voice.session_memory_paused")).toHaveLength(1);

        clock += 5_000;
        store.arrive.mockResolvedValue(arrival());
        const trial = memory.arrive("conv_5", clock, sessionNamed("conv_5"));
        await memory.shared(trial);
        expect(store.arrive).toHaveBeenCalledTimes(4);
        expect(memory.logFieldsOf(trial, "completed")).toEqual({});
      });
    });

    it("logs a settle the store refused, and the turn is not affected", async () => {
      const store = stubStore({ settle: vi.fn(async () => { throw new Error("terminating connection"); }) });
      const { memory, logger } = memoryOver(store);

      const claim = memory.arrive(sessionKey, 1_000, session);
      await memory.shared(claim);
      memory.settle(sessionKey, claim, 1_200, exchange());

      await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: "voice.session_memory_unshared", operation: "settle", errorClass: "Error" }),
        "Voice session memory could not be shared; this instance's own memory stands",
      ));
    });
  });

  describe("the interruption note of a stored reply", () => {
    const heardUntil = "We open at nine. See";
    const spokenTwice = exchange({ reply: { messageId: "66666666-6666-4666-8666-666666666666", text: "We open at nine. See you then!" }, spoken: { operatorReplies: [], bridge: null, answer: ["We open at nine. ", "See you then!"] } });

    it("is held across instances before it is written, and released as recorded", async () => {
      const store = stubStore();
      const { memory } = memoryOver(store);

      const claim = memory.arrive(sessionKey, 1_000, session);
      await memory.shared(claim);
      memory.settle(sessionKey, claim, 1_200, spokenTwice);
      const reservation = memory.reserveInterruption(sessionKey, heardUntil);

      await expect(reservation?.confirmed).resolves.toBe(true);
      expect(store.claimNote).toHaveBeenCalledWith(expect.objectContaining({ request: { sessionId: arrival().sessionId, sequence: "1" } }));
      reservation?.recorded();
      await vi.waitFor(() => expect(store.releaseNote).toHaveBeenCalledWith(expect.objectContaining({ recorded: true })));
      expect(memory.reserveInterruption(sessionKey, heardUntil)).toBeNull();
    });

    it("is not written when another instance holds or recorded it", async () => {
      const store = stubStore({ claimNote: vi.fn(async () => "taken" as const) });
      const { memory } = memoryOver(store);

      const claim = memory.arrive(sessionKey, 1_000, session);
      await memory.shared(claim);
      memory.settle(sessionKey, claim, 1_200, spokenTwice);

      await expect(memory.reserveInterruption(sessionKey, heardUntil)?.confirmed).resolves.toBe(false);
    });

    it("is written on this instance when the store keeps a newer exchange than the reply's", async () => {
      const store = stubStore({ claimNote: vi.fn(async () => "not_stored" as const) });
      const { memory, sharing } = memoryOver(store);

      const claim = memory.arrive(sessionKey, 1_000, session);
      await memory.shared(claim);
      memory.settle(sessionKey, claim, 1_200, spokenTwice);
      const reservation = memory.reserveInterruption(sessionKey, heardUntil);

      await expect(reservation?.confirmed).resolves.toBe(true);
      reservation?.recorded();
      await sharing.idle();
      expect(store.releaseNote).not.toHaveBeenCalled();
    });

    it("is written on this instance when the store cannot hold it", async () => {
      const store = stubStore({ claimNote: vi.fn(async () => { throw new Error("timeout"); }) });
      const { memory, logger } = memoryOver(store);

      const claim = memory.arrive(sessionKey, 1_000, session);
      await memory.shared(claim);
      memory.settle(sessionKey, claim, 1_200, spokenTwice);

      await expect(memory.reserveInterruption(sessionKey, heardUntil)?.confirmed).resolves.toBe(true);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ operation: "note_claim" }), expect.any(String));
    });
  });
});

describe("VoiceSessionMemory on one instance", () => {
  it("confirms an interruption note at once, with nothing to share", async () => {
    const memory = new VoiceSessionMemory(windows);
    const claim = memory.arrive(sessionKey, 1_000, session);
    memory.settle(sessionKey, claim, 1_200, exchange({ spoken: { operatorReplies: [], bridge: null, answer: ["We open at nine. ", "See you!"] } }));

    await expect(memory.reserveInterruption(sessionKey, "We open at nine. See")?.confirmed).resolves.toBe(true);
    await expect(memory.shared(claim)).resolves.toBeUndefined();
    expect(memory.logFieldsOf(claim, "completed")).toEqual({});
  });
});
