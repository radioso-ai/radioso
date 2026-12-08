import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  recoverPendingInboundMessages,
  startRecoverySweeps,
} from "../../../../src/modules/connectors/plugins/whatsapp/whatsappRecoverySweep.js";
import { InMemoryWhatsAppPersistence } from "./support/inMemoryWhatsAppPersistence.js";
import type { WhatsAppMessageLogRecord } from "../../../../src/modules/connectors/plugins/whatsapp/whatsappPersistence.js";

const textPayload = (wamid: string) => ({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ value: {
    metadata: { phone_number_id: "phone-1" },
    contacts: [{ wa_id: "15550001", profile: { name: "Visitor" } }],
    messages: [{ id: wamid, from: "15550001", timestamp: "1700000000", type: "text", text: { body: "Hello" } }],
  } }] }],
});

const logRecord = (wamid: string, payload: Record<string, unknown> = textPayload(wamid)): WhatsAppMessageLogRecord => ({
  id: `log-${wamid}`,
  wamid,
  direction: "inbound",
  workspaceId: "workspace-1",
  waId: "15550001",
  messageType: "text",
  payload,
  status: "received",
  errorDetails: null,
  createdAt: new Date(),
});

const setup = (logs: WhatsAppMessageLogRecord[]) => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const persistence = {
    claimRecoverableInboundLogs: vi.fn().mockResolvedValue(logs),
    updateMessageLogStatus: vi.fn().mockResolvedValue(undefined),
  };
  const messageHandler = { holds: vi.fn().mockReturnValue(false), handleInboundMessage: vi.fn().mockResolvedValue(undefined) };
  const sweep = () =>
    recoverPendingInboundMessages({ connectorId: "whatsapp", persistence, messageHandler, logger, leaseMs: 1000 });
  return { logger, persistence, messageHandler, sweep };
};

describe("WhatsApp recovery sweep", () => {
  it("hands every other claimed message over when marking a malformed one failed throws", async () => {
    const { persistence, messageHandler, logger, sweep } = setup([logRecord("wamid-bad", { entry: [] }), logRecord("wamid-ok")]);
    persistence.updateMessageLogStatus.mockRejectedValueOnce(new Error("connection terminated"));

    await expect(sweep()).resolves.toBeUndefined();

    expect(messageHandler.handleInboundMessage).toHaveBeenCalledTimes(1);
    expect(messageHandler.handleInboundMessage).toHaveBeenCalledWith(expect.objectContaining({ wamid: "wamid-ok" }));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "hand_over", errorClass: "Error", messageLogId: "log-wamid-bad" }),
      expect.any(String),
    );
  });

  it("does not log message text, numbers or error messages", async () => {
    const { persistence, logger, sweep } = setup([logRecord("wamid-bad", { entry: [] })]);
    persistence.updateMessageLogStatus.mockRejectedValueOnce(new Error("secret detail 15550001"));

    await sweep();

    expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/secret detail|15550001|Hello/);
  });
});

describe("scheduled recovery sweeps", () => {
  const pgShapedFailures: Array<[string, Error, Record<string, string>]> = [
    ["a lost connection", new Error("Connection terminated unexpectedly"), { reason: "connection_lost" }],
    ["a server restart", Object.assign(new Error("terminating connection"), { code: "57P01" }), { reason: "server_unavailable", sqlState: "57P01" }],
    ["a reset socket", Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }), { sqlState: "ECONNRESET" }],
  ];

  const scheduled = async (failFirstClaims: Error[]) => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const persistence = new InMemoryWhatsAppPersistence();
    await persistence.createMessageLog({
      wamid: "wamid-1", direction: "inbound", workspaceId: "workspace-1", waId: "15550001",
      messageType: "text", payload: textPayload("wamid-1"), status: "received",
    });
    const failures = [...failFirstClaims];
    const claim = persistence.claimRecoverableInboundLogs.bind(persistence);
    persistence.claimRecoverableInboundLogs = async (leaseMs) => {
      const failure = failures.shift();
      if (failure) {
        throw failure;
      }
      return claim(leaseMs);
    };
    const messageHandler = { holds: vi.fn().mockReturnValue(false), handleInboundMessage: vi.fn().mockResolvedValue(undefined) };
    const sweeps = await startRecoverySweeps({
      connectorId: "whatsapp",
      logger,
      intervalMs: 1000,
      sweep: () => recoverPendingInboundMessages({ connectorId: "whatsapp", persistence, messageHandler, logger, leaseMs: 500 }),
    });
    return { logger, messageHandler, sweeps };
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(pgShapedFailures)("names the cause of %s and hands the message over on the next tick", async (_name, error, expected) => {
    const { logger, messageHandler, sweeps } = await scheduled([error]);
    // The startup sweep failed: nothing is handed over yet, and the failure is a warning with its cause.
    expect(messageHandler.handleInboundMessage).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "claim", errorClass: "Error", consecutiveFailures: 1, ...expected }),
      expect.any(String),
    );
    expect(logger.error).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);

    expect(messageHandler.handleInboundMessage).toHaveBeenCalledWith(expect.objectContaining({ wamid: "wamid-1" }));
    await sweeps.stop();
  });

  it("logs an error once the failure persists, and stops retrying after stop", async () => {
    const boom = new Error("Connection terminated unexpectedly");
    const { logger, messageHandler, sweeps } = await scheduled([boom, boom, boom]);

    await vi.advanceTimersByTimeAsync(2000);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ consecutiveFailures: 3, reason: "connection_lost" }),
      "WhatsApp recovery sweep failed",
    );
    await sweeps.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(messageHandler.handleInboundMessage).not.toHaveBeenCalled();
  });

  it("starts the timer even when the startup sweep failed", async () => {
    const { messageHandler, sweeps } = await scheduled([new Error("Connection terminated unexpectedly")]);

    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(messageHandler.handleInboundMessage).toHaveBeenCalledTimes(1);
    await sweeps.stop();
  });

  it("keeps message text, numbers and error messages out of the log", async () => {
    const { logger, sweeps } = await scheduled([new Error("secret detail 15550001 Hello")]);

    expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/secret detail|15550001|Hello/);
    await sweeps.stop();
  });
});
