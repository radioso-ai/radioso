import { backgroundJobHandler, type BackgroundJobHandlerRegistration, type BackgroundJobQueue } from "../../shared/background-jobs/index.js";
import { readBriefFacts, slotOf, type BriefFacts } from "./briefFacts.js";
import type { BriefRecord, BriefStore, OnboardingMessages } from "./contracts/briefs.js";
import type { DocumentExcerpts, DraftAnswerCitation, DraftAnswerProbe, SourceProgress } from "./contracts/reading.js";
import { SLOT_URL_MAX_LENGTH, type SlotValue } from "./contracts/slots.js";
import { firstAnswerJob, onboardingJobRequests, questionDigest } from "./jobs.js";
import { completed, countDroppedUrls, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";

const MAX_CITED = 5;

interface FirstAnswerJobDependencies extends OnboardingObservability {
  readonly briefs: BriefStore;
  readonly progress: SourceProgress;
  readonly probe: Pick<DraftAnswerProbe, "ask">;
  readonly excerpts: DocumentExcerpts;
  readonly jobs: Pick<BackgroundJobQueue, "enqueue">;
  /** The brief's Ray thread, where the answer's card is posted. */
  readonly messages?: OnboardingMessages | null;
}

class FirstAnswerTurnRunningError extends Error {
  constructor() {
    super("The first answer's Test Chat turn is still running");
    this.name = "FirstAnswerTurnRunningError";
  }
}

class FirstAnswerTurnFailedError extends Error {
  constructor(readonly failureCode: string | null) {
    super("The first answer's Test Chat turn did not complete");
    this.name = "FirstAnswerTurnFailedError";
  }
}

/** What was ready when the turn ran: the card says "41 pages read so far", never more. */
const readSoFar = (facts: BriefFacts): SlotValue<"first_answer">["readSoFar"] => ({
  pages: facts.sources.reduce((total, source) => total + (source.website?.crawl?.pagesReady ?? 0), 0),
  files: facts.sources.filter((source) => source.document?.status === "ready").length,
});

/** One entry per cited document, in the order the answer cites them, with its page and read position. */
const citedSources = async (deps: FirstAnswerJobDependencies, workspaceId: string, citations: readonly DraftAnswerCitation[]): Promise<SlotValue<"first_answer">["cited"]> => {
  const firstPerDocument = citations
    .filter((citation, index, all) => all.findIndex((other) => other.documentId === citation.documentId) === index)
    .slice(0, MAX_CITED);
  if (firstPerDocument.length === 0) return [];
  const [pages, positions] = await Promise.all([
    deps.excerpts.chunkPages({ workspaceId, chunkIds: firstPerDocument.map((citation) => citation.chunkId) }),
    deps.progress.readPositions({ workspaceId, documentIds: firstPerDocument.map((citation) => citation.documentId) }),
  ]);
  // A source address the slot cannot store is left out, and the source is still cited.
  const storable = (url: string | null): url is string => url !== null && url.length <= SLOT_URL_MAX_LENGTH;
  countDroppedUrls(deps, { job: firstAnswerJob.kind, count: firstPerDocument.filter((citation) => citation.sourceUrl !== null && !storable(citation.sourceUrl)).length });
  return firstPerDocument.map((citation) => ({
    documentId: citation.documentId,
    title: citation.title.slice(0, 500),
    url: storable(citation.sourceUrl) ? citation.sourceUrl : null,
    page: pages.get(citation.chunkId) ?? null,
    readPosition: positions.get(citation.documentId) ?? null,
  }));
};

/**
 * The first-answer card, posted to the brief's thread after the answer is on the brief. A post that
 * fails fails the job, and the retry finds the answer stored and posts again without asking the
 * draft twice; the post is keyed by its question, so a repeat posts nothing more.
 */
const postFirstAnswer = async (deps: FirstAnswerJobDependencies, brief: BriefRecord, digest: string, answer: SlotValue<"first_answer">): Promise<void> => {
  if (!deps.messages || brief.copilotConversationId === null) return;
  await deps.messages.post({
    workspaceId: brief.workspaceId,
    conversationId: brief.copilotConversationId,
    operatorUserId: brief.operatorUserId,
    eventId: `onboarding.first_answer_ready:${digest}`,
    event: { kind: "onboarding.first_answer_ready", facts: { citedSources: answer.cited.length, pagesRead: answer.readSoFar.pages, filesRead: answer.readSoFar.files } },
    language: brief.operatorLanguage,
    card: { cardType: "first_answer", cardRef: { briefId: brief.id, questionDigest: digest } },
  });
};

const firstAnswer = async (
  deps: FirstAnswerJobDependencies,
  payload: { workspaceId: string; briefId: string; questionDigest: string },
  signal: AbortSignal,
): Promise<OnboardingJobResult> => {
  const brief = await deps.briefs.find(payload);
  if (!brief) return skipped("brief_gone");
  const facts = await readBriefFacts(deps, brief);
  if (facts.question.kind !== "recorded" || questionDigest(facts.question.text) !== payload.questionDigest) return skipped("stale_question");
  if (facts.gate.state === "answered") {
    if (facts.firstAnswer) await postFirstAnswer(deps, brief, payload.questionDigest, facts.firstAnswer);
    return skipped("already_done");
  }
  if (facts.gate.state !== "open") return skipped("not_ready");

  const question = facts.question.text;
  const answer = await deps.probe.ask({
    workspaceId: brief.workspaceId,
    agentId: brief.agentId,
    question,
    idempotencyKey: `${firstAnswerJob.kind}:${brief.id}:${payload.questionDigest}`,
    signal,
  });
  if (answer.outcome === "in_progress") throw new FirstAnswerTurnRunningError();
  if (answer.outcome === "usage_limit") {
    await deps.briefs.recordFirstAnswerEnded({ briefId: brief.id, questionDigest: payload.questionDigest, reason: "usage_limit" });
    return skipped("usage_limit");
  }
  if (answer.outcome === "failed") throw new FirstAnswerTurnFailedError(answer.failureCode);

  const value: SlotValue<"first_answer"> = {
    question,
    testSessionId: answer.testSessionId,
    turnId: answer.turnId,
    attemptId: answer.attemptId,
    readSoFar: readSoFar(facts),
    cited: await citedSources(deps, brief.workspaceId, answer.citations),
  };
  await deps.briefs.writeSlot({ briefId: brief.id, key: "first_answer", value, origin: "generated", status: "settled", sourceRef: null });
  // The voices' sample replies rewrite this answer, so they are written for it.
  await deps.jobs.enqueue(onboardingJobRequests.identityOptions({ workspaceId: brief.workspaceId, briefId: brief.id, questionDigest: payload.questionDigest }));

  const asked = slotOf(facts.slots, "first_question")?.record.updatedAt;
  if (asked) {
    deps.metrics?.observeHistogram("onboarding_first_answer_seconds", {
      help: "From the first question recorded to its answer stored on the brief.",
      value: Math.max(0, Date.now() - asked.getTime()) / 1000,
      buckets: [5, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600],
    });
  }
  await postFirstAnswer(deps, brief, payload.questionDigest, value);
  return completed;
};

/**
 * `onboarding.first_answer`: the draft answers the operator's question through the real pipeline,
 * once per question. A job that gives up says so on the brief, so sync does not ask again.
 */
export const createFirstAnswerJobHandler = (deps: FirstAnswerJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(
    firstAnswerJob,
    (payload, context) => runOnboardingJob(deps, { kind: firstAnswerJob.kind, ...payload }, context, () => firstAnswer(deps, payload, context.signal)),
    {
      onDeadLetter: async (payload, { transaction }) => {
        if (payload) await deps.briefs.recordFirstAnswerEnded({ briefId: payload.briefId, questionDigest: payload.questionDigest, reason: "answer_failed" }, transaction);
      },
    },
  );
