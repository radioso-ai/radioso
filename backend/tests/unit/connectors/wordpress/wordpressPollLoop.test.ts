import { Writable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  startPollingLoop,
  stopPollingLoop,
  type WordpressSyncDeps,
} from "../../../../src/modules/connectors/plugins/wordpress/wordpressSyncService.js";
import { createLogger } from "../../../../src/shared/observability/logger.js";

const captureLogger = () => {
  const lines: Array<Record<string, unknown>> = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      done();
    },
  });
  return { lines, logger: createLogger("debug", destination) };
};

// What pg raises when the database drops a connection: a plain Error with a fixed message and no
// code, which the log serializer reduces to the bare class name.
const connectionLost = () => new Error("Connection terminated unexpectedly");

describe("wordpress poll loop", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    stopPollingLoop();
    vi.useRealTimers();
  });

  it("names the database connection failure when a tick cannot reach the database", async () => {
    const { lines, logger } = captureLogger();
    const db = {
      getExecutor: () => {
        throw connectionLost();
      },
    };
    startPollingLoop({ logger, db } as unknown as WordpressSyncDeps);

    await vi.advanceTimersByTimeAsync(30_000);

    const line = lines.find((entry) => entry["msg"] === "wordpress poll tick failed");
    expect(line).toMatchObject({ errorClass: "Error", reason: "connection_lost" });
    expect(JSON.stringify(line)).not.toContain("Connection terminated");
  });
});
