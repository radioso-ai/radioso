import { randomUUID } from "node:crypto";

import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { apiPrincipalRoutePolicy } from "../../src/app/http/apiPrincipalRoutePolicy.js";
import { forbidden } from "../../src/shared/domain/errors.js";
import { FakeSourceProgress, InMemoryBriefStore, RecordingJobQueue, inMemoryOnboardingService } from "../support/inMemoryOnboarding.js";
import { adminSessionHeaders, createTestApp, issueTestSession, issueTestToken } from "../support/testApp.js";

const AGENT = "11111111-1111-4111-8111-111111111111";
const SITE_SOURCE = "33333333-3333-4333-8333-333333333333";
const PASTED = "44444444-4444-4444-8444-444444444444";

const harness = async () => {
  const briefs = new InMemoryBriefStore();
  const progress = new FakeSourceProgress();
  const jobs = new RecordingJobQueue();
  const register = vi.fn(async ({ url }: { workspaceId: string; url: string; reserveDocuments: number }) => ({ documentSourceId: SITE_SOURCE, url }));
  const createText = vi.fn(async () => ({ documentId: PASTED }));
  const onboardingService = inMemoryOnboardingService({ briefs, progress, jobs, websites: { crawlingEnabled: true, register }, documents: { createText } });
  const { app, dependencies } = createTestApp({ onboardingService });
  const session = await issueTestSession(app, `onboarding-${randomUUID()}@example.com`);
  briefs.agentsByWorkspace.set(session.workspaceId, { defaultAgentId: AGENT, agentIds: [AGENT] });
  progress.documentsById.set(PASTED, { documentId: PASTED, title: "Pasted text", status: "processing", failure: null });
  const headers = adminSessionHeaders(session);
  const start = () => request(app).post("/api/v1/onboarding/briefs").set(headers).send({ operatorLanguage: "en" });
  return { app, dependencies, session, headers, jobs, register, createText, start };
};

describe("onboarding brief routes", () => {
  it("starts the default agent's brief once, bound to the signed-in teammate", async () => {
    const h = await harness();
    const first = await h.start();
    expect(first.status).toBe(201);
    expect(first.body.brief).toMatchObject({ agentId: AGENT, operatorLanguage: "en", sources: [], firstAnswer: { state: "waiting" } });
    const again = await h.start();
    expect(again.status).toBe(200);
    expect(again.body.brief.id).toBe(first.body.brief.id);
  });

  it("refuses an agent the workspace does not have", async () => {
    const h = await harness();
    const response = await request(h.app).post("/api/v1/onboarding/briefs").set(h.headers).send({ agentId: randomUUID() });
    expect(response.status).toBe(404);
  });

  it("adds a site and pasted text, and enqueues their reads", async () => {
    const h = await harness();
    const briefId = (await h.start()).body.brief.id as string;
    const site = await request(h.app).post(`/api/v1/onboarding/briefs/${briefId}/sources`).set(h.headers).send({ kind: "website", url: "https://stillwater.example" });
    expect(site.status).toBe(201);
    expect(h.register).toHaveBeenCalledWith({ workspaceId: h.session.workspaceId, url: "https://stillwater.example", reserveDocuments: 10 });
    const text = await request(h.app).post(`/api/v1/onboarding/briefs/${briefId}/sources`).set(h.headers).send({ kind: "text", text: "Check-in is from three." });
    expect(text.status).toBe(201);
    expect(text.body.brief.sources.map((source: { kind: string }) => source.kind)).toEqual(["website", "text"]);
    expect(h.jobs.kinds()).toEqual(expect.arrayContaining(["onboarding.first_read", "onboarding.start_crawl"]));
  });

  it("rejects pasted text over the limit and an unknown source kind", async () => {
    const h = await harness();
    const briefId = (await h.start()).body.brief.id as string;
    const long = await request(h.app).post(`/api/v1/onboarding/briefs/${briefId}/sources`).set(h.headers).send({ kind: "text", text: "a".repeat(20_001) });
    expect(long.status).toBe(400);
    const unknown = await request(h.app).post(`/api/v1/onboarding/briefs/${briefId}/sources`).set(h.headers).send({ kind: "podcast" });
    expect(unknown.status).toBe(400);
    expect(h.createText).not.toHaveBeenCalled();
  });

  it("takes each answer up to the length its slot stores", async () => {
    const h = await harness();
    const briefId = (await h.start()).body.brief.id as string;
    const answer = (slot: string, text: string) => request(h.app).post(`/api/v1/onboarding/briefs/${briefId}/answers`).set(h.headers).send({ slot, text });
    expect((await answer("first_question", "x".repeat(2001))).status).toBe(400);
    expect((await answer("notes", "x".repeat(1001))).status).toBe(400);
    expect((await answer("notes", "x".repeat(1000))).status).toBe(200);
    expect((await answer("procedure", "x".repeat(2000))).status).toBe(200);
  });

  it("records the first question and syncs the brief", async () => {
    const h = await harness();
    const briefId = (await h.start()).body.brief.id as string;
    const answered = await request(h.app).post(`/api/v1/onboarding/briefs/${briefId}/answers`).set(h.headers).send({ slot: "first_question", text: "Do you have rooms with a lake view?" });
    expect(answered.status).toBe(200);
    expect(answered.body.brief.slots).toEqual(expect.arrayContaining([expect.objectContaining({ key: "first_question", status: "settled", origin: "operator" })]));
    const synced = await request(h.app).post(`/api/v1/onboarding/briefs/${briefId}/sync`).set(h.headers).send({});
    expect(synced.status).toBe(200);
    expect(synced.body.brief.firstAnswer).toEqual({ state: "closed", reason: "no_material" });
  });

  it("hides another workspace's brief", async () => {
    const h = await harness();
    const briefId = (await h.start()).body.brief.id as string;
    const other = await issueTestSession(h.app, `onboarding-other-${randomUUID()}@example.com`);
    const response = await request(h.app).get(`/api/v1/onboarding/briefs/${briefId}`).set(adminSessionHeaders(other));
    expect(response.status).toBe(404);
  });

  it("asks for the documents permission before taking a source", async () => {
    const h = await harness();
    const briefId = (await h.start()).body.brief.id as string;
    vi.spyOn(h.dependencies.accountAccessService, "requirePermission").mockImplementation(async ({ permission }) => {
      if (permission === "workspace.documents.manage") throw forbidden("You do not have permission to perform this action");
      return null;
    });
    const response = await request(h.app).post(`/api/v1/onboarding/briefs/${briefId}/sources`).set(h.headers).send({ kind: "tell_myself" });
    expect(response.status).toBe(403);
  });

  it("is session-only: a machine credential is refused", async () => {
    const h = await harness();
    const { token } = await issueTestToken(h.app);
    await request(h.app).post("/api/v1/onboarding/briefs").set({ Authorization: `Bearer ${token}` }).send({}).expect(401);
    expect(apiPrincipalRoutePolicy["POST /api/v1/onboarding/briefs"]).toMatchObject({ permission: "workspace.agents.manage", sessionOnly: true });
  });
});
