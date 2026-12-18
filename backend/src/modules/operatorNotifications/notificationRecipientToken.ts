import { deriveTokenKey, readSignedClaims, signClaims } from "./signedToken.js";

type NotificationRecipientTokenAction = "confirm" | "revoke";

interface NotificationRecipientTokenSubject {
  recipientId: string;
  generation?: number;
}

const TOKEN_VERSION = 1;
const CONFIRMATION_TOKEN_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const REVOCATION_TOKEN_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export class NotificationRecipientTokenSigner {
  private readonly key: Buffer;

  constructor(secret: string, private readonly options: {
    now?: () => Date;
    maxAgeMs?: number;
  } = {}) {
    if (secret.length < 16) {
      throw new Error("Notification recipient token secret must be at least 16 characters");
    }
    this.key = deriveTokenKey(secret, "radioso:notification-recipient-token");
  }

  sign(recipientId: string, action: NotificationRecipientTokenAction, generation?: number): string {
    if (action === "confirm" && (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 0)) {
      throw new Error("Confirmation tokens require a recipient generation");
    }
    const confirmationGeneration = action === "confirm" ? generation as number : undefined;
    const issuedAt = this.now().getTime();
    return signClaims(this.key, {
      v: TOKEN_VERSION,
      recipientId,
      action,
      ...(action === "confirm" ? { generation: confirmationGeneration } : {}),
      issuedAt,
      expiresAt: issuedAt + this.maxAgeMs(action),
    });
  }

  verify(token: string, expectedAction: NotificationRecipientTokenAction, now = this.now()): NotificationRecipientTokenSubject | null {
    const record = readSignedClaims(this.key, token);
    if (!record) return null;
    if (record.v !== TOKEN_VERSION
      || record.action !== expectedAction
      || typeof record.recipientId !== "string"
      || record.recipientId.length === 0
      || !Number.isSafeInteger(record.issuedAt)
      || !Number.isSafeInteger(record.expiresAt)) return null;
    if (expectedAction === "confirm" && (!Number.isSafeInteger(record.generation) || (record.generation as number) < 0)) return null;
    if (expectedAction === "revoke" && record.generation !== undefined) return null;
    const issuedAt = record.issuedAt as number;
    const expiresAt = record.expiresAt as number;
    if (expiresAt <= issuedAt || expiresAt - issuedAt > this.maxAgeMs(expectedAction) || now.getTime() >= expiresAt) return null;
    return expectedAction === "confirm"
      ? { recipientId: record.recipientId, generation: record.generation as number }
      : { recipientId: record.recipientId };
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private maxAgeMs(action: NotificationRecipientTokenAction): number {
    return action === "confirm"
      ? this.options.maxAgeMs ?? CONFIRMATION_TOKEN_MAX_AGE_MS
      : REVOCATION_TOKEN_MAX_AGE_MS;
  }
}
