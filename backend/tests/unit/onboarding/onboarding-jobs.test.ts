import { describe, expect, it, vi } from "vitest";

import type { BriefRecord } from "../../../src/modules/onboarding/contracts/briefs.js";
import type { ProbeTurnClaim } from "../../../src/modules/onboarding/contracts/turnRoom.js";
import type { DraftAnswer, OnboardingModelCalls, WebsiteSources } from "../../../src/modules/onboarding/contracts/reading.js";
import { createFirstAnswerJobHandler } from "../../../src/modules/onboarding/firstAnswerJob.js";
import { createFirstReadJobHandler } from "../../../src/modules/onboarding/firstReadJob.js";
import { firstAnswerJob, questionDigest } from "../../../src/modules/onboarding/jobs.js";
import { createRankPagesJobHandler } from "../../../src/modules/onboarding/rankPagesJob.js";
import { createStartCrawlJobHandler } from "../../../src/modules/onboarding/startCrawlJob.js";
import { AppError } from "../../../src/shared/domain/errors.js";
import { FakeSourceProgress, InMemoryBriefStore, RecordingJobQueue } from "../../support/inMemoryOnboarding.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const SITE_SOURCE = "9d8c7b6a-5f4e-4d3c-8b2a-190f8e7d6c5b";
const BROCHURE = "7b6a5f4e-3d2c-4b1a-8f9e-8d7c6b5a4f3e";
const PAGE_DOC = "4e3d2c1b-0a9f-4e8d-8c7b-6a5f4e3d2c1b";
const SESSION = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const TURN = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const ATTEMPT = "3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f";
const QUESTION = "Is there parking, and a shuttle from the station?";
const THREAD = "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b";

const context = (attempt = 1) => ({ jobId: "job", attempt, signal: new AbortController().signal });

const world = async () => {
  const briefs = new InMemoryBriefStore();
  const progress = new FakeSourceProgress();
  const jobs = new RecordingJobQueue();
  const { brief } = await briefs.findOrCreate({ workspaceId: WORKSPACE, agentId: AGENT, operatorUserId: OPERATOR, operatorLanguage: "en" });
  const observability = { metrics: { incrementCounter: vi.fn(), observeHistogram: vi.fn() }, telemetry: { emit: vi.fn(async () => null) }, logger: { warn: vi.fn() } };
  const addSite = async () => briefs.addSource({ briefId: brief.id, kind: "website", documentSourceId: SITE_SOURCE, beforeFirstQuestion: true });
  const addFile = async () => briefs.addSource({ briefId: brief.id, kind: "file", documentId: BROCHURE, beforeFirstQuestion: true });
  const ask = async (text = QUESTION) => briefs.writeSlot({ briefId: brief.id, key: "first_question", value: { text, language: null }, origin: "operator", status: "settled", sourceRef: null });
  const current = (): BriefRecord => briefs.briefs.get(brief.id) as BriefRecord;
  return { briefs, progress, jobs, brief, observability, addSite, addFile, ask, current };
};

describe("onboarding.first_read", () => {
  const modelOutput = (excerptId: string) => JSON.stringify({
    businessName: { text: "Stillwater Retreat", confidence: "high", excerptId },
    contactEmail: { email: "hello@stillwater.example", confidence: "high", excerptId },
    likelyQuestions: [{ text: "Is there parking?", confidence: "medium", excerptId }],
    needsPerson: [{ situation: "Group bookings", quote: "Groups of ten or more, please call us.", confidence: "high", excerptId }],
    voice: { found: true, samples: [{ label: "Warm and plain", excerpt: "We keep the kettle on for you.", excerptId }] },
  });

  const handlerFor = (w: Awaited<ReturnType<typeof world>>, overrides: { complete?: OnboardingModelCalls["complete"] } = {}) => {
    const keyPages = { read: vi.fn(async () => [{ url: "https://stillwater.example/", title: "Stillwater", text: "Welcome to Stillwater Retreat. We keep the kettle on for you." }]) };
    const excerpts = { firstExcerpts: vi.fn(async () => [{ chunkId: "c1", page: 3, text: "Groups of ten or more, please call us." }]), chunkPages: vi.fn() };
    const languages = { detect: vi.fn(async () => "en") };
    const models = { complete: overrides.complete ?? vi.fn(async () => modelOutput("E1")) };
    const handler = createFirstReadJobHandler({ ...w.observability, briefs: w.briefs, progress: w.progress, keyPages, excerpts, languages, models });
    return { handler, keyPages, excerpts, languages, models };
  };

  it("reads a site's key pages into proposed findings, each tied to the page it came from", async () => {
    const w = await world();
    w.progress.websites.set(SITE_SOURCE, { url: "https://stillwater.example", crawl: null, rankedPages: [] });
    await w.addSite();
    const { handler, keyPages, models } = handlerFor(w);

    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context())).resolves.toBeUndefined();

    expect(keyPages.read).toHaveBeenCalledWith({ url: "https://stillwater.example", signal: expect.any(AbortSignal) });
    const prompt = (vi.mocked(models.complete).mock.calls as unknown as [{ prompt: string }][])[0]?.[0].prompt;
    expect(prompt).toContain("We keep the kettle on for you.");
    expect(prompt).not.toContain("{{");
    const slots = await w.briefs.listSlots(w.brief.id);
    expect(slots.find((slot) => slot.key === "business_name")).toMatchObject({
      value: { text: "Stillwater Retreat", confidence: "high" },
      origin: "source",
      status: "proposed",
      sourceRef: { kind: "page", documentId: null, url: "https://stillwater.example/" },
    });
    expect(w.briefs.slotValue(w.brief.id, "voice_samples")).toEqual({
      found: true,
      samples: [{ label: "Warm and plain", excerpt: "We keep the kettle on for you.", sourceRef: { kind: "page", documentId: null, url: "https://stillwater.example/" } }],
    });
    expect(w.briefs.slotValue(w.brief.id, "agent_language")).toEqual({ tag: "en" });
    expect(w.current().agentLanguage).toBe("en");
  });

  it("reads a ready file's first chunks with their pages, and never a file still being read", async () => {
    const w = await world();
    await w.addFile();
    w.progress.documentsById.set(BROCHURE, { documentId: BROCHURE, title: "brochure.pdf", status: "processing", failure: null });
    const { handler, excerpts, models } = handlerFor(w);
    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context())).resolves.toEqual({ skipped: "not_ready" });
    expect(models.complete).not.toHaveBeenCalled();

    w.progress.documentsById.set(BROCHURE, { documentId: BROCHURE, title: "brochure.pdf", status: "ready", failure: null });
    await handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context());
    expect(excerpts.firstExcerpts).toHaveBeenCalledWith({ workspaceId: WORKSPACE, documentId: BROCHURE, limit: 12 });
    expect(w.briefs.slotValue(w.brief.id, "needs_person")).toEqual({
      items: [{ situation: "Group bookings", quote: "Groups of ten or more, please call us.", confidence: "high", sourceRef: { kind: "document", documentId: BROCHURE, page: 3 } }],
    });
  });

  it("reads each site on its own: an unreachable one is logged by class, and the file's findings still land", async () => {
    const w = await world();
    w.progress.websites.set(SITE_SOURCE, { url: "https://stillwater.example", crawl: null, rankedPages: [] });
    const site = await w.addSite();
    await w.addFile();
    w.progress.documentsById.set(BROCHURE, { documentId: BROCHURE, title: "brochure.pdf", status: "ready", failure: null });
    const { handler, keyPages } = handlerFor(w);
    keyPages.read.mockRejectedValueOnce(Object.assign(new Error("getaddrinfo ENOTFOUND stillwater.example"), { name: "SiteUnreachableError" }));

    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context())).resolves.toBeUndefined();

    expect(w.briefs.slotValue(w.brief.id, "needs_person")).toEqual({
      items: [{ situation: "Group bookings", quote: "Groups of ten or more, please call us.", confidence: "high", sourceRef: { kind: "document", documentId: BROCHURE, page: 3 } }],
    });
    expect(w.observability.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ sourceId: site.id, errorClass: "SiteUnreachableError" }), expect.any(String));
    expect(JSON.stringify(w.observability.logger.warn.mock.calls)).not.toContain("ENOTFOUND");
    expect(w.current().observed.firstReadDocumentIds).toEqual([BROCHURE]);
  });

  it("gives up on a site that does not answer within its own budget", async () => {
    vi.useFakeTimers();
    try {
      const w = await world();
      w.progress.websites.set(SITE_SOURCE, { url: "https://stillwater.example", crawl: null, rankedPages: [] });
      await w.addSite();
      await w.addFile();
      w.progress.documentsById.set(BROCHURE, { documentId: BROCHURE, title: "brochure.pdf", status: "ready", failure: null });
      const { handler, keyPages, models } = handlerFor(w);
      keyPages.read.mockImplementationOnce(() => new Promise(() => undefined));

      const run = handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context());
      await vi.advanceTimersByTimeAsync(60_000);

      await expect(run).resolves.toBeUndefined();
      expect(models.complete).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never replaces what the operator said", async () => {
    const w = await world();
    w.progress.websites.set(SITE_SOURCE, { url: "https://stillwater.example", crawl: null, rankedPages: [] });
    await w.addSite();
    await w.briefs.writeSlot({ briefId: w.brief.id, key: "business_name", value: { text: "Stillwater", confidence: "high" }, origin: "operator", status: "settled", sourceRef: null });
    const { handler } = handlerFor(w);
    await handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context());
    expect(w.briefs.slotValue(w.brief.id, "business_name")).toEqual({ text: "Stillwater", confidence: "high" });
  });

  it("leaves the findings alone and retries when the model answers out of shape", async () => {
    const w = await world();
    w.progress.websites.set(SITE_SOURCE, { url: "https://stillwater.example", crawl: null, rankedPages: [] });
    await w.addSite();
    const { handler } = handlerFor(w, { complete: vi.fn(async () => "not json") });
    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context())).rejects.toThrow();
    expect(w.briefs.slotValue(w.brief.id, "business_name")).toBeUndefined();
    expect(w.observability.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ failure: "invalid_output" }), expect.any(String));
  });

  it("is skipped once the brief is gone", async () => {
    const w = await world();
    const { handler } = handlerFor(w);
    await expect(handler.run({ workspaceId: WORKSPACE, briefId: "8a7b6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c5d" }, context())).resolves.toEqual({ skipped: "brief_gone" });
  });
});

describe("onboarding.rank_pages", () => {
  const candidates = [
    { url: "https://stillwater.example/", depth: 0 },
    { url: "https://stillwater.example/rooms", depth: 1 },
    { url: "https://stillwater.example/anreise/parken", depth: 2 },
    { url: "https://stillwater.example/anreise/shuttle", depth: 2 },
  ];

  const handlerFor = (w: Awaited<ReturnType<typeof world>>, complete: OnboardingModelCalls["complete"], found = candidates) => {
    const discovery = { discover: vi.fn(async () => found) };
    const languages = { detect: vi.fn(async () => "en") };
    const handler = createRankPagesJobHandler({ ...w.observability, briefs: w.briefs, progress: w.progress, discovery, languages, models: { complete }, jobs: w.jobs });
    return { handler, discovery };
  };

  it("ranks the pages for the question verbatim, stores them, and starts the crawl seeded", async () => {
    const w = await world();
    w.progress.websites.set(SITE_SOURCE, { url: "https://stillwater.example", crawl: null, rankedPages: [] });
    const site = await w.addSite();
    await w.ask();
    const complete = vi.fn(async () => JSON.stringify({ picks: [3, 4], none: false }));
    const { handler } = handlerFor(w, complete);

    await handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, sourceId: site.id }, context());

    const prompt = (complete.mock.calls as unknown as [{ prompt: string }][])[0]?.[0].prompt;
    expect(prompt).toContain(QUESTION);
    expect(prompt).toContain("/anreise/parken");
    expect(w.briefs.slotValue(w.brief.id, "ranked_pages")).toEqual({
      sources: [{ sourceId: site.id, urls: ["https://stillwater.example/anreise/parken", "https://stillwater.example/anreise/shuttle"], outcome: "ranked" }],
    });
    expect(w.jobs.ofKind("onboarding.start_crawl").map((request) => request.payload)).toEqual([
      { workspaceId: WORKSPACE, briefId: w.brief.id, sourceId: site.id, trigger: "ranked" },
    ]);
  });

  it("ranks nothing and still starts the crawl when the model fails or picks outside the list", async () => {
    for (const complete of [vi.fn(async () => { throw new Error("provider down"); }), vi.fn(async () => JSON.stringify({ picks: [9], none: false }))]) {
      const w = await world();
      w.progress.websites.set(SITE_SOURCE, { url: "https://stillwater.example", crawl: null, rankedPages: [] });
      const site = await w.addSite();
      await w.ask();
      const { handler } = handlerFor(w, complete);
      await handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, sourceId: site.id }, context());
      const [entry] = (w.briefs.slotValue(w.brief.id, "ranked_pages") as { sources: { urls: string[]; outcome: string }[] }).sources;
      expect(entry?.urls).toEqual([]);
      expect(["model_failed", "no_picks"]).toContain(entry?.outcome);
      expect(w.jobs.ofKind("onboarding.start_crawl")).toHaveLength(1);
    }
  });

  it("starts the crawl unranked when the ranking gives up, so the site is still read", async () => {
    const w = await world();
    const site = await w.addSite();
    const { handler } = handlerFor(w, vi.fn());
    await handler.onDeadLetter?.({ workspaceId: WORKSPACE, briefId: w.brief.id, sourceId: site.id }, { jobId: "job", attempt: 3, idempotencyKey: null, error: "Error", cause: undefined, transaction: undefined as never });
    expect(w.jobs.ofKind("onboarding.start_crawl").map((request) => request.payload)).toEqual([
      { workspaceId: WORKSPACE, briefId: w.brief.id, sourceId: site.id, trigger: "ranked" },
    ]);
  });

  it("offers only pages the ranking can store, and counts the ones it leaves out", async () => {
    const w = await world();
    w.progress.websites.set(SITE_SOURCE, { url: "https://stillwater.example", crawl: null, rankedPages: [] });
    const site = await w.addSite();
    await w.ask();
    const long = { url: `https://stillwater.example/${"a".repeat(2100)}`, depth: 1 };
    const complete = vi.fn(async () => JSON.stringify({ picks: [2], none: false }));
    const { handler } = handlerFor(w, complete, [candidates[0], long, candidates[2]]);

    await handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, sourceId: site.id }, context());

    expect((complete.mock.calls as unknown as [{ prompt: string }][])[0]?.[0].prompt).not.toContain("a".repeat(2100));
    expect(w.briefs.slotValue(w.brief.id, "ranked_pages")).toEqual({
      sources: [{ sourceId: site.id, urls: ["https://stillwater.example/anreise/parken"], outcome: "ranked" }],
    });
    expect(w.observability.metrics.incrementCounter).toHaveBeenCalledWith("onboarding_urls_dropped_total", expect.objectContaining({ labels: { job: "onboarding.rank_pages" }, value: 1 }));
  });

  it("keeps the rankings of the sites a full list holds", async () => {
    const w = await world();
    const sites = Array.from({ length: 21 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
    for (const sourceId of sites) await w.briefs.recordRankedPages({ briefId: w.brief.id, entry: { sourceId, urls: [], outcome: "no_picks" } });
    await w.briefs.recordRankedPages({ briefId: w.brief.id, entry: { sourceId: sites[0], urls: ["https://stillwater.example/rooms"], outcome: "ranked" } });
    const stored = (w.briefs.slotValue(w.brief.id, "ranked_pages") as { sources: { sourceId: string }[] }).sources;
    expect(stored.map((entry) => entry.sourceId).sort()).toEqual(sites.slice(0, 20).sort());
  });

  it("waits for the question, and ranks a site once", async () => {
    const w = await world();
    w.progress.websites.set(SITE_SOURCE, { url: "https://stillwater.example", crawl: null, rankedPages: [] });
    const site = await w.addSite();
    const complete = vi.fn(async () => JSON.stringify({ picks: [2], none: false }));
    const { handler } = handlerFor(w, complete);
    const payload = { workspaceId: WORKSPACE, briefId: w.brief.id, sourceId: site.id };
    await expect(handler.run(payload, context())).resolves.toEqual({ skipped: "not_ready" });
    await w.ask();
    await handler.run(payload, context());
    await expect(handler.run(payload, context())).resolves.toEqual({ skipped: "already_done" });
    expect(complete).toHaveBeenCalledTimes(1);
  });
});

describe("onboarding.start_crawl", () => {
  const handlerFor = (w: Awaited<ReturnType<typeof world>>, options: { startCrawl?: WebsiteSources["startCrawl"] } = {}) => {
    const websites = {
      pageLimit: 500,
      startCrawl: options.startCrawl ?? vi.fn(async () => ({ jobId: "5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a", documentSourceId: SITE_SOURCE, seeded: true, limitedByPlan: false })),
    };
    const discovery = { discover: vi.fn(async () => [
      { url: "https://stillwater.example/about/team", depth: 2 },
      { url: "https://stillwater.example/rooms", depth: 1 },
      { url: "https://stillwater.example/anreise/parken", depth: 2 },
    ]) };
    const handler = createStartCrawlJobHandler({ ...w.observability, briefs: w.briefs, progress: w.progress, websites, discovery, jobs: w.jobs });
    return { handler, websites, discovery };
  };

  const ready = async () => {
    const w = await world();
    w.progress.websites.set(SITE_SOURCE, { url: "https://stillwater.example", crawl: null, rankedPages: [] });
    const site = await w.addSite();
    return { ...w, site, payload: { workspaceId: WORKSPACE, briefId: w.brief.id, sourceId: site.id, trigger: "ranked" as const } };
  };

  it("seeds the ranked pages first, then the rest shallowest first, and names the crawl on the source", async () => {
    const w = await ready();
    await w.briefs.recordRankedPages({ briefId: w.brief.id, entry: { sourceId: w.site.id, urls: ["https://stillwater.example/anreise/parken"], outcome: "ranked" } });
    const { handler, websites } = handlerFor(w);
    await handler.run(w.payload, context());
    expect(websites.startCrawl).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      url: "https://stillwater.example",
      limit: 500,
      seedUrls: ["https://stillwater.example/anreise/parken", "https://stillwater.example/rooms", "https://stillwater.example/about/team"],
      reserveDocuments: 10,
    });
    expect((await w.briefs.listSources(w.brief.id))[0]?.crawlJobId).toBe("5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a");
  });

  it("records on the brief that the plan left no room beyond the uploads it holds back", async () => {
    const w = await ready();
    const startCrawl = vi.fn(async () => { throw new AppError(429, "usage_limit_exceeded", "The plan's document limit is reached"); });
    const { handler } = handlerFor(w, { startCrawl });
    await expect(handler.run(w.payload, context())).resolves.toEqual({ skipped: "limited_by_plan" });
    expect(w.current().observed.crawlRefusedSourceIds).toEqual([w.site.id]);
  });

  it("records on the brief a crawl start that gave up, so the site reads failed instead of waiting", async () => {
    const w = await ready();
    const { handler } = handlerFor(w);
    await handler.onDeadLetter?.(w.payload, { jobId: "job", attempt: 3, idempotencyKey: null, error: "WebsiteCrawlerProviderError", cause: undefined, transaction: undefined as never });
    expect(w.current().observed.crawlStartFailedSourceIds).toEqual([w.site.id]);
  });

  it("asks for a recorded question's ranking when the timer finds none, and leaves the crawl to that ranking", async () => {
    // The question was recorded while the site was being added, so neither call asked for the site's ranking.
    const w = await ready();
    await w.ask();
    const { handler, websites } = handlerFor(w);
    await expect(handler.run({ ...w.payload, trigger: "timer" }, context())).resolves.toEqual({ skipped: "not_ready" });
    expect(websites.startCrawl).not.toHaveBeenCalled();
    expect(w.jobs.ofKind("onboarding.rank_pages").map((request) => request.payload)).toEqual([
      { workspaceId: WORKSPACE, briefId: w.brief.id, sourceId: w.site.id },
    ]);

    await w.briefs.recordRankedPages({ briefId: w.brief.id, entry: { sourceId: w.site.id, urls: [], outcome: "no_picks" } });
    await handler.run({ ...w.payload, trigger: "timer" }, context());
    expect(websites.startCrawl).toHaveBeenCalledTimes(1);
  });

  it("starts a site's crawl once, whichever trigger comes second", async () => {
    const w = await ready();
    const { handler, websites } = handlerFor(w);
    await handler.run(w.payload, context());
    await expect(handler.run({ ...w.payload, trigger: "timer" }, context())).resolves.toEqual({ skipped: "already_done" });
    expect(websites.startCrawl).toHaveBeenCalledTimes(1);
  });
});

describe("onboarding.first_answer", () => {
  const answered: DraftAnswer = {
    outcome: "answered",
    testSessionId: SESSION,
    turnId: TURN,
    attemptId: ATTEMPT,
    citations: [
      { documentId: PAGE_DOC, chunkId: "chunk-page", title: "Getting here", sourceUrl: "https://stillwater.example/anreise/parken" },
      { documentId: PAGE_DOC, chunkId: "chunk-page-2", title: "Getting here", sourceUrl: "https://stillwater.example/anreise/parken" },
      { documentId: BROCHURE, chunkId: "chunk-brochure", title: "brochure.pdf", sourceUrl: null },
    ],
  };

  const ready = async (answer: DraftAnswer = answered, claim: ProbeTurnClaim = "claimed") => {
    const w = await world();
    const site = await w.addSite();
    await w.addFile();
    await w.ask();
    await w.briefs.recordRankedPages({ briefId: w.brief.id, entry: { sourceId: site.id, urls: ["https://stillwater.example/anreise/parken"], outcome: "ranked" } });
    w.progress.websites.set(SITE_SOURCE, {
      url: "https://stillwater.example",
      crawl: { status: "running", pagesReady: 2, pagesKnown: 41, pagesProcessing: 3, limitedByPlan: false },
      rankedPages: [{ url: "https://stillwater.example/anreise/parken", state: "ready" }],
    });
    w.progress.documentsById.set(BROCHURE, { documentId: BROCHURE, title: "brochure.pdf", status: "ready", failure: null });
    w.progress.positions.set(PAGE_DOC, { position: 2, of: 41 });
    const probe = { ask: vi.fn(async () => answer) };
    const excerpts = { firstExcerpts: vi.fn(), chunkPages: vi.fn(async () => new Map<string, number | null>([["chunk-page", null], ["chunk-page-2", 7], ["chunk-brochure", 12]])) };
    const messages = { openThread: vi.fn(), post: vi.fn(async () => undefined), offerJobDescription: vi.fn() };
    await w.briefs.bindConversation({ briefId: w.brief.id, conversationId: THREAD });
    const room = { claim: vi.fn(async () => claim) };
    const handler = createFirstAnswerJobHandler({ ...w.observability, briefs: w.briefs, progress: w.progress, probe, excerpts, jobs: w.jobs, messages, room });
    const payload = { workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest(QUESTION) };
    return { ...w, probe, handler, payload, messages, room };
  };

  it("posts the first-answer card to the brief's thread once the answer is on the brief", async () => {
    const w = await ready();
    await w.handler.run(w.payload, context());
    expect(w.messages.post).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      conversationId: THREAD,
      operatorUserId: OPERATOR,
      eventId: `onboarding.first_answer_ready:${questionDigest(QUESTION)}`,
      event: { kind: "onboarding.first_answer_ready", facts: { citedSources: 2, pagesRead: 2, filesRead: 1 } },
      language: "en",
      card: { cardType: "first_answer", cardRef: { briefId: w.brief.id, questionDigest: questionDigest(QUESTION) } },
    });
  });

  it("posts the card again on a retry that finds the answer stored, and never asks the draft twice", async () => {
    const w = await ready();
    w.messages.post.mockRejectedValueOnce(new Error("queue unavailable"));
    await expect(w.handler.run(w.payload, context())).rejects.toThrow("queue unavailable");
    await expect(w.handler.run(w.payload, context(2))).resolves.toEqual({ skipped: "already_done" });
    expect(w.probe.ask).toHaveBeenCalledTimes(1);
    expect(w.messages.post).toHaveBeenCalledTimes(2);
  });

  it("posts nothing for a brief with no thread", async () => {
    const w = await ready();
    w.briefs.briefs.set(w.brief.id, { ...w.current(), copilotConversationId: null });
    await w.handler.run(w.payload, context());
    expect(w.messages.post).not.toHaveBeenCalled();
    expect(w.briefs.slotValue(w.brief.id, "first_answer")).toBeDefined();
  });

  it("asks the draft once its gate is open and keeps the answer's sources and what was read so far", async () => {
    const w = await ready();
    await w.handler.run(w.payload, context());
    expect(w.probe.ask).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      question: QUESTION,
      idempotencyKey: `onboarding.first_answer:${w.brief.id}:${questionDigest(QUESTION)}`,
      signal: expect.any(AbortSignal),
    });
    expect(w.briefs.slotValue(w.brief.id, "first_answer")).toEqual({
      question: QUESTION,
      testSessionId: SESSION,
      turnId: TURN,
      attemptId: ATTEMPT,
      readSoFar: { pages: 2, files: 1 },
      cited: [
        { documentId: PAGE_DOC, title: "Getting here", url: "https://stillwater.example/anreise/parken", page: null, readPosition: { position: 2, of: 41 } },
        { documentId: BROCHURE, title: "brochure.pdf", url: null, page: 12, readPosition: null },
      ],
    });
    expect(w.observability.metrics.observeHistogram).toHaveBeenCalledWith("onboarding_first_answer_seconds", expect.objectContaining({ value: expect.any(Number) }));
  });

  it("cites a source whose address the slot cannot store without its address, and counts it", async () => {
    const long = `https://stillwater.example/${"a".repeat(2100)}`;
    const w = await ready({ ...answered, citations: [{ documentId: PAGE_DOC, chunkId: "chunk-page", title: "Getting here", sourceUrl: long }] });
    await w.handler.run(w.payload, context());
    expect((w.briefs.slotValue(w.brief.id, "first_answer") as { cited: unknown[] }).cited).toEqual([
      { documentId: PAGE_DOC, title: "Getting here", url: null, page: null, readPosition: { position: 2, of: 41 } },
    ]);
    expect(w.observability.metrics.incrementCounter).toHaveBeenCalledWith("onboarding_urls_dropped_total", expect.objectContaining({ labels: { job: "onboarding.first_answer" }, value: 1 }));
  });

  it("answers a question once: a rerun of the same key changes nothing", async () => {
    const w = await ready();
    await w.handler.run(w.payload, context());
    await expect(w.handler.run(w.payload, context())).resolves.toEqual({ skipped: "already_done" });
    expect(w.probe.ask).toHaveBeenCalledTimes(1);
  });

  it("never runs before the gate opens, nor for a question the operator has since changed", async () => {
    const w = await ready();
    w.progress.websites.set(SITE_SOURCE, {
      url: "https://stillwater.example",
      crawl: { status: "running", pagesReady: 1, pagesKnown: 41, pagesProcessing: 3, limitedByPlan: false },
      rankedPages: [{ url: "https://stillwater.example/anreise/parken", state: "pending" }],
    });
    await expect(w.handler.run(w.payload, context())).resolves.toEqual({ skipped: "not_ready" });
    await w.ask("Do you have a sauna?");
    await expect(w.handler.run(w.payload, context())).resolves.toEqual({ skipped: "stale_question" });
    expect(w.probe.ask).not.toHaveBeenCalled();
  });

  it("waits for a turn another run is still on, and retries only once Test Chat's lease has run out", async () => {
    const w = await ready({ outcome: "in_progress" });
    await expect(w.handler.run(w.payload, context())).rejects.toThrow();
    expect(w.briefs.slotValue(w.brief.id, "first_answer")).toBeUndefined();
    const delays = firstAnswerJob.policy.retryDelaysSeconds ?? [];
    const retries = Array.from({ length: firstAnswerJob.policy.maxAttempts - 1 }, (_, index) => delays[Math.min(index, delays.length - 1)] ?? 0);
    // A provider blip is retried soon; the retries together outlast Test Chat's 300-second lease.
    expect(retries[0]).toBeLessThan(60);
    expect(retries.reduce((total, seconds) => total + seconds, 0)).toBeGreaterThan(300);
  });

  it("stops without an answer when the plan refuses the turn, and says so on the brief; retries a failed turn", async () => {
    const refused = await ready({ outcome: "usage_limit" });
    await expect(refused.handler.run(refused.payload, context())).resolves.toEqual({ skipped: "usage_limit" });
    expect(refused.briefs.slotValue(refused.brief.id, "first_answer")).toBeUndefined();
    expect(refused.current().observed.firstAnswerEnded).toEqual({ questionDigest: questionDigest(QUESTION), reason: "usage_limit", sources: 2 });

    const failed = await ready({ outcome: "failed", failureCode: "provider_unavailable" });
    await expect(failed.handler.run(failed.payload, context())).rejects.toThrow();
    expect(failed.briefs.slotValue(failed.brief.id, "first_answer")).toBeUndefined();
  });

  it("claims one turn under the answer's own key before asking the draft", async () => {
    const w = await ready();
    await w.handler.run(w.payload, context());
    expect(w.room.claim).toHaveBeenCalledWith({ workspaceId: WORKSPACE, briefId: w.brief.id, key: `onboarding.first_answer:${w.brief.id}:${questionDigest(QUESTION)}` });
    expect(w.room.claim.mock.invocationCallOrder[0]).toBeLessThan(w.probe.ask.mock.invocationCallOrder[0]);
    expect(w.observability.metrics.incrementCounter).toHaveBeenCalledWith("onboarding_probe_turns_total", expect.objectContaining({ labels: { kind: "first_answer", outcome: "claimed" } }));
  });

  it("asks again, free, for a turn it already claimed", async () => {
    const w = await ready(answered, "already_claimed");
    await w.handler.run(w.payload, context());
    expect(w.probe.ask).toHaveBeenCalledTimes(1);
    expect(w.observability.metrics.incrementCounter).toHaveBeenCalledWith("onboarding_probe_turns_total", expect.objectContaining({ labels: { kind: "first_answer", outcome: "already_claimed" } }));
  });

  it("refuses the first answer when the onboarding turns are spent, without asking the draft", async () => {
    const w = await ready(answered, "turn_cap");
    await expect(w.handler.run(w.payload, context())).resolves.toEqual({ skipped: "turn_cap" });
    expect(w.probe.ask).not.toHaveBeenCalled();
    expect(w.briefs.slotValue(w.brief.id, "first_answer")).toBeUndefined();
    expect(w.current().observed.firstAnswerEnded).toEqual({ questionDigest: questionDigest(QUESTION), reason: "usage_limit", sources: 2 });
    expect(w.observability.metrics.incrementCounter).toHaveBeenCalledWith("onboarding_probe_turns_total", expect.objectContaining({ labels: { kind: "first_answer", outcome: "turn_cap" } }));
    expect(JSON.stringify(w.observability.logger.warn.mock.calls)).not.toContain(QUESTION);
  });

  it("keeps the current question's end when an earlier question's job gives up", async () => {
    const w = await ready();
    await w.ask("Do you have a sauna?");
    await w.briefs.recordFirstAnswerEnded({ briefId: w.brief.id, questionDigest: questionDigest("Do you have a sauna?"), reason: "usage_limit" });
    await w.handler.onDeadLetter?.(w.payload, { jobId: "job", attempt: 3, idempotencyKey: null, error: "FirstAnswerTurnFailedError", cause: undefined, transaction: undefined as never });
    expect(w.current().observed.firstAnswerEnded).toMatchObject({ questionDigest: questionDigest("Do you have a sauna?"), reason: "usage_limit" });
  });

  it("records on the brief that the first answer gave up once its job is dead-lettered", async () => {
    const w = await ready();
    await w.handler.onDeadLetter?.(w.payload, { jobId: "job", attempt: 3, idempotencyKey: null, error: "FirstAnswerTurnFailedError", cause: undefined, transaction: undefined as never });
    expect(w.current().observed.firstAnswerEnded).toEqual({ questionDigest: questionDigest(QUESTION), reason: "answer_failed", sources: 2 });
  });
});
