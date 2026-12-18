import { deriveTokenKey, readSignedClaims, signClaims } from "./signedToken.js";

const TOKEN_VERSION = 1;
const RECEIPT_ACTION = "receipt";
export const NOTICE_RECEIPT_TOKEN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface NoticeReceiptTokenSubject {
  deliveryId: string;
  issuedAt: Date;
}

/**
 * Signs the link in a test notice's copy. The token is a stateless MAC over the id of the copy's
 * delivery row, so it holds no address and nothing is stored for it; the key is derived under its
 * own label and never verifies, or is verified by, the recipient signer.
 */
export class NoticeReceiptTokenSigner {
  private readonly key: Buffer;

  constructor(secret: string, private readonly options: { now?: () => Date } = {}) {
    if (secret.length < 16) {
      throw new Error("Notice receipt token secret must be at least 16 characters");
    }
    this.key = deriveTokenKey(secret, "radioso:notice-receipt-token");
  }

  /** `issuedAt` pins the token to a request's time, so a retry of the request signs the same token. */
  sign(deliveryId: string, issuedAtDate: Date = this.now()): string {
    const issuedAt = issuedAtDate.getTime();
    return signClaims(this.key, {
      v: TOKEN_VERSION,
      a: RECEIPT_ACTION,
      d: deliveryId,
      iat: issuedAt,
      exp: issuedAt + NOTICE_RECEIPT_TOKEN_MAX_AGE_MS,
    });
  }

  verify(token: string, now: Date = this.now()): NoticeReceiptTokenSubject | null {
    const claims = readSignedClaims(this.key, token);
    if (!claims) return null;
    const { v, a, d, iat, exp } = claims;
    if (v !== TOKEN_VERSION || a !== RECEIPT_ACTION || typeof d !== "string" || d.length === 0) return null;
    if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) return null;
    const issuedAt = iat as number;
    const expiresAt = exp as number;
    if (expiresAt <= issuedAt || expiresAt - issuedAt > NOTICE_RECEIPT_TOKEN_MAX_AGE_MS || now.getTime() >= expiresAt) return null;
    return { deliveryId: d, issuedAt: new Date(issuedAt) };
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }
}
