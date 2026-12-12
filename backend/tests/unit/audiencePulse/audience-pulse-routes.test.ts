import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import {
  createAudiencePulseRoutes,
  type AudiencePulseRouteDependencies,
} from "../../../src/modules/audiencePulse/routes.js";
import type { AudiencePulseEvidenceAnchor, AudiencePulsePort } from "../../../src/modules/audiencePulse/contracts.js";
import type {
  AudiencePulseReadResult,
  AudiencePulseRefreshResult,
  AudiencePulseRoutineStoppedRunsResult,
  AudiencePulseTopicDraftLink,
  AudiencePulseTopicQuestionsResult,
  AudiencePulseTopicStateWrite,
} from "../../../src/modules/audiencePulse/contracts.js";

const ACCOUNT_ID = "22222222-2222-2222-8222-222222222222";
const USER_ID = "33333333-3333-3333-8333-333333333333";
const WORKSPACE_ID = "11111111-1111-1111-8111-111111111111";
const TOPIC_ID = "66666666-6666-4666-8666-666666666666";
const DOCUMENT_ID = "77777777-7777-4777-8777-777777777777";

type TopicAction = { accountId: string; userId: string; workspaceId: string; topicId: string; documentId?: string };
type TopicQuestionsRead = Parameters<AudiencePulsePort["listTopicQuestions"]>[0];
type StoppedRunsRead = Parameters<AudiencePulsePort["listRoutineStoppedRuns"]>[0];

class CapturingService implements AudiencePulsePort {
  reads = 0;
  refreshes = 0;
  refreshStatuses = 0;
  refreshSignalAborted: boolean | undefined;
  anchors: Array<{ accountId: string; userId: string; workspaceId: string; conversationId: string; messageId: string }> = [];
  topicActions: Array<{ action: "dismiss" | "restore" | "draft"; input: TopicAction }> = [];
  topicWrite: AudiencePulseTopicStateWrite = "changed";
  draftLink: AudiencePulseTopicDraftLink = "changed";
  questionReads: TopicQuestionsRead[] = [];
  topicQuestions: AudiencePulseTopicQuestionsResult = {
    kind: "completed",
    page: {
      questions: [{
        conversationId: "44444444-4444-4444-8444-444444444444",
        messageId: "55555555-5555-4555-8555-555555555555",
        question: "Which plan includes exports?",
        questionPhotoCount: 0,
        askedAt: "2026-07-15T10:00:00.000Z",
        answerStatus: "answered",
        contentGapEligible: false,
      }],
      total: 1,
      nextOffset: null,
    },
  };

  async listTopicQuestions(input: TopicQuestionsRead): Promise<AudiencePulseTopicQuestionsResult> {
    this.questionReads.push(input);
    return this.topicQuestions;
  }

  stoppedRunReads: StoppedRunsRead[] = [];
  stoppedRuns: AudiencePulseRoutineStoppedRunsResult = {
    kind: "completed",
    page: {
      runs: [{
        conversationId: "44444444-4444-4444-8444-444444444444",
        stepId: "ask_email",
        outcome: "dropped",
        endedAt: "2026-07-15T10:00:00.000Z",
      }],
      total: 1,
      nextOffset: null,
    },
  };

  async listRoutineStoppedRuns(input: StoppedRunsRead): Promise<AudiencePulseRoutineStoppedRunsResult> {
    this.stoppedRunReads.push(input);
    return this.stoppedRuns;
  }

  async dismissTopic(input: TopicAction): Promise<AudiencePulseTopicStateWrite> {
    this.topicActions.push({ action: "dismiss", input });
    return this.topicWrite;
  }

  async restoreTopic(input: TopicAction): Promise<AudiencePulseTopicStateWrite> {
    this.topicActions.push({ action: "restore", input });
    return this.topicWrite;
  }

  async linkTopicDraft(input: TopicAction & { documentId: string }): Promise<AudiencePulseTopicDraftLink> {
    this.topicActions.push({ action: "draft", input });
    return this.draftLink;
  }

  async read(): Promise<AudiencePulseReadResult> {
    this.reads += 1;
    return { kind: "not_generated" } as const;
  }

  async refresh(input: Parameters<AudiencePulsePort["refresh"]>[0]): Promise<AudiencePulseRefreshResult> {
    this.refreshes += 1;
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.refreshSignalAborted = input.signal?.aborted ?? false;
    return {
      kind: "no_traffic",
      period: { start: "2026-07-01T00:00:00.000Z", end: "2026-07-31T00:00:00.000Z" },
      weeklyVolume: [],
    };
  }

  async refreshStatus(): Promise<{ pending: boolean }> {
    this.refreshStatuses += 1;
    return { pending: false };
  }

  async readEvidenceAnchor(input: {
    accountId: string;
    userId: string;
    workspaceId: string;
    conversationId: string;
    messageId: string;
  }): Promise<AudiencePulseEvidenceAnchor | null> {
    this.anchors.push(input);
    return {
      conversationId: input.conversationId,
      source: {
        messageId: input.messageId,
        role: "user" as const,
        source: "customer" as const,
        content: "Which plan includes exports?",
        photoCount: 0,
        createdAt: "2026-07-15T10:00:00.000Z",
      },
      nextAssistant: null,
    };
  }
}

const createDependencies = (calls: { bearer: number; permission: number; rate: number; permissions: string[] }): AudiencePulseRouteDependencies => ({
  env: {
    SESSION_COOKIE_NAME: "radioso_session",
  },
  authService: {
    async authenticateSession(token: string) {
      if (token !== "valid-session") throw Object.assign(new Error("Unauthorized"), { statusCode: 401, code: "unauthorized" });
      return { accountId: ACCOUNT_ID, userId: USER_ID, sessionId: "session-id" };
    },
    async authenticateApiToken() {
      calls.bearer += 1;
      return {
        accountId: ACCOUNT_ID,
        workspaceId: WORKSPACE_ID,
        principal: { type: "workspace_api_token", role: "admin", tokenId: "token-id", workspaceId: WORKSPACE_ID },
      };
    },
  },
  accountAccessService: {
    async requireActiveMembership() {},
    async requirePermission(input: { permission: string }) {
      calls.permission += 1;
      calls.permissions.push(input.permission);
    },
  },
  workspaceSessionService: {
    async resolve() { return { accountId: ACCOUNT_ID, workspaceId: WORKSPACE_ID }; },
  },
  abuseControlService: {
    async enforce() { calls.rate += 1; },
  },
  auditService: { async record() {} },
}) as unknown as AudiencePulseRouteDependencies;

const createApp = (service: CapturingService, calls: { bearer: number; permission: number; rate: number; permissions: string[] }) => {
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
  app.use("/api/v1/quality/audience-pulse", createAudiencePulseRoutes(createDependencies(calls), service));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const appError = error as { statusCode?: number; code?: string; message?: string };
    res.status(appError.statusCode ?? 500).json({ error: { code: appError.code ?? "internal_error" } });
  });
  return app;
};

describe("Audience Pulse routes", () => {
  it("rejects a bearer request before token auth, permission, rate limiting, or service execution", async () => {
    const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
    const service = new CapturingService();
    const response = await request(createApp(service, calls))
      .post("/api/v1/quality/audience-pulse")
      .set("Authorization", "Bearer api-token");

    expect(response.status).toBe(401);
    expect(calls).toEqual({ bearer: 0, permission: 0, rate: 0, permissions: [] });
    expect(service.refreshes).toBe(0);
  });

  it("rejects case-insensitive bearer schemes even when a session cookie is present", async () => {
    const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
    const service = new CapturingService();
    const response = await request(createApp(service, calls))
      .get("/api/v1/quality/audience-pulse")
      .set("Authorization", "bearer api-token")
      .set("Cookie", "radioso_session=valid-session");

    expect(response.status).toBe(401);
    expect(calls).toEqual({ bearer: 0, permission: 0, rate: 0, permissions: [] });
    expect(service.reads).toBe(0);
  });

  it("uses a browser session for saved reads and does not invoke the refresh rate limit", async () => {
    const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
    const service = new CapturingService();
    const response = await request(createApp(service, calls))
      .get("/api/v1/quality/audience-pulse")
      .set("Cookie", "radioso_session=valid-session")
      .set("X-Workspace-Id", WORKSPACE_ID);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ kind: "not_generated" });
    expect(calls).toEqual({ bearer: 0, permission: 1, rate: 0, permissions: ["workspace.quality.read"] });
    expect(service.reads).toBe(1);
  });

  it("delegates a session-authorized refresh without charging an HTTP rate-limit budget", async () => {
    const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
    const service = new CapturingService();
    const response = await request(createApp(service, calls))
      .post("/api/v1/quality/audience-pulse")
      .set("Cookie", "radioso_session=valid-session")
      .set("X-Workspace-Id", WORKSPACE_ID);

    expect(response.status).toBe(200);
    expect(calls).toEqual({ bearer: 0, permission: 1, rate: 0, permissions: ["workspace.quality.read"] });
    expect(service.refreshes).toBe(1);
    expect(service.refreshSignalAborted).toBe(false);
  });

  it("does not charge a refresh budget when the service reports an in-progress refresh", async () => {
    const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
    const service = new CapturingService();
    service.refresh = async () => {
      service.refreshes += 1;
      return { kind: "busy" };
    };

    const response = await request(createApp(service, calls))
      .post("/api/v1/quality/audience-pulse")
      .set("Cookie", "radioso_session=valid-session")
      .set("X-Workspace-Id", WORKSPACE_ID);

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: {
        code: "AUDIENCE_PULSE_REFRESH_IN_PROGRESS",
        message: "Audience Pulse refresh is already in progress",
      },
    });
    expect(calls).toEqual({ bearer: 0, permission: 1, rate: 0, permissions: ["workspace.quality.read"] });
    expect(service.refreshes).toBe(1);
  });

  it("returns 500 when refresh accounting fails instead of reporting an unavailable result", async () => {
    const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
    const service = new CapturingService();
    service.refresh = async () => {
      service.refreshes += 1;
      throw new Error("usage release failed");
    };

    const response = await request(createApp(service, calls))
      .post("/api/v1/quality/audience-pulse")
      .set("Cookie", "radioso_session=valid-session")
      .set("X-Workspace-Id", WORKSPACE_ID);

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: { code: "internal_error" } });
    expect(calls).toEqual({ bearer: 0, permission: 1, rate: 0, permissions: ["workspace.quality.read"] });
    expect(service.refreshes).toBe(1);
  });

  it("returns durable preparation status through the dashboard quality permission", async () => {
    const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
    const service = new CapturingService();

    const response = await request(createApp(service, calls))
      .get("/api/v1/quality/audience-pulse/refresh-status")
      .set("Cookie", "radioso_session=valid-session")
      .set("X-Workspace-Id", WORKSPACE_ID);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ pending: false });
    expect(calls).toEqual({ bearer: 0, permission: 1, rate: 0, permissions: ["workspace.quality.read"] });
    expect(service.refreshStatuses).toBe(1);
  });

  it("uses a dashboard session and history permission for a body-only bounded evidence anchor", async () => {
    const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
    const service = new CapturingService();
    const conversationId = "44444444-4444-4444-8444-444444444444";
    const messageId = "55555555-5555-4555-8555-555555555555";

    const response = await request(createApp(service, calls))
      .post("/api/v1/quality/audience-pulse/evidence-anchor")
      .set("Cookie", "radioso_session=valid-session")
      .set("X-Workspace-Id", WORKSPACE_ID)
      .send({ conversationId, messageId });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      conversationId,
      source: { messageId, content: "Which plan includes exports?" },
      nextAssistant: null,
    });
    expect(calls).toEqual({ bearer: 0, permission: 1, rate: 0, permissions: ["workspace.history.read"] });
    expect(service.anchors).toEqual([{
      accountId: ACCOUNT_ID,
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      conversationId,
      messageId,
    }]);
  });

  it("rejects bearer access to the evidence anchor before history authorization or service work", async () => {
    const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
    const service = new CapturingService();

    const response = await request(createApp(service, calls))
      .post("/api/v1/quality/audience-pulse/evidence-anchor")
      .set("Authorization", "Bearer api-token")
      .send({
        conversationId: "44444444-4444-4444-8444-444444444444",
        messageId: "55555555-5555-4555-8555-555555555555",
      });

    expect(response.status).toBe(401);
    expect(calls).toEqual({ bearer: 0, permission: 0, rate: 0, permissions: [] });
    expect(service.anchors).toEqual([]);
  });

  it("returns 404 when the exact source is not in the selected workspace conversation", async () => {
    const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
    const service = new CapturingService();
    service.readEvidenceAnchor = async () => null;

    const response = await request(createApp(service, calls))
      .post("/api/v1/quality/audience-pulse/evidence-anchor")
      .set("Cookie", "radioso_session=valid-session")
      .set("X-Workspace-Id", WORKSPACE_ID)
      .send({
        conversationId: "44444444-4444-4444-8444-444444444444",
        messageId: "55555555-5555-4555-8555-555555555555",
      });

    expect(response.status).toBe(404);
    expect(calls).toEqual({ bearer: 0, permission: 1, rate: 0, permissions: ["workspace.history.read"] });
  });

  describe("operator state on topics", () => {
    const session = (test: request.Test) => test
      .set("Cookie", "radioso_session=valid-session")
      .set("X-Workspace-Id", WORKSPACE_ID);

    it.each([
      ["put", "dismiss"],
      ["delete", "restore"],
    ] as const)("answers %s on a topic's dismissal with 204 under the quality manage permission", async (method, action) => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();

      const response = await session(request(createApp(service, calls))[method](`/api/v1/quality/audience-pulse/topics/${TOPIC_ID}/dismissal`));

      expect(response.status).toBe(204);
      expect(response.body).toEqual({});
      expect(calls.permissions).toEqual(["workspace.quality.manage"]);
      expect(service.topicActions).toEqual([{
        action,
        input: { accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID, topicId: TOPIC_ID },
      }]);
    });

    it("answers a repeated dismissal with 204 too", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();
      service.topicWrite = "unchanged";

      const response = await session(request(createApp(service, calls)).put(`/api/v1/quality/audience-pulse/topics/${TOPIC_ID}/dismissal`));

      expect(response.status).toBe(204);
    });

    it("answers a malformed topic id with 400 before any service work", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();

      const dismiss = await session(request(createApp(service, calls)).put("/api/v1/quality/audience-pulse/topics/not-a-uuid/dismissal"));
      const draft = await session(request(createApp(service, calls)).post("/api/v1/quality/audience-pulse/topics/not-a-uuid/drafts"))
        .send({ documentId: DOCUMENT_ID });

      expect(dismiss.status).toBe(400);
      expect(draft.status).toBe(400);
      expect(service.topicActions).toEqual([]);
    });

    it("answers a topic outside the workspace with 404", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();
      service.topicWrite = "topic_not_found";
      service.draftLink = "topic_not_found";

      const restore = await session(request(createApp(service, calls)).delete(`/api/v1/quality/audience-pulse/topics/${TOPIC_ID}/dismissal`));
      const draft = await session(request(createApp(service, calls)).post(`/api/v1/quality/audience-pulse/topics/${TOPIC_ID}/drafts`))
        .send({ documentId: DOCUMENT_ID });

      expect(restore.status).toBe(404);
      expect(draft.status).toBe(404);
    });

    it("links a draft document with 204 under both the quality and the documents manage permissions", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();

      const response = await session(request(createApp(service, calls)).post(`/api/v1/quality/audience-pulse/topics/${TOPIC_ID}/drafts`))
        .send({ documentId: DOCUMENT_ID });

      expect(response.status).toBe(204);
      expect(calls.permissions).toEqual(["workspace.quality.manage", "workspace.documents.manage"]);
      expect(service.topicActions).toEqual([{
        action: "draft",
        input: { accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID, topicId: TOPIC_ID, documentId: DOCUMENT_ID },
      }]);
    });

    it("answers a malformed draft body with 400 and a document outside the workspace with 404", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();
      const app = createApp(service, calls);

      const missing = await session(request(app).post(`/api/v1/quality/audience-pulse/topics/${TOPIC_ID}/drafts`)).send({});
      const extra = await session(request(app).post(`/api/v1/quality/audience-pulse/topics/${TOPIC_ID}/drafts`))
        .send({ documentId: DOCUMENT_ID, title: "Opening hours" });
      expect(missing.status).toBe(400);
      expect(extra.status).toBe(400);
      expect(service.topicActions).toEqual([]);

      service.draftLink = "document_not_found";
      const foreign = await session(request(app).post(`/api/v1/quality/audience-pulse/topics/${TOPIC_ID}/drafts`))
        .send({ documentId: DOCUMENT_ID });
      expect(foreign.status).toBe(404);
    });

    it("rejects bearer access before authorization or service work", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();

      const response = await request(createApp(service, calls))
        .put(`/api/v1/quality/audience-pulse/topics/${TOPIC_ID}/dismissal`)
        .set("Authorization", "Bearer api-token");

      expect(response.status).toBe(401);
      expect(calls).toEqual({ bearer: 0, permission: 0, rate: 0, permissions: [] });
      expect(service.topicActions).toEqual([]);
    });
  });

  describe("a topic's questions", () => {
    const REPORT_GENERATED_AT = "2026-07-31T00:00:05.000Z";
    const questionsPath = (topicId: string, query = `?reportGeneratedAt=${REPORT_GENERATED_AT}`) =>
      `/api/v1/quality/audience-pulse/topics/${topicId}/questions${query}`;
    const read = (service: CapturingService, calls: { bearer: number; permission: number; rate: number; permissions: string[] }, path: string) =>
      request(createApp(service, calls))
        .get(path)
        .set("Cookie", "radioso_session=valid-session")
        .set("X-Workspace-Id", WORKSPACE_ID);

    it("reads the first page under the report and history read permissions", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();

      const response = await read(service, calls, questionsPath(TOPIC_ID));

      expect(response.status).toBe(200);
      expect(response.body).toEqual(service.topicQuestions.kind === "completed" ? service.topicQuestions.page : null);
      expect(calls.permissions).toEqual(["workspace.quality.read", "workspace.history.read"]);
      expect(service.questionReads).toEqual([{
        accountId: ACCOUNT_ID,
        userId: USER_ID,
        workspaceId: WORKSPACE_ID,
        topicId: TOPIC_ID,
        reportGeneratedAt: REPORT_GENERATED_AT,
        offset: 0,
        limit: 25,
      }]);
    });

    it("passes the requested page through", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();

      const response = await read(service, calls, questionsPath(TOPIC_ID, `?reportGeneratedAt=${REPORT_GENERATED_AT}&offset=50&limit=50`));

      expect(response.status).toBe(200);
      expect(service.questionReads).toEqual([expect.objectContaining({ offset: 50, limit: 50 })]);
    });

    it.each([
      ["a limit above the cap", `?reportGeneratedAt=${REPORT_GENERATED_AT}&limit=51`],
      ["a zero limit", `?reportGeneratedAt=${REPORT_GENERATED_AT}&limit=0`],
      ["a negative offset", `?reportGeneratedAt=${REPORT_GENERATED_AT}&offset=-1`],
      ["a fractional offset", `?reportGeneratedAt=${REPORT_GENERATED_AT}&offset=1.5`],
      ["an unknown parameter", `?reportGeneratedAt=${REPORT_GENERATED_AT}&cursor=abc`],
      ["no report to read from", "?offset=0"],
      ["a report named by something other than its time", "?reportGeneratedAt=revision-1"],
    ])("answers %s with 400 before any service work", async (_label, query) => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();

      const response = await read(service, calls, questionsPath(TOPIC_ID, query));

      expect(response.status).toBe(400);
      expect(service.questionReads).toEqual([]);
    });

    it("hands a topic id from a report saved before census ids to the service, which knows that report", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();
      service.topicQuestions = { kind: "report_predates_question_lists" };

      const response = await read(service, calls, questionsPath("theme-1"));

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("AUDIENCE_PULSE_REPORT_PREDATES_QUESTION_LISTS");
      expect(service.questionReads).toEqual([expect.objectContaining({ topicId: "theme-1" })]);
    });

    it("answers a page rendered from a report saved over since with its own 409", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();
      service.topicQuestions = { kind: "report_changed" };

      const response = await read(service, calls, questionsPath(TOPIC_ID));

      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("AUDIENCE_PULSE_REPORT_CHANGED");
    });

    it("answers a topic the saved report does not show with 404", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();
      service.topicQuestions = { kind: "topic_not_in_report" };

      const response = await read(service, calls, questionsPath(TOPIC_ID));

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("AUDIENCE_PULSE_TOPIC_NOT_IN_REPORT");
    });

    it("rejects bearer access before authorization or service work", async () => {
      const calls = { bearer: 0, permission: 0, rate: 0, permissions: [] as string[] };
      const service = new CapturingService();

      const response = await request(createApp(service, calls))
        .get(questionsPath(TOPIC_ID))
        .set("Authorization", "Bearer api-token");

      expect(response.status).toBe(401);
      expect(calls).toEqual({ bearer: 0, permission: 0, rate: 0, permissions: [] });
      expect(service.questionReads).toEqual([]);
    });
  });

  describe("a routine's stopped runs", () => {
    const REPORT_GENERATED_AT = "2026-07-31T00:00:05.000Z";
    const stoppedRunsPath = (routineId: string, query = `?reportGeneratedAt=${REPORT_GENERATED_AT}`) =>
      `/api/v1/quality/audience-pulse/routines/${routineId}/stopped-runs${query}`;
    const read = (service: CapturingService, calls: { bearer: number; permission: number; rate: number; permissions: string[] }, path: string) =>
      request(createApp(service, calls))
        .get(path)
        .set("Cookie", "radioso_session=valid-session")
        .set("X-Workspace-Id", WORKSPACE_ID);
    const newCalls = () => ({ bearer: 0, permission: 0, rate: 0, permissions: [] as string[] });

    it("reads the first page under the report and history read permissions", async () => {
      const calls = newCalls();
      const service = new CapturingService();

      const response = await read(service, calls, stoppedRunsPath("booking"));

      expect(response.status).toBe(200);
      expect(response.body).toEqual(service.stoppedRuns.kind === "completed" ? service.stoppedRuns.page : null);
      expect(calls.permissions).toEqual(["workspace.quality.read", "workspace.history.read"]);
      expect(service.stoppedRunReads).toEqual([{
        accountId: ACCOUNT_ID,
        userId: USER_ID,
        workspaceId: WORKSPACE_ID,
        routineId: "booking",
        reportGeneratedAt: REPORT_GENERATED_AT,
        offset: 0,
        limit: 25,
      }]);
    });

    it("passes a step and the requested page through", async () => {
      const service = new CapturingService();

      const response = await read(service, newCalls(), stoppedRunsPath("booking", `?reportGeneratedAt=${REPORT_GENERATED_AT}&stepId=ask_email&offset=25&limit=50`));

      expect(response.status).toBe(200);
      expect(service.stoppedRunReads).toEqual([expect.objectContaining({ stepId: "ask_email", offset: 25, limit: 50 })]);
    });

    it.each([
      ["a limit above the cap", `?reportGeneratedAt=${REPORT_GENERATED_AT}&limit=51`],
      ["a negative offset", `?reportGeneratedAt=${REPORT_GENERATED_AT}&offset=-1`],
      ["an empty step", `?reportGeneratedAt=${REPORT_GENERATED_AT}&stepId=`],
      ["an unknown parameter", `?reportGeneratedAt=${REPORT_GENERATED_AT}&cursor=abc`],
      ["no report to read from", "?offset=0"],
    ])("answers %s with 400 before any service work", async (_label, query) => {
      const service = new CapturingService();

      const response = await read(service, newCalls(), stoppedRunsPath("booking", query));

      expect(response.status).toBe(400);
      expect(service.stoppedRunReads).toEqual([]);
    });

    it("answers a page rendered from a report saved over since with 409, and a routine the report does not list with 404", async () => {
      const service = new CapturingService();
      service.stoppedRuns = { kind: "report_changed" };
      const changed = await read(service, newCalls(), stoppedRunsPath("booking"));
      service.stoppedRuns = { kind: "routine_not_in_report" };
      const unlisted = await read(service, newCalls(), stoppedRunsPath("booking"));

      expect(changed.status).toBe(409);
      expect(changed.body.error.code).toBe("AUDIENCE_PULSE_REPORT_CHANGED");
      expect(unlisted.status).toBe(404);
      expect(unlisted.body.error.code).toBe("AUDIENCE_PULSE_ROUTINE_NOT_IN_REPORT");
    });

    it("rejects bearer access before authorization or service work", async () => {
      const calls = newCalls();
      const service = new CapturingService();

      const response = await request(createApp(service, calls))
        .get(stoppedRunsPath("booking"))
        .set("Authorization", "Bearer api-token");

      expect(response.status).toBe(401);
      expect(calls).toEqual({ bearer: 0, permission: 0, rate: 0, permissions: [] });
      expect(service.stoppedRunReads).toEqual([]);
    });
  });
});
