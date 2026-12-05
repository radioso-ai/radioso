import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import type {
  AudiencePulseHydratedReport,
  AudiencePulsePort,
  AudiencePulseReadResult,
} from "../../../src/modules/audiencePulse/contracts.js";
import type {
  AudiencePulseShareCreateRecord,
  AudiencePulseShareRecord,
  AudiencePulseShareStore,
} from "../../../src/modules/audiencePulse/contracts/share.js";
import {
  AudiencePulseShareService,
  type AudiencePulseShareServiceDependencies,
} from "../../../src/modules/audiencePulse/services/audiencePulseShareService.js";

const ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const THEME_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT_ID = "99999999-9999-4999-8999-999999999999";
const NOW = new Date("2026-12-01T10:00:00.000Z");
const answers = { answered: 1, partial: 0, unanswered: 0, unclear: 0, outOfScope: 0, notAssessed: 0 };

const report = (overrides: Partial<AudiencePulseHydratedReport> = {}): AudiencePulseHydratedReport => ({
  period: { start: "2026-11-01T00:00:00.000Z", end: "2026-12-01T00:00:00.000Z" },
  generatedAt: "2026-12-01T08:00:00.000Z",
  isFirstCensus: true,
  narrativeGeneratedAt: "2026-12-01T08:00:00.000Z",
  narrativeReuseCount: 0,
  narrativeReuseMaxDrift: 0.2,
  coverage: { populationSize: 5, sampleSize: 5, sampled: false, facetReadyQuestionCount: 5 },
  weeklyVolume: [],
  summary: "SUMMARY-TEXT",
  unclassifiedQuestionCount: 0,
  dissolvedTopics: [],
  themes: [{
    id: THEME_ID, title: "Shipping", description: "Orders", memberCount: 5, previousMemberCount: null,
    previousShare: null, transition: null, share: 1, distinctQuestionCount: 5, weeklyPulse: [],
    grounding: { grounded: 1, degraded: 0, noSupport: 0, unknown: 0, contentGapEligible: 0 },
    answers,
    evidence: [],
  }],
  contentGaps: [],
  recommendations: [],
  caveats: [],
  ...overrides,
});

class FakeStore implements AudiencePulseShareStore {
  created: AudiencePulseShareCreateRecord[] = [];
  atLimit = false;
  revokeResult: "revoked" | "already_ended" | "not_found" = "revoked";
  reads: Array<{ tokenHash: string; countView: boolean }> = [];
  live: { createdAt: Date; expiresAt: Date; snapshot: AudiencePulseShareCreateRecord["snapshot"] } | null = null;

  async createWithinLimit(input: AudiencePulseShareCreateRecord): Promise<AudiencePulseShareRecord | null> {
    if (this.atLimit) return null;
    this.created.push(input);
    return {
      id: input.id, tokenHint: input.tokenHint, createdAt: input.now, expiresAt: input.expiresAt, viewCount: 0,
      lastViewedAt: null, reportPeriod: input.snapshot.period, reportGeneratedAt: input.reportGeneratedAt,
      summaryIncluded: input.summaryIncluded,
    };
  }
  liveCount = 0;
  async listLive() { return Array.from({ length: this.liveCount }, () => ({}) as AudiencePulseShareRecord); }
  async revoke() { return this.revokeResult; }
  async readLive(input: { tokenHash: string; countView: boolean }) {
    this.reads.push({ tokenHash: input.tokenHash, countView: input.countView });
    return this.live;
  }
  async readLogoOwner() { return null; }
}

const setup = (options: {
  read?: AudiencePulseReadResult;
  audit?: (text: string, signal?: AbortSignal) => Promise<{ flagged: boolean }>;
  rateLimit?: () => Promise<void>;
} = {}) => {
  const store = new FakeStore();
  const audits: Array<{ eventType: string; metadata?: Record<string, unknown> }> = [];
  const telemetry: Array<{ eventType: string; tags?: Record<string, string>; metrics?: Record<string, number> }> = [];
  const reviewed: string[] = [];
  const warnings: Array<Record<string, unknown>> = [];
  let refreshAttempts = 0;
  // The pulse port exposes only `read`: a share can structurally never start a refresh.
  const pulse = {
    async read() {
      return options.read ?? { kind: "completed", report: report() };
    },
    get refresh() { refreshAttempts += 1; return undefined; },
  } as unknown as Pick<AudiencePulsePort, "read">;
  const deps: AudiencePulseShareServiceDependencies = {
    pulse,
    store,
    summaryAudit: {
      async review(input, signal) {
        reviewed.push(input.text);
        return options.audit ? options.audit(input.text, signal) : { flagged: false };
      },
    },
    brandSource: { async read() { return { agentId: AGENT_ID, name: "Acme Helper", hasLogo: true }; } },
    createRateLimit: { async enforce() { await options.rateLimit?.(); } },
    auditService: { async record(input) { audits.push(input); } },
    telemetryService: { async emit(input) { telemetry.push(input); return null; } },
    logger: { warn(context) { warnings.push(context); } },
    now: () => NOW,
  };
  return { service: new AudiencePulseShareService(deps), store, audits, telemetry, reviewed, warnings, refreshAttempts: () => refreshAttempts };
};

const input = { accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID };

describe("Audience Pulse share service", () => {
  it("creates a link from the stored report without ever refreshing", async () => {
    const { service, store, refreshAttempts } = setup();

    const result = await service.create(input);

    expect(result.kind).toBe("created");
    if (result.kind !== "created") return;
    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(store.created).toHaveLength(1);
    const stored = store.created[0];
    expect(stored.tokenHash).toBe(createHash("sha256").update(result.token).digest("hex"));
    expect(stored.tokenHint).toBe(result.token.slice(-4));
    expect(stored.expiresAt.toISOString()).toBe("2026-12-31T10:00:00.000Z");
    expect(stored.brandAgentId).toBe(AGENT_ID);
    expect(stored.snapshot.brand).toEqual({ name: "Acme Helper", hasLogo: true });
    expect(stored.summaryIncluded).toBe(true);
    expect(result.share.tokenHint).toBe(result.token.slice(-4));
    expect(refreshAttempts()).toBe(0);
  });

  it("honours the chosen expiry", async () => {
    const { service, store } = setup();

    await service.create({ ...input, expiresInDays: 7 });

    expect(store.created[0].expiresAt.toISOString()).toBe("2026-12-08T10:00:00.000Z");
  });

  it("answers not generated when no report is saved", async () => {
    const { service, store } = setup({ read: { kind: "not_generated" } });

    expect(await service.create(input)).toEqual({ kind: "not_generated" });
    expect(store.created).toHaveLength(0);
  });

  it("refuses a report from before topics had UUID identities", async () => {
    const outdated = report();
    outdated.themes[0].id = "theme-1";
    const { service, store } = setup({ read: { kind: "completed", report: outdated } });

    expect(await service.create(input)).toEqual({ kind: "report_outdated" });
    expect(store.created).toHaveLength(0);
  });

  it("answers limit reached when the workspace holds the most live links", async () => {
    const { service, store } = setup();
    store.atLimit = true;

    expect(await service.create(input)).toEqual({ kind: "limit_reached" });
  });

  it("answers limit reached before calling the model when the live count is at the cap", async () => {
    const { service, store, reviewed } = setup();
    store.liveCount = 20;

    expect(await service.create(input)).toEqual({ kind: "limit_reached" });
    expect(reviewed).toHaveLength(0);
    expect(store.created).toHaveLength(0);
  });

  it("inserts no link and records no audit when the request is abandoned during the review", async () => {
    const controller = new AbortController();
    const { service, store, audits } = setup({ audit: async () => { controller.abort(); return { flagged: false }; } });

    await expect(service.create({ ...input, signal: controller.signal })).rejects.toThrow();
    expect(store.created).toHaveLength(0);
    expect(audits).toHaveLength(0);
  });

  it("omits the summary but still creates the link when the review times out", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      expect(ms).toBe(15_000);
      return AbortSignal.abort(new DOMException("timed out", "TimeoutError"));
    });
    try {
      const { service, store } = setup({
        audit: async (_text, signal) => {
          signal?.throwIfAborted();
          return { flagged: false };
        },
      });
      const result = await service.create(input);

      expect(result.kind).toBe("created");
      expect(store.created[0].summaryIncluded).toBe(false);
      expect(store.created[0].snapshot.summary).toBeUndefined();
    } finally {
      timeout.mockRestore();
    }
  });

  it("spends the creation budget before reading or reviewing anything", async () => {
    const { service, store, reviewed } = setup({ rateLimit: async () => { throw Object.assign(new Error("slow down"), { statusCode: 429 }); } });

    await expect(service.create(input)).rejects.toMatchObject({ statusCode: 429 });
    expect(store.created).toHaveLength(0);
    expect(reviewed).toHaveLength(0);
  });

  it("reviews only the summary, and counts a cleared one", async () => {
    const { service, reviewed, telemetry } = setup();

    await service.create(input);

    expect(reviewed).toEqual(["SUMMARY-TEXT"]);
    expect(telemetry).toEqual([expect.objectContaining({
      eventType: "audience_pulse.share_summary_audit", tags: { outcome: "cleared" }, metrics: { count: 1 },
    })]);
  });

  it.each([
    ["flagged", async () => ({ flagged: true }), "flagged"],
    ["failed", async () => { throw new Error("model down with SUMMARY-TEXT"); }, "failed"],
  ] as const)("omits a summary whose review %s, still creates the link, and counts it", async (_label, audit, outcome) => {
    const { service, store, telemetry, warnings } = setup({ audit });

    const result = await service.create(input);

    expect(result.kind).toBe("created");
    expect(store.created[0].snapshot).not.toHaveProperty("summary");
    expect(store.created[0].summaryIncluded).toBe(false);
    expect(telemetry[0]).toMatchObject({ tags: { outcome } });
    expect(JSON.stringify([telemetry, warnings])).not.toContain("SUMMARY-TEXT");
  });

  it("omits a summary when the review returns anything but a plain not-flagged verdict", async () => {
    const { service, store } = setup({ audit: async () => ({}) as { flagged: boolean } });

    await service.create(input);

    expect(store.created[0].summaryIncluded).toBe(false);
  });

  it("does not review a report that has no summary", async () => {
    const { service, store, reviewed, telemetry } = setup({ read: { kind: "completed", report: report({ summary: undefined }) } });

    await service.create(input);

    expect(reviewed).toHaveLength(0);
    expect(telemetry).toHaveLength(0);
    expect(store.created[0].summaryIncluded).toBe(false);
  });

  it("audits creation and revocation without the token, its hash or its hint", async () => {
    const { service, audits, store } = setup();

    const result = await service.create(input);
    if (result.kind !== "created") throw new Error("expected created");
    await service.revoke({ ...input, shareId: result.share.id });

    expect(audits.map((event) => event.eventType)).toEqual(["audience_pulse.share_created", "audience_pulse.share_revoked"]);
    expect(audits[0].metadata).toEqual({
      userId: USER_ID, shareId: result.share.id, expiresInDays: 30, expiresAt: "2026-12-31T10:00:00.000Z",
      reportGeneratedAt: "2026-12-01T08:00:00.000Z", summaryIncluded: true,
    });
    expect(audits[1].metadata).toEqual({ userId: USER_ID, shareId: result.share.id });
    const serialised = JSON.stringify(audits);
    expect(serialised).not.toContain(result.token);
    expect(serialised).not.toContain(store.created[0].tokenHash);
    expect(serialised).not.toContain(result.token.slice(-4));
  });

  it("audits only a real revocation: an already ended link answers revoked without an audit", async () => {
    const { service, store, audits } = setup();

    expect(await service.revoke({ ...input, shareId: "s" })).toBe("revoked");
    store.revokeResult = "already_ended";
    expect(await service.revoke({ ...input, shareId: "s" })).toBe("revoked");
    store.revokeResult = "not_found";
    expect(await service.revoke({ ...input, shareId: "s" })).toBe("not_found");
    expect(audits.map((event) => event.eventType)).toEqual(["audience_pulse.share_revoked"]);
  });

  it("spends no create budget on an attempt that cannot succeed", async () => {
    let spent = 0;
    const rateLimit = async () => { spent += 1; };
    const none = setup({ read: { kind: "not_generated" }, rateLimit });
    await none.service.create(input);
    const outdated = report();
    outdated.themes[0].id = "theme-1";
    const old = setup({ read: { kind: "completed", report: outdated }, rateLimit });
    await old.service.create(input);
    const capped = setup({ rateLimit });
    capped.store.liveCount = 20;
    await capped.service.create(input);
    expect(spent).toBe(0);

    await setup({ rateLimit }).service.create(input);
    expect(spent).toBe(1);
  });

  it("reads a public share by the hash of its token and passes through whether to count the view", async () => {
    const { service, store } = setup();
    const created = await service.create(input);
    if (created.kind !== "created") throw new Error("expected created");
    store.live = { createdAt: NOW, expiresAt: new Date("2026-12-31T00:00:00.000Z"), snapshot: store.created[0].snapshot };

    const counted = await service.read({ token: created.token, countView: true });
    await service.read({ token: created.token, countView: false });

    expect(counted).toMatchObject({ sharedAt: NOW, report: { version: 1 } });
    expect(store.reads.map((read) => read.countView)).toEqual([true, false]);
    expect(store.reads[0].tokenHash).toBe(store.created[0].tokenHash);
  });

  it("answers null for a public read the store does not find", async () => {
    const { service } = setup();

    expect(await service.read({ token: "x".repeat(43), countView: true })).toBeNull();
    expect(await service.readLogoOwner({ token: "x".repeat(43) })).toBeNull();
  });
});
