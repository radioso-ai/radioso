import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { NoticeReceiptTokenSigner, NOTICE_RECEIPT_TOKEN_MAX_AGE_MS } from "../../../src/modules/operatorNotifications/noticeReceiptToken.js";
import { NotificationRecipientTokenSigner } from "../../../src/modules/operatorNotifications/notificationRecipientToken.js";
import { deriveTokenKey, signClaims } from "../../../src/modules/operatorNotifications/signedToken.js";

const SECRET = "a deployment secret that is long enough";
const DELIVERY_ID = "018f4c41-a873-7ad5-b1ab-45f4f83c6220";

describe("NoticeReceiptTokenSigner", () => {
  const issuedAt = new Date("2026-12-18T12:00:00.000Z");
  const signer = new NoticeReceiptTokenSigner(SECRET, { now: () => issuedAt });

  it("round-trips the delivery id and says when the token was issued", () => {
    const token = signer.sign(DELIVERY_ID);

    expect(token).not.toContain(DELIVERY_ID);
    expect(signer.verify(token)).toEqual({ deliveryId: DELIVERY_ID, issuedAt });
  });

  it("signs the same token for the same delivery and time, so a retry sends an identical link", () => {
    const later = new NoticeReceiptTokenSigner(SECRET, { now: () => new Date(issuedAt.getTime() + 60_000) });

    expect(later.sign(DELIVERY_ID, issuedAt)).toBe(signer.sign(DELIVERY_ID));
    expect(later.verify(later.sign(DELIVERY_ID, issuedAt))).toEqual({ deliveryId: DELIVERY_ID, issuedAt });
  });

  it("expires after seven days", () => {
    const token = signer.sign(DELIVERY_ID);

    expect(signer.verify(token, new Date(issuedAt.getTime() + NOTICE_RECEIPT_TOKEN_MAX_AGE_MS - 1))).not.toBeNull();
    expect(signer.verify(token, new Date(issuedAt.getTime() + NOTICE_RECEIPT_TOKEN_MAX_AGE_MS))).toBeNull();
  });

  it("rejects a token whose own lifetime exceeds the maximum, even with a valid MAC", () => {
    const key = deriveTokenKey(SECRET, "radioso:notice-receipt-token");
    const forgedLifetime = signClaims(key, {
      v: 1, a: "receipt", d: DELIVERY_ID, iat: issuedAt.getTime(), exp: issuedAt.getTime() + NOTICE_RECEIPT_TOKEN_MAX_AGE_MS + 1,
    });

    expect(signer.verify(forgedLifetime)).toBeNull();
  });

  it("rejects a token with another action or version, even with a valid MAC", () => {
    const key = deriveTokenKey(SECRET, "radioso:notice-receipt-token");
    const claims = { v: 1, a: "receipt", d: DELIVERY_ID, iat: issuedAt.getTime(), exp: issuedAt.getTime() + 1000 };

    expect(signer.verify(signClaims(key, claims))).not.toBeNull();
    expect(signer.verify(signClaims(key, { ...claims, a: "confirm" }))).toBeNull();
    expect(signer.verify(signClaims(key, { ...claims, v: 2 }))).toBeNull();
    expect(signer.verify(signClaims(key, { ...claims, d: "" }))).toBeNull();
  });

  it("rejects a forged or modified MAC and malformed input", () => {
    const token = signer.sign(DELIVERY_ID);
    const [payload] = token.split(".");
    const forgedMac = createHmac("sha256", "another secret entirely").update(payload).digest("base64url");

    expect(signer.verify(`${payload}.${forgedMac}`)).toBeNull();
    expect(signer.verify(`${token}x`)).toBeNull();
    expect(signer.verify("not-a-token")).toBeNull();
    expect(signer.verify("")).toBeNull();
  });

  it("does not verify a token the recipient signer issued, nor the reverse", () => {
    const recipient = new NotificationRecipientTokenSigner(SECRET, { now: () => issuedAt });

    expect(signer.verify(recipient.sign(DELIVERY_ID, "revoke"))).toBeNull();
    expect(recipient.verify(signer.sign(DELIVERY_ID), "revoke")).toBeNull();
  });

  it("rejects a secret that is too short", () => {
    expect(() => new NoticeReceiptTokenSigner("short")).toThrow();
  });
});
