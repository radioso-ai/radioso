import { expect, test, type Page, type Route } from "@playwright/test";

// The server ends a visitor's event stream every few minutes, with `end` and a `retry:` delay. A
// teammate's reply stored while no stream was open still reaches the visitor: the next stream opens
// with `ready`, and the chat reads the tail. A chat out of view (a tab in the background, or the
// embed's panel closed) opens that next stream when the visitor comes back to it.

const publicToken = "public-token-event-stream";
const conversationId = "11111111-1111-4111-8111-111111111111";
const nowIso = "2026-11-11T10:00:00.000Z";
const question = "Can a person help me with my order?";
const teammateReply = "Hi, Sam here. Let me check your order.";

test.use({
  launchOptions: {
    // The embed journey serves its host page through the test's route, which Chromium treats as a
    // public address; it would otherwise refuse that page the app host on the loopback address.
    args: ["--disable-features=LocalNetworkAccessChecks"],
  },
});

interface MockOptions {
  retryMs: number;
  /** The teammate's reply is stored as this stream is requested, so only that stream's `ready` can find it. */
  replyStoredAtStream?: number;
  /** The first stream answers only once the test releases it. */
  holdFirstStream?: boolean;
}

const mockPublicChat = async (page: Page, options: MockOptions) => {
  let releaseFirstStream = () => {};
  const firstStreamReleased = new Promise<void>((resolve) => {
    releaseFirstStream = resolve;
  });
  const backend = { streamsOpened: 0, tailReads: 0, replyStored: false, releaseFirstStream };
  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, json: body });

  await page.route(`**/backend/api/v1/public/chat/${publicToken}**`, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    if (pathname.endsWith("/sessions") && method === "POST") {
      return json(route, {
        agentId: "22222222-2222-4222-8222-222222222222",
        agentName: "Marta",
        assistantLinkUtmEnabled: true,
        workspaceName: "Acme",
        publicChatToken: publicToken,
        publicSessionId: "33333333-3333-4333-8333-333333333333",
        publicSessionToken: "public-session-token",
        expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        resumeToken: "resume-token",
        resumeExpiresAt: new Date(Date.now() + 120 * 60_000).toISOString(),
        assistantBootstrapActive: false,
        assistantAvatarUrl: null,
        acceptsImages: false,
        intakeActions: [],
      });
    }
    if (pathname.endsWith(`/history/${conversationId}`) && method === "GET") {
      return json(route, {
        conversationId,
        workspaceId: "44444444-4444-4444-8444-444444444444",
        agentId: "22222222-2222-4222-8222-222222222222",
        agentName: "Marta",
        sourceChannel: "anonymous",
        callerKind: "visitor",
        sourceOrigin: null,
        title: null,
        channelContext: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        messageCount: 1,
        userMessageCount: 1,
        assistantMessageCount: 0,
        messagesTotal: 1,
        messageWindowOffset: 0,
        messageWindowLimit: 10,
        hasOlderMessages: false,
        nextCursor: null,
        tailCursor: "user-1-cursor",
        messages: [{ id: "55555555-5555-4555-8555-555555555551", role: "user", source: "customer", content: question, createdAt: nowIso }],
      });
    }
    if (pathname.endsWith(`/tail/${conversationId}`) && method === "GET") {
      backend.tailReads += 1;
      return json(route, backend.replyStored
        ? {
          cursor: "human-1-cursor",
          messages: [{ id: "55555555-5555-4555-8555-555555555552", role: "assistant", source: "human_agent", content: teammateReply, createdAt: nowIso }],
        }
        : { messages: [], cursor: "user-1-cursor" });
    }
    if (pathname.endsWith(`/events/${conversationId}`) && method === "GET") {
      backend.streamsOpened += 1;
      if (backend.streamsOpened === options.replyStoredAtStream) {
        backend.replyStored = true;
      }
      if (backend.streamsOpened === 1 && options.holdFirstStream) {
        await firstStreamReleased;
      }
      const ready = `event: ready\ndata: ${JSON.stringify({ conversationId })}\n\n`;
      const end = `event: end\nretry: ${options.retryMs}\ndata: ${JSON.stringify({ conversationId })}\n\n`;
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: `${ready}${end}` });
    }
    if (method === "GET") {
      return json(route, {
        workspaceName: "Acme",
        assistantAvatarUrl: null,
        assistantLinkUtmEnabled: true,
        citationDisplayEnabled: true,
        acceptsImages: false,
        intakeActions: [],
        assistantBootstrapActive: false,
        conversations: [{ id: conversationId, sourceChannel: "anonymous", preview: question, messageCount: 1, createdAt: nowIso, updatedAt: nowIso }],
        total: 1,
        nextCursor: null,
        hasMore: false,
      });
    }
    return route.continue();
  });

  return backend;
};

/** Lets the test move the tab to the background and back, as switching browser tabs does. */
const controllableTabVisibility = (page: Page) =>
  page.addInitScript(() => {
    let hidden = false;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    (window as unknown as { setTabHidden(value: boolean): void }).setTabHidden = (value) => {
      hidden = value;
      document.dispatchEvent(new Event("visibilitychange"));
    };
  });

const setTabHidden = (page: Page, hidden: boolean) =>
  page.evaluate((value) => (window as unknown as { setTabHidden(value: boolean): void }).setTabHidden(value), hidden);

test("a teammate's reply stored after the server ended the visitor's stream reaches them on the next one", async ({ page }) => {
  const backend = await mockPublicChat(page, { retryMs: 500, replyStoredAtStream: 2 });

  await page.goto(`/chat/${publicToken}`);
  await expect(page.getByText(question)).toBeVisible();

  await expect(page.getByText(teammateReply)).toBeVisible();
  expect(backend.streamsOpened).toBeGreaterThanOrEqual(2);
});

test("a tab in the background stops reopening the stream, and shows the reply when the visitor comes back", async ({ page }) => {
  await controllableTabVisibility(page);
  const retryMs = 1_500;
  const backend = await mockPublicChat(page, { retryMs, holdFirstStream: true });

  await page.goto(`/chat/${publicToken}`);
  await expect(page.getByText(question)).toBeVisible();
  await expect.poll(() => backend.streamsOpened).toBe(1);
  await setTabHidden(page, true);
  backend.releaseFirstStream();
  await expect.poll(() => backend.tailReads).toBe(1);
  backend.replyStored = true;

  // Twice the delay the server asked for, and no second stream while the tab is away.
  await page.waitForTimeout(retryMs * 2);
  expect(backend.streamsOpened).toBe(1);
  await expect(page.getByText(teammateReply)).toHaveCount(0);

  await setTabHidden(page, false);
  await expect(page.getByText(teammateReply)).toBeVisible();
  expect(backend.streamsOpened).toBeGreaterThanOrEqual(2);
});

test.describe("in the website embed", () => {
  const mockEmbedLaunch = async (page: Page) => {
    await page.route("**/api/embed/config/**", (route) => route.fulfill({ status: 200, json: {} }));
    await page.route("**/api/embed/session/**", (route) => route.fulfill({
      status: 200,
      json: {
        workspaceName: "Acme",
        agentId: "22222222-2222-4222-8222-222222222222",
        agentName: "Marta",
        assistantLinkUtmEnabled: false,
        citationDisplayEnabled: true,
        publicChatToken: publicToken,
        publicSessionId: "33333333-3333-4333-8333-333333333333",
        publicSessionToken: "public-session-token",
        resumeToken: "resume-token",
        assistantBootstrapActive: false,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        resumeExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    }));
    // The host page stands in for a customer's site, which is not served with the app's own
    // script policy that would refuse the app host's launcher.
    await page.route((url) => url.pathname === "/embed-test", async (route) => {
      const response = await route.fetch();
      const headers = Object.fromEntries(Object.entries(response.headers()).filter(([name]) => name !== "content-security-policy"));
      await route.fulfill({ response, headers });
    });
  };

  test("a closed panel stops reopening the stream, and opening it shows the reply that came meanwhile", async ({ page }) => {
    const retryMs = 1_500;
    await page.route("**/backend/api/v1/**", (route) => route.fulfill({ status: 204, body: "" }));
    const backend = await mockPublicChat(page, { retryMs, holdFirstStream: true });
    await mockEmbedLaunch(page);
    // The host page and the app host are two origins, as a customer's site and the app host are.
    const host = new URL(test.info().project.use.baseURL!);
    const appHost = new URL(host);
    appHost.hostname = "localhost";

    await page.goto(`${host.origin}/embed-test?token=${publicToken}&appOrigin=${encodeURIComponent(appHost.origin)}`);
    const launcher = page.locator(".radioso-launcher");
    await launcher.click();
    const frame = page.frameLocator('iframe[src*="/embed-frame"]');
    await expect(frame.getByText(question)).toBeVisible();
    await expect.poll(() => backend.streamsOpened).toBe(1);

    // The visitor closes the panel and keeps reading the host page, which stays in view.
    await launcher.click();
    backend.releaseFirstStream();
    await expect.poll(() => backend.tailReads).toBe(1);
    backend.replyStored = true;
    await page.waitForTimeout(retryMs * 2);
    expect(backend.streamsOpened).toBe(1);

    await launcher.click();
    await expect(frame.getByText(teammateReply)).toBeVisible();
    expect(backend.streamsOpened).toBeGreaterThanOrEqual(2);
  });
});
