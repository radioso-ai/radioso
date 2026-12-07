import { describe, it, expect, beforeEach, vi } from "vitest";
import request from "supertest";
import type { Env } from "../../src/app/config/env.js";
import { adminSessionHeaders, createTestApp, issueTestSession, issueTestToken, publishTestAgentBaseline } from "../support/testApp.js";
import { resetRateLimiterState } from "../../src/app/http/middleware/anonymousRateLimiter.js";
import type { ChatGateway } from "../../src/modules/chat/services/chatService.js";
import { signVisitorIdentity } from "../../src/modules/context-variables/public.js";
import type { UsageLimitPolicy, UsageLimitReservation } from "../../src/shared/domain/usageLimitPolicy.js";
import { usageLimitExceeded } from "../../src/shared/domain/errors.js";
import {
  DEGRADED_V2_VISIBLE,
  GROUNDED_V2_VISIBLE,
  NO_SUPPORT_V2_BODY,
  degradedV2Envelope,
  groundedV2Envelope,
  noSupportV2Envelope,
} from "../support/answerEnvelopeV2Fixtures.js";

const noopReservation: UsageLimitReservation = {
  async commit() {},
  async release() {},
};

/**
 * Mirrors the EE policy's shape on exhaustion (statusCode 429, code
 * usage_limit_exceeded, a details payload carrying plan/usage numbers) so these
 * tests exercise the same duck-typed error the public route must redact,
 * without pulling in the EE module.
 */
class BlockingUsageLimitPolicy implements UsageLimitPolicy {
  async reserveAnswer(): Promise<UsageLimitReservation> {
    throw usageLimitExceeded("Usage limit exceeded", {
      profileKey: "starter_250",
      resource: "monthly_conversations",
      limit: 250,
      used: 250,
      periodStart: "2026-10-01T00:00:00.000Z",
      resetAt: "2026-11-01T00:00:00.000Z",
    });
  }

  async reserveDocument(): Promise<UsageLimitReservation> {
    return noopReservation;
  }

  async reserveIndexedStorage(): Promise<UsageLimitReservation> {
    return noopReservation;
  }

  async reserveMonthlyIndexedContent(): Promise<UsageLimitReservation> {
    return noopReservation;
  }

  async reserveVoiceTime(): Promise<UsageLimitReservation> {
    return noopReservation;
  }
}

describe("public chat contract", () => {
  beforeEach(() => {
    resetRateLimiterState();
  });

  const enableAnonymousChat = async (
    app: any,
    session: { cookie: string; workspaceId: string },
  ) => {
    const response = await request(app)
      .put("/api/v1/settings/general")
      .set(adminSessionHeaders(session))
      .send({
        anonymousChatEnabled: true,
      });
    // Extract the chat token from the URL
    const url: string = response.body.anonymousChatUrl;
    return url.split("/chat/")[1];
  };

  const findAnonymousCookie = (cookies: string[] | string | undefined) =>
    (Array.isArray(cookies) ? cookies : [cookies]).find((cookie: string | undefined) =>
      typeof cookie === "string" && cookie.startsWith("anon_session_"),
    );

  const createPublicSession = async (
    app: any,
    chatToken: string,
    resumeToken?: string,
  ): Promise<{ publicSessionToken: string; publicSessionId: string }> => {
    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}/sessions`)
      .send({
        channel: "anonymous_link",
        ...(resumeToken ? { resumeToken } : {}),
      });

    expect(response.status).toBe(200);
    return response.body;
  };

  const updateRetrievalSkillSettings = async (
    dependencies: ReturnType<typeof createTestApp>["dependencies"],
    workspaceId: string,
    settings: Record<string, unknown>,
  ) => {
    const agent = await dependencies.agentService.resolve(workspaceId);
    return dependencies.agentService.update(workspaceId, agent.id, {
      skillSettings: {
        "retrieval.answer": settings,
      },
    });
  };

  it("answers a message sent together with startConversation instead of dropping it", async () => {
    // A caller may set startConversation:true on the first user message ("start a
    // conversation with this message"). The message must be answered, not
    // silently dropped for an empty greeting (which 204s and looks like a failure
    // to browser clients).
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-startconv-message@example.com");

    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Test Doc", content: "The answer is 42." });

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "What is the answer?", startConversation: true, stream: false });

    expect(response.status).toBe(200);
    expect(response.body.conversationId).toBeDefined();
    expect(response.body.answer).toBeDefined();
  });

  it("POST /api/v1/public/chat/:token creates conversation and returns response", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-create@example.com");

    // Ingest a document so the bot has something to respond with
    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Test Doc", content: "The answer is 42." });

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "What is the answer?", stream: false });

    expect(response.status).toBe(200);
    expect(response.body.conversationId).toBeDefined();
    expect(response.body.answer).toBeDefined();
    expect(response.body).not.toHaveProperty("route");
    expect(response.body).not.toHaveProperty("activitySummary");
    expect(response.body).not.toHaveProperty("activityTrace");
    expect(response.body).not.toHaveProperty("debug");
    // Should set anon_session cookie
    const cookies = response.headers["set-cookie"];
    expect(cookies).toBeDefined();
    const anonCookie = findAnonymousCookie(cookies);
    expect(anonCookie).toBeDefined();
  });

  it("offers no image attachment until the agent takes images, and refuses images the session never uploaded", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-images-off@example.com");
    const chatToken = await enableAnonymousChat(app, session);

    const publicSession = await request(app)
      .post(`/api/v1/public/chat/${chatToken}/sessions`)
      .send({ channel: "anonymous_link" })
      .expect(200);
    expect(publicSession.body.acceptsImages).toBe(false);

    const send = (body: object) => request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.body.publicSessionToken as string)
      .send({ stream: false, ...body });
    // With images a message may carry no text; without either, it is still refused.
    await send({}).expect(400);
    await send({ imageIds: ["6c3e9f2a-1d4b-4b8e-9f0a-2a4c6e8b0d12"], startConversation: true }).expect(400);
    const refused = await send({ imageIds: ["6c3e9f2a-1d4b-4b8e-9f0a-2a4c6e8b0d12"] }).expect(409);
    expect(refused.body.error.code).toBe("visitor_image_unavailable");
  });

  it("does not expose diagnostics when public callers request debug", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-debug-request@example.com");

    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Debug Doc", content: "The public debug answer is hidden." });

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "What is hidden?", stream: false, includeDebug: true });

    expect(response.status).toBe(200);
    expect(response.body.answer).toBeDefined();
    expect(response.body).not.toHaveProperty("route");
    expect(response.body).not.toHaveProperty("activitySummary");
    expect(response.body).not.toHaveProperty("activityTrace");
    expect(response.body).not.toHaveProperty("debug");
  });

  it("accepts embedded page context but gates it out of model input when no classifier selects it", async () => {
    // The page-read gate requires a positive classification (planner, staged
    // interpreter, or routine dependency) before any page byte reaches a model.
    // The contract app has no classifier model, so the documented failure
    // default applies: the request is accepted, the turn answers normally, and
    // page context contributes nothing to model input.
    const prompts: string[] = [];
    const contextualGateway: ChatGateway = {
      async answer(input) {
        prompts.push(input.prompt);
        return "Answered without page context.";
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const { app } = createTestApp({ chatGateway: contextualGateway });
    const session = await issueTestSession(app, "public-chat-page-context@example.com");
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({
        message: "What is this page about?",
        stream: false,
        pageContext: {
          pageUrl: "https://example.com/retreats",
          pageTitle: "Summer Retreats",
          pageLocale: "en",
          browserLocale: "en-US",
          content: "Summer retreats are open for registration.",
        },
        clientContextCapabilities: {
          "page.read": {
            available: true,
            mode: "content",
            supportedOperations: ["metadata", "lookup", "summarize"],
          },
        },
      });

    expect(response.status).toBe(200);
    const allPrompts = prompts.join("\n");
    expect(allPrompts).not.toContain("https://example.com/retreats");
    expect(allPrompts).not.toContain("Summer retreats are open for registration.");
    expect(allPrompts).not.toContain("Visible page excerpt");
  });

  it("persists pageContext.referrer as the conversation's entryReferrer once at creation (FR-013)", async () => {
    const { app, repositories } = createTestApp();
    const session = await issueTestSession(app, "public-chat-entry-referrer@example.com");
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const first = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({
        message: "Hello",
        stream: false,
        pageContext: { pageUrl: "https://example.com/pricing", referrer: "https://google.com/search?q=radioso" },
      });
    expect(first.status).toBe(200);

    const created = repositories.conversationRepository.items.get(first.body.conversationId);
    expect(created?.entryReferrer).toBe("https://google.com/search?q=radioso");

    const anonCookie = findAnonymousCookie(first.headers["set-cookie"]);
    const second = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!)
      .send({
        message: "Follow-up",
        stream: false,
        conversationId: first.body.conversationId,
        pageContext: { pageUrl: "https://example.com/pricing", referrer: "https://bing.com/search?q=radioso" },
      });
    expect(second.status).toBe(200);
    expect(second.body.conversationId).toBe(first.body.conversationId);

    const stillFirstReferrer = repositories.conversationRepository.items.get(first.body.conversationId);
    expect(stillFirstReferrer?.entryReferrer).toBe("https://google.com/search?q=radioso");
  });

  it("records the privacy notice version the visitor was shown on the conversation their first message starts (#1545)", async () => {
    const { app, dependencies, repositories } = createTestApp();
    const session = await issueTestSession(app, "public-chat-privacy-notice@example.com");
    const chatToken = await enableAnonymousChat(app, session);
    const agent = await dependencies.agentService.resolve(session.workspaceId);
    await dependencies.agentService.update(session.workspaceId, agent.id, {
      branding: {
        hidePoweredBy: false,
        privacyPolicyUrl: null,
        privacyNotice: { en: { text: "We use your messages to answer you.", url: "https://example.com/privacy", version: "" } },
      },
    });

    const sessionResponse = await request(app)
      .post(`/api/v1/public/chat/${chatToken}/sessions`)
      .send({ channel: "anonymous_link" });
    const listed = await request(app)
      .get(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", sessionResponse.body.publicSessionToken);
    expect(listed.status).toBe(200);
    const shown = listed.body.branding.privacyNotice.en;
    expect(shown).toEqual({
      text: "We use your messages to answer you.",
      url: "https://example.com/privacy",
      version: expect.stringMatching(/^en:[0-9a-f]{16}$/),
    });

    const stale = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", sessionResponse.body.publicSessionToken)
      .send({ message: "Hello", stream: false, privacyNoticeVersion: "en:0000000000000000" });
    expect(stale.status).toBe(200);
    expect(repositories.conversationRepository.items.get(stale.body.conversationId)?.privacyNoticeVersion).toBeNull();

    const first = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", sessionResponse.body.publicSessionToken)
      .send({ message: "Hello again", stream: false, privacyNoticeVersion: shown.version });
    expect(first.status).toBe(200);
    expect(repositories.conversationRepository.items.get(first.body.conversationId)?.privacyNoticeVersion).toBe(shown.version);

    const detail = await request(app)
      .get(`/api/v1/history/chat/${first.body.conversationId}`)
      .set(adminSessionHeaders(session));
    expect(detail.status).toBe(200);
    expect(detail.body.privacyNoticeVersion).toBe(shown.version);

    const visitorDetail = await request(app)
      .get(`/api/v1/public/chat/${chatToken}/history/${first.body.conversationId}`)
      .set("x-radioso-public-session", sessionResponse.body.publicSessionToken)
      .set("Cookie", findAnonymousCookie(first.headers["set-cookie"])!);
    expect(visitorDetail.body).not.toHaveProperty("privacyNoticeVersion");
  });

  it("drops a non-http(s) pageContext.referrer instead of persisting it (FR-013)", async () => {
    const { app, repositories } = createTestApp();
    const session = await issueTestSession(app, "public-chat-entry-referrer-invalid@example.com");
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({
        message: "Hello",
        stream: false,
        pageContext: { pageUrl: "https://example.com/pricing", referrer: "javascript:alert(1)" },
      });
    expect(response.status).toBe(200);

    const created = repositories.conversationRepository.items.get(response.body.conversationId);
    expect(created?.entryReferrer ?? null).toBeNull();
  });

  it("persists the first website embed page URL in operator history", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-entry-page@example.com");
    const origin = "https://example.com";
    const firstPageUrl = `${origin}/first-page`;
    const secondPageUrl = `${origin}/second-page`;

    const settings = await request(app)
      .put("/api/v1/settings/general")
      .set(adminSessionHeaders(session))
      .send({
        websiteEmbedEnabled: true,
        websiteEmbedAllowedOrigins: [origin],
      });
    expect(settings.status).toBe(200);
    const publicChatToken = settings.body.websiteEmbedToken as string;

    const publicSession = await request(app)
      .post(`/api/v1/public/chat/${publicChatToken}/sessions`)
      .set("Origin", origin)
      .send({ channel: "website_embed" });
    expect(publicSession.status).toBe(200);

    const first = await request(app)
      .post(`/api/v1/public/chat/${publicChatToken}`)
      .set("Origin", origin)
      .set("x-radioso-public-session", publicSession.body.publicSessionToken)
      .send({
        message: "Tell me about this page.",
        stream: false,
        pageContext: {
          pageUrl: firstPageUrl,
          pageTitle: "First page",
          pageLocale: "en",
          browserLocale: "en-US",
          content: "The first page content.",
        },
      });
    expect(first.status).toBe(200);

    const anonCookie = findAnonymousCookie(first.headers["set-cookie"]);
    const second = await request(app)
      .post(`/api/v1/public/chat/${publicChatToken}`)
      .set("Origin", origin)
      .set("x-radioso-public-session", publicSession.body.publicSessionToken)
      .set("Cookie", anonCookie!)
      .send({
        message: "Tell me about this page now.",
        stream: false,
        conversationId: first.body.conversationId,
        pageContext: {
          pageUrl: secondPageUrl,
          pageTitle: "Second page",
          pageLocale: "en",
          browserLocale: "en-US",
          content: "The second page content.",
        },
      });
    expect(second.status).toBe(200);
    expect(second.body.conversationId).toBe(first.body.conversationId);

    const history = await request(app)
      .get("/api/v1/history")
      .set(adminSessionHeaders(session));

    expect(history.status).toBe(200);
    expect(history.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "chat",
          id: first.body.conversationId,
          conversation: expect.objectContaining({
            entryPageUrl: firstPageUrl,
          }),
        }),
      ]),
    );
  });

  it("uses a valid signed identity to unlock customer-scoped context and treats invalid identity as anonymous", async () => {
    const prompts: string[] = [];
    const contextualGateway: ChatGateway = {
      async answer(input) {
        prompts.push(input.prompt);
        return "ok";
      },
      async *streamAnswer() {
        yield "unused";
      },
    };
    const { app, dependencies } = createTestApp({ chatGateway: contextualGateway });
    const session = await issueTestSession(app, "public-chat-signed-identity@example.com");
    const settings = await request(app)
      .put("/api/v1/settings/general")
      .set(adminSessionHeaders(session))
      .send({
        websiteEmbedEnabled: true,
        websiteEmbedAllowedOrigins: ["https://example.com"],
      });
    expect(settings.status).toBe(200);
    const embedToken = settings.body.websiteEmbedToken as string;
    const agent = await dependencies.agentService.resolve(session.workspaceId);
    const resolveForEnablements = vi.spyOn(dependencies.contextVariableResolutionReader, "resolveForEnablements")
      .mockImplementation(async (_workspaceId, _agentId, _enablements, scopes) =>
        scopes.some((scope) => scope.type === "customer" && scope.id === "customer-123")
          ? [{
              name: "cart",
              description: "current cart",
              value: { items: ["sku-1"] },
              surfacing: "always",
              sensitive: false,
              trust: "verified",
            }]
          : [],
      );
    const publicSession = await request(app)
      .post(`/api/v1/public/chat/${embedToken}/sessions`)
      .set("Origin", "https://example.com")
      .send({ channel: "website_embed" });
    expect(publicSession.status).toBe(200);
    const signedIdentity = signVisitorIdentity(
      dependencies.env.WORKSPACE_TOKEN_SECRET!,
      session.workspaceId,
      agent.id,
      {
        customerId: "customer-123",
        sessionId: publicSession.body.publicSessionId,
        origin: "https://example.com",
        issuedAt: Date.now(),
        nonce: "nonce-route-valid",
        attributes: { plan: "pro" },
      },
    );

    const valid = await request(app)
      .post(`/api/v1/public/chat/${embedToken}`)
      .set("Origin", "https://example.com")
      .set("x-radioso-public-session", publicSession.body.publicSessionToken)
      .send({ message: "What is in my cart?", stream: false, signedIdentity });
    expect(valid.status).toBe(200);
    expect(resolveForEnablements).toHaveBeenLastCalledWith(session.workspaceId, agent.id, expect.any(Array), [
      { type: "conversation", id: valid.body.conversationId },
      { type: "session", id: publicSession.body.publicSessionId },
      { type: "customer", id: "customer-123" },
      { type: "agent", id: agent.id },
      { type: "workspace", id: session.workspaceId },
    ], undefined);
    expect(prompts.at(-1)).toContain('"items"');

    const invalid = await request(app)
      .post(`/api/v1/public/chat/${embedToken}`)
      .set("Origin", "https://example.com")
      .set("x-radioso-public-session", publicSession.body.publicSessionToken)
      .send({ message: "What is in my cart now?", stream: false, signedIdentity: `${signedIdentity}x` });
    expect(invalid.status).toBe(200);
    expect(resolveForEnablements).toHaveBeenLastCalledWith(session.workspaceId, agent.id, expect.any(Array), [
      { type: "conversation", id: invalid.body.conversationId },
      { type: "session", id: publicSession.body.publicSessionId },
      { type: "agent", id: agent.id },
      { type: "workspace", id: session.workspaceId },
    ], undefined);
  });

  it("answers a turn carrying a token too long to verify as an unidentified one, and counts each outcome", async () => {
    const { app, dependencies } = createTestApp({ envOverrides: { METRICS_ENABLED: true, METRICS_AUTH_TOKEN: "metrics-test-token" } });
    const session = await issueTestSession(app, "public-chat-oversized-identity@example.com");
    const settings = await request(app)
      .put("/api/v1/settings/general")
      .set(adminSessionHeaders(session))
      .send({ websiteEmbedEnabled: true, websiteEmbedAllowedOrigins: ["https://example.com"] });
    expect(settings.status).toBe(200);
    const embedToken = settings.body.websiteEmbedToken as string;
    const agent = await dependencies.agentService.resolve(session.workspaceId);
    const publicSession = await request(app)
      .post(`/api/v1/public/chat/${embedToken}/sessions`)
      .set("Origin", "https://example.com")
      .send({ channel: "website_embed" });
    expect(publicSession.status).toBe(200);
    const identity = (nonce: string, attributes: Record<string, unknown> = {}) => signVisitorIdentity(
      dependencies.env.WORKSPACE_TOKEN_SECRET!,
      session.workspaceId,
      agent.id,
      {
        customerId: "customer-123",
        sessionId: publicSession.body.publicSessionId,
        origin: "https://example.com",
        issuedAt: Date.now(),
        nonce,
        attributes,
      },
    );
    const send = (signedIdentity: string) => request(app)
      .post(`/api/v1/public/chat/${embedToken}`)
      .set("Origin", "https://example.com")
      .set("x-radioso-public-session", publicSession.body.publicSessionToken)
      .send({ message: "Where is my order?", stream: false, signedIdentity });

    const oversized = await send(identity("nonce-too-long", { note: "x".repeat(9_000) }));
    const hugeButInsideTheBodyCap = await send("a".repeat(200_000));
    const verified = await send(identity("nonce-verified"));
    const tampered = await send(`${identity("nonce-tampered")}x`);

    expect([oversized.status, hugeButInsideTheBodyCap.status, verified.status, tampered.status]).toEqual([200, 200, 200, 200]);
    const outcomes = (dependencies.metricsRegistry?.renderPrometheus() ?? "")
      .split("\n")
      .filter((line) => line.startsWith("radioso_public_chat_identity_verifications_total{"));
    expect(outcomes).toEqual(expect.arrayContaining([
      expect.stringMatching(/outcome="too_long"\} 2$/),
      expect.stringMatching(/outcome="verified"\} 1$/),
      expect.stringMatching(/outcome="invalid_signature"\} 1$/),
    ]));
    expect(outcomes.join("\n")).not.toContain("customer-123");
  });

  it("subsequent requests with cookie reuse the same session", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-session@example.com");
    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Doc", content: "Hello world" });

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    // First request — get cookie
    const first = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "hello", stream: false });

    const cookies = first.headers["set-cookie"];
    const anonCookie = findAnonymousCookie(cookies);

    // Second request with cookie and conversationId
    const second = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!)
      .send({ message: "follow up", stream: false, conversationId: first.body.conversationId });

    expect(second.status).toBe(200);
    expect(second.body.conversationId).toBe(first.body.conversationId);
  });

  it("GET /api/v1/public/chat/:token returns conversations for the session", async () => {
    const { app } = createTestApp({
      envOverrides: {
        PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
        PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
      },
    });
    const session = await issueTestSession(app, "public-chat-list@example.com");
    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Doc", content: "Content" });

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    // Create a conversation
    const chat = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "test", stream: false });

    // List conversations
    const list = await request(app)
      .get(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken);

    expect(list.status).toBe(200);
    expect(list.body.assistantBootstrapActive).toBe(false);
    expect(list.body.conversations).toHaveLength(1);
    expect(list.body.conversations[0].id).toBe(chat.body.conversationId);
    expect(list.body.nextCursor).toBeNull();
    expect(list.body.hasMore).toBe(false);
  }, 10_000);

  it("GET /api/v1/public/chat/:token returns a cache-keyed assistant logo URL", async () => {
    const { app, dependencies } = createTestApp({
      envOverrides: {
        PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
        PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
      },
    });
    const session = await issueTestSession(app, "public-chat-list-logo@example.com");

    await request(app)
      .post("/api/v1/settings/general/assistant-logo")
      .set(adminSessionHeaders(session))
      .attach("logo", Buffer.from("fake-logo"), {
        filename: "assistant.png",
        contentType: "image/png",
      })
      .expect(200);

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);
    const agent = await dependencies.agentService.resolve(session.workspaceId);
    if (!agent.logo) {
      throw new Error("Expected uploaded logo");
    }

    const list = await request(app)
      .get(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken);

    expect(list.status).toBe(200);
    const assistantAvatarUrl = new URL(list.body.assistantAvatarUrl, "https://app.example.com");
    expect(assistantAvatarUrl.pathname).toBe(`/api/v1/public/chat/${chatToken}/assistant-logo`);
    expect(assistantAvatarUrl.searchParams.get("v")).toMatch(/^[a-z0-9]+:[^:]*:\d+$/);
    expect(assistantAvatarUrl.searchParams.get("v")).not.toContain(agent.logo.objectPath);
  }, 10_000);

  it("rejects malformed anonymous history cursors with a client error", async () => {
    const { app } = createTestApp({
      envOverrides: {
        PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
        PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
      },
    });
    const session = await issueTestSession(app, "public-chat-bad-cursor@example.com");
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const first = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "hello", stream: false });

    const cookies = first.headers["set-cookie"];
    const anonCookie = findAnonymousCookie(cookies);

    const response = await request(app)
      .get(`/api/v1/public/chat/${chatToken}?cursor=not-a-cursor`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!);

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({
      code: "bad_request",
      message: "Invalid cursor",
    });
  });

  it("GET /api/v1/public/chat/:token/history/:conversationId returns messages", async () => {
    let expectedAnonymousSessionId = "";
    const { app } = createTestApp({
      answerFeedbackHistoryProvider: {
        async listByAssistantMessageIds(_workspaceId, assistantMessageIds) {
          return new Map(assistantMessageIds.map((assistantMessageId) => [
            assistantMessageId,
            [
              {
                id: "11111111-1111-1111-1111-111111111111",
                value: "down" as const,
                comment: "Needs more detail.",
                actorType: "anonymous_user" as const,
                actorId: expectedAnonymousSessionId,
                accountId: null,
                userId: null,
                anonymousSessionId: expectedAnonymousSessionId,
                createdAt: "2026-05-08T10:00:00.000Z",
                updatedAt: "2026-05-08T10:00:00.000Z",
              },
              {
                id: "22222222-2222-2222-2222-222222222222",
                value: "up" as const,
                comment: "Internal note.",
                actorType: "authenticated_user" as const,
                actorId: "operator-user",
                accountId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                userId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                anonymousSessionId: null,
                createdAt: "2026-05-08T10:01:00.000Z",
                updatedAt: "2026-05-08T10:01:00.000Z",
              },
              {
                id: "33333333-3333-3333-3333-333333333333",
                value: "up" as const,
                comment: "Other anonymous session.",
                actorType: "anonymous_user" as const,
                actorId: "55555555-5555-5555-5555-555555555555",
                accountId: null,
                userId: null,
                anonymousSessionId: "55555555-5555-5555-5555-555555555555",
                createdAt: "2026-05-08T10:02:00.000Z",
                updatedAt: "2026-05-08T10:02:00.000Z",
              },
            ],
          ]));
        },
      },
    });
    const session = await issueTestSession(app, "public-chat-history@example.com");
    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Intro", content: "This page parses content and answers questions." });

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);
    expectedAnonymousSessionId = publicSession.publicSessionId;

    const chat = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({
        message: "What does this page do?",
        stream: false,
        inputMetadata: {
          method: "typed",
        },
      });

    // Public answers expose sanitized sources (labels + links) but never the
    // internal document/chunk identifiers.
    expect(Array.isArray(chat.body.citations)).toBe(true);
    for (const citation of chat.body.citations) {
      expect(citation.documentId).toBe("");
      expect(citation.chunkId).toBe("");
    }
    expect(Array.isArray(chat.body.answerSegments)).toBe(true);

    const cookies = chat.headers["set-cookie"];
    const anonCookie = findAnonymousCookie(cookies);

    const detail = await request(app)
      .get(`/api/v1/public/chat/${chatToken}/history/${chat.body.conversationId}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!);

    expect(detail.status).toBe(200);
    expect(detail.body.messages).toBeDefined();
    expect(detail.body.messages.length).toBeGreaterThanOrEqual(2); // user + assistant
    expect(detail.body.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          inputMetadata: {
            method: "typed",
          },
        }),
        expect.objectContaining({
          role: "assistant",
          answerFeedbackEntries: [
            expect.objectContaining({
              value: "down",
              comment: "Needs more detail.",
              actorType: "anonymous_user",
            }),
          ],
        }),
      ]),
    );
    const assistantTurn = detail.body.messages.find((message: { role: string }) => message.role === "assistant");
    expect(Array.isArray(assistantTurn?.citations)).toBe(true);
    for (const citation of assistantTurn.citations) {
      expect(citation.documentId).toBe("");
      expect(citation.chunkId).toBe("");
    }
    expect(assistantTurn).not.toHaveProperty("debug");
    expect(assistantTurn?.answerFeedbackEntries).toHaveLength(1);
    expect(assistantTurn?.answerFeedbackEntries).toEqual([
      expect.objectContaining({
        value: "down",
        comment: "Needs more detail.",
        actorType: "anonymous_user",
        anonymousSessionId: publicSession.publicSessionId,
      }),
    ]);
    expect(assistantTurn?.answerFeedbackEntries).toEqual(
      expect.not.arrayContaining([
        expect.objectContaining({
          comment: "Internal note.",
        }),
        expect.objectContaining({
          anonymousSessionId: "55555555-5555-5555-5555-555555555555",
        }),
      ]),
    );
    expect(Array.isArray(assistantTurn?.answerSegments)).toBe(true);
    expect(detail.body.nextCursor).toBeNull();
    expect(detail.body.hasOlderMessages).toBe(false);
  });

  it("takes a clicked chip's id with a suggestion click and keeps it on the message, and refuses it on any other input (#1544)", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-suggestion-id@example.com");
    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Intro", content: "This page parses content and answers questions." });
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);
    const send = (body: Record<string, unknown>) => request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ stream: false, ...body });

    const first = await send({ message: "What does this page do?" });
    expect(first.status).toBe(200);

    const refused = await send({
      message: "I agree",
      conversationId: first.body.conversationId,
      inputMetadata: { method: "typed", suggestionId: "agree" },
    });
    expect(refused.status).toBe(400);

    const clickMetadata = { method: "suggestion_click", suggestionSourceMessageId: first.body.assistantMessageId, suggestionId: "agree" };
    const clicked = await send({ message: "I agree", conversationId: first.body.conversationId, inputMetadata: clickMetadata });
    expect(clicked.status).toBe(200);

    const detail = await request(app)
      .get(`/api/v1/public/chat/${chatToken}/history/${first.body.conversationId}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", findAnonymousCookie(clicked.headers["set-cookie"] ?? first.headers["set-cookie"])!);
    expect(detail.status).toBe(200);
    expect(detail.body.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: "user", content: "I agree", inputMetadata: clickMetadata }),
    ]));
  });

  it("takes a click on an authored chip whose id is longer than a chip id it keeps, and keeps the click without it (#1544)", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-long-suggestion-id@example.com");
    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Intro", content: "This page parses content and answers questions." });
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);
    const send = (body: Record<string, unknown>) => request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ stream: false, ...body });
    const first = await send({ message: "What does this page do?" });
    expect(first.status).toBe(200);

    const clicked = await send({
      message: "Tell me about the autumn retreat",
      conversationId: first.body.conversationId,
      inputMetadata: { method: "suggestion_click", suggestionSourceMessageId: first.body.assistantMessageId, suggestionId: "autumn-retreat-".repeat(20) },
    });
    expect(clicked.status).toBe(200);

    const detail = await request(app)
      .get(`/api/v1/public/chat/${chatToken}/history/${first.body.conversationId}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", findAnonymousCookie(clicked.headers["set-cookie"] ?? first.headers["set-cookie"])!);
    expect(detail.body.messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: "user",
        content: "Tell me about the autumn retreat",
        inputMetadata: { method: "suggestion_click", suggestionSourceMessageId: first.body.assistantMessageId },
      }),
    ]));
  });

  it("rejects a malformed tail cursor as 400, not a database cast error", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-tail-malformed-cursor@example.com");
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const chat = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "Hello", startConversation: true, stream: false });
    expect(chat.status).toBe(200);
    const anonCookie = findAnonymousCookie(chat.headers["set-cookie"]);

    const malformedCursor = Buffer.from(
      JSON.stringify({ version: 1, keys: { createdAt: "not-a-timestamp", id: "11111111-1111-1111-1111-111111111111" } }),
    ).toString("base64url");

    const tail = await request(app)
      .get(`/api/v1/public/chat/${chatToken}/tail/${chat.body.conversationId}`)
      .query({ cursor: malformedCursor })
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!);

    expect(tail.status).toBe(400);
    expect(tail.body.error.code).toBe("bad_request");
  });

  it("keeps operator agent details and entry provenance off the public conversation detail", async () => {
    const { app, repositories } = createTestApp();
    const session = await issueTestToken(app, "public-chat-detail-boundary@example.com");
    const authorization = `Bearer ${session.token}`;
    const agent = await request(app)
      .post("/api/v1/agents")
      .set("Authorization", authorization)
      .send({ name: "Public support", internalName: "Website support" })
      .expect(201);
    await request(app)
      .put(`/api/v1/agents/${agent.body.id}`)
      .set(adminSessionHeaders(session))
      .send({ surfaceSettings: { anonymousChat: { enabled: true } } })
      .expect(200);
    const tokenResponse = await request(app)
      .post(`/api/v1/agents/${agent.body.id}/anonymous-chat-token/rotate`)
      .set("Cookie", session.cookie)
      .set("X-Workspace-Id", session.workspaceId)
      .expect(200);
    const chatToken = tokenResponse.body.surfaceSettings.anonymousChat.token as string;
    await publishTestAgentBaseline(app, { workspaceId: session.workspaceId, agentId: agent.body.id });
    const publicSession = await createPublicSession(app, chatToken);
    const conversation = await repositories.conversationRepository.create({
      workspaceId: session.workspaceId,
      agentId: agent.body.id,
      sourceChannel: "anonymous",
      anonymousSessionId: publicSession.publicSessionId,
      entryPageUrl: "https://example.com/support",
    });
    expect(conversation.agentId).toBe(agent.body.id);
    const storedConversation = repositories.conversationRepository.items.get(conversation.id);
    if (!storedConversation) {
      throw new Error("conversation fixture was not stored");
    }
    storedConversation.agentName = "Public support";
    storedConversation.agentInternalName = "Website support";

    const publicDetail = await request(app)
      .get(`/api/v1/public/chat/${chatToken}/history/${conversation.id}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken);
    const operatorDetail = await request(app)
      .get(`/api/v1/history/chat/${conversation.id}`)
      .set(adminSessionHeaders(session));

    expect(publicDetail.status).toBe(200);
    expect(publicDetail.body).not.toHaveProperty("agentInternalName");
    expect(publicDetail.body).not.toHaveProperty("entryPageUrl");
    expect(operatorDetail.status).toBe(200);
    expect(operatorDetail.body).toMatchObject({
      agentName: "Public support",
      agentInternalName: "Website support",
      entryPageUrl: "https://example.com/support",
    });
  });

  it("streams public chat responses with SSE event framing", async () => {
    const streamingGateway: ChatGateway = {
      async answer() {
        return "unused";
      },
      async *streamAnswer() {
        yield "Streaming ";
        yield "works[[1]].";
      },
    };
    // Force the retrieval path so this test exercises grounded streaming +
    // citation reconciliation rather than the greeting/direct shortcut.
    const { app } = createTestApp({
      chatGateway: streamingGateway,
      turnRouter: {
        async classify() {
          return { route: "retrieval" as const, framing: { isIdentityQuestion: false } };
        },
      },
    });
    const session = await issueTestSession(app, "public-chat-stream@example.com");

    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Doc", content: "Hello. Streaming works." });

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .buffer(true)
      .parse((res, callback) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => callback(null, body));
      })
      .send({ message: "Hello", stream: true });

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/event-stream");
    expect(response.headers["x-accel-buffering"]).toBe("no");
    expect(response.body).toContain("event: conversation");
    expect(response.body).toContain("event: chunk");
    expect(response.body).toContain('data: {"text":"Streaming works."}');
    expect(response.body).toContain("event: done");
  });

  it.each([
    ["grounded", groundedV2Envelope, GROUNDED_V2_VISIBLE],
    ["partial", degradedV2Envelope, DEGRADED_V2_VISIBLE],
    ["no-support", noSupportV2Envelope, NO_SUPPORT_V2_BODY],
  ] as const)("streams the sanitized v2 %s fixture through public chat", async (_name, buildRaw, visibleAnswer) => {
    const raw = buildRaw();
    const streamingGateway: ChatGateway = {
      async answer() {
        return raw;
      },
      async *streamAnswer() {
        for (let offset = 0; offset < raw.length; offset += 9) {
          yield raw.slice(offset, offset + 9);
        }
      },
    };
    const { app } = createTestApp({
      chatGateway: streamingGateway,
      turnRouter: {
        async classify() {
          return { route: "retrieval" as const, framing: { isIdentityQuestion: false } };
        },
      },
    });
    const session = await issueTestSession(app, `public-v2-${_name}@example.com`);
    for (const [title, content] of [
      ["Workshop dates", "The advanced workshop runs in June."],
      ["Returning students", "Returning students can register online."],
      ["Registration", "Online registration is available for returning students."],
    ]) {
      await request(app)
        .post("/api/v1/document/")
        .set(adminSessionHeaders(session))
        .send({ title, content });
    }
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .buffer(true)
      .parse((res, callback) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => callback(null, body));
      })
      .send({ message: "Tell me about the advanced workshop.", stream: true });

    expect(response.status).toBe(200);
    expect(response.body).toContain(JSON.stringify(visibleAnswer));
    expect(response.body).not.toContain("RADIOSO_FOLLOWUPS_JSON");
    expect(response.body).not.toContain("[[");
    expect(response.body).toContain("event: done");
  });

  it("supports cursor pagination for anonymous chat history lists", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-list-cursor@example.com");
    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Doc", content: "Content" });

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const firstConversation = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "first", stream: false });

    const cookies = firstConversation.headers["set-cookie"];
    const anonCookie = findAnonymousCookie(cookies);

    await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!)
      .send({ message: "second", stream: false });

    await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!)
      .send({ message: "third", stream: false });

    const firstPage = await request(app)
      .get(`/api/v1/public/chat/${chatToken}?limit=2`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!);

    expect(firstPage.status).toBe(200);
    expect(firstPage.body.conversations).toHaveLength(2);
    expect(firstPage.body.hasMore).toBe(true);
    expect(firstPage.body.nextCursor).toEqual(expect.any(String));

    const secondPage = await request(app)
      .get(`/api/v1/public/chat/${chatToken}?limit=2&cursor=${encodeURIComponent(firstPage.body.nextCursor)}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!);

    expect(secondPage.status).toBe(200);
    expect(secondPage.body.conversations).toHaveLength(1);
    expect(secondPage.body.hasMore).toBe(false);
    expect(secondPage.body.nextCursor).toBeNull();
  });

  it("grounds anonymous chat answers using retrieval validation defaults", async () => {
    const { app, dependencies } = createTestApp({
      envOverrides: {
        PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
        PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
      },
      chatGateway: {
        async answer() {
          return "Freya is a teacher and author.";
        },
        async *streamAnswer() {
          yield "Freya is a teacher and author.";
        },
      },
    });
    const session = await issueTestSession(app, "public-chat-policy@example.com");
    const { workspaceId } = session;
    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Event listing", content: "Freya leads a satsang this weekend." });

    await updateRetrievalSkillSettings(dependencies, workspaceId, {
      queryRewriteEnabled: false,
      semanticRewriteInstructions: "Keep the query standalone.",
      lexicalRewriteInstructions: "Prefer exact literals.",
      rerankEnabled: false,
      vectorTopK: 15,
      rerankTopK: 5,
      metadataRules: [],
      customInstruction: "",
    });

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "Who is Freya?", stream: false });

    expect(response.status).toBe(200);
    expect(response.body.answer).toEqual(expect.any(String));
    expect(response.body.answer.length).toBeGreaterThan(0);
  });

  it("invalid token returns 404", async () => {
    const { app } = createTestApp();

    const response = await request(app)
      .post("/api/v1/public/chat/nonexistent-token")
      .send({ message: "hello", stream: false });

    expect(response.status).toBe(404);
  });

  it("returns 204 (benign no-greeting) when a bootstrap has no response", async () => {
    // A startConversation bootstrap with no proactive greeting is a benign
    // "no content" outcome — the website embed client treats 204 as "no
    // greeting" and proceeds to normal chat. It must NOT be a 503 error, which
    // the widget surfaces as a fatal "Chat Unavailable".
    const { app } = createTestApp({
      envOverrides: {
        PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
        PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
      },
    });
    const session = await issueTestSession(app, "public-chat-empty-bootstrap@example.com");
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ startConversation: true, stream: false });

    expect(response.status).toBe(204);
    expect(response.text).toBe("");
  });

  it("disabled workspace returns 404", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "public-chat-disabled@example.com");
    const chatToken = await enableAnonymousChat(app, session);

    // Disable
    await request(app)
      .put("/api/v1/settings/general")
      .set(adminSessionHeaders(session))
      .send({ anonymousChatEnabled: false });

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .send({ message: "hello", stream: false });

    expect(response.status).toBe(404);
  });

  it("exceeding rate limit returns 429 with retryAfterSeconds", async () => {
    const { app } = createTestApp({
      envOverrides: {
        PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
        PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
      },
    });
    const session = await issueTestSession(app, "public-chat-rate-limit@example.com");
    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Doc", content: "Content" });

    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    // First message should succeed
    const first = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "first", stream: false });
    expect(first.status).toBe(200);

    const cookies = first.headers["set-cookie"];
    const anonCookie = findAnonymousCookie(cookies);

    // Second message should be rate limited
    const second = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!)
      .send({ message: "second", stream: false });

    expect(second.status).toBe(429);
    expect(second.body.error).toMatchObject({
      code: "rate_limit_exceeded",
      details: {
        retryAfterSeconds: expect.any(Number),
      },
    });
  });

  describe("a caller that discards its rate-limit cookie", () => {
    const findRateLimitCookie = (cookies: string[] | string | undefined) =>
      (Array.isArray(cookies) ? cookies : [cookies])
        .find((cookie: string | undefined) => typeof cookie === "string" && cookie.startsWith("anon_rate_limit_"))
        ?.split(";")[0];

    const setUp = async (envOverrides: Partial<Env>) => {
      const { app } = createTestApp({
        envOverrides: {
          PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
          PUBLIC_CHAT_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: 3,
          PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
          ...envOverrides,
        },
      });
      const session = await issueTestSession(app, `public-chat-cookie-rotation-${Math.random()}@example.com`);
      const chatToken = await enableAnonymousChat(app, session);
      const publicSession = await createPublicSession(app, chatToken);
      // Every public-session request without the cookie is answered with a freshly signed one.
      const harvestFreshCookie = async () => {
        const response = await request(app)
          .get(`/api/v1/public/chat/${chatToken}`)
          .set("x-radioso-public-session", publicSession.publicSessionToken);
        const cookie = findRateLimitCookie(response.headers["set-cookie"]);
        if (!cookie) throw new Error("Expected a rate-limit cookie");
        return cookie;
      };
      const send = async (forwardedFor?: string) => {
        const cookie = await harvestFreshCookie();
        const message = request(app)
          .post(`/api/v1/public/chat/${chatToken}`)
          .set("x-radioso-public-session", publicSession.publicSessionToken)
          .set("Cookie", cookie);
        return (forwardedFor ? message.set("X-Forwarded-For", forwardedFor) : message)
          .send({ message: "hello", stream: false });
      };
      return { send };
    };

    it("runs out of its source budget even with a fresh cookie on every message", async () => {
      const { send } = await setUp({});

      expect((await send()).status).toBe(200);
      expect((await send()).status).toBe(200);
      expect((await send()).status).toBe(200);

      const refused = await send();
      expect(refused.status).toBe(429);
      expect(refused.body.error).toMatchObject({ code: "rate_limit_exceeded" });
    });

    it("keeps one budget for a client behind a trusted proxy that forges a new X-Forwarded-For prefix each time", async () => {
      const { send } = await setUp({ RADIOSO_TRUSTED_PROXY_HOPS: 1 });

      expect((await send("198.51.100.1, 203.0.113.10")).status).toBe(200);
      expect((await send("198.51.100.2, 203.0.113.10")).status).toBe(200);
      expect((await send("198.51.100.3, 203.0.113.10")).status).toBe(200);
      expect((await send("198.51.100.4, 203.0.113.10")).status).toBe(429);

      expect((await send("198.51.100.5, 203.0.113.11")).status).toBe(200);
    });
  });

  // The website embed runs in a cross-site frame, where the browser withholds the rate-limit
  // cookie, so its requests carry only the signed public session header.
  describe("visitors whose browser never returns the rate-limit cookie", () => {
    const setUp = async (envOverrides: Partial<Env>) => {
      const { app } = createTestApp({
        envOverrides: {
          // Also the session-start budget, so two visitors can start behind one address.
          PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 2,
          PUBLIC_CHAT_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: 100,
          PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
          ...envOverrides,
        },
      });
      const session = await issueTestSession(app, `public-chat-cookieless-${Math.random()}@example.com`);
      const chatToken = await enableAnonymousChat(app, session);
      const startVisitor = async () => {
        const { publicSessionToken } = await createPublicSession(app, chatToken);
        return () => request(app)
          .post(`/api/v1/public/chat/${chatToken}`)
          .set("x-radioso-public-session", publicSessionToken)
          .send({ message: "hello", stream: false });
      };
      return { startVisitor };
    };

    it("gives each visitor behind one address a budget of its own", async () => {
      const { startVisitor } = await setUp({});
      const first = await startVisitor();
      const second = await startVisitor();

      expect((await first()).status).toBe(200);
      expect((await first()).status).toBe(200);
      expect((await first()).status).toBe(429);

      expect((await second()).status).toBe(200);
    });

    it("refuses a message over the workspace budget without telling the visitor that budget's size", async () => {
      const { startVisitor } = await setUp({ PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 5, PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 1 });

      const admitted = await (await startVisitor())();
      expect(admitted.status).toBe(200);
      expect(admitted.headers["ratelimit-limit"]).toBe("5");

      const refused = await (await startVisitor())();
      expect(refused.status).toBe(429);
      expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
      expect(refused.headers["ratelimit-limit"]).toBeUndefined();
      expect(refused.body.error).toEqual({
        code: "rate_limit_exceeded",
        message: expect.any(String),
        details: { retryAfterSeconds: expect.any(Number) },
      });
    });
  });

  it("creates a public bootstrap greeting with request locale for a new session", async () => {
    const { app } = createTestApp({
      envOverrides: {
        PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
        PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
      },
      chatGateway: {
        async answer() {
          return "Hello! I'm Marta and I can help with your documents.";
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });
    const session = await issueTestSession(app, "public-chat-bootstrap@example.com");
    const chatToken = await enableAnonymousChat(app, session);

    await request(app)
      .put("/api/v1/settings/general")
      .set(adminSessionHeaders(session))
      .send({
        anonymousChatEnabled: true,
        assistantName: "Marta",
        proactiveGreetingEnabled: true,
      })
      .expect(200);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ startConversation: true, stream: false, userExpectedLocale: "en" });

    expect(response.status).toBe(200);
    expect(response.body.answer).toEqual(expect.any(String));
    expect(response.body.answer.length).toBeGreaterThan(0);
    expect(response.headers["set-cookie"]).toBeDefined();
  });

  it("uses embedded page locale for the public bootstrap greeting when no request locale is set", async () => {
    const prompts: string[] = [];
    const { app } = createTestApp({
      envOverrides: {
        PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
        PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
      },
      chatGateway: {
        async answer(input) {
          prompts.push(input.prompt);
          return "Tere! Olen Marta ja saan aidata dokumentidega.";
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });
    const session = await issueTestSession(app, "public-chat-bootstrap-page-locale@example.com");
    const chatToken = await enableAnonymousChat(app, session);

    await request(app)
      .put("/api/v1/settings/general")
      .set(adminSessionHeaders(session))
      .send({
        anonymousChatEnabled: true,
        assistantName: "Marta",
        assistantDefaultLocale: "en-US",
        proactiveGreetingEnabled: true,
      })
      .expect(200);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({
        startConversation: true,
        stream: false,
        pageContext: {
          pageLocale: "et",
          browserLocale: "en-US",
        },
      });

    expect(response.status).toBe(200);
    expect(response.body.answer).toBe("Tere! Olen Marta ja saan aidata dokumentidega.");
    expect(prompts[0]).toContain("Write the greeting in locale et.");
  });

  it("ignores malformed public bootstrap locale hints and falls back safely", async () => {
    const { app } = createTestApp({
      envOverrides: {
        PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
        PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
      },
      chatGateway: {
        async answer(input) {
          if (input.query.length === 0) {
            return "Hello! I'm Marta and I can help with your documents.";
          }
          return "unused";
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });
    const session = await issueTestSession(app, "public-chat-bootstrap-invalid-locale@example.com");
    const chatToken = await enableAnonymousChat(app, session);

    await request(app)
      .put("/api/v1/settings/general")
      .set(adminSessionHeaders(session))
      .send({
        anonymousChatEnabled: true,
        assistantName: "Marta",
        proactiveGreetingEnabled: true,
      })
      .expect(200);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ startConversation: true, stream: false, userExpectedLocale: "bad_locale_value" });

    expect(response.status).toBe(200);
    expect(response.body.answer).toEqual(expect.any(String));
    expect(response.body.answer.length).toBeGreaterThan(0);
    expect(response.body).not.toHaveProperty("conversationId");
  });

  it("counts bootstrap greeting requests against the anonymous rate limit", async () => {
    const { app } = createTestApp({
      envOverrides: {
        PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: 1,
        PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: 100,
      },
      chatGateway: {
        async answer(input) {
          if (input.query.length === 0) {
            return "Hello! I'm Marta and I can help with your documents.";
          }
          return "The answer is 42.";
        },
        async *streamAnswer() {
          yield "unused";
        },
      },
    });
    const session = await issueTestSession(app, "public-chat-bootstrap-rate-limit@example.com");
    await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "Doc", content: "The answer is 42." });

    const settings = await request(app)
      .put("/api/v1/settings/general")
      .set(adminSessionHeaders(session))
      .send({
        anonymousChatEnabled: true,
        assistantName: "Marta",
        proactiveGreetingEnabled: true,
      });
    const chatToken = String(settings.body.anonymousChatUrl).split("/chat/")[1];
    const publicSession = await createPublicSession(app, chatToken);

    const bootstrap = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ startConversation: true, stream: false, userExpectedLocale: "en-US" });
    const anonCookie = findAnonymousCookie(bootstrap.headers["set-cookie"]);

    const firstMessage = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .set("Cookie", anonCookie!)
      .send({ message: "What is the answer?", stream: false });

    expect(bootstrap.status).toBe(200);
    expect(firstMessage.status).toBe(429);
    expect(firstMessage.body.error).toMatchObject({
      code: "rate_limit_exceeded",
      details: {
        retryAfterSeconds: expect.any(Number),
      },
    });
  });

  // Usage-limit details (profileKey, limit, used, period) describe the customer's
  // plan. Authenticated API/MCP callers are the customer and keep them (see
  // tests/integration/usage-limit-policy.integration.test.ts), but an anonymous
  // website visitor must never see them.
  it("hides usage-limit plan details from an anonymous visitor's non-streaming turn", async () => {
    const { app } = createTestApp({ usageLimitPolicy: new BlockingUsageLimitPolicy() });
    const session = await issueTestSession(app, "public-chat-usage-limit@example.com");
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "What is the answer?", stream: false });

    expect(response.status).toBe(429);
    expect(response.body.error).toEqual({
      code: "usage_limit_exceeded",
      message: "Usage limit exceeded",
    });
  });

  it("hides usage-limit plan details from an anonymous visitor's streaming turn", async () => {
    // The usage reservation always throws before the generator yields its first
    // event, so this never becomes an SSE response — it is a plain JSON 429, same
    // as the non-streaming case.
    const { app } = createTestApp({ usageLimitPolicy: new BlockingUsageLimitPolicy() });
    const session = await issueTestSession(app, "public-chat-usage-limit-stream@example.com");
    const chatToken = await enableAnonymousChat(app, session);
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ message: "What is the answer?", stream: true });

    expect(response.status).toBe(429);
    expect(response.headers["content-type"]).not.toContain("text/event-stream");
    expect(response.body.error).toEqual({
      code: "usage_limit_exceeded",
      message: "Usage limit exceeded",
    });
  });

  it("hides usage-limit plan details from the anonymous proactive greeting", async () => {
    const { app } = createTestApp({ usageLimitPolicy: new BlockingUsageLimitPolicy() });
    const session = await issueTestSession(app, "public-chat-usage-limit-bootstrap@example.com");
    const settings = await request(app)
      .put("/api/v1/settings/general")
      .set(adminSessionHeaders(session))
      .send({
        anonymousChatEnabled: true,
        assistantName: "Marta",
        proactiveGreetingEnabled: true,
      });
    const chatToken = String(settings.body.anonymousChatUrl).split("/chat/")[1];
    const publicSession = await createPublicSession(app, chatToken);

    const response = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set("x-radioso-public-session", publicSession.publicSessionToken)
      .send({ startConversation: true, stream: false, userExpectedLocale: "en-US" });

    expect(response.status).toBe(429);
    expect(response.body.error).toEqual({
      code: "usage_limit_exceeded",
      message: "Usage limit exceeded",
    });
  });
});
