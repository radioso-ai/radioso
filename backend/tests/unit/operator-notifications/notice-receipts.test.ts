import { describe, expect, it, vi } from "vitest";

import {
  NoticeReceiptTokenSigner,
  NoticeReceipts,
  type NoticeReceiptStore,
} from "../../../src/modules/operatorNotifications/public.js";

const SECRET = "a deployment secret that is long enough";
const DELIVERY = "018f4c41-a873-7ad5-b1ab-45f4f83c6220";
const ISSUED = new Date("2026-12-18T12:00:00.000Z");

const setup = (recording: Awaited<ReturnType<NoticeReceiptStore["recordReceipt"]>>, nowMs = ISSUED.getTime() + 60 * 60 * 1000) => {
  const signer = new NoticeReceiptTokenSigner(SECRET, { now: () => ISSUED });
  const recordReceipt = vi.fn(async () => recording);
  const audit = vi.fn(async () => undefined);
  const emit = vi.fn(async () => null);
  const incrementCounter = vi.fn();
  const observeHistogram = vi.fn();
  const info = vi.fn();
  const receipts = new NoticeReceipts({
    signer,
    store: { recordReceipt },
    audit: { record: audit },
    telemetry: { emit },
    metrics: { incrementCounter, observeHistogram },
    logger: { info },
    now: () => new Date(nowMs),
  });
  return { receipts, info, token: signer.sign(DELIVERY), recordReceipt, audit, emit, incrementCounter, observeHistogram };
};

const recorded = {
  status: "recorded" as const,
  workspaceId: "ws-1",
  agentId: "ag-1",
  requestId: "req-1",
  sentAt: new Date(ISSUED.getTime()),
};

describe("NoticeReceipts", () => {
  it("looks at a token without writing anything", () => {
    const { receipts, token, recordReceipt } = setup(recorded);

    expect(receipts.isValid(token)).toBe(true);
    expect(receipts.isValid("forged")).toBe(false);
    expect(recordReceipt).not.toHaveBeenCalled();
  });

  it("records a receipt once, with an audit event that names ids and no address", async () => {
    const { receipts, token, recordReceipt, audit, emit, incrementCounter, observeHistogram } = setup(recorded);

    expect(await receipts.confirm(token)).toBe("recorded");

    expect(recordReceipt).toHaveBeenCalledWith(DELIVERY, expect.any(Date));
    expect(audit).toHaveBeenCalledWith({
      accountId: null,
      workspaceId: "ws-1",
      eventType: "operator_notification.receipt_recorded",
      eventStatus: "success",
      metadata: { agentId: "ag-1", requestId: "req-1", deliveryId: DELIVERY },
    });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: "notice.receipt_recorded" }));
    expect(incrementCounter).toHaveBeenCalledWith("notice_receipts_total", expect.objectContaining({ labels: { result: "recorded" } }));
    expect(observeHistogram).toHaveBeenCalledWith("notice_receipt_seconds", expect.objectContaining({ value: 3600 }));
    expect(JSON.stringify([audit.mock.calls, emit.mock.calls])).not.toMatch(/@|token/);
  });

  it("repeats idempotently without auditing a second time", async () => {
    const { receipts, token, audit, incrementCounter } = setup({ status: "repeat" });

    expect(await receipts.confirm(token)).toBe("repeat");
    expect(audit).not.toHaveBeenCalled();
    expect(incrementCounter).toHaveBeenCalledWith("notice_receipts_total", expect.objectContaining({ labels: { result: "repeat" } }));
  });

  it("asks to try again while a fresh copy's row is not written yet, then treats it as gone", async () => {
    const fresh = setup({ status: "missing" }, ISSUED.getTime() + 119_000);
    expect(await fresh.receipts.confirm(fresh.token)).toBe("not_ready");

    const stale = setup({ status: "missing" }, ISSUED.getTime() + 121_000);
    expect(await stale.receipts.confirm(stale.token)).toBe("invalid");
  });

  it("treats a row that is not a sent test copy as invalid", async () => {
    const { receipts, token } = setup({ status: "unusable" });

    expect(await receipts.confirm(token)).toBe("invalid");
  });

  it("logs a refused receipt by its result alone, never the token", async () => {
    const { receipts, info, token } = setup({ status: "unusable" });

    await receipts.confirm(token);
    await receipts.confirm("forged-token-value");

    expect(info).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledWith({ event: "notice_receipt_refused", result: "invalid" }, "notice_receipt_refused");
    expect(JSON.stringify(info.mock.calls)).not.toContain("forged-token-value");
  });

  it("answers invalid for a forged, wrong or expired token without touching the store", async () => {
    const { receipts, recordReceipt, token } = setup(recorded, ISSUED.getTime() + 8 * 24 * 60 * 60 * 1000);

    expect(await receipts.confirm(token)).toBe("invalid");
    expect(await receipts.confirm("not-a-token")).toBe("invalid");
    expect(recordReceipt).not.toHaveBeenCalled();
  });
});
