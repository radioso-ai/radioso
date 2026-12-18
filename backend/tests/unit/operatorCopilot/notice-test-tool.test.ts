import { describe, expect, it, vi } from "vitest";

import { filterCopilotToolCatalog } from "../../../src/modules/operatorCopilot/catalog.js";
import { OperatorMcpCatalogService } from "../../../src/modules/operatorCopilot/mcpCatalog.js";
import { operatorMcpToolSchemas } from "../../../src/modules/operatorCopilot/mcpToolSchema.js";
import { operatorMcpDispositions } from "../../../src/modules/operatorCopilot/operatorMcpDisposition.js";
import { AppError } from "../../../src/shared/domain/errors.js";
import { createNoticeTestCopilotTools, type CopilotNoticeTestPort } from "../../../src/modules/operatorCopilot/tools/noticeTest.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_AGENT_ID = "55555555-5555-4555-8555-555555555555";
const DUPLICATE_AGENT_ID = "66666666-6666-4666-8666-666666666666";
const SENT = {
  requestId: "33333333-3333-4333-8333-333333333333",
  deliveries: [{ channel: "email" as const, recipientEmail: "maya@stillwater.example", webhookHost: null, outcome: "sent" as const }],
  mailDispatched: true,
};

const context = (agentId: string | null, surface: "dashboard" | "mcp" = "dashboard") => ({
  workspaceId: WORKSPACE_ID,
  accountId: "account-1",
  operatorUserId: "operator-1",
  surface,
  currentAuthorization: { hasAllPermissions: vi.fn(async () => true) },
  pageContext: { view: surface === "mcp" ? null : ("other" as const), agentId, conversationId: null, selection: null, entities: [] },
});

const setup = (send: CopilotNoticeTestPort["send"] = async () => SENT) => {
  const sendSpy = vi.fn(send);
  const get = vi.fn(async () => ({ id: AGENT_ID }));
  const listExisting = vi.fn(async () => [
    { id: AGENT_ID, name: "Mira" },
    { id: OTHER_AGENT_ID, name: "Billing" },
    { id: DUPLICATE_AGENT_ID, name: "Billing" },
  ] as never);
  const [descriptor] = createNoticeTestCopilotTools({ agentService: { get, listExisting }, noticeTests: { send: sendSpy } });
  const invoke = async (input: unknown, agentId: string | null = null, surface: "dashboard" | "mcp" = "dashboard") => {
    const parsed = descriptor.inputSchema.parse(input);
    return descriptor.outputSchema.parse(await descriptor.createTool(context(agentId, surface)).invoke(parsed, {} as never));
  };
  return { descriptor, invoke, send: sendSpy, get };
};

describe("send_test_notice", () => {
  it("is an act gated on the permission of the route it mirrors, costing no verification budget", () => {
    const { descriptor } = setup();

    expect(descriptor).toMatchObject({ name: "send_test_notice", shape: "act", requiredPermissions: ["workspace.agents.manage"] });
    expect(descriptor.verificationCost({})).toBe(0);
    expect(filterCopilotToolCatalog([descriptor], new Set(["workspace.agents.manage"])).map(({ name }) => name)).toEqual(["send_test_notice"]);
    expect(filterCopilotToolCatalog([descriptor], new Set(["workspace.agents.read"]))).toEqual([]);
  });

  it("maps the page's agent and the operator onto the service, with no skill by default", async () => {
    const { invoke, send, get } = setup();

    const output = await invoke({}, AGENT_ID);

    expect(output).toEqual(SENT);
    expect(get).toHaveBeenCalledWith(WORKSPACE_ID, AGENT_ID);
    expect(send).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID, agentId: AGENT_ID, skillName: null, accountId: "account-1", actorUserId: "operator-1",
    });
  });

  it("passes a named skill and prefers an explicit agent id over the page's", async () => {
    const { invoke, send } = setup();

    await invoke({ agentId: OTHER_AGENT_ID, skillName: "notify_bookings" }, AGENT_ID);

    expect(send).toHaveBeenCalledWith(expect.objectContaining({ agentId: OTHER_AGENT_ID, skillName: "notify_bookings" }));
  });

  it("resolves an agent name, and refuses one that matches none or several instead of guessing", async () => {
    const { invoke, send } = setup();

    await invoke({ agentName: " mira " });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ agentId: AGENT_ID }));

    await expect(invoke({ agentName: "Nobody" })).rejects.toMatchObject({ statusCode: 400 });
    await expect(invoke({ agentName: "Billing" })).rejects.toMatchObject({ statusCode: 400 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("needs an agent: neither a page nor an argument names one", async () => {
    const { invoke, send } = setup();

    await expect(invoke({})).rejects.toMatchObject({ statusCode: 400 });
    expect(send).not.toHaveBeenCalled();
  });

  it("lets the service's typed refusals through unchanged", async () => {
    const { invoke } = setup(async () => { throw new AppError(429, "test_notice_limit", "limit", { resetsAt: "2026-12-19T00:00:00.000Z" }); });

    await expect(invoke({}, AGENT_ID)).rejects.toMatchObject({ code: "test_notice_limit", statusCode: 429 });
  });

  it("takes no address or URL, so a model has nowhere to put one", () => {
    const { descriptor } = setup();

    expect(() => descriptor.inputSchema.parse({ email: "someone@else.example" })).toThrow();
    expect(() => descriptor.inputSchema.parse({ url: "https://hooks.example/in" })).toThrow();
  });

  it("advertises object-rooted schemas and a description well under the MCP cap", () => {
    const { descriptor } = setup();
    const { inputSchema, outputSchema } = operatorMcpToolSchemas(descriptor);

    expect(inputSchema.type).toBe("object");
    expect(outputSchema?.type).toBe("object");
    expect(descriptor.description.length).toBeLessThan(2048);
  });
});

describe("send_test_notice over operator MCP", () => {
  it("is excluded with a reason, so no client can call it under any scope", async () => {
    expect(operatorMcpDispositions.send_test_notice).toMatchObject({ status: "excluded", reason: expect.stringContaining("retry") });
    const tool = setup();
    const catalog = new OperatorMcpCatalogService([{ ...tool.descriptor, mcpDisposition: operatorMcpDispositions.send_test_notice }]);

    await expect(catalog.invoke({
      name: "send_test_notice",
      arguments: { agentId: AGENT_ID },
      context: context(null, "mcp"),
      scopes: new Set(["operator:read", "operator:act", "operator:write"]) as never,
      signal: AbortSignal.timeout(1_000),
    })).rejects.toBeDefined();
    expect(tool.send).not.toHaveBeenCalled();
  });
});
