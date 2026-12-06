import type { Page } from "@playwright/test";

import type { components } from "../../../typescript-sdk/src/generated/types";
import { defaultAgentId, nowIso, workspaceId } from "./dashboard-fixtures";

// The public chat as the backend serves it, shared by the reply-block specs.

export type ReplyBlock = components["schemas"]["ReplyBlock"];

export const publicToken = "public-token-reply-blocks";
export const conversationId = "conversation-reply-blocks";
const theme = { brand: "#14532d", brandText: "#f0fdf4", surface: "#ffffff", text: "#0f172a" };

export const conversationMessages = (question: string, answer: string, blocks: ReplyBlock[]) => [
  { id: "user-message-1", role: "user" as const, source: "customer" as const, content: question, createdAt: nowIso },
  { id: "assistant-message-1", role: "assistant" as const, source: "ai_agent" as const, content: answer, createdAt: nowIso, blocks },
];

/** The public chat as the backend serves it: one question, answered with blocks, then read back. */
export const mockPublicChat = async (page: Page, reply: { question: string; answer: string; blocks: ReplyBlock[] }) => {
  const sentBodies: Array<Record<string, unknown>> = [];
  let answered = false;
  const conversationList = () => ({
    workspaceName: "Trail Books",
    assistantAvatarUrl: null,
    assistantLinkUtmEnabled: false,
    citationDisplayEnabled: true,
    theme,
    branding: { hidePoweredBy: false, privacyPolicyUrl: null },
    intakeActions: [],
    assistantBootstrapActive: false,
    conversations: answered
      ? [{
          id: conversationId, agentId: defaultAgentId, agentName: "Wren", agentInternalName: null,
          sourceChannel: "anonymous", callerKind: "human", sourceOrigin: null, channelContext: null,
          anonymousSessionId: null, entryPageUrl: null, visitorCountry: null, title: null,
          createdAt: nowIso, updatedAt: nowIso, messageCount: 2, userMessageCount: 1, assistantMessageCount: 1,
          preview: reply.question,
        }]
      : [],
    total: answered ? 1 : 0,
    nextCursor: null,
    hasMore: false,
  });
  await page.route(`**/backend/api/v1/public/chat/${publicToken}**`, async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname.endsWith("/sessions") && request.method() === "POST") {
      await route.fulfill({
        json: {
          agentId: defaultAgentId, agentName: "Wren", assistantLinkUtmEnabled: false, workspaceName: "Trail Books",
          publicChatToken: publicToken, publicSessionId: "11111111-1111-4111-8111-111111111111",
          publicSessionToken: "public-session-token", resumeToken: "resume-token", assistantBootstrapActive: false,
          assistantAvatarUrl: null, theme, branding: { hidePoweredBy: false, privacyPolicyUrl: null }, intakeActions: [],
        },
      });
      return;
    }
    if (pathname.includes("/history/")) {
      await route.fulfill({
        json: {
          conversationId, workspaceId, agentId: defaultAgentId, sourceChannel: "anonymous", callerKind: "human",
          sourceOrigin: null, channelContext: null, title: null, createdAt: nowIso, updatedAt: nowIso,
          messageCount: 2, userMessageCount: 1, assistantMessageCount: 1, messagesTotal: 2,
          messageWindowOffset: 0, messageWindowLimit: 10, hasOlderMessages: false, nextCursor: null,
          tailCursor: "assistant-message-1-cursor",
          messages: conversationMessages(reply.question, reply.answer, reply.blocks),
        },
      });
      return;
    }
    if (pathname.includes("/tail/")) {
      await route.fulfill({ json: { messages: [], cursor: null } });
      return;
    }
    if (request.method() === "GET") {
      await route.fulfill({ json: conversationList() });
      return;
    }
    await route.continue();
  });
  await page.route(`**/api/public/chat/${publicToken}`, async (route) => {
    sentBodies.push(JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>);
    answered = true;
    const done = { conversationId, assistantMessageId: "assistant-message-1", answer: reply.answer, blocks: reply.blocks };
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: [
        `event: conversation\ndata: ${JSON.stringify({ conversationId })}\n\n`,
        `event: chunk\ndata: ${JSON.stringify({ text: reply.answer })}\n\n`,
        ...reply.blocks.map((block) =>
          `event: block\ndata: ${JSON.stringify({ conversationId, assistantMessageId: done.assistantMessageId, block })}\n\n`),
        `event: done\ndata: ${JSON.stringify(done)}\n\n`,
      ].join(""),
    });
  });
  return { sentBodies };
};

export const ask = async (page: Page, question: string) => {
  await page.getByPlaceholder("Ask a question...").fill(question);
  await page.getByRole("button", { name: "Send message" }).click();
};
