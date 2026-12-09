import { describe, expect, it, vi } from "vitest";

import { VOICE_AUTO_TOP_UP_BELOW_SECONDS } from "../usageLimits/voiceBalance.js";
import { EnterpriseVoicePlatformPolicy, type PlatformVoiceAccounts } from "./voicePlatformPolicy.js";

const workspaceId = "0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f";
const accountId = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

const policyWith = (setup: { profileKey?: string | null; balanceSeconds?: number | null; topUp?: () => Promise<void> }) => {
  const accounts: PlatformVoiceAccounts = {
    findProfileKeyForWorkspace: vi.fn(async () => (setup.profileKey === undefined ? "satellite" : setup.profileKey)),
    findVoiceBalance: vi.fn(async () =>
      setup.balanceSeconds === null ? null : { accountId, balanceSeconds: setup.balanceSeconds ?? 15_000 }),
  };
  const topUps = { topUpVoiceMinutes: vi.fn(setup.topUp ?? (async () => undefined)) };
  const logger = { error: vi.fn() };
  return { policy: new EnterpriseVoicePlatformPolicy(accounts, topUps, logger), accounts, topUps, logger };
};

describe("which workspaces may connect agents to Radioso's own voice vendor account", () => {
  it("lets a workspace whose plan sells voice minutes connect", async () => {
    await expect(policyWith({ profileKey: "satellite" }).policy.mayUsePlatformVoice({ workspaceId })).resolves.toBe(true);
    await expect(policyWith({ profileKey: "planet" }).policy.mayUsePlatformVoice({ workspaceId })).resolves.toBe(true);
  });

  it("keeps a workspace on the free plan, on no plan, or on a plan the catalog does not list to its own key", async () => {
    await expect(policyWith({ profileKey: "comet" }).policy.mayUsePlatformVoice({ workspaceId })).resolves.toBe(false);
    await expect(policyWith({ profileKey: null }).policy.mayUsePlatformVoice({ workspaceId })).resolves.toBe(false);
    await expect(policyWith({ profileKey: "hand_assigned_profile" }).policy.mayUsePlatformVoice({ workspaceId })).resolves.toBe(false);
  });
});

describe("which calls start on Radioso's own voice vendor account", () => {
  it("starts a call while the prepaid balance holds a minute, and none under it", async () => {
    await expect(policyWith({ balanceSeconds: 60 }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(true);
    await expect(policyWith({ balanceSeconds: 59 }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);
    await expect(policyWith({ balanceSeconds: null }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);
  });

  it("asks for a voice-minute top-up once the balance runs low, deciding on the balance it has now", async () => {
    const pending = policyWith({ balanceSeconds: 30, topUp: () => new Promise<void>(() => undefined) });
    await expect(pending.policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);
    expect(pending.topUps.topUpVoiceMinutes).toHaveBeenCalledWith(accountId);

    const low = policyWith({ balanceSeconds: VOICE_AUTO_TOP_UP_BELOW_SECONDS - 1 });
    await expect(low.policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(true);
    expect(low.topUps.topUpVoiceMinutes).toHaveBeenCalledOnce();
  });

  it("asks for no top-up while the balance has headroom", async () => {
    const { policy, topUps } = policyWith({ balanceSeconds: VOICE_AUTO_TOP_UP_BELOW_SECONDS });
    await expect(policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(true);
    expect(topUps.topUpVoiceMinutes).not.toHaveBeenCalled();
  });

  it("logs a top-up that fails and still decides", async () => {
    const { policy, logger } = policyWith({ balanceSeconds: 120, topUp: async () => { throw new Error("stripe unreachable"); } });
    await expect(policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(true);
    await vi.waitFor(() => expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ accountId, err: expect.any(Error) }),
      expect.any(String),
    ));
  });
});
