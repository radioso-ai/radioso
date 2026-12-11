import { answerStatus } from "../domain/answerStatus.js";
import type {
  AudiencePulseQuestionRecord,
  AudiencePulseQuestionSource,
  AudiencePulseSnapshotStore,
  AudiencePulseTopicQuestion,
  AudiencePulseTopicQuestionsResult,
} from "../contracts.js";
import type { TopicRepositoryPort } from "../contracts/topicCensus.js";

/**
 * The census knows which questions a topic holds and never what they say; chat knows what they say
 * and whether they may still be shown, and never which topic they are in. The list composes the two.
 */
export interface AudiencePulseTopicQuestionDependencies {
  snapshotStore: Pick<AudiencePulseSnapshotStore, "find">;
  topicMembers: Pick<TopicRepositoryPort, "listTopicMembers">;
  questionSource: AudiencePulseQuestionSource;
}

const presentQuestion = (record: AudiencePulseQuestionRecord): AudiencePulseTopicQuestion => ({
  conversationId: record.conversationId,
  messageId: record.messageId,
  question: record.question,
  questionPhotoCount: record.questionPhotoCount,
  askedAt: record.askedAt.toISOString(),
  // The rule behind the topic's answer counts and its examples' labels.
  answerStatus: answerStatus(record),
  // The flag the bar counts "No answer in your content" by, so a label can follow it.
  contentGapEligible: record.contentGapEligible,
});

/**
 * One page of a saved report's topic, read from the census run that report rendered: the list
 * holds exactly the questions the topic's count counted, less any chat no longer shows.
 */
export const listAudiencePulseTopicQuestions = async (
  deps: AudiencePulseTopicQuestionDependencies,
  input: { workspaceId: string; topicId: string; reportGeneratedAt: string; offset: number; limit: number },
): Promise<AudiencePulseTopicQuestionsResult> => {
  const snapshot = await deps.snapshotStore.find(input.workspaceId);
  if (!snapshot || Date.parse(snapshot.report.generatedAt) !== Date.parse(input.reportGeneratedAt)) {
    return { kind: "report_changed" };
  }
  if (!snapshot.report.themes.some((theme) => theme.id === input.topicId)) {
    return { kind: "topic_not_in_report" };
  }
  const runId = snapshot.report.censusRunId;
  if (!runId) return { kind: "report_predates_question_lists" };

  const members = await deps.topicMembers.listTopicMembers({
    workspaceId: input.workspaceId,
    runId,
    topicId: input.topicId,
    offset: input.offset,
    limit: input.limit,
  });
  const records = members.messageIds.length === 0
    ? new Map<string, AudiencePulseQuestionRecord>()
    : await deps.questionSource.readQuestions({
        workspaceId: input.workspaceId,
        messageIds: members.messageIds,
        analysisEnd: snapshot.period.end,
      });
  const questions = members.messageIds.flatMap((messageId) => {
    const record = records.get(messageId);
    return record ? [presentQuestion(record)] : [];
  });
  // Paged by member, not by question shown: a member chat withholds is passed over, never retried.
  const scanned = input.offset + members.messageIds.length;
  return {
    kind: "completed",
    page: {
      questions,
      total: members.total,
      nextOffset: members.messageIds.length > 0 && scanned < members.total ? scanned : null,
    },
  };
};
