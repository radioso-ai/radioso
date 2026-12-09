import { findPlan } from "@radioso/plan-catalog";

import type { VoicePlatformPolicy } from "../radiosoModuleTypes.js";
import { PLATFORM_CALL_MIN_SECONDS } from "../usageLimits/voiceBalance.js";

/** The plan and prepaid voice balance behind a workspace (`EnterpriseUsageLimitService` in production). */
export interface PlatformVoiceAccounts {
  findProfileKeyForWorkspace(workspaceId: string): Promise<string | null>;
  findVoiceBalance(workspaceId: string): Promise<{ accountId: string; balanceSeconds: number } | null>;
}

/**
 * Radioso Cloud's answer to who may run voice calls on Radioso's own vendor account: a workspace
 * whose plan sells voice minutes connects, and a call starts while that is still so and the
 * account's prepaid balance holds a minute. A balance an account kept through a move to a plan
 * that sells none waits for a plan that does. Both are reads: deciding sets nothing off.
 */
export class EnterpriseVoicePlatformPolicy implements VoicePlatformPolicy {
  constructor(private readonly accounts: PlatformVoiceAccounts) {}

  async mayUsePlatformVoice(input: { workspaceId: string }): Promise<boolean> {
    const profileKey = await this.accounts.findProfileKeyForWorkspace(input.workspaceId);
    return profileKey !== null && findPlan(profileKey)?.voiceMinutes === true;
  }

  async mayStartPlatformCall(input: { workspaceId: string }): Promise<boolean> {
    const [planAllows, balance] = await Promise.all([
      this.mayUsePlatformVoice(input),
      this.accounts.findVoiceBalance(input.workspaceId),
    ]);
    return planAllows && (balance?.balanceSeconds ?? 0) >= PLATFORM_CALL_MIN_SECONDS;
  }
}
