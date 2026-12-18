import { describe, expect, it, vi } from "vitest";

import {
  NotificationDeliveryLog,
  NotificationDeliveryReader,
  type NotificationDeliveryRecord,
  type NotificationDeliveryStore,
} from "../../../src/modules/operatorNotifications/notificationDeliveryLog.js";
import type { RecipientDelivery } from "../../../src/modules/operatorNotifications/notificationDelivery.js";
import type { UndeliveredRecipientAlertPort } from "../../../src/modules/operatorNotifications/undeliveredRecipientAlert.js";

const WORKSPACE = "00000000-0000-4000-8000-0000000000aa";
const CONVERSATION = "00000000-0000-4000-8000-0000000000bb";
const AGENT = "00000000-0000-4000-8000-0000000000cc";

const subject = (overrides: Partial<Parameters<NotificationDeliveryLog["record"]>[0]> = {}) => ({
  workspaceId: WORKSPACE,
  agentId: AGENT as string | null,
  conversationId: CONVERSATION as string | null,
  requestId: "00000000-0000-4000-8000-000000000001",
  kind: "handoff" as const,
  ...overrides,
});

const setup = (options: { upsert?: NotificationDeliveryStore["upsert"]; upsertWebhook?: NotificationDeliveryStore["upsertWebhook"] } = {}) => {
  const upsert = vi.fn(options.upsert ?? (async () => undefined));
  const upsertWebhook = vi.fn(options.upsertWebhook ?? (async () => undefined));
  const notify = vi.fn(async (_input: Parameters<UndeliveredRecipientAlertPort["notify"]>[0]) => undefined);
  const alerts: UndeliveredRecipientAlertPort = { notify };
  const logger = { warn: vi.fn() };
  const metrics = { incrementCounter: vi.fn() };
  const log = new NotificationDeliveryLog({ store: { upsert, upsertWebhook }, alerts, logger, metrics });
  return { log, upsert, upsertWebhook, notify, logger, metrics };
};

describe("NotificationDeliveryLog", () => {
  it("writes the notice's addresses against its conversation", async () => {
    const { log, upsert } = setup();
    const deliveries: RecipientDelivery[] = [{ email: "a@example.com", outcome: "sent" }];

    await log.record(subject(), deliveries);

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE, conversationId: CONVERSATION, agentId: AGENT, kind: "handoff" }),
      deliveries,
    );
  });

  it("records nothing for a notice with no conversation or no address", async () => {
    const { log, upsert, notify } = setup();

    await log.record(subject({ conversationId: null }), [{ email: "a@example.com", outcome: "skipped_unconfirmed" }]);
    await log.record(subject(), []);

    expect(upsert).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("writes a webhook's host and outcome against the notice, with no address to alert about", async () => {
    const { log, upsert, upsertWebhook, notify } = setup();

    await log.record(subject({ agentId: "unknown" }), [], { host: "hooks.example.com", outcome: "failed" });

    expect(upsert).not.toHaveBeenCalled();
    expect(upsertWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WORKSPACE, conversationId: CONVERSATION, agentId: null, kind: "handoff" }),
      { host: "hooks.example.com", outcome: "failed" },
    );
    expect(notify).not.toHaveBeenCalled();
  });

  it("records a test notice with no conversation, under the ids its copies chose, and warns no administrator", async () => {
    const { log, upsert, upsertWebhook, notify } = setup();
    const deliveries: RecipientDelivery[] = [
      { id: "00000000-0000-4000-8000-0000000000d1", email: "a@example.com", outcome: "sent" },
      { email: "b@example.com", outcome: "skipped_unconfirmed" },
    ];

    await log.record(subject({ conversationId: null, kind: "test" }), deliveries, { host: "hooks.example.com", outcome: "sent" });

    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ conversationId: null, kind: "test", agentId: AGENT }), deliveries);
    expect(upsertWebhook).toHaveBeenCalledWith(expect.objectContaining({ conversationId: null, kind: "test" }), { host: "hooks.example.com", outcome: "sent" });
    expect(notify).not.toHaveBeenCalled();
  });

  it("records a notice's webhook for a notice with no conversation as nothing", async () => {
    const { log, upsertWebhook } = setup();

    await log.record(subject({ conversationId: null }), [], { host: "hooks.example.com", outcome: "sent" });

    expect(upsertWebhook).not.toHaveBeenCalled();
  });

  it("counts a webhook outcome by outcome alone, and never logs its host", async () => {
    const { log, metrics, logger } = setup({ upsertWebhook: async () => { throw new Error("db down for hooks.example.com"); } });

    await log.record(subject(), [], { host: "hooks.example.com", outcome: "sent" });
    const { log: healthy, metrics: healthyMetrics } = setup();
    await healthy.record(subject(), [], { host: "hooks.example.com", outcome: "sent" });

    expect(healthyMetrics.incrementCounter).toHaveBeenCalledWith(
      "notification_webhook_deliveries_recorded_total",
      expect.objectContaining({ labels: { outcome: "sent" } }),
    );
    expect(metrics.incrementCounter).toHaveBeenCalledWith(
      "notification_delivery_record_failures_total",
      expect.objectContaining({ labels: { channel: "webhook" } }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "notification_delivery_record_failed", channel: "webhook" }),
      expect.any(String),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("hooks.example.com");
  });

  it("treats an agent id that is not an id as no agent, leaving the conversation's to decide", async () => {
    const { log, upsert } = setup();

    await log.record(subject({ agentId: "unknown" }), [{ email: "a@example.com", outcome: "sent" }]);

    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ agentId: null }), expect.anything());
  });

  it("warns administrators about unconfirmed, stopped and bounced addresses, and about nothing else", async () => {
    const { log, notify } = setup();

    await log.record(subject(), [
      { email: "waiting@example.com", outcome: "skipped_unconfirmed" },
      { email: "stopped@example.com", outcome: "skipped_revoked" },
      { email: "bounced@example.com", outcome: "skipped_suppressed" },
      { email: "capped@example.com", outcome: "skipped_cap" },
      { email: "broken@example.com", outcome: "failed" },
      { email: "logged@example.com", outcome: "not_dispatched" },
      { email: "fine@example.com", outcome: "sent" },
    ]);

    expect(notify.mock.calls.map(([call]) => [call.email, call.reason])).toEqual([
      ["waiting@example.com", "unconfirmed"],
      ["stopped@example.com", "revoked"],
      ["bounced@example.com", "suppressed"],
    ]);
  });

  it("never rejects when the record cannot be written, and still warns administrators", async () => {
    const { log, notify, logger, metrics } = setup({
      upsert: async () => { throw new Error("connection refused for waiting@example.com"); },
    });

    await expect(log.record(subject(), [{ email: "waiting@example.com", outcome: "skipped_unconfirmed" }])).resolves.toBeUndefined();

    expect(notify).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "notification_delivery_record_failed", channel: "email", workspaceId: WORKSPACE }),
      expect.any(String),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("waiting@example.com");
    expect(metrics.incrementCounter).toHaveBeenCalledWith(
      "notification_delivery_record_failures_total",
      expect.objectContaining({ labels: { channel: "email" } }),
    );
  });

  it("never rejects when an alert fails", async () => {
    const { log, notify, logger } = setup();
    notify.mockRejectedValue(new Error("mail provider down"));

    await expect(log.record(subject(), [{ email: "waiting@example.com", outcome: "skipped_unconfirmed" }])).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "notification_undelivered_alert_failed" }),
      expect.any(String),
    );
  });

  it("counts recorded outcomes without naming an address", async () => {
    const { log, metrics } = setup();

    await log.record(subject(), [
      { email: "a@example.com", outcome: "sent" },
      { email: "b@example.com", outcome: "sent" },
      { email: "c@example.com", outcome: "skipped_cap" },
    ]);

    expect(metrics.incrementCounter).toHaveBeenCalledWith(
      "notification_deliveries_recorded_total",
      expect.objectContaining({ labels: { outcome: "sent" }, value: 2 }),
    );
    expect(JSON.stringify(metrics.incrementCounter.mock.calls)).not.toContain("example.com");
  });
});

describe("NotificationDeliveryLog with the administrator fallback", () => {
  const FALLBACK_SENT: RecipientDelivery[] = [
    { email: "waiting@example.com", outcome: "skipped_unconfirmed" },
    { email: "owner@example.com", outcome: "sent", via: "administrator_fallback" },
    { email: "admin@example.com", outcome: "sent", via: "administrator_fallback" },
  ];

  it("does not alert the administrators about a skipped address when the notice itself reached them", async () => {
    const { log, notify, upsert } = setup();

    await log.record(subject(), FALLBACK_SENT);

    expect(notify).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledWith(expect.anything(), FALLBACK_SENT);
  });

  it("alerts as before when the notice reached no administrator", async () => {
    const { log, notify } = setup();

    await log.record(subject(), [
      { email: "waiting@example.com", outcome: "skipped_unconfirmed" },
      { email: "owner@example.com", outcome: "failed", via: "administrator_fallback" },
    ]);

    expect(notify.mock.calls.map(([call]) => [call.email, call.reason])).toEqual([["waiting@example.com", "unconfirmed"]]);
  });

  it("counts a notice that reached the administrators by its kind, and logs counts without an address", async () => {
    const { log, metrics, logger } = setup();

    await log.record(subject({ kind: "completion" }), FALLBACK_SENT);

    expect(metrics.incrementCounter).toHaveBeenCalledWith(
      "notification_administrator_fallbacks_total",
      expect.objectContaining({ labels: { kind: "completion" } }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "notification_administrator_fallback",
        kind: "completion",
        skippedCount: 1,
        administratorCount: 2,
      }),
      expect.any(String),
    );
    expect(JSON.stringify([...logger.warn.mock.calls, ...metrics.incrementCounter.mock.calls])).not.toContain("@example.com");
  });

  it("counts a retried fallback once: on the attempt where every administrator's copy went out", async () => {
    const { log, metrics, logger, notify } = setup();
    const fallbackCounts = () => metrics.incrementCounter.mock.calls
      .filter(([name]) => name === "notification_administrator_fallbacks_total").length;
    const fallbackEvents = () => logger.warn.mock.calls
      .filter(([payload]) => (payload as { event?: string }).event === "notification_administrator_fallback").length;

    await log.record(subject(), [
      { email: "waiting@example.com", outcome: "skipped_unconfirmed" },
      { email: "owner@example.com", outcome: "sent", via: "administrator_fallback" },
      { email: "admin@example.com", outcome: "failed", via: "administrator_fallback" },
    ]);
    expect(fallbackCounts()).toBe(0);
    expect(fallbackEvents()).toBe(0);
    // The owner already has the notice, so the address is not alerted about on this attempt either.
    expect(notify).not.toHaveBeenCalled();

    await log.record(subject(), FALLBACK_SENT);
    expect(fallbackCounts()).toBe(1);
    expect(fallbackEvents()).toBe(1);
  });

  it("counts nothing for a notice without a fallback", async () => {
    const { log, metrics, logger } = setup();

    await log.record(subject(), [{ email: "waiting@example.com", outcome: "skipped_unconfirmed" }]);

    expect(metrics.incrementCounter).not.toHaveBeenCalledWith("notification_administrator_fallbacks_total", expect.anything());
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe("NotificationDeliveryLog alert budget", () => {
  const WAITING = [{ email: "waiting@example.com", outcome: "skipped_unconfirmed" as const }];

  it("stops waiting for an alert that stalls, and logs and counts it like any other alert failure", async () => {
    vi.useFakeTimers();
    try {
      const logger = { warn: vi.fn() };
      const metrics = { incrementCounter: vi.fn() };
      const stalled = new Promise<void>(() => undefined);
      const log = new NotificationDeliveryLog({
        store: { upsert: async () => undefined, upsertWebhook: async () => undefined },
        alerts: { notify: () => stalled },
        logger,
        metrics,
      });
      let settled = false;

      const recording = log.record(subject(), WAITING).then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(9_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2_000);
      await recording;

      expect(settled).toBe(true);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: "notification_undelivered_alert_failed", reason: "unconfirmed", errorName: "AlertTimeout" }),
        expect.any(String),
      );
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("waiting@example.com");
      expect(metrics.incrementCounter).toHaveBeenCalledWith(
        "notification_undelivered_alerts_total",
        expect.objectContaining({ labels: { outcome: "failed", reason: "unconfirmed" } }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells the alert it was abandoned when the budget runs out, and not when it finishes in time", async () => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const finishing = new Promise<void>((resolve) => setTimeout(resolve, 1_000));
      const stalled = new Promise<void>(() => undefined);
      let call = 0;
      const log = new NotificationDeliveryLog({
        store: { upsert: async () => undefined, upsertWebhook: async () => undefined },
        alerts: {
          notify: (_input, options) => {
            signals.push(options!.signal!);
            call += 1;
            return call === 1 ? finishing : stalled;
          },
        },
        logger: { warn: vi.fn() },
      });

      const recording = log.record(subject(), [
        { email: "a@example.com", outcome: "skipped_unconfirmed" },
        { email: "b@example.com", outcome: "skipped_revoked" },
      ]);
      await vi.advanceTimersByTimeAsync(11_000);
      await recording;

      expect(signals).toHaveLength(2);
      expect(signals[0].aborted).toBe(false);
      expect(signals[1].aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait on an alert that finishes in time, and lets a late failure go unnoticed", async () => {
    vi.useFakeTimers();
    try {
      const logger = { warn: vi.fn() };
      const late = new Promise<void>((_resolve, reject) => setTimeout(() => reject(new Error("late")), 15_000));
      const log = new NotificationDeliveryLog({ store: { upsert: async () => undefined, upsertWebhook: async () => undefined }, alerts: { notify: () => late }, logger });

      const recording = log.record(subject(), WAITING);
      await vi.advanceTimersByTimeAsync(11_000);
      await recording;
      await vi.advanceTimersByTimeAsync(10_000);

      // The detached alert's own rejection is handled: nothing escapes as an unhandled rejection.
      expect(logger.warn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

const record = (n: number): NotificationDeliveryRecord => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  agentId: AGENT,
  conversationId: CONVERSATION,
  kind: "contact_request",
  channel: "email",
  recipientEmail: `r${n}@example.com`,
  webhookHost: null,
  outcome: "sent",
  createdAt: new Date(Date.UTC(2026, 10, 7, 12, 0, 60 - n)),
  receivedAt: null,
  updatedAt: new Date(Date.UTC(2026, 10, 7, 12, 0, 60 - n)),
});

describe("NotificationDeliveryReader", () => {
  it("returns a page and a cursor that continues after it", async () => {
    const all = [1, 2, 3].map(record);
    const list = vi.fn(async (_workspaceId: string, query: { after: { createdAt: Date; id: string } | null; limit: number }) => {
      const start = query.after ? all.findIndex((row) => row.id === query.after!.id) + 1 : 0;
      return all.slice(start, start + query.limit);
    });
    const reader = new NotificationDeliveryReader({ list });

    const first = await reader.list(WORKSPACE, { limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual([all[0].id, all[1].id]);
    expect(first.nextCursor).not.toBeNull();

    const second = await reader.list(WORKSPACE, { limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((item) => item.id)).toEqual([all[2].id]);
    expect(second.nextCursor).toBeNull();
    // One row past the page is asked for, to know whether another follows.
    expect(list).toHaveBeenNthCalledWith(1, WORKSPACE, expect.objectContaining({ limit: 3, after: null }));
  });

  it("passes the agent and outcome filters to the store", async () => {
    const list = vi.fn(async () => []);

    await new NotificationDeliveryReader({ list }).list(WORKSPACE, { limit: 10, agentId: AGENT, outcome: "skipped_unconfirmed" });

    expect(list).toHaveBeenCalledWith(WORKSPACE, expect.objectContaining({ agentId: AGENT, outcome: "skipped_unconfirmed" }));
  });

  it("rejects a cursor that is not one of its own", async () => {
    const reader = new NotificationDeliveryReader({ list: async () => [] });

    await expect(reader.list(WORKSPACE, { limit: 10, cursor: "not-a-cursor" })).rejects.toMatchObject({ statusCode: 400 });
  });
});
