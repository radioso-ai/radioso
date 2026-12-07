import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";

import { agentChannelChatRateLimiters, agentChannelVoiceRateLimiters } from "../../src/app/http/middleware/agentChannelRateLimiter.js";

const dependencies = (enforceBatch = vi.fn().mockResolvedValue(undefined)) => ({
  env: {
    AGENT_CHANNEL_CHAT_RATE_LIMIT_WINDOW_MS: 60_000,
    AGENT_CHANNEL_CHAT_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: 12,
    AGENT_CHANNEL_CHAT_GRANT_RATE_LIMIT_MAX_ATTEMPTS: 3,
    AGENT_CHANNEL_CHAT_WORKSPACE_RATE_LIMIT_MAX_ATTEMPTS: 9,
  },
  abuseControlService: { enforce: vi.fn(), enforceBatch },
  auditService: { record: vi.fn().mockResolvedValue(undefined) },
});

const run = async (audience: "rest" | "mcp", locals: Record<string, unknown>, enforceBatch = vi.fn().mockResolvedValue(undefined)) => {
  const middlewares = agentChannelChatRateLimiters(dependencies(enforceBatch), audience);
  const req = {} as Request;
  const res = { locals } as Response;
  const next = vi.fn() as unknown as NextFunction;
  for (const middleware of middlewares) {
    await middleware(req, res, next);
    if ((next as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0]) break;
  }
  return { enforceBatch, next };
};

describe("agent channel chat rate limiter", () => {
  it("spends both the per-grant and workspace-global budget for REST agent chat", async () => {
    const { enforceBatch } = await run("rest", {
      agentChannelGrant: { id: "grant-rest", workspaceId: "workspace-1", agentId: "agent-1" },
    });

    expect(enforceBatch).toHaveBeenCalledWith([
      expect.objectContaining({ scope: "agent.channel.chat.grant", subjectKey: "grant:grant-rest" }),
      expect.objectContaining({ scope: "agent.channel.chat.workspace", subjectKey: "workspace:workspace-1:global" }),
    ]);
  });

  it("spends the same two durable budgets for MCP ask using the session-bound grant", async () => {
    const { enforceBatch } = await run("mcp", {
      mcpConversePrincipal: {
        origin: { kind: "grant", grantId: "grant-mcp", grantVersion: "v1" },
        publicSessionId: "session-1",
        workspaceId: "workspace-1",
        agentId: "agent-1",
      },
    });

    expect(enforceBatch).toHaveBeenCalledWith([
      expect.objectContaining({ scope: "agent.channel.chat.grant", subjectKey: "grant:grant-mcp" }),
      expect.objectContaining({ scope: "agent.channel.chat.workspace", subjectKey: "workspace:workspace-1:global" }),
    ]);
  });

  it("charges a walk-in turn to the agent and the calling source, which a caller cannot reset", async () => {
    const { enforceBatch } = await run("mcp", {
      mcpConversePrincipal: {
        origin: { kind: "walk_in", publicId: "ag_0123456789abcdefghijkl" },
        publicSessionId: "session-1",
        workspaceId: "workspace-1",
        agentId: "agent-1",
      },
      preAuthSourceDigest: "digest-1",
    });

    expect(enforceBatch).toHaveBeenCalledWith([
      expect.objectContaining({
        scope: "agent.channel.chat.grant",
        subjectKey: "walkin:ag_0123456789abcdefghijkl:digest-1",
      }),
      expect.objectContaining({ scope: "agent.channel.chat.workspace", subjectKey: "workspace:workspace-1:global" }),
    ]);
  });

  it("keeps charging the same key after the caller exchanges a fresh walk-in session", async () => {
    // Exchanging again is free, so a session-keyed budget would have been free to reset.
    const first = await run("mcp", {
      mcpConversePrincipal: {
        origin: { kind: "walk_in", publicId: "ag_0123456789abcdefghijkl" },
        publicSessionId: "session-1",
        workspaceId: "workspace-1",
        agentId: "agent-1",
      },
      preAuthSourceDigest: "digest-1",
    });
    const second = await run("mcp", {
      mcpConversePrincipal: {
        origin: { kind: "walk_in", publicId: "ag_0123456789abcdefghijkl" },
        publicSessionId: "session-2",
        workspaceId: "workspace-1",
        agentId: "agent-1",
      },
      preAuthSourceDigest: "digest-1",
    });

    const subjectKeyOf = (enforceBatch: ReturnType<typeof vi.fn>) =>
      (enforceBatch.mock.calls[0]?.[0] as { subjectKey: string }[])[0]?.subjectKey;
    expect(subjectKeyOf(second.enforceBatch)).toBe(subjectKeyOf(first.enforceBatch));
  });
});

describe("agent channel voice rate limiter (#1526)", () => {
  const runVoice = async (isRuntimeCredential: boolean) => {
    const enforceBatch = vi.fn().mockResolvedValue(undefined);
    const runtimeCredentials = { isRuntimeCredential: vi.fn().mockResolvedValue(isRuntimeCredential) };
    const [middleware] = agentChannelVoiceRateLimiters(dependencies(enforceBatch), runtimeCredentials);
    const next = vi.fn() as unknown as NextFunction;
    await middleware({} as Request, { locals: { agentChannelGrant: { id: "grant-voice", workspaceId: "workspace-1", agentId: "agent-1" } } } as unknown as Response, next);
    return { enforceBatch, runtimeCredentials, next };
  };

  it("spends only the workspace's own voice budget on the credential Radioso minted for the agent's vendor agent", async () => {
    // Every concurrent call of an agent runs on the one credential its voice runtime holds.
    const { enforceBatch, runtimeCredentials } = await runVoice(true);

    expect(runtimeCredentials.isRuntimeCredential).toHaveBeenCalledWith({ workspaceId: "workspace-1", agentId: "agent-1", credentialId: "grant-voice" });
    expect(enforceBatch).toHaveBeenCalledWith([
      { scope: "agent.channel.voice.workspace", subjectKey: "workspace:workspace-1:voice", limit: 9, windowMs: 60_000 },
    ]);
  });

  it("keeps any other credential on its own budget and the workspace's agent chat budget", async () => {
    // A runtime set up outside Radioso, or any agent-api credential, must not reach the larger voice budget.
    const { enforceBatch } = await runVoice(false);

    expect(enforceBatch).toHaveBeenCalledWith([
      { scope: "agent.channel.chat.grant", subjectKey: "grant:grant-voice", limit: 3, windowMs: 60_000 },
      { scope: "agent.channel.chat.workspace", subjectKey: "workspace:workspace-1:global", limit: 9, windowMs: 60_000 },
    ]);
  });
});
