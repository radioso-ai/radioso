import type { VoicePlatformPolicy } from "../radiosoModuleTypes.js";
import { voiceMinuteTenths } from "../usageLimits/usageWeight.js";

/** What a workspace's account may still spend on calls on Radioso's vendor account (`EnterpriseUsageLimitService` in production). */
export interface VoiceAllowanceLookup {
  /** Null where the account has no plan; `spendableTenths` null where no conversation limit governs it. */
  findVoiceAllowance(workspaceId: string): Promise<{ spendableTenths: number | null } | null>;
}

/**
 * Radioso Cloud's answer to who may run voice calls on Radioso's own vendor account: a workspace
 * whose account has a plan, once a voice minute has a price in the plan catalog. A call starts
 * while the allowance (plus prepaid credits) can pay for a minute of it, or on a plan no
 * conversation limit governs. The minute's price is the catalog's; tests pass their own.
 */
export class EnterpriseVoicePlatformPolicy implements VoicePlatformPolicy {
  constructor(
    private readonly allowances: VoiceAllowanceLookup,
    private readonly minuteTenths: () => number | null = voiceMinuteTenths,
  ) {}

  async mayUsePlatformVoice(input: { workspaceId: string }): Promise<boolean> {
    if (this.minuteTenths() === null) return false;
    return (await this.allowances.findVoiceAllowance(input.workspaceId)) !== null;
  }

  async mayStartPlatformCall(input: { workspaceId: string }): Promise<boolean> {
    const minute = this.minuteTenths();
    if (minute === null) return false;
    const allowance = await this.allowances.findVoiceAllowance(input.workspaceId);
    if (!allowance) return false;
    return allowance.spendableTenths === null || allowance.spendableTenths >= minute;
  }
}
