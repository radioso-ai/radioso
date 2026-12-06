import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import { errorClassOf } from "../../../shared/observability/errorClass.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { VoiceSessionRef } from "../domain.js";
import type {
  SharedVoiceArrival,
  SharedVoiceExchange,
  SharedVoiceRequest,
  VoiceExchange,
  VoiceSessionSharing,
} from "./voiceSessionMemory.js";
import {
  recordVoiceSessionMemoryArrival,
  recordVoiceSessionMemoryClockSkew,
  recordVoiceSessionMemoryPaused,
  recordVoiceSessionMemoryUnshared,
  type VoiceSessionMemoryOperation,
  type VoiceTurnMetricsSink,
} from "./voiceTurnMetrics.js";

/** One request in the shared store: its session's row and its arrival number in that session. */
export interface StoredVoiceRequest {
  sessionId: string;
  sequence: string;
}

/** What the store held for the session when a request arrived, and the request's place in it. */
export interface StoredVoiceArrival extends StoredVoiceRequest {
  overtaken: false;
  /** A request of the session that another instance runs is in flight. */
  inFlightElsewhere: boolean;
  /** The session's last bridge line, when another instance spoke it; `cutOff` is null while its request is in flight. */
  lastBridge: { atMs: number; cutOff: boolean | null } | null;
  lastExchange: { sequence: string; exchange: VoiceExchange; note: "none" | "pending" | "recorded" } | null;
  /**
   * How far after this request the request it overtook was stamped, when that is another instance's,
   * still running, and stamped further ahead than `lateArrivalWindowMs`: the instances' clocks
   * disagree, so the store did not refuse this request on that stamp. Null otherwise.
   */
  skewedAheadMs: number | null;
}

/**
 * An arrival the store refused: the session's newest request is another instance's, still running,
 * and arrived after this one by the instances' clocks, within `lateArrivalWindowMs`. That request
 * stays the newest and answers; the store keeps nothing of this one and tells no one.
 */
export interface OvertakenVoiceArrival {
  overtaken: true;
}

/**
 * What claiming a stored exchange's interruption note found: this instance holds it now
 * (`claimed`), another instance holds or recorded it (`taken`), or the session's row keeps another
 * exchange, or none (`not_stored`).
 */
export type VoiceNoteClaim = "claimed" | "taken" | "not_stored";

/** How long a session's shared memory lasts, as the store applies it. */
export interface VoiceSessionRetention {
  /** A session idle this long with nothing in flight forgets its exchange and its bridge. */
  forgetAfterMs: number;
  /** A request still unsettled this long after it arrived counts as gone: its instance stopped. */
  requestLifetimeMs: number;
  /** A claim on an interruption note older than this lapses: its holder stopped. */
  noteClaimLifetimeMs: number;
}

/**
 * Where the instances serving a session see each other's requests; one statement, one round trip,
 * per call. Every write locks the session's row, so one session's writes are ordered there, and
 * times are the calling instance's epoch milliseconds.
 */
export interface VoiceSessionMemoryStore {
  /**
   * Registers a request with the session's next arrival number, forgets an idle session's exchange
   * first, and tells the instance running the request this one overtook, when it is another one.
   * Refuses a request that arrived, by `now`, before the session's newest request while that one is
   * another instance's and still running, unless it was stamped more than `lateArrivalWindowMs`
   * after `now`: a statement that reached the database late never overtakes a newer request, and a
   * refused request always leaves a running one to answer.
   */
  arrive(input: {
    session: VoiceSessionRef;
    instanceId: string;
    now: number;
    retention: VoiceSessionRetention;
    lateArrivalWindowMs: number;
  }): Promise<StoredVoiceArrival | OvertakenVoiceArrival>;
  /** Records the request's bridge line, unless a newer request's is recorded. */
  bridgeSpoken(input: { request: StoredVoiceRequest; instanceId: string; at: number }): Promise<void>;
  /**
   * Ends a request: records its exchange unless a newer one is recorded, and whether it lost its
   * caller when it spoke the session's last bridge line. Also deletes forgotten sessions.
   */
  settle(input: {
    request: StoredVoiceRequest;
    now: number;
    cutOff: boolean;
    exchange: VoiceExchange | null;
    retention: VoiceSessionRetention;
  }): Promise<void>;
  /** Marks the request's exchange cut off at `at`, while it is still the session's newest and not cut off. */
  markUnheard(input: { request: StoredVoiceRequest; at: number }): Promise<void>;
  /**
   * Holds the interruption note of the exchange `request` stored; `taken` while another claim
   * younger than `claimLifetimeMs` holds it, or once it is recorded.
   */
  claimNote(input: { request: StoredVoiceRequest; claim: string; now: number; claimLifetimeMs: number }): Promise<VoiceNoteClaim>;
  /** Marks `claim`'s note recorded, or hands it back so a later report writes it. */
  releaseNote(input: { request: StoredVoiceRequest; claim: string; recorded: boolean }): Promise<void>;
  /** The ones among these requests a newer request of their session has overtaken. */
  supersededAmong(requests: StoredVoiceRequest[]): Promise<StoredVoiceRequest[]>;
}

/** Wakes the instance running an overtaken request; the store stays the truth. */
export interface VoiceSessionNotices {
  subscribe(handlers: {
    /** A newer request of `request`'s session, on another instance, overtook it. */
    superseded(request: StoredVoiceRequest): void;
    /** Notices are heard from now on; any sent before may have been missed. */
    listening(): void;
    /** Notices stopped arriving until the next `listening`. */
    interrupted(): void;
  }): () => void;
}

/**
 * How long a turn waits for the other instances' view before it goes on with this instance's own:
 * far above a healthy round trip (about 1 ms), well inside the 400 ms a composed reply gets before
 * its bridge line, so a slow store never holds speech back for long.
 */
const ARRIVAL_WAIT_MS = 250;
/** Far past the turn limit and the post-disconnect ceiling (two minutes): no live turn runs this long. */
export const VOICE_REQUEST_LIFETIME_MS = 5 * 60_000;
/**
 * How far after a request another instance's running request may be stamped and still be taken as
 * the newer one: far past a healthy arrival and the 250 ms wait, so a statement held up in a busy
 * pool is still refused. A stamp further ahead says the instances' clocks disagree, and is not
 * trusted to keep a request from running.
 */
const LATE_ARRIVAL_WINDOW_MS = 3_000;
/** A note is written within five seconds or reported as not recorded; a claim this old was abandoned. */
const NOTE_CLAIM_LIFETIME_MS = 60_000;
/**
 * How long a supersession heard before its request's arrival came back still applies to it. An
 * arrival that took longer reads its supersession back from the store instead.
 */
const HELD_NOTICE_MS = 1_000;
/**
 * After this many arrivals in a row that the store failed or did not answer within the wait, the
 * instance stops asking it for `PAUSE_MS`, so a database already struggling is not handed a statement
 * per voice request whose answer would come too late to matter.
 */
const PAUSE_AFTER_UNANSWERED_ARRIVALS = 3;
const PAUSE_MS = 5_000;

/** The note is this instance's to write, with nothing in the store to release. */
const UNHELD_NOTE = { release: (): void => undefined };

/** A request run on this instance's memory while the store is paused: nothing to wait for or write. */
const UNSHARED_REQUEST: SharedVoiceRequest = {
  ready: Promise.resolve(),
  unshared: true,
  bridgeSpoken: () => undefined,
  settle: () => null,
  markUnheard: () => undefined,
};

const requestKeyOf = (request: StoredVoiceRequest): string => `${request.sessionId}:${request.sequence}`;

const sessionKeyOf = (session: VoiceSessionRef): string =>
  JSON.stringify([session.workspaceId, session.agentId, session.vendor, session.sessionKey]);

/** Why a call was not shared: the store's failure, by class only, or its slowness. */
type UnsharedReason = { errorClass: string } | { reason: "timeout" };

interface UnsettledRequest {
  request: StoredVoiceRequest;
  superseded(at: number): void;
}

/**
 * Shares each voice session's memory with the other instances that serve it, through a store and
 * its notices. A request's arrival is the one round trip a turn waits for, bounded; everything else
 * (bridges, settles, notes) is written off the turn's path, in order per request. When the store
 * fails or answers too late, the call is logged and counted and this instance's own memory stands:
 * a turn is never failed for its session's bookkeeping.
 */
export class CrossInstanceVoiceSessionSharing implements VoiceSessionSharing {
  private readonly instanceId: string;
  private readonly now: () => number;
  /** This process's requests not yet settled, by store key, which notices and catch-ups address. */
  private readonly unsettled = new Map<string, UnsettledRequest>();
  /** Per session, this process's latest arrival, so the store numbers its arrivals here in call order. */
  private readonly arrivals = new Map<string, Promise<unknown>>();
  /** Supersessions heard while an arrival here had no number yet, by store key, with when each came. */
  private readonly heldNotices = new Map<string, number>();
  private registering = 0;
  /** Arrivals in a row the store failed or did not answer in time. */
  private unansweredArrivals = 0;
  /** Until when arrivals skip the store, after too many it did not answer in time. */
  private pausedUntil = 0;
  /** Every store call in flight, for `idle`. */
  private readonly pending = new Set<Promise<unknown>>();
  private unsubscribe: (() => void) | null = null;
  private listening = false;
  /** Advances whenever notices may have been missed. */
  private noticeEpoch = 0;

  constructor(private readonly deps: {
    store: VoiceSessionMemoryStore;
    notices: VoiceSessionNotices;
    logger: Pick<AppLogger, "warn">;
    metrics?: VoiceTurnMetricsSink | null;
    /** Names this process's requests in the store; one per process. */
    instanceId?: string;
    now?: () => number;
  }) {
    this.instanceId = deps.instanceId ?? randomUUID();
    this.now = deps.now ?? Date.now;
  }

  arrive(
    input: { session: VoiceSessionRef; now: number; forgetAfterMs: number },
    events: { arrived(view: SharedVoiceArrival): void; superseded(at: number): void },
  ): SharedVoiceRequest {
    if (this.now() < this.pausedUntil) {
      recordVoiceSessionMemoryUnshared(this.deps.metrics, "arrive");
      return UNSHARED_REQUEST;
    }
    this.subscribe();
    const { session } = input;
    const retention: VoiceSessionRetention = {
      forgetAfterMs: input.forgetAfterMs,
      requestLifetimeMs: VOICE_REQUEST_LIFETIME_MS,
      noteClaimLifetimeMs: NOTE_CLAIM_LIFETIME_MS,
    };
    const sessionKey = sessionKeyOf(session);
    let settled = false;
    let unshared = false;
    let judged = false;
    const judge = (answeredInTime: boolean): void => {
      if (!judged) {
        judged = true;
        this.judgeArrival(answeredInTime);
      }
    };
    // A view this instance cannot take in leaves the turn on its own memory, but the request stays
    // registered, so it still settles and leaves the store.
    const arrived = (view: SharedVoiceArrival): void => {
      try {
        events.arrived(view);
      } catch (error) {
        unshared = true;
        this.warn("arrive", session, { errorClass: errorClassOf(error) });
      }
    };
    this.registering += 1;
    const stored = this.track(this.register(sessionKey, input, retention, { arrived, superseded: (at: number) => events.superseded(at) }, () => settled).then(
      (request) => request,
      (error: unknown) => {
        unshared = true;
        judge(false);
        this.warn("arrive", session, { errorClass: errorClassOf(error) });
        return null;
      },
    ).finally(() => {
      this.registering -= 1;
      if (this.registering === 0) {
        this.heldNotices.clear();
      }
      this.releaseSubscriptionWhenIdle();
    }));
    this.arrivals.set(sessionKey, stored);
    void stored.then(() => {
      if (this.arrivals.get(sessionKey) === stored) {
        this.arrivals.delete(sessionKey);
      }
    });
    const ready = this.waitForArrival(stored).then((answeredInTime) => {
      judge(answeredInTime);
      if (!answeredInTime) {
        unshared = true;
        this.warn("arrive", session, { reason: "timeout" });
      }
    });

    // Writes of one request apply in the order they are made, each after its arrival; each resolves
    // to the request once it landed, or null when it did not.
    let writes: Promise<unknown> = stored;
    const write = (
      operation: VoiceSessionMemoryOperation,
      run: (request: StoredVoiceRequest) => Promise<void>,
    ): Promise<StoredVoiceRequest | null> => {
      const next = this.track(writes.then(async () => {
        const request = await stored;
        if (!request) {
          return null;
        }
        try {
          await run(request);
          return request;
        } catch (error) {
          this.warn(operation, session, { errorClass: errorClassOf(error) });
          return null;
        }
      }));
      writes = next;
      return next;
    };
    const { store } = this.deps;
    return {
      ready,
      get unshared() {
        return unshared;
      },
      bridgeSpoken: (at) => {
        void write("bridge", (request) => store.bridgeSpoken({ request, instanceId: this.instanceId, at }));
      },
      settle: ({ now, cutOff, exchange }) => {
        settled = true;
        void stored.then((request) => {
          if (request) {
            this.unsettled.delete(requestKeyOf(request));
            this.releaseSubscriptionWhenIdle();
          }
        });
        const landed = write("settle", (request) => store.settle({ request, now, cutOff, exchange, retention }));
        if (!exchange) {
          return null;
        }
        // The note is held in the store once the exchange is there; one the store never took, or
        // keeps a newer exchange in place of, is this instance's alone.
        return {
          claimNote: async () => {
            const request = await landed;
            return request ? this.claimNote(request) : UNHELD_NOTE;
          },
        };
      },
      markUnheard: (at) => {
        void write("unheard", (request) => store.markUnheard({ request, at }));
      },
    };
  }

  /** Resolves once every store call this process made has finished. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending]);
    }
  }

  /** Registers the request after this process's earlier arrivals of the session, and hands the view on. */
  private async register(
    sessionKey: string,
    input: { session: VoiceSessionRef; now: number },
    retention: VoiceSessionRetention,
    events: { arrived(view: SharedVoiceArrival): void; superseded(at: number): void },
    isSettled: () => boolean,
  ): Promise<StoredVoiceRequest | null> {
    await this.arrivals.get(sessionKey);
    const heardFromIssue = this.listening;
    const epochAtIssue = this.noticeEpoch;
    const issuedAt = this.now();
    const startedAt = performance.now();
    const arrival = await this.deps.store.arrive({
      session: input.session,
      instanceId: this.instanceId,
      now: input.now,
      retention,
      lateArrivalWindowMs: LATE_ARRIVAL_WINDOW_MS,
    });
    recordVoiceSessionMemoryArrival(this.deps.metrics, performance.now() - startedAt);
    if (arrival.overtaken) {
      // Another instance's running request of the session arrived after this one and answers.
      events.superseded(this.now());
      return null;
    }
    if (arrival.skewedAheadMs !== null) {
      this.warnClockSkew(input.session, arrival.skewedAheadMs);
    }
    const request = { sessionId: arrival.sessionId, sequence: arrival.sequence };
    const unsettled = { request, superseded: (at: number) => events.superseded(at) };
    if (!isSettled()) {
      this.unsettled.set(requestKeyOf(request), unsettled);
    }
    events.arrived(this.viewOf(arrival));
    const missedNotices = !heardFromIssue || epochAtIssue !== this.noticeEpoch || this.now() - issuedAt >= HELD_NOTICE_MS;
    if (this.heldNoticeFor(requestKeyOf(request))) {
      events.superseded(this.now());
    } else if (!isSettled() && missedNotices) {
      // A notice for it may have come while nothing listened, or lapsed while the arrival was slow.
      this.catchUp([unsettled]);
    }
    return request;
  }

  /** Counts the arrivals the store did not answer in time, and pauses asking it after too many in a row. */
  private judgeArrival(answeredInTime: boolean): void {
    if (answeredInTime) {
      this.unansweredArrivals = 0;
      return;
    }
    this.unansweredArrivals += 1;
    if (this.unansweredArrivals < PAUSE_AFTER_UNANSWERED_ARRIVALS || this.now() < this.pausedUntil) {
      return;
    }
    this.pausedUntil = this.now() + PAUSE_MS;
    // The first arrival after the pause is a trial: one more it does not answer in time pauses again.
    this.unansweredArrivals = PAUSE_AFTER_UNANSWERED_ARRIVALS - 1;
    recordVoiceSessionMemoryPaused(this.deps.metrics);
    this.deps.logger.warn(
      { event: "voice.session_memory_paused", pauseMs: PAUSE_MS },
      "Voice session memory paused after arrivals the store did not answer in time; turns run on this instance's memory",
    );
  }

  private warnClockSkew(session: VoiceSessionRef, aheadMs: number): void {
    recordVoiceSessionMemoryClockSkew(this.deps.metrics);
    this.deps.logger.warn(
      { event: "voice.session_memory_clock_skew", agentId: session.agentId, vendor: session.vendor, aheadMs, windowMs: LATE_ARRIVAL_WINDOW_MS },
      "Voice session memory found another instance's running request stamped further ahead than a late arrival can be; their clocks disagree, so this request overtakes it",
    );
  }

  private viewOf(arrival: StoredVoiceArrival): SharedVoiceArrival {
    const { lastBridge, lastExchange } = arrival;
    const exchangeRequest = lastExchange ? { sessionId: arrival.sessionId, sequence: lastExchange.sequence } : null;
    const shared: SharedVoiceExchange | null = exchangeRequest ? { claimNote: () => this.claimNote(exchangeRequest) } : null;
    return {
      sequence: arrival.sequence,
      inFlightElsewhere: arrival.inFlightElsewhere,
      bridgeElsewhere: lastBridge ? { at: lastBridge.atMs, cutOff: lastBridge.cutOff } : null,
      exchange: lastExchange && shared
        ? { sequence: lastExchange.sequence, exchange: lastExchange.exchange, recorded: lastExchange.note === "recorded", shared }
        : null,
    };
  }

  /** Whether the arrival came back within the wait; it is still merged when it comes later. */
  private waitForArrival(stored: Promise<unknown>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ARRIVAL_WAIT_MS);
    });
    return Promise.race([stored.then(() => true), timeout]).finally(() => clearTimeout(timer));
  }

  /**
   * Holds the note of the exchange `request` stored. When the store cannot be asked, or keeps a
   * newer exchange in its place, the note is this instance's to write: a note recorded twice beats
   * one never recorded.
   */
  private async claimNote(request: StoredVoiceRequest): Promise<{ release(recorded: boolean): void } | null> {
    const claim = randomUUID();
    try {
      const outcome = await this.track(this.deps.store.claimNote({ request, claim, now: this.now(), claimLifetimeMs: NOTE_CLAIM_LIFETIME_MS }));
      if (outcome === "taken") {
        return null;
      }
      if (outcome === "not_stored") {
        return UNHELD_NOTE;
      }
    } catch (error) {
      this.warn("note_claim", null, { errorClass: errorClassOf(error) });
      return UNHELD_NOTE;
    }
    return {
      release: (recorded) => {
        void this.track(this.deps.store.releaseNote({ request, claim, recorded }))
          .catch((error: unknown) => this.warn("note_release", null, { errorClass: errorClassOf(error) }));
      },
    };
  }

  /** Reads back which of these requests a newer one overtook, for notices that may have been missed. */
  private catchUp(requests: UnsettledRequest[] = [...this.unsettled.values()]): void {
    if (!this.listening || requests.length === 0) {
      return;
    }
    void this.track(this.deps.store.supersededAmong(requests.map((entry) => entry.request))).then((overtaken) => {
      const at = this.now();
      for (const request of overtaken) {
        this.unsettled.get(requestKeyOf(request))?.superseded(at);
      }
    }, (error: unknown) => this.warn("catch_up", null, { errorClass: errorClassOf(error) }));
  }

  private onSuperseded(request: StoredVoiceRequest): void {
    const key = requestKeyOf(request);
    const unsettled = this.unsettled.get(key);
    if (unsettled) {
      unsettled.superseded(this.now());
    } else if (this.registering > 0) {
      this.holdNotice(key);
    }
  }

  /** Holds a supersession for an arrival still coming back, and lets the ones held too long go. */
  private holdNotice(key: string): void {
    const now = this.now();
    for (const [held, heardAt] of this.heldNotices) {
      if (now - heardAt > HELD_NOTICE_MS) {
        this.heldNotices.delete(held);
      }
    }
    this.heldNotices.set(key, now);
  }

  private heldNoticeFor(key: string): boolean {
    const heardAt = this.heldNotices.get(key);
    return heardAt !== undefined && this.now() - heardAt <= HELD_NOTICE_MS;
  }

  private subscribe(): void {
    if (this.unsubscribe) {
      return;
    }
    this.unsubscribe = this.deps.notices.subscribe({
      superseded: (request) => this.onSuperseded(request),
      listening: () => {
        this.listening = true;
        this.catchUp();
      },
      interrupted: () => this.onInterrupted(),
    });
  }

  private onInterrupted(): void {
    this.listening = false;
    this.noticeEpoch += 1;
  }

  /** Stops listening once this process has no request of any session registering or in flight. */
  private releaseSubscriptionWhenIdle(): void {
    if (!this.unsubscribe || this.registering > 0 || this.unsettled.size > 0) {
      return;
    }
    this.unsubscribe();
    this.unsubscribe = null;
    this.onInterrupted();
  }

  private track<T>(operation: Promise<T>): Promise<T> {
    this.pending.add(operation);
    void operation.then(() => this.pending.delete(operation), () => this.pending.delete(operation));
    return operation;
  }

  /** Ids and closed values only: never the utterance, the reply, the session key or the error's message. */
  private warn(operation: VoiceSessionMemoryOperation, session: VoiceSessionRef | null, failure: UnsharedReason): void {
    recordVoiceSessionMemoryUnshared(this.deps.metrics, operation);
    this.deps.logger.warn({
      event: "voice.session_memory_unshared",
      operation,
      ...(session ? { agentId: session.agentId, vendor: session.vendor } : {}),
      ...failure,
    }, "Voice session memory could not be shared; this instance's own memory stands");
  }
}
