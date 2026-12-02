import { z } from "zod";

import {
  audiencePulseShareSnapshotSchema,
  type AudiencePulseShareExpiryDays,
  type AudiencePulseShareSnapshot,
} from "../domain/shareSnapshot.js";

export {
  AUDIENCE_PULSE_SHARE_ACTIVE_LIMIT,
  AUDIENCE_PULSE_SHARE_DEFAULT_EXPIRY_DAYS,
  audiencePulseShareSnapshotSchema,
  type AudiencePulseShareExpiryDays,
  type AudiencePulseShareSnapshot,
} from "../domain/shareSnapshot.js";

/** A share token is 32 random bytes in base64url; anything else cannot name a share. */
export const AUDIENCE_PULSE_SHARE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const dateTime = z.string().datetime();

export const audiencePulseShareCreateRequestSchema = z.object({
  expiresInDays: z.union([z.literal(7), z.literal(30), z.literal(90)]).optional(),
}).strict();

export const audiencePulseShareParamsSchema = z.object({
  shareId: z.string().uuid(),
}).strict();

export const audiencePulseShareSummarySchema = z.object({
  id: z.string().uuid(),
  tokenHint: z.string().length(4),
  createdAt: dateTime,
  expiresAt: dateTime,
  viewCount: z.number().int().min(0),
  lastViewedAt: z.union([dateTime, z.null()]),
  reportPeriod: z.object({ start: dateTime, end: dateTime }),
  reportGeneratedAt: dateTime,
  summaryIncluded: z.boolean(),
});
export type AudiencePulseShareSummary = z.infer<typeof audiencePulseShareSummarySchema>;

export const audiencePulseShareCreateResponseSchema = z.object({
  token: z.string().length(43),
  share: audiencePulseShareSummarySchema,
});

export const audiencePulseShareListResponseSchema = z.object({
  shares: z.array(audiencePulseShareSummarySchema),
});

export const audiencePulsePublicShareResponseSchema = z.object({
  sharedAt: dateTime,
  expiresAt: dateTime,
  report: audiencePulseShareSnapshotSchema,
});

export interface AudiencePulseShareRecord {
  id: string;
  tokenHint: string;
  createdAt: Date;
  expiresAt: Date;
  viewCount: number;
  lastViewedAt: Date | null;
  reportPeriod: { start: string; end: string };
  reportGeneratedAt: Date;
  summaryIncluded: boolean;
}

export interface AudiencePulseShareCreateRecord {
  id: string;
  workspaceId: string;
  createdByUserId: string;
  /** SHA-256 hex of the token; the token itself is never stored. */
  tokenHash: string;
  tokenHint: string;
  brandAgentId: string | null;
  snapshot: AudiencePulseShareSnapshot;
  reportGeneratedAt: Date;
  summaryIncluded: boolean;
  expiresAt: Date;
  now: Date;
  /** Live shares a workspace may hold. */
  limit: number;
}

export type AudiencePulseShareRevokeResult = "revoked" | "already_ended" | "not_found";

export interface AudiencePulseShareStore {
  /** Null when the workspace already holds `limit` live shares. */
  createWithinLimit(input: AudiencePulseShareCreateRecord): Promise<AudiencePulseShareRecord | null>;
  /** Live (not revoked, not expired) shares, newest first. */
  listLive(input: { workspaceId: string; now: Date }): Promise<AudiencePulseShareRecord[]>;
  /** Only a live share transitions; one already revoked or expired is "already_ended" and left untouched. */
  revoke(input: { workspaceId: string; shareId: string; now: Date }): Promise<AudiencePulseShareRevokeResult>;
  /** A live share's snapshot by token hash; `countView` records the read as a view. */
  readLive(input: {
    tokenHash: string;
    now: Date;
    countView: boolean;
  }): Promise<{ createdAt: Date; expiresAt: Date; snapshot: AudiencePulseShareSnapshot } | null>;
  /** Who owns the brand logo of a live share. */
  readLogoOwner(input: { tokenHash: string; now: Date }): Promise<{ workspaceId: string; agentId: string } | null>;
}

/** Reviews the one model-written sentence a shared page may carry. */
export interface AudiencePulseShareSummaryAuditPort {
  review(input: { workspaceId: string; text: string }, signal?: AbortSignal): Promise<{ flagged: boolean }>;
}

/** The workspace's public face: what the shared page is branded with. */
export interface AudiencePulseShareBrandSource {
  read(workspaceId: string): Promise<{ agentId: string; name: string; hasLogo: boolean } | null>;
}

export interface AudiencePulseShareCreateRateLimitPort {
  enforce(input: { accountId: string; workspaceId: string }): Promise<void>;
}

export type AudiencePulseShareCreateResult =
  | { kind: "created"; token: string; share: AudiencePulseShareRecord }
  | { kind: "not_generated" }
  | { kind: "limit_reached" }
  | { kind: "report_outdated" };

/** What the operator routes need of the share service. */
export interface AudiencePulseShareOperatorPort {
  create(input: {
    accountId: string;
    userId: string;
    workspaceId: string;
    expiresInDays?: AudiencePulseShareExpiryDays;
    signal?: AbortSignal;
  }): Promise<AudiencePulseShareCreateResult>;
  list(input: { workspaceId: string }): Promise<AudiencePulseShareRecord[]>;
  revoke(input: {
    accountId: string;
    userId: string;
    workspaceId: string;
    shareId: string;
  }): Promise<"revoked" | "not_found">;
}

/** What the unauthenticated routes need of the share service. */
export interface AudiencePulseSharePublicPort {
  /** Null for a token that is malformed, unknown, expired or revoked: the four are not told apart. */
  read(input: { token: string; countView: boolean }): Promise<{
    sharedAt: Date;
    expiresAt: Date;
    report: AudiencePulseShareSnapshot;
  } | null>;
  readLogoOwner(input: { token: string }): Promise<{ workspaceId: string; agentId: string } | null>;
}
