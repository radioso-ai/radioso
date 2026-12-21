import { describe, expect, it } from "vitest";

import { handOffDeliveryOf, handOffResultOf, latestNoticeOf, type HandOffResult } from "../../../src/modules/onboarding/domain/handOffDelivery.js";

describe("a hand-off's delivery row", () => {
  it.each([
    ["sent", { outcome: "sent" }],
    ["not_dispatched", { outcome: "not_dispatched" }],
    ["skipped_cap", { outcome: "refused", reason: "skipped_cap" }],
    ["skipped_unconfirmed", { outcome: "refused", reason: "skipped_unconfirmed" }],
    ["skipped_revoked", { outcome: "refused", reason: "skipped_revoked" }],
    ["skipped_suppressed", { outcome: "refused", reason: "skipped_suppressed" }],
    ["failed", { outcome: "refused", reason: "failed" }],
  ])("reads %s as the notice's outcome", (row, expected) => {
    expect(handOffDeliveryOf(row)).toEqual(expected);
  });

  it("reads an outcome no table constraint allows as a failed notice rather than a sent one", () => {
    expect(handOffDeliveryOf("something_new")).toEqual({ outcome: "refused", reason: "failed" });
  });
});

describe("the result a first conversation's card reports", () => {
  const result = (input: Parameters<typeof handOffResultOf>[0]): HandOffResult => handOffResultOf(input);

  it("says the notice went out when the delivery was sent", () => {
    expect(result({ delivery: "sent", routineHandedOff: true, routineRunning: false })).toEqual({ kind: "handoff_sent" });
  });

  it("says the notice was recorded, not sent, under the log or noop mail driver", () => {
    expect(result({ delivery: "not_dispatched", routineHandedOff: true, routineRunning: false })).toEqual({ kind: "mail_not_sent" });
  });

  it("names the reason a notice was refused", () => {
    expect(result({ delivery: "skipped_cap", routineHandedOff: false, routineRunning: false })).toEqual({ kind: "notice_refused", reason: "skipped_cap" });
    expect(result({ delivery: "failed", routineHandedOff: true, routineRunning: false })).toEqual({ kind: "notice_refused", reason: "failed" });
  });

  it("says the notice is queued while a routine handed off and no delivery row exists yet", () => {
    expect(result({ delivery: null, routineHandedOff: true, routineRunning: false })).toEqual({ kind: "notice_queued" });
  });

  it("says the conversation was answered when nothing was handed off", () => {
    expect(result({ delivery: null, routineHandedOff: false, routineRunning: false })).toEqual({ kind: "answered" });
  });

  it("says the routine is still running, so far, while a run is open and nothing was handed off", () => {
    expect(result({ delivery: null, routineHandedOff: false, routineRunning: true })).toEqual({ kind: "routine_running" });
  });

  it("lets a recorded delivery or a hand-off outrank a run that is still open", () => {
    expect(result({ delivery: "sent", routineHandedOff: false, routineRunning: true })).toEqual({ kind: "handoff_sent" });
    expect(result({ delivery: null, routineHandedOff: true, routineRunning: true })).toEqual({ kind: "notice_queued" });
  });
});

describe("latestNoticeOf", () => {
  const row = (requestId: string, outcome: string, channel: "email" | "webhook" = "email") => ({ requestId, outcome, channel });

  it("has no notice without rows", () => {
    expect(latestNoticeOf([])).toBeNull();
  });

  it("speaks for the newest notice only", () => {
    expect(latestNoticeOf([row("b", "failed"), row("a", "sent")])).toEqual(row("b", "failed"));
  });

  it("counts a notice as sent when any of its copies went out, mail or webhook", () => {
    expect(latestNoticeOf([row("b", "not_dispatched"), row("b", "sent", "webhook"), row("a", "failed")])).toEqual(row("b", "sent", "webhook"));
  });

  it("names the person: a sent mail speaks for the notice before a sent webhook, whatever their order", () => {
    expect(latestNoticeOf([row("b", "sent", "webhook"), row("b", "sent", "email")])).toEqual(row("b", "sent", "email"));
  });

  it("keeps the mail-setup hint: a recorded mail outranks a failed webhook, and a failed row never beats it", () => {
    expect(latestNoticeOf([row("b", "failed", "webhook"), row("b", "not_dispatched", "email")])).toEqual(row("b", "not_dispatched", "email"));
    expect(latestNoticeOf([row("b", "not_dispatched", "email"), row("b", "failed", "webhook")])).toEqual(row("b", "not_dispatched", "email"));
  });

  it("falls back to the newest row of a notice none of whose copies went out", () => {
    expect(latestNoticeOf([row("b", "skipped_unconfirmed"), row("b", "skipped_cap")])).toEqual(row("b", "skipped_unconfirmed"));
  });
});
