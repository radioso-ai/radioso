import { describe, expect, it, vi } from "vitest";

import { agentAccountReaderOver, runtimeCredentialCheckOver, type VoiceRuntimeConnection } from "../../src/modules/voiceChannel/public.js";
import type { VoiceRuntimeBinding } from "../../src/modules/voiceChannel/domain.js";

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
  const agent = { workspaceId: "workspace-1", agentId: "agent-1" };
  const maintained = { vendor: "elevenlabs" as const, agentId: "vendor-agent-1", region: "us" as const };
  const readerWith = (runtime: VoiceRuntimeBinding | null, found: VoiceRuntimeConnection | null) => {
    const find = vi.fn(async () => found);
    const findRuntime = vi.fn(async () => runtime);
    return { reader: agentAccountReaderOver({ connections: { find }, runtimes: { findRuntime } }), find, findRuntime };
  };

  it("names the account of the connection Radioso maintains for the agent's bound runtime", async () => {
    const { reader, find, findRuntime } = readerWith(maintained, { ...connection(null), account: "platform" });

    await expect(reader.vendorAccountOf(agent)).resolves.toBe("platform");
    expect(find).toHaveBeenCalledWith(agent);
    expect(findRuntime).toHaveBeenCalledWith(agent);
  });

  it("names the workspace's own account for a runtime bound by hand, whatever account a connection left behind records", async () => {
    const { reader } = readerWith({ ...maintained, agentId: "agent_set_up_by_hand" }, { ...connection(null), account: "platform" });

    await expect(reader.vendorAccountOf(agent)).resolves.toBe("workspace");
  });

  it("names no account when no runtime is bound, though a connection is still recorded", async () => {
    await expect(readerWith(null, { ...connection(null), account: "platform" }).reader.vendorAccountOf(agent)).resolves.toBeNull();
    await expect(readerWith(null, null).reader.vendorAccountOf(agent)).resolves.toBeNull();
  });
});
