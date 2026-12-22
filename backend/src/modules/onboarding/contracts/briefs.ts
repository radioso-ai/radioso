import type { BackgroundJobFailureContext } from "../../../shared/background-jobs/index.js";
import type { JobDescriptionPayload } from "./jobDescription.js";
import type { SlotKey, SlotOrigin, SlotSourceRef, SlotStatus } from "./slots.js";
import type { SetupOutcomeId, SetupOutcomeState } from "./setupOutcomes.js";

/**
 * The brief and the rows under it, as onboarding reads and writes them. `BriefStore` is the one
 * port onto the four tables; `src/db/repositories/onboardingBriefRepository.ts` implements it.
 */

export const briefSourceKinds = ["website", "file", "text", "tell_myself"] as const;
export type BriefSourceKind = (typeof briefSourceKinds)[number];

/** Pasted text is a document; above this it belongs in an uploaded file. */
export const PASTED_TEXT_MAX_CHARS = 20_000;
/** The files one source adds at once. */
export const FILES_PER_SOURCE = 10;

/** Why a first answer ended without an answer: the plan refused its turn, or its job gave up. */
export const firstAnswerEndReasons = ["usage_limit", "answer_failed"] as const;
export type FirstAnswerEndReason = (typeof firstAnswerEndReasons)[number];

/** Why the signed notes became no document: the plan had no room for one, or the job gave up. */
export const notesIngestEndReasons = ["limited_by_plan", "failed"] as const;
export type NotesIngestEndReason = (typeof notesIngestEndReasons)[number];

export const firstConversationBys = ["operator", "visitor"] as const;
export type FirstConversationBy = (typeof firstConversationBys)[number];

/**
 * What marking the first conversation met: `marked` the first answer, `same` the answer already
 * kept, `different` another answer kept first, `stale` a conversation the brief does not hold as
 * its first (found again since, or erased).
 */
export type FirstConversationMark = "marked" | "same" | "different" | "stale";

/** The transaction a dead-lettered job's hook writes through, so its write commits with the park. */
export type BriefStoreTransaction = BackgroundJobFailureContext["transaction"];

/** What reconcile last saw, and what the jobs recorded for it, so a transition fires once. Ids, counts and enums only. */
export interface BriefObserved {
  readonly outcomes?: Partial<Record<SetupOutcomeId, SetupOutcomeState>>;
  /** Documents the first read has read, or has been asked to read. */
  readonly firstReadDocumentIds?: readonly string[];
  /** Sites whose crawl the plan left no room to start. */
  readonly crawlRefusedSourceIds?: readonly string[];
  /** Sites whose crawl start gave up; the operator giving the site again starts it again. */
  readonly crawlStartFailedSourceIds?: readonly string[];
  /**
   * The first answer to one question ended without an answer, when the brief had `sources`
   * sources. It is asked again only for another question or once a source is added.
   */
  readonly firstAnswerEnded?: { readonly questionDigest: string; readonly reason: FirstAnswerEndReason; readonly sources: number };
  /** The keys of the probe turns this brief took from the onboarding turn cap; a key is claimed once. */
  readonly probeTurns?: readonly string[];
  /** The signed notes became no document, and why. */
  readonly notesIngestEnded?: { readonly reason: NotesIngestEndReason };
  /** The cards answered on the brief's thread, each with its answer's digest, so a card keeps its first answer. */
  readonly cardAnswers?: Readonly<Record<string, string>>;
  /** Ray asked for the job description while it still waited, so the job that ends the wait offers it in the thread. */
  readonly jobDescriptionAwaited?: true;
}

export interface BriefRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly agentId: string;
  readonly operatorUserId: string;
  readonly copilotConversationId: string | null;
  readonly version: number;
  readonly operatorLanguage: string | null;
  readonly agentLanguage: string | null;
  readonly signedAt: Date | null;
  /** The Ray proposal whose apply signed the brief, so a retried apply knows its own signing. */
  readonly signedProposalId: string | null;
  readonly setupCompletedAt: Date | null;
  /** The first visitor conversation the brief's agent had since the brief began; null until one is found, and again once it is erased. */
  readonly firstConversationId: string | null;
  /** Whose that conversation was, as the operator said; setup completes with the answer. */
  readonly firstConversationBy: FirstConversationBy | null;
  readonly firstConversationAnsweredAt: Date | null;
  readonly observed: BriefObserved;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface BriefSourceRecord {
  readonly id: string;
  readonly briefId: string;
  readonly kind: BriefSourceKind;
  readonly documentSourceId: string | null;
  readonly documentId: string | null;
  readonly crawlJobId: string | null;
  readonly submittedAt: Date;
  readonly beforeFirstQuestion: boolean;
}

export interface BriefSlotRecord {
  readonly key: string;
  readonly value: unknown;
  readonly origin: SlotOrigin;
  readonly status: SlotStatus;
  readonly sourceRef: SlotSourceRef | null;
  readonly updatedAt: Date;
}

export interface RankedPagesEntry {
  readonly sourceId: string;
  readonly urls: readonly string[];
  readonly outcome: "ranked" | "no_picks" | "no_candidates" | "model_failed";
}

/**
 * The brief's Ray thread, as onboarding uses it: open one for the brief's operator, and post a
 * server-written line with its card there. Ray owns the thread; composition implements this over
 * it. Facts are ids, counts, enums and names the operator gave, never page or document text.
 */
export interface OnboardingMessages {
  openThread(input: { workspaceId: string; operatorUserId: string }): Promise<{ readonly conversationId: string }>;
  /** Once per event id and thread: a repeat of the same event posts nothing more. */
  post(input: {
    workspaceId: string;
    conversationId: string;
    operatorUserId: string;
    eventId: string;
    event: { kind: string; facts: Readonly<Record<string, string | number | boolean | null>> };
    language: string | null;
    card: { cardType: string; cardRef: Readonly<Record<string, string>> };
  }): Promise<void>;
  /**
   * Offers a drafted job description in its thread as Ray's proposal, once per event id and thread.
   * The proposal pending there at the same version is offered again rather than a second one.
   */
  offerJobDescription(input: {
    workspaceId: string;
    conversationId: string;
    operatorUserId: string;
    language: string | null;
    eventId: string;
    event: { kind: string; facts: Readonly<Record<string, string | number | boolean | null>> };
    draft: { briefId: string; payload: JobDescriptionPayload; versionToken: string };
  }): Promise<void>;
}

/** What a card answer met on the brief: the first answer to the card, the same answer again, or another one. */
export type CardAnswerClaim = "claimed" | "same" | "different";

/** Every read names the workspace or a brief already read in it. Every slot or source write bumps the brief's version. */
export interface BriefStore {
  /** The agent a brief is for: the one named, if the workspace has it, else the workspace's default agent. */
  resolveAgentId(input: { workspaceId: string; agentId: string | null }): Promise<string | null>;
  /** One brief per agent: the existing one, or a new one bound to this operator. */
  findOrCreate(input: { workspaceId: string; agentId: string; operatorUserId: string; operatorLanguage: string | null }): Promise<{ brief: BriefRecord; created: boolean }>;
  find(input: { workspaceId: string; briefId: string }): Promise<BriefRecord | null>;
  /** The brief bound to this Ray conversation, open or not. */
  findByConversation(input: { workspaceId: string; conversationId: string }): Promise<BriefRecord | null>;
  /** Every Ray conversation one of the workspace's briefs is bound to. */
  listConversationIds(workspaceId: string): Promise<string[]>;
  /** Binds the brief to a Ray conversation while it has none; false when one is bound already. */
  bindConversation(input: { briefId: string; conversationId: string }): Promise<boolean>;
  listSources(briefId: string): Promise<BriefSourceRecord[]>;
  listSlots(briefId: string): Promise<BriefSlotRecord[]>;
  addSource(input: {
    briefId: string;
    kind: BriefSourceKind;
    documentSourceId?: string | null;
    documentId?: string | null;
    beforeFirstQuestion: boolean;
  }): Promise<BriefSourceRecord>;
  countWebsiteSourcesSince(input: { briefId: string; since: Date }): Promise<number>;
  /** Names the crawl a site's source started; false when the source already names one. */
  attachCrawl(input: { briefId: string; sourceId: string; crawlJobId: string; documentSourceId: string | null }): Promise<boolean>;
  /**
   * Writes a slot, its value checked against the key's schema first (`InvalidSlotValueError`). With
   * `replaceOnlyOrigins`, an existing slot is replaced only while its origin is one of those, so a
   * job never overwrites what the operator said; false when nothing was written.
   */
  writeSlot(input: {
    briefId: string;
    key: SlotKey;
    value: unknown;
    origin: SlotOrigin;
    status: SlotStatus;
    sourceRef: SlotSourceRef | null;
    replaceOnlyOrigins?: readonly SlotOrigin[];
  }): Promise<boolean>;
  /**
   * Replaces one site's entry in `ranked_pages`, checked against the slot's schema, leaving the other
   * sites' entries as they are. A list already holding `RANKED_SOURCES_MAX` other sites keeps them,
   * and the new site's crawl starts unranked.
   */
  recordRankedPages(input: { briefId: string; entry: RankedPagesEntry }): Promise<void>;
  /** Sets the visitors' language while the brief has none. */
  setAgentLanguage(input: { briefId: string; tag: string }): Promise<void>;
  /** Replaces what reconcile observed, only if it still equals `expected`; false when another writer moved it. */
  replaceObserved(input: { briefId: string; expected: BriefObserved; next: BriefObserved }): Promise<boolean>;
  recordCrawlRefused(input: { briefId: string; sourceId: string }): Promise<void>;
  /** Records that a site's crawl start gave up. */
  recordCrawlStartFailed(input: { briefId: string; sourceId: string }, transaction?: BriefStoreTransaction): Promise<void>;
  /** Forgets that a site's crawl start gave up, before it is started again. */
  clearCrawlStartFailed(input: { briefId: string; sourceId: string }): Promise<void>;
  /** Adds documents to those the first read has read, so reconcile asks for no second read of them. */
  markDocumentsRead(input: { briefId: string; documentIds: readonly string[] }): Promise<void>;
  /**
   * Records that the first answer to the question ended without an answer, with the brief's source
   * count now; only while the brief's recorded question has `questionDigest`, so an earlier
   * question's job never replaces the current question's end.
   */
  recordFirstAnswerEnded(input: { briefId: string; questionDigest: string; reason: FirstAnswerEndReason }, transaction?: BriefStoreTransaction): Promise<void>;
  /** Forgets how the first answer ended, once the operator records the question again. */
  clearFirstAnswerEnded(input: { briefId: string }): Promise<void>;
  /** Records why the signed notes became no document. */
  recordNotesIngestEnded(input: { briefId: string; reason: NotesIngestEndReason }, transaction?: BriefStoreTransaction): Promise<void>;
  /** Stores the first conversation while the brief holds none; false when one is stored already. */
  recordFirstConversation(input: { briefId: string; conversationId: string }): Promise<boolean>;
  /** Records whose the first conversation was and completes setup, in one write, once. */
  markFirstConversation(input: { briefId: string; conversationId: string; by: FirstConversationBy }): Promise<FirstConversationMark>;
  /** Keeps the first answer to a card, by its digest, in one write, so two clicks cannot both answer it. */
  claimCardAnswer(input: { briefId: string; cardId: string; answerDigest: string }): Promise<CardAnswerClaim>;
  /** Gives a claimed card back when its answer could not be recorded, so it can be answered again. */
  releaseCardAnswer(input: { briefId: string; cardId: string; answerDigest: string }): Promise<void>;
}
