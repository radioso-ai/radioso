import type { AbuseControlPort } from "../../security/contracts/abuseControl.js";

import type { AudiencePulseAuditPort, AudiencePulseRefreshRateLimitPort } from "../contracts.js";

const AUDIENCE_PULSE_REFRESH_RATE_LIMIT_SCOPE = "audience_pulse.refresh";

export interface AudiencePulseRateLimitPolicy {
  scope: string;
  maxAttempts: number;
  windowMs: number;
}

const audiencePulseRefreshRateLimit: AudiencePulseRateLimitPolicy = {
  scope: AUDIENCE_PULSE_REFRESH_RATE_LIMIT_SCOPE,
  maxAttempts: 3,
  windowMs: 15 * 60 * 1000,
};

/** Creating a share link: each one costs a model call and a stored snapshot. */
export const AUDIENCE_PULSE_SHARE_CREATE_RATE_LIMIT: AudiencePulseRateLimitPolicy = {
  scope: "audience_pulse.share_create",
  maxAttempts: 10,
  windowMs: 60 * 60 * 1000,
};

export interface AudiencePulseRefreshRateLimiterDependencies {
  abuseControlService: AbuseControlPort;
  auditService: AudiencePulseAuditPort;
  /** Defaults to the explicit-refresh budget. */
  policy?: AudiencePulseRateLimitPolicy;
}

const errorStatusCode = (error: unknown): number | undefined => {
  if (!error || typeof error !== "object" || !("statusCode" in error)) return undefined;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  return typeof statusCode === "number" ? statusCode : undefined;
};

/** Durable account/workspace budget for one Audience Pulse action; by default, explicit refreshes that hold the run lease. */
export class AudiencePulseRefreshRateLimiter implements AudiencePulseRefreshRateLimitPort {
  constructor(private readonly deps: AudiencePulseRefreshRateLimiterDependencies) {}

  async enforce(input: { accountId: string; workspaceId: string }): Promise<void> {
    const subjectKey = `${input.accountId}:${input.workspaceId}`;
    const policy = this.deps.policy ?? audiencePulseRefreshRateLimit;
    try {
      await this.deps.abuseControlService.enforce({
        scope: policy.scope,
        subjectKey,
        limit: policy.maxAttempts,
        windowMs: policy.windowMs,
      });
    } catch (error) {
      const statusCode = errorStatusCode(error);
      if (statusCode === 429 || statusCode === 503) {
        void this.deps.auditService.record({
          accountId: input.accountId,
          workspaceId: input.workspaceId,
          eventType: statusCode === 429 ? "security.rate_limit_enforced" : "security.rate_limit_unavailable",
          eventStatus: statusCode === 429 ? "success" : "failure",
          metadata: {
            scope: policy.scope,
            subjectKey,
          },
        }).catch(() => undefined);
      }
      throw error;
    }
  }
}
