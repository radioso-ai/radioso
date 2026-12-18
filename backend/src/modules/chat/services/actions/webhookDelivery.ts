import { createHmac } from "node:crypto";

import { isLocalDevelopmentHttpUrl } from "../../../../shared/domain/publicNetwork.js";
import { fetchPublicUrl } from "../../../../shared/infra/http/publicUrlFetch.js";

export interface WebhookHttpClient {
  post(request: {
    url: string;
    rawBody: string;
    headers: Record<string, string>;
  }): Promise<void>;
}

/**
 * Asserts an outbound URL resolves to a publicly routable host. Throwing rejects
 * the URL before visitor data leaves the worker.
 */
type WebhookUrlGuard = (url: string) => Promise<void>;

const DEFAULT_WEBHOOK_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_WEBHOOK_REDIRECTS = 3;

export class FetchWebhookHttpClient implements WebhookHttpClient {
  constructor(
    private readonly assertPublicUrl: WebhookUrlGuard,
    private readonly options: {
      timeoutMs?: number;
      maxRedirects?: number;
      /** Plain http to this machine skips the public-host guard; only a local development stack sets it. */
      allowHttpLoopback?: boolean;
      fetchImpl?: typeof fetch;
    } = {},
  ) {}

  async post(request: { url: string; rawBody: string; headers: Record<string, string> }): Promise<void> {
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS;
    const maxRedirects = this.options.maxRedirects ?? DEFAULT_MAX_WEBHOOK_REDIRECTS;
    let currentUrl = request.url;

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      // Only the configured URL may skip the guard: a redirect from elsewhere never lands on this machine.
      const loopback = hop === 0 && this.options.allowHttpLoopback === true && isLocalDevelopmentHttpUrl(currentUrl);
      if (!loopback) await this.assertPublicUrl(currentUrl);
      const response = await (loopback ? fetch : (this.options.fetchImpl ?? fetchPublicUrl))(currentUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...request.headers },
        body: request.rawBody,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          throw new Error(`Webhook redirect (${response.status}) had no location`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      if (!response.ok) {
        throw new Error(`Webhook POST failed with status ${response.status}`);
      }
      return;
    }
    throw new Error(`Webhook exceeded ${maxRedirects} redirects`);
  }
}

const signaturePayload = (timestamp: string, rawBody: string): string =>
  `${timestamp}.${rawBody}`;

const signatureDigest = (input: { rawBody: string; secret: string; timestamp: string }): string =>
  createHmac("sha256", input.secret)
    .update(signaturePayload(input.timestamp, input.rawBody))
    .digest("hex");

export const createSignedWebhookHeaders = (input: {
  rawBody: string;
  secret: string;
  idempotencyKey: string;
  timestamp?: string;
}): Record<string, string> => {
  const timestamp = input.timestamp ?? Math.floor(Date.now() / 1000).toString();
  const digest = signatureDigest({ rawBody: input.rawBody, secret: input.secret, timestamp });
  return {
    "Idempotency-Key": input.idempotencyKey,
    "X-Radioso-Timestamp": timestamp,
    "X-Radioso-Signature": `sha256=${digest}`,
  };
};
