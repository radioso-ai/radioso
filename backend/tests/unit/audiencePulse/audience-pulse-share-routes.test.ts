import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import type {
  AudiencePulseShareCreateResult,
  AudiencePulseShareOperatorPort,
  AudiencePulseShareRecord,
} from "../../../src/modules/audiencePulse/contracts/share.js";
import {
  createAudiencePulseShareRoutes,
  type AudiencePulseShareRouteDependencies,
} from "../../../src/modules/audiencePulse/shareRoutes.js";

const ACCOUNT_ID = "22222222-2222-2222-8222-222222222222";
const USER_ID = "33333333-3333-3333-8333-333333333333";
const WORKSPACE_ID = "11111111-1111-1111-8111-111111111111";
const SHARE_ID = "55555555-5555-4555-8555-555555555555";
const TOKEN = "A".repeat(43);

const record = (): AudiencePulseShareRecord => ({
  id: SHARE_ID,
  tokenHint: "AAAA",
  createdAt: new Date("2026-12-01T10:00:00.000Z"),
  expiresAt: new Date("2026-12-31T10:00:00.000Z"),
  viewCount: 2,
  lastViewedAt: new Date("2026-12-02T10:00:00.000Z"),
  reportPeriod: { start: "2026-11-01T00:00:00.000Z", end: "2026-12-01T00:00:00.000Z" },
  reportGeneratedAt: new Date("2026-12-01T08:00:00.000Z"),
  summaryIncluded: true,
});

class CapturingService implements AudiencePulseShareOperatorPort {
  creates: Array<Parameters<AudiencePulseShareOperatorPort["create"]>[0]> = [];
  revokes: Array<Parameters<AudiencePulseShareOperatorPort["revoke"]>[0]> = [];
  createResult: AudiencePulseShareCreateResult = { kind: "created", token: TOKEN, share: record() };
  revokeResult: "revoked" | "not_found" = "revoked";
  createError: Error | undefined;

  async create(input: Parameters<AudiencePulseShareOperatorPort["create"]>[0]) {
    this.creates.push(input);
    if (this.createError) throw this.createError;
    return this.createResult;
  }
  async list() { return [record()]; }
  async revoke(input: Parameters<AudiencePulseShareOperatorPort["revoke"]>[0]) {
    this.revokes.push(input);
    return this.revokeResult;
  }
}

type Calls = { bearer: number; permissions: string[] };

const createDependencies = (calls: Calls): AudiencePulseShareRouteDependencies => ({
  env: { SESSION_COOKIE_NAME: "radioso_session" },
  authService: {
    async authenticateSession(token: string) {
      if (token !== "valid-session") throw Object.assign(new Error("Unauthorized"), { statusCode: 401, code: "unauthorized" });
      return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" };
    },
    async authenticateApiToken() { calls.bearer += 1; return {}; },
  },
  accountAccessService: {
    async requireActiveMembership() {},
    async requirePermission(input: { permission: string }) { calls.permissions.push(input.permission); },
  },
  workspaceSessionService: { async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; } },
  abuseControlService: { async enforce() {} },
  auditService: { async record() {} },
}) as unknown as AudiencePulseShareRouteDependencies;

const createApp = (service: CapturingService, calls: Calls) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.cookies = Object.fromEntries(
      (req.header("cookie") ?? "").split(";").map((part) => part.trim().split("=")).filter(
        (part): part is [string, string] => part.length === 2,
      ),
    );
    next();
  });
  app.use("/api/v1/quality/audience-pulse/shares", createAudiencePulseShareRoutes(createDependencies(calls), service));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const appError = error as { statusCode?: number; code?: string };
    res.status(appError.statusCode ?? 500).json({ error: { code: appError.code ?? "internal_error" } });
  });
  return app;
};

const BASE = "/api/v1/quality/audience-pulse/shares";
const session = { Cookie: "radioso_session=valid-session" };
const fresh = () => ({ calls: { bearer: 0, permissions: [] as string[] }, service: new CapturingService() });

describe("Audience Pulse share routes", () => {
  it("rejects bearer requests before any permission or service work", async () => {
    const { calls, service } = fresh();

    const response = await request(createApp(service, calls)).post(BASE).set("Authorization", "Bearer api-token");

    expect(response.status).toBe(401);
    expect(calls).toEqual({ bearer: 0, permissions: [] });
    expect(service.creates).toHaveLength(0);
  });

  it("creates a link: 201 with the token and the summary, defaulting the expiry", async () => {
    const { calls, service } = fresh();

    const response = await request(createApp(service, calls)).post(BASE).set(session).send({});

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      token: TOKEN,
      share: {
        id: SHARE_ID,
        tokenHint: "AAAA",
        createdAt: "2026-12-01T10:00:00.000Z",
        expiresAt: "2026-12-31T10:00:00.000Z",
        viewCount: 2,
        lastViewedAt: "2026-12-02T10:00:00.000Z",
        reportPeriod: { start: "2026-11-01T00:00:00.000Z", end: "2026-12-01T00:00:00.000Z" },
        reportGeneratedAt: "2026-12-01T08:00:00.000Z",
        summaryIncluded: true,
      },
    });
    expect(calls.permissions).toContain("workspace.quality.manage");
    expect(service.creates[0]).toMatchObject({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });
    expect(service.creates[0].expiresInDays).toBeUndefined();
  });

  it("passes a chosen expiry and tolerates a missing body", async () => {
    const { calls, service } = fresh();
    const app = createApp(service, calls);

    await request(app).post(BASE).set(session).send({ expiresInDays: 90 });
    await request(app).post(BASE).set(session);

    expect(service.creates.map((input) => input.expiresInDays)).toEqual([90, undefined]);
  });

  it.each([{ expiresInDays: 14 }, { expiresInDays: "30" }, { other: true }])("rejects the body %j with 400", async (body) => {
    const { calls, service } = fresh();

    const response = await request(createApp(service, calls)).post(BASE).set(session).send(body);

    expect(response.status).toBe(400);
    expect(service.creates).toHaveLength(0);
  });

  it.each([
    [{ kind: "not_generated" }, 404, "AUDIENCE_PULSE_NOT_GENERATED"],
    [{ kind: "limit_reached" }, 409, "AUDIENCE_PULSE_SHARE_LIMIT_REACHED"],
    [{ kind: "report_outdated" }, 409, "AUDIENCE_PULSE_SHARE_REPORT_OUTDATED"],
  ] as const)("answers %j with %i %s", async (result, status, code) => {
    const { calls, service } = fresh();
    service.createResult = result;

    const response = await request(createApp(service, calls)).post(BASE).set(session).send({});

    expect(response.status).toBe(status);
    expect(response.body.error.code).toBe(code);
    expect(typeof response.body.error.message).toBe("string");
  });

  it("passes a rate-limit refusal through as 429", async () => {
    const { calls, service } = fresh();
    service.createError = Object.assign(new Error("slow"), { statusCode: 429, code: "rate_limit_exceeded" });

    const response = await request(createApp(service, calls)).post(BASE).set(session).send({});

    expect(response.status).toBe(429);
  });

  it("lists live links under the read permission", async () => {
    const { calls, service } = fresh();

    const response = await request(createApp(service, calls)).get(BASE).set(session);

    expect(response.status).toBe(200);
    expect(response.body.shares).toHaveLength(1);
    expect(response.body.shares[0].id).toBe(SHARE_ID);
    expect(response.body).not.toHaveProperty("token");
    expect(calls.permissions).toContain("workspace.quality.read");
  });

  it("revokes with 204, again with 204, and 404 outside the workspace", async () => {
    const { calls, service } = fresh();
    const app = createApp(service, calls);

    expect((await request(app).delete(`${BASE}/${SHARE_ID}`).set(session)).status).toBe(204);
    expect((await request(app).delete(`${BASE}/${SHARE_ID}`).set(session)).status).toBe(204);
    service.revokeResult = "not_found";
    expect((await request(app).delete(`${BASE}/${SHARE_ID}`).set(session)).status).toBe(404);
    expect(service.revokes[0]).toEqual({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID, shareId: SHARE_ID });
    expect(calls.permissions).toContain("workspace.quality.manage");
  });

  it("rejects a revoke whose id is not a UUID with 400", async () => {
    const { calls, service } = fresh();

    const response = await request(createApp(service, calls)).delete(`${BASE}/not-a-uuid`).set(session);

    expect(response.status).toBe(400);
    expect(service.revokes).toHaveLength(0);
  });
});
