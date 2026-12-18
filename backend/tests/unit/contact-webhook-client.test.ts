import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildContactWebhookClient } from "../../src/app/composition/contactWebhookClient.js";
import { allowsHttpLoopbackWebhooks } from "../../src/app/config/env.js";

const refuseEverything = async (): Promise<void> => {
  throw new Error("not a public host");
};

describe("allowsHttpLoopbackWebhooks", () => {
  it.each([
    ["development", true, true],
    ["test", true, true],
    ["development", false, false],
    ["production", true, false],
    ["production", false, false],
  ] as const)("%s with the flag %s is %s", (NODE_ENV, WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK, expected) => {
    expect(allowsHttpLoopbackWebhooks({ NODE_ENV, WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK })).toBe(expected);
  });
});

describe("the hand-off webhook client", () => {
  let server: Server;
  let url: string;
  let received: number;

  beforeEach(async () => {
    received = 0;
    server = createServer((_request, response) => {
      received += 1;
      response.statusCode = 204;
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const post = (env: { NODE_ENV: "development" | "test" | "production"; WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK: boolean }) =>
    buildContactWebhookClient(env, refuseEverything).post({ url, rawBody: "{}", headers: { "content-type": "application/json" } });

  it("posts to a loopback http URL where the flag allows it outside production", async () => {
    await post({ NODE_ENV: "development", WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK: true });

    expect(received).toBe(1);
  });

  it("refuses a loopback URL without the flag", async () => {
    await expect(post({ NODE_ENV: "development", WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK: false })).rejects.toThrow();

    expect(received).toBe(0);
  });

  it("refuses a loopback URL in production whatever the flag says", async () => {
    await expect(post({ NODE_ENV: "production", WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK: true })).rejects.toThrow();

    expect(received).toBe(0);
  });
});
