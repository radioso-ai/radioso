import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { conflict, notFound } from "../../src/shared/domain/errors.js";
import type { TestExecutionService } from "../../src/modules/test-execution/testExecution.js";
import { adminSessionHeaders, createTestApp, issueTestSession } from "../support/testApp.js";

const agentId = "10000000-0000-4000-8000-000000000001";
const executionId = "20000000-0000-4000-8000-000000000001";
const turnId = "30000000-0000-4000-8000-000000000001";
const attemptId = "40000000-0000-4000-8000-000000000001";

describe("test execution HTTP streaming", () => {
  it("reads private test history through the existing operator permission boundary", async () => {
    const revision = { id: "50000000-0000-4000-8000-000000000001", label: "v2", versionNumber: 2, kind: "published" as const, createdAt: "2026-09-08T10:00:00.000Z", publishedAt: "2026-09-08T10:00:00.000Z" };
    const execution = { id: executionId, generation: 1, mode: "single" as const, state: "partial" as const, createdAt: new Date("2026-09-08T10:01:00.000Z"), skillEffects: "suppressed" as const, seededTurnCount: 2, testValues: [{ name: "tier", value: "gold" }], sides: [{ id: "50000000-0000-4000-8000-000000000002", revision: { id: revision.id, publishedVersion: 2, publishedAt: new Date(revision.publishedAt), createdAt: new Date(revision.createdAt), snapshot: { customInstruction: null, directives: [], routines: [], contextVariableEnablements: [] }, sourceDraftGeneration: 1, sourceBasePublishedRevisionId: null }, conversationId: "50000000-0000-4000-8000-000000000003", state: "ready" as const, retryable: false, history: [{ turnId, attemptId, role: "user" as const, content: "hello", createdAt: new Date("2026-09-08T10:01:01.000Z") }], continuation: null }] };
    const summarizedFirstMessage = "Where is my order?";
    const start = vi.fn(async (input: Record<string, unknown>) => ({ ...execution, skillEffects: (input.skillEffects as string | undefined) ?? "suppressed" }));
    const testExecutionService = { summaries: async () => ({ executions: [{ ...execution, turnCount: 3, firstMessage: summarizedFirstMessage, firstMessageClipped: false }], nextCursor: null, hasMore: false }), detail: async () => ({ execution, attempts: [{ executionId, sideId: execution.sides[0].id, turnId, attemptId, fence: 1, state: "failed" as const, failureCode: "provider_timeout", leaseExpiresAt: new Date("2026-09-08T10:02:00.000Z"), createdAt: new Date("2026-09-08T10:01:01.000Z"), updatedAt: new Date("2026-09-08T10:01:02.000Z") }] }), retainSide: async () => execution, start } as unknown as TestExecutionService;
    const { app } = createTestApp({ testExecutionService });
    const session = await issueTestSession(app);

    await request(app).get(`/api/v1/agents/${agentId}/test-executions`).expect(401);
    const list = await request(app).get(`/api/v1/agents/${agentId}/test-executions`).set(adminSessionHeaders(session)).expect(200);
    expect(list.body).toMatchObject({ executions: [expect.objectContaining({ id: executionId, skillEffects: "suppressed", turnCount: 3, firstMessage: "Where is my order?", firstMessageClipped: false, sides: [expect.objectContaining({ revision, state: "ready" })] })] });
    const detail = await request(app).get(`/api/v1/agents/${agentId}/test-executions/${executionId}`).set(adminSessionHeaders(session)).expect(200);
    expect(detail.body).toMatchObject({ execution: expect.objectContaining({ skillEffects: "suppressed", seededTurnCount: 2, testValues: [{ name: "tier", value: "gold" }], sides: [expect.objectContaining({ state: "ready" })], attempts: [expect.objectContaining({ attemptId, failureCode: "provider_timeout" })] }) });
    const retained = await request(app).post(`/api/v1/agents/${agentId}/test-executions/${executionId}/sides/${execution.sides[0].id}/retain`).set(adminSessionHeaders(session)).expect(201);
    expect(retained.body).toMatchObject({ id: executionId, skillEffects: "suppressed", sides: [expect.objectContaining({ conversationId: execution.sides[0].conversationId })] });

    const started = await request(app)
      .post(`/api/v1/agents/${agentId}/test-executions`)
      .set(adminSessionHeaders(session))
      .send({ mode: "single", revisionIds: ["60000000-0000-4000-8000-000000000001"], testValues: [], idempotencyKey: "idem-1", skillEffects: "allowed" });
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({ id: executionId, skillEffects: "allowed" });
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ skillEffects: "allowed" }));

    const seedConversationId = "70000000-0000-4000-8000-000000000001";
    const seeded = await request(app)
      .post(`/api/v1/agents/${agentId}/test-executions`)
      .set(adminSessionHeaders(session))
      .send({ mode: "single", revisionIds: ["60000000-0000-4000-8000-000000000001"], testValues: [], idempotencyKey: "idem-2", seedConversationId });
    expect(seeded.status).toBe(201);
    expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ seedConversationId }));

    const seededCompare = await request(app)
      .post(`/api/v1/agents/${agentId}/test-executions`)
      .set(adminSessionHeaders(session))
      .send({ mode: "compare", revisionIds: ["60000000-0000-4000-8000-000000000001", "60000000-0000-4000-8000-000000000002"], testValues: [], idempotencyKey: "idem-3", seedConversationId });
    expect(seededCompare.status).toBe(400);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("sends the SSE and reverse-proxy buffering headers after its pre-header check", async () => {
    let observedSignal: AbortSignal | undefined;
    const testExecutionService = {
      async *streamMessage(input: { signal?: AbortSignal }) {
        observedSignal = input.signal;
        yield { type: "side_started", executionId, generation: 1, turnId, attemptId, sideId: "50000000-0000-4000-8000-000000000001" };
      },
    } as unknown as TestExecutionService;
    const { app } = createTestApp({ testExecutionService });
    const session = await issueTestSession(app);

    const response = await request(app)
      .post(`/api/v1/agents/${agentId}/test-executions/${executionId}/messages`)
      .set(adminSessionHeaders(session))
      .send({ message: "hello", executionGeneration: 1, turnId, attemptId });

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^text\/event-stream/);
    expect(response.headers["cache-control"]).toBe("no-cache, no-transform");
    expect(response.headers["x-accel-buffering"]).toBe("no");
    expect(observedSignal).toBeInstanceOf(AbortSignal);
  });

  it("hands the browser's time zone from a message and a retry request to the service", async () => {
    const sideId = "50000000-0000-4000-8000-000000000001";
    const streamMessage = vi.fn(async function* (_input: Record<string, unknown>) { yield* []; });
    const streamRetry = vi.fn(async function* (_input: Record<string, unknown>) { yield* []; });
    const testExecutionService = { streamMessage, streamRetry } as unknown as TestExecutionService;
    const { app } = createTestApp({ testExecutionService });
    const session = await issueTestSession(app);

    await request(app)
      .post(`/api/v1/agents/${agentId}/test-executions/${executionId}/messages`)
      .set(adminSessionHeaders(session))
      .send({ message: "What's on tomorrow?", executionGeneration: 1, turnId, attemptId, userTimeZone: "America/Los_Angeles" })
      .expect(200);
    await request(app)
      .post(`/api/v1/agents/${agentId}/test-executions/${executionId}/sides/${sideId}/retry`)
      .set(adminSessionHeaders(session))
      .send({ executionGeneration: 1, turnId, attemptId, userTimeZone: "Europe/Rome" })
      .expect(200);
    await request(app)
      .post(`/api/v1/agents/${agentId}/test-executions/${executionId}/messages`)
      .set(adminSessionHeaders(session))
      .send({ message: "hello", executionGeneration: 1, turnId, attemptId })
      .expect(200);

    expect(streamMessage.mock.calls[0]?.[0]).toMatchObject({ message: "What's on tomorrow?", userTimeZone: "America/Los_Angeles" });
    expect(streamRetry.mock.calls[0]?.[0]).toMatchObject({ sideId, userTimeZone: "Europe/Rome" });
    expect(streamMessage.mock.calls[1]?.[0].userTimeZone).toBeUndefined();
  });

  // #1763: Test Chat picks a card as live chat does, and the runner's record of a reply stays on the server.
  it("hands a card pick to the service, and keeps the runner's record of an answer, and the turn's facts, out of the history it returns", async () => {
    const selection = { messageId: "60000000-0000-4000-8000-000000000009", blockId: "b1", itemKey: "122" };
    const streamMessage = vi.fn(async function* (_input: Record<string, unknown>) { yield* []; });
    const side = { id: "50000000-0000-4000-8000-000000000002", revision: { id: "50000000-0000-4000-8000-000000000001", publishedVersion: 2, publishedAt: new Date(0), createdAt: new Date(0), snapshot: { customInstruction: null, directives: [], routines: [], contextVariableEnablements: [] }, sourceDraftGeneration: 1, sourceBasePublishedRevisionId: null }, conversationId: "50000000-0000-4000-8000-000000000003", state: "completed" as const, retryable: false, continuation: null,
      history: [{ turnId, attemptId, role: "assistant" as const, content: "Two phones.", messageId: selection.messageId, createdAt: new Date(0), messageMetadata: { blocks: [{ origin: { kind: "routine_step" } }] }, facts: { coverage: null, grounding: null, declineReason: null, routine: "none" as const, citationCount: 0 } }] };
    const execution = { id: executionId, generation: 1, mode: "single" as const, state: "completed" as const, createdAt: new Date(0), skillEffects: "suppressed" as const, seededTurnCount: 0, testValues: [], sides: [side] };
    const testExecutionService = { streamMessage, detail: async () => ({ execution, attempts: [] }), retainSide: async () => execution } as unknown as TestExecutionService;
    const { app } = createTestApp({ testExecutionService });
    const session = await issueTestSession(app);
    const send = (body: Record<string, unknown>) => request(app)
      .post(`/api/v1/agents/${agentId}/test-executions/${executionId}/messages`)
      .set(adminSessionHeaders(session))
      .send({ executionGeneration: 1, turnId, attemptId, ...body });

    await send({ message: "Phone Two", selection }).expect(200);
    expect(streamMessage.mock.calls[0]?.[0]).toMatchObject({ message: "Phone Two", selection });
    // A pick is sent with the card's words, and alone.
    await send({ selection }).expect(400);
    await send({ message: "Phone Two", selection, imageIds: ["90000000-0000-4000-8000-000000000001"] }).expect(400);
    expect(streamMessage).toHaveBeenCalledTimes(1);

    const detail = await request(app).get(`/api/v1/agents/${agentId}/test-executions/${executionId}`).set(adminSessionHeaders(session)).expect(200);
    const retained = await request(app).post(`/api/v1/agents/${agentId}/test-executions/${executionId}/sides/${side.id}/retain`).set(adminSessionHeaders(session)).expect(201);
    for (const history of [detail.body.execution.sides[0].history, retained.body.sides[0].history]) {
      expect(history).toEqual([expect.objectContaining({ messageId: selection.messageId, content: "Two phones." })]);
      expect(history[0]).not.toHaveProperty("messageMetadata");
      // A turn's typed facts are for the server's own readers, never a client's.
      expect(history[0]).not.toHaveProperty("facts");
    }
  });

  it.each([
    ["missing execution", notFound("Test execution is unavailable."), 404, "not_found"],
    ["stale generation", conflict("Test execution generation is stale."), 409, "conflict"],
  ])("returns %s as JSON before committing SSE headers", async (_name, error, status, code) => {
    const testExecutionService = {
      async *streamMessage() { throw error; },
    } as unknown as TestExecutionService;
    const { app } = createTestApp({ testExecutionService });
    const session = await issueTestSession(app);

    const response = await request(app)
      .post(`/api/v1/agents/${agentId}/test-executions/${executionId}/messages`)
      .set(adminSessionHeaders(session))
      .send({ message: "hello", executionGeneration: 1, turnId, attemptId });

    expect(response.status).toBe(status);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(response.headers["x-accel-buffering"]).toBeUndefined();
    expect(response.body).toMatchObject({ error: { code } });
  });
});
