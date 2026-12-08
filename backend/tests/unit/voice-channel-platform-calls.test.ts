import { describe, expect, it, vi } from "vitest";

import type { AgentVoiceSettings } from "../../src/modules/agents/public.js";
import type {
  VoicePlatformAccounts,
  VoiceRuntimeConnection,
  VoiceSessionStarter,
  VoiceSessionStartRegistry,
  VoiceVendorCredentialReading,
} from "../../src/modules/voiceChannel/domain.js";
import { VoiceSessionStartService } from "../../src/modules/voiceChannel/public.js";

const workspaceId = "6d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const agentId = "7e2d3c4b-5f6a-4b7c-9d8e-0f1a2b3c4d5e";
const visitor = { publicSessionId: "8f3e4d5c-6a7b-4c8d-8e9f-1a2b3c4d5e6f", visitorKey: null };
const WORKSPACE_KEY = "xi-workspace-key";
const PLATFORM_KEY = "xi-platform-key";

const voiceBoundTo = (vendorAgentId: string, region: VoiceRuntimeConnection["region"]): AgentVoiceSettings => ({
  enabled: true,
  bridgeLines: {},
  fallbackLine: {},
  runtime: { vendor: "elevenlabs", agentId: vendorAgentId, region },
});

const connectionOn = (account: "workspace" | "platform"): VoiceRuntimeConnection => ({
  workspaceId,
  agentId,
  vendor: "elevenlabs",
  account,
  region: account === "platform" ? "us" : "eu",
  vendorAgentId: account === "platform" ? "agent_platform" : "agent_workspace",
  channelCredential: { id: "cred-1", fingerprint: "fp-1" },
});

const startServiceWith = (setup: {
  connection: VoiceRuntimeConnection | null;
  voice?: AgentVoiceSettings;
  workspaceKey?: VoiceVendorCredentialReading;
  platformRegion?: "us" | null;
  callAllowed?: boolean | Error;
  planAllows?: boolean;
}) => {
  const startSession = vi.fn<VoiceSessionStarter["startSession"]>(async () => ({ signedUrl: "wss://vendor.example/session" }));
  const register = vi.fn<VoiceSessionStartRegistry["register"]>(async () => undefined);
  const workspaceKey = setup.workspaceKey ?? { kind: "missing" };
  const platform = {
    accountFor: vi.fn<VoicePlatformAccounts["accountFor"]>(async () =>
      setup.platformRegion === null ? null : { credential: { apiKey: PLATFORM_KEY }, region: setup.platformRegion ?? "us" }),
    mayConnect: vi.fn<VoicePlatformAccounts["mayConnect"]>(async () => setup.planAllows ?? true),
    mayStartCall: vi.fn<VoicePlatformAccounts["mayStartCall"]>(async () => {
      if (setup.callAllowed instanceof Error) throw setup.callAllowed;
      return setup.callAllowed ?? true;
    }),
  };
  const metrics = { incrementCounter: vi.fn() };
  const logger = { info: vi.fn(), warn: vi.fn() };
  const voice = setup.voice ?? (setup.connection
    ? voiceBoundTo(setup.connection.vendorAgentId, setup.connection.region)
    : voiceBoundTo("agent_by_hand", "eu"));
  const service = new VoiceSessionStartService({
    agents: { findVoiceProfile: async () => ({ voice, defaultLocale: "en" }) },
    publication: { isPublished: async () => true },
    credentials: {
      read: async () => workspaceKey,
      presence: async () => (workspaceKey.kind === "present" ? "stored" : workspaceKey.kind),
    },
    platform,
    starters: { elevenlabs: { startSession } },
    starts: { register },
    connections: { find: async () => setup.connection },
    greetings: { greetingFor: async () => null },
    sessionLanguages: { elevenlabs: { languageFor: async () => ({ outcome: "default" }) } },
    newSessionKey: () => "9a4f5e6d-7b8c-4d9e-8f0a-2b3c4d5e6f7a",
    metrics,
    logger,
  });
  const startOutcomes = () => metrics.incrementCounter.mock.calls
    .filter(([name]) => name === "voice_session_start_total")
    .map(([, options]) => (options as { labels: Record<string, string> }).labels);
  return { service, startSession, register, platform, metrics, logger, startOutcomes };
};

describe("voice session start on Radioso's vendor account", () => {
  it("opens a session on a connection on Radioso's account with Radioso's key, and records the account with the session", async () => {
    const { service, startSession, register, platform, startOutcomes } = startServiceWith({
      connection: connectionOn("platform"),
      workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } },
    });

    const result = await service.start({ workspaceId, agentId, visitor });

    expect(result.kind).toBe("started");
    expect(platform.mayStartCall).toHaveBeenCalledWith({ workspaceId });
    expect(startSession).toHaveBeenCalledWith({ vendorAgentId: "agent_platform", region: "us", credential: { apiKey: PLATFORM_KEY } });
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ vendorAgent: { agentId: "agent_platform", region: "us", account: "platform" } }));
    expect(startOutcomes()).toEqual([{ vendor: "elevenlabs", surface: "website_embed", outcome: "started", account: "platform" }]);
  });

  it("answers as unavailable, asking nothing of the vendor, when the account's allowance cannot pay for the call", async () => {
    const { service, startSession, register, startOutcomes } = startServiceWith({ connection: connectionOn("platform"), callAllowed: false });

    await expect(service.start({ workspaceId, agentId, visitor })).resolves.toEqual({ kind: "unavailable" });
    expect(register).not.toHaveBeenCalled();
    expect(startSession).not.toHaveBeenCalled();
    expect(startOutcomes()).toEqual([{ vendor: "elevenlabs", surface: "website_embed", outcome: "allowance_out", account: "platform" }]);
  });

  it("fails the start, asking nothing of the vendor, when the allowance cannot be read", async () => {
    const { service, startSession } = startServiceWith({ connection: connectionOn("platform"), callAllowed: new Error("ledger down") });

    await expect(service.start({ workspaceId, agentId, visitor })).resolves.toEqual({ kind: "failed" });
    expect(startSession).not.toHaveBeenCalled();
  });

  it("fails the start when the deployment no longer reaches Radioso's account", async () => {
    const { service, startSession, startOutcomes } = startServiceWith({ connection: connectionOn("platform"), platformRegion: null });

    await expect(service.start({ workspaceId, agentId, visitor })).resolves.toEqual({ kind: "failed" });
    expect(startSession).not.toHaveBeenCalled();
    expect(startOutcomes()).toEqual([{ vendor: "elevenlabs", surface: "website_embed", outcome: "credential_missing", account: "platform" }]);
  });

  it("opens a session on a connection on the workspace's account with the workspace's key, never asking about the allowance", async () => {
    const { service, startSession, register, platform } = startServiceWith({
      connection: connectionOn("workspace"),
      workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } },
    });

    await service.start({ workspaceId, agentId, visitor });

    expect(platform.mayStartCall).not.toHaveBeenCalled();
    expect(startSession).toHaveBeenCalledWith(expect.objectContaining({ credential: { apiKey: WORKSPACE_KEY } }));
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ vendorAgent: expect.objectContaining({ account: "workspace" }) }));
  });

  it("opens a session on a vendor agent bound by hand with the workspace's key", async () => {
    const { service, startSession, register } = startServiceWith({
      connection: null,
      workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } },
    });

    await service.start({ workspaceId, agentId, visitor });

    expect(startSession).toHaveBeenCalledWith(expect.objectContaining({ vendorAgentId: "agent_by_hand", credential: { apiKey: WORKSPACE_KEY } }));
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ vendorAgent: expect.objectContaining({ account: "workspace" }) }));
  });
});

describe("voice readiness on Radioso's vendor account", () => {
  it("needs no workspace key for an agent connected on Radioso's account", async () => {
    const connection = connectionOn("platform");
    const { service } = startServiceWith({ connection });

    await expect(service.readiness({ workspaceId, agentId, voice: voiceBoundTo(connection.vendorAgentId, connection.region) }))
      .resolves.toEqual({ ready: true, missing: null });
  });

  it("names Radioso's account, never a key to store, when that account cannot take the agent's calls now", async () => {
    const connection = connectionOn("platform");
    const voice = voiceBoundTo(connection.vendorAgentId, connection.region);
    const unreachable = startServiceWith({ connection, platformRegion: null });
    const lapsed = startServiceWith({ connection, planAllows: false });
    const spent = startServiceWith({ connection, callAllowed: false });

    for (const { service } of [unreachable, lapsed, spent]) {
      await expect(service.readiness({ workspaceId, agentId, voice })).resolves.toEqual({ ready: false, missing: "platform_account" });
    }
    expect(lapsed.platform.mayConnect).toHaveBeenCalledWith({ workspaceId });
    expect(spent.platform.mayStartCall).toHaveBeenCalledWith({ workspaceId });
  });

  it("still needs the workspace's key for an agent connected on the workspace's account", async () => {
    const connection = connectionOn("workspace");
    const { service } = startServiceWith({ connection });

    await expect(service.readiness({ workspaceId, agentId, voice: voiceBoundTo(connection.vendorAgentId, connection.region) }))
      .resolves.toEqual({ ready: false, missing: "vendor_key" });
  });
});
