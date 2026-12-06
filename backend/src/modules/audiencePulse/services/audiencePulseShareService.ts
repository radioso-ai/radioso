import { createHash, randomBytes as nodeRandomBytes, randomUUID } from "node:crypto";

import type { TelemetryService } from "../../../shared/observability/telemetry/telemetryService.js";
import type { AudiencePulseAuditPort, AudiencePulsePort } from "../contracts.js";
import {
  AUDIENCE_PULSE_SHARE_ACTIVE_LIMIT,
  AUDIENCE_PULSE_SHARE_DEFAULT_EXPIRY_DAYS,
  type AudiencePulseShareBrandSource,
  type AudiencePulseShareCreateRateLimitPort,
  type AudiencePulseShareCreateResult,
  type AudiencePulseShareOperatorPort,
  type AudiencePulseSharePublicPort,
  type AudiencePulseShareStore,
  type AudiencePulseShareSummaryAuditPort,
} from "../contracts/share.js";
import { isShareableReport, projectShareSnapshot, shareExpiresAt } from "../domain/shareSnapshot.js";

interface SafeLogger {
  warn?(context: Record<string, unknown>, message: string): void;
}

export interface AudiencePulseShareServiceDependencies {
  /** Reading only: structurally, a share can never start a refresh. */
  pulse: Pick<AudiencePulsePort, "read">;
  store: AudiencePulseShareStore;
  summaryAudit: AudiencePulseShareSummaryAuditPort;
  brandSource: AudiencePulseShareBrandSource;
  createRateLimit: AudiencePulseShareCreateRateLimitPort;
  auditService: AudiencePulseAuditPort;
  telemetryService?: Pick<TelemetryService, "emit">;
  logger?: SafeLogger;
  now?: () => Date;
  randomBytes?: (size: number) => Buffer;
}

const TOKEN_BYTES = 32;
const TOKEN_HINT_LENGTH = 4;
/** A slow review fails closed (summary omitted) instead of holding the request open. */
const SUMMARY_REVIEW_TIMEOUT_MS = 15_000;

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

type SummaryOutcome = "cleared" | "flagged" | "failed";

/**
 * Publishes the latest stored Audience Pulse report as a sanitised snapshot behind a secret link.
 * It reads the saved report and never refreshes it; the only model call is the review of the one
 * model-written summary, which is dropped unless that review answers exactly "not flagged".
 */
export class AudiencePulseShareService implements AudiencePulseShareOperatorPort, AudiencePulseSharePublicPort {
  constructor(private readonly deps: AudiencePulseShareServiceDependencies) {}

  async create(input: Parameters<AudiencePulseShareOperatorPort["create"]>[0]): Promise<AudiencePulseShareCreateResult> {
    const saved = await this.deps.pulse.read({
      accountId: input.accountId,
      userId: input.userId,
      workspaceId: input.workspaceId,
    });
    if (saved.kind === "not_generated") return { kind: "not_generated" };
    const { report } = saved;
    if (!isShareableReport(report)) return { kind: "report_outdated" };

    // Cheap pre-check so a workspace at the cap never spends a model call; the locked count in
    // createWithinLimit stays authoritative.
    const live = await this.deps.store.listLive({ workspaceId: input.workspaceId, now: this.now() });
    if (live.length >= AUDIENCE_PULSE_SHARE_ACTIVE_LIMIT) return { kind: "limit_reached" };

    // Only an attempt that can succeed spends the hourly budget.
    await this.deps.createRateLimit.enforce({ accountId: input.accountId, workspaceId: input.workspaceId });

    const summaryCleared = report.summary !== undefined
      && await this.summaryIsCleared(input.workspaceId, report.summary, input.signal);
    const brand = await this.deps.brandSource.read(input.workspaceId);
    const snapshot = projectShareSnapshot({
      report,
      brand: brand ? { name: brand.name, hasLogo: brand.hasLogo } : null,
      summaryCleared,
    });

    // An abandoned request must not leave behind a link nobody received.
    input.signal?.throwIfAborted();

    const now = this.now();
    const expiresInDays = input.expiresInDays ?? AUDIENCE_PULSE_SHARE_DEFAULT_EXPIRY_DAYS;
    const expiresAt = shareExpiresAt(now, expiresInDays);
    const token = (this.deps.randomBytes ?? nodeRandomBytes)(TOKEN_BYTES).toString("base64url");
    const share = await this.deps.store.createWithinLimit({
      id: randomUUID(),
      workspaceId: input.workspaceId,
      createdByUserId: input.userId,
      tokenHash: hashToken(token),
      tokenHint: token.slice(-TOKEN_HINT_LENGTH),
      brandAgentId: brand?.agentId ?? null,
      snapshot,
      reportGeneratedAt: new Date(report.generatedAt),
      summaryIncluded: snapshot.summary !== undefined,
      expiresAt,
      now,
      limit: AUDIENCE_PULSE_SHARE_ACTIVE_LIMIT,
    });
    if (!share) return { kind: "limit_reached" };

    await this.deps.auditService.record({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      eventType: "audience_pulse.share_created",
      eventStatus: "success",
      metadata: {
        userId: input.userId,
        shareId: share.id,
        expiresInDays,
        expiresAt: expiresAt.toISOString(),
        reportGeneratedAt: report.generatedAt,
        summaryIncluded: share.summaryIncluded,
      },
    }).catch(() => undefined);
    return { kind: "created", token, share };
  }

  list(input: { workspaceId: string }) {
    return this.deps.store.listLive({ workspaceId: input.workspaceId, now: this.now() });
  }

  async revoke(input: Parameters<AudiencePulseShareOperatorPort["revoke"]>[0]): Promise<"revoked" | "not_found"> {
    const result = await this.deps.store.revoke({
      workspaceId: input.workspaceId,
      shareId: input.shareId,
      now: this.now(),
    });
    if (result === "revoked") {
      await this.deps.auditService.record({
        accountId: input.accountId,
        workspaceId: input.workspaceId,
        eventType: "audience_pulse.share_revoked",
        eventStatus: "success",
        metadata: { userId: input.userId, shareId: input.shareId },
      }).catch(() => undefined);
    }
    return result === "not_found" ? "not_found" : "revoked";
  }

  async read(input: { token: string; countView: boolean }) {
    const found = await this.deps.store.readLive({
      tokenHash: hashToken(input.token),
      now: this.now(),
      countView: input.countView,
    });
    return found ? { sharedAt: found.createdAt, expiresAt: found.expiresAt, report: found.snapshot } : null;
  }

  readLogoOwner(input: { token: string }) {
    return this.deps.store.readLogoOwner({ tokenHash: hashToken(input.token), now: this.now() });
  }

  /** Fail closed: only an explicit `{ flagged: false }` publishes the summary. */
  private async summaryIsCleared(workspaceId: string, text: string, signal?: AbortSignal): Promise<boolean> {
    let outcome: SummaryOutcome;
    try {
      const reviewSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(SUMMARY_REVIEW_TIMEOUT_MS)])
        : AbortSignal.timeout(SUMMARY_REVIEW_TIMEOUT_MS);
      const verdict = await this.deps.summaryAudit.review({ workspaceId, text }, reviewSignal);
      outcome = verdict.flagged === false ? "cleared" : "flagged";
    } catch (error) {
      outcome = "failed";
      // Never the message: it can restate the text under review.
      this.deps.logger?.warn?.(
        { workspaceId, errorClass: error instanceof Error ? error.constructor.name : typeof error },
        "audience_pulse_share_summary_audit_failed",
      );
    }
    await this.deps.telemetryService?.emit({
      eventType: "audience_pulse.share_summary_audit",
      severity: outcome === "cleared" ? "info" : "warn",
      correlation: { workspaceId },
      tags: { outcome },
      metrics: { count: 1 },
    }).catch(() => undefined);
    return outcome === "cleared";
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}
