import { describe, expect, it } from "vitest";

import { handOffDeliveryOf, handOffResultOf, type HandOffResult } from "../../../src/modules/onboarding/domain/handOffDelivery.js";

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
