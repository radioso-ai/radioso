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
  /** A request of the session that another instance runs is in flight. */
  inFlightElsewhere: boolean;
  /** The session's last bridge line, when another instance spoke it; `cutOff` is null while its request is in flight. */
  lastBridge: { atMs: number; cutOff: boolean | null } | null;
  lastExchange: { sequence: string; exchange: VoiceExchange; note: "none" | "pending" | "recorded" } | null;
}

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
   */
  arrive(input: { session: VoiceSessionRef; instanceId: string; now: number; retention: VoiceSessionRetention }): Promise<StoredVoiceArrival>;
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
   * Holds the interruption note of the exchange `request` stored; false while another claim younger
   * than `claimLifetimeMs` holds it, or once it is recorded.
   */
  claimNote(input: { request: StoredVoiceRequest; claim: string; now: number; claimLifetimeMs: number }): Promise<boolean>;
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
const REQUEST_LIFETIME_MS = 5 * 60_000;
/** A note is written within five seconds or reported as not recorded; a claim this old was abandoned. */
const NOTE_CLAIM_LIFETIME_MS = 60_000;

/** The note is this instance's to write, with nothing in the store to release. */
const UNHELD_NOTE = { release: (): void => undefined };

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
  /** Supersessions heard while an arrival here had no number yet, by store key. */
  private readonly heldNotices = new Set<string>();
  private registering = 0;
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
    this.subscribe();
    const { session } = input;
    const retention: VoiceSessionRetention = {
      forgetAfterMs: input.forgetAfterMs,
      requestLifetimeMs: REQUEST_LIFETIME_MS,
      noteClaimLifetimeMs: NOTE_CLAIM_LIFETIME_MS,
    };
    const sessionKey = sessionKeyOf(session);
    let settled = false;
    let unshared = false;
    this.registering += 1;
    const stored = this.track(this.register(sessionKey, input, retention, events, () => settled).then(
      (request) => request,
      (error: unknown) => {
        unshared = true;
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
    const ready = this.waitForArrival(stored).then((arrived) => {
      if (!arrived) {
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
        // The note is held in the store once the exchange is there; one the store never took is this instance's alone.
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
  ): Promise<StoredVoiceRequest> {
    await this.arrivals.get(sessionKey);
    const heardFromIssue = this.listening;
    const epochAtIssue = this.noticeEpoch;
    const startedAt = performance.now();
    const arrival = await this.deps.store.arrive({ session: input.session, instanceId: this.instanceId, now: input.now, retention });
    recordVoiceSessionMemoryArrival(this.deps.metrics, performance.now() - startedAt);
    const request = { sessionId: arrival.sessionId, sequence: arrival.sequence };
    const unsettled = { request, superseded: (at: number) => events.superseded(at) };
    if (!isSettled()) {
      this.unsettled.set(requestKeyOf(request), unsettled);
    }
    events.arrived(this.viewOf(arrival));
    if (this.heldNotices.has(requestKeyOf(request))) {
      events.superseded(this.now());
    } else if (!isSettled() && (!heardFromIssue || epochAtIssue !== this.noticeEpoch)) {
      // A notice for it may have come while nothing listened.
      this.catchUp([unsettled]);
    }
    return request;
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
   * Holds the note of the exchange `request` stored. When the store cannot be asked, the note is
   * this instance's to write: a note recorded twice beats one never recorded.
   */
  private async claimNote(request: StoredVoiceRequest): Promise<{ release(recorded: boolean): void } | null> {
    const claim = randomUUID();
    try {
      const held = await this.track(this.deps.store.claimNote({ request, claim, now: this.now(), claimLifetimeMs: NOTE_CLAIM_LIFETIME_MS }));
      if (!held) {
        return null;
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
      this.heldNotices.add(key);
    }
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
