import { describe, expect, it, vi } from "vitest";

import type {
  VoicePlatformAccounts,
  VoiceRecordingErasureClaim,
  VoiceRecordingErasureItem,
  VoiceRecordingRef,
  VoiceRecordingSource,
  VoiceRecordingStore,
  VoiceVendorCredentialReading,
} from "../../src/modules/voiceChannel/domain.js";
import { VoiceRecordingErasureDrain, VoiceRecordingService } from "../../src/modules/voiceChannel/public.js";

const workspaceId = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const agentId = "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a";
const conversationId = "3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b";
const WORKSPACE_KEY = "xi-workspace-key";
const PLATFORM_KEY = "xi-platform-key";
const vendorConversationId = "conv_platform_0001";

const platformAccounts = (region: "us" | null = "us"): Pick<VoicePlatformAccounts, "accountFor"> => ({
  accountFor: vi.fn(async () => (region ? { credential: { apiKey: PLATFORM_KEY }, region } : null)),
});

const recordingsWith = (setup: {
  account: "workspace" | "platform";
  workspaceKey?: VoiceVendorCredentialReading;
  platformRegion?: "us" | null;
  /** The vendor agent the vendor says the reported conversation ran on. */
  conversationAgentId?: string;
}) => {
  const recording: VoiceRecordingRef = { conversationId, vendor: "elevenlabs", account: setup.account, region: "us", vendorConversationId };
  const store = {
    findReportableSession: vi.fn<VoiceRecordingStore["findReportableSession"]>(async () =>
      ({ vendor: "elevenlabs", vendorAgent: { agentId: "agent_platform", region: "us", account: setup.account } })),
    recordVendorConversation: vi.fn<VoiceRecordingStore["recordVendorConversation"]>(async () => true),
    findRecording: vi.fn<VoiceRecordingStore["findRecording"]>(async () => recording),
    lockRecordedVendors: vi.fn<VoiceRecordingStore["lockRecordedVendors"]>(async () => []),
  };
  const workspaceKey = setup.workspaceKey ?? { kind: "missing" };
  const metrics = { incrementCounter: vi.fn() };
  const source = {
    describeConversation: vi.fn<VoiceRecordingSource["describeConversation"]>(async () => ({ vendorAgentId: setup.conversationAgentId ?? "agent_platform" })),
    fetchRecording: vi.fn<VoiceRecordingSource["fetchRecording"]>(async () => ({
      status: 200,
      body: new ReadableStream({ start: (controller) => controller.close() }),
      contentType: "audio/mpeg",
    })),
    deleteRecording: vi.fn<VoiceRecordingSource["deleteRecording"]>(async () => "deleted"),
  };
  const service = new VoiceRecordingService({
    recordings: store,
    credentials: {
      read: async () => workspaceKey,
      presence: async () => (workspaceKey.kind === "present" ? "stored" : workspaceKey.kind),
    },
    platform: platformAccounts(setup.platformRegion === undefined ? "us" : setup.platformRegion),
    sources: { elevenlabs: source },
    audit: { played: async () => undefined },
    metrics,
    logger: { warn: vi.fn() },
  });
  return { service, source, store, metrics };
};

describe("voice recordings on Radioso's vendor account", () => {
  it("checks a reported call on Radioso's account with Radioso's key, though the workspace stores none", async () => {
    const { service, source } = recordingsWith({ account: "platform" });

    await expect(service.report({ workspaceId, agentId, sessionKey: "session-1", publicSessionId: "public-1", vendorConversationId }))
      .resolves.toBe("recorded");
    expect(source.describeConversation).toHaveBeenCalledWith({ vendorConversationId, region: "us", credential: { apiKey: PLATFORM_KEY } });
  });

  it("refuses a report naming another tenant's conversation, which Radioso's shared key can read too", async () => {
    const { service, source, store, metrics } = recordingsWith({ account: "platform", conversationAgentId: "agent_platform_other_tenant" });

    await expect(service.report({ workspaceId, agentId, sessionKey: "session-1", publicSessionId: "public-1", vendorConversationId }))
      .resolves.toBe("rejected");
    expect(source.describeConversation).toHaveBeenCalledWith({ vendorConversationId, region: "us", credential: { apiKey: PLATFORM_KEY } });
    expect(store.recordVendorConversation).not.toHaveBeenCalled();
    expect(metrics.incrementCounter).toHaveBeenCalledWith("voice_vendor_conversation_report_total", expect.objectContaining({
      labels: { vendor: "elevenlabs", outcome: "vendor_agent_mismatch" },
    }));
  });

  it("plays a recording on Radioso's account with Radioso's key, whatever key the workspace stores now", async () => {
    const { service, source } = recordingsWith({ account: "platform", workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } } });

    await expect(service.play({ workspaceId, conversationId, actorUserId: null })).resolves.toMatchObject({ kind: "recording" });
    expect(source.fetchRecording).toHaveBeenCalledWith(expect.objectContaining({ credential: { apiKey: PLATFORM_KEY } }));
  });

  it("plays a recording on the workspace's account with the workspace's key", async () => {
    const { service, source } = recordingsWith({ account: "workspace", workspaceKey: { kind: "present", credential: { apiKey: WORKSPACE_KEY } } });

    await expect(service.play({ workspaceId, conversationId, actorUserId: null })).resolves.toMatchObject({ kind: "recording" });
    expect(source.fetchRecording).toHaveBeenCalledWith(expect.objectContaining({ credential: { apiKey: WORKSPACE_KEY } }));
  });

  it("says a recording on Radioso's account is there to play while the deployment reaches the account, with no workspace key", async () => {
    const reachable = recordingsWith({ account: "platform" });
    const unreachable = recordingsWith({ account: "platform", platformRegion: null });

    await expect(reachable.service.availability({ workspaceId, conversationId, sourceChannel: "voice" })).resolves.toBe(true);
    await expect(unreachable.service.availability({ workspaceId, conversationId, sourceChannel: "voice" })).resolves.toBe(false);
  });
});

describe("voice recording erasure on Radioso's vendor account", () => {
  const item = (account: "workspace" | "platform", id: string): VoiceRecordingErasureItem => ({
    id,
    conversationId,
    account,
    region: "us",
    vendorConversationId: `conv_${id}`,
    attempts: 1,
    failureReason: null,
  });
  const drainWith = (setup: { claim: VoiceRecordingErasureClaim; platformRegion?: "us" | null }) => {
    const backlog = {
      hold: vi.fn(async () => null),
      claim: vi.fn(async () => setup.claim),
      remove: vi.fn(async () => undefined),
      keep: vi.fn(async () => undefined),
      postpone: vi.fn(async () => undefined),
      fail: vi.fn(async () => true),
      release: vi.fn(async () => ({ pending: 0, nextAskAt: null, dueNow: false })),
      failExhausted: vi.fn(async () => null),
      overdueErasures: vi.fn(async () => []),
    };
    const source = { deleteRecording: vi.fn<VoiceRecordingSource["deleteRecording"]>(async () => "deleted") };
    const sealer = { open: vi.fn(() => ({ apiKey: WORKSPACE_KEY })) };
    const drain = new VoiceRecordingErasureDrain({
      backlog,
      backlogIn: () => backlog,
      sealer,
      platform: platformAccounts(setup.platformRegion === undefined ? "us" : setup.platformRegion),
      sources: { elevenlabs: source },
      audit: { deleted: vi.fn(async () => undefined), left: vi.fn(async () => undefined) },
      queue: { enqueue: vi.fn(async () => ({ inserted: false as const })) },
      metrics: { incrementCounter: vi.fn() },
      logger: { warn: vi.fn(), info: vi.fn() },
    });
    return { drain, backlog, source, sealer };
  };
  const erasure = (sealedCredential: string | null) => ({ accountId: "acc-1", workspaceId, vendor: "elevenlabs", sealedCredential });

  it("deletes a recording on Radioso's account with Radioso's key, and one on the workspace's account with its sealed key", async () => {
    const { drain, source, backlog } = drainWith({
      claim: { kind: "batch", erasure: erasure("sealed-key"), items: [item("platform", "a"), item("workspace", "b")], givenUp: [] },
    });

    await drain.run("erasure-1", new AbortController().signal);

    const keyOf = (id: string) => source.deleteRecording.mock.calls.find(([input]) => input.vendorConversationId === `conv_${id}`)?.[0].credential.apiKey;
    expect(keyOf("a")).toBe(PLATFORM_KEY);
    expect(keyOf("b")).toBe(WORKSPACE_KEY);
    expect(backlog.remove).toHaveBeenCalledTimes(2);
  });

  it("deletes recordings on Radioso's account when the deletion found no workspace key, never opening one", async () => {
    const { drain, source, sealer } = drainWith({
      claim: { kind: "batch", erasure: erasure(null), items: [item("platform", "a")], givenUp: [] },
    });

    await drain.run("erasure-1", new AbortController().signal);

    expect(source.deleteRecording).toHaveBeenCalledWith(expect.objectContaining({ credential: { apiKey: PLATFORM_KEY } }));
    expect(sealer.open).not.toHaveBeenCalled();
  });

  it("keeps a recording on Radioso's account to ask again when the deployment does not reach the account now", async () => {
    const { drain, source, backlog } = drainWith({
      claim: { kind: "batch", erasure: erasure(null), items: [item("platform", "a")], givenUp: [] },
      platformRegion: null,
    });

    await drain.run("erasure-1", new AbortController().signal);

    expect(source.deleteRecording).not.toHaveBeenCalled();
    expect(backlog.keep).toHaveBeenCalledWith("a", "credential_missing", expect.any(Number));
  });
});
