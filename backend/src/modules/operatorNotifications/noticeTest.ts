import { createHash, randomUUID } from "node:crypto";

import type { AuditService } from "../audit/contracts/index.js";
import type { ContactDeliveryRoute } from "../../shared/domain/contactDeliveryRoute.js";
import { AppError, notFound } from "../../shared/domain/errors.js";
import { traceOperation } from "../../shared/observability/tracing/operations.js";
import { webhookHost, deliverNotification, type NotificationDeliveryRecorderPort, type RecipientDelivery, type RecipientDeliveryOutcome, type WebhookDelivery } from "./notificationDelivery.js";
import { planNotificationEmail } from "./notificationEmailPlan.js";
import type { NotificationRecipientPolicyPort } from "./notificationRecipientPolicy.js";
import type { TestNoticeAdmission, TestNoticeLock } from "./noticeTestAdmission.js";
import { formatNoticeTest, noticeTestReceiptLine } from "./noticeTestText.js";

/** Where a hand-off from this agent would go right now, shaped like the contact resolver's `resolveForAgent`. */
interface TestDestinationResolver {
  resolveForAgent(input: { workspaceId: string; agentId: string; skillName: string | null }): Promise<{
    emails: string[];
    webhook: { url: string } | null;
    via: ContactDeliveryRoute;
  }>;
}

interface NoticeTestLabels {
  /** The names the copy uses; null when the agent is not in the workspace. */
  read(input: { workspaceId: string; agentId: string }): Promise<{ agentName: string; workspaceName: string } | null>;
}

interface NoticeTestLogger {
  warn(payload: Record<string, unknown>, message: string): void;
}

export interface NoticeTestDependencies {
  destinations: TestDestinationResolver;
  labels: NoticeTestLabels;
  recipientPolicy: Pick<NotificationRecipientPolicyPort, "prepareDelivery">;
  admission: Pick<TestNoticeAdmission, "admit">;
  /**
   * Serializes a workspace's tests across admission, send and record, so two concurrent calls cannot
   * both see the cap not yet reached. A caller that cannot take the lock is refused, not queued.
   */
  lock: TestNoticeLock;
  recorder: NotificationDeliveryRecorderPort;
  mailer: {
    send(message: {
      to: string;
      kind: "operator_notice_test";
      subject: string;
      text: string;
      idempotencyKey: string;
      listUnsubscribeUrl?: string | null;
    }): Promise<unknown>;
  };
  /** Posts the signed webhook; throws when the receiver does not answer with a success. */
  webhooks: { post(input: { url: string; payload: Record<string, unknown>; idempotencyKey: string }): Promise<void> };
  /** The link that confirms one copy arrived, naming that copy's own row; `issuedAt` pins the token to the request's time. */
  receiptUrl: (deliveryId: string, issuedAt: Date) => string;
  audit?: Pick<AuditService, "record">;
  telemetry?: { emit(input: { eventType: string; correlation?: { workspaceId?: string }; metadata?: Record<string, unknown>; metrics?: Record<string, number> }): Promise<unknown> } | null;
  metrics?: { incrementCounter(name: string, options: { help: string; labels?: Record<string, string>; value?: number }): void } | null;
  logger?: NoticeTestLogger;
  newId?: () => string;
  now?: () => Date;
}

interface NoticeTestDelivery {
  channel: "email" | "webhook";
  recipientEmail: string | null;
  webhookHost: string | null;
  outcome: RecipientDeliveryOutcome;
}

interface NoticeTestSent {
  requestId: string;
  deliveries: NoticeTestDelivery[];
  /** True when at least one copy left through a real mail transport. */
  mailDispatched: boolean;
}

type NoticeTestResult =
  | NoticeTestSent
  | { refused: "no_destination" }
  | { refused: "test_in_progress" }
  | { refused: "test_notice_limit"; resetsAt: string };

/**
 * A delivery id every attempt of one request agrees on: a retry under the same request id sends the
 * same copy, with the same receipt link, under the same provider idempotency key. Shaped as a
 * version-5 UUID over a hash of the request and the address.
 */
const deliveryIdFor = (requestId: string, email: string): string => {
  const hex = createHash("sha256").update(`notice-test-copy:${requestId}:${email}`).digest("hex");
  const variant = ((Number.parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

/** The typed error a refused test stands for, so every surface (the route, Ray, operator MCP) answers it the same way. */
export const noticeTestRefusalError = (refusal: Exclude<NoticeTestResult, NoticeTestSent>): AppError =>
  refusal.refused === "no_destination"
    ? new AppError(409, "no_destination", "This agent has nowhere to send a hand-off notice. Add an address or a webhook first.")
    : refusal.refused === "test_in_progress"
      ? new AppError(409, "test_in_progress", "Another test notice for this workspace is being sent. Try again in a moment.")
      : new AppError(429, "test_notice_limit", `This workspace has used its test notices for today. The next one can go at ${refusal.resetsAt}.`, { resetsAt: refusal.resetsAt });

/**
 * Sends one test notice to where this agent's hand-offs go now, so an operator learns whether it
 * arrives before a visitor needs it. It plans the email with the real recipient policy but no
 * administrator fallback, so an address that has not confirmed reads skipped and is never swapped
 * for an administrator. It sits below the dispatcher: no conversation, no Slack post, and no draw on
 * the plan's allowance (a test has its own daily cap).
 */
export class NoticeTestService {
  constructor(private readonly deps: NoticeTestDependencies) {}

  async send(input: {
    workspaceId: string;
    agentId: string;
    skillName: string | null;
    accountId?: string | null;
    actorUserId: string | null;
    requestId?: string;
    /** When the request was first made; a retry passes the original so its receipt links stay the same. */
    requestedAt?: Date;
  }): Promise<NoticeTestResult> {
    return traceOperation({
      name: "notice.test_send",
      attributes: { "radioso.workspace_id": input.workspaceId, "radioso.agent_id": input.agentId },
      run: () => this.run(input),
      resultAttributes: (result) => "refused" in result
        ? { "radioso.notice.test_refused": result.refused }
        : {
          "radioso.notice.email_count": result.deliveries.filter((delivery) => delivery.channel === "email").length,
          "radioso.notice.webhook": result.deliveries.some((delivery) => delivery.channel === "webhook"),
          "radioso.notice.outcomes": [...new Set(result.deliveries.map((delivery) => delivery.outcome))].sort().join(","),
        },
    });
  }

  private async run(input: {
    workspaceId: string;
    agentId: string;
    skillName: string | null;
    accountId?: string | null;
    actorUserId: string | null;
    requestId?: string;
    requestedAt?: Date;
  }): Promise<NoticeTestResult> {
    const { deps } = this;
    const labels = await deps.labels.read({ workspaceId: input.workspaceId, agentId: input.agentId });
    if (!labels) throw notFound("Agent not found");
    const destination = await deps.destinations.resolveForAgent({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      skillName: input.skillName,
    });
    if (destination.via === "none" || destination.via === "contact_human_off" || (destination.emails.length === 0 && !destination.webhook)) {
      return { refused: "no_destination" };
    }
    const locked = await deps.lock.withLock(input.workspaceId, () => this.sendLocked(input, labels, destination));
    return locked.acquired ? locked.value : { refused: "test_in_progress" };
  }

  private async sendLocked(
    input: {
      workspaceId: string;
      agentId: string;
      skillName: string | null;
      accountId?: string | null;
      actorUserId: string | null;
      requestId?: string;
      requestedAt?: Date;
    },
    labels: { agentName: string; workspaceName: string },
    destination: Awaited<ReturnType<TestDestinationResolver["resolveForAgent"]>>,
  ): Promise<NoticeTestResult> {
    const { deps } = this;
    const admitted = await deps.admission.admit({ workspaceId: input.workspaceId });
    if (!admitted.allowed) return { refused: "test_notice_limit", resetsAt: admitted.resetsAt.toISOString() };

    const requestId = input.requestId ?? (deps.newId ?? randomUUID)();
    const idempotencyKey = `notice-test:${requestId}`;
    const text = formatNoticeTest(labels);
    const plan = await planNotificationEmail({
      recipientPolicy: deps.recipientPolicy,
      admission: undefined,
      webhookConfigured: destination.webhook !== null,
      onPreparationFailure: () => deps.logger?.warn({ event: "notice_test_recipient_state_unavailable", workspaceId: input.workspaceId }, "notice_test_recipient_state_unavailable"),
      request: {
        requestId,
        workspaceId: input.workspaceId,
        accountId: input.accountId ?? null,
        conversationId: null,
        agentId: input.agentId,
        emails: destination.emails,
        idempotencyKey,
      },
    });

    // The outcomes this attempt produced, as the log is given them. A retry's answer reports its own attempt, not rows an earlier one wrote.
    const written: { deliveries: readonly RecipientDelivery[]; webhook?: WebhookDelivery } = { deliveries: [] };
    const recorder: NotificationDeliveryRecorderPort = {
      record: async (subject, deliveries, webhook) => {
        written.deliveries = deliveries;
        written.webhook = webhook;
        await deps.recorder.record(subject, deliveries, webhook);
      },
    };
    const requestedAt = input.requestedAt ?? (deps.now ?? (() => new Date()))();
    const webhook = destination.webhook;
    try {
      await deliverNotification({
        plan,
        subject: { workspaceId: input.workspaceId, agentId: input.agentId, conversationId: null, requestId, kind: "test" },
        recorder,
        logger: deps.logger,
        message: { subject: text.subject, text: text.lines.join("\n"), idempotencyKey },
        copyFor: (email) => {
          const deliveryId = deliveryIdFor(requestId, email);
          return { deliveryId, footer: noticeTestReceiptLine(deps.receiptUrl(deliveryId, requestedAt)) };
        },
        sendEmail: (email) => deps.mailer.send({ ...email, kind: "operator_notice_test" }),
        webhook: webhook ? {
          host: webhookHost(webhook.url),
          post: () => deps.webhooks.post({
            url: webhook.url,
            payload: {
              workspaceId: input.workspaceId,
              agentId: input.agentId,
              conversationId: null,
              reason: "test",
              test: true,
              routine: null,
              collected: {},
              subject: text.subject,
              intro: text.webhookIntro,
              replyTo: null,
              dashboardUrl: null,
              dashboardPath: null,
              requestId,
            },
            idempotencyKey: `${idempotencyKey}:webhook`,
          }),
        } : null,
      });
    } catch (error) {
      // A copy that failed is already in the record as failed, and a test reports that rather than throwing.
      deps.logger?.warn({
        event: "notice_test_delivery_failed",
        workspaceId: input.workspaceId,
        requestId,
        errorName: error instanceof Error ? error.name : "unknown",
      }, "notice_test_delivery_failed");
    }

    const result = this.answer(requestId, written);
    await this.report(input, result, destination.emails.length, destination.webhook !== null);
    return result;
  }

  private answer(requestId: string, written: { deliveries: readonly RecipientDelivery[]; webhook?: WebhookDelivery }): NoticeTestSent {
    const emails = written.deliveries.map((delivery): NoticeTestDelivery => ({
      channel: "email",
      recipientEmail: delivery.email,
      webhookHost: null,
      outcome: delivery.outcome,
    }));
    const webhook = written.webhook
      ? [{ channel: "webhook" as const, recipientEmail: null, webhookHost: written.webhook.host, outcome: written.webhook.outcome }]
      : [];
    return {
      requestId,
      deliveries: [...emails, ...webhook],
      mailDispatched: emails.some((delivery) => delivery.outcome === "sent"),
    };
  }

  private async report(
    input: { workspaceId: string; agentId: string; accountId?: string | null; actorUserId: string | null },
    result: NoticeTestSent,
    addressCount: number,
    webhook: boolean,
  ): Promise<void> {
    for (const delivery of result.deliveries) {
      this.deps.metrics?.incrementCounter("notice_tests_total", {
        help: "Test notices sent, by channel and outcome.",
        labels: { channel: delivery.channel, outcome: delivery.outcome },
      });
    }
    void this.deps.telemetry?.emit({
      eventType: "notice.test_sent",
      correlation: { workspaceId: input.workspaceId },
      metadata: {
        agentId: input.agentId,
        requestId: result.requestId,
        addressCount,
        webhook,
        mailDispatched: result.mailDispatched,
        outcomes: [...new Set(result.deliveries.map((delivery) => delivery.outcome))].sort(),
      },
    }).catch(() => undefined);
    try {
      await this.deps.audit?.record({
        accountId: input.accountId ?? null,
        workspaceId: input.workspaceId,
        eventType: "operator_notification.test_sent",
        eventStatus: "success",
        metadata: { agentId: input.agentId, requestId: result.requestId, actorUserId: input.actorUserId, addressCount, webhook },
      });
    } catch (error) {
      this.deps.logger?.warn({ event: "notice_test_audit_failed", errorName: error instanceof Error ? error.name : "unknown" }, "notice_test_audit_failed");
    }
  }
}
