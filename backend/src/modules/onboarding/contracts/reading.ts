/**
 * What onboarding asks of the rest of the backend to read the operator's first material, one port
 * per need. Composition implements each over the owning module: the wizard's key-page read, the
 * crawler's discovery and start, the documents' chunks and statuses, Test Chat for the draft's
 * answer, and the model tiers. Onboarding never learns how any of them works.
 */
import type { TestTurnFacts } from "../../../shared/domain/testTurnFacts.js";
import type { ReasoningEffort } from "../../../shared/infra/llm/providerTypes.js";
import type { SlotValue } from "./slots.js";

/** Why a document did not become readable, as the rail names it. */
export const documentFailures = ["empty_content", "too_large", "unreadable", "usage_limit"] as const;
export type DocumentFailure = (typeof documentFailures)[number];

export interface DocumentProgress {
  readonly documentId: string;
  readonly title: string;
  /** A document is `ready` only once every stage ran on the whole of it. */
  readonly status: "processing" | "ready" | "failed";
  readonly failure: DocumentFailure | null;
}

export interface CrawlProgress {
  readonly status: "running" | "ended";
  /** The source's documents that are ready. */
  readonly pagesReady: number;
  /** Pages the crawl knows of, read or not. */
  readonly pagesKnown: number;
  /** The source's documents still being processed. */
  readonly pagesProcessing: number;
  /** The crawl stopped at a page limit the plan's documents set. */
  readonly limitedByPlan: boolean;
}

export interface RankedPageState {
  readonly url: string;
  readonly state: "pending" | "ready" | "failed";
}

export interface WebsiteProgress {
  /** The site's address, as the document source stores it. */
  readonly url: string | null;
  readonly crawl: CrawlProgress | null;
  readonly rankedPages: readonly RankedPageState[];
}

/** Where a page document stands among the pages its source read, in the order they were read. */
export interface ReadPosition {
  readonly position: number;
  readonly of: number;
}

/** The documents and crawls behind a brief's sources, read in the workspace. */
export interface SourceProgress {
  documents(input: { workspaceId: string; documentIds: readonly string[] }): Promise<DocumentProgress[]>;
  /** The key each of these documents was stored under through `DocumentIntake`; one stored without a key is left out. */
  documentKeys(input: { workspaceId: string; documentIds: readonly string[] }): Promise<Map<string, string>>;
  website(input: { workspaceId: string; documentSourceId: string; crawlJobId: string | null; rankedUrls: readonly string[] }): Promise<WebsiteProgress>;
  readPositions(input: { workspaceId: string; documentIds: readonly string[] }): Promise<Map<string, ReadPosition>>;
}

export interface DocumentExcerpt {
  readonly chunkId: string;
  /** The PDF page the excerpt starts on; null for a document without pages. */
  readonly page: number | null;
  readonly text: string;
}

/** The first chunks of a ready document, with their pages: the reads the chunk views already make. */
export interface DocumentExcerpts {
  firstExcerpts(input: { workspaceId: string; documentId: string; limit: number }): Promise<DocumentExcerpt[]>;
  chunkPages(input: { workspaceId: string; chunkIds: readonly string[] }): Promise<Map<string, number | null>>;
}

export interface KeyPageText {
  readonly url: string;
  readonly title: string | null;
  readonly text: string;
}

/** A site's homepage and up to nine key pages, fetched under the public-website policy, before any crawl. */
export interface KeyPageReader {
  read(input: { url: string; signal: AbortSignal }): Promise<KeyPageText[]>;
}

export interface DiscoveredPage {
  readonly url: string;
  readonly depth: number;
}

/** A site's candidate pages from its sitemaps and homepage links, unranked. */
export interface SiteUrlDiscovery {
  discover(input: { url: string; max: number; signal: AbortSignal }): Promise<DiscoveredPage[]>;
}

/** Registers a site as a document source and starts its crawl; the crawler caps the start at the plan. */
export interface WebsiteSources {
  /** The deployment crawls websites (`WEBSITE_CRAWLER_ENABLED`); without it a site is refused. */
  readonly crawlingEnabled: boolean;
  /**
   * Checks the URL against the public-website policy and registers the site; no crawl starts. A
   * site the workspace already has keeps its source as it is. A new one is refused with
   * `usage_limit_exceeded`, and nothing is registered, when the plan has no page left once
   * `reserveDocuments` are held back.
   */
  register(input: { workspaceId: string; url: string; reserveDocuments: number }): Promise<{ documentSourceId: string; url: string }>;
  /** The deployment's crawl size for a first read. */
  readonly pageLimit: number;
  /**
   * Starts the crawl at `limit` pages, or fewer when the plan's documents bind once
   * `reserveDocuments` are held back for uploads; `limitedByPlan` then. Refused with
   * `usage_limit_exceeded` when no page is left.
   */
  startCrawl(input: { workspaceId: string; url: string; limit: number; seedUrls: readonly string[]; reserveDocuments: number }): Promise<{
    jobId: string;
    documentSourceId: string | null;
    seeded: boolean;
    limitedByPlan: boolean;
  }>;
}

/** Pasted text, stored as a document through the normal asynchronous pipeline. */
export interface DocumentIntake {
  /** With `key`, the same key names the same document: storing the same text again changes nothing, and new text replaces it. */
  createText(input: { workspaceId: string; title: string; content: string; key?: string }): Promise<{ documentId: string }>;
}

export interface DraftAnswerCitation {
  readonly documentId: string;
  readonly chunkId: string;
  readonly title: string;
  readonly sourceUrl: string | null;
}

export type DraftAnswer =
  | {
    readonly outcome: "answered";
    readonly testSessionId: string;
    readonly turnId: string;
    readonly attemptId: string;
    readonly citations: readonly DraftAnswerCitation[];
    /** How the turn went, as typed enums; null for an answer stored before turns reported them. */
    readonly facts: TestTurnFacts | null;
  }
  /** Another run of the job is still waiting on the turn. */
  | { readonly outcome: "in_progress" }
  | { readonly outcome: "usage_limit" }
  | { readonly outcome: "failed"; readonly failureCode: string | null };

/**
 * One Test Chat turn on the agent's default test revision, skill effects suppressed: the real
 * draft-agent pipeline over the ingested chunks. The same key names the same session and turn: a
 * retried job reads the stored answer back, waits on a running turn, or retries a failed one, and
 * never asks twice.
 */
export interface DraftAnswerProbe {
  ask(input: { workspaceId: string; agentId: string; question: string; idempotencyKey: string; signal: AbortSignal }): Promise<DraftAnswer>;
  /** The text of an answer the probe stored, while Test Chat keeps it; null once it is gone. */
  readAnswer(input: { workspaceId: string; agentId: string; testSessionId: string; turnId: string }): Promise<string | null>;
}

export type OnboardingModelOperation = "first_read" | "rank_pages" | "purpose" | "identity_options" | "language";

/** One structured call on the cheap tier; the answer is the model's raw text, validated by the caller. */
export interface OnboardingModelCalls {
  complete(input: {
    workspaceId: string;
    agentId: string;
    operation: OnboardingModelOperation;
    attemptKey: string;
    prompt: string;
    schemaName: string;
    schema: Record<string, unknown>;
    maxOutputTokens: number;
    /** The provider's default when absent. */
    reasoningEffort?: ReasoningEffort;
    signal: AbortSignal;
  }): Promise<string>;
}

/** The language a text is written in, as a BCP 47 tag; null when it cannot tell. */
export interface LanguageDetector {
  detect(input: { workspaceId: string; agentId: string; text: string; signal: AbortSignal }): Promise<string | null>;
}

/** What the brief knows about the business that a drafted routine and its rules should fit. The operator's own facts only. */
export interface PackFacts {
  readonly businessName?: string;
  readonly firstQuestion?: string;
  readonly handOffSituations?: string[];
}

/** What the starter pack drafted from the operator's procedure: rules, and the routine unless none could be written. */
export interface PackDraft {
  readonly directives: ReadonlyArray<SlotValue<"never_list">["items"][number]["directive"]>;
  readonly routine: SlotValue<"routine"> | null;
}

/**
 * The starter pack drafted from the operator's own procedure, repaired once or replaced by the
 * message-taking routine. Without a procedure, the routine is the message-taking one.
 */
export interface PackDrafter {
  draft(input: {
    workspaceId: string;
    agentId: string;
    /** What the agent is for: the operator's procedure when there is one, else the business facts as text. */
    purpose: string;
    /** The operator's procedure; absent when they skipped it. */
    procedure?: string;
    facts: PackFacts;
    /** The visitors' language as a BCP 47 tag, or null to mirror the procedure's. */
    language: string | null;
    /** The routine must end by handing off to a person, or be replaced by the one that does. */
    requiresHandOff: boolean;
    signal: AbortSignal;
  }): Promise<PackDraft>;
}
