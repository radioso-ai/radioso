import type { FirstAnswerEndReason, NotesIngestEndReason } from "../contracts/briefs.js";
import type { CrawlProgress, DocumentProgress, RankedPageState } from "../contracts/reading.js";

/** With nothing ranked, the first answer waits for this many ready pages, or the end of the crawl. */
const FIRST_ANSWER_PAGES_WITHOUT_RANKING = 20;

export type QuestionState =
  | { readonly kind: "missing" }
  | { readonly kind: "skipped" }
  | { readonly kind: "recorded"; readonly text: string };

interface SourceFactsBase {
  readonly sourceId: string;
  /** Given before the first question was answered. */
  readonly beforeFirstQuestion: boolean;
}

export type SourceFacts =
  | (SourceFactsBase & {
    readonly kind: "website";
    /** The plan left no room to start the crawl. */
    readonly refused: boolean;
    /** The crawl's start gave up; it starts again only when the operator gives the site again. */
    readonly startFailed: boolean;
    /** Null until the crawl starts. */
    readonly crawl: CrawlProgress | null;
    /** The pages ranked for the first question; null until the ranking lands. Empty when nothing was ranked. */
    readonly ranking: { readonly urls: readonly string[] } | null;
    readonly rankedPages: readonly RankedPageState[];
  })
  | (SourceFactsBase & { readonly kind: "file" | "text"; readonly document: DocumentProgress | null })
  | (SourceFactsBase & { readonly kind: "tell_myself" });

/** What the first answer is waiting for, as typed facts the thread can word. */
export type GateWait =
  | { readonly kind: "first_question" }
  | { readonly kind: "crawl_start"; readonly sourceId: string }
  | { readonly kind: "ranking"; readonly sourceId: string }
  | { readonly kind: "ranked_pages"; readonly sourceId: string; readonly pending: number }
  | { readonly kind: "crawl"; readonly sourceId: string; readonly pagesReady: number; readonly pagesNeeded: number }
  | { readonly kind: "document"; readonly sourceId: string; readonly documentId: string };

export const firstAnswerClosedReasons = ["question_skipped", "no_material", "notes_only", "nothing_readable", "usage_limit", "answer_failed"] as const;
export type FirstAnswerClosedReason = (typeof firstAnswerClosedReasons)[number];

export type FirstAnswerGate =
  | { readonly state: "open" }
  | { readonly state: "waiting"; readonly waitingFor: readonly GateWait[] }
  | { readonly state: "closed"; readonly reason: FirstAnswerClosedReason }
  | { readonly state: "answered" };

type WebsiteFacts = Extract<SourceFacts, { kind: "website" }>;
type DocumentFacts = Extract<SourceFacts, { kind: "file" | "text" }>;

/** A crawl that stopped and whose pages all finished processing. */
const crawlFinished = (crawl: CrawlProgress): boolean => crawl.status === "ended" && crawl.pagesProcessing === 0;

const websiteWait = (source: WebsiteFacts): GateWait | null => {
  if (source.refused) return null;
  if (source.crawl === null) return source.startFailed ? null : { kind: "crawl_start", sourceId: source.sourceId };
  if (crawlFinished(source.crawl)) return null;
  if (source.ranking === null) return { kind: "ranking", sourceId: source.sourceId };
  if (source.ranking.urls.length > 0) {
    const pending = source.rankedPages.filter((page) => page.state === "pending").length;
    return pending === 0 ? null : { kind: "ranked_pages", sourceId: source.sourceId, pending };
  }
  return source.crawl.pagesReady >= FIRST_ANSWER_PAGES_WITHOUT_RANKING
    ? null
    : { kind: "crawl", sourceId: source.sourceId, pagesReady: source.crawl.pagesReady, pagesNeeded: FIRST_ANSWER_PAGES_WITHOUT_RANKING };
};

const documentWait = (source: DocumentFacts): GateWait | null =>
  source.document?.status === "processing"
    ? { kind: "document", sourceId: source.sourceId, documentId: source.document.documentId }
    : null;

const readable = (source: WebsiteFacts | DocumentFacts): boolean =>
  source.kind === "website" ? (source.crawl?.pagesReady ?? 0) > 0 : source.document?.status === "ready";

/**
 * Whether the first answer may run. Its targets are every site and every file or text given before
 * the question was answered; with none of those, the first material given after it. It waits until
 * each target has been read as far as the question needs, then runs only if something is readable,
 * so the answer never claims material it could not read. An answer that ended without one stays
 * closed with its reason until the question or the material changes.
 */
export const decideFirstAnswer = (input: {
  readonly question: QuestionState;
  readonly answered: boolean;
  /** The first answer to this question ended without an answer, and no source came since. */
  readonly ended?: FirstAnswerEndReason | null;
  readonly sources: readonly SourceFacts[];
}): FirstAnswerGate => {
  if (input.answered) return { state: "answered" };
  if (input.question.kind === "skipped") return { state: "closed", reason: "question_skipped" };
  if (input.question.kind === "missing") return { state: "waiting", waitingFor: [{ kind: "first_question" }] };
  if (input.ended) return { state: "closed", reason: input.ended };

  const websites = input.sources.filter((source): source is WebsiteFacts => source.kind === "website");
  const documents = input.sources.filter((source): source is DocumentFacts => source.kind === "file" || source.kind === "text");
  const earlyDocuments = documents.filter((source) => source.beforeFirstQuestion);
  const targetDocuments = websites.length === 0 && earlyDocuments.length === 0 ? documents : earlyDocuments;
  const targets = [...websites, ...targetDocuments];
  if (targets.length === 0) {
    return input.sources.some((source) => source.kind === "tell_myself")
      ? { state: "closed", reason: "notes_only" }
      : { state: "closed", reason: "no_material" };
  }

  const waitingFor = targets.flatMap((target) => {
    const wait = target.kind === "website" ? websiteWait(target) : documentWait(target);
    return wait ? [wait] : [];
  });
  if (waitingFor.length > 0) return { state: "waiting", waitingFor };
  return targets.some(readable) ? { state: "open" } : { state: "closed", reason: "nothing_readable" };
};

/** How far a source has been read, as the plan shows it. */
export const sourceReadingStates = ["waiting_to_start", "reading", "read", "nothing_read", "limited_by_plan", "failed", "waiting_for_notes", "noted"] as const;
export type SourceReadingState = (typeof sourceReadingStates)[number];

/** `notesEnded` is why the signed notes became no document, when they did not. */
export const sourceStateOf = (source: SourceFacts, notesSettled: boolean, notesEnded: NotesIngestEndReason | null = null): SourceReadingState => {
  switch (source.kind) {
    case "website": {
      if (source.refused) return "limited_by_plan";
      if (source.crawl === null) return source.startFailed ? "failed" : "waiting_to_start";
      if (!crawlFinished(source.crawl)) return "reading";
      if (source.crawl.limitedByPlan) return "limited_by_plan";
      return source.crawl.pagesReady > 0 ? "read" : "nothing_read";
    }
    case "file":
    case "text":
      if (source.document === null || source.document.status === "failed") return "failed";
      return source.document.status === "ready" ? "read" : "reading";
    case "tell_myself":
      if (notesEnded) return notesEnded;
      return notesSettled ? "noted" : "waiting_for_notes";
  }
};

/** A source the reading pipeline is still working on, so the plan is worth polling. */
export const isSourceInFlight = (state: SourceReadingState): boolean => state === "waiting_to_start" || state === "reading";
