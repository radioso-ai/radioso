import { randomUUID } from "node:crypto";

import type {
  BriefObserved,
  BriefRecord,
  BriefSlotRecord,
  BriefSourceRecord,
  BriefStore,
  CardAnswerClaim,
  FirstAnswerEndReason,
  FirstConversationBy,
  FirstConversationMark,
  NotesIngestEndReason,
  RankedPagesEntry,
} from "../../src/modules/onboarding/contracts/briefs.js";
import type {
  DocumentProgress,
  ReadPosition,
  SourceProgress,
  WebsiteProgress,
} from "../../src/modules/onboarding/contracts/reading.js";
import { OnboardingService, type OnboardingServiceDependencies } from "../../src/modules/onboarding/briefService.js";
import type { AgentLiveSurface } from "../../src/modules/onboarding/contracts/setupOutcomes.js";
import type { OnboardingTurnRoom } from "../../src/modules/onboarding/contracts/turnRoom.js";
import { LaunchCards } from "../../src/modules/onboarding/launchCards.js";
import { FakeFirstConversations } from "./inMemoryFirstConversation.js";
import { JobDescriptionService } from "../../src/modules/onboarding/jobDescription.js";
import { RANKED_SOURCES_MAX, slotValueToStore } from "../../src/modules/onboarding/contracts/slots.js";
import { questionDigest as digestOf } from "../../src/modules/onboarding/jobs.js";
import type { BackgroundJobEnqueueReceipt, BackgroundJobRequest } from "../../src/shared/background-jobs/index.js";
import { fixedSetupOutcomes } from "./setupSignals.js";

/** The four onboarding tables in memory, with the same write rules the repository enforces. */
/** A turn room with room to spare: every claim is a new turn. */
export const openTurnRoom: OnboardingTurnRoom = { claim: async () => "claimed" };

export class InMemoryBriefStore implements BriefStore {
  readonly briefs = new Map<string, BriefRecord>();
  readonly sources: BriefSourceRecord[] = [];
  readonly slots = new Map<string, BriefSlotRecord[]>();
  agentsByWorkspace = new Map<string, { defaultAgentId: string | null; agentIds: string[] }>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  async resolveAgentId({ workspaceId, agentId }: { workspaceId: string; agentId: string | null }) {
    const workspace = this.agentsByWorkspace.get(workspaceId);
    if (!workspace) return null;
    if (agentId === null) return workspace.defaultAgentId;
    return workspace.agentIds.includes(agentId) ? agentId : null;
  }

  async findOrCreate(input: { workspaceId: string; agentId: string; operatorUserId: string; operatorLanguage: string | null }) {
    const existing = [...this.briefs.values()].find((brief) => brief.agentId === input.agentId);
    if (existing) return { brief: existing, created: false };
    const at = this.now();
    const brief: BriefRecord = {
      id: randomUUID(), workspaceId: input.workspaceId, agentId: input.agentId, operatorUserId: input.operatorUserId,
      copilotConversationId: null, version: 1, operatorLanguage: input.operatorLanguage, agentLanguage: null,
      signedAt: null, signedProposalId: null, setupCompletedAt: null, firstConversationId: null, firstConversationBy: null,
      firstConversationAnsweredAt: null, observed: {}, createdAt: at, updatedAt: at,
    };
    this.briefs.set(brief.id, brief);
    return { brief, created: true };
  }

  async find({ workspaceId, briefId }: { workspaceId: string; briefId: string }) {
    const brief = this.briefs.get(briefId);
    return brief && brief.workspaceId === workspaceId ? brief : null;
  }

  async findByConversation({ workspaceId, conversationId }: { workspaceId: string; conversationId: string }) {
    return [...this.briefs.values()].find((brief) => brief.workspaceId === workspaceId && brief.copilotConversationId === conversationId) ?? null;
  }

  async listConversationIds(workspaceId: string) {
    return [...this.briefs.values()].flatMap((brief) => brief.workspaceId === workspaceId && brief.copilotConversationId ? [brief.copilotConversationId] : []);
  }

  async bindConversation({ briefId, conversationId }: { briefId: string; conversationId: string }) {
    const brief = this.briefs.get(briefId);
    if (!brief || brief.copilotConversationId !== null) return false;
    this.briefs.set(briefId, { ...brief, copilotConversationId: conversationId });
    return true;
  }

  async listSources(briefId: string) {
    return this.sources.filter((source) => source.briefId === briefId);
  }

  async listSlots(briefId: string) {
    return [...(this.slots.get(briefId) ?? [])];
  }

  async addSource(input: Parameters<BriefStore["addSource"]>[0]) {
    const source: BriefSourceRecord = {
      id: randomUUID(), briefId: input.briefId, kind: input.kind, documentSourceId: input.documentSourceId ?? null,
      documentId: input.documentId ?? null, crawlJobId: null, submittedAt: this.now(), beforeFirstQuestion: input.beforeFirstQuestion,
    };
    this.sources.push(source);
    this.bump(input.briefId);
    return source;
  }

  async countWebsiteSourcesSince({ briefId, since }: { briefId: string; since: Date }) {
    return this.sources.filter((source) => source.briefId === briefId && source.kind === "website" && source.submittedAt >= since).length;
  }

  async attachCrawl(input: { briefId: string; sourceId: string; crawlJobId: string; documentSourceId: string | null }) {
    const index = this.sources.findIndex((source) => source.id === input.sourceId && source.briefId === input.briefId);
    const source = this.sources[index];
    if (!source || source.crawlJobId !== null) return false;
    this.sources[index] = { ...source, crawlJobId: input.crawlJobId, documentSourceId: source.documentSourceId ?? input.documentSourceId };
    this.bump(input.briefId);
    return true;
  }

  async writeSlot(input: Parameters<BriefStore["writeSlot"]>[0]) {
    slotValueToStore(input);
    const slots = this.slots.get(input.briefId) ?? [];
    const existing = slots.find((slot) => slot.key === input.key);
    if (existing && input.replaceOnlyOrigins && !input.replaceOnlyOrigins.includes(existing.origin)) return false;
    const next: BriefSlotRecord = { key: input.key, value: input.value, origin: input.origin, status: input.status, sourceRef: input.sourceRef, updatedAt: this.now() };
    this.slots.set(input.briefId, [...slots.filter((slot) => slot.key !== input.key), next]);
    this.bump(input.briefId);
    return true;
  }

  async recordRankedPages({ briefId, entry }: { briefId: string; entry: RankedPagesEntry }) {
    const slots = this.slots.get(briefId) ?? [];
    const current = slots.find((slot) => slot.key === "ranked_pages")?.value as { sources: RankedPagesEntry[] } | undefined;
    const others = (current?.sources ?? []).filter((item) => item.sourceId !== entry.sourceId);
    if (others.length >= RANKED_SOURCES_MAX) return;
    const sources = [...others, entry];
    await this.writeSlot({ briefId, key: "ranked_pages", value: { sources }, origin: "generated", status: "settled", sourceRef: null });
  }

  async setAgentLanguage({ briefId, tag }: { briefId: string; tag: string }) {
    const brief = this.briefs.get(briefId);
    if (brief && brief.agentLanguage === null) this.briefs.set(briefId, { ...brief, agentLanguage: tag });
  }

  async replaceObserved({ briefId, expected, next }: { briefId: string; expected: BriefObserved; next: BriefObserved }) {
    const brief = this.briefs.get(briefId);
    if (!brief || JSON.stringify(brief.observed) !== JSON.stringify(expected)) return false;
    this.briefs.set(briefId, { ...brief, observed: next });
    return true;
  }

  async recordCrawlRefused({ briefId, sourceId }: { briefId: string; sourceId: string }) {
    const brief = this.briefs.get(briefId);
    if (!brief) return;
    const refused = brief.observed.crawlRefusedSourceIds ?? [];
    if (refused.includes(sourceId)) return;
    this.briefs.set(briefId, { ...brief, observed: { ...brief.observed, crawlRefusedSourceIds: [...refused, sourceId] } });
  }

  async recordCrawlStartFailed({ briefId, sourceId }: { briefId: string; sourceId: string }) {
    const brief = this.briefs.get(briefId);
    const failed = brief?.observed.crawlStartFailedSourceIds ?? [];
    if (!brief || failed.includes(sourceId)) return;
    this.briefs.set(briefId, { ...brief, observed: { ...brief.observed, crawlStartFailedSourceIds: [...failed, sourceId] } });
  }

  async clearCrawlStartFailed({ briefId, sourceId }: { briefId: string; sourceId: string }) {
    const brief = this.briefs.get(briefId);
    if (!brief?.observed.crawlStartFailedSourceIds) return;
    this.briefs.set(briefId, { ...brief, observed: { ...brief.observed, crawlStartFailedSourceIds: brief.observed.crawlStartFailedSourceIds.filter((id) => id !== sourceId) } });
  }

  async markDocumentsRead({ briefId, documentIds }: { briefId: string; documentIds: readonly string[] }) {
    const brief = this.briefs.get(briefId);
    if (!brief) return;
    const read = brief.observed.firstReadDocumentIds ?? [];
    this.briefs.set(briefId, { ...brief, observed: { ...brief.observed, firstReadDocumentIds: [...read, ...documentIds.filter((id) => !read.includes(id))] } });
  }

  async recordFirstAnswerEnded({ briefId, questionDigest, reason }: { briefId: string; questionDigest: string; reason: FirstAnswerEndReason }) {
    const brief = this.briefs.get(briefId);
    if (!brief) return;
    const question = this.slots.get(briefId)?.find((slot) => slot.key === "first_question");
    const text = (question?.value as { text?: unknown } | undefined)?.text;
    if (question?.status !== "settled" || typeof text !== "string" || digestOf(text) !== questionDigest) return;
    const sources = this.sources.filter((source) => source.briefId === briefId).length;
    this.briefs.set(briefId, { ...brief, observed: { ...brief.observed, firstAnswerEnded: { questionDigest, reason, sources } } });
  }

  async clearFirstAnswerEnded({ briefId }: { briefId: string }) {
    const brief = this.briefs.get(briefId);
    if (!brief?.observed.firstAnswerEnded) return;
    const { firstAnswerEnded: _ended, ...observed } = brief.observed;
    this.briefs.set(briefId, { ...brief, observed });
  }

  async recordNotesIngestEnded({ briefId, reason }: { briefId: string; reason: NotesIngestEndReason }) {
    const brief = this.briefs.get(briefId);
    if (brief) this.briefs.set(briefId, { ...brief, observed: { ...brief.observed, notesIngestEnded: { reason } } });
  }

  async recordFirstConversation({ briefId, conversationId }: { briefId: string; conversationId: string }) {
    const brief = this.briefs.get(briefId);
    if (!brief || brief.firstConversationId !== null || brief.firstConversationBy !== null) return false;
    this.briefs.set(briefId, { ...brief, firstConversationId: conversationId });
    return true;
  }

  async markFirstConversation({ briefId, conversationId, by }: { briefId: string; conversationId: string; by: FirstConversationBy }): Promise<FirstConversationMark> {
    const brief = this.briefs.get(briefId);
    if (brief?.firstConversationId !== conversationId) return "stale";
    if (brief.firstConversationBy !== null) return brief.firstConversationBy === by ? "same" : "different";
    const at = this.now();
    this.briefs.set(briefId, { ...brief, firstConversationBy: by, firstConversationAnsweredAt: at, setupCompletedAt: at });
    return "marked";
  }

  async claimCardAnswer({ briefId, cardId, answerDigest }: { briefId: string; cardId: string; answerDigest: string }): Promise<CardAnswerClaim> {
    const brief = this.briefs.get(briefId);
    if (!brief) return "different";
    const kept = brief.observed.cardAnswers?.[cardId];
    if (kept !== undefined) return kept === answerDigest ? "same" : "different";
    this.briefs.set(briefId, { ...brief, observed: { ...brief.observed, cardAnswers: { ...brief.observed.cardAnswers, [cardId]: answerDigest } } });
    return "claimed";
  }

  async releaseCardAnswer({ briefId, cardId, answerDigest }: { briefId: string; cardId: string; answerDigest: string }) {
    const brief = this.briefs.get(briefId);
    if (brief?.observed.cardAnswers?.[cardId] !== answerDigest) return;
    const { [cardId]: _released, ...cardAnswers } = brief.observed.cardAnswers;
    this.briefs.set(briefId, { ...brief, observed: { ...brief.observed, cardAnswers } });
  }

  slotValue(briefId: string, key: string): unknown {
    return this.slots.get(briefId)?.find((slot) => slot.key === key)?.value;
  }

  private bump(briefId: string) {
    const brief = this.briefs.get(briefId);
    if (brief) this.briefs.set(briefId, { ...brief, version: brief.version + 1, updatedAt: this.now() });
  }
}

/** Document and crawl progress a test sets directly. */
export class FakeSourceProgress implements SourceProgress {
  readonly documentsById = new Map<string, DocumentProgress>();
  readonly websites = new Map<string, WebsiteProgress>();
  readonly positions = new Map<string, ReadPosition>();
  /** The key a document was stored under through `DocumentIntake`, by document id. */
  readonly keysById = new Map<string, string>();

  async documents({ documentIds }: { workspaceId: string; documentIds: readonly string[] }) {
    return documentIds.flatMap((id) => {
      const document = this.documentsById.get(id);
      return document ? [document] : [];
    });
  }

  async documentKeys({ documentIds }: { workspaceId: string; documentIds: readonly string[] }) {
    return new Map(documentIds.flatMap((id) => {
      const key = this.keysById.get(id);
      return key ? [[id, key] as const] : [];
    }));
  }

  async website({ documentSourceId, rankedUrls }: { workspaceId: string; documentSourceId: string; crawlJobId: string | null; rankedUrls: readonly string[] }) {
    const website = this.websites.get(documentSourceId) ?? { url: null, crawl: null, rankedPages: [] };
    return { ...website, rankedPages: website.rankedPages.filter((page) => rankedUrls.includes(page.url)) };
  }

  async readPositions({ documentIds }: { workspaceId: string; documentIds: readonly string[] }) {
    return new Map(documentIds.flatMap((id) => {
      const position = this.positions.get(id);
      return position ? [[id, position] as const] : [];
    }));
  }
}

/** A queue that keeps what was enqueued, deduplicating live keys the way the store does. */
export class RecordingJobQueue {
  readonly requests: BackgroundJobRequest[] = [];

  async enqueue(request: BackgroundJobRequest): Promise<BackgroundJobEnqueueReceipt> {
    const duplicate = this.requests.some((existing) => existing.kind === request.kind && existing.idempotencyKey === request.idempotencyKey);
    if (duplicate) return { inserted: false };
    this.requests.push(request);
    return { inserted: true, jobId: randomUUID() };
  }

  kinds(): string[] {
    return this.requests.map((request) => request.kind);
  }

  ofKind(kind: string): BackgroundJobRequest[] {
    return this.requests.filter((request) => request.kind === kind);
  }
}

/** An onboarding service over the in-memory stores, for an app whose tests name the workspace's agents. */
export const inMemoryOnboardingService = (overrides: Partial<OnboardingServiceDependencies> = {}): OnboardingService =>
  new OnboardingService({
    briefs: new InMemoryBriefStore(),
    progress: new FakeSourceProgress(),
    websites: { crawlingEnabled: true, register: async ({ url }) => ({ documentSourceId: randomUUID(), url }) },
    documents: { createText: async () => ({ documentId: randomUUID() }) },
    jobs: new RecordingJobQueue(),
    outcomes: fixedSetupOutcomes(),
    ...overrides,
  });

/**
 * The job description over a brief store, for an agent that has no drafts yet. It drafts and
 * versions the real way; a test that signs one builds its own unit of work.
 */
export const draftingJobDescription = (briefs: Pick<BriefStore, "find" | "listSlots">): JobDescriptionService =>
  new JobDescriptionService({
    briefs,
    agents: {
      read: async () => ({
        name: "Assistant",
        assistantDefaultLocale: null,
        published: false,
        members: { draftGeneration: null, name: "Assistant", updatedAt: new Date("2026-12-01T09:00:00Z"), directiveNames: [], routineNames: [] },
      }),
    },
    unitOfWork: { sign: async () => { throw new Error("This job description drafts only; sign through a unit of work of the test's own"); } },
  });

/**
 * The launch cards for a test that does not exercise going live: the agent reads as published
 * with its link on, so a signed brief asks for no go-live card, and no conversation is ever found.
 */
export const publishedSurface: AgentLiveSurface = { read: async () => ({ published: true, hasPublicDoor: true }) };

export const publishedLaunchCards = (briefs: ConstructorParameters<typeof LaunchCards>[0]["briefs"]): LaunchCards =>
  new LaunchCards({
    briefs,
    live: publishedSurface,
    conversations: new FakeFirstConversations(),
    audit: { record: async () => undefined },
  });
