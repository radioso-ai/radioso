import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { apiPrincipalRoutePolicy } from "../../src/app/http/apiPrincipalRoutePolicy.js";
import { operationPermissionRequirements } from "../../src/app/http/openapi/operationPermissionRequirements.js";
import { forbidden } from "../../src/shared/domain/errors.js";
import { adminSessionHeaders, createTestApp, issueTestSession, issueTestToken } from "../support/testApp.js";

const SENT = {
  requestId: "11111111-1111-4111-8111-111111111111",
  deliveries: [{ channel: "email" as const, recipientEmail: "maya@stillwater.example", webhookHost: null, outcome: "sent" as const }],
  mailDispatched: true,
};

const harness = async (noticeTests?: Parameters<typeof createTestApp>[0] extends infer O ? O extends { noticeTests?: infer N } ? N : never : never) => {
  const { app, dependencies } = createTestApp(noticeTests ? { noticeTests } : {});
  const session = await issueTestSession(app, `notice-test-${Math.random().toString(36).slice(2)}@stillwater.example`);
  const headers = adminSessionHeaders(session);
  const agentId = (await request(app).get("/api/v1/agents").set(headers)).body.agents[0].id as string;
  return { app, dependencies, session, headers, agentId, url: `/api/v1/agents/${agentId}/operator-notice-destinations/test` };
};

describe("test notice route", () => {
  it("sends a test to where the agent's hand-off goes now and answers what happened to each address", async () => {
    const h = await harness();

    const response = await request(h.app).post(h.url).set(h.headers).send({}).expect(200);

    expect(response.body).toEqual({
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      // The workspace owner is where a hand-off goes when the agent names no one.
      deliveries: [expect.objectContaining({ channel: "email", webhookHost: null, outcome: "sent" })],
      mailDispatched: true,
    });
  });

  it("passes the named skill, the actor and the workspace to the service", async () => {
    const send = vi.fn(async () => SENT);
    const h = await harness({ send });

    await request(h.app).post(h.url).set(h.headers).send({ skillName: "notify_bookings" }).expect(200);

    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: h.session.workspaceId,
      agentId: h.agentId,
      skillName: "notify_bookings",
      actorUserId: expect.any(String),
      accountId: expect.any(String),
    }));
  });

  it("answers 409 no_destination when the agent has nowhere to send a hand-off", async () => {
    const h = await harness({ send: async () => ({ refused: "no_destination" as const }) });

    const response = await request(h.app).post(h.url).set(h.headers).send({}).expect(409);

    expect(response.body.error).toMatchObject({ code: "no_destination" });
  });

  it("answers the fourth test of the day with test_notice_limit and when the next can go", async () => {
    const h = await harness({ send: async () => ({ refused: "test_notice_limit" as const, resetsAt: "2026-12-19T00:00:00.000Z" }) });

    const response = await request(h.app).post(h.url).set(h.headers).send({}).expect(429);

    expect(response.body.error).toMatchObject({ code: "test_notice_limit", details: { resetsAt: "2026-12-19T00:00:00.000Z" } });
  });

  it("sends with no body at all, testing the default destination", async () => {
    const send = vi.fn(async () => SENT);
    const h = await harness({ send });

    await request(h.app).post(h.url).set(h.headers).expect(200);

    expect(send).toHaveBeenCalledWith(expect.objectContaining({ skillName: null }));
  });

  it("answers 409 test_in_progress when another test for the workspace is being sent", async () => {
    const h = await harness({ send: async () => ({ refused: "test_in_progress" as const }) });

    const response = await request(h.app).post(h.url).set(h.headers).send({}).expect(409);

    expect(response.body.error).toMatchObject({ code: "test_in_progress" });
  });

  it("refuses a body with unknown fields, and an unknown agent", async () => {
    const h = await harness();

    await request(h.app).post(h.url).set(h.headers).send({ email: "someone@else.example" }).expect(400);
    await request(h.app)
      .post("/api/v1/agents/99999999-9999-4999-8999-999999999999/operator-notice-destinations/test")
      .set(h.headers).send({}).expect(404);
  });

  it("limits a caller to five tests per agent in ten minutes", async () => {
    const h = await harness({ send: async () => SENT });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await request(h.app).post(h.url).set(h.headers).send({}).expect(200);
    }
    const sixth = await request(h.app).post(h.url).set(h.headers).send({});

    expect(sixth.status).toBe(429);
    expect(sixth.body.error.code).not.toBe("test_notice_limit");
  });

  describe("governance", () => {
    it("declares the route session-only under the agent manage permission", () => {
      expect(apiPrincipalRoutePolicy["POST /api/v1/agents/:agentId/operator-notice-destinations/test"]).toEqual({
        permission: "workspace.agents.manage",
        allowedPrincipalKinds: ["session_user"],
        sessionOnly: true,
      });
      expect(operationPermissionRequirements.sendOperatorNoticeTest).toEqual(["workspace.agents.manage"]);
    });

    it("refuses a machine credential, because the answer names addresses", async () => {
      const send = vi.fn(async () => SENT);
      const h = await harness({ send });
      const { token } = await issueTestToken(h.app);

      await request(h.app).post(h.url).set({ Authorization: `Bearer ${token}` }).send({}).expect(401);
      expect(send).not.toHaveBeenCalled();
    });

    it("refuses a request with no credential", async () => {
      const h = await harness();

      await request(h.app).post(h.url).send({}).expect(401);
    });

    it("refuses a teammate without the agent manage permission", async () => {
      const send = vi.fn(async () => SENT);
      const h = await harness({ send });
      vi.spyOn(h.dependencies.accountAccessService, "requirePermission").mockImplementation(async ({ permission }) => {
        if (permission === "workspace.agents.manage") throw forbidden("You do not have permission to perform this action");
        return null;
      });

      await request(h.app).post(h.url).set(h.headers).send({}).expect(403);
      expect(send).not.toHaveBeenCalled();
    });
  });
});
