/**
 * Decides which workspaces may run voice calls on Radioso's own vendor account, the one the
 * deployment holds a key for, instead of a key of their own, and whether such a call may start now.
 * Which workspaces qualify and what a call costs are the policy's knowledge alone: the voice channel
 * never sees plans, prices or allowances. A workspace that stores its own vendor key always runs on
 * it; the voice channel asks the policy only for one that stores none.
 */
export interface VoicePlatformPolicy {
  /** Whether the workspace may connect an agent's voice to Radioso's vendor account. */
  mayUsePlatformVoice(input: { workspaceId: string }): Promise<boolean>;
  /**
   * Whether a call on Radioso's vendor account may start for the workspace now: false when the
   * workspace may no longer use that account, or the call's first minute would be refused. A read:
   * the session start and the voice readiness both ask it, so it sets nothing off.
   */
  mayStartPlatformCall(input: { workspaceId: string }): Promise<boolean>;
}

/** Self-hosted: no workspace runs on Radioso's vendor account. */
export class NoopVoicePlatformPolicy implements VoicePlatformPolicy {
  async mayUsePlatformVoice(): Promise<boolean> {
    return false;
  }

  async mayStartPlatformCall(): Promise<boolean> {
    return false;
  }
}
