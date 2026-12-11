import type { AnswerCoverageAssessment, MessageSource } from "@radioso/conversation-contract";
import { sql } from "kysely";

import {
  AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS,
  type AudiencePulseEvidence,
  type AudiencePulseEvidenceAnchor,
  AudiencePulseHistorySnapshot,
  AudiencePulseHistorySource,
  AudiencePulseHydratedEvidence,
  AudiencePulsePromptEvidenceReference,
  type AudiencePulseQuestionOutcome,
  type AudiencePulseQuestionRecord,
  type AudiencePulseQuestionSource,
  type AudiencePulseWeeklyVolume,
} from "../audiencePulse/contracts/history.js";
import { OPERATOR_TEST_SOURCE_CHANNELS } from "../../shared/domain/conversationSource.js";
import { isHumanAuthoredMessageSource } from "../../shared/domain/messageAuthorship.js";
import { deriveMessageSourceFromRole, type MessageRole } from "../../shared/domain/messageRecord.js";
import {
  audiencePulseContentGapEligible,
  type AudiencePulseGroundingSignal,
} from "../../shared/domain/audiencePulseContentGap.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import { routineStepReplySql, visibleMessagePhotoCountSql, visibleMessageTextSql } from "../../shared/infra/kysely/sqlHelpers.js";
import { audiencePulseCoverageGapEligible } from "../../shared/domain/audiencePulseContentGap.js";
import { audiencePulseUtcDay } from "../../shared/domain/audiencePulseUtcDay.js";
import type { AnswerCoverageRecord, AnswerCoverageRepositoryPort } from "../answerCoverage/public.js";

interface AudiencePulseEligibleQuestionMetadataRow {
  id: string;
  conversation_id: string;
  created_at: Date;
  source_channel: string | null;
}

export interface AudiencePulseEligibleQuestionRow extends AudiencePulseEligibleQuestionMetadataRow {
  /** The turn text, readings of any photos included: what the census and the models read. */
  content: string;
  /** What a person reads of it: the typed words beside any photos. Absent reads as `content`. */
  display_content?: string;
  /** The photos the message carried. Absent reads as none. */
  photo_count?: number;
}

export interface AudiencePulseConversationMessageRow {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "system";
  source: MessageSource | null;
  skill_name: string | null;
  skill_outcome: string | null;
  grounding_verdict: "grounded" | "degraded" | "no_support" | null;
  grounding_claim_count: number | null;
  grounding_sourced_claim_count: number | null;
  grounding_unsourced_claim_count: number | null;
  grounding_invalid_source_count: number | null;
  created_at: Date;
}

interface RehydratedQuestionRow {
  id: string;
  conversation_id: string;
  /** What a person reads of the question: the typed words beside any photos. */
  content: string;
  photo_count: number;
  role: "user" | "assistant" | "system";
  source: MessageSource | null;
  source_channel: string | null;
  routine_step_reply: boolean;
  created_at: Date;
}

interface AudiencePulseAnchorMessageRow {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "system";
  source: MessageSource | null;
  content: string;
  /** Set on the visitor's message, which reads as the typed words beside any photos. */
  photo_count?: number;
  created_at: Date;
}

/** The text of a user message a person reads, bounded for transport, and how many photos came with it. */
const visibleQuestionColumns = (contentColumn: string, metadataColumn: string) => ({
  text: sql<string>`left(${visibleMessageTextSql(sql.ref(contentColumn), sql.ref(metadataColumn))}, ${AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS})`,
  photoCount: visibleMessagePhotoCountSql(sql.ref(metadataColumn)),
});

export const audiencePulseWeekStartUtc = (date: Date): string => {
  const result = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = result.getUTCDay();
  const daysSinceMonday = (day + 6) % 7;
  result.setUTCDate(result.getUTCDate() - daysSinceMonday);
  return result.toISOString();
};

/** Completes calendar buckets after SQL computes exact non-zero aggregates. */
export const completeAudiencePulseWeeklyVolume = (input: {
  analysisStart: Date;
  analysisEnd: Date;
  aggregate: AudiencePulseWeeklyVolume[];
}): AudiencePulseWeeklyVolume[] => {
  const aggregateByWeek = new Map(input.aggregate.map((week) => [
    new Date(week.weekStart).toISOString(),
    week,
  ]));
  const complete: AudiencePulseWeeklyVolume[] = [];
  const cursor = new Date(audiencePulseWeekStartUtc(input.analysisStart));
  while (cursor < input.analysisEnd) {
    const weekStart = cursor.toISOString();
    const aggregate = aggregateByWeek.get(weekStart);
    complete.push(aggregate ?? {
      weekStart,
      visitorQuestionCount: 0,
      conversationCount: 0,
    });
    cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  return complete;
};

export const isAudiencePulseEndUserChannel = (sourceChannel: string | null): boolean =>
  sourceChannel === null || !(OPERATOR_TEST_SOURCE_CHANNELS as readonly string[]).includes(sourceChannel);

export const isAudiencePulseCustomerSource = (source: MessageSource | null): boolean =>
  source === null || source === "customer";

/**
 * The Audience Pulse question rule for one message already read: a visitor's own words, on an
 * end-user channel, that answer no running routine's step (#2029). The twin of the query the
 * report counts its questions with.
 */
export const isAudiencePulseQuestion = (message: {
  role: MessageRole;
  source: MessageSource | null;
  sourceChannel: string | null;
  routineStepReply: boolean;
}): boolean =>
  message.role === "user"
  && isAudiencePulseCustomerSource(message.source)
  && isAudiencePulseEndUserChannel(message.sourceChannel)
  && !message.routineStepReply;

const hasCompleteGrounding = (row: AudiencePulseConversationMessageRow): boolean =>
  row.grounding_verdict !== null
    && row.grounding_claim_count !== null
    && row.grounding_sourced_claim_count !== null
    && row.grounding_unsourced_claim_count !== null
    && row.grounding_invalid_source_count !== null;

const classifyAudiencePulseAnswerWindow = (messages: AudiencePulseConversationMessageRow[]): {
  grounding: AudiencePulseGroundingSignal;
  contentGapEligible: boolean;
} => {
  for (const message of messages) {
    if (message.role === "user") break;
    if (message.role !== "assistant") continue;
    if (isHumanAuthoredMessageSource(message.source)) {
      return { grounding: "unknown", contentGapEligible: false };
    }
    if (!hasCompleteGrounding(message)) {
      return { grounding: "unknown", contentGapEligible: false };
    }
    const grounding = message.grounding_verdict!;
    return {
      grounding,
      contentGapEligible: audiencePulseContentGapEligible({
        assistantAuthorship: "ai",
        skillName: message.skill_name,
        skillOutcome: message.skill_outcome,
        grounding,
      }),
    };
  }
  return { grounding: "unknown", contentGapEligible: false };
};

export const classifyAudiencePulseQuestion = (
  question: AudiencePulseEligibleQuestionMetadataRow,
  messages: AudiencePulseConversationMessageRow[],
): {
  grounding: AudiencePulseGroundingSignal;
  contentGapEligible: boolean;
} => {
  const questionIndex = messages.findIndex((message) => message.id === question.id);
  if (questionIndex < 0) return { grounding: "unknown", contentGapEligible: false };
  return classifyAudiencePulseAnswerWindow(messages.slice(questionIndex + 1));
};

const audiencePulseWeekStartExpression = sql<Date>`date_trunc('week', m.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;

/**
 * The Audience Pulse question rule over a workspace's messages joined to their conversations: a
 * visitor's own words, on an end-user channel, that answer no running routine's step (#2029).
 * {@link isAudiencePulseQuestion} is its twin for a message already read. Callers must choose a
 * bounded projection.
 */
const audiencePulseQuestionQuery = (db: Db, workspaceId: string) => db
  .selectFrom("messages as m")
  .innerJoin("conversations as c", (join) =>
    join.onRef("c.id", "=", "m.conversation_id").onRef("c.workspace_id", "=", "m.workspace_id"),
  )
  .where("m.workspace_id", "=", workspaceId)
  .where("m.role", "=", "user")
  .where((eb) => eb.or([eb("m.source", "is", null), eb("m.source", "=", "customer")]))
  .where((eb) => eb.or([
    eb("c.source_channel", "is", null),
    eb("c.source_channel", "not in", [...OPERATOR_TEST_SOURCE_CHANNELS]),
  ]))
  .where((eb) => eb.not(routineStepReplySql(eb.ref("m.metadata_json"))));

/** The questions asked in a period. Callers must choose a bounded projection. */
const buildAudiencePulseEligibleQuestionQuery = (
  db: Db,
  input: { workspaceId: string; analysisStart: Date; analysisEnd: Date },
) => audiencePulseQuestionQuery(db, input.workspaceId)
  .where("m.created_at", ">=", input.analysisStart)
  .where("m.created_at", "<", input.analysisEnd);

interface AudiencePulseAggregateRow {
  week_start: Date;
  visitor_question_count: string;
  conversation_count: string;
  population_size: string;
}

/** Exact aggregate rows (at most the UTC weeks in the fixed analysis period). */
export const buildAudiencePulseAggregateQuery = (
  db: Db,
  input: { workspaceId: string; analysisStart: Date; analysisEnd: Date },
) => buildAudiencePulseEligibleQuestionQuery(db, input)
  .select([
    audiencePulseWeekStartExpression.as("week_start"),
    sql<string>`count(*)::text`.as("visitor_question_count"),
    sql<string>`count(distinct m.conversation_id)::text`.as("conversation_count"),
    sql<string>`sum(count(*)) over ()::text`.as("population_size"),
  ])
  .groupBy(audiencePulseWeekStartExpression)
  .orderBy(audiencePulseWeekStartExpression, "asc");

/**
 * Every eligible question's content and metadata in one pass (spec 956 FR-003): no
 * candidate reserve, no stratified rank, no cap. The census clusters this exact set,
 * so `read()` fetches it directly instead of narrowing to a sample first.
 */
export const buildAudiencePulseEligibleQuestionContentQuery = (
  db: Db,
  input: { workspaceId: string; analysisStart: Date; analysisEnd: Date },
) => buildAudiencePulseEligibleQuestionQuery(db, input)
  .select([
    "m.id as id",
    "m.conversation_id as conversation_id",
    "m.created_at as created_at",
    "c.source_channel as source_channel",
  ])
  // Keep transport and memory bounded even when a visitor message is very large.
  .select(sql<string>`left(m.content, ${AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS})`.as("content"))
  // The report shows the display text; the census and the models read `content`, readings included.
  .select([
    visibleQuestionColumns("m.content", "m.metadata_json").text.as("display_content"),
    visibleQuestionColumns("m.content", "m.metadata_json").photoCount.as("photo_count"),
  ])
  .orderBy("m.created_at", "asc")
  .orderBy("m.id", "asc");

/**
 * A message's stored timestamp, for ordering the messages after it. Postgres keeps microseconds
 * and a JS Date only milliseconds, so a boundary taken from a row read back would let that very
 * row count as coming after itself.
 */
const storedMessageCreatedAt = (db: Db, input: { workspaceId: string; messageId: string }) => db
  .selectFrom("messages as boundary")
  .select("boundary.created_at")
  .where("boundary.workspace_id", "=", input.workspaceId)
  .where("boundary.id", "=", input.messageId);

/** One selected question gets at most its first relevant response boundary. */
export const buildAudiencePulseQuestionAnswerQuery = (
  db: Db,
  input: {
    workspaceId: string;
    analysisEnd: Date;
    question: Pick<AudiencePulseEligibleQuestionMetadataRow, "id" | "conversation_id">;
  },
) => db
  .selectFrom("messages as m")
  .select([
    "m.id as id",
    "m.conversation_id as conversation_id",
    "m.role as role",
    "m.source as source",
    "m.skill_name as skill_name",
    "m.skill_outcome as skill_outcome",
    "m.grounding_verdict as grounding_verdict",
    "m.grounding_claim_count as grounding_claim_count",
    "m.grounding_sourced_claim_count as grounding_sourced_claim_count",
    "m.grounding_unsourced_claim_count as grounding_unsourced_claim_count",
    "m.grounding_invalid_source_count as grounding_invalid_source_count",
    "m.created_at as created_at",
  ])
  .where("m.workspace_id", "=", input.workspaceId)
  .where("m.conversation_id", "=", input.question.conversation_id)
  .where("m.role", "in", ["user", "assistant"])
  .where("m.created_at", "<", input.analysisEnd)
  .where((eb) => {
    const questionCreatedAt = storedMessageCreatedAt(db, { workspaceId: input.workspaceId, messageId: input.question.id });
    return eb.or([
      eb("m.created_at", ">", questionCreatedAt),
      eb.and([eb("m.created_at", "=", questionCreatedAt), eb("m.id", ">", input.question.id)]),
    ]);
  })
  .orderBy("m.created_at", "asc")
  .orderBy("m.id", "asc")
  .limit(1);

/** Exact source lookup: workspace, conversation, and message must all match, and the message be a question. */
export const buildAudiencePulseEvidenceAnchorTargetQuery = (
  db: Db,
  input: { workspaceId: string; conversationId: string; messageId: string },
) => audiencePulseQuestionQuery(db, input.workspaceId)
  .select([
    "m.id as id",
    "m.conversation_id as conversation_id",
    "m.role as role",
    "m.source as source",
    "m.created_at as created_at",
  ])
  // The anchor is shown, not analysed: the visitor's words beside any photos, and how many photos.
  .select([
    visibleQuestionColumns("m.content", "m.metadata_json").text.as("content"),
    visibleQuestionColumns("m.content", "m.metadata_json").photoCount.as("photo_count"),
  ])
  .where("c.workspace_id", "=", input.workspaceId)
  .where("m.conversation_id", "=", input.conversationId)
  .where("m.id", "=", input.messageId)
  .limit(1);

/** At most one user/assistant boundary after the source; systems never expand the window. */
export const buildAudiencePulseEvidenceAnchorNextAssistantQuery = (
  db: Db,
  input: {
    workspaceId: string;
    conversationId: string;
    source: Pick<AudiencePulseAnchorMessageRow, "id">;
  },
) => db
  .selectFrom("messages as m")
  .select([
    "m.id as id",
    "m.conversation_id as conversation_id",
    "m.role as role",
    "m.source as source",
    "m.created_at as created_at",
  ])
  .select(sql<string>`left(m.content, ${AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS})`.as("content"))
  .where("m.workspace_id", "=", input.workspaceId)
  .where("m.conversation_id", "=", input.conversationId)
  .where("m.role", "in", ["user", "assistant"])
  .where((eb) => {
    const sourceCreatedAt = storedMessageCreatedAt(db, { workspaceId: input.workspaceId, messageId: input.source.id });
    return eb.or([
      eb("m.created_at", ">", sourceCreatedAt),
      eb.and([eb("m.created_at", "=", sourceCreatedAt), eb("m.id", ">", input.source.id)]),
    ]);
  })
  .orderBy("m.created_at", "asc")
  .orderBy("m.id", "asc")
  .limit(1);

/** Saved questions by id, shown only once `isShownAudiencePulseQuestion` passes them. */
const buildAudiencePulseQuestionsByIdQuery = (
  db: Db,
  input: { workspaceId: string; messageIds: readonly string[] },
) => db
  .selectFrom("messages as m")
  .innerJoin("conversations as c", (join) =>
    join.onRef("c.id", "=", "m.conversation_id").onRef("c.workspace_id", "=", "m.workspace_id"),
  )
  .select([
    "m.id as id",
    "m.conversation_id as conversation_id",
    // A saved report shows a question, never analyses it: the words a person reads of it.
    visibleQuestionColumns("m.content", "m.metadata_json").text.as("content"),
    visibleQuestionColumns("m.content", "m.metadata_json").photoCount.as("photo_count"),
    "m.role as role",
    "m.source as source",
    "c.source_channel as source_channel",
    "m.created_at as created_at",
  ])
  .select((eb) => routineStepReplySql(eb.ref("m.metadata_json")).as("routine_step_reply"))
  .where("m.workspace_id", "=", input.workspaceId)
  .where("m.id", "in", [...new Set(input.messageIds)]);

/** Reauthorizes a saved question at read time: still a question by the rule its report was counted with. */
const isShownAudiencePulseQuestion = (row: RehydratedQuestionRow): boolean => isAudiencePulseQuestion({
  role: row.role,
  source: row.source,
  sourceChannel: row.source_channel,
  routineStepReply: row.routine_step_reply,
});

const AUDIENCE_PULSE_ANSWER_WINDOW_QUERY_CONCURRENCY = 8;

const readAudiencePulseAnswerWindows = async (
  db: Db,
  input: {
    workspaceId: string;
    analysisEnd: Date;
    questions: AudiencePulseEligibleQuestionMetadataRow[];
    signal?: AbortSignal;
  },
): Promise<Map<string, AudiencePulseConversationMessageRow[]>> => {
  const windows = new Map<string, AudiencePulseConversationMessageRow[]>();
  for (let index = 0; index < input.questions.length; index += AUDIENCE_PULSE_ANSWER_WINDOW_QUERY_CONCURRENCY) {
    input.signal?.throwIfAborted();
    const batch = input.questions.slice(index, index + AUDIENCE_PULSE_ANSWER_WINDOW_QUERY_CONCURRENCY);
    const results = await Promise.all(batch.map(async (question) => ({
      questionId: question.id,
      message: await buildAudiencePulseQuestionAnswerQuery(db, {
        workspaceId: input.workspaceId,
        analysisEnd: input.analysisEnd,
        question,
      }).executeTakeFirst() as AudiencePulseConversationMessageRow | undefined,
    })));
    for (const result of results) {
      windows.set(result.questionId, result.message ? [result.message] : []);
    }
  }
  return windows;
};

/**
 * How many ids one IN-list carries. A window can hold more eligible questions than Postgres's
 * 65,535 bind parameters, so an id list built from all of them is asked for in chunks.
 */
export const AUDIENCE_PULSE_ID_LIST_CHUNK_SIZE = 10_000;

export const listAudiencePulseAssessmentsInChunks = async (
  repository: Pick<AnswerCoverageRepositoryPort, "listByRequestMessageIds">,
  input: { workspaceId: string; requestMessageIds: readonly string[]; chunkSize?: number; signal?: AbortSignal },
): Promise<Map<string, AnswerCoverageRecord>> => {
  const chunkSize = input.chunkSize ?? AUDIENCE_PULSE_ID_LIST_CHUNK_SIZE;
  const assessments = new Map<string, AnswerCoverageRecord>();
  for (let index = 0; index < input.requestMessageIds.length; index += chunkSize) {
    input.signal?.throwIfAborted();
    const chunk = await repository.listByRequestMessageIds({
      workspaceId: input.workspaceId,
      requestMessageIds: input.requestMessageIds.slice(index, index + chunkSize),
    });
    for (const [requestMessageId, record] of chunk) assessments.set(requestMessageId, record);
  }
  return assessments;
};

/** The verdict alone: an outcome leaves the window without the request an assessment restates. */
const textFreeAssessment = (assessment: AnswerCoverageAssessment): AnswerCoverageAssessment =>
  assessment.availability === "assessed"
    ? {
        availability: "assessed",
        coverage: assessment.coverage,
        reason: assessment.reason,
        schemaVersion: assessment.schemaVersion,
        producer: assessment.producer,
      }
    : { availability: assessment.availability };

type AudiencePulseQuestionClassification = Omit<AudiencePulseQuestionOutcome, "reference">;

/**
 * A confirmed semantic assessment decides; an unconfirmed one leaves the question unassessed; with
 * no assessment record the paired answer's grounding decides, as it did before assessments existed.
 */
const classifyAudiencePulseQuestionOutcome = (
  answerWindow: AudiencePulseConversationMessageRow[],
  assessment: AnswerCoverageRecord | undefined,
): AudiencePulseQuestionClassification => {
  const answer = classifyAudiencePulseAnswerWindow(answerWindow);
  const confirmedAssessment = assessment?.assistantMessageId ? assessment : undefined;
  return {
    grounding: answer.grounding,
    ...(confirmedAssessment
      ? { answerCoverage: confirmedAssessment, legacyCoverage: false }
      : assessment ? { legacyCoverage: false } : { legacyCoverage: true }),
    contentGapEligible: confirmedAssessment
      ? audiencePulseCoverageGapEligible(confirmedAssessment)
      : assessment ? false : answer.contentGapEligible,
  };
};

const presentAudiencePulseAnchorMessage = (
  row: AudiencePulseAnchorMessageRow,
): NonNullable<AudiencePulseEvidenceAnchor["nextAssistant"]> => ({
  messageId: row.id,
  role: "assistant",
  source: row.source ?? deriveMessageSourceFromRole(row.role),
  content: row.content,
  createdAt: new Date(row.created_at).toISOString(),
});

const presentAudiencePulseAnchorSource = (
  row: AudiencePulseAnchorMessageRow,
): AudiencePulseEvidenceAnchor["source"] => ({
  messageId: row.id,
  role: "user",
  source: "customer",
  content: row.content,
  photoCount: Number(row.photo_count ?? 0),
  createdAt: new Date(row.created_at).toISOString(),
});

/**
 * Chat-owned persistence adapter. Audience Pulse consumes only this narrow source so
 * it cannot select message rows or reinterpret pairing/authorship rules itself.
 */
export class PostgresAudiencePulseHistorySource implements AudiencePulseHistorySource, AudiencePulseQuestionSource {
  constructor(
    private readonly db: Db,
    private readonly answerCoverageRepository?: Pick<AnswerCoverageRepositoryPort, "listByRequestMessageIds">,
  ) {}

  /** Reuses the eligible-question predicate this file already owns; adds no new rule. */
  async listEligibleQuestionIds(input: {
    workspaceId: string;
    analysisStart: Date;
    analysisEnd: Date;
  }): Promise<string[]> {
    const rows = await buildAudiencePulseEligibleQuestionQuery(this.db, input)
      .select(["m.id as id"])
      .orderBy("m.created_at", "asc")
      .orderBy("m.id", "asc")
      .execute();
    return rows.map((row) => row.id);
  }

  async read(input: {
    workspaceId: string;
    analysisStart: Date;
    analysisEnd: Date;
  }): Promise<AudiencePulseHistorySnapshot> {
    // Aggregates remain exact in SQL either way; the evidence read below now covers
    // every eligible question in the window rather than a bounded sample of it
    // (spec 956 FR-003).
    const aggregateRows = await buildAudiencePulseAggregateQuery(this.db, input)
      .execute() as AudiencePulseAggregateRow[];
    const populationSize = Number(aggregateRows[0]?.population_size ?? "0");
    const aggregateWeeklyVolume = aggregateRows.map((row) => ({
      weekStart: new Date(row.week_start).toISOString(),
      visitorQuestionCount: Number(row.visitor_question_count),
      conversationCount: Number(row.conversation_count),
    }));
    const weeklyVolume = completeAudiencePulseWeeklyVolume({
      analysisStart: input.analysisStart,
      analysisEnd: input.analysisEnd,
      aggregate: aggregateWeeklyVolume,
    });
    if (populationSize === 0) {
      return {
        period: { start: input.analysisStart, end: input.analysisEnd },
        coverage: { populationSize, sampleSize: 0, sampled: false },
        weeklyVolume,
        evidence: [],
      };
    }

    const rows = await buildAudiencePulseEligibleQuestionContentQuery(this.db, input)
      .execute() as AudiencePulseEligibleQuestionRow[];
    const outcomes = await this.classifyQuestions(input, rows);

    // The message id doubles as the evidence id: the census's own membership is
    // keyed by message id, so a topic's member ids resolve directly against this
    // population with no separate translation table.
    const evidence: AudiencePulseEvidence[] = rows.map((question) => ({
      id: question.id,
      reference: { messageId: question.id, conversationId: question.conversation_id },
      question: question.content,
      displayQuestion: question.display_content ?? question.content,
      questionPhotoCount: Number(question.photo_count ?? 0),
      weekStart: audiencePulseWeekStartUtc(question.created_at),
      day: audiencePulseUtcDay(new Date(question.created_at)),
      channel: question.source_channel,
      ...outcomes.get(question.id)!,
    }));

    return {
      period: { start: input.analysisStart, end: input.analysisEnd },
      coverage: {
        populationSize,
        sampleSize: evidence.length,
        sampled: false,
      },
      weeklyVolume,
      evidence,
    };
  }

  async readPeriodOutcomes(input: {
    workspaceId: string;
    analysisStart: Date;
    analysisEnd: Date;
    signal?: AbortSignal;
  }): Promise<AudiencePulseQuestionOutcome[]> {
    input.signal?.throwIfAborted();
    // Metadata only: an outcome needs who asked and what happened, never what was asked.
    const rows = await buildAudiencePulseEligibleQuestionQuery(this.db, input)
      .select([
        "m.id as id",
        "m.conversation_id as conversation_id",
        "m.created_at as created_at",
        "c.source_channel as source_channel",
      ])
      .orderBy("m.created_at", "asc")
      .orderBy("m.id", "asc")
      .execute() as AudiencePulseEligibleQuestionMetadataRow[];
    if (rows.length === 0) return [];
    const classifications = await this.classifyQuestions(input, rows);
    return rows.map((question) => {
      const { answerCoverage, ...classification } = classifications.get(question.id)!;
      return {
        reference: { conversationId: question.conversation_id },
        ...classification,
        ...(answerCoverage ? { answerCoverage: textFreeAssessment(answerCoverage) } : {}),
      };
    });
  }

  /** Pairs each question with its answer and its recorded assessment, bounded by the window's end. */
  private async classifyQuestions(
    input: { workspaceId: string; analysisEnd: Date; signal?: AbortSignal },
    questions: AudiencePulseEligibleQuestionMetadataRow[],
  ): Promise<Map<string, AudiencePulseQuestionClassification>> {
    const answerWindows = await readAudiencePulseAnswerWindows(this.db, {
      workspaceId: input.workspaceId,
      analysisEnd: input.analysisEnd,
      questions,
      signal: input.signal,
    });
    const assessments = this.answerCoverageRepository
      ? await listAudiencePulseAssessmentsInChunks(this.answerCoverageRepository, {
          workspaceId: input.workspaceId,
          requestMessageIds: questions.map((question) => question.id),
          signal: input.signal,
        })
      : new Map<string, AnswerCoverageRecord>();
    return new Map(questions.map((question) => [
      question.id,
      classifyAudiencePulseQuestionOutcome(answerWindows.get(question.id) ?? [], assessments.get(question.id)),
    ]));
  }

  async rehydrate(input: {
    workspaceId: string;
    references: AudiencePulsePromptEvidenceReference[];
  }): Promise<Map<string, AudiencePulseHydratedEvidence>> {
    if (input.references.length === 0) return new Map();
    const rows = await buildAudiencePulseQuestionsByIdQuery(this.db, {
      workspaceId: input.workspaceId,
      messageIds: input.references.map((reference) => reference.messageId),
    }).execute() as RehydratedQuestionRow[];
    const rowBySource = new Map(rows.map((row) => [`${row.id}:${row.conversation_id}`, row]));
    const hydrated = new Map<string, AudiencePulseHydratedEvidence>();
    for (const reference of input.references) {
      const row = rowBySource.get(`${reference.messageId}:${reference.conversationId}`);
      if (!row || !isShownAudiencePulseQuestion(row)) {
        continue;
      }
      hydrated.set(reference.evidenceId, {
        evidenceId: reference.evidenceId,
        conversationId: reference.conversationId,
        messageId: row.id,
        question: row.content.slice(0, AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS),
        questionPhotoCount: Number(row.photo_count),
      });
    }
    return hydrated;
  }

  async readQuestions(input: {
    workspaceId: string;
    messageIds: readonly string[];
    analysisEnd: Date;
  }): Promise<Map<string, AudiencePulseQuestionRecord>> {
    if (input.messageIds.length === 0) return new Map();
    const rows = (await buildAudiencePulseQuestionsByIdQuery(this.db, input).execute() as RehydratedQuestionRow[])
      .filter(isShownAudiencePulseQuestion);
    if (rows.length === 0) return new Map();
    const classifications = await this.classifyQuestions(input, rows);
    return new Map(rows.map((row) => {
      const { answerCoverage, ...classification } = classifications.get(row.id)!;
      return [row.id, {
        conversationId: row.conversation_id,
        messageId: row.id,
        question: row.content.slice(0, AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS),
        questionPhotoCount: Number(row.photo_count),
        askedAt: new Date(row.created_at),
        ...classification,
        // The verdict alone: a listed question never carries the request an assessment restates.
        ...(answerCoverage ? { answerCoverage: textFreeAssessment(answerCoverage) } : {}),
      }];
    }));
  }

  async readEvidenceAnchor(input: {
    workspaceId: string;
    conversationId: string;
    messageId: string;
  }): Promise<AudiencePulseEvidenceAnchor | null> {
    const source = await buildAudiencePulseEvidenceAnchorTargetQuery(this.db, input)
      .executeTakeFirst() as AudiencePulseAnchorMessageRow | undefined;
    if (!source) return null;
    const boundary = await buildAudiencePulseEvidenceAnchorNextAssistantQuery(this.db, {
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      source,
    }).executeTakeFirst() as AudiencePulseAnchorMessageRow | undefined;

    return {
      conversationId: input.conversationId,
      source: presentAudiencePulseAnchorSource(source),
      nextAssistant: boundary?.role === "assistant"
        ? presentAudiencePulseAnchorMessage(boundary)
        : null,
    };
  }
}
