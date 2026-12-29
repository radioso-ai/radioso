import { REDACTED_VALUE } from "@radioso/conversation-contract";
import { describe, expect, it } from "vitest";

import {
  actionResultCandidates,
  readRecordedActionResults,
  RECORDED_ACTION_RESULT_LIMITS,
  statedActionResults,
  withoutEchoes,
} from "../../../src/shared/domain/recordedActionResult.js";

const recorded = (outputs: Record<string, unknown>, reply: string) =>
  statedActionResults(withoutEchoes(actionResultCandidates({ skillName: "open_ticket", outputs }), null), reply);

const values = (outputs: Record<string, unknown>, reply: string) => recorded(outputs, reply).map((result) => result.value);

describe("what a reply records of its turn's action results", () => {
  it("records the value the reply gave the visitor, with the skill and output it came from", () => {
    expect(recorded({ reference: "VLM-4821" }, "Your request is in. The reference is **VLM-4821**.")).toEqual([
      { skillName: "open_ticket", output: "reference", value: "VLM-4821" },
    ]);
  });

  it("records nothing the reply left out, so an internal output never surfaces later", () => {
    expect(values({ reference: "VLM-4821", assigneeId: "usr_99f2", queue: "tier-2-escalations" }, "Your reference is VLM-4821.")).toEqual(["VLM-4821"]);
  });

  it("matches a value whole, never inside a longer one", () => {
    expect(values({ id: 4821 }, "Your reference is VLM-4821.")).toEqual([]);
    expect(values({ id: 4821 }, "Your reference is 48213.")).toEqual([]);
    expect(values({ amount: 1250 }, "The deposit is 1250.50 euros.")).toEqual([]);
    expect(values({ id: 4821 }, "See https://desk.homes.example/t/4821-b for it.")).toEqual([]);
    expect(values({ id: 4821 }, "Your number is 4821.")).toEqual(["4821"]);
    expect(values({ id: "4821" }, "Your number (#4821), as asked.")).toEqual(["4821"]);
  });

  it("finds a value written without spaces around it in a script that uses none", () => {
    expect(values({ reference: "VLM-4821" }, "您的预订编号是VLM-4821。")).toEqual(["VLM-4821"]);
    expect(values({ host: "田中太郎" }, "担当は田中太郎です。")).toEqual(["田中太郎"]);
  });

  it("reads past line breaks and repeated spaces, but not past a different letter case", () => {
    expect(values({ slot: "Thu 14 March, 15:00" }, "Booked for Thu 14\n March,  15:00.")).toEqual(["Thu 14 March, 15:00"]);
    expect(values({ reference: "VLM-4821" }, "Your reference is vlm-4821.")).toEqual([]);
  });

  it.each([
    ["a boolean", { sent: true }, "It is true that the request was sent."],
    ["a single digit", { count: 2 }, "I sent 2 requests."],
    ["a value under four characters", { code: "A12" }, "Your code is A12."],
    ["a status word", { status: "completed" }, "Your request is completed."],
    ["a capitalised status word", { status: "Confirmed" }, "Confirmed! See you there."],
    ["a joined status word", { status: "in_progress" }, "The state is in_progress."],
    ["a status word in another language", { stato: "Confermata" }, "Confermata: ci vediamo a gennaio."],
    ["null", { reference: null }, "Your reference is null."],
  ])("does not count %s", (_label, outputs, reply) => {
    expect(values(outputs, reply)).toEqual([]);
  });

  it("counts a reference of capital letters, a name of several words and an address", () => {
    const outputs = { booking: "XJQWER", host: "Dana Whitfield", link: "https://desk.homes.example/t/9" };
    expect(values(outputs, "Booking XJQWER with Dana Whitfield: [details](https://desk.homes.example/t/9).")).toEqual([
      "XJQWER", "Dana Whitfield", "https://desk.homes.example/t/9",
    ]);
  });

  it("reads nested outputs by their path, without the name of a container that holds everything", () => {
    expect(recorded({ structuredContent: { ticket: { reference: "VLM-4821" }, ok: true } }, "Reference: VLM-4821")).toEqual([
      { skillName: "open_ticket", output: "ticket.reference", value: "VLM-4821" },
    ]);
  });

  it.each([
    ["with a space", { "Booking Reference": "VLM-4821" }],
    ["with a dot", { "booking.reference": "VLM-4821" }],
    ["that is an email address", { "dana@homes.example": "VLM-4821" }],
    ["that is a record's own number", { DE89370400440532013000: "VLM-4821" }],
    ["too long to carry", { [`ref${"x".repeat(RECORDED_ACTION_RESULT_LIMITS.maxCharacters)}`]: "VLM-4821" }],
  ])("keeps a value under a name %s, and leaves that name out", (_label, outputs) => {
    expect(recorded({ room: outputs, ok: true }, "Your reference is VLM-4821.")).toEqual([{ skillName: "open_ticket", value: "VLM-4821" }]);
  });

  it("reads the names tools give their outputs, in any casing or script", () => {
    const outputs = { ticketId: "TCK-9001", "booking-ref": "BKG-9002", _links: "https://desk.homes.example", addressLine2: "Garden side 4", 予約番号: "RSV-9003" };
    expect(actionResultCandidates({ skillName: "open_ticket", outputs }).map((candidate) => candidate.output)).toEqual(Object.keys(outputs));
  });

  it("leaves lists alone: a search's rows are not the result of an action", () => {
    expect(values({ results: [{ id: "HOME-1001" }], ids: ["HOME-1002"] }, "I found HOME-1001 and HOME-1002.")).toEqual([]);
  });

  it("never records a masked value", () => {
    expect(values({ account: REDACTED_VALUE, note: `Account ${REDACTED_VALUE}` }, `Account ${REDACTED_VALUE} is set.`)).toEqual([]);
  });

  it("leaves out a value too long to carry instead of cutting it short", () => {
    const long = `REF ${"9".repeat(RECORDED_ACTION_RESULT_LIMITS.maxCharacters)}`;
    expect(values({ token: long }, `Your token is ${long}.`)).toEqual([]);
  });

  it("records one value once, and at most the per-reply limit in the order the skill returned them", () => {
    expect(recorded({ id: "VLM-4821", reference: "VLM-4821" }, "Your reference is VLM-4821.")).toHaveLength(1);
    const outputs = Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`ref${index}`, `REF-100${index}`]));
    expect(values(outputs, Object.values(outputs).join(", "))).toEqual(
      Object.values(outputs).slice(0, RECORDED_ACTION_RESULT_LIMITS.perReply),
    );
  });
});

describe("a result that repeats what the skill was given", () => {
  const kept = (value: string, given: unknown) =>
    withoutEchoes([{ skillName: "open_ticket", output: "reference", path: ["reference"], names: ["reference"], value }], given).length === 1;

  it.each([
    ["in another casing and spacing", "IT60X0542811101", { account: "it60 x054 2811 101" }],
    ["inside a sentence", "Meditation Teacher Training", { message: "Is the meditation teacher-training taught in Spanish?" }],
    ["inside a sentence written without spaces", "冥想教师培训", { message: "请问冥想教师培训用西班牙语授课吗？" }],
    ["deep in a list or an object", "Garden room", { rooms: [{ title: "Garden Room" }] }],
    ["as a number", "4821", { ticket: 4821 }],
  ])("is an echo %s", (_label, value, given) => {
    expect(kept(value, given)).toBe(false);
  });

  it.each([
    ["a longer number", "4821", { phone: "+39 0554821733", page: "Rooms from 48 to 21 euros" }],
    ["a longer reference", "VLM-4821", { earlier: "VLM-48213" }],
    ["nothing", "VLM-4821", { note: "", count: null, agreed: true }],
  ])("is no echo of %s", (_label, value, given) => {
    expect(kept(value, given)).toBe(true);
  });
});

describe("a result's name that repeats what the skill was given", () => {
  const named = (given: unknown) =>
    withoutEchoes(actionResultCandidates({ skillName: "find_seat", outputs: { seats: { Barcelona: "Row 4, seat 12" }, ok: true } }), given);

  it("is left out, and the value it returned is kept", () => {
    expect(named({ city: "barcelona" })).toEqual([{ skillName: "find_seat", value: "Row 4, seat 12" }]);
  });

  it("stays when the visitor's words only happen to contain it", () => {
    expect(named({ message: "Which seats are left in Barcelona?" })).toEqual([{ skillName: "find_seat", output: "seats.Barcelona", value: "Row 4, seat 12" }]);
  });
});

describe("reading stored results back", () => {
  it("reads what was written and skips an entry of another shape", () => {
    const stored = { skillName: "open_ticket", output: "reference", value: "VLM-4821" };
    expect(readRecordedActionResults([stored, { value: 4 }, "x", { ...stored, extra: "dropped" }])).toEqual([stored, stored]);
    expect(readRecordedActionResults([{ skillName: "open_ticket", value: "VLM-4821" }])).toEqual([{ skillName: "open_ticket", value: "VLM-4821" }]);
    expect(readRecordedActionResults(null)).toEqual([]);
    expect(readRecordedActionResults({ skillName: "x" })).toEqual([]);
  });
});
