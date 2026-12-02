import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createPublicAudiencePulseShareRoutes } from "../../src/app/http/routes/publicAudiencePulseShareRoutes.js";
import { audiencePulsePublicShareResponseSchema } from "../../src/modules/audiencePulse/contracts/share.js";
import type { AudiencePulseSharePublicPort } from "../../src/modules/audiencePulse/contracts/share.js";

const TOKEN = "Ab_-".repeat(10) + "Ab_";
const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_ID = "99999999-9999-4999-8999-999999999999";

const snapshot = {
  version: 1 as const,
  brand: { name: "Acme Helper", hasLogo: true },
  period: { start: "2026-11-01T00:00:00.000Z", end: "2026-12-01T00:00:00.000Z" },
  generatedAt: "2026-12-01T08:00:00.000Z",
  isFirstCensus: true,
  coverage: { populationSize: 1, sampleSize: 1, sampled: false, facetReadyQuestionCount: 1 },
  unclassifiedQuestionCount: 0,
  weeklyVolume: [],
  themes: [],
  dissolvedTopics: [],
  contentGaps: [],
};

class FakeShares implements AudiencePulseSharePublicPort {
  reads: Array<{ token: string; countView: boolean }> = [];
  live = true;
  logoOwner: { workspaceId: string; agentId: string } | null = { workspaceId: WORKSPACE_ID, agentId: AGENT_ID };

  async read(input: { token: string; countView: boolean }) {
    this.reads.push(input);
    return this.live
      ? { sharedAt: new Date("2026-12-01T10:00:00.000Z"), expiresAt: new Date("2026-12-31T10:00:00.000Z"), report: snapshot }
      : null;
  }
  async readLogoOwner() { return this.live ? this.logoOwner : null; }
}

const createApp = (shares: FakeShares, options: { logo?: boolean; limited?: boolean } = {}) => {
  const app = express();
  const rateLimited: string[] = [];
  app.use("/api/v1/public/audience-pulse-shares", createPublicAudiencePulseShareRoutes({
    env: {},
    abuseControlService: {
      async enforce(input: { scope: string }) {
        rateLimited.push(input.scope);
        if (options.limited) throw Object.assign(new Error("limited"), { statusCode: 429, code: "rate_limit_exceeded" });
      },
    },
    agentRepository: {
      async findByIdAndWorkspaceId() {
        return options.logo === false ? { logo: null } : { logo: { bucket: "b", objectPath: "p", generation: null, mimeType: "image/png" } };
      },
    },
    documentStorage: { async read() { return Buffer.from("png-bytes"); } },
  } as never, shares));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const appError = error as { statusCode?: number; code?: string; message?: string };
    res.status(appError.statusCode ?? 500).json({ error: { code: appError.code ?? "internal_error", message: appError.message } });
  });
  return { app, rateLimited };
};

const BASE = "/api/v1/public/audience-pulse-shares";

describe("public Audience Pulse share routes", () => {
  it("serves the snapshot with no-store, noindex and no-referrer headers", async () => {
    const shares = new FakeShares();

    const response = await request(createApp(shares).app).get(`${BASE}/${TOKEN}`);

    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(audiencePulsePublicShareResponseSchema.parse(response.body)).toMatchObject({
      sharedAt: "2026-12-01T10:00:00.000Z",
      expiresAt: "2026-12-31T10:00:00.000Z",
    });
  });

  it("counts a view only when the read is not a preview", async () => {
    const shares = new FakeShares();
    const { app } = createApp(shares);

    await request(app).get(`${BASE}/${TOKEN}`);
    await request(app).get(`${BASE}/${TOKEN}?preview=true`);
    await request(app).get(`${BASE}/${TOKEN}?preview=false`);

    expect(shares.reads.map((read) => read.countView)).toEqual([true, false, true]);
  });

  it("answers an identical 404 for a malformed, an unknown and an ended link", async () => {
    const shares = new FakeShares();
    shares.live = false;
    const { app } = createApp(shares);

    const malformed = await request(app).get(`${BASE}/short`);
    const unknown = await request(app).get(`${BASE}/${TOKEN}`);

    expect(malformed.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(malformed.body).toEqual({ error: { code: "not_found", message: "Not found" } });
    expect(unknown.body).toEqual(malformed.body);
    expect(malformed.headers["cache-control"]).toBe("no-store");
    // A malformed token never reaches the store.
    expect(shares.reads).toEqual([{ token: TOKEN, countView: true }]);
  });

  it("spends the public read budget before looking anything up", async () => {
    const shares = new FakeShares();
    const { app, rateLimited } = createApp(shares, { limited: true });

    const response = await request(app).get(`${BASE}/${TOKEN}`);

    expect(response.status).toBe(429);
    expect(rateLimited).toEqual(["public.audience_pulse_share.read"]);
    expect(shares.reads).toHaveLength(0);
  });

  it("serves the brand logo privately, without counting a view", async () => {
    const shares = new FakeShares();

    const response = await request(createApp(shares).app).get(`${BASE}/${TOKEN}/logo`);

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("image/png");
    expect(response.headers["cache-control"]).toBe("private, max-age=300");
    expect(response.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(shares.reads).toHaveLength(0);
  });

  it("answers 404 for a logo when the link is not live, the token is malformed, or the agent has no logo", async () => {
    const notLive = new FakeShares();
    notLive.live = false;
    const noBrand = new FakeShares();
    noBrand.logoOwner = null;

    expect((await request(createApp(notLive).app).get(`${BASE}/${TOKEN}/logo`)).status).toBe(404);
    expect((await request(createApp(new FakeShares()).app).get(`${BASE}/short/logo`)).status).toBe(404);
    expect((await request(createApp(noBrand).app).get(`${BASE}/${TOKEN}/logo`)).status).toBe(404);
    expect((await request(createApp(new FakeShares(), { logo: false }).app).get(`${BASE}/${TOKEN}/logo`)).status).toBe(404);
  });
});
