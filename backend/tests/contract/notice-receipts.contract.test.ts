import request from "supertest";
import { describe, expect, it } from "vitest";

import {
  NoticeReceiptTokenSigner,
  NoticeReceipts,
  NotificationRecipientTokenSigner,
  type NoticeReceiptRecording,
} from "../../src/modules/operatorNotifications/public.js";
import { createTestApp, createTestEnv } from "../support/testApp.js";

const DELIVERY = "018f4c41-a873-7ad5-b1ab-45f4f83c6220";
const SECRET = createTestEnv().SESSION_COOKIE_SECRET;

/** A store that has the copy's row once, as a real one does, and a clock the test moves. */
const harness = (initial: NoticeReceiptRecording | "row") => {
  let received = false;
  const calls: string[] = [];
  const clock = { now: new Date() };
  const issuedAt = new Date();
  const receipts = new NoticeReceipts({
    signer: new NoticeReceiptTokenSigner(SECRET, { now: () => issuedAt }),
    store: {
      recordReceipt: async (deliveryId) => {
        calls.push(deliveryId);
        if (initial !== "row") return initial;
        if (received) return { status: "repeat" };
        received = true;
        return { status: "recorded", workspaceId: "w", agentId: null, requestId: "r", sentAt: issuedAt };
      },
    },
    now: () => clock.now,
  });
  const { app } = createTestApp({ noticeReceipts: receipts });
  const token = new NoticeReceiptTokenSigner(SECRET, { now: () => issuedAt }).sign(DELIVERY);
  return { app, token, calls, clock, issuedAt };
};

const expectHardened = (response: request.Response): void => {
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.headers["referrer-policy"]).toBe("no-referrer");
  expect(response.headers["x-robots-tag"]).toBe("noindex");
  expect(response.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  expect(response.headers["content-type"]).toContain("text/html");
};

describe("notice receipt routes", () => {
  it("shows a button on GET and writes nothing", async () => {
    const h = harness("row");

    const page = await request(h.app).get("/api/v1/notice-receipts").query({ token: h.token }).expect(200);

    expect(page.text).toContain("Yes, I got it");
    expect(page.text).toContain('method="post"');
    expect(page.text).toContain(`name="token" value="${h.token}"`);
    expectHardened(page);
    expect(h.calls).toEqual([]);
  });

  it("names no workspace, agent, address or sender, and links nowhere", async () => {
    const h = harness("row");

    const page = await request(h.app).get("/api/v1/notice-receipts").query({ token: h.token }).expect(200);
    const thanks = await request(h.app).post("/api/v1/notice-receipts").type("form").send({ token: h.token }).expect(200);

    for (const html of [page.text, thanks.text]) {
      expect(html).not.toContain("<a ");
      expect(html).not.toMatch(/@|stillwater/iu);
    }
    expect(thanks.text).toContain("Thanks. Radioso recorded that this notice reached you.");
  });

  it("records on POST once and repeats idempotently with the same page", async () => {
    const h = harness("row");

    const first = await request(h.app).post("/api/v1/notice-receipts").type("form").send({ token: h.token }).expect(200);
    const second = await request(h.app).post("/api/v1/notice-receipts").type("form").send({ token: h.token }).expect(200);

    expect(second.text).toBe(first.text);
    expectHardened(first);
    expect(h.calls).toEqual([DELIVERY, DELIVERY]);
  });

  it("asks to try again within two minutes of the send while the copy's row is not written yet", async () => {
    const h = harness({ status: "missing" });

    const response = await request(h.app).post("/api/v1/notice-receipts").type("form").send({ token: h.token }).expect(409);

    expect(response.text).toContain("Try again in a minute.");
    expectHardened(response);
  });

  it("answers one identical 410 body for every bad token", async () => {
    const stale = harness({ status: "missing" });
    stale.clock.now = new Date(stale.issuedAt.getTime() + 3 * 60 * 1000);
    const unusable = harness({ status: "unusable" });
    const expired = harness("row");
    expired.clock.now = new Date(expired.issuedAt.getTime() + 8 * 24 * 60 * 60 * 1000);
    const wrongKind = new NotificationRecipientTokenSigner(SECRET).sign(DELIVERY, "revoke");
    const forged = `${stale.token.split(".")[0]}.${"A".repeat(43)}`;

    const bodies: string[] = [];
    for (const [app, token] of [
      [stale.app, stale.token], [unusable.app, unusable.token], [expired.app, expired.token],
      [stale.app, wrongKind], [stale.app, forged], [stale.app, "garbage"], [stale.app, ""],
    ] as const) {
      const post = await request(app).post("/api/v1/notice-receipts").type("form").send({ token }).expect(410);
      expectHardened(post);
      bodies.push(post.text);
      if (token) {
        const get = await request(app).get("/api/v1/notice-receipts").query({ token });
        if (get.status === 410) bodies.push(get.text);
      }
    }
    const missing = await request(stale.app).post("/api/v1/notice-receipts").expect(410);
    bodies.push(missing.text);

    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).toContain("This link is no longer active.");
  });
});
