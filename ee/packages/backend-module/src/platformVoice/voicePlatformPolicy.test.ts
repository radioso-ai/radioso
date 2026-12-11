import { describe, expect, it, vi } from "vitest";

import { topUpPackSales } from "../billing/topUpPacks.js";
import { EnterpriseVoicePlatformPolicy, type PlatformVoiceAccounts } from "./voicePlatformPolicy.js";

const workspaceId = "0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f";
const accountId = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

const policyWith = (setup: { profileKey?: string | null; balanceSeconds?: number | null; offered?: boolean }) => {
  const accounts: PlatformVoiceAccounts = {
    findProfileKeyForWorkspace: vi.fn(async () => (setup.profileKey === undefined ? "satellite" : setup.profileKey)),
    findVoiceBalance: vi.fn(async () =>
      setup.balanceSeconds === null ? null : { accountId, balanceSeconds: setup.balanceSeconds ?? 15_000 }),
  };
  return { policy: new EnterpriseVoicePlatformPolicy(accounts, topUpPackSales({ offered: setup.offered ?? true })), accounts };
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
  it("starts a call while the plan sells voice minutes and the prepaid balance holds a minute, and none under it", async () => {
    await expect(policyWith({ balanceSeconds: 60 }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(true);
    await expect(policyWith({ balanceSeconds: 59 }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);
    await expect(policyWith({ balanceSeconds: null }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);
  });

  it("starts no call for an account moved to a plan that sells no voice minutes, however much balance it kept", async () => {
    const downgraded = policyWith({ profileKey: "comet", balanceSeconds: 15_000 });
    await expect(downgraded.policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);
    await expect(policyWith({ profileKey: null, balanceSeconds: 15_000 }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);

    // The balance is still there for when the account moves back to a plan that sells voice minutes.
    await expect(policyWith({ profileKey: "satellite", balanceSeconds: 15_000 }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(true);
  });
});

describe("a stack that runs no voice call on Radioso's own account", () => {
  it("lets no workspace connect to it or start a call on it, whatever its plan and balance", async () => {
    const { policy } = policyWith({ profileKey: "planet", balanceSeconds: 15_000, offered: false });

    await expect(policy.mayUsePlatformVoice({ workspaceId })).resolves.toBe(false);
    await expect(policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);
  });
});
