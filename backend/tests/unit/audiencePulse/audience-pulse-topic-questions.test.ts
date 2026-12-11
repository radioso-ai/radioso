import { describe, expect, it } from "vitest";

import {
  listAudiencePulseTopicQuestions,
  type AudiencePulseTopicQuestionDependencies,
} from "../../../src/modules/audiencePulse/services/topicQuestions.js";
import type {
  AudiencePulseQuestionRecord,
  AudiencePulseSnapshotRecord,
} from "../../../src/modules/audiencePulse/contracts.js";
import type { AudiencePulseStoredReport } from "../../../src/modules/audiencePulse/domain/report.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const TOPIC_ID = "66666666-6666-4666-8666-666666666666";
const OTHER_TOPIC_ID = "77777777-7777-4777-8777-777777777777";
const RUN_ID = "88888888-8888-4888-8888-888888888888";
const PERIOD_END = new Date("2026-07-31T00:00:00.000Z");
const GENERATED_AT = "2026-07-31T00:00:05.000Z";

/** Only what the question list reads of a saved report: its themes, its census run, and its period. */
const snapshotWith = (report: { themeIds: string[]; censusRunId?: string }): AudiencePulseSnapshotRecord => ({
  workspaceId: WORKSPACE_ID,
  revision: "revision-1",
  period: { start: new Date("2026-07-01T00:00:00.000Z"), end: PERIOD_END },
  generatedAt: new Date(GENERATED_AT),
  report: {
    generatedAt: GENERATED_AT,
    ...(report.censusRunId ? { censusRunId: report.censusRunId } : {}),
    themes: report.themeIds.map((id) => ({ id })),
  } as unknown as AudiencePulseStoredReport,
  promptEvidenceRefs: [],
});

const memberId = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const recordFor = (messageId: string, overrides: Partial<AudiencePulseQuestionRecord> = {}): AudiencePulseQuestionRecord => ({
  messageId,
  conversationId: `conversation-${messageId.slice(-2)}`,
  question: `Question ${messageId.slice(-2)}`,
  questionPhotoCount: 0,
  askedAt: new Date("2026-07-20T09:00:00.000Z"),
  grounding: "grounded",
  legacyCoverage: true,
  contentGapEligible: false,
  ...overrides,
});

interface Calls {
  memberReads: Array<{ workspaceId: string; runId: string; topicId: string; offset: number; limit: number }>;
  questionReads: Array<{ workspaceId: string; messageIds: readonly string[]; analysisEnd: Date }>;
}

const dependenciesWith = (input: {
  snapshot: AudiencePulseSnapshotRecord | null;
  members?: string[];
  withheld?: ReadonlySet<string>;
  records?: Record<string, Partial<AudiencePulseQuestionRecord>>;
}): { deps: AudiencePulseTopicQuestionDependencies; calls: Calls } => {
  const calls: Calls = { memberReads: [], questionReads: [] };
  const members = input.members ?? [];
  const deps: AudiencePulseTopicQuestionDependencies = {
    snapshotStore: { async find() { return input.snapshot; } },
    topicMembers: {
      async listTopicMembers(read) {
        calls.memberReads.push(read);
        return { messageIds: members.slice(read.offset, read.offset + read.limit), total: members.length };
      },
    },
    questionSource: {
      async readQuestions(read) {
        calls.questionReads.push(read);
        return new Map(read.messageIds
          .filter((messageId) => !input.withheld?.has(messageId))
          .map((messageId) => [messageId, recordFor(messageId, input.records?.[messageId])]));
      },
    },
  };
  return { deps, calls };
};

const list = (
  deps: AudiencePulseTopicQuestionDependencies,
  page: { offset?: number; limit?: number; reportGeneratedAt?: string } = {},
) =>
  listAudiencePulseTopicQuestions(deps, {
    workspaceId: WORKSPACE_ID,
    topicId: TOPIC_ID,
    reportGeneratedAt: page.reportGeneratedAt ?? GENERATED_AT,
    offset: page.offset ?? 0,
    limit: page.limit ?? 25,
  });

describe("listAudiencePulseTopicQuestions", () => {
  it("answers report_changed when the workspace no longer has a saved report", async () => {
    const { deps, calls } = dependenciesWith({ snapshot: null });

    expect(await list(deps)).toEqual({ kind: "report_changed" });
    expect(calls.memberReads).toEqual([]);
  });

  it("answers report_changed when the saved report is not the one the page rendered, without reading members", async () => {
    const { deps, calls } = dependenciesWith({
      snapshot: snapshotWith({ themeIds: [TOPIC_ID], censusRunId: RUN_ID }),
      members: [memberId(1)],
    });

    expect(await list(deps, { reportGeneratedAt: "2026-07-30T00:00:05.000Z" })).toEqual({ kind: "report_changed" });
    expect(calls.memberReads).toEqual([]);
  });

  it("matches the rendered report by instant, whatever the offset it was written with", async () => {
    const { deps } = dependenciesWith({
      snapshot: snapshotWith({ themeIds: [TOPIC_ID], censusRunId: RUN_ID }),
      members: [memberId(1)],
    });

    expect(await list(deps, { reportGeneratedAt: "2026-07-31T02:00:05+02:00" })).toMatchObject({ kind: "completed" });
  });

  it("answers topic_not_in_report for a topic the saved report does not show, without reading members", async () => {
    const { deps, calls } = dependenciesWith({
      snapshot: snapshotWith({ themeIds: [OTHER_TOPIC_ID], censusRunId: RUN_ID }),
      members: [memberId(1)],
    });

    expect(await list(deps)).toEqual({ kind: "topic_not_in_report" });
    expect(calls.memberReads).toEqual([]);
    expect(calls.questionReads).toEqual([]);
  });

  it("answers report_predates_question_lists for a topic in a report saved without its census run", async () => {
    const { deps, calls } = dependenciesWith({
      snapshot: snapshotWith({ themeIds: [TOPIC_ID] }),
      members: [memberId(1)],
    });

    expect(await list(deps)).toEqual({ kind: "report_predates_question_lists" });
    expect(calls.memberReads).toEqual([]);
  });

  it("reads one page of the topic's members from the report's census run, in member order, with each answer status", async () => {
    const members = [memberId(1), memberId(2), memberId(3), memberId(4)];
    const { deps, calls } = dependenciesWith({
      snapshot: snapshotWith({ themeIds: [TOPIC_ID], censusRunId: RUN_ID }),
      members,
      records: {
        [memberId(1)]: { question: "Which plan includes exports?", askedAt: new Date("2026-07-30T10:00:00.000Z") },
        [memberId(2)]: {
          question: "Do you ship to Iceland?",
          questionPhotoCount: 2,
          grounding: "no_support",
          contentGapEligible: true,
        },
        [memberId(3)]: {
          answerCoverage: {
            availability: "assessed",
            coverage: "unanswered",
            reason: "intentional_scope_boundary",
            schemaVersion: 1,
            producer: "assessor",
          },
          legacyCoverage: false,
        },
      },
    });

    const result = await list(deps, { offset: 0, limit: 3 });

    expect(calls.memberReads).toEqual([{ workspaceId: WORKSPACE_ID, runId: RUN_ID, topicId: TOPIC_ID, offset: 0, limit: 3 }]);
    expect(calls.questionReads).toEqual([{
      workspaceId: WORKSPACE_ID,
      messageIds: members.slice(0, 3),
      analysisEnd: PERIOD_END,
    }]);
    expect(result).toEqual({
      kind: "completed",
      page: {
        questions: [
          {
            conversationId: "conversation-01",
            messageId: memberId(1),
            question: "Which plan includes exports?",
            questionPhotoCount: 0,
            askedAt: "2026-07-30T10:00:00.000Z",
            answerStatus: "answered",
            contentGapEligible: false,
          },
          {
            conversationId: "conversation-02",
            messageId: memberId(2),
            question: "Do you ship to Iceland?",
            questionPhotoCount: 2,
            askedAt: "2026-07-20T09:00:00.000Z",
            answerStatus: "unanswered",
            contentGapEligible: true,
          },
          {
            conversationId: "conversation-03",
            messageId: memberId(3),
            question: "Question 03",
            questionPhotoCount: 0,
            askedAt: "2026-07-20T09:00:00.000Z",
            answerStatus: "out_of_scope",
            contentGapEligible: false,
          },
        ],
        total: 4,
        nextOffset: 3,
      },
    });
  });

  it("ends the list on its last page", async () => {
    const { deps } = dependenciesWith({
      snapshot: snapshotWith({ themeIds: [TOPIC_ID], censusRunId: RUN_ID }),
      members: [memberId(1), memberId(2), memberId(3)],
    });

    const result = await list(deps, { offset: 2, limit: 25 });

    expect(result.kind === "completed" ? result.page : null).toEqual({
      questions: [expect.objectContaining({ messageId: memberId(3) })],
      total: 3,
      nextOffset: null,
    });
  });

  it("leaves out a member the history no longer shows, keeps the member total, and still moves past it", async () => {
    const { deps } = dependenciesWith({
      snapshot: snapshotWith({ themeIds: [TOPIC_ID], censusRunId: RUN_ID }),
      members: [memberId(1), memberId(2), memberId(3), memberId(4)],
      withheld: new Set([memberId(1), memberId(2)]),
    });

    const first = await list(deps, { offset: 0, limit: 2 });
    const second = await list(deps, { offset: 2, limit: 2 });

    expect(first).toEqual({ kind: "completed", page: { questions: [], total: 4, nextOffset: 2 } });
    expect(second.kind === "completed" ? second.page : null).toEqual({
      questions: [
        expect.objectContaining({ messageId: memberId(3) }),
        expect.objectContaining({ messageId: memberId(4) }),
      ],
      total: 4,
      nextOffset: null,
    });
  });

  it("reads no question text for a page past the end", async () => {
    const { deps, calls } = dependenciesWith({
      snapshot: snapshotWith({ themeIds: [TOPIC_ID], censusRunId: RUN_ID }),
      members: [memberId(1)],
    });

    const result = await list(deps, { offset: 5, limit: 25 });

    expect(result).toEqual({ kind: "completed", page: { questions: [], total: 1, nextOffset: null } });
    expect(calls.questionReads).toEqual([]);
  });
});
