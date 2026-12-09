import type { VoiceBalanceLowListener } from "../usageLimits/voiceBalance.js";
import { AutoTopUpDispatcher, type AutoTopUpDispatcherInput } from "./autoTopUpDispatcher.js";

/**
 * Voice auto top-up, asked by the debit that leaves a balance low: buys a voice-minute pack in the
 * background under the sweep's own guards (the account's switch, its monthly cap, one pack in
 * flight), so the call's turn never waits on Stripe. A purchase that fails to start is logged; the
 * next sweep tries the account again.
 */
export const voiceMinuteTopUpsOnLowBalance = (input: Omit<AutoTopUpDispatcherInput, "pack">): VoiceBalanceLowListener => {
  const dispatcher = new AutoTopUpDispatcher({ ...input, pack: "voice_minutes" });
  return {
    voiceBalanceLow(accountId) {
      dispatcher.topUpAccount(accountId).catch((error: unknown) => {
        input.logger.warn({ accountId, pack: "voice_minutes", err: error }, "Voice minute auto top-up failed");
      });
    },
  };
};
