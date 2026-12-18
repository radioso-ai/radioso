import { createHmac, timingSafeEqual } from "node:crypto";

// The deployment secret also signs sessions, so every token kind uses a key derived under its own label.
export const deriveTokenKey = (secret: string, label: string): Buffer =>
  createHmac("sha256", secret).update(label).digest();

const signature = (key: Buffer, payload: string): Buffer =>
  createHmac("sha256", key).update(payload).digest();

/** Encodes `claims` as `base64url(json).base64url(hmac)`. */
export const signClaims = (key: Buffer, claims: Record<string, unknown>): string => {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${signature(key, payload).toString("base64url")}`;
};

/** Returns the claims of a token whose MAC verifies, or null for anything else. */
export const readSignedClaims = (key: Buffer, token: string): Record<string, unknown> | null => {
  const [payload, encodedSignature, extra] = token.split(".");
  if (!payload || !encodedSignature || extra !== undefined) return null;
  let presented: Buffer;
  try {
    presented = Buffer.from(encodedSignature, "base64url");
  } catch {
    return null;
  }
  const expected = signature(key, payload);
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as unknown;
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) return null;
    return decoded as Record<string, unknown>;
  } catch {
    return null;
  }
};
