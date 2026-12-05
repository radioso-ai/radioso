import { randomUUID } from "node:crypto";
import { get, type ClientRequest } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { Server } from "node:http";

import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimiterState } from "../../src/app/http/middleware/anonymousRateLimiter.js";
import { InMemoryPublicConversationEventBus } from "../../src/modules/chat/services/publicConversationEventBus.js";
import { adminSessionHeaders, createTestApp, issueTestSession } from "../support/testApp.js";

// A visitor's event stream is a subscription with no end of its own. The platform in front of the
// backend (Cloud Run, and the frontend service that proxies the stream) cuts any request off at
// 300 s, so the server has to end the stream itself, well before that, and say when to come back.

const PLATFORM_REQUEST_DEADLINE_MS = 300_000;

interface SseFrame {
  event?: string;
  data?: Record<string, unknown>;
  retry?: number;
}

const parseFrames = (body: string): SseFrame[] =>
  body
    .split("\n\n")
    .filter((block) => block.trim() && !block.startsWith(":"))
    .map((block) => {
      const frame: SseFrame = {};
      for (const line of block.split("\n")) {
        const separator = line.indexOf(":");
        const field = line.slice(0, separator);
        const value = line.slice(separator + 1).trimStart();
        if (field === "event") frame.event = value;
        if (field === "data") frame.data = JSON.parse(value) as Record<string, unknown>;
        if (field === "retry") frame.retry = Number(value);
      }
      return frame;
    });

/** Reads the stream with `node:http`, whose client keeps no timers of its own for the fake clock to fire. */
const openEventStream = (url: string, headers: Record<string, string>) =>
  new Promise<{ status: number; frames(): SseFrame[]; isComplete(): boolean; close(): void }>((resolve, reject) => {
    let clientRequest: ClientRequest | undefined = undefined;
    clientRequest = get(url, { headers: { accept: "text/event-stream", ...headers } }, (response) => {
      let body = "";
      let complete = false;
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        body += chunk;
      });
      response.on("end", () => {
        complete = true;
      });
      resolve({
        status: response.statusCode ?? 0,
        frames: () => parseFrames(body),
        isComplete: () => complete,
        close: () => clientRequest?.destroy(),
      });
    });
    clientRequest.on("error", reject);
  });

describe("a visitor's conversation event stream", () => {
  let server: Server | null = null;
  let stream: Awaited<ReturnType<typeof openEventStream>> | null = null;

  beforeEach(() => {
    resetRateLimiterState();
  });

  afterEach(async () => {
    stream?.close();
    stream = null;
    vi.useRealTimers();
    await new Promise<void>((resolve) => {
      if (!server) {
        resolve();
        return;
      }
      server.close(() => resolve());
      server.closeAllConnections();
    });
    server = null;
  });

  /** A visitor with a conversation, and a server whose bus records each subscription the stream takes. */
  const visitorWithConversation = async () => {
    const bus = new InMemoryPublicConversationEventBus();
    const subscribed = vi.fn();
    const unsubscribed = vi.fn();
    const subscribe = bus.subscribe.bind(bus);
    bus.subscribe = (conversationId, listener) => {
      subscribed();
      const unsubscribe = subscribe(conversationId, listener);
      return () => {
        unsubscribed();
        unsubscribe();
      };
    };
    const { app, dependencies } = createTestApp({ publicConversationEventBus: bus });
    const session = await issueTestSession(app, `visitor-event-stream-${randomUUID()}@example.com`);
    const settings = await request(app).put("/api/v1/settings/general").set(adminSessionHeaders(session)).send({
      anonymousChatEnabled: true,
    });
    const chatToken = String(settings.body.anonymousChatUrl).split("/chat/")[1];
    const publicSession = await request(app)
      .post(`/api/v1/public/chat/${chatToken}/sessions`)
      .send({ channel: "anonymous_link" });
    const sessionHeader = { "x-radioso-public-session": String(publicSession.body.publicSessionToken) };
    const turn = await request(app)
      .post(`/api/v1/public/chat/${chatToken}`)
      .set(sessionHeader)
      .send({ message: "Can a person help me with my order?", stream: false });
    expect(turn.status).toBe(200);
    const conversationId = String(turn.body.conversationId);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/api/v1/public/chat/${chatToken}/events/${conversationId}`;
    return {
      bus,
      dependencies,
      conversationId,
      subscribed,
      unsubscribed,
      workspaceId: session.workspaceId,
      url,
      sessionHeader,
      open: () => openEventStream(url, sessionHeader),
    };
  };

  const openVisitorStream = async () => {
    const visitor = await visitorWithConversation();
    stream = await visitor.open();
    expect(stream.status).toBe(200);
    await vi.waitFor(() => expect(stream!.frames().map((frame) => frame.event)).toEqual(["ready"]));
    return { ...visitor, stream };
  };

  it("still delivers a reply that comes minutes after the visitor went quiet", async () => {
    const { bus, conversationId, stream: visitor, workspaceId } = await openVisitorStream();

    await vi.advanceTimersByTimeAsync(200_000);
    const messageId = randomUUID();
    const createdAt = new Date().toISOString();
    bus.publish({ type: "message.created", conversationId, workspaceId, messageId, createdAt });

    await vi.waitFor(() => expect(visitor.frames().at(-1)).toEqual({
      event: "message.created",
      data: { conversationId, messageId, createdAt },
    }));
    expect(visitor.isComplete()).toBe(false);
  });

  it("ends cleanly before the platform's request deadline, telling the visitor when to come back", async () => {
    const { bus, conversationId, stream: visitor, unsubscribed, workspaceId } = await openVisitorStream();

    // A minute short of the deadline leaves room for the frontend's proxy hop and the session
    // lookups that run before the stream opens, both of which count against the same 300 s.
    await vi.advanceTimersByTimeAsync(PLATFORM_REQUEST_DEADLINE_MS - 60_000);

    await vi.waitFor(() => expect(visitor.isComplete()).toBe(true));
    const last = visitor.frames().at(-1);
    expect(last).toEqual({ event: "end", data: { conversationId }, retry: expect.any(Number) });
    expect(last?.retry).toBeGreaterThan(0);
    expect(last?.retry).toBeLessThanOrEqual(5_000);

    // The stream let go of its subscription: a later message goes nowhere, and the visitor reads
    // it from the tail when the next stream opens with `ready`.
    expect(unsubscribed).toHaveBeenCalledOnce();
    bus.publish({ type: "message.created", conversationId, workspaceId, messageId: randomUUID(), createdAt: new Date().toISOString() });
    expect(visitor.frames().filter((frame) => frame.event === "message.created")).toEqual([]);
  });

  it("leaves nothing running once the visitor closes the stream", async () => {
    const { stream: visitor, unsubscribed } = await openVisitorStream();

    visitor.close();

    await vi.waitFor(() => expect(unsubscribed).toHaveBeenCalledOnce());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("takes no subscription for a visitor who left while the stream was being set up", async () => {
    const visitor = await visitorWithConversation();
    const repository = visitor.dependencies.conversationRepository;
    const lookup = repository.findByIdAndAnonymousSession.bind(repository);
    let lookupStarted!: () => void;
    let releaseLookup!: () => void;
    const started = new Promise<void>((resolve) => {
      lookupStarted = resolve;
    });
    const released = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    let lookupDone = false;
    repository.findByIdAndAnonymousSession = async (...args) => {
      lookupStarted();
      await released;
      try {
        return await lookup(...args);
      } finally {
        lookupDone = true;
      }
    };
    const serverSockets: Socket[] = [];
    server!.on("connection", (socket: Socket) => serverSockets.push(socket));

    const leaving = get(visitor.url, { headers: { accept: "text/event-stream", ...visitor.sessionHeader } });
    leaving.on("error", () => undefined);
    await started;
    leaving.destroy();
    await vi.waitFor(() => expect(serverSockets.every((socket) => socket.destroyed)).toBe(true));
    releaseLookup();
    await vi.waitFor(() => expect(lookupDone).toBe(true));
    await new Promise((resolve) => setImmediate(resolve));

    expect(visitor.subscribed).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
