import express from "express";
import request from "supertest";

import { forbidden } from "../../../src/shared/domain/errors.js";
import { describe, expect, it, vi } from "vitest";

import { admittedAbuseControlDecision } from "../../support/fakes.js";
import { createCopilotRoutes } from "../../../src/modules/operatorCopilot/routes.js";
import { CopilotConflictError, firstPartyCopilotProposalTargetTypes, resolveCopilotProposalContributions } from "../../../src/modules/operatorCopilot/public.js";
import { ALERT_THRESHOLD_TARGET_TYPE, createAlertThresholdContribution, createAlertThresholdState } from "../../support/contributedProposalModule.js";

const ACCOUNT_ID = "22222222-2222-2222-8222-222222222222";
const USER_ID = "33333333-3333-3333-8333-333333333333";
const WORKSPACE_ID = "11111111-1111-1111-8111-111111111111";
const CONVERSATION_ID = "44444444-4444-4444-8444-444444444444";

describe("createCopilotRoutes", () => {
  it("mounts the fixed copilot endpoint set", () => {
    const router = createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "session" },
      authService: {},
      workspaceSessionService: {},
      accountAccessService: {},
      chatReadiness: {},
      operatorCopilotService: {},
      copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
      abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) },
      auditService: { record: vi.fn(async () => {}) },
    } as never);

    const paths = router.stack
      .flatMap((layer: { route?: { path?: string } }) => layer.route?.path ? [layer.route.path] : []);
    expect(paths).toEqual(expect.arrayContaining(["/availability", "/conversations", "/turns"]));
  });

  it("reports agent management permission in availability", async () => {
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
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "radioso_session" },
      authService: {
        async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; },
      },
      workspaceSessionService: {
        async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; },
      },
      accountAccessService: {
        async requireActiveMembership() {},
        async requirePermission() {},
        hasPermission: vi.fn(async ({ permission }: { permission: string }) => permission !== "workspace.agents.manage"),
      },
      chatReadiness: { isChatConfigured: async () => true },
      operatorCopilotService: {},
      copilotToolCatalog: [],
      copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
      abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) },
      auditService: { record: vi.fn(async () => {}) },
    } as never));

    const response = await request(app)
      .get("/api/v1/copilot/availability")
      .set("Cookie", "radioso_session=valid-session");

    expect(response.status).toBe(200);
    // This operator cannot manage agents but can manage documents and settings, so Apply belongs on
    // the knowledge cards and nowhere else - a single canManage flag would have hidden all of them.
    expect(response.body).toEqual({
      available: true,
      reason: "ok",
      canManage: false,
      applyableProposalTargets: ["document", "document_operation", "ingestion_settings", "website_crawl", "workspace_setting", "privacy_setting", "time_zone_setting"],
    });
  });

  it("reports Ray unavailable, and refuses a turn, when the workspace's chat pipeline cannot resolve", async () => {
    const isChatConfigured = vi.fn(async () => false);
    const runTurn = vi.fn();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.cookies = { radioso_session: "valid-session" }; next(); });
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "radioso_session", EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS: 60, EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS: 60_000 },
      authService: { async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; } },
      workspaceSessionService: { async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; } },
      accountAccessService: { async requireActiveMembership() {}, async requirePermission() {}, hasPermission: vi.fn(async () => true) },
      chatReadiness: { isChatConfigured },
      operatorCopilotService: { runTurn },
      copilotToolCatalog: [],
      copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
      abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) },
      auditService: { record: vi.fn(async () => {}) },
    } as never));

    const availability = await request(app).get("/api/v1/copilot/availability");
    const turn = await request(app).post("/api/v1/copilot/turns").send({
      conversationId: null,
      message: "Hello",
      pageContext: { view: "history", agentId: null, conversationId: null, selection: null, entities: [] },
    });

    expect(availability.body).toMatchObject({ available: false, reason: "no_llm_capability" });
    expect(turn.status).toBe(503);
    expect(turn.body).toEqual({ reason: "no_llm_capability" });
    expect(runTurn).not.toHaveBeenCalled();
    expect(isChatConfigured).toHaveBeenCalledWith(WORKSPACE_ID);
  });

  it("offers Apply on a contributed card exactly when the operator holds the permission its contribution declares", async () => {
    const targetTypes = resolveCopilotProposalContributions([createAlertThresholdContribution(createAlertThresholdState())]).targetTypes;
    const availabilityFor = async (held: ReadonlySet<string>) => {
      const app = express();
      app.use((req, _res, next) => { req.cookies = { radioso_session: "valid-session" }; next(); });
      app.use("/api/v1/copilot", createCopilotRoutes({
        env: { SESSION_COOKIE_NAME: "radioso_session" },
        authService: { async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; } },
        workspaceSessionService: { async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; } },
        accountAccessService: {
          async requireActiveMembership() {},
          async requirePermission() {},
          hasPermission: vi.fn(async ({ permission }: { permission: string }) => held.has(permission)),
        },
        chatReadiness: { isChatConfigured: async () => true },
        operatorCopilotService: {},
        copilotToolCatalog: [],
        copilotProposalTargetTypes: targetTypes,
        abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) },
        auditService: { record: vi.fn(async () => {}) },
      } as never));
      const response = await request(app).get("/api/v1/copilot/availability");
      return (response.body as { applyableProposalTargets: string[] }).applyableProposalTargets;
    };

    await expect(availabilityFor(new Set(["workspace.settings.manage"]))).resolves.toContain(ALERT_THRESHOLD_TARGET_TYPE);
    await expect(availabilityFor(new Set(["workspace.agents.manage"]))).resolves.not.toContain(ALERT_THRESHOLD_TARGET_TYPE);
  });

  it("resolves a proposal from its owning workspace instead of dashboard workspace state", async () => {
    const resolveProposalWorkspaceForSession = vi.fn(async () => ({ kind: "found" as const, workspaceId: WORKSPACE_ID }));
    const getProposal = vi.fn(async () => ({
      proposal: {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        targetType: "ingestion_settings",
        targetRef: {},
        status: "pending",
        reason: null,
        appliedRef: null,
        evidence: null,
      },
      preview: { targetLabel: "Ingestion settings", current: {}, proposed: { chunkOverlap: 240 } },
      currentVersionMatches: true,
    }));
    const resolveDashboardWorkspace = vi.fn(async () => ({ accountId: ACCOUNT_ID, workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }));
    const requirePermission = vi.fn(async () => {});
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
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "radioso_session" },
      authService: {
        async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; },
      },
      workspaceSessionService: { resolve: resolveDashboardWorkspace },
      accountAccessService: {
        async requireActiveMembership() {},
        requirePermission,
        hasPermission: vi.fn(async () => true),
      },
      chatReadiness: { isChatConfigured: async () => true },
      operatorCopilotService: { resolveProposalWorkspaceForSession, getProposal },
      copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
      abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) },
      auditService: { record: vi.fn(async () => {}) },
    } as never));

    const response = await request(app)
      .get("/api/v1/copilot/proposals/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee")
      .set("Cookie", "radioso_session=valid-session")
      .set("X-Workspace-Id", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");

    expect(response.status).toBe(200);
    expect(response.body.workspaceId).toBe(WORKSPACE_ID);
    expect(resolveProposalWorkspaceForSession).toHaveBeenCalledWith({
      accountId: ACCOUNT_ID,
      operatorUserId: USER_ID,
      proposalId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    });
    expect(getProposal).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      accountId: ACCOUNT_ID,
      operatorUserId: USER_ID,
      proposalId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    });
    expect(requirePermission).not.toHaveBeenCalled();
    expect(resolveDashboardWorkspace).not.toHaveBeenCalled();
  });

  it("presents the same bounded reviewed snapshot as the MCP outcome and identifies its bound client", async () => {
    const proposal = {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", targetType: "routine", targetRef: {}, status: "pending", reason: null, appliedRef: null, evidence: null,
      reviewDigest: "a".repeat(43), confirmationRequirement: "signed_in_approval" as const,
      changeEffect: { exposure: "live" as const, reversibility: "reversible" as const, metered: false }, expiresAt: new Date("2026-09-27T00:15:00.000Z"), approvedAt: null,
      reviewSnapshot: {
        review: { visible: true }, fullReview: { steps: Array.from({ length: 2_000 }, () => "hidden") },
        presentation: { summary: "Tighten the greeting", affectedAgents: { agents: [{ id: "11111111-1111-4111-8111-111111111111", name: "Support" }], truncated: true }, reach: true },
      },
    };
    const getProposal = vi.fn(async () => ({ proposal, preview: { targetLabel: "Routine", current: null, proposed: {} }, currentVersionMatches: true }));
    const describeReviewedProposalClient = vi.fn(async () => ({ clientId: "client-record-1", clientName: "Operator test client" }));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.cookies = Object.fromEntries((req.header("cookie") ?? "").split(";").map((part) => part.trim().split("=")).filter((part): part is [string, string] => part.length === 2)); next(); });
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "radioso_session" },
      authService: { async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; } },
      workspaceSessionService: { async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; } },
      accountAccessService: { async requireActiveMembership() {}, async requirePermission() {}, hasPermission: vi.fn(async () => true) },
      chatReadiness: { isChatConfigured: async () => true },
      operatorCopilotService: { resolveProposalWorkspaceForSession: vi.fn(async () => ({ kind: "found" as const, workspaceId: WORKSPACE_ID })), getProposal, describeReviewedProposalClient },
      copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes, abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) }, auditService: { record: vi.fn(async () => {}) },
    } as never));

    const response = await request(app).get(`/api/v1/copilot/proposals/${proposal.id}`).set("Cookie", "radioso_session=valid-session");

    expect(response.status).toBe(200);
    expect(response.body.reviewedOperation).toMatchObject({ clientName: "Operator test client", review: { review: { visible: true } } });
    expect(response.body.reviewedOperation.review).not.toHaveProperty("fullReview");
    // The producer-declared presentation is returned as its own fields, never inside the review.
    expect(response.body.reviewedOperation).toMatchObject({
      summary: "Tighten the greeting",
      reach: true,
      affectedAgents: { agents: [{ id: "11111111-1111-4111-8111-111111111111", name: "Support" }], truncated: true },
    });
    expect(response.body.reviewedOperation.review).not.toHaveProperty("presentation");
    expect(JSON.stringify(response.body)).not.toContain("hidden");
    expect(describeReviewedProposalClient).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, operatorUserId: USER_ID, proposal });
  });

  describe("POST /proposals/:proposalId/approve", () => {
    const buildApproveApp = (approveReviewedProposal: ReturnType<typeof vi.fn>) => {
      const app = express();
      app.use(express.json());
      app.use(express.urlencoded({ extended: false }));
      app.use((req, _res, next) => {
        req.cookies = Object.fromEntries((req.header("cookie") ?? "").split(";").map((part) => part.trim().split("=")).filter((part): part is [string, string] => part.length === 2));
        next();
      });
      app.use("/api/v1/copilot", createCopilotRoutes({
        env: { SESSION_COOKIE_NAME: "radioso_session" },
        authService: { async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; } },
        workspaceSessionService: {},
        accountAccessService: { async requireActiveMembership() {}, async requirePermission() {}, hasPermission: vi.fn(async () => true) },
        chatReadiness: {},
        operatorCopilotService: {
          resolveProposalWorkspaceForSession: vi.fn(async () => ({ kind: "found" as const, workspaceId: WORKSPACE_ID })),
          approveReviewedProposal,
        },
        copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
        abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) },
        auditService: { record: vi.fn(async () => {}) },
      } as never));
      app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        const appError = error as { statusCode?: number; code?: string };
        res.status(appError.statusCode ?? 500).json({ error: { code: appError.code ?? "internal_error" } });
      });
      return app;
    };
    const proposalId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const reviewDigest = "a".repeat(43);

    it("approves once the CSRF header is present on a JSON body", async () => {
      const approveReviewedProposal = vi.fn(async () => ({ status: "approved" as const }));
      const response = await request(buildApproveApp(approveReviewedProposal))
        .post(`/api/v1/copilot/proposals/${proposalId}/approve`)
        .set("Cookie", "radioso_session=valid-session")
        .set("X-Radioso-CSRF", "1")
        .send({ reviewDigest });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: "approved" });
      expect(approveReviewedProposal).toHaveBeenCalledWith(expect.objectContaining({ proposalId, reviewDigest }));
    });

    it("refuses a forged approval with no CSRF header, as a same-site form submission would arrive", async () => {
      const approveReviewedProposal = vi.fn(async () => ({ status: "approved" as const }));
      const response = await request(buildApproveApp(approveReviewedProposal))
        .post(`/api/v1/copilot/proposals/${proposalId}/approve`)
        .set("Cookie", "radioso_session=valid-session")
        .send({ reviewDigest });

      expect(response.status).toBe(403);
      expect(approveReviewedProposal).not.toHaveBeenCalled();
    });

    it("refuses a form-encoded approval body even when a CSRF header is set", async () => {
      const approveReviewedProposal = vi.fn(async () => ({ status: "approved" as const }));
      const response = await request(buildApproveApp(approveReviewedProposal))
        .post(`/api/v1/copilot/proposals/${proposalId}/approve`)
        .set("Cookie", "radioso_session=valid-session")
        .set("X-Radioso-CSRF", "1")
        .type("form")
        .send({ reviewDigest });

      expect(response.status).toBe(400);
      expect(approveReviewedProposal).not.toHaveBeenCalled();
    });
  });

  describe("POST /proposals/:proposalId/dismiss", () => {
    const buildDismissApp = (dismissProposal: ReturnType<typeof vi.fn>) => {
      const app = express();
      app.use(express.json());
      app.use(express.urlencoded({ extended: false }));
      app.use((req, _res, next) => {
        req.cookies = Object.fromEntries((req.header("cookie") ?? "").split(";").map((part) => part.trim().split("=")).filter((part): part is [string, string] => part.length === 2));
        next();
      });
      app.use("/api/v1/copilot", createCopilotRoutes({
        env: { SESSION_COOKIE_NAME: "radioso_session" },
        authService: { async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; } },
        workspaceSessionService: { async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; } },
        accountAccessService: { async requireActiveMembership() {}, async requirePermission() {}, hasPermission: vi.fn(async () => true) },
        chatReadiness: {},
        operatorCopilotService: { dismissProposal },
        copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
        abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) },
        auditService: { record: vi.fn(async () => {}) },
      } as never));
      app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        const appError = error as { statusCode?: number; code?: string };
        res.status(appError.statusCode ?? 500).json({ error: { code: appError.code ?? "internal_error" } });
      });
      return app;
    };
    const proposalId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

    // The standalone approval page's Decline button reuses this same route (with reason:
    // "declined"), so it must carry the CSRF/JSON protections Approve has — a forged cross-site
    // form POST must not be able to dismiss a pending reviewed operation using a signed-in
    // session's cookie.
    it("dismisses once the CSRF header is present on a JSON body, as the approval page's Decline sends it", async () => {
      const dismissProposal = vi.fn(async () => ({ status: "dismissed" as const }));
      const response = await request(buildDismissApp(dismissProposal))
        .post(`/api/v1/copilot/proposals/${proposalId}/dismiss`)
        .set("Cookie", "radioso_session=valid-session")
        .set("X-Radioso-CSRF", "1")
        .send({ reason: "declined" });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: "dismissed" });
      expect(dismissProposal).toHaveBeenCalledWith(expect.objectContaining({ proposalId, reason: "declined" }));
    });

    it("still dismisses the ordinary dashboard proposal card with no reason, as long as it sends the CSRF header and a JSON body", async () => {
      const dismissProposal = vi.fn(async () => ({ status: "dismissed" as const }));
      const response = await request(buildDismissApp(dismissProposal))
        .post(`/api/v1/copilot/proposals/${proposalId}/dismiss`)
        .set("Cookie", "radioso_session=valid-session")
        .set("X-Radioso-CSRF", "1")
        .send({});

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: "dismissed" });
      expect(dismissProposal).toHaveBeenCalledWith(expect.objectContaining({ proposalId, reason: undefined }));
    });

    it("refuses a forged decline with no CSRF header, as a same-site form submission would arrive", async () => {
      const dismissProposal = vi.fn(async () => ({ status: "dismissed" as const }));
      const response = await request(buildDismissApp(dismissProposal))
        .post(`/api/v1/copilot/proposals/${proposalId}/dismiss`)
        .set("Cookie", "radioso_session=valid-session")
        .send({ reason: "declined" });

      expect(response.status).toBe(403);
      expect(dismissProposal).not.toHaveBeenCalled();
    });

    it("refuses a form-encoded decline body even when a CSRF header is set", async () => {
      const dismissProposal = vi.fn(async () => ({ status: "dismissed" as const }));
      const response = await request(buildDismissApp(dismissProposal))
        .post(`/api/v1/copilot/proposals/${proposalId}/dismiss`)
        .set("Cookie", "radioso_session=valid-session")
        .set("X-Radioso-CSRF", "1")
        .type("form")
        .send({ reason: "declined" });

      expect(response.status).toBe(400);
      expect(dismissProposal).not.toHaveBeenCalled();
    });
  });

  it("offers an account switch only when the signed-in operator is an active member of the proposal account", async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.cookies = Object.fromEntries((req.header("cookie") ?? "").split(";").map((part) => part.trim().split("=")).filter((part): part is [string, string] => part.length === 2));
      next();
    });
    const resolveProposalWorkspaceForSession = vi.fn(async () => ({
      kind: "other_account" as const, accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", accountName: "Other account", workspaceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    }));
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "radioso_session" }, authService: { async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; } },
      workspaceSessionService: {}, accountAccessService: { async requireActiveMembership() {}, async requirePermission() {}, hasPermission: vi.fn(async () => true) },
      chatReadiness: {}, operatorCopilotService: { resolveProposalWorkspaceForSession }, copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
      abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) }, auditService: { record: vi.fn(async () => {}) },
    } as never));

    const response = await request(app).get("/api/v1/copilot/proposals/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee").set("Cookie", "radioso_session=valid-session");

    expect(response.status).toBe(409);
    expect(response.body.error).toEqual({
      code: "proposal_account_mismatch", message: "This proposal belongs to another account.",
      details: { accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", accountName: "Other account", workspaceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
    });
  });

  it("lets a document manager apply a document proposal, without agent management", async () => {
    // Route middleware cannot decide this: which permission Apply needs depends on what the stored
    // proposal changes, so the check belongs in the service. A blanket agents.manage gate here
    // rejected knowledge managers before the service ever saw the proposal.
    const applyProposal = vi.fn(async () => ({ status: "applied" as const, appliedRef: { documentId: "document-1" } }));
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
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "radioso_session" },
      authService: {
        async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; },
      },
      workspaceSessionService: {
        async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; },
      },
      accountAccessService: {
        async requireActiveMembership() {},
        // This operator manages knowledge but not agents, and requirePermission refuses like the
        // real service does - without that the middleware under test can never reject.
        async requirePermission({ permission }: { permission: string }) {
          if (permission === "workspace.agents.manage") throw forbidden();
        },
        hasPermission: vi.fn(async ({ permission }: { permission: string }) => permission !== "workspace.agents.manage"),
      },
      chatReadiness: { isChatConfigured: async () => true },
      operatorCopilotService: { applyProposal },
      copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
    } as never));

    const response = await request(app)
      .post("/api/v1/copilot/proposals/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/apply")
      .set("Cookie", "radioso_session=valid-session");

    expect(response.status).toBe(200);
    expect(applyProposal).toHaveBeenCalled();
  });

  it("hands apply the items the operator unticked, and refuses a body that is not that list", async () => {
    const applyProposal = vi.fn(async () => ({ status: "applied" as const, appliedRef: null }));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.cookies = { radioso_session: "valid-session" }; next(); });
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "radioso_session" },
      authService: { async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; } },
      workspaceSessionService: { async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; } },
      accountAccessService: { async requireActiveMembership() {}, async requirePermission() {}, hasPermission: vi.fn(async () => true) },
      chatReadiness: { isChatConfigured: async () => true },
      operatorCopilotService: { applyProposal },
      copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
    } as never));
    const path = "/api/v1/copilot/proposals/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/apply";

    expect((await request(app).post(path).send({ excludedItemKeys: ["greeting", "rule:directive-2"] })).status).toBe(200);
    expect((await request(app).post(path)).status).toBe(200);
    expect((await request(app).post(path).send({ excludedItemKeys: Array.from({ length: 21 }, (_, index) => `rule:${index}`) })).status).toBe(400);
    expect((await request(app).post(path).send({ excludedItemKeys: ["greeting"], everything: true })).status).toBe(400);

    expect(applyProposal).toHaveBeenCalledTimes(2);
    expect(applyProposal).toHaveBeenNthCalledWith(1, expect.objectContaining({ excludedItemKeys: ["greeting", "rule:directive-2"] }));
    expect(applyProposal).toHaveBeenNthCalledWith(2, expect.not.objectContaining({ excludedItemKeys: expect.anything() }));
  });

  it("refuses a turn on a conversation that is still running with turn_in_progress, before committing SSE headers", async () => {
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
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "radioso_session" },
      authService: {
        async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; },
      },
      workspaceSessionService: {
        async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; },
      },
      accountAccessService: {
        async requireActiveMembership() {},
        async requirePermission() {},
        hasPermission: vi.fn(async () => true),
      },
      chatReadiness: { isChatConfigured: async () => true },
      operatorCopilotService: {
        runTurn: async function* () { throw new CopilotConflictError(); },
      },
      copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
      abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) },
      auditService: { record: vi.fn(async () => {}) },
    } as never));
    app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const appError = error as { statusCode?: number; code?: string };
      res.status(appError.statusCode ?? 500).json({ error: { code: appError.code ?? "internal_error" } });
    });

    const response = await request(app)
      .post("/api/v1/copilot/turns")
      .set("Cookie", "radioso_session=valid-session")
      .send({
        conversationId: CONVERSATION_ID,
        message: "Try this follow-up",
        pageContext: { view: "history", agentId: null, conversationId: null, selection: null, entities: [] },
      });

    expect(response.status).toBe(409);
    expect(response.headers["content-type"]).toContain("application/json");
    // Its own code, so a client tells "Ray is still answering" from the turn's other 409 refusals.
    expect(response.body).toEqual({ error: { code: "turn_in_progress", message: expect.any(String) } });
  });
  it("resolves the permissions a contributed tool declares, not only the module's own baseline", async () => {
    // A permission the turn route never resolves filters its tool out of every live turn while
    // unit tests that inject permissions directly still pass. An application module contributing a
    // tool cannot edit this module's baseline list, so the per-turn set is derived from the catalog.
    const hasPermission = vi.fn(async (_input: { permission: string }) => true);
    const runTurn = vi.fn((_input: { permissions: Set<string> }) => (async function* () { throw new CopilotConflictError(); })());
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
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "radioso_session" },
      authService: {
        async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; },
      },
      workspaceSessionService: {
        async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; },
      },
      accountAccessService: {
        async requireActiveMembership() {},
        async requirePermission() {},
        hasPermission,
      },
      chatReadiness: { isChatConfigured: async () => true },
      operatorCopilotService: { runTurn },
      copilotToolCatalog: [{ requiredPermissions: ["workspace.token.read"] }], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
      abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) },
      auditService: { record: vi.fn(async () => {}) },
    } as never));
    app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const appError = error as { statusCode?: number; code?: string };
      res.status(appError.statusCode ?? 500).json({ error: { code: appError.code ?? "internal_error" } });
    });

    await request(app)
      .post("/api/v1/copilot/turns")
      .set("Cookie", "radioso_session=valid-session")
      .send({
        conversationId: CONVERSATION_ID,
        message: "What are my limits?",
        pageContext: { view: "other", agentId: null, conversationId: null, selection: null, entities: [] },
      });

    expect(hasPermission.mock.calls.map(([input]) => input.permission)).toContain("workspace.token.read");
    expect([...runTurn.mock.calls[0][0].permissions]).toContain("workspace.token.read");
  });
});

describe("copilot turn rate limit", () => {
  const buildApp = (input: { enforce: ReturnType<typeof vi.fn>; record?: ReturnType<typeof vi.fn> }) => {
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
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: {
        SESSION_COOKIE_NAME: "radioso_session",
        EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS: 60,
        EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS: 60_000,
      },
      authService: {
        async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; },
      },
      workspaceSessionService: {
        async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; },
      },
      accountAccessService: {
        async requireActiveMembership() {},
        async requirePermission() {},
        hasPermission: vi.fn(async () => true),
      },
      chatReadiness: { isChatConfigured: async () => true },
      operatorCopilotService: { runTurn: async function* () { throw new CopilotConflictError(); } },
      copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
      abuseControlService: { enforce: input.enforce },
      auditService: { record: input.record ?? vi.fn(async () => {}) },
    } as never));
    app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const appError = error as { statusCode?: number; code?: string };
      res.status(appError.statusCode ?? 500).json({ error: { code: appError.code ?? "internal_error" } });
    });
    return app;
  };

  const postTurn = (app: express.Express) => request(app)
    .post("/api/v1/copilot/turns")
    .set("Cookie", "radioso_session=valid-session")
    .send({
      message: "Audit my whole workspace",
      pageContext: { view: "history", agentId: null, conversationId: null, selection: null, entities: [] },
    });

  it("spends the operator's own budget, so one operator's loop cannot exhaust a colleague's", async () => {
    const enforce = vi.fn(async () => admittedAbuseControlDecision());
    const app = buildApp({ enforce });

    await postTurn(app);

    expect(enforce).toHaveBeenCalledWith(expect.objectContaining({
      scope: "api.copilot_turn",
      subjectKey: `account:${ACCOUNT_ID}:workspace:${WORKSPACE_ID}:operator:${USER_ID}`,
    }));
  });

  it("refuses the turn once the budget is gone", async () => {
    const enforce = vi.fn(async () => {
      throw Object.assign(new Error("Rate limit exceeded"), { statusCode: 429, code: "rate_limit_exceeded" });
    });
    const record = vi.fn(async () => {});
    const app = buildApp({ enforce, record });

    const response = await postTurn(app);

    expect(response.status).toBe(429);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "security.rate_limit_enforced",
      metadata: expect.objectContaining({ scope: "api.copilot_turn", operatorUserId: USER_ID }),
    }));
  });
});

describe("the onboarding thread's routes", () => {
  const appWith = (operatorCopilotService: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.cookies = Object.fromEntries((req.header("cookie") ?? "").split(";").map((part) => part.trim().split("=")).filter((part): part is [string, string] => part.length === 2));
      next();
    });
    app.use("/api/v1/copilot", createCopilotRoutes({
      env: { SESSION_COOKIE_NAME: "radioso_session" },
      authService: { async authenticateSession() { return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" }; } },
      workspaceSessionService: { async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; } },
      accountAccessService: { async requireActiveMembership() {}, async requirePermission() {}, hasPermission: vi.fn(async () => true) },
      chatReadiness: { isChatConfigured: async () => true },
      operatorCopilotService,
      copilotToolCatalog: [], copilotProposalTargetTypes: firstPartyCopilotProposalTargetTypes,
      abuseControlService: { enforce: vi.fn(async () => admittedAbuseControlDecision()) },
      auditService: { record: vi.fn(async () => {}) },
    } as never));
    app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const appError = error as { statusCode?: number; code?: string };
      res.status(appError.statusCode ?? 500).json({ error: { code: appError.code ?? "internal_error" } });
    });
    return app;
  };
  const pageContext = { view: "copilot", agentId: null, conversationId: null, selection: null, entities: [] };

  it("answers the head of the operator's own conversation, and 404 for any other", async () => {
    const head = vi.fn(async (_workspaceId: string, _userId: string, conversationId: string) =>
      conversationId === CONVERSATION_ID ? { latestMessageId: "55555555-5555-4555-8555-555555555555", status: "idle" } : null);
    const app = appWith({ head });

    const own = await request(app).get(`/api/v1/copilot/conversations/${CONVERSATION_ID}/head`).set("Cookie", "radioso_session=valid-session");
    const other = await request(app).get("/api/v1/copilot/conversations/66666666-6666-4666-8666-666666666666/head").set("Cookie", "radioso_session=valid-session");

    expect(own.status).toBe(200);
    expect(own.body).toEqual({ latestMessageId: "55555555-5555-4555-8555-555555555555", status: "idle" });
    expect(head).toHaveBeenCalledWith(WORKSPACE_ID, USER_ID, CONVERSATION_ID);
    expect(other.status).toBe(404);
  });

  it("hands a card answer to the turn", async () => {
    const runTurn = vi.fn(async function* () { yield { event: "done", data: {} }; });
    const cardAnswer = { cardId: "77777777-7777-4777-8777-777777777777", answer: { chip: 1 } };

    const response = await request(appWith({ runTurn })).post("/api/v1/copilot/turns").set("Cookie", "radioso_session=valid-session")
      .send({ conversationId: CONVERSATION_ID, message: "Parking", pageContext, cardAnswer });

    expect(response.status).toBe(200);
    expect(runTurn).toHaveBeenCalledWith(expect.objectContaining({ conversationId: CONVERSATION_ID, message: "Parking", cardAnswer }));
  });

  it("refuses a card answer outside a conversation", async () => {
    const runTurn = vi.fn();
    const response = await request(appWith({ runTurn })).post("/api/v1/copilot/turns").set("Cookie", "radioso_session=valid-session")
      .send({ conversationId: null, message: "Parking", pageContext, cardAnswer: { cardId: "77777777-7777-4777-8777-777777777777", answer: { chip: 1 } } });

    expect(response.status).toBe(400);
    expect(runTurn).not.toHaveBeenCalled();
  });
});
