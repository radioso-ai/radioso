import type { BriefFacts } from "./briefFacts.js";
import type { BriefSourceKind } from "./contracts/briefs.js";
import type { DocumentFailure } from "./contracts/reading.js";
import type { SetupOutcome } from "./contracts/setupOutcomes.js";
import { isSourceInFlight, type FirstAnswerGate, type SourceReadingState } from "./domain/firstAnswerGate.js";
import type { SlotOrigin, SlotSourceRef, SlotStatus } from "./contracts/slots.js";

export interface OnboardingBriefSourceView {
  readonly id: string;
  readonly kind: BriefSourceKind;
  readonly submittedAt: string;
  readonly beforeFirstQuestion: boolean;
  readonly state: SourceReadingState;
  readonly website: {
    readonly url: string | null;
    readonly crawlJobId: string | null;
    readonly pagesReady: number;
    readonly pagesKnown: number;
    readonly limitedByPlan: boolean;
    /** Null until the pages are ranked for the first question. */
    readonly rankedUrls: readonly string[] | null;
  } | null;
  readonly document: {
    readonly documentId: string;
    readonly title: string;
    readonly status: "processing" | "ready" | "failed";
    readonly failure: DocumentFailure | null;
  } | null;
}

export interface OnboardingBriefSlotView {
  readonly key: string;
  readonly status: SlotStatus;
  readonly origin: SlotOrigin;
  readonly value: unknown;
  readonly sourceRef: SlotSourceRef | null;
  readonly updatedAt: string;
}

/** What still moves without the operator, so the open view keeps syncing. */
export type OnboardingWaitingItem =
  | { readonly kind: "source"; readonly sourceId: string }
  | { readonly kind: "ranking"; readonly sourceId: string }
  | { readonly kind: "first_answer" };

export interface OnboardingBriefView {
  readonly id: string;
  readonly agentId: string;
  readonly version: number;
  readonly operatorLanguage: string | null;
  readonly agentLanguage: string | null;
  readonly copilotConversationId: string | null;
  readonly signed: boolean;
  readonly setupCompleted: boolean;
  readonly sources: readonly OnboardingBriefSourceView[];
  readonly slots: readonly OnboardingBriefSlotView[];
  readonly firstAnswer: FirstAnswerGate;
  /** The five setup outcomes of the agent the brief sets up. */
  readonly outcomes: readonly SetupOutcome[];
  readonly waiting: readonly OnboardingWaitingItem[];
}

export const waitingItems = (facts: BriefFacts): OnboardingWaitingItem[] => [
  ...facts.sources.flatMap((source): OnboardingWaitingItem[] => isSourceInFlight(source.state) ? [{ kind: "source", sourceId: source.record.id }] : []),
  ...(facts.gate.state === "waiting"
    ? facts.gate.waitingFor.flatMap((wait): OnboardingWaitingItem[] => wait.kind === "ranking" ? [{ kind: "ranking", sourceId: wait.sourceId }] : [])
    : []),
  ...(facts.gate.state === "open" ? [{ kind: "first_answer" } as const] : []),
];

/** The brief as its routes return it: plain values, ISO dates, typed states the thread words. */
export const presentBrief = (facts: BriefFacts, outcomes: readonly SetupOutcome[]): OnboardingBriefView => ({
  id: facts.brief.id,
  agentId: facts.brief.agentId,
  version: facts.brief.version,
  operatorLanguage: facts.brief.operatorLanguage,
  agentLanguage: facts.brief.agentLanguage,
  copilotConversationId: facts.brief.copilotConversationId,
  signed: facts.brief.signedAt !== null,
  setupCompleted: facts.brief.setupCompletedAt !== null,
  sources: facts.sources.map(({ record, website, rankedUrls, document, state }) => ({
    id: record.id,
    kind: record.kind,
    submittedAt: record.submittedAt.toISOString(),
    beforeFirstQuestion: record.beforeFirstQuestion,
    state,
    website: record.kind === "website"
      ? {
        url: website?.url ?? null,
        crawlJobId: record.crawlJobId,
        pagesReady: website?.crawl?.pagesReady ?? 0,
        pagesKnown: website?.crawl?.pagesKnown ?? 0,
        limitedByPlan: website?.crawl?.limitedByPlan ?? false,
        rankedUrls,
      }
      : null,
    document: document ? { documentId: document.documentId, title: document.title, status: document.status, failure: document.failure } : null,
  })),
  slots: facts.slots.map((slot) => ({
    key: slot.key,
    status: slot.status,
    origin: slot.origin,
    value: slot.value,
    sourceRef: slot.sourceRef,
    updatedAt: slot.updatedAt.toISOString(),
  })),
  firstAnswer: facts.gate,
  outcomes,
  waiting: waitingItems(facts),
});
