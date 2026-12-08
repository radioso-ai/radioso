import { USAGE_LIMIT_EXCEEDED_CODE, type AnswerUsageKind } from "../../shared/domain/usageLimitPolicy.js";
import type { VoiceVendorAccount } from "../../shared/domain/voiceVendor.js";

import type { VoiceSessionRef } from "./domain.js";

/**
 * The voice domain's view of what a call costs: how long it has run, as Radioso measures it at the
 * caller's turns, and whose vendor account it runs on. Plans, prices and allowances are the usage
 * policy's; this side only says how many seconds a turn charges and on which credential.
 */

/**
 * What a caller turn charged for its call: the seconds since the call's last charge, on the vendor
 * credential the call runs on. A call on Radioso's vendor account whose seconds the account recorded
 * also names how the turn's answer is priced (`voice_call_turn`: the call's minutes pay for it), so
 * chat does not charge it again. Any other charge leaves the answer at chat's own price: a call on
 * the workspace's own key, and a platform call whose seconds were never recorded.
 */
export interface VoiceCallCharge {
  seconds: number;
  vendorCredential: VoiceVendorAccount;
  answerUsage?: Extract<AnswerUsageKind, "voice_call_turn">;
}

/**
 * Charges a caller turn's share of its call before the turn's answer runs. Rejects with the
 * account's usage refusal when the account may not spend it; resolves null when the meter cannot be
 * read in time, and the turn runs unmetered.
 */
export interface VoiceCallMeterPort {
  chargeTurn(input: { session: VoiceSessionRef }): Promise<VoiceCallCharge | null>;
}

/**
 * Each call's meter, durable across instances. `advance` moves the call's meter to `at` and returns
 * the whole seconds that charged: the first advance of a call Radioso started charges from its start
 * (the vendor bills from connect, and the greeting plays before the caller speaks), the first of any
 * other call starts it there. One gap never charges more than `maxChargeSeconds`, a turn timed
 * before the meter charges nothing, and two turns racing for the same span charge it once. The
 * credential is the account the session was started on, or for a call Radioso did not start,
 * `unstartedAccount`, fixed at the call's first advance. A call Radioso did not start never runs on
 * Radioso's account: its advance charges nothing and answers `not_started`.
 */
export interface VoiceCallMeterStore {
  advance(input: {
    session: VoiceSessionRef;
    at: Date;
    maxChargeSeconds: number;
    /** The account the agent's calls run on now (`VoiceAgentAccountReader`), the workspace's with no runtime bound. */
    unstartedAccount: VoiceVendorAccount;
  }): Promise<{ seconds: number; vendorCredential: VoiceVendorAccount } | "not_started">;
}

/**
 * A turn on Radioso's vendor account whose session Radioso never started: a page that chose its own
 * session key, or a call opened some other way. Nothing pays for it, so it is refused the way the
 * account refuses a turn it cannot pay for, and the caller hears the fallback line.
 */
export class VoiceCallNotStartedRefusal extends Error {
  readonly code = USAGE_LIMIT_EXCEEDED_CODE;
  readonly statusCode = 429;
  readonly details = { resource: "monthly_voice_minutes" } as const;

  constructor() {
    super("A call on Radioso's voice account runs only on a session Radioso started");
    this.name = new.target.name;
  }
}
