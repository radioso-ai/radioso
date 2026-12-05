import type { Response } from "express";

import { CHAT_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";

/** Comment frames keep idle proxies from closing a quiet stream. */
const HEARTBEAT_MS = 25_000;

type PublicConversationStreamEvent =
  | { name: "ready"; payload: { conversationId: string } }
  | { name: "message.created"; payload: { conversationId: string; messageId: string; createdAt: string } };

/** Sends one event to the visitor; the presenter drops it once the stream has ended. */
type SendPublicConversationEvent = (event: PublicConversationStreamEvent) => void;

const streamLifetimeMs = (): number => {
  const { min, max } = CHAT_BEHAVIOR.streaming.visitorEventStreamLifetimeMs;
  return min + Math.floor(Math.random() * (max - min));
};

/**
 * Serves a visitor's conversation events as server-sent events. `subscribe` starts delivery and
 * returns its unsubscribe. The stream opens with `ready` and ends on its own before the platform's
 * request deadline, with `end` and a `retry:` hint; the client's next stream opens with `ready`,
 * which sends it to the tail for anything stored in between.
 */
export const sendPublicConversationEvents = (
  res: Response,
  conversationId: string,
  subscribe: (send: SendPublicConversationEvent) => () => void,
): void => {
  // The visitor may have left during the lookups before this; a subscription and timers for a
  // closed connection would only run until the lifetime ends them.
  if (res.destroyed || res.req.socket.destroyed) {
    return;
  }
  let closed = false;
  const writable = () => !closed && !res.writableEnded && !res.destroyed;
  const send: SendPublicConversationEvent = ({ name, payload }) => {
    if (writable()) {
      res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
    }
  };

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const unsubscribe = subscribe(send);
  send({ name: "ready", payload: { conversationId } });
  const heartbeat = setInterval(() => {
    if (writable()) {
      res.write(": heartbeat\n\n");
    }
  }, HEARTBEAT_MS);
  const lifetime = setTimeout(() => {
    if (writable()) {
      const retry = CHAT_BEHAVIOR.streaming.visitorEventStreamReconnectMs;
      res.end(`event: end\nretry: ${retry}\ndata: ${JSON.stringify({ conversationId })}\n\n`);
    }
    release();
  }, streamLifetimeMs());

  function release() {
    if (closed) {
      return;
    }
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(lifetime);
    unsubscribe();
  }
  res.req.on("close", release);
  res.on("close", release);
};
