import { Writable } from "node:stream";

import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from "kysely";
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
    const state = {
      getConfig: async () => {
        throw connectionLost();
      },
      setErrorStatus: async () => {},
    };
    startPollingLoop({ logger, db, state } as unknown as WordpressSyncDeps);

    await vi.advanceTimersByTimeAsync(30_000);

    const line = lines.find((entry) => entry["msg"] === "wordpress poll tick failed");
    expect(line).toMatchObject({ errorClass: "Error", reason: "connection_lost" });
    expect(JSON.stringify(line)).not.toContain("Connection terminated");
  });

  it("names a pool connect timeout by its wrapped cause, as pg-pool raises it", async () => {
    const { lines, logger } = captureLogger();
    const failure = new Error("Connection terminated due to connection timeout", {
      cause: new Error("Connection terminated unexpectedly"),
    });
    const db = {
      getExecutor: () => {
        throw failure;
      },
    };
    const state = {
      getConfig: async () => {
        throw connectionLost();
      },
      setErrorStatus: async () => {},
    };
    startPollingLoop({ logger, db, state } as unknown as WordpressSyncDeps);

    await vi.advanceTimersByTimeAsync(30_000);

    const line = lines.find((entry) => entry["msg"] === "wordpress poll tick failed");
    expect(line).toMatchObject({ reason: "connect_timeout" });
  });

  it("names the failure on the workspace line when the connection drops mid-poll", async () => {
    const { lines, logger } = captureLogger();
    let queries = 0;
    const connection = {
      executeQuery: async () => {
        queries += 1;
        if (queries === 1) return { rows: [] };
        if (queries === 2) return { rows: [{ workspace_id: "workspace-1" }] };
        return { rows: [] };
      },
      streamQuery: async function* () {},
    };
    const db = new Kysely({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => ({
          init: async () => {},
          acquireConnection: async () => connection,
          beginTransaction: async () => {},
          commitTransaction: async () => {},
          rollbackTransaction: async () => {},
          releaseConnection: async () => {},
          destroy: async () => {},
        }),
        createIntrospector: (kysely: Kysely<unknown>) => new PostgresIntrospector(kysely),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
    const state = {
      getConfig: async () => {
        throw connectionLost();
      },
      setErrorStatus: async () => {},
    };
    startPollingLoop({ logger, db, state } as unknown as WordpressSyncDeps);

    await vi.advanceTimersByTimeAsync(30_000);

    const line = lines.find((entry) => entry["msg"] === "wordpress poll workspace failed");
    expect(line).toMatchObject({ workspaceId: "workspace-1", reason: "connection_lost" });
  });
});
