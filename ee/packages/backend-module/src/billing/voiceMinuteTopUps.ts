import type { VoiceBalanceLowListener } from "../usageLimits/voiceBalance.js";
import { AutoTopUpDispatcher, type AutoTopUpDispatcherInput } from "./autoTopUpDispatcher.js";
import type { TopUpPackSales } from "./topUpPacks.js";

/** Where the stack sells no voice minutes, a low balance buys nothing. */
const NO_VOICE_TOP_UPS: VoiceBalanceLowListener = { voiceBalanceLow() {} };

/**
 * Voice auto top-up, asked by the debit that leaves a balance low: buys a voice-minute pack in the
 * background under the sweep's own guards (the account's switch, its monthly cap, one pack in
 * flight), so the call's turn never waits on Stripe. A purchase that fails to start is logged; the
 * next sweep tries the account again. Buys nothing on a stack that sells no voice minutes.
 */
export const voiceMinuteTopUpsOnLowBalance = (
  input: Omit<AutoTopUpDispatcherInput, "pack">,
  sales: Pick<TopUpPackSales, "packs">,
): VoiceBalanceLowListener => {
  if (!sales.packs.includes("voice_minutes")) return NO_VOICE_TOP_UPS;
  const dispatcher = new AutoTopUpDispatcher({ ...input, pack: "voice_minutes" });
  return {
    voiceBalanceLow(accountId) {
      dispatcher.topUpAccount(accountId).catch((error: unknown) => {
        input.logger.warn({ accountId, pack: "voice_minutes", err: error }, "Voice minute auto top-up failed");
      });
    },
  };
};
