import { FetchContactWebhookHttpClient } from "../../modules/chat/composition.js";
import { fetchPublicUrl } from "../../shared/infra/http/publicUrlFetch.js";
import { allowsHttpLoopbackWebhooks, type Env } from "../config/env.js";

/**
 * The client that posts a hand-off or contact notice's webhook. Every hop meets the public-host
 * guard; plain http to this machine passes only where the webhook destinations' loopback rule
 * allows it (outside production, with WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK set).
 */
export const buildContactWebhookClient = (
  env: Pick<Env, "NODE_ENV" | "WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK">,
  assertPublicUrl: (url: string) => Promise<void>,
): FetchContactWebhookHttpClient =>
  new FetchContactWebhookHttpClient(assertPublicUrl, {
    allowHttpLoopback: allowsHttpLoopbackWebhooks(env),
    fetchImpl: fetchPublicUrl,
  });
