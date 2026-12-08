import { describe, expect, it, vi } from "vitest";

import { agentAccountReaderOver, runtimeCredentialCheckOver, type VoiceRuntimeConnection } from "../../src/modules/voiceChannel/public.js";

const connection = (channelCredential: VoiceRuntimeConnection["channelCredential"]): VoiceRuntimeConnection => ({
  workspaceId: "workspace-1",
  agentId: "agent-1",
  vendor: "elevenlabs",
  account: "workspace",
  region: "us",
  vendorAgentId: "vendor-agent-1",
  channelCredential,
});

const credential = { workspaceId: "workspace-1", agentId: "agent-1", credentialId: "grant-1" };

describe("runtimeCredentialCheckOver (#1526)", () => {
  it("names the credential the agent's maintained vendor agent holds, looked up by the agent", async () => {
    const find = vi.fn().mockResolvedValue(connection({ id: "grant-1", fingerprint: "fp" }));

    await expect(runtimeCredentialCheckOver({ find }).isRuntimeCredential(credential)).resolves.toBe(true);
    expect(find).toHaveBeenCalledWith({ workspaceId: "workspace-1", agentId: "agent-1" });
  });

  it("names no other credential: another id, a connection without one, or no connection", async () => {
    const check = (found: VoiceRuntimeConnection | null) => runtimeCredentialCheckOver({ find: async () => found }).isRuntimeCredential(credential);

    await expect(check(connection({ id: "grant-2", fingerprint: "fp" }))).resolves.toBe(false);
    await expect(check(connection(null))).resolves.toBe(false);
    await expect(check(null)).resolves.toBe(false);
  });
});

describe("agentAccountReaderOver", () => {
  it("names the vendor account an agent's connection records, and none without a connection", async () => {
    const find = vi.fn().mockResolvedValue({ ...connection(null), account: "platform" });

    await expect(agentAccountReaderOver({ find }).vendorAccountOf({ workspaceId: "workspace-1", agentId: "agent-1" })).resolves.toBe("platform");
    expect(find).toHaveBeenCalledWith({ workspaceId: "workspace-1", agentId: "agent-1" });
    await expect(agentAccountReaderOver({ find: async () => null }).vendorAccountOf({ workspaceId: "workspace-1", agentId: "agent-1" })).resolves.toBeNull();
  });
});
