import type { AnswerUsageKind } from "../../shared/domain/usageLimitPolicy.js";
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
 * first advance takes the vendor account the call's session records, or `credentialIfNew` for a
 * call no session records, and the call keeps it from then on.
 */
export interface VoiceCallMeterStore {
  advance(input: {
    session: VoiceSessionRef;
    at: Date;
    maxChargeSeconds: number;
    credentialIfNew: VoiceVendorAccount;
  }): Promise<{ seconds: number; vendorCredential: VoiceVendorAccount }>;
}
