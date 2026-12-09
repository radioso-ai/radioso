import { describe, expect, it, vi } from "vitest";

import { VOICE_BEHAVIOR } from "../../src/shared/domain/behaviorConfig.js";
import {
  VoiceRuntimeConnectionError,
  VoiceVendorRequestError,
  type VoicePlatformAccounts,
  type VoiceRuntimeBinding,
  type VoiceRuntimeConnection,
  type VoiceRuntimeProvisioner,
  type VoiceVendorCredentialReading,
} from "../../src/modules/voiceChannel/domain.js";
import {
  VoiceRuntimeConnectionService,
  releaseVendorAgentsOfDeletedWorkspaces,
} from "../../src/modules/voiceChannel/services/voiceRuntimeConnectionService.js";

const workspaceId = "0b8f5f0e-7d4c-4e7a-9a51-6f2f3c1d2e10";
const agentId = "4a1d9c3e-2b7f-4c18-8e60-5d9b0a7c3f21";
const agent = { workspaceId, agentId };
const actor = { accountId: "acc-1", userId: "user-1" };
const WORKSPACE_KEY = "xi-workspace-key";
const PLATFORM_KEY = "xi-platform-key";

interface Setup {
  /** The workspace's own key; none stored unless given. */
  workspaceKey?: VoiceVendorCredentialReading;
  /** Radioso's own account; none unless given. */
  platformRegion?: "us" | "eu" | null;
  /** Whether the platform policy lets the workspace connect to Radioso's account. */
  platformAllowed?: boolean;
  connection?: VoiceRuntimeConnection | null;
  runtime?: VoiceRuntimeBinding | null;
  enabled?: boolean;
  /** The workspace key's account region, as the vendor locates it. */
  workspaceRegion?: "us" | "eu";
  locateError?: Error;
  /** The platform policy cannot be read. */
  policyError?: Error;
}

const serviceWith = (setup: Setup = {}) => {
  let connection = setup.connection ?? null;
  let profile = { name: "Front desk", defaultLocale: "en", runtime: setup.runtime ?? null, enabled: setup.enabled ?? false };
  const calls: string[] = [];
  const keyOf = (credential: { apiKey: string }) => (credential.apiKey === PLATFORM_KEY ? "platform" : "workspace");
  const provisioner = {
    locateAccount: vi.fn<VoiceRuntimeProvisioner["locateAccount"]>(async ({ credential }) => {
      calls.push(`locate:${keyOf(credential)}`);
      if (setup.locateError) throw setup.locateError;
      return { region: credential.apiKey === PLATFORM_KEY ? (setup.platformRegion ?? "us") : (setup.workspaceRegion ?? "eu") };
    }),
    ensureAgent: vi.fn<VoiceRuntimeProvisioner["ensureAgent"]>(async (input) => {
      calls.push(`ensure:${keyOf(input.credential)}@${input.region}`);
      return input.vendorAgentId === null
        ? { outcome: "created", vendorAgentId: "agent_new", primaryLocaleSupported: true }
        : { outcome: "repaired", vendorAgentId: input.vendorAgentId, primaryLocaleSupported: true };
    }),
    releaseAgent: vi.fn<VoiceRuntimeProvisioner["releaseAgent"]>(async (input) => {
      calls.push(`release:${keyOf(input.credential)}@${input.region}:${input.vendorAgentId}`);
    }),
  };
  const platform = {
    accountFor: vi.fn<VoicePlatformAccounts["accountFor"]>(async () =>
      setup.platformRegion ? { credential: { apiKey: PLATFORM_KEY }, region: setup.platformRegion } : null),
    mayConnect: vi.fn<VoicePlatformAccounts["mayConnect"]>(async () => {
      if (setup.policyError) throw setup.policyError;
      return setup.platformAllowed ?? false;
    }),
    mayStartCall: vi.fn<VoicePlatformAccounts["mayStartCall"]>(async () => true),
  };
  const workspaceKey = setup.workspaceKey ?? { kind: "missing" };
  const audit = { connected: vi.fn(async () => undefined), disconnected: vi.fn(async () => undefined) };
  const metrics = { incrementCounter: vi.fn() };
  const logger = { info: vi.fn(), warn: vi.fn() };
  let issued = 0;
  const service = new VoiceRuntimeConnectionService({
    lock: { run: async (_agent, work) => ({ ran: true as const, value: await work() }) },
    agents: { findRuntimeProfile: async () => profile },
    connections: {
      find: async () => connection,
      save: async (next) => {
        connection = next;
      },
      remove: async () => {
        connection = null;
      },
    },
    credentials: {
      read: async () => workspaceKey,
      presence: async () => (workspaceKey.kind === "present" ? "stored" : workspaceKey.kind),
    },
    platform,
    provisioners: { elevenlabs: provisioner },
    channelCredentials: {
      issue: async () => {
        issued += 1;
        return { credential: { id: `cred-${issued}`, fingerprint: `fp-${issued}` }, secret: `rk_${issued}` };
      },
      admitsHeldSecret: async () => true,
      revoke: async () => undefined,
    },
    binder: {
      bind: async ({ runtime, enabled }) => {
        profile = { ...profile, runtime, ...(enabled === undefined ? {} : { enabled }) };
      },
    },
    completionsAddress: ({ agentId: id, vendor }) => `https://api.example.com/api/v1/agents/${id}/voice/${vendor}/v1`,
    audit,
    metrics,
    logger,
  });
  return { service, calls, provisioner, platform, audit, metrics, logger, connectionNow: () => connection };
};

const platformConnection = (overrides: Partial<VoiceRuntimeConnection> = {}): VoiceRuntimeConnection => ({
  workspaceId,
  agentId,
  vendor: "elevenlabs",
  account: "platform",
  region: "us",
  vendorAgentId: "agent_platform",
  channelCredential: { id: "cred-old", fingerprint: "fp-old" },
  ...overrides,
});
const workspaceConnection = (): VoiceRuntimeConnection =>
  platformConnection({ account: "workspace", region: "eu", vendorAgentId: "agent_workspace" });
const boundTo = (connection: VoiceRuntimeConnection): VoiceRuntimeBinding =>
  ({ vendor: "elevenlabs", agentId: connection.vendorAgentId, region: connection.region });

const failureOf = async (promise: Promise<unknown>): Promise<string> => {
  const error = await promise.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(VoiceRuntimeConnectionError);
  return (error as VoiceRuntimeConnectionError).reason;
};

/** What every vendor agent on Radioso's account is held to: the vendor's default call length, and a bounded number at once. */
const PLATFORM_LIMITS = { maxCallSeconds: 600, concurrentCalls: VOICE_BEHAVIOR.platformAgentConcurrentCalls };

describe("voice runtime connection: which vendor account Connect uses", () => {
  it("connects on the workspace's own account while it stores a key, without asking the platform policy", async () => {
    const { service, calls, platform, connectionNow, provisioner } = serviceWith({
      workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } },
      platformRegion: "us",
      platformAllowed: true,
    });

    const status = await service.switchChannel({ ...agent, actor, enabled: true });

    expect(calls).toEqual(["locate:workspace", "ensure:workspace@eu"]);
    expect(platform.mayConnect).not.toHaveBeenCalled();
    expect(connectionNow()).toMatchObject({ account: "workspace", region: "eu" });
    expect(status).toMatchObject({ state: "connected", vendorAccount: "workspace", enabled: true });
    expect(provisioner.ensureAgent.mock.calls[0]?.[0].spec.limits).toBeNull();
  });

  it("connects on Radioso's account in its region when the workspace stores no key and may use it, with no key dialog", async () => {
    const { service, calls, connectionNow, provisioner, audit } = serviceWith({ platformRegion: "us", platformAllowed: true });

    const status = await service.switchChannel({ ...agent, actor, enabled: true });

    expect(calls).toEqual(["ensure:platform@us"]);
    expect(connectionNow()).toMatchObject({ account: "platform", region: "us", vendorAgentId: "agent_new" });
    expect(status).toMatchObject({ state: "connected", vendorAccount: "platform", region: "us", enabled: true, vendorKey: "missing" });
    expect(provisioner.ensureAgent.mock.calls[0]?.[0].spec.limits).toEqual(PLATFORM_LIMITS);
    expect(audit.connected).toHaveBeenCalledWith(expect.objectContaining({ vendorAccount: "platform", region: "us" }));
  });

  it("asks for the workspace's key when the workspace may not use Radioso's account", async () => {
    const { service, calls } = serviceWith({ platformRegion: "us", platformAllowed: false });

    expect(await failureOf(service.switchChannel({ ...agent, actor, enabled: true }))).toBe("vendor_key_missing");
    expect(calls).toEqual([]);
  });

  it("names the vendor's failure, not a key to store, when the workspace may use Radioso's account but the deployment cannot reach it", async () => {
    const { service, metrics } = serviceWith({ platformRegion: null, platformAllowed: true });

    expect(await failureOf(service.connect({ ...agent, actor }))).toBe("vendor_failed");
    expect(metrics.incrementCounter).toHaveBeenCalledWith("voice_runtime_connection_total", expect.objectContaining({
      labels: { vendor: "elevenlabs", operation: "connect", outcome: "vendor_failed", account: "platform" },
    }));
  });

  it("asks for the key again when the stored one cannot be decrypted, rather than moving to Radioso's account", async () => {
    const { service, platform } = serviceWith({ workspaceKey: { kind: "unreadable" }, platformRegion: "us", platformAllowed: true });

    expect(await failureOf(service.connect({ ...agent, actor }))).toBe("vendor_key_unreadable");
    expect(platform.mayConnect).not.toHaveBeenCalled();
  });

  it("names a refusal of Radioso's own key as the vendor's failure, never as the workspace's key", async () => {
    const { service } = serviceWith({ platformRegion: "us", platformAllowed: true, connection: platformConnection() });
    const rejected = serviceWith({
      platformRegion: "us",
      platformAllowed: true,
      connection: platformConnection(),
      runtime: boundTo(platformConnection()),
      locateError: new VoiceVendorRequestError("rejected", 401),
    });

    await expect(service.connect({ ...agent, actor })).resolves.toMatchObject({ vendorAccount: "platform" });
    expect(await failureOf(rejected.service.switchChannel({ ...agent, actor, enabled: true }))).toBe("vendor_failed");
  });

  it("counts each operation by the account it ran on", async () => {
    const { service, metrics } = serviceWith({ platformRegion: "us", platformAllowed: true });

    await service.connect({ ...agent, actor });

    expect(metrics.incrementCounter).toHaveBeenCalledWith("voice_runtime_connection_total", expect.objectContaining({
      labels: { vendor: "elevenlabs", operation: "connect", outcome: "created", account: "platform" },
    }));
  });
});

describe("voice runtime connection: a connection keeps its account", () => {
  it("repairs a connection on Radioso's account with Radioso's key after the workspace saved a key of its own", async () => {
    const connection = platformConnection();
    const { service, calls, connectionNow } = serviceWith({
      workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } },
      platformRegion: "us",
      platformAllowed: true,
      connection,
      runtime: boundTo(connection),
    });

    const status = await service.connect({ ...agent, actor });

    expect(calls).toEqual(["ensure:platform@us"]);
    expect(connectionNow()).toMatchObject({ account: "platform", vendorAgentId: "agent_platform" });
    expect(status.vendorAccount).toBe("platform");
  });

  it("keeps a connection on the workspace's account there when the workspace removed its key, asking for the key", async () => {
    const connection = workspaceConnection();
    const { service, calls } = serviceWith({ platformRegion: "us", platformAllowed: true, connection, runtime: boundTo(connection) });

    expect(await failureOf(service.connect({ ...agent, actor }))).toBe("vendor_key_missing");
    expect(calls).toEqual([]);
  });

  it("checks the key a bound connection runs on when voice goes on again: Radioso's for a connection on its account", async () => {
    const connection = platformConnection();
    const { service, calls } = serviceWith({
      workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } },
      platformRegion: "us",
      platformAllowed: true,
      connection,
      runtime: boundTo(connection),
    });

    const status = await service.switchChannel({ ...agent, actor, enabled: true });

    expect(calls).toEqual(["locate:platform"]);
    expect(status).toMatchObject({ enabled: true, vendorAccount: "platform" });
  });

  it("does not turn voice on for a connection on Radioso's account once the deployment no longer reaches it", async () => {
    const connection = platformConnection();
    const { service } = serviceWith({ platformRegion: null, platformAllowed: true, connection, runtime: boundTo(connection) });

    expect(await failureOf(service.switchChannel({ ...agent, actor, enabled: true }))).toBe("vendor_failed");
  });

  it("neither repairs nor turns on a connection on Radioso's account once the plan no longer includes voice on it, and says the plan is why", async () => {
    const connection = platformConnection();
    const { service, calls, connectionNow } = serviceWith({
      workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } },
      platformRegion: "us",
      platformAllowed: false,
      connection,
      runtime: boundTo(connection),
    });

    expect(await failureOf(service.connect({ ...agent, actor }))).toBe("platform_unavailable");
    expect(await failureOf(service.switchChannel({ ...agent, actor, enabled: true }))).toBe("platform_unavailable");
    expect(calls).toEqual([]);
    expect(connectionNow()).toEqual(connection);
  });

  it("moves to the workspace's own account when the operator disconnects and turns voice on again", async () => {
    const connection = platformConnection();
    const { service, calls, connectionNow, audit } = serviceWith({
      workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } },
      platformRegion: "us",
      connection,
      runtime: boundTo(connection),
      enabled: true,
    });

    await service.disconnect({ ...agent, actor });
    const status = await service.switchChannel({ ...agent, actor, enabled: true });

    expect(calls).toEqual(["release:platform@us:agent_platform", "locate:workspace", "ensure:workspace@eu"]);
    expect(audit.disconnected).toHaveBeenCalledWith(expect.objectContaining({ vendorAccount: "platform", released: true }));
    expect(connectionNow()).toMatchObject({ account: "workspace", region: "eu" });
    expect(status.vendorAccount).toBe("workspace");
  });

  it("sets the vendor agent's language again with the key of the account it lives on", async () => {
    const connection = platformConnection();
    const { service, calls, provisioner } = serviceWith({
      workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } },
      platformRegion: "us",
      connection,
      runtime: boundTo(connection),
    });

    await service.syncPrimaryLanguage(agent);

    expect(calls).toEqual(["ensure:platform@us"]);
    expect(provisioner.ensureAgent.mock.calls[0]?.[0].spec.limits).toEqual(PLATFORM_LIMITS);
  });

  it("deletes the vendor agent of a deleted agent from the account it lives on", async () => {
    const connection = platformConnection();
    const { service, calls, audit } = serviceWith({ platformRegion: "us", connection, runtime: boundTo(connection) });

    await service.releaseForDeletedAgent(agent);
    await vi.waitFor(() => expect(audit.disconnected).toHaveBeenCalled());

    expect(calls).toEqual(["release:platform@us:agent_platform"]);
    expect(audit.disconnected).toHaveBeenCalledWith(expect.objectContaining({ vendorAccount: "platform", cause: "agent_deleted", released: true }));
  });
});

describe("voice runtime connection: the account the Voice card shows", () => {
  it("names the account a connection runs on without asking the platform policy", async () => {
    const connection = platformConnection();
    const { service, platform } = serviceWith({ connection, runtime: boundTo(connection) });

    await expect(service.status(agent)).resolves.toMatchObject({ state: "connected", vendorAccount: "platform" });
    expect(platform.mayConnect).not.toHaveBeenCalled();
  });

  it("names the workspace's own account for a vendor agent bound by hand", async () => {
    const { service } = serviceWith({ runtime: { vendor: "elevenlabs", agentId: "agent_by_hand", region: "eu" }, platformRegion: "us", platformAllowed: true });

    await expect(service.status(agent)).resolves.toMatchObject({ state: "connected_externally", vendorAccount: "workspace" });
  });

  it("names the account turning voice on would connect when nothing is bound", async () => {
    const withKey = serviceWith({ workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } }, platformRegion: "us", platformAllowed: true });
    const withoutKey = serviceWith({ platformRegion: "us", platformAllowed: true });
    const notAllowed = serviceWith({ platformRegion: "us", platformAllowed: false });

    await expect(withKey.service.status(agent)).resolves.toMatchObject({ state: "not_connected", vendorAccount: "workspace" });
    await expect(withoutKey.service.status(agent)).resolves.toMatchObject({ state: "not_connected", vendorAccount: "platform" });
    await expect(notAllowed.service.status(agent)).resolves.toMatchObject({ state: "not_connected", vendorAccount: "workspace" });
  });

  it("names the workspace's account, with a warning, when the platform policy cannot be read", async () => {
    const { service, logger } = serviceWith({ platformRegion: "us", policyError: new TypeError("policy store down") });

    await expect(service.status(agent)).resolves.toMatchObject({ state: "not_connected", vendorAccount: "workspace" });
    expect(logger.warn).toHaveBeenCalledWith(
      { workspaceId, vendor: "elevenlabs", errorClass: "TypeError" },
      "Voice account turning voice on would connect could not be read; showing the workspace's",
    );
  });

  it("keeps a committed Disconnect and switch-off as they ended when the platform policy cannot be read afterwards", async () => {
    const connection = platformConnection();
    const disconnecting = serviceWith({ platformRegion: "us", policyError: new TypeError("policy store down"), connection, runtime: boundTo(connection), enabled: true });
    const switching = serviceWith({ platformRegion: "us", policyError: new TypeError("policy store down"), runtime: null });

    await expect(disconnecting.service.disconnect({ ...agent, actor })).resolves.toMatchObject({ vendorAgentLeft: false, vendorAccount: "workspace" });
    await expect(switching.service.switchChannel({ ...agent, actor, enabled: false })).resolves.toMatchObject({ enabled: false });

    expect(disconnecting.metrics.incrementCounter.mock.calls.map(([, counter]) => counter.labels)).toEqual([
      { vendor: "elevenlabs", operation: "disconnect", outcome: "released", account: "platform" },
    ]);
    expect(switching.metrics.incrementCounter.mock.calls.map(([, counter]) => counter.labels)).toEqual([
      { vendor: "elevenlabs", operation: "channel_off", outcome: "switched", account: "none" },
    ]);
  });
});

describe("voice runtime connection: a deleted workspace's vendor agents on Radioso's account", () => {
  const releaseWith = (setup: { platformRegion?: "us" | null; releaseError?: Error } = {}) => {
    const releaseAgent = vi.fn<VoiceRuntimeProvisioner["releaseAgent"]>(async () => {
      if (setup.releaseError) throw setup.releaseError;
    });
    const metrics = { incrementCounter: vi.fn() };
    const logger = { info: vi.fn(), warn: vi.fn() };
    const release = releaseVendorAgentsOfDeletedWorkspaces({
      platform: { accountFor: async () => (setup.platformRegion === null ? null : { credential: { apiKey: PLATFORM_KEY }, region: setup.platformRegion ?? "us" }) },
      provisioners: { elevenlabs: { releaseAgent } },
      metrics,
      logger,
    });
    return { release, releaseAgent, metrics, logger };
  };
  const held = [platformConnection(), platformConnection({ agentId: "agent-2", vendorAgentId: "agent_platform_2", region: "eu" })];
  const labelsOf = (metrics: { incrementCounter: ReturnType<typeof vi.fn> }) => metrics.incrementCounter.mock.calls.map(([, counter]) => (counter as { labels: unknown }).labels);

  it("deletes each with Radioso's key in the region it lives in, and counts it released", async () => {
    const { release, releaseAgent, metrics } = releaseWith();

    await release(held);

    expect(releaseAgent.mock.calls.map(([input]) => input)).toEqual([
      { region: "us", credential: { apiKey: PLATFORM_KEY }, vendorAgentId: "agent_platform" },
      { region: "eu", credential: { apiKey: PLATFORM_KEY }, vendorAgentId: "agent_platform_2" },
    ]);
    expect(labelsOf(metrics)).toEqual([
      { vendor: "elevenlabs", operation: "workspace_deleted", outcome: "released", account: "platform" },
      { vendor: "elevenlabs", operation: "workspace_deleted", outcome: "released", account: "platform" },
    ]);
  });

  it("names each vendor agent it leaves behind, without rejecting, when the vendor refuses or the account is out of reach", async () => {
    const refused = releaseWith({ releaseError: new VoiceVendorRequestError("refused", 500) });
    const unreachable = releaseWith({ platformRegion: null });

    await expect(refused.release(held.slice(0, 1))).resolves.toBeUndefined();
    await expect(unreachable.release(held.slice(0, 1))).resolves.toBeUndefined();

    for (const { logger, metrics } of [refused, unreachable]) {
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId, agentId, vendor: "elevenlabs", account: "platform", vendorAgentId: "agent_platform", operation: "workspace_deleted", outcome: "vendor_agent_left" }),
        "Voice vendor agent on Radioso's account left at the vendor after its workspace was deleted",
      );
      expect(labelsOf(metrics)).toEqual([{ vendor: "elevenlabs", operation: "workspace_deleted", outcome: "vendor_agent_left", account: "platform" }]);
    }
    expect(unreachable.releaseAgent).not.toHaveBeenCalled();
  });
});
