import { describe, expect, it, vi } from "vitest";

import {
  NoticeTestService,
  TestNoticeAdmission,
  type NoticeTestDependencies,
  type NotificationDeliveryRecorderPort,
  type RecipientDelivery,
  type WebhookDelivery,
} from "../../../src/modules/operatorNotifications/public.js";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-18T10:30:00.000Z");

type Destination = Awaited<ReturnType<NoticeTestDependencies["destinations"]["resolveForAgent"]>>;
type State = "confirmed" | "unconfirmed";

interface Recorded {
  subject: Parameters<NotificationDeliveryRecorderPort["record"]>[0];
  deliveries: RecipientDelivery[];
  webhook?: WebhookDelivery;
}

const harness = (options: {
  destination?: Destination;
  states?: Record<string, State>;
  testsToday?: number;
  mailRejects?: string[];
  mailUndispatched?: boolean;
  webhookRejects?: boolean;
  lockHeld?: boolean;
  agentName?: string;
} = {}) => {
  const destination: Destination = options.destination
    ?? { emails: ["maya@stillwater.example"], webhook: null, via: "contact_human" };
  const states = options.states ?? {};
  const mails: Array<{ to: string; kind: string; subject: string; text: string; idempotencyKey?: string | null }> = [];
  const webhooks: Array<{ url: string; payload: Record<string, unknown>; idempotencyKey: string }> = [];
  const records: Recorded[] = [];
  const prepared: Array<Record<string, unknown>> = [];
  const audit = vi.fn(async () => undefined);
  const incrementCounter = vi.fn();
  const ids = ["aaaaaaaa-0000-4000-8000-000000000001", "aaaaaaaa-0000-4000-8000-000000000002", "aaaaaaaa-0000-4000-8000-000000000003", "aaaaaaaa-0000-4000-8000-000000000004"];
  let next = 0;
  const deps: NoticeTestDependencies = {
    destinations: { resolveForAgent: async () => destination },
    labels: { read: async () => ({ agentName: options.agentName ?? "Mira", workspaceName: "Stillwater Retreat" }) },
    recipientPolicy: {
      prepareDelivery: async (input) => {
        prepared.push(input as unknown as Record<string, unknown>);
        const eligible = input.emails.filter((email) => (states[email] ?? "confirmed") === "confirmed");
        return {
          eligibleEmails: [...eligible],
          eligibleRecipients: eligible.map((email) => ({ email, listUnsubscribeUrl: "" })),
          skippedRecipients: input.emails.filter((email) => states[email] === "unconfirmed").map((email) => ({ email, reason: "unconfirmed" as const })),
        };
      },
    },
    admission: new TestNoticeAdmission({ countSince: async () => options.testsToday ?? 0 }, () => NOW),
    lock: { withLock: async (_workspaceId, run) => (options.lockHeld ? { acquired: false as const } : { acquired: true as const, value: await run() }) },
    recorder: { record: async (subject, deliveries, webhook) => { records.push({ subject, deliveries: [...deliveries], webhook }); } },
    mailer: {
      send: async (message) => {
        mails.push(message);
        if (options.mailRejects?.includes(message.to)) throw new Error("provider down");
        return options.mailUndispatched ? { dispatched: false, driver: "log" } : { dispatched: true };
      },
    },
    webhooks: {
      post: async (input) => {
        webhooks.push(input);
        if (options.webhookRejects) throw new Error("receiver answered 500");
      },
    },
    receiptUrl: (deliveryId, issuedAt) => `https://app.stillwater.example/api/v1/notice-receipts?token=t-${deliveryId}-${issuedAt.getTime()}`,
    audit: { record: audit },
    metrics: { incrementCounter },
    newId: () => ids[next++] ?? `aaaaaaaa-0000-4000-8000-0000000000${next}`,
    now: () => NOW,
  };
  const emit = vi.fn(async () => null);
  const warn = vi.fn();
  deps.telemetry = { emit };
  deps.logger = { warn };
  return { service: new NoticeTestService(deps), emit, warn, mails, webhooks, records, prepared, audit, incrementCounter };
};

const input = { workspaceId: WORKSPACE, agentId: AGENT, skillName: null, accountId: "acc-1", actorUserId: "user-1" } as const;

describe("NoticeTestService", () => {
  it("emails each address its own copy with a receipt link naming that copy's own row, and records the row under that id", async () => {
    const h = harness({ destination: { emails: ["maya@stillwater.example", "jo@stillwater.example"], webhook: null, via: "contact_human" } });

    const result = await h.service.send({ ...input, requestId: "bbbbbbbb-0000-4000-8000-000000000001" });

    expect(result).toMatchObject({ requestId: "bbbbbbbb-0000-4000-8000-000000000001", mailDispatched: true });
    expect(h.mails.map((mail) => mail.kind)).toEqual(["operator_notice_test", "operator_notice_test"]);
    const [first, second] = h.records[0].deliveries.map(({ id }) => id as string);
    expect(first).not.toBe(second);
    expect(h.mails[0].text).toContain(`token=t-${first}-`);
    expect(h.mails[1].text).toContain(`token=t-${second}-`);
    expect(h.mails[0].text).not.toContain(second);
    expect(h.mails[0].subject).toContain("Mira");
    expect(h.records[0].deliveries.map(({ email, outcome }) => ({ email, outcome }))).toEqual([
      { email: "maya@stillwater.example", outcome: "sent" },
      { email: "jo@stillwater.example", outcome: "sent" },
    ]);
  });

  it("derives each copy's id from the request and the address, so a retry sends the same copy under the same key", async () => {
    const run = async () => {
      const h = harness({ destination: { emails: ["maya@stillwater.example", "jo@stillwater.example"], webhook: null, via: "contact_human" } });
      await h.service.send({ ...input, requestId: "bbbbbbbb-0000-4000-8000-000000000001", requestedAt: new Date("2026-12-18T09:00:00.000Z") });
      return h;
    };
    const [one, two] = [await run(), await run()];
    const other = harness();
    await other.service.send({ ...input, requestId: "bbbbbbbb-0000-4000-8000-000000000002" });

    expect(one.records[0].deliveries.map(({ id }) => id)).toEqual(two.records[0].deliveries.map(({ id }) => id));
    expect(one.mails).toEqual(two.mails);
    expect(one.mails[0].idempotencyKey).toBe(two.mails[0].idempotencyKey);
    expect(one.records[0].deliveries[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    expect(other.records[0].deliveries[0].id).not.toBe(one.records[0].deliveries[0].id);
  });

  it("words the copy without a name when the agent has none, in the mail and in the webhook", async () => {
    const named = harness({ destination: { emails: ["maya@stillwater.example"], webhook: { url: "https://hooks.example/in" }, via: "contact_human" } });
    const unnamed = harness({ agentName: "  ", destination: { emails: ["maya@stillwater.example"], webhook: { url: "https://hooks.example/in" }, via: "contact_human" } });

    await named.service.send(input);
    await unnamed.service.send(input);

    expect(named.mails[0].subject).toBe("Test: Mira's hand-offs reach you here");
    expect(named.mails[0].text).toContain("Mira in Stillwater Retreat sends a notice");
    for (const text of [unnamed.mails[0].subject, unnamed.mails[0].text, String(unnamed.webhooks[0].payload.subject), String(unnamed.webhooks[0].payload.intro)]) {
      expect(text).not.toContain("'s hand-offs");
      expect(text).not.toMatch(/(^| ) in Stillwater/u);
    }
    expect(unnamed.webhooks[0].payload.subject).toBe("Test: your hand-off notices reach you here");
    expect(unnamed.webhooks[0].payload.intro).toMatch(/^Stillwater Retreat sends a notice/u);
    expect(unnamed.mails[0].subject).toBe("Test: your hand-off notices reach you here");
    expect(unnamed.mails[0].text).toContain("Stillwater Retreat sends a notice like this one");
  });

  it("refuses a second concurrent test for the workspace as in progress and sends nothing", async () => {
    const h = harness({ lockHeld: true });

    expect(await h.service.send(input)).toEqual({ refused: "test_in_progress" });
    expect(h.mails).toEqual([]);
    expect(h.records).toEqual([]);
  });

  it("records a test with no conversation, kind test, under the request id it reports", async () => {
    const h = harness();

    const result = await h.service.send(input);

    expect(result).toHaveProperty("requestId");
    const { subject } = h.records[0];
    expect(subject).toMatchObject({ workspaceId: WORKSPACE, agentId: AGENT, conversationId: null, kind: "test" });
    expect(subject.requestId).toBe((result as { requestId: string }).requestId);
    expect(h.prepared[0]).toMatchObject({ conversationId: null, agentId: AGENT });
  });

  it("never falls back to the administrators when every address is unconfirmed", async () => {
    const h = harness({ states: { "maya@stillwater.example": "unconfirmed" } });

    const result = await h.service.send(input);

    expect(h.mails).toEqual([]);
    expect(result).toMatchObject({ mailDispatched: false, deliveries: [{ channel: "email", recipientEmail: "maya@stillwater.example", outcome: "skipped_unconfirmed" }] });
  });

  it("reports an address the transport records without sending as not dispatched", async () => {
    const h = harness({ mailUndispatched: true });

    const result = await h.service.send(input);

    expect(result).toMatchObject({ mailDispatched: false, deliveries: [{ outcome: "not_dispatched" }] });
  });

  it("answers no_destination when a hand-off has nowhere to go, and sends nothing", async () => {
    for (const via of ["none", "contact_human_off"] as const) {
      const h = harness({ destination: { emails: [], webhook: null, via } });

      expect(await h.service.send(input)).toEqual({ refused: "no_destination" });
      expect(h.mails).toEqual([]);
      expect(h.records).toEqual([]);
    }
  });

  it("posts the webhook with the test payload and records its host, never its URL, and posts no receipt link", async () => {
    const url = "https://hooks.example:8443/in/secret-path?token=abc";
    const h = harness({ destination: { emails: [], webhook: { url }, via: "contact_human" } });

    const result = await h.service.send(input);

    expect(h.webhooks).toHaveLength(1);
    expect(h.webhooks[0].url).toBe(url);
    expect(h.webhooks[0].payload).toMatchObject({
      workspaceId: WORKSPACE, agentId: AGENT, conversationId: null, reason: "test", test: true, routine: null, collected: {},
    });
    expect(JSON.stringify(h.webhooks[0].payload)).not.toContain("notice-receipts");
    expect(h.records[0].webhook).toEqual({ host: "hooks.example", outcome: "sent" });
    expect(JSON.stringify(result)).not.toContain("secret-path");
    expect(result).toMatchObject({ deliveries: [{ channel: "webhook", webhookHost: "hooks.example", recipientEmail: null, outcome: "sent" }] });
  });

  it("records a webhook that threw as failed and still answers, without throwing", async () => {
    const h = harness({
      destination: { emails: ["maya@stillwater.example"], webhook: { url: "https://hooks.example/in" }, via: "contact_human" },
      webhookRejects: true,
    });

    const result = await h.service.send(input);

    expect(h.records[0].webhook).toEqual({ host: "hooks.example", outcome: "failed" });
    expect(result).toMatchObject({ mailDispatched: true });
    expect((result as { deliveries: unknown[] }).deliveries).toContainEqual({ channel: "webhook", recipientEmail: null, webhookHost: "hooks.example", outcome: "failed" });
  });

  it("records an address whose mail failed as failed and still answers", async () => {
    const h = harness({ mailRejects: ["maya@stillwater.example"] });

    const result = await h.service.send(input);

    expect(result).toMatchObject({ mailDispatched: false, deliveries: [{ outcome: "failed" }] });
  });

  it("allows three tests a day and refuses the fourth with the next UTC midnight as resetsAt", async () => {
    const third = harness({ testsToday: 2 });
    expect(await third.service.send(input)).toHaveProperty("deliveries");

    const fourth = harness({ testsToday: 3 });
    expect(await fourth.service.send(input)).toEqual({ refused: "test_notice_limit", resetsAt: "2026-12-19T00:00:00.000Z" });
    expect(fourth.mails).toEqual([]);
    expect(fourth.records).toEqual([]);
  });

  it("does not touch the plan's daily notice allowance", async () => {
    // The service has no handle on the allowance's outcomes table at all: its admission is the
    // test cap alone, so a workspace whose plan allowance is spent can still test.
    const h = harness({ testsToday: 0 });

    expect(await h.service.send(input)).toHaveProperty("deliveries");
  });

  it("emits a telemetry event and logs a failed send by error class, never naming an address", async () => {
    const h = harness({ destination: { emails: ["maya@stillwater.example"], webhook: null, via: "contact_human" }, mailRejects: ["maya@stillwater.example"] });

    await h.service.send(input);

    expect(h.emit).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "notice.test_sent",
      metadata: expect.objectContaining({ addressCount: 1, webhook: false, mailDispatched: false, outcomes: ["failed"] }),
    }));
    expect(h.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "notice_test_delivery_failed", errorName: "Error" }), expect.any(String));
    expect(JSON.stringify([h.emit.mock.calls, h.warn.mock.calls])).not.toContain("maya@");
  });

  it("audits and counts a test without addresses, tokens or URLs", async () => {
    const h = harness({ destination: { emails: ["maya@stillwater.example"], webhook: { url: "https://hooks.example/in/secret" }, via: "contact_human" } });

    const result = await h.service.send(input) as { requestId: string };

    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: WORKSPACE,
      eventType: "operator_notification.test_sent",
      eventStatus: "success",
      metadata: { agentId: AGENT, requestId: result.requestId, actorUserId: "user-1", addressCount: 1, webhook: true },
    }));
    const serialized = JSON.stringify([h.audit.mock.calls, h.incrementCounter.mock.calls]);
    expect(serialized).not.toContain("maya@");
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("token=");
    expect(h.incrementCounter).toHaveBeenCalledWith("notice_tests_total", expect.objectContaining({ labels: { channel: "email", outcome: "sent" } }));
    expect(h.incrementCounter).toHaveBeenCalledWith("notice_tests_total", expect.objectContaining({ labels: { channel: "webhook", outcome: "sent" } }));
  });
});
