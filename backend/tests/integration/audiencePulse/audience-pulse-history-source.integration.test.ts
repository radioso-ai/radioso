import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  PostgresAudiencePulseHistorySource,
  buildAudiencePulseAggregateQuery,
  buildAudiencePulseEligibleQuestionContentQuery,
  buildAudiencePulseEvidenceAnchorNextAssistantQuery,
  buildAudiencePulseEvidenceAnchorTargetQuery,
  buildAudiencePulseQuestionAnswerQuery,
} from "../../../src/modules/chat/audiencePulseHistorySource.js";
import { AnswerCoverageRepository } from "../../../src/db/repositories/answerCoverageRepository.js";
import { summarizeAudiencePulsePeriod } from "../../../src/modules/audiencePulse/domain/periodTotals.js";
import { Database } from "../../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "../support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

interface MessageFixture {
  id?: string;
  conversationId: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: string;
  source: string | null;
  skillName?: string | null;
  skillOutcome?: string | null;
  grounding?: "grounded" | "degraded" | "no_support" | null;
  metadata?: Record<string, unknown>;
}

describeIntegration("PostgresAudiencePulseHistorySource", () => {
  const database = new Database(integrationDatabaseUrl);
  const source = new PostgresAudiencePulseHistorySource(database.kysely);
  const accountId = randomUUID();
  const workspaceId = randomUUID();

  const createConversation = async (sourceChannel: string | null = null): Promise<string> => {
    const id = randomUUID();
    await database.query(
      "INSERT INTO conversations (id, workspace_id, source_channel) VALUES ($1, $2, $3)",
      [id, workspaceId, sourceChannel],
    );
    return id;
  };

  const createMessage = async (fixture: MessageFixture): Promise<string> => {
    const id = fixture.id ?? randomUUID();
    const completeGrounding = fixture.grounding !== null && fixture.grounding !== undefined;
    await database.query(
      `INSERT INTO messages (
        id, conversation_id, role, content, created_at, workspace_id, source,
        skill_name, skill_outcome, grounding_verdict,
        grounding_claim_count, grounding_sourced_claim_count,
        grounding_unsourced_claim_count, grounding_invalid_source_count, metadata_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)`,
      [
        id,
        fixture.conversationId,
        fixture.role,
        fixture.content,
        fixture.createdAt,
        workspaceId,
        fixture.source,
        fixture.skillName ?? null,
        fixture.skillOutcome ?? null,
        fixture.grounding ?? null,
        completeGrounding ? 1 : null,
        completeGrounding ? 0 : null,
        completeGrounding ? 1 : null,
        completeGrounding ? 0 : null,
        JSON.stringify(fixture.metadata ?? {}),
      ],
    );
    return id;
  };

  beforeAll(async () => {
    await database.query(
      "INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)",
      [accountId, "Audience Pulse History Test", `audience-pulse-history-${accountId}@example.com`, "hash"],
    );
    await database.query(
      "INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)",
      [workspaceId, accountId, "Audience Pulse History Workspace", `audience-pulse-history-${workspaceId}`],
    );
  });

  beforeEach(async () => {
    await database.query("DELETE FROM messages WHERE workspace_id = $1", [workspaceId]);
    await database.query("DELETE FROM conversations WHERE workspace_id = $1", [workspaceId]);
  });

  afterAll(async () => {
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("keeps aggregates metadata-only and fetches capped content for the full eligible set", () => {
    const analysisInput = {
      workspaceId,
      analysisStart: new Date("2026-07-01T00:00:00.000Z"),
      analysisEnd: new Date("2026-07-31T00:00:00.000Z"),
    };
    const aggregateSql = buildAudiencePulseAggregateQuery(database.kysely, analysisInput).compile().sql;
    const contentSql = buildAudiencePulseEligibleQuestionContentQuery(database.kysely, analysisInput).compile().sql;
    const answerSql = buildAudiencePulseQuestionAnswerQuery(database.kysely, {
      workspaceId,
      analysisEnd: analysisInput.analysisEnd,
      question: {
        id: "00000000-0000-0000-0000-000000000001",
        conversation_id: "10000000-0000-0000-0000-000000000001",
      },
    }).compile().sql;

    expect(aggregateSql).toContain("count(");
    expect(aggregateSql).not.toContain("content");
    expect(contentSql).toContain("left(m.content");
    expect(contentSql).not.toContain("limit");
    expect(answerSql).not.toContain("content");
    expect(answerSql).toContain('"m"."role" in');
    expect(answerSql).toMatch(/limit \$\d+/i);
  });

  it("counts the UTC end-user population and pairs only the first eligible AI answer before the next user turn", async () => {
    const legacyConversation = await createConversation();
    const emailConversation = await createConversation("email");
    const humanConversation = await createConversation();
    const incompleteConversation = await createConversation();
    const endCutoffConversation = await createConversation();
    const operatorConversation = await createConversation("authenticated_chat");
    const rayProbeConversation = await createConversation("operator_copilot_probe");

    const legacyQuestionId = "00000000-0000-0000-0000-000000000001";
    await createMessage({
      id: legacyQuestionId,
      conversationId: legacyConversation,
      role: "user",
      content: "Legacy customer question",
      createdAt: "2026-07-01T00:00:00.000Z",
      source: null,
    });
    await createMessage({
      id: "00000000-0000-0000-0000-000000000002",
      conversationId: legacyConversation,
      role: "assistant",
      content: "Answer not included in evidence",
      createdAt: "2026-07-01T00:00:00.000Z",
      source: "ai_agent",
      skillName: "retrieval.answer",
      skillOutcome: "no_context",
      grounding: "no_support",
    });

    const degradedQuestionId = await createMessage({
      conversationId: emailConversation,
      role: "user",
      content: "Partially grounded question",
      createdAt: "2026-07-02T10:00:00.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId: emailConversation,
      role: "assistant",
      content: "Answer not included in evidence",
      createdAt: "2026-07-02T10:00:01.000Z",
      source: "ai_agent",
      skillName: "retrieval.answer",
      skillOutcome: "grounded_degraded",
      grounding: "degraded",
    });

    const cutoffQuestionId = await createMessage({
      conversationId: emailConversation,
      role: "user",
      content: "Question superseded by a follow-up",
      createdAt: "2026-07-03T10:00:00.000Z",
      source: "customer",
    });
    const nextQuestionId = await createMessage({
      conversationId: emailConversation,
      role: "user",
      content: "Follow-up question",
      createdAt: "2026-07-03T10:00:01.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId: emailConversation,
      role: "assistant",
      content: "Answer not included in evidence",
      createdAt: "2026-07-03T10:00:02.000Z",
      source: "ai_agent",
      skillName: "retrieval.answer",
      skillOutcome: "out_of_scope",
      grounding: "no_support",
    });

    const humanQuestionId = await createMessage({
      conversationId: humanConversation,
      role: "user",
      content: "Question with a human reply",
      createdAt: "2026-07-08T10:00:00.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId: humanConversation,
      role: "assistant",
      content: "Human answer",
      createdAt: "2026-07-08T10:00:01.000Z",
      source: "human_agent",
    });
    await createMessage({
      conversationId: humanConversation,
      role: "assistant",
      content: "Later AI answer must not replace the human reply",
      createdAt: "2026-07-08T10:00:02.000Z",
      source: "ai_agent",
      skillName: "retrieval.answer",
      skillOutcome: "no_context",
      grounding: "no_support",
    });

    const incompleteQuestionId = await createMessage({
      conversationId: incompleteConversation,
      role: "user",
      content: "Question with no persisted diagnostic",
      createdAt: "2026-07-15T10:00:00.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId: incompleteConversation,
      role: "assistant",
      content: "Unclassified answer",
      createdAt: "2026-07-15T10:00:01.000Z",
      source: "ai_agent",
    });

    const endCutoffQuestionId = await createMessage({
      conversationId: endCutoffConversation,
      role: "user",
      content: "Question whose answer starts at the end bound",
      createdAt: "2026-07-30T23:59:00.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId: endCutoffConversation,
      role: "assistant",
      content: "Must be excluded by analysisEnd",
      createdAt: "2026-07-31T00:00:00.000Z",
      source: "ai_agent",
      skillName: "retrieval.answer",
      skillOutcome: "no_context",
      grounding: "no_support",
    });

    await createMessage({
      conversationId: operatorConversation,
      role: "user",
      content: "Operator dashboard test traffic",
      createdAt: "2026-07-10T10:00:00.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId: rayProbeConversation,
      role: "user",
      content: "Ray probe traffic",
      createdAt: "2026-07-11T10:00:00.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId: emailConversation,
      role: "user",
      content: "Non-customer source must be excluded",
      createdAt: "2026-07-10T10:00:00.000Z",
      source: "ai_agent",
    });
    await createMessage({
      conversationId: emailConversation,
      role: "user",
      content: "Before the half-open period",
      createdAt: "2026-06-30T23:59:59.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId: emailConversation,
      role: "user",
      content: "At the excluded period end",
      createdAt: "2026-07-31T00:00:00.000Z",
      source: "customer",
    });

    const snapshot = await source.read({
      workspaceId,
      analysisStart: new Date("2026-07-01T00:00:00.000Z"),
      analysisEnd: new Date("2026-07-31T00:00:00.000Z"),
    });
    const evidenceByMessageId = new Map(snapshot.evidence.map((item) => [item.reference.messageId, item]));

    expect(snapshot.coverage).toEqual({ populationSize: 7, sampleSize: 7, sampled: false });
    expect(snapshot.weeklyVolume).toEqual([
      { weekStart: "2026-06-29T00:00:00.000Z", visitorQuestionCount: 4, conversationCount: 2 },
      { weekStart: "2026-07-06T00:00:00.000Z", visitorQuestionCount: 1, conversationCount: 1 },
      { weekStart: "2026-07-13T00:00:00.000Z", visitorQuestionCount: 1, conversationCount: 1 },
      { weekStart: "2026-07-20T00:00:00.000Z", visitorQuestionCount: 0, conversationCount: 0 },
      { weekStart: "2026-07-27T00:00:00.000Z", visitorQuestionCount: 1, conversationCount: 1 },
    ]);
    // The evidence id doubles as the message id -- the census's own membership is
    // keyed by message id, so no separate translation table is needed.
    expect(snapshot.evidence.every((item) => item.id === item.reference.messageId)).toBe(true);
    expect(evidenceByMessageId.get(legacyQuestionId)).toMatchObject({
      grounding: "no_support",
      contentGapEligible: true,
    });
    expect(evidenceByMessageId.get(degradedQuestionId)).toMatchObject({
      grounding: "degraded",
      contentGapEligible: true,
      channel: "email",
    });
    expect(evidenceByMessageId.get(cutoffQuestionId)).toMatchObject({
      grounding: "unknown",
      contentGapEligible: false,
    });
    expect(evidenceByMessageId.get(nextQuestionId)).toMatchObject({
      grounding: "no_support",
      contentGapEligible: false,
    });
    expect(evidenceByMessageId.get(humanQuestionId)).toMatchObject({
      grounding: "unknown",
      contentGapEligible: false,
    });
    expect(evidenceByMessageId.get(incompleteQuestionId)).toMatchObject({
      grounding: "unknown",
      contentGapEligible: false,
    });
    expect(evidenceByMessageId.get(endCutoffQuestionId)).toMatchObject({
      grounding: "unknown",
      contentGapEligible: false,
    });
  });

  it("listEligibleQuestionIds returns every eligible id in the window, unbounded by any sample policy", async () => {
    const customerConversation = await createConversation();
    const operatorConversation = await createConversation("authenticated_chat");
    const rayProbeConversation = await createConversation("operator_copilot_probe");

    const eligibleIds = await Promise.all(
      Array.from({ length: 5 }, (_unused, index) => createMessage({
        conversationId: customerConversation,
        role: "user",
        content: `Eligible question ${index}`,
        createdAt: `2026-07-0${index + 1}T00:00:00.000Z`,
        source: index % 2 === 0 ? null : "customer",
      })),
    );
    await createMessage({
      conversationId: customerConversation,
      role: "assistant",
      content: "Assistant reply is not a question",
      createdAt: "2026-07-01T00:00:01.000Z",
      source: "ai_agent",
    });
    await createMessage({
      conversationId: customerConversation,
      role: "user",
      content: "Non-customer source must be excluded",
      createdAt: "2026-07-06T00:00:00.000Z",
      source: "ai_agent",
    });
    await createMessage({
      conversationId: operatorConversation,
      role: "user",
      content: "Operator test channel must be excluded",
      createdAt: "2026-07-06T00:00:00.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId: rayProbeConversation,
      role: "user",
      content: "Ray probe channel must be excluded",
      createdAt: "2026-07-07T00:00:00.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId: customerConversation,
      role: "user",
      content: "Outside the window",
      createdAt: "2026-08-01T00:00:00.000Z",
      source: "customer",
    });

    const ids = await source.listEligibleQuestionIds({
      workspaceId,
      analysisStart: new Date("2026-07-01T00:00:00.000Z"),
      analysisEnd: new Date("2026-07-31T00:00:00.000Z"),
    });

    expect(ids.sort()).toEqual([...eligibleIds].sort());
  });

  it("leaves the replies to a running routine's steps out of the questions, and keeps the message that started it (#2029)", async () => {
    const conversationId = await createConversation();
    const startedRoutine = await createMessage({
      conversationId, role: "user", content: "Can I book a trial lesson?", createdAt: "2026-07-02T10:00:00.000Z", source: "customer",
    });
    await createMessage({
      conversationId, role: "assistant", content: "Sure. What name should the booking be under?", createdAt: "2026-07-02T10:00:01.000Z", source: "ai_agent",
    });
    const stepReplies = [
      await createMessage({
        conversationId, role: "user", content: "Sam Example", createdAt: "2026-07-02T10:01:00.000Z", source: "customer",
        metadata: { routineStepReply: true },
      }),
      await createMessage({
        conversationId, role: "user", content: "sam@visitor.example", createdAt: "2026-07-02T10:02:00.000Z", source: "customer",
        metadata: { channel: "web", routineStepReply: true },
      }),
    ];
    const window = {
      workspaceId,
      analysisStart: new Date("2026-07-01T00:00:00.000Z"),
      analysisEnd: new Date("2026-07-31T00:00:00.000Z"),
    };

    expect(await source.listEligibleQuestionIds(window)).toEqual([startedRoutine]);
    const snapshot = await source.read(window);
    expect(snapshot.coverage.populationSize).toBe(1);
    expect(snapshot.evidence.map((item) => item.id)).toEqual([startedRoutine]);
    expect(await source.readPeriodOutcomes(window)).toHaveLength(1);
    const listed = await source.readQuestions({ workspaceId, messageIds: [startedRoutine, ...stepReplies], analysisEnd: window.analysisEnd });
    expect([...listed.keys()]).toEqual([startedRoutine]);
    const rehydrated = await source.rehydrate({
      workspaceId,
      references: stepReplies.map((messageId) => ({ evidenceId: messageId, messageId, conversationId })),
    });
    expect(rehydrated.size).toBe(0);
    await expect(source.readEvidenceAnchor({ workspaceId, conversationId, messageId: stepReplies[0] })).resolves.toBeNull();
  });

  it("listEligibleQuestionIds returns an empty array when nothing is eligible", async () => {
    const ids = await source.listEligibleQuestionIds({
      workspaceId,
      analysisStart: new Date("2026-07-01T00:00:00.000Z"),
      analysisEnd: new Date("2026-07-31T00:00:00.000Z"),
    });
    expect(ids).toEqual([]);
  });

  it("reads every eligible question in a large population, with per-item content still capped", async () => {
    const populationSize = 90;
    const sourceText = "x".repeat(4_000);
    await Promise.all(Array.from({ length: populationSize }, async (_, index) => {
      const conversationId = await createConversation();
      await createMessage({
        conversationId,
        role: "user",
        content: `Large population question ${index}: ${sourceText}`,
        createdAt: new Date(Date.UTC(2026, 6, 20, 0, index, 0)).toISOString(),
        source: "customer",
      });
    }));

    const snapshot = await source.read({
      workspaceId,
      analysisStart: new Date("2026-07-01T00:00:00.000Z"),
      analysisEnd: new Date("2026-07-31T00:00:00.000Z"),
    });

    // Spec 956 FR-003/FR-005: no sample cap. Every eligible question is read, and
    // `sampleSize` -- kept in the contract for the dashboard -- always equals it.
    expect(snapshot.coverage).toEqual({ populationSize, sampleSize: populationSize, sampled: false });
    expect(snapshot.weeklyVolume).toEqual([
      { weekStart: "2026-06-29T00:00:00.000Z", visitorQuestionCount: 0, conversationCount: 0 },
      { weekStart: "2026-07-06T00:00:00.000Z", visitorQuestionCount: 0, conversationCount: 0 },
      { weekStart: "2026-07-13T00:00:00.000Z", visitorQuestionCount: 0, conversationCount: 0 },
      { weekStart: "2026-07-20T00:00:00.000Z", visitorQuestionCount: populationSize, conversationCount: populationSize },
      { weekStart: "2026-07-27T00:00:00.000Z", visitorQuestionCount: 0, conversationCount: 0 },
    ]);
    expect(snapshot.evidence).toHaveLength(populationSize);
    expect(new Set(snapshot.evidence.map((item) => item.id)).size).toBe(populationSize);
    expect(snapshot.evidence.every((item) => item.question.length <= 1_200)).toBe(true);
  });

  it("pairs a question through a bounded answer window in a long-lived conversation", async () => {
    const conversationId = await createConversation();
    const questionId = await createMessage({
      conversationId,
      role: "user",
      content: "Does this plan include exports?",
      createdAt: "2026-07-15T10:00:00.000Z",
      source: "customer",
    });
    await Promise.all(Array.from({ length: 240 }, (_, index) => createMessage({
      conversationId,
      role: "system",
      content: `Long-lived system event ${index}`,
      createdAt: new Date(Date.UTC(2026, 6, 15, 10, 0, index + 1)).toISOString(),
      source: null,
    })));
    await createMessage({
      conversationId,
      role: "assistant",
      content: "Answer after many non-boundary records",
      createdAt: "2026-07-15T10:05:00.000Z",
      source: "ai_agent",
      skillName: "retrieval.answer",
      skillOutcome: "no_context",
      grounding: "no_support",
    });

    const snapshot = await source.read({
      workspaceId,
      analysisStart: new Date("2026-07-01T00:00:00.000Z"),
      analysisEnd: new Date("2026-07-31T00:00:00.000Z"),
    });

    expect(snapshot.coverage).toEqual({ populationSize: 1, sampleSize: 1, sampled: false });
    expect(snapshot.evidence[0]).toMatchObject({
      id: questionId,
      reference: { messageId: questionId, conversationId },
      grounding: "no_support",
      contentGapEligible: true,
    });
  });

  it("keeps provisional assessments unassessed while absent legacy assessments retain the message fallback", async () => {
    const conversationId = await createConversation();
    const legacyQuestionId = await createMessage({ conversationId, role: "user", content: "Legacy question", createdAt: "2026-07-15T10:00:00.000Z", source: "customer" });
    await createMessage({ conversationId, role: "assistant", content: "Legacy unsupported answer", createdAt: "2026-07-15T10:00:01.000Z", source: "ai_agent", skillName: "retrieval.answer", skillOutcome: "no_context", grounding: "no_support" });
    const provisionalQuestionId = await createMessage({ conversationId, role: "user", content: "Provisional question", createdAt: "2026-07-16T10:00:00.000Z", source: "customer" });
    await createMessage({ conversationId, role: "assistant", content: "An unrelated later answer", createdAt: "2026-07-16T10:00:01.000Z", source: "ai_agent", skillName: "retrieval.answer", skillOutcome: "no_context", grounding: "no_support" });
    await createMessage({ conversationId, role: "assistant", content: "A human follow-up", createdAt: "2026-07-16T10:00:02.000Z", source: "human_agent", skillName: null, skillOutcome: null, grounding: null });
    const confirmedQuestionId = await createMessage({ conversationId, role: "user", content: "Confirmed question", createdAt: "2026-07-17T10:00:00.000Z", source: "customer" });
    const confirmedAssistantMessageId = await createMessage({ conversationId, role: "assistant", content: "The committed reply", createdAt: "2026-07-17T10:00:01.000Z", source: "ai_agent", skillName: "retrieval.answer", skillOutcome: "no_context", grounding: "no_support" });
    await database.query(
      `INSERT INTO answer_coverage_assessments(id, workspace_id, conversation_id, request_message_id, originating_turn_id, contextualized_request, availability, coverage, reason, schema_version) VALUES ($1, $2, $3, $4, $4, 'Provisional question', 'assessed', 'unanswered', 'insufficient_evidence', 1)`,
      [randomUUID(), workspaceId, conversationId, provisionalQuestionId],
    );
    await database.query(
      `INSERT INTO answer_coverage_assessments(id, workspace_id, conversation_id, request_message_id, originating_turn_id, contextualized_request, assistant_message_id, availability, coverage, reason, schema_version) VALUES ($1, $2, $3, $4, $4, 'Confirmed question', $5, 'assessed', 'unanswered', 'insufficient_evidence', 1)`,
      [randomUUID(), workspaceId, conversationId, confirmedQuestionId, confirmedAssistantMessageId],
    );

    const snapshot = await new PostgresAudiencePulseHistorySource(
      database.kysely,
      new AnswerCoverageRepository(database.kysely),
    ).read({ workspaceId, analysisStart: new Date("2026-07-01T00:00:00.000Z"), analysisEnd: new Date("2026-07-31T00:00:00.000Z") });
    const evidence = new Map(snapshot.evidence.map((item) => [item.id, item]));

    expect(evidence.get(legacyQuestionId)).toMatchObject({ legacyCoverage: true, contentGapEligible: true });
    expect(evidence.get(provisionalQuestionId)).toMatchObject({ legacyCoverage: false, contentGapEligible: false });
    expect(evidence.get(provisionalQuestionId)).not.toHaveProperty("answerCoverage");
    expect(evidence.get(confirmedQuestionId)).toMatchObject({ legacyCoverage: false, contentGapEligible: true, answerCoverage: { assistantMessageId: confirmedAssistantMessageId } });
  });

  it("dates each question by its UTC day and files it under its conversation's channel", async () => {
    const webConversation = await createConversation("web");
    const legacyConversation = await createConversation();
    const lateQuestionId = await createMessage({ conversationId: webConversation, role: "user", content: "Late question", createdAt: "2026-07-14T23:59:59.000Z", source: "customer" });
    const earlyQuestionId = await createMessage({ conversationId: legacyConversation, role: "user", content: "Early question", createdAt: "2026-07-15T00:00:00.000Z", source: null });

    const snapshot = await source.read({ workspaceId, analysisStart: new Date("2026-07-01T00:00:00.000Z"), analysisEnd: new Date("2026-07-31T00:00:00.000Z") });
    const evidence = new Map(snapshot.evidence.map((item) => [item.id, item]));

    expect(evidence.get(lateQuestionId)).toMatchObject({ day: "2026-07-14", channel: "web" });
    expect(evidence.get(earlyQuestionId)).toMatchObject({ day: "2026-07-15", channel: null });
  });

  /** One window of every kind of outcome, plus questions the eligibility rule leaves out. */
  const seedOutcomeWindow = async () => {
    const conversationId = await createConversation("web");
    const secondConversationId = await createConversation();
    const operatorConversationId = await createConversation("authenticated_chat");
    await createMessage({ conversationId, role: "user", content: "Answered question", createdAt: "2026-06-10T10:00:00.000Z", source: "customer" });
    await createMessage({ conversationId, role: "assistant", content: "Grounded answer", createdAt: "2026-06-10T10:00:01.000Z", source: "ai_agent", skillName: "retrieval.answer", skillOutcome: "grounded", grounding: "grounded" });
    await createMessage({ conversationId, role: "user", content: "Unsupported question", createdAt: "2026-06-11T10:00:00.000Z", source: "customer" });
    await createMessage({ conversationId, role: "assistant", content: "No context", createdAt: "2026-06-11T10:00:01.000Z", source: "ai_agent", skillName: "retrieval.answer", skillOutcome: "no_context", grounding: "no_support" });
    const assessedId = await createMessage({ conversationId: secondConversationId, role: "user", content: "Assessed question", createdAt: "2026-06-12T10:00:00.000Z", source: null });
    const assessedReplyId = await createMessage({ conversationId: secondConversationId, role: "assistant", content: "Answer", createdAt: "2026-06-12T10:00:01.000Z", source: "ai_agent", skillName: "retrieval.answer", skillOutcome: "grounded", grounding: "degraded" });
    await database.query(
      `INSERT INTO answer_coverage_assessments(id, workspace_id, conversation_id, request_message_id, originating_turn_id, contextualized_request, assistant_message_id, availability, coverage, reason, unresolved_request, schema_version) VALUES ($1, $2, $3, $4, $4, 'Contextualized assessed question', $5, 'assessed', 'partial', 'insufficient_evidence', 'Unresolved visitor detail', 1)`,
      [randomUUID(), workspaceId, secondConversationId, assessedId, assessedReplyId],
    );
    // Not counted: an operator test channel, a teammate's message, and a question outside the window.
    await createMessage({ conversationId: operatorConversationId, role: "user", content: "Operator probe", createdAt: "2026-06-13T10:00:00.000Z", source: "customer" });
    await createMessage({ conversationId, role: "user", content: "Teammate note", createdAt: "2026-06-14T10:00:00.000Z", source: "human_agent" });
    await createMessage({ conversationId, role: "user", content: "Current window question", createdAt: "2026-07-02T10:00:00.000Z", source: "customer" });
    return { workspaceId, analysisStart: new Date("2026-06-01T00:00:00.000Z"), analysisEnd: new Date("2026-07-01T00:00:00.000Z") };
  };

  it("reads another window's outcomes with the same eligibility and classification, and no text", async () => {
    const window = await seedOutcomeWindow();
    const historySource = new PostgresAudiencePulseHistorySource(database.kysely, new AnswerCoverageRepository(database.kysely));

    const outcomes = await historySource.readPeriodOutcomes(window);

    expect(summarizeAudiencePulsePeriod(outcomes)).toEqual({
      questionCount: 3,
      conversationCount: 2,
      answeredCount: 1,
      contentGapEligibleCount: 2,
      notAssessedCount: 0,
    });
    const serialized = JSON.stringify(outcomes);
    for (const text of ["Answered question", "Unsupported question", "Assessed question", "Contextualized", "Unresolved visitor detail"]) {
      expect(serialized).not.toContain(text);
    }
  });

  it("counts a window's outcomes exactly as it counts the evidence read() returns for it", async () => {
    const window = await seedOutcomeWindow();
    const historySource = new PostgresAudiencePulseHistorySource(database.kysely, new AnswerCoverageRepository(database.kysely));

    const fromOutcomes = summarizeAudiencePulsePeriod(await historySource.readPeriodOutcomes(window));
    const fromEvidence = summarizeAudiencePulsePeriod((await historySource.read(window)).evidence);

    expect(fromOutcomes).toEqual(fromEvidence);
    expect(fromOutcomes.questionCount).toBe(3);
  });

  it("reads no outcomes for an empty window, and stops at an aborted signal", async () => {
    const window = {
      workspaceId,
      analysisStart: new Date("2026-05-01T00:00:00.000Z"),
      analysisEnd: new Date("2026-06-01T00:00:00.000Z"),
    };
    await expect(source.readPeriodOutcomes(window)).resolves.toEqual([]);

    const controller = new AbortController();
    controller.abort();
    await expect(source.readPeriodOutcomes({ ...window, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reads listed questions by id with the outcome a report counts, and withholds what a report would not show", async () => {
    const window = await seedOutcomeWindow();
    const historySource = new PostgresAudiencePulseHistorySource(database.kysely, new AnswerCoverageRepository(database.kysely));
    const evidence = (await historySource.read(window)).evidence;
    const idOf = (text: string) => evidence.find((item) => item.question === text)!.id;
    const [operatorProbe] = await database.query<{ id: string }>("SELECT id FROM messages WHERE content = 'Operator probe'");
    const [teammateNote] = await database.query<{ id: string }>("SELECT id FROM messages WHERE content = 'Teammate note'");
    const [reply] = await database.query<{ id: string }>("SELECT id FROM messages WHERE content = 'Grounded answer'");
    const listed = [idOf("Unsupported question"), idOf("Answered question"), idOf("Assessed question")];

    const questions = await historySource.readQuestions({
      workspaceId,
      messageIds: [...listed, operatorProbe.id, teammateNote.id, reply.id, randomUUID()],
      analysisEnd: window.analysisEnd,
    });

    expect([...questions.keys()].sort()).toEqual([...listed].sort());
    for (const item of evidence.filter((entry) => listed.includes(entry.id))) {
      const { answerCoverage, ...question } = questions.get(item.id)!;
      expect(question).toMatchObject({
        messageId: item.reference.messageId,
        conversationId: item.reference.conversationId,
        question: item.displayQuestion,
        questionPhotoCount: 0,
        grounding: item.grounding,
        legacyCoverage: item.legacyCoverage,
        contentGapEligible: item.contentGapEligible,
      });
      expect(answerCoverage?.availability).toBe(item.answerCoverage?.availability);
    }
    expect(questions.get(idOf("Answered question"))?.askedAt.toISOString()).toBe("2026-06-10T10:00:00.000Z");
    expect(JSON.stringify([...questions.values()])).not.toContain("Unresolved visitor detail");
    await expect(historySource.readQuestions({ workspaceId: randomUUID(), messageIds: listed, analysisEnd: window.analysisEnd }))
      .resolves.toEqual(new Map());
    await expect(historySource.readQuestions({ workspaceId, messageIds: [], analysisEnd: window.analysisEnd }))
      .resolves.toEqual(new Map());
  });

  it("pairs a listed question only with an answer inside the report's window", async () => {
    const conversationId = await createConversation();
    const questionId = await createMessage({ conversationId, role: "user", content: "Late answer question", createdAt: "2026-07-30T23:59:00.000Z", source: "customer" });
    await createMessage({ conversationId, role: "assistant", content: "Grounded answer", createdAt: "2026-07-31T00:00:01.000Z", source: "ai_agent", skillName: "retrieval.answer", skillOutcome: "grounded", grounding: "grounded" });

    const inside = await source.readQuestions({ workspaceId, messageIds: [questionId], analysisEnd: new Date("2026-07-31T00:00:00.000Z") });
    const after = await source.readQuestions({ workspaceId, messageIds: [questionId], analysisEnd: new Date("2026-08-01T00:00:00.000Z") });

    expect(inside.get(questionId)?.grounding).toBe("unknown");
    expect(after.get(questionId)?.grounding).toBe("grounded");
  });

  // Postgres keeps microseconds and a JS Date milliseconds: the question's own row must not open its answer window.
  it("pairs a question stored with sub-millisecond precision with the reply after it", async () => {
    const conversationId = await createConversation("web");
    const questionId = await createMessage({ conversationId, role: "user", content: "Precise question", createdAt: "2026-07-20T10:00:00.123456Z", source: "customer" });
    const replyId = await createMessage({ conversationId, role: "assistant", content: "Grounded answer", createdAt: "2026-07-20T10:00:01.000Z", source: "ai_agent", skillName: "retrieval.answer", skillOutcome: "grounded", grounding: "grounded" });
    const analysisEnd = new Date("2026-07-31T00:00:00.000Z");

    const report = await source.read({ workspaceId, analysisStart: new Date("2026-07-01T00:00:00.000Z"), analysisEnd });
    const listed = await source.readQuestions({ workspaceId, messageIds: [questionId], analysisEnd });
    const anchor = await source.readEvidenceAnchor({ workspaceId, conversationId, messageId: questionId });

    expect(report.evidence.find((item) => item.id === questionId)?.grounding).toBe("grounded");
    expect(listed.get(questionId)?.grounding).toBe("grounded");
    expect(anchor?.nextAssistant?.messageId).toBe(replyId);
  });

  it("reads an exact bounded anchor from its workspace and conversation after a long history", async () => {
    const conversationId = await createConversation();
    const otherConversationId = await createConversation();
    const targetId = await createMessage({
      conversationId,
      role: "user",
      content: "q".repeat(1_400),
      createdAt: "2026-07-15T10:00:00.000Z",
      source: "customer",
    });
    await Promise.all(Array.from({ length: 240 }, (_, index) => createMessage({
      conversationId,
      role: "system",
      content: `Long-lived system event ${index}`,
      createdAt: new Date(Date.UTC(2026, 6, 15, 10, 0, index + 1)).toISOString(),
      source: null,
    })));
    const assistantId = await createMessage({
      conversationId,
      role: "assistant",
      content: "a".repeat(1_400),
      createdAt: "2026-07-15T10:05:00.000Z",
      source: "human_agent",
    });

    const targetSql = buildAudiencePulseEvidenceAnchorTargetQuery(database.kysely, {
      workspaceId,
      conversationId,
      messageId: targetId,
    }).compile().sql;
    const nextAssistantSql = buildAudiencePulseEvidenceAnchorNextAssistantQuery(database.kysely, {
      workspaceId,
      conversationId,
      source: { id: targetId },
    }).compile().sql;
    expect(targetSql).toContain("left(");
    expect(targetSql).toMatch(/limit \$\d+/i);
    expect(nextAssistantSql).toContain('"m"."role" in');
    expect(nextAssistantSql).toContain("left(m.content");
    expect(nextAssistantSql).toMatch(/limit \$\d+/i);

    const anchor = await source.readEvidenceAnchor({
      workspaceId,
      conversationId,
      messageId: targetId,
    });

    expect(anchor).toEqual({
      conversationId,
      source: {
        messageId: targetId,
        role: "user",
        source: "customer",
        content: "q".repeat(1_200),
        photoCount: 0,
        createdAt: "2026-07-15T10:00:00.000Z",
      },
      nextAssistant: {
        messageId: assistantId,
        role: "assistant",
        source: "human_agent",
        content: "a".repeat(1_200),
        createdAt: "2026-07-15T10:05:00.000Z",
      },
    });
    await expect(source.readEvidenceAnchor({
      workspaceId,
      conversationId: otherConversationId,
      messageId: targetId,
    })).resolves.toBeNull();
    await expect(source.readEvidenceAnchor({
      workspaceId: randomUUID(),
      conversationId,
      messageId: targetId,
    })).resolves.toBeNull();
  });

  describe("a visitor question with photos", () => {
    const READING = "A landscape photo of rolling countryside.";
    const IMAGE_ID = "6c3e9f2a-1d4b-4b8e-9f0a-2a4c6e8b0d12";
    const photoQuestion = (typedText: string, photos = 1) => ({
      content: [typedText, ...Array.from({ length: photos }, (_, index) => `<attached_photo index="${index + 1}">${READING}</attached_photo>`)].filter(Boolean).join("\n"),
      metadata: { method: "typed", imageInput: { typedText, images: Array.from({ length: photos }, () => ({ id: IMAGE_ID, reading: READING })) } },
    });
    const analysis = () => ({ workspaceId, analysisStart: new Date("2026-07-01T00:00:00.000Z"), analysisEnd: new Date("2026-07-31T00:00:00.000Z") });

    it("reads the full question for the census and a display question of the typed words, with the photo count", async () => {
      const typed = photoQuestion("Something like this, please");
      const photoOnly = photoQuestion("", 2);
      const typedId = await createMessage({ conversationId: await createConversation(), role: "user", createdAt: "2026-07-15T10:00:00.000Z", source: "customer", ...typed });
      const photoOnlyId = await createMessage({ conversationId: await createConversation(), role: "user", createdAt: "2026-07-15T11:00:00.000Z", source: "customer", ...photoOnly });
      const plainId = await createMessage({ conversationId: await createConversation(), role: "user", content: "What are your hours?", createdAt: "2026-07-15T12:00:00.000Z", source: "customer" });

      const snapshot = await source.read(analysis());
      const byId = new Map(snapshot.evidence.map((item) => [item.id, item]));

      expect(byId.get(typedId)).toMatchObject({ question: typed.content, displayQuestion: "Something like this, please", questionPhotoCount: 1 });
      expect(byId.get(photoOnlyId)).toMatchObject({ question: photoOnly.content, displayQuestion: "", questionPhotoCount: 2 });
      expect(byId.get(plainId)).toMatchObject({ question: "What are your hours?", displayQuestion: "What are your hours?", questionPhotoCount: 0 });
    });

    it("rehydrates a saved report's question as the typed words, with the photo count, never the readings", async () => {
      const conversationId = await createConversation();
      const typed = photoQuestion("Something like this, please");
      const id = await createMessage({ conversationId, role: "user", createdAt: "2026-07-15T10:00:00.000Z", source: "customer", ...typed });

      const hydrated = await source.rehydrate({
        workspaceId,
        references: [{ evidenceId: "evidence-1", messageId: id, conversationId }],
      });

      expect(hydrated.get("evidence-1")).toMatchObject({ question: "Something like this, please", questionPhotoCount: 1 });
      expect(JSON.stringify([...hydrated.values()])).not.toContain("attached_photo");
    });

    it("lists a question as the typed words, with the photo count, never the readings", async () => {
      const typed = photoQuestion("Something like this, please", 2);
      const id = await createMessage({ conversationId: await createConversation(), role: "user", createdAt: "2026-07-15T10:00:00.000Z", source: "customer", ...typed });

      const questions = await source.readQuestions({ workspaceId, messageIds: [id], analysisEnd: analysis().analysisEnd });

      expect(questions.get(id)).toMatchObject({ question: "Something like this, please", questionPhotoCount: 2 });
      expect(JSON.stringify([...questions.values()])).not.toContain("attached_photo");
    });

    it("reads an evidence anchor's visitor message as the typed words, with the photo count, never the readings", async () => {
      const conversationId = await createConversation();
      const photoOnly = photoQuestion("", 3);
      const id = await createMessage({ conversationId, role: "user", createdAt: "2026-07-15T10:00:00.000Z", source: "customer", ...photoOnly });

      const anchor = await source.readEvidenceAnchor({ workspaceId, conversationId, messageId: id });

      expect(anchor?.source).toMatchObject({ content: "", photoCount: 3 });
      expect(JSON.stringify(anchor)).not.toContain("attached_photo");
    });
  });

  it("stops an anchor context at the next visitor turn", async () => {
    const conversationId = await createConversation();
    const targetId = await createMessage({
      conversationId,
      role: "user",
      content: "First visitor question",
      createdAt: "2026-07-15T10:00:00.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId,
      role: "user",
      content: "Follow-up visitor question",
      createdAt: "2026-07-15T10:00:01.000Z",
      source: "customer",
    });
    await createMessage({
      conversationId,
      role: "assistant",
      content: "This reply belongs to the follow-up",
      createdAt: "2026-07-15T10:00:02.000Z",
      source: "ai_agent",
    });

    const anchor = await source.readEvidenceAnchor({ workspaceId, conversationId, messageId: targetId });

    expect(anchor?.nextAssistant).toBeNull();
  });
});
