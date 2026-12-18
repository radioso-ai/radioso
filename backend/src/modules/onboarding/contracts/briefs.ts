import type { SlotOrigin, SlotSourceRef, SlotStatus } from "../domain/slots.js";
import type { SetupOutcomeId, SetupOutcomeState } from "./setupOutcomes.js";

/**
 * The brief and the rows under it, as onboarding reads and writes them. `BriefStore` is the one
 * port onto the four tables; `src/db/repositories/onboardingBriefRepository.ts` implements it.
 */

export const briefSourceKinds = ["website", "file", "text", "tell_myself"] as const;
export type BriefSourceKind = (typeof briefSourceKinds)[number];

/** What reconcile last saw, so a transition fires once. Ids and enums only. */
export interface BriefObserved {
  readonly outcomes?: Partial<Record<SetupOutcomeId, SetupOutcomeState>>;
  /** Documents the first read has already been asked to read. */
  readonly firstReadDocumentIds?: readonly string[];
  /** Sites whose crawl the plan left no room to start. */
  readonly crawlRefusedSourceIds?: readonly string[];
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
  readonly setupCompletedAt: Date | null;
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

/** Every read names the workspace or a brief already read in it. Every slot or source write bumps the brief's version. */
export interface BriefStore {
  /** The agent a brief is for: the one named, if the workspace has it, else the workspace's default agent. */
  resolveAgentId(input: { workspaceId: string; agentId: string | null }): Promise<string | null>;
  /** One brief per agent: the existing one, or a new one bound to this operator. */
  findOrCreate(input: { workspaceId: string; agentId: string; operatorUserId: string; operatorLanguage: string | null }): Promise<{ brief: BriefRecord; created: boolean }>;
  find(input: { workspaceId: string; briefId: string }): Promise<BriefRecord | null>;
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
   * Writes a slot. With `replaceOnlyOrigins`, an existing slot is replaced only while its origin is
   * one of those, so a job never overwrites what the operator said; false when nothing was written.
   */
  writeSlot(input: {
    briefId: string;
    key: string;
    value: unknown;
    origin: SlotOrigin;
    status: SlotStatus;
    sourceRef: SlotSourceRef | null;
    replaceOnlyOrigins?: readonly SlotOrigin[];
  }): Promise<boolean>;
  /** Replaces one site's entry in `ranked_pages`, leaving the other sites' entries as they are. */
  recordRankedPages(input: { briefId: string; entry: RankedPagesEntry }): Promise<void>;
  /** Sets the visitors' language while the brief has none. */
  setAgentLanguage(input: { briefId: string; tag: string }): Promise<void>;
  /** Replaces what reconcile observed, only if it still equals `expected`; false when another writer moved it. */
  replaceObserved(input: { briefId: string; expected: BriefObserved; next: BriefObserved }): Promise<boolean>;
  recordCrawlRefused(input: { briefId: string; sourceId: string }): Promise<void>;
}
