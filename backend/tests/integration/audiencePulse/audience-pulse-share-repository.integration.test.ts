import { randomUUID } from "node:crypto";

import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPublicAudiencePulseShareRoutes } from "../../../src/app/http/routes/publicAudiencePulseShareRoutes.js";
import { AudiencePulseShareRepository } from "../../../src/db/repositories/audiencePulseShareRepository.js";
import type { AudiencePulseShareCreateRecord } from "../../../src/modules/audiencePulse/contracts/share.js";
import { AudiencePulseShareService } from "../../../src/modules/audiencePulse/services/audiencePulseShareService.js";
import { Database } from "../../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "../support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const NOW = new Date("2026-12-01T10:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const snapshot = {
  version: 1 as const,
  brand: null,
  period: { start: "2026-11-01T00:00:00.000Z", end: "2026-12-01T00:00:00.000Z" },
  generatedAt: "2026-12-01T08:00:00.000Z",
  isFirstCensus: true,
  coverage: { populationSize: 1, sampleSize: 1, sampled: false, facetReadyQuestionCount: 1 },
  unclassifiedQuestionCount: 0,
  weeklyVolume: [],
  themes: [],
  contentGaps: [],
};

describeIntegration("AudiencePulseShareRepository (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const repository = new AudiencePulseShareRepository(database.kysely);
  const accountId = randomUUID();
  const userId = randomUUID();

  const createWorkspace = async (): Promise<string> => {
    const workspaceId = randomUUID();
    await database.query(
      "INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)",
      [workspaceId, accountId, `Share Workspace ${workspaceId}`, `share-${workspaceId}`],
    );
    return workspaceId;
  };

  const record = (workspaceId: string, overrides: Partial<AudiencePulseShareCreateRecord> = {}): AudiencePulseShareCreateRecord => {
    const id = randomUUID();
    return {
      id,
      workspaceId,
      createdByUserId: userId,
      tokenHash: `hash-${id}`,
      tokenHint: "abcd",
      brandAgentId: null,
      snapshot,
      reportGeneratedAt: new Date("2026-12-01T08:00:00.000Z"),
      summaryIncluded: false,
      expiresAt: new Date(NOW.getTime() + 30 * DAY_MS),
      now: NOW,
      limit: 20,
      ...overrides,
    };
  };

  const countRows = async (workspaceId: string): Promise<number> => {
    const result = await database.query("SELECT count(*)::int AS count FROM audience_pulse_shares WHERE workspace_id = $1", [workspaceId]);
    return (result[0] as { count: number }).count;
  };

  beforeAll(async () => {
    await database.query(
      "INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)",
      [accountId, "Share Test", `share-${accountId}@example.com`, "hash"],
    );
    await database.query(
      "INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)",
      [userId, `share-user-${userId}@example.com`, "hash"],
    );
  });

  afterAll(async () => {
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.query("DELETE FROM users WHERE id = $1", [userId]).catch(() => undefined);
    await database.close();
  });

  it("creates and lists live links newest first, with the period read from the snapshot", async () => {
    const workspaceId = await createWorkspace();
    const first = await repository.createWithinLimit(record(workspaceId, { now: new Date(NOW.getTime() - 1000) }));
    const second = await repository.createWithinLimit(record(workspaceId, { tokenHint: "wxyz", summaryIncluded: true }));

    expect(first).not.toBeNull();
    const listed = await repository.listLive({ workspaceId, now: NOW });

    expect(listed.map((share) => share.id)).toEqual([second!.id, first!.id]);
    expect(listed[0]).toMatchObject({
      tokenHint: "wxyz",
      viewCount: 0,
      lastViewedAt: null,
      summaryIncluded: true,
      reportPeriod: snapshot.period,
    });
    expect(listed[0].expiresAt.toISOString()).toBe("2026-12-31T10:00:00.000Z");
    expect(await repository.listLive({ workspaceId: await createWorkspace(), now: NOW })).toEqual([]);
  });

  it("never stores a token: only the hash and a four-character hint", async () => {
    const workspaceId = await createWorkspace();
    const created = record(workspaceId, { tokenHash: "a".repeat(64), tokenHint: "WXYZ" });
    await repository.createWithinLimit(created);

    const rows = await database.query("SELECT token_hash, token_hint FROM audience_pulse_shares WHERE id = $1", [created.id]);

    expect(rows[0]).toEqual({ token_hash: "a".repeat(64), token_hint: "WXYZ" });
  });

  it("lets exactly one of two concurrent creations take the last live slot", async () => {
    const workspaceId = await createWorkspace();
    await repository.createWithinLimit(record(workspaceId, { limit: 2 }));

    const results = await Promise.all([
      repository.createWithinLimit(record(workspaceId, { limit: 2 })),
      repository.createWithinLimit(record(workspaceId, { limit: 2 })),
    ]);

    expect(results.filter((result) => result === null)).toHaveLength(1);
    expect(await countRows(workspaceId)).toBe(2);
  });

  it("does not count revoked or expired links against the limit", async () => {
    const workspaceId = await createWorkspace();
    const revoked = await repository.createWithinLimit(record(workspaceId, { limit: 2 }));
    await repository.createWithinLimit(record(workspaceId, { limit: 2, expiresAt: new Date(NOW.getTime() + 1000) }));
    await repository.revoke({ workspaceId, shareId: revoked!.id, now: NOW });

    const later = new Date(NOW.getTime() + 2000);
    const next = await repository.createWithinLimit(record(workspaceId, { limit: 1, now: later, expiresAt: new Date(later.getTime() + DAY_MS) }));

    expect(next).not.toBeNull();
  });

  it("revokes only a live link, scoped to the workspace, and keeps the first revocation time", async () => {
    const workspaceId = await createWorkspace();
    const share = await repository.createWithinLimit(record(workspaceId));

    expect(await repository.revoke({ workspaceId: await createWorkspace(), shareId: share!.id, now: NOW })).toBe("not_found");
    expect(await repository.revoke({ workspaceId, shareId: share!.id, now: NOW })).toBe("revoked");
    expect(await repository.revoke({ workspaceId, shareId: share!.id, now: new Date(NOW.getTime() + DAY_MS) })).toBe("already_ended");
    expect(await repository.revoke({ workspaceId, shareId: randomUUID(), now: NOW })).toBe("not_found");
    expect(await repository.listLive({ workspaceId, now: NOW })).toEqual([]);
    const row = await database.query("SELECT revoked_at FROM audience_pulse_shares WHERE id = $1", [share!.id]);
    expect((row[0] as { revoked_at: Date }).revoked_at.toISOString()).toBe(NOW.toISOString());

    const expired = record(workspaceId, { expiresAt: new Date(NOW.getTime() + 1000) });
    await repository.createWithinLimit(expired);
    expect(await repository.revoke({ workspaceId, shareId: expired.id, now: new Date(NOW.getTime() + DAY_MS) })).toBe("already_ended");
    const untouched = await database.query("SELECT revoked_at FROM audience_pulse_shares WHERE id = $1", [expired.id]);
    expect((untouched[0] as { revoked_at: Date | null }).revoked_at).toBeNull();
  });

  it("counts a view only when asked, and never for an expired or revoked link", async () => {
    const workspaceId = await createWorkspace();
    const live = record(workspaceId);
    const revoked = record(workspaceId);
    const expired = record(workspaceId, { expiresAt: new Date(NOW.getTime() + 1000) });
    for (const share of [live, revoked, expired]) await repository.createWithinLimit(share);
    await repository.revoke({ workspaceId, shareId: revoked.id, now: NOW });
    const later = new Date(NOW.getTime() + 5000);

    expect(await repository.readLive({ tokenHash: live.tokenHash, now: later, countView: false })).toMatchObject({ snapshot });
    expect(await repository.readLive({ tokenHash: live.tokenHash, now: later, countView: true })).not.toBeNull();
    expect(await repository.readLive({ tokenHash: live.tokenHash, now: later, countView: true })).not.toBeNull();
    expect(await repository.readLive({ tokenHash: revoked.tokenHash, now: later, countView: true })).toBeNull();
    expect(await repository.readLive({ tokenHash: expired.tokenHash, now: later, countView: true })).toBeNull();
    expect(await repository.readLive({ tokenHash: "unknown", now: later, countView: true })).toBeNull();

    const [listed] = await repository.listLive({ workspaceId, now: later });
    expect(listed).toMatchObject({ id: live.id, viewCount: 2 });
    expect(listed.lastViewedAt!.toISOString()).toBe(later.toISOString());
    const rows = await database.query("SELECT view_count FROM audience_pulse_shares WHERE id = ANY($1)", [[revoked.id, expired.id]]);
    expect(rows).toEqual([{ view_count: 0 }, { view_count: 0 }]);
  });

  it("treats a stored snapshot that no longer parses as unavailable", async () => {
    const workspaceId = await createWorkspace();
    const share = record(workspaceId);
    await repository.createWithinLimit(share);
    await database.query("UPDATE audience_pulse_shares SET snapshot = snapshot || '{\"extra\": 1}'::jsonb WHERE id = $1", [share.id]);

    expect(await repository.readLive({ tokenHash: share.tokenHash, now: NOW, countView: false })).toBeNull();
  });

  it("names the brand logo owner only while the link is live", async () => {
    const workspaceId = await createWorkspace();
    const agentId = randomUUID();
    await database.query(
      "INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, $3)",
      [agentId, workspaceId, "Brand agent"],
    );
    const share = record(workspaceId, { brandAgentId: agentId });
    const unbranded = record(workspaceId);
    await repository.createWithinLimit(share);
    await repository.createWithinLimit(unbranded);

    expect(await repository.readLogoOwner({ tokenHash: share.tokenHash, now: NOW })).toEqual({ workspaceId, agentId });
    expect(await repository.readLogoOwner({ tokenHash: unbranded.tokenHash, now: NOW })).toBeNull();
    await repository.revoke({ workspaceId, shareId: share.id, now: NOW });
    expect(await repository.readLogoOwner({ tokenHash: share.tokenHash, now: NOW })).toBeNull();
  });

  it("clears the creator and the brand agent when they are deleted, and removes links with the workspace", async () => {
    const workspaceId = await createWorkspace();
    const agentId = randomUUID();
    const creatorId = randomUUID();
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, $3)", [agentId, workspaceId, "Brand agent"]);
    await database.query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)", [creatorId, `share-creator-${creatorId}@example.com`, "hash"]);
    const share = record(workspaceId, { brandAgentId: agentId, createdByUserId: creatorId });
    await repository.createWithinLimit(share);

    await database.query("DELETE FROM users WHERE id = $1", [creatorId]);
    await database.query("DELETE FROM agents WHERE id = $1", [agentId]);
    const kept = await database.query("SELECT created_by_user_id, brand_agent_id FROM audience_pulse_shares WHERE id = $1", [share.id]);
    expect(kept[0]).toEqual({ created_by_user_id: null, brand_agent_id: null });

    await database.query("DELETE FROM workspaces WHERE id = $1", [workspaceId]);
    expect(await countRows(workspaceId)).toBe(0);
  });

  it("deletes links that ended more than 30 days ago when the workspace next creates one", async () => {
    const workspaceId = await createWorkspace();
    const longRevoked = record(workspaceId);
    const longExpired = record(workspaceId, { expiresAt: new Date(NOW.getTime() + DAY_MS) });
    const recentlyRevoked = record(workspaceId);
    for (const share of [longRevoked, longExpired, recentlyRevoked]) await repository.createWithinLimit(share);
    const later = new Date(NOW.getTime() + 60 * DAY_MS);
    await repository.revoke({ workspaceId, shareId: longRevoked.id, now: new Date(later.getTime() - 40 * DAY_MS) });
    await repository.revoke({ workspaceId, shareId: recentlyRevoked.id, now: new Date(later.getTime() - 5 * DAY_MS) });

    await repository.createWithinLimit(record(workspaceId, { now: later, expiresAt: new Date(later.getTime() + DAY_MS) }));

    const remaining = await database.query("SELECT id FROM audience_pulse_shares WHERE workspace_id = $1", [workspaceId]);
    const ids = (remaining as Array<{ id: string }>).map((row) => row.id);
    expect(ids).not.toContain(longRevoked.id);
    expect(ids).not.toContain(longExpired.id);
    expect(ids).toContain(recentlyRevoked.id);
    expect(ids).toHaveLength(2);
  });

  describe("public routes over the real store", () => {
    it("serves a live link, counts a view only for a real reader, and answers one 404 for everything else", async () => {
      const workspaceId = await createWorkspace();
      const service = new AudiencePulseShareService({
        pulse: {
          async read() {
            throw new Error("a public read never reads the saved report");
          },
        },
        store: repository,
        summaryAudit: { async review() { return { flagged: false }; } },
        brandSource: { async read() { return null; } },
        createRateLimit: { async enforce() {} },
        auditService: { async record() {} },
        now: () => new Date(),
      });
      const created = record(workspaceId, { expiresAt: new Date(Date.now() + DAY_MS), now: new Date(Date.now() - 1000) });
      const token = "T".repeat(43);
      const { createHash } = await import("node:crypto");
      created.tokenHash = createHash("sha256").update(token).digest("hex");
      await repository.createWithinLimit(created);
      const app = express();
      app.use("/shares", createPublicAudiencePulseShareRoutes({
        abuseControlService: { async enforce() {} },
        agentRepository: { async findByIdAndWorkspaceId() { return null; } },
        documentStorage: { async read() { return Buffer.alloc(0); } },
      } as never, service));
      app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        const appError = error as { statusCode?: number; code?: string; message?: string };
        res.status(appError.statusCode ?? 500).json({ error: { code: appError.code, message: appError.message } });
      });

      const ok = await request(app).get(`/shares/${token}`);
      await request(app).get(`/shares/${token}?preview=true`);
      await request(app).get(`/shares/${token}/logo`);
      const unknown = await request(app).get(`/shares/${"U".repeat(43)}`);
      await repository.revoke({ workspaceId, shareId: created.id, now: new Date() });
      const revoked = await request(app).get(`/shares/${token}`);

      expect(ok.status).toBe(200);
      expect(ok.body.report).toEqual(snapshot);
      expect(unknown.status).toBe(404);
      expect(revoked.status).toBe(404);
      expect(revoked.body).toEqual(unknown.body);
      const row = await database.query("SELECT view_count FROM audience_pulse_shares WHERE id = $1", [created.id]);
      expect(row[0]).toEqual({ view_count: 1 });
    });
  });
});
