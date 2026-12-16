import { expect, test, type Page } from "@playwright/test";

import { installDashboardApiMocks, nowIso, seedDashboardStorage, workspaceId, workspaceKey } from "./dashboard-fixtures";

const salesAgentId = "4b0f7c52-8d0e-4e55-9b1f-1a2c3d4e5f60";
const quietAgentId = "9e8d7c6b-5a49-4382-a716-151413121110";

// A reply from a non-default agent, so a link tagged with the default agent's name, or with the
// generic "assistant", would show the bug: every agent's links carried the same name.
const openReplyFrom = async (page: Page, agent: { id: string; name: string; assistantLinkUtmEnabled: boolean }) => {
  const conversationId = `conversation-${agent.id}`;
  const conversation = {
    id: conversationId,
    agentId: agent.id,
    agentName: agent.name,
    agentInternalName: null,
    sourceChannel: "website_embed",
    sourceOrigin: "https://shop.example",
    entryPageUrl: null,
    channelContext: null,
    anonymousSessionId: "visitor-session-1",
    createdAt: nowIso,
    updatedAt: nowIso,
    messageCount: 2,
    userMessageCount: 1,
    assistantMessageCount: 1,
    preview: "Where are the opening hours?",
  };
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {
    extraAgents: [{ settings: agent }],
    historyItems: {
      items: [{ kind: "chat", id: conversationId, sortAt: nowIso, conversation }],
      total: 1,
      nextCursor: null,
      hasMore: false,
    },
    conversationDetail: {
      ...conversation,
      conversationId,
      workspaceId,
      messagesTotal: 2,
      messageWindowOffset: 0,
      messageWindowLimit: 50,
      hasOlderMessages: false,
      nextCursor: null,
      messages: [
        { id: "user-message-hours", role: "user" as const, source: "customer" as const, content: "Where are the opening hours?", createdAt: nowIso },
        { id: "assistant-message-hours", role: "assistant" as const, source: "ai_agent" as const, content: "See [our hours](https://shop.example/hours).", createdAt: nowIso },
      ],
    },
  });

  await page.goto(`/w/${workspaceKey}/activity?tab=all`);
  // Links stay untagged until the agent is read, so wait for the read before judging an untagged link.
  const agentRead = page.waitForResponse((response) =>
    response.request().method() === "GET" && new URL(response.url()).pathname.endsWith(`/agents/${agent.id}`));
  await page.getByRole("button", { name: /Where are the opening hours\?/ }).click();
  await agentRead;
  return page.getByLabel("Response", { exact: true }).getByRole("link", { name: "our hours" });
};

test("a reply link in the reading pane carries the name of the agent that wrote it", async ({ page }) => {
  const link = await openReplyFrom(page, { id: salesAgentId, name: "Sales Desk", assistantLinkUtmEnabled: true });

  await expect(link).toHaveAttribute("href", "https://shop.example/hours?utm_source=radioso&utm_medium=sales_desk_agent");
});

test("a reply link in the reading pane stays untagged when its agent has link tagging off", async ({ page }) => {
  const link = await openReplyFrom(page, { id: quietAgentId, name: "Quiet Desk", assistantLinkUtmEnabled: false });

  await expect(link).toHaveAttribute("href", "https://shop.example/hours");
});
