import { createHash } from "node:crypto";

import type { VoiceSessionRef } from "../domain.js";
import { heardSpeechOf, type ReachedSpeech } from "./heardSpeech.js";

/** One request's place in its session, from its arrival until its turn ends. */
export interface VoiceTurnClaim {
  /** Arrival order within the process. */
  readonly sequence: number;
  /** The request of the session still in flight here when this one arrived, which this one overtook. */
  readonly overtook: VoiceTurnClaim | null;
  /** When a newer request of the session arrived while this one was in flight, on this instance or another. */
  supersededAt: number | null;
  /** When the runtime closed this request before the turn's outcome reached it. */
  hungUpAt: number | null;
  /** When the turn's outcome left the turn. */
  outcomeAt: number | null;
  settled: boolean;
  /** Aborted once the request loses its caller: a newer request of the session overtakes it, or the runtime hangs up. */
  readonly lost: AbortController;
}

/** A turn's stored answer. */
export interface VoiceStoredReply {
  messageId: string;
  text: string;
  /** The answer is the heard part of a reply cut off mid-stream, stored marked: there is nothing more to measure. */
  partial?: boolean;
}

/** The newest exchange whose user message the session's conversation keeps. */
export interface VoiceExchange {
  /** The caller's words as their digest (`utteranceDigest`), which re-requests are compared by. */
  utteranceDigest: string;
  conversationId: string;
  /** The stored answer; null when the conversation keeps the user message without one. */
  reply: VoiceStoredReply | null;
  /** What the turn spoke, piece by piece; null when the caller heard the fallback line in place of the reply. */
  spoken: ReachedSpeech | null;
  /** When the runtime hung up on the turn, or a newer request overtook it, before its outcome. */
  cutOffAt: number | null;
}

/** An exchange with a stored answer, which a re-request may hear again. */
export type ReplayableVoiceExchange = VoiceExchange & { reply: NonNullable<VoiceExchange["reply"]> };

/** How much of a stored reply the caller heard before speaking over it. */
interface VoiceReplyInterruption {
  conversationId: string;
  assistantMessageId: string;
  heardCharacterCount: number;
  spokenCharacterCount: number;
}

/**
 * An interruption held for one request while its note is written. `confirmed` resolves true once
 * the note is this request's to write (at once on one instance; once no other instance serving the
 * session holds or recorded it, when the memory is shared) and false otherwise. Then `recorded` once
 * the note is durable, so no later report repeats it, or `failed`, which hands it back, so the next
 * report records it.
 */
interface VoiceReplyInterruptionReservation {
  interruption: VoiceReplyInterruption;
  confirmed: Promise<boolean>;
  recorded(): void;
  failed(): void;
}

/** Where an exchange's interruption note stands: none yet, being written, or durable. */
type InterruptionNote = "none" | "pending" | "recorded";

/** The session's newest exchange, by the arrival of the request that stored it. */
interface ExchangeEntry {
  exchange: VoiceExchange;
  /** This process's arrival number of the request; null for an exchange read from the shared store. */
  local: number | null;
  /** The arrival number across instances; null when the request never reached the shared store. */
  stored: string | null;
}

interface SessionState {
  newest: VoiceTurnClaim | null;
  /** Requests not yet settled. */
  open: number;
  /** Chat turns still running for the session's requests. */
  chatTurns: number;
  lastBridge: { at: number; claim: VoiceTurnClaim } | null;
  lastExchange: ExchangeEntry | null;
  touchedAt: number;
}

/** What the other instances serving a session left, as one of its requests arrived. */
export interface SharedVoiceArrival {
  /** The request's arrival number across every instance. */
  sequence: string;
  /** A request of the session that another instance runs was in flight. */
  inFlightElsewhere: boolean;
  /** The session's last bridge line, when another instance spoke it; `cutOff` is null while its request is in flight. */
  bridgeElsewhere: { at: number; cutOff: boolean | null } | null;
  /** The session's newest exchange as the store holds it, by the arrival number of the request that stored it. */
  exchange: { sequence: string; exchange: VoiceExchange; recorded: boolean; shared: SharedVoiceExchange } | null;
}

/** A stored exchange's interruption note, held across instances while one of them writes it. */
export interface SharedVoiceExchange {
  /** Holds the note for this instance; null while another instance holds it, or once one recorded it. */
  claimNote(): Promise<{ release(recorded: boolean): void } | null>;
}

/** One request as the instances serving its session share it. Every write is off the turn's path. */
export interface SharedVoiceRequest {
  /**
   * Resolves once the other instances' view reached this request (`arrived`), or once the request
   * has waited for it as long as a turn may; never rejects.
   */
  readonly ready: Promise<void>;
  /** The turn went on without the other instances' view: the store failed or answered too late. */
  readonly unshared: boolean;
  bridgeSpoken(at: number): void;
  /** Ends the request in the store; the stored exchange's handle, or null when the store keeps none of it. */
  settle(input: { now: number; cutOff: boolean; exchange: VoiceExchange | null }): SharedVoiceExchange | null;
  markUnheard(at: number): void;
}

/** How a session's memory reaches the other instances that serve the session. */
export interface VoiceSessionSharing {
  arrive(
    input: { session: VoiceSessionRef; now: number; forgetAfterMs: number },
    events: {
      /** What the other instances left; may come after `ready` resolved, and is merged then. */
      arrived(view: SharedVoiceArrival): void;
      /** A newer request of the session on another instance overtook this one, at `at`. */
      superseded(at: number): void;
    },
  ): SharedVoiceRequest;
}

/** How one request shared its session. */
interface ClaimSharing {
  request: SharedVoiceRequest | null;
  view: SharedVoiceArrival | null;
  supersededElsewhere: boolean;
  replayedShared: boolean;
}

/** What a turn's log says about the shared memory; nothing while the turn kept to this instance's. */
export interface VoiceSessionMemoryLogFields {
  /** The turn went on without the other instances' view. */
  sessionMemory?: "unshared";
  /** A newer request on another instance overtook the turn. */
  supersededBy?: "another_instance";
  /** The answer heard again was read from the shared memory, not from this instance's own. */
  replayedFrom?: "shared_memory";
}

interface VoiceSessionMemoryWindows {
  /** How long a cut-off exchange stays replayable. */
  replayWindowMs: number;
  /** How long a superseded turn's bridge line keeps the next turn from speaking another. */
  bridgeAfterMs: number;
}

const normalizedUtterance = (utterance: string): string => utterance.replace(/\s+/gu, " ").trim();

export const sameUtterance = (left: string, right: string): boolean => normalizedUtterance(left) === normalizedUtterance(right);

/** The caller's words, whitespace aside, as a digest: equal utterances share one. */
export const utteranceDigest = (utterance: string): string =>
  createHash("sha256").update(normalizedUtterance(utterance)).digest("base64url");

/** A loss at `at` came before the outcome left, or the outcome has not left. */
const lostBeforeOutcome = (claim: VoiceTurnClaim, at: number | null): at is number =>
  at !== null && (claim.outcomeAt === null || at <= claim.outcomeAt);

/**
 * When the turn lost its caller before its outcome left: overtaken or hung up on; null when delivered.
 * A loss on the outcome's own millisecond still counts: the route reports a hang-up only before the
 * outcome left, so equal clock readings mean the loss came first.
 */
export const cutOffAt = (claim: VoiceTurnClaim): number | null => {
  const lost = [claim.supersededAt, claim.hungUpAt].filter((at): at is number => lostBeforeOutcome(claim, at));
  return lost.length > 0 ? Math.min(...lost) : null;
};

/** Whether a newer request of the session overtook the turn before its outcome left. */
export const supersededBeforeOutcome = (claim: VoiceTurnClaim): boolean => lostBeforeOutcome(claim, claim.supersededAt);

/**
 * Whether the runtime closed the turn's request before the outcome reached it, however the chat
 * turn behind it ended: a runtime that timed out, or a caller who hung up mid-turn. A request the
 * session's newer one had already overtaken was given up for the newer utterance instead.
 */
export const streamAbandoned = (claim: VoiceTurnClaim): boolean =>
  claim.hungUpAt !== null && (claim.supersededAt === null || claim.hungUpAt < claim.supersededAt);

/** Marks the request overtaken from `at`, unless it already was, and takes its caller from it. */
const supersede = (claim: VoiceTurnClaim, at: number): boolean => {
  if (claim.supersededAt !== null) {
    return false;
  }
  claim.supersededAt = at;
  claim.lost.abort();
  return true;
};

/**
 * Whether `candidate` is newer than `current`: by the arrival number across instances when both
 * have one, else by this process's. When neither orders them (a request that never reached the store
 * against an exchange read from it), this process's own settle wins and a read does not displace.
 */
const isNewerExchange = (candidate: Omit<ExchangeEntry, "exchange">, current: ExchangeEntry): boolean => {
  if (candidate.stored !== null && current.stored !== null) {
    return BigInt(candidate.stored) > BigInt(current.stored);
  }
  if (candidate.local !== null && current.local !== null) {
    return candidate.local > current.local;
  }
  return candidate.local !== null;
};

/**
 * What each voice session remembers between its requests: which request is the newest (it
 * supersedes the ones before it), when a superseded turn last spoke a bridge line, and the last
 * exchange a re-request may replay or report as interrupted. A session is forgotten once it has been
 * idle for longer than both windows.
 *
 * This process's own requests are remembered here, synchronously and exactly. With `sharing`, the
 * instances that serve a session see each other's requests too: each request registers with the
 * other instances as it arrives and reads what their requests left (`shared`), a newer request on
 * another instance supersedes the one it overtook here, and what this instance settles, bridges and
 * notes reaches them off the turn's path. Without it, or while sharing fails, the memory is this
 * instance's alone.
 */
export class VoiceSessionMemory {
  private readonly sessions = new Map<string, SessionState>();
  /** Where each settled exchange's interruption note stands, whether or not it is still the session's newest. */
  private readonly interruptionNotes = new WeakMap<VoiceExchange, InterruptionNote>();
  /** The shared store's handle on each exchange it keeps. */
  private readonly sharedExchanges = new WeakMap<VoiceExchange, SharedVoiceExchange>();
  private readonly claims = new WeakMap<VoiceTurnClaim, ClaimSharing>();
  private readonly retainMs: number;
  private arrivals = 0;

  constructor(
    private readonly windows: VoiceSessionMemoryWindows,
    private readonly sharing?: VoiceSessionSharing,
  ) {
    this.retainMs = Math.max(windows.replayWindowMs, windows.bridgeAfterMs);
  }

  /** Registers a request of the session; the request in flight here before it is superseded from now. */
  arrive(sessionKey: string, now: number, session: VoiceSessionRef): VoiceTurnClaim {
    this.forgetIdle(now);
    const state = this.stateOf(sessionKey, now);
    const previous = state.newest;
    const overtook = previous && !previous.settled ? previous : null;
    if (overtook) {
      supersede(overtook, now);
    }
    const claim: VoiceTurnClaim = {
      sequence: ++this.arrivals,
      overtook,
      supersededAt: null,
      hungUpAt: null,
      outcomeAt: null,
      settled: false,
      lost: new AbortController(),
    };
    state.newest = claim;
    state.open += 1;
    if (this.sharing) {
      const shared: ClaimSharing = { request: null, view: null, supersededElsewhere: false, replayedShared: false };
      this.claims.set(claim, shared);
      shared.request = this.sharing.arrive({ session, now, forgetAfterMs: this.retainMs }, {
        arrived: (view) => this.merge(sessionKey, shared, view),
        superseded: (at) => {
          if (!claim.settled && supersede(claim, at)) {
            shared.supersededElsewhere = true;
          }
        },
      });
    }
    return claim;
  }

  /** Resolves once the request has what the other instances left, or has waited for it long enough. */
  shared(claim: VoiceTurnClaim): Promise<void> {
    return this.claims.get(claim)?.request?.ready ?? Promise.resolve();
  }

  /**
   * Ends the request's hold on the session. `exchange` is what the conversation now keeps of the
   * turn; undefined when it keeps nothing, so the exchange before it stays the newest.
   */
  settle(sessionKey: string, claim: VoiceTurnClaim, now: number, exchange: VoiceExchange | undefined): void {
    const state = this.stateOf(sessionKey, now);
    claim.settled = true;
    state.open = Math.max(0, state.open - 1);
    if (state.newest === claim) {
      state.newest = null;
    }
    const shared = this.claims.get(claim);
    const handle = shared?.request?.settle({ now, cutOff: cutOffAt(claim) !== null, exchange: exchange ?? null }) ?? null;
    if (!exchange) {
      return;
    }
    // A reply stored as its heard part carries its marker already, so no report of it is noted again.
    this.interruptionNotes.set(exchange, exchange.reply?.partial ? "recorded" : "none");
    if (handle) {
      this.sharedExchanges.set(exchange, handle);
    }
    const entry = { local: claim.sequence, stored: shared?.view?.sequence ?? null };
    if (state.lastExchange === null || isNewerExchange(entry, state.lastExchange)) {
      state.lastExchange = { exchange, ...entry };
    }
  }

  chatTurnStarted(sessionKey: string, now: number): void {
    this.stateOf(sessionKey, now).chatTurns += 1;
  }

  chatTurnEnded(sessionKey: string, now: number): void {
    const state = this.stateOf(sessionKey, now);
    state.chatTurns = Math.max(0, state.chatTurns - 1);
  }

  /**
   * The caller never heard the request's turn although its outcome left (a switch of the call's
   * language no follow-up spoke): its exchange, once settled and still the session's newest, reads
   * as cut off at `at`, so an identical re-request within the replay window hears the answer.
   */
  markUnheard(sessionKey: string, claim: VoiceTurnClaim, at: number): void {
    const last = this.sessions.get(sessionKey)?.lastExchange;
    if (last?.local === claim.sequence && last.exchange.cutOffAt === null) {
      last.exchange.cutOffAt = at;
      this.claims.get(claim)?.request?.markUnheard(at);
    }
  }

  bridgeSpoken(sessionKey: string, claim: VoiceTurnClaim, now: number): void {
    this.stateOf(sessionKey, now).lastBridge = { at: now, claim };
    this.claims.get(claim)?.request?.bridgeSpoken(now);
  }

  /**
   * Whether the request may speak its bridge line now: not once a newer request owns the session,
   * and not while a bridge from a turn that lost its caller is fresher than the bridge delay. A
   * bridge another instance spoke counts as cut off while its request was still in flight when this
   * one arrived, since this one overtook it.
   */
  mayBridge(sessionKey: string, claim: VoiceTurnClaim, now: number): boolean {
    if (claim.supersededAt !== null) {
      return false;
    }
    const fresh = (at: number): boolean => now - at < this.windows.bridgeAfterMs;
    const last = this.stateOf(sessionKey, now).lastBridge;
    if (last && last.claim !== claim && cutOffAt(last.claim) !== null && fresh(last.at)) {
      return false;
    }
    const elsewhere = this.claims.get(claim)?.view?.bridgeElsewhere;
    return !(elsewhere && elsewhere.cutOff !== false && fresh(elsewhere.at));
  }

  /**
   * The stored answer to speak again for `utterance`: the session's newest exchange asked the
   * same, has a whole answer, lost its caller within the replay window, and no chat turn is running.
   * A request of the session in flight on another instance counts as running one.
   */
  replayFor(sessionKey: string, claim: VoiceTurnClaim, utterance: string, now: number): ReplayableVoiceExchange | null {
    const state = this.sessions.get(sessionKey);
    const last = state?.lastExchange;
    const exchange = last?.exchange;
    const shared = this.claims.get(claim);
    // A reply stored as its heard part is not heard again: a new turn finishes the answer instead.
    if (!state || !last || !exchange?.reply || exchange.reply.partial || exchange.cutOffAt === null || state.chatTurns > 0 || shared?.view?.inFlightElsewhere) {
      return null;
    }
    if (now - exchange.cutOffAt > this.windows.replayWindowMs || exchange.utteranceDigest !== utteranceDigest(utterance)) {
      return null;
    }
    if (shared && last.local === null) {
      shared.replayedShared = true;
    }
    return { ...exchange, reply: exchange.reply };
  }

  /**
   * Reserves the session's newest exchange's reply as far as the caller heard it; see
   * {@link reserveInterruptionOf}.
   */
  reserveInterruption(sessionKey: string, heardUntil: string): VoiceReplyInterruptionReservation | null {
    const last = this.sessions.get(sessionKey)?.lastExchange?.exchange;
    return last ? this.reserveInterruptionOf(last, heardUntil) : null;
  }

  /**
   * Reserves `exchange`'s reply as far as the caller heard it, while the vendor reports it cut
   * short and no note of it is recorded or being written; null when the report is no prefix of
   * what was spoken, leaves none of the reply's words out, or the reply is a heard part stored
   * marked. A stored exchange's note is also held across the instances that serve the session.
   */
  reserveInterruptionOf(exchange: VoiceExchange, heardUntil: string): VoiceReplyInterruptionReservation | null {
    const { reply, spoken, conversationId } = exchange;
    if (this.interruptionNotes.get(exchange) !== "none" || !reply || !spoken) {
      return null;
    }
    const heard = heardSpeechOf(spoken, heardUntil);
    if (!heard || heard.answerHeardCharacterCount >= heard.answerSpokenCharacterCount) {
      return null;
    }
    this.interruptionNotes.set(exchange, "pending");
    const shared = this.sharedExchanges.get(exchange);
    let held: { release(recorded: boolean): void } | null = null;
    const confirmed = shared
      ? shared.claimNote().then((claim) => {
          held = claim;
          if (!claim) {
            this.interruptionNotes.set(exchange, "none");
          }
          return claim !== null;
        })
      : Promise.resolve(true);
    return {
      interruption: {
        conversationId,
        assistantMessageId: reply.messageId,
        heardCharacterCount: heard.answerHeardCharacterCount,
        spokenCharacterCount: heard.answerSpokenCharacterCount,
      },
      confirmed,
      recorded: () => {
        this.interruptionNotes.set(exchange, "recorded");
        held?.release(true);
      },
      failed: () => {
        this.interruptionNotes.set(exchange, "none");
        held?.release(false);
      },
    };
  }

  /** How the request shared its session, as its turn's log says it; `result` is the turn's. */
  logFieldsOf(claim: VoiceTurnClaim, result: string): VoiceSessionMemoryLogFields {
    const shared = this.claims.get(claim);
    return {
      ...(shared?.request?.unshared ? { sessionMemory: "unshared" as const } : {}),
      ...(shared?.supersededElsewhere && result === "superseded" ? { supersededBy: "another_instance" as const } : {}),
      ...(shared?.replayedShared && result === "replayed" ? { replayedFrom: "shared_memory" as const } : {}),
    };
  }

  /** Takes in what the other instances left: their newest exchange, when it is newer than this instance's. */
  private merge(sessionKey: string, shared: ClaimSharing, view: SharedVoiceArrival): void {
    shared.view = view;
    const state = this.sessions.get(sessionKey);
    const remote = view.exchange;
    if (!state || !remote) {
      return;
    }
    const entry = { local: null, stored: remote.sequence };
    if (state.lastExchange === null || isNewerExchange(entry, state.lastExchange)) {
      state.lastExchange = { exchange: remote.exchange, ...entry };
      this.interruptionNotes.set(remote.exchange, remote.recorded ? "recorded" : "none");
      this.sharedExchanges.set(remote.exchange, remote.shared);
    }
  }

  private stateOf(sessionKey: string, now: number): SessionState {
    let state = this.sessions.get(sessionKey);
    if (!state) {
      state = { newest: null, open: 0, chatTurns: 0, lastBridge: null, lastExchange: null, touchedAt: now };
      this.sessions.set(sessionKey, state);
    }
    state.touchedAt = now;
    return state;
  }

  private forgetIdle(now: number): void {
    for (const [sessionKey, state] of this.sessions) {
      if (state.open === 0 && state.chatTurns === 0 && now - state.touchedAt > this.retainMs) {
        this.sessions.delete(sessionKey);
      }
    }
  }
}
