import { describe, expect, it, vi } from "vitest";

import { createVoicePlatformAccounts } from "../../src/app/composition/voicePlatformAccounts.js";
import { VOICE_BEHAVIOR } from "../../src/shared/domain/behaviorConfig.js";
import type { VoicePlatformPolicy } from "../../src/shared/domain/voicePlatformPolicy.js";

const workspaceId = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
const PLATFORM_KEY = "xi-platform-key";

const accountsWith = (setup: {
  apiKey?: string;
  locate?: () => Promise<{ region: "us" | "eu" }>;
  policy?: Partial<VoicePlatformPolicy>;
  dataResidency?: "global" | "us" | "eu";
}) => {
  let now = 1_000_000;
  const locateAccount = vi.fn(setup.locate ?? (async () => ({ region: "eu" as const })));
  const policy = {
    mayUsePlatformVoice: vi.fn(setup.policy?.mayUsePlatformVoice ?? (async () => true)),
    mayStartPlatformCall: vi.fn(setup.policy?.mayStartPlatformCall ?? (async () => true)),
  };
  const logger = { info: vi.fn(), warn: vi.fn() };
  const accounts = createVoicePlatformAccounts({
    apiKeys: setup.apiKey === undefined ? {} : { elevenlabs: setup.apiKey },
    locators: { elevenlabs: { locateAccount } },
    policy,
    dataResidency: setup.dataResidency ?? "global",
    logger,
    now: () => now,
  });
  return { accounts, locateAccount, policy, logger, advance: (ms: number) => { now += ms; } };
};

describe("Radioso's voice vendor accounts", () => {
  it("reaches no account, and lets no workspace connect, when the deployment holds no key", async () => {
    const { accounts, locateAccount, policy } = accountsWith({});

    await expect(accounts.accountFor("elevenlabs")).resolves.toBeNull();
    await expect(accounts.mayConnect({ workspaceId })).resolves.toBe(false);
    expect(locateAccount).not.toHaveBeenCalled();
    expect(policy.mayUsePlatformVoice).not.toHaveBeenCalled();
  });

  it("locates the account once per process, and logs its region without the key", async () => {
    const { accounts, locateAccount, logger } = accountsWith({ apiKey: PLATFORM_KEY });

    const [first, second] = await Promise.all([accounts.accountFor("elevenlabs"), accounts.accountFor("elevenlabs")]);
    await accounts.accountFor("elevenlabs");

    expect(first).toEqual({ credential: { apiKey: PLATFORM_KEY }, region: "eu" });
    expect(second).toEqual(first);
    expect(locateAccount).toHaveBeenCalledTimes(1);
    expect(locateAccount).toHaveBeenCalledWith({ credential: { apiKey: PLATFORM_KEY } });
    expect(logger.info).toHaveBeenCalledWith({ vendor: "elevenlabs", configured: true, region: "eu" }, expect.any(String));
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(PLATFORM_KEY);
  });

  it("turns platform voice off with a warning when the account cannot be located, and locates it again once the wait has passed", async () => {
    let fails = true;
    const { accounts, locateAccount, logger, advance } = accountsWith({
      apiKey: PLATFORM_KEY,
      locate: async () => {
        if (fails) throw new Error("vendor unreachable");
        return { region: "us" };
      },
    });

    await expect(accounts.accountFor("elevenlabs")).resolves.toBeNull();
    await expect(accounts.accountFor("elevenlabs")).resolves.toBeNull();
    expect(locateAccount).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ vendor: "elevenlabs", configured: true, errorClass: "Error" }), expect.any(String));
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(PLATFORM_KEY);

    fails = false;
    advance(VOICE_BEHAVIOR.platformAccountRelocateAfterMs);
    await expect(accounts.accountFor("elevenlabs")).resolves.toEqual({ credential: { apiKey: PLATFORM_KEY }, region: "us" });
    expect(locateAccount).toHaveBeenCalledTimes(2);
  });

  it("treats an account outside the deployment's EU data residency as not located, with a warning naming both regions", async () => {
    const outside = accountsWith({ apiKey: PLATFORM_KEY, dataResidency: "eu", locate: async () => ({ region: "us" }) });
    const inside = accountsWith({ apiKey: PLATFORM_KEY, dataResidency: "eu", locate: async () => ({ region: "eu" }) });
    const unbound = accountsWith({ apiKey: PLATFORM_KEY, dataResidency: "us", locate: async () => ({ region: "eu" }) });

    await expect(outside.accounts.accountFor("elevenlabs")).resolves.toBeNull();
    await expect(outside.accounts.accountFor("elevenlabs")).resolves.toBeNull();
    expect(outside.locateAccount).toHaveBeenCalledTimes(1);
    expect(outside.logger.warn).toHaveBeenCalledWith(
      { vendor: "elevenlabs", configured: true, region: "us", requiredRegion: "eu" },
      "Radioso's voice vendor account is outside the deployment's data residency region; voice on it is off",
    );
    expect(JSON.stringify(outside.logger.warn.mock.calls)).not.toContain(PLATFORM_KEY);
    await expect(inside.accounts.accountFor("elevenlabs")).resolves.toEqual({ credential: { apiKey: PLATFORM_KEY }, region: "eu" });
    await expect(unbound.accounts.accountFor("elevenlabs")).resolves.toEqual({ credential: { apiKey: PLATFORM_KEY }, region: "eu" });
  });

  it("asks the platform policy whether a workspace may connect, and whether its call may start", async () => {
    const { accounts, policy } = accountsWith({
      apiKey: PLATFORM_KEY,
      policy: { mayUsePlatformVoice: async () => true, mayStartPlatformCall: async () => false },
    });

    await expect(accounts.mayConnect({ workspaceId })).resolves.toBe(true);
    await expect(accounts.mayStartCall({ workspaceId })).resolves.toBe(false);
    expect(policy.mayUsePlatformVoice).toHaveBeenCalledWith({ workspaceId });
    expect(policy.mayStartPlatformCall).toHaveBeenCalledWith({ workspaceId });
  });
});
