import type { AuditService } from "../audit/contracts/index.js";
import { traceOperation } from "../../shared/observability/tracing/operations.js";
import type { NoticeReceiptTokenSigner } from "./noticeReceiptToken.js";

/** What recording one test copy's receipt found. */
export type NoticeReceiptRecording =
  | { status: "recorded"; workspaceId: string; agentId: string | null; requestId: string; sentAt: Date }
  | { status: "repeat" }
  /** No such row: erased, or not written yet because the send is still settling. */
  | { status: "missing" }
  /** A row that is not a sent test email: a skipped or failed copy, or another kind of notice. */
  | { status: "unusable" };

export interface NoticeReceiptStore {
  /** Sets `received_at` once, atomically: of two concurrent confirmations exactly one records. */
  recordReceipt(deliveryId: string, at: Date): Promise<NoticeReceiptRecording>;
}

type NoticeReceiptResult = "recorded" | "repeat" | "not_ready" | "invalid";

/**
 * A copy's row is written only after the whole send settles, webhook included, so a recipient who
 * clicks very fast can meet a token whose row is not there yet. That is asked to retry, not refused.
 */
const ROW_WRITE_GRACE_MS = 2 * 60 * 1000;

interface ReceiptMetrics {
  incrementCounter(name: string, options: { help: string; labels?: Record<string, string> }): void;
  observeHistogram(name: string, options: { help: string; value: number; labels?: Record<string, string>; buckets?: number[] }): void;
}

const SECONDS_BUCKETS = [30, 60, 300, 900, 3_600, 21_600, 86_400, 259_200, 604_800];

/**
 * Records that a person followed a test copy's link and said it arrived. Looking at the link
 * (`isValid`) writes nothing, so a mail scanner or a link preview confirms nothing.
 */
export class NoticeReceipts {
  constructor(private readonly deps: {
    signer: Pick<NoticeReceiptTokenSigner, "verify">;
    store: NoticeReceiptStore;
    audit?: Pick<AuditService, "record">;
    telemetry?: { emit(input: { eventType: string; correlation?: { workspaceId?: string }; metadata?: Record<string, unknown>; metrics?: Record<string, number> }): Promise<unknown> } | null;
    metrics?: ReceiptMetrics | null;
    logger?: { info(payload: Record<string, unknown>, message: string): void };
    now?: () => Date;
  }) {}

  isValid(token: string): boolean {
    return this.deps.signer.verify(token, this.now()) !== null;
  }

  async confirm(token: string): Promise<NoticeReceiptResult> {
    return traceOperation({
      name: "notice.receipt",
      run: () => this.record(token),
      resultAttributes: (result) => ({ "radioso.notice.receipt_result": result }),
    });
  }

  private async record(token: string): Promise<NoticeReceiptResult> {
    const subject = this.deps.signer.verify(token, this.now());
    if (!subject) return this.count("invalid");
    const recording = await this.deps.store.recordReceipt(subject.deliveryId, this.now());
    switch (recording.status) {
      case "recorded":
        await this.announce(subject.deliveryId, recording);
        return this.count("recorded");
      case "repeat":
        return this.count("repeat");
      case "missing":
        return this.count(this.now().getTime() - subject.issuedAt.getTime() < ROW_WRITE_GRACE_MS ? "not_ready" : "invalid");
      case "unusable":
        return this.count("invalid");
    }
  }

  private count(result: NoticeReceiptResult): NoticeReceiptResult {
    // The result enum only: the link, its token and the copy's row are never logged.
    if (result === "invalid" || result === "not_ready") this.deps.logger?.info({ event: "notice_receipt_refused", result }, "notice_receipt_refused");
    this.deps.metrics?.incrementCounter("notice_receipts_total", {
      help: "Test notice receipt confirmations, by result.",
      labels: { result },
    });
    return result;
  }

  private async announce(deliveryId: string, recording: Extract<NoticeReceiptRecording, { status: "recorded" }>): Promise<void> {
    const seconds = Math.max(0, Math.round((this.now().getTime() - recording.sentAt.getTime()) / 1000));
    this.deps.metrics?.observeHistogram("notice_receipt_seconds", {
      help: "Seconds from a test notice's send to its receipt.",
      value: seconds,
      buckets: SECONDS_BUCKETS,
    });
    // Bookkeeping about a receipt already recorded: neither may fail it.
    await Promise.allSettled([
      this.deps.audit?.record({
        accountId: null,
        workspaceId: recording.workspaceId,
        eventType: "operator_notification.receipt_recorded",
        eventStatus: "success",
        metadata: { agentId: recording.agentId, requestId: recording.requestId, deliveryId },
      }),
      this.deps.telemetry?.emit({
        eventType: "notice.receipt_recorded",
        correlation: { workspaceId: recording.workspaceId },
        metadata: { agentId: recording.agentId, requestId: recording.requestId, deliveryId },
        metrics: { secondsFromSend: seconds },
      }),
    ]);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}
