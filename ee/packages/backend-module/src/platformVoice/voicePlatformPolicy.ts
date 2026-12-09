import { findPlan } from "@radioso/plan-catalog";

import type { VoicePlatformPolicy } from "../radiosoModuleTypes.js";
import { PLATFORM_CALL_MIN_SECONDS, VOICE_AUTO_TOP_UP_BELOW_SECONDS } from "../usageLimits/voiceBalance.js";

/** The plan and prepaid voice balance behind a workspace (`EnterpriseUsageLimitService` in production). */
export interface PlatformVoiceAccounts {
  findProfileKeyForWorkspace(workspaceId: string): Promise<string | null>;
  findVoiceBalance(workspaceId: string): Promise<{ accountId: string; balanceSeconds: number } | null>;
}

/** Buys a voice-minute pack for an account whose voice auto top-up is on; a no-op otherwise. */
export interface VoiceMinuteTopUps {
  topUpVoiceMinutes(accountId: string): Promise<void>;
}

/**
 * Radioso Cloud's answer to who may run voice calls on Radioso's own vendor account: a workspace
 * whose plan sells voice minutes connects, and a call starts while the account's prepaid balance
 * holds a minute. A balance running low asks voice auto top-up for a pack without waiting on it;
 * the call decides on the balance it has now.
 */
export class EnterpriseVoicePlatformPolicy implements VoicePlatformPolicy {
  constructor(
    private readonly accounts: PlatformVoiceAccounts,
    private readonly topUps: VoiceMinuteTopUps,
    private readonly logger: { error(entry: unknown, message?: string): void },
  ) {}

  async mayUsePlatformVoice(input: { workspaceId: string }): Promise<boolean> {
    const profileKey = await this.accounts.findProfileKeyForWorkspace(input.workspaceId);
    return profileKey !== null && findPlan(profileKey)?.voiceMinutes === true;
  }

  async mayStartPlatformCall(input: { workspaceId: string }): Promise<boolean> {
    const balance = await this.accounts.findVoiceBalance(input.workspaceId);
    if (!balance) return false;
    if (balance.balanceSeconds < VOICE_AUTO_TOP_UP_BELOW_SECONDS) {
      this.topUps.topUpVoiceMinutes(balance.accountId).catch((error: unknown) => {
        this.logger.error({ accountId: balance.accountId, err: error }, "Voice minute auto top-up failed");
      });
    }
    return balance.balanceSeconds >= PLATFORM_CALL_MIN_SECONDS;
  }
}
