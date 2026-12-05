import { describe, expect, it, vi } from "vitest";

import {
  RecoverySweepFailureLog,
  recoverPendingInboundMessages,
} from "../../../../src/modules/connectors/plugins/whatsapp/whatsappRecoverySweep.js";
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

  it("throws when nothing could be claimed, so the next tick retries", async () => {
    const { persistence, sweep } = setup([]);
    persistence.claimRecoverableInboundLogs.mockRejectedValueOnce(new Error("connection terminated"));

    await expect(sweep()).rejects.toThrow("connection terminated");
    await expect(sweep()).resolves.toBeUndefined();
  });
});

describe("RecoverySweepFailureLog", () => {
  it("warns on a blip and errors once the failure persists, with a diagnosable cause", () => {
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const failures = new RecoverySweepFailureLog("whatsapp", logger);

    failures.failed(new Error("boom"));
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "claim", errorClass: "Error", consecutiveFailures: 1 }),
      expect.any(String),
    );
    expect(logger.error).not.toHaveBeenCalled();

    failures.failed(new Error("boom"));
    failures.failed(new Error("boom"));
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ consecutiveFailures: 3 }), "WhatsApp recovery sweep failed");

    failures.succeeded();
    failures.failed(new Error("boom"));
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
