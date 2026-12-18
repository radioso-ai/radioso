import type { BriefRecord, BriefSlotRecord, BriefSourceRecord, BriefStore, FirstAnswerEndReason } from "./contracts/briefs.js";
import type { DocumentProgress, SourceProgress, WebsiteProgress } from "./contracts/reading.js";
import {
  decideFirstAnswer,
  sourceStateOf,
  type FirstAnswerGate,
  type QuestionState,
  type SourceFacts,
  type SourceReadingState,
} from "./domain/firstAnswerGate.js";
import { readSlotValue, type SlotKey, type SlotValue } from "./contracts/slots.js";
import { questionDigest } from "./jobs.js";

export interface BriefSourceFacts {
  readonly record: BriefSourceRecord;
  readonly facts: SourceFacts;
  readonly website: WebsiteProgress | null;
  readonly rankedUrls: readonly string[] | null;
  readonly document: DocumentProgress | null;
  readonly state: SourceReadingState;
}

/** A brief as the gate, the jobs and the view read it: its rows, and where each source's reading stands. */
export interface BriefFacts {
  readonly brief: BriefRecord;
  readonly sources: readonly BriefSourceFacts[];
  readonly slots: readonly BriefSlotRecord[];
  readonly question: QuestionState;
  readonly firstAnswer: SlotValue<"first_answer"> | null;
  /** The operator's verdict on that first answer; null when they gave none, or gave it on an earlier question's answer. */
  readonly verdict: SlotValue<"first_answer_verdict"> | null;
  readonly gate: FirstAnswerGate;
}

export const slotOf = <K extends SlotKey>(slots: readonly BriefSlotRecord[], key: K): { record: BriefSlotRecord; value: SlotValue<K> | null } | null => {
  const record = slots.find((slot) => slot.key === key);
  return record ? { record, value: readSlotValue(key, record.value) } : null;
};

export const questionStateOf = (slots: readonly BriefSlotRecord[]): QuestionState => {
  const slot = slotOf(slots, "first_question");
  if (slot?.record.status === "skipped") return { kind: "skipped" };
  if (slot?.record.status === "settled" && slot.value) return { kind: "recorded", text: slot.value.text };
  return { kind: "missing" };
};

/** Why the first answer to the current question ended, while no source came since. */
const endedReason = (observed: BriefRecord["observed"], question: QuestionState, sourceCount: number): FirstAnswerEndReason | null => {
  const ended = observed.firstAnswerEnded;
  if (!ended || question.kind !== "recorded" || ended.questionDigest !== questionDigest(question.text)) return null;
  return sourceCount > ended.sources ? null : ended.reason;
};

const rankedUrlsBySource = (slots: readonly BriefSlotRecord[]): Map<string, readonly string[]> =>
  new Map((slotOf(slots, "ranked_pages")?.value?.sources ?? []).map((entry) => [entry.sourceId, entry.urls]));

const websiteFacts = (
  source: BriefSourceRecord,
  observed: BriefRecord["observed"],
  ranked: readonly string[] | null,
  progress: WebsiteProgress | null,
): SourceFacts => ({
  kind: "website",
  sourceId: source.id,
  beforeFirstQuestion: source.beforeFirstQuestion,
  refused: (observed.crawlRefusedSourceIds ?? []).includes(source.id),
  startFailed: (observed.crawlStartFailedSourceIds ?? []).includes(source.id),
  crawl: progress?.crawl ?? null,
  ranking: ranked === null ? null : { urls: ranked },
  rankedPages: progress?.rankedPages ?? [],
});

/** Reads a brief's sources and slots, and the progress of every document and crawl behind them. */
export const readBriefFacts = async (
  deps: { readonly briefs: Pick<BriefStore, "listSources" | "listSlots">; readonly progress: SourceProgress },
  brief: BriefRecord,
): Promise<BriefFacts> => {
  const [records, slots] = await Promise.all([deps.briefs.listSources(brief.id), deps.briefs.listSlots(brief.id)]);
  const documentIds = records.flatMap((source) => (source.kind === "file" || source.kind === "text") && source.documentId ? [source.documentId] : []);
  const documents = documentIds.length === 0 ? [] : await deps.progress.documents({ workspaceId: brief.workspaceId, documentIds });
  const documentsById = new Map(documents.map((document) => [document.documentId, document]));
  const ranked = rankedUrlsBySource(slots);
  const notesSettled = slots.some((slot) => slot.key === "notes" && slot.status === "settled");

  const sources = await Promise.all(records.map(async (record): Promise<BriefSourceFacts> => {
    if (record.kind === "website") {
      const rankedUrls = ranked.get(record.id) ?? null;
      const website = record.documentSourceId
        ? await deps.progress.website({ workspaceId: brief.workspaceId, documentSourceId: record.documentSourceId, crawlJobId: record.crawlJobId, rankedUrls: rankedUrls ?? [] })
        : null;
      const facts = websiteFacts(record, brief.observed, rankedUrls, website);
      return { record, facts, website, rankedUrls, document: null, state: sourceStateOf(facts, notesSettled) };
    }
    if (record.kind === "tell_myself") {
      const facts: SourceFacts = { kind: "tell_myself", sourceId: record.id, beforeFirstQuestion: record.beforeFirstQuestion };
      return { record, facts, website: null, rankedUrls: null, document: null, state: sourceStateOf(facts, notesSettled, brief.observed.notesIngestEnded?.reason ?? null) };
    }
    const document = record.documentId ? documentsById.get(record.documentId) ?? null : null;
    const facts: SourceFacts = { kind: record.kind, sourceId: record.id, beforeFirstQuestion: record.beforeFirstQuestion, document };
    return { record, facts, website: null, rankedUrls: null, document, state: sourceStateOf(facts, notesSettled) };
  }));

  const question = questionStateOf(slots);
  const answer = slotOf(slots, "first_answer")?.value ?? null;
  const firstAnswer = answer && question.kind === "recorded" && answer.question === question.text ? answer : null;
  const judged = slotOf(slots, "first_answer_verdict")?.value ?? null;
  const verdict = firstAnswer && judged?.questionDigest === questionDigest(firstAnswer.question) ? judged : null;
  const gate = decideFirstAnswer({
    question,
    answered: firstAnswer !== null,
    ended: endedReason(brief.observed, question, records.length),
    sources: sources.map((source) => source.facts),
  });
  return { brief, sources, slots, question, firstAnswer, verdict, gate };
};
