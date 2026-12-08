import { describe, expect, it, vi } from "vitest";

import { EnterpriseVoicePlatformPolicy, type VoiceAllowanceLookup } from "./voicePlatformPolicy.js";

const workspaceId = "0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f";
/** Half a conversation a minute, in tenths. */
const MINUTE_TENTHS = 5;

const policyWith = (setup: { allowance: Awaited<ReturnType<VoiceAllowanceLookup["findVoiceAllowance"]>>; minuteTenths?: number | null }) => {
  const allowances = { findVoiceAllowance: vi.fn(async () => setup.allowance) };
  const policy = new EnterpriseVoicePlatformPolicy(allowances, () => (setup.minuteTenths === undefined ? MINUTE_TENTHS : setup.minuteTenths));
  return { policy, allowances };
};

describe("which workspaces may run voice calls on Radioso's own vendor account", () => {
  it("lets a workspace whose account has a plan connect, once a voice minute has a price", async () => {
    const { policy, allowances } = policyWith({ allowance: { spendableTenths: 0 } });

    await expect(policy.mayUsePlatformVoice({ workspaceId })).resolves.toBe(true);
    expect(allowances.findVoiceAllowance).toHaveBeenCalledWith(workspaceId);
  });

  it("lets no workspace connect while a voice minute has no price, without reading its plan", async () => {
    const { policy, allowances } = policyWith({ allowance: { spendableTenths: 100 }, minuteTenths: null });

    await expect(policy.mayUsePlatformVoice({ workspaceId })).resolves.toBe(false);
    await expect(policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);
    expect(allowances.findVoiceAllowance).not.toHaveBeenCalled();
  });

  it("lets a workspace whose account has no plan neither connect nor start a call", async () => {
    const { policy } = policyWith({ allowance: null });

    await expect(policy.mayUsePlatformVoice({ workspaceId })).resolves.toBe(false);
    await expect(policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);
  });

  it("starts a call while the allowance can pay for a minute of it, and none once it cannot", async () => {
    await expect(policyWith({ allowance: { spendableTenths: MINUTE_TENTHS } }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(true);
    await expect(policyWith({ allowance: { spendableTenths: MINUTE_TENTHS - 1 } }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(false);
  });

  it("starts a call on a plan no conversation limit governs", async () => {
    await expect(policyWith({ allowance: { spendableTenths: null } }).policy.mayStartPlatformCall({ workspaceId })).resolves.toBe(true);
  });
});
