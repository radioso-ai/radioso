import { describe, expect, it, vi } from "vitest";

import { OnboardingService } from "../../../src/modules/onboarding/briefService.js";
import type { SetupOutcome, SetupOutcomesReader } from "../../../src/modules/onboarding/contracts/setupOutcomes.js";
import { CRAWL_WAITS_FOR_QUESTION_MS, questionDigest } from "../../../src/modules/onboarding/jobs.js";
import { AppError } from "../../../src/shared/domain/errors.js";
import { FakeSourceProgress, InMemoryBriefStore, RecordingJobQueue } from "../../support/inMemoryOnboarding.js";
import { FakeFirstConversations } from "../../support/inMemoryFirstConversation.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const SITE_SOURCE = "9d8c7b6a-5f4e-4d3c-8b2a-190f8e7d6c5b";
const BROCHURE = "7b6a5f4e-3d2c-4b1a-8f9e-8d7c6b5a4f3e";
const PRICES = "5f4e3d2c-1b0a-4f9e-8d7c-6b5a4f3e2d1c";

const outcomesReader = (outcomes: SetupOutcome[] = []): SetupOutcomesReader & { read: ReturnType<typeof vi.fn> } => ({
  read: vi.fn(async () => ({ agentId: AGENT, briefId: null, onboardingState: "open" as const, hasProductionConversation: false, outcomes })),
});

const setup = (options: { now?: Date; crawlingEnabled?: boolean } = {}) => {
  let now = options.now ?? new Date("2026-12-18T10:00:00.000Z");
  const clock = () => now;
  const briefs = new InMemoryBriefStore(clock);
  briefs.agentsByWorkspace.set(WORKSPACE, { defaultAgentId: AGENT, agentIds: [AGENT] });
  const progress = new FakeSourceProgress();
  const jobs = new RecordingJobQueue();
  const websites = {
    crawlingEnabled: options.crawlingEnabled ?? true,
    register: vi.fn(async ({ url }: { workspaceId: string; url: string; reserveDocuments: number }) => ({ documentSourceId: SITE_SOURCE, url })),
  };
  const documents = { createText: vi.fn(async (_input: { workspaceId: string; title: string; content: string; key?: string }) => ({ documentId: PRICES })) };
  const telemetry = { emit: vi.fn(async () => null) };
  const outcomes = outcomesReader();
  const conversations = new FakeFirstConversations();
  const service = new OnboardingService({ briefs, progress, websites, documents, jobs, outcomes, telemetry, conversations, now: clock });
  const start = async () => (await service.startBrief({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, agentId: null, operatorLanguage: "en" })).brief;
  return { service, briefs, progress, jobs, websites, documents, telemetry, outcomes, conversations, start, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
};

const expectAppError = async (promise: Promise<unknown>, status: number) => {
  await expect(promise).rejects.toBeInstanceOf(AppError);
  await promise.catch((error: AppError) => expect(error.statusCode).toBe(status));
};

describe("starting a brief", () => {
  it("opens one brief for the workspace's default agent and returns it again on the next start", async () => {
    const { service, telemetry } = setup();
    const first = await service.startBrief({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, agentId: null, operatorLanguage: "de" });
    const again = await service.startBrief({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, agentId: null, operatorLanguage: "de" });
    expect(first.created).toBe(true);
    expect(again.created).toBe(false);
    expect(again.brief.id).toBe(first.brief.id);
    expect(first.brief).toMatchObject({ agentId: AGENT, operatorLanguage: "de", sources: [], firstAnswer: { state: "waiting", waitingFor: [{ kind: "first_question" }] } });
    expect(telemetry.emit).toHaveBeenCalledTimes(1);
    expect(telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: "onboarding.brief_started" }));
  });

  it("refuses an agent the workspace does not have", async () => {
    const { service } = setup();
    await expectAppError(service.startBrief({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, agentId: "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a", operatorLanguage: null }), 404);
  });
});

describe("adding sources", () => {
  it("registers a site, reads its key pages now, and lets its crawl wait 60 s for the question", async () => {
    const { service, start, jobs, websites, telemetry } = setup();
    const brief = await start();
    const result = await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } });

    expect(websites.register).toHaveBeenCalledWith({ workspaceId: WORKSPACE, url: "https://stillwater.example", reserveDocuments: 10 });
    expect(result.brief.sources).toEqual([expect.objectContaining({ kind: "website", state: "waiting_to_start", beforeFirstQuestion: true })]);
    expect(jobs.kinds()).toEqual(["onboarding.first_read", "onboarding.start_crawl"]);
    const [timer] = jobs.ofKind("onboarding.start_crawl");
    expect(timer?.payload).toMatchObject({ trigger: "timer", sourceId: result.sourceIds[0] });
    expect(timer?.runAfter).toEqual(new Date(Date.parse("2026-12-18T10:00:00.000Z") + CRAWL_WAITS_FOR_QUESTION_MS));
    expect(telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: "onboarding.source_added", metadata: expect.objectContaining({ sourceKind: "website" }) }));
  });

  it("adds no source, and starts nothing, when the plan has no page left for a new site", async () => {
    const { service, start, websites, briefs, jobs } = setup();
    websites.register.mockRejectedValueOnce(new AppError(429, "usage_limit_exceeded", "The plan's document limit is reached"));
    const brief = await start();
    await expectAppError(service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } }), 429);
    expect(await briefs.listSources(brief.id)).toEqual([]);
    expect(jobs.requests).toEqual([]);
  });

  it("keeps one source for a site given twice, so it gets one crawl", async () => {
    const { service, start, briefs, jobs } = setup();
    const brief = await start();
    const first = await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } });
    const second = await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example/" } });
    expect(second.sourceIds).toEqual(first.sourceIds);
    expect(briefs.sources).toHaveLength(1);
    expect(jobs.ofKind("onboarding.start_crawl")).toHaveLength(1);
  });

  it("starts a site's crawl again when the operator gives a site whose crawl could not start", async () => {
    const { service, start, briefs, jobs } = setup();
    const brief = await start();
    const [sourceId] = (await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } })).sourceIds;
    await briefs.recordCrawlStartFailed({ briefId: brief.id, sourceId: sourceId });
    expect((await service.getBrief({ workspaceId: WORKSPACE, briefId: brief.id })).sources[0]?.state).toBe("failed");

    const again = await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } });

    expect(again.sourceIds).toEqual([sourceId]);
    expect(again.brief.sources[0]?.state).toBe("waiting_to_start");
    expect(jobs.ofKind("onboarding.start_crawl").map((request) => request.payload)).toContainEqual({ workspaceId: WORKSPACE, briefId: brief.id, sourceId, trigger: "operator" });
  });

  it("refuses a site with a typed error when website crawling is off", async () => {
    const { service, start, websites, briefs } = setup({ crawlingEnabled: false });
    const brief = await start();
    const refusal = service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } });
    await expect(refusal).rejects.toMatchObject({ statusCode: 409, code: "website_crawling_disabled" });
    expect(websites.register).not.toHaveBeenCalled();
    expect(await briefs.listSources(brief.id)).toEqual([]);
  });

  it("reads at most three sites a brief in an hour", async () => {
    const { service, start, websites, advance } = setup();
    const brief = await start();
    for (let index = 0; index < 3; index += 1) {
      websites.register.mockResolvedValueOnce({ documentSourceId: `0000000${index}-0000-4000-8000-000000000000`, url: `https://site-${index}.example` });
      await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: `https://site-${index}.example` } });
    }
    await expectAppError(service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://site-3.example" } }), 429);
    expect(websites.register).toHaveBeenCalledTimes(3);
    advance(61 * 60_000);
    websites.register.mockResolvedValueOnce({ documentSourceId: "00000009-0000-4000-8000-000000000000", url: "https://site-3.example" });
    await expect(service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://site-3.example" } })).resolves.toBeDefined();
  });

  it("ranks a site's pages at once when the question is already known", async () => {
    const { service, start, jobs } = setup();
    const brief = await start();
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "Can I park there?" } });
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } });
    expect(jobs.kinds()).toEqual(["onboarding.first_read", "onboarding.start_crawl", "onboarding.rank_pages"]);
  });

  it("asks for the routine, the never list and the purpose once per procedure, and not when the procedure is skipped", async () => {
    const { service, start, jobs } = setup();
    const brief = await start();
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "procedure", skip: true } });
    expect(jobs.ofKind("onboarding.assemble")).toHaveLength(0);

    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "procedure", text: "Ask for the name, then hand the case to us." } });
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "procedure", text: "Ask for the name, then hand the case to us." } });
    expect(jobs.ofKind("onboarding.assemble")).toHaveLength(1);
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "procedure", text: "Ask for the date instead." } });
    expect(jobs.ofKind("onboarding.assemble")).toHaveLength(2);
  });

  it("waits for the job description once the procedure is recorded, so the assembly that finishes offers it", async () => {
    const { service, start, briefs } = setup();
    const brief = await start();
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "procedure", skip: true } });
    expect((await briefs.find({ workspaceId: WORKSPACE, briefId: brief.id }))?.observed.jobDescriptionAwaited).toBeUndefined();

    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "procedure", text: "Ask for the name, then hand the case to us." } });
    expect((await briefs.find({ workspaceId: WORKSPACE, briefId: brief.id }))?.observed.jobDescriptionAwaited).toBe(true);
  });

  it("adds an uploaded file per document, and refuses a document the workspace does not have", async () => {
    const { service, start, progress, jobs } = setup();
    progress.documentsById.set(BROCHURE, { documentId: BROCHURE, title: "brochure.pdf", status: "processing", failure: null });
    const brief = await start();
    await expectAppError(service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "file", documentIds: [BROCHURE, PRICES] } }), 404);
    const result = await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "file", documentIds: [BROCHURE, BROCHURE] } });
    expect(result.brief.sources).toEqual([expect.objectContaining({ kind: "file", state: "reading", document: expect.objectContaining({ documentId: BROCHURE, title: "brochure.pdf" }) })]);
    // The first read waits for the file to be read in full; reconcile asks for it then.
    expect(jobs.kinds()).toEqual([]);
  });

  it("stores pasted text as a document titled by the operator, or in their language", async () => {
    const { service, start, documents, progress } = setup();
    progress.documentsById.set(PRICES, { documentId: PRICES, title: "Preise", status: "processing", failure: null });
    const brief = await start();
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "text", text: "Rooms from 120 a night." } });
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "text", text: "Breakfast from 7.", title: "Breakfast" } });
    expect(documents.createText).toHaveBeenNthCalledWith(1, { workspaceId: WORKSPACE, title: "Pasted text", content: "Rooms from 120 a night.", key: expect.any(String) });
    expect(documents.createText).toHaveBeenNthCalledWith(2, { workspaceId: WORKSPACE, title: "Breakfast", content: "Breakfast from 7.", key: expect.any(String) });
    expect(documents.createText.mock.calls[0]?.[0].key).not.toBe(documents.createText.mock.calls[1]?.[0].key);
  });

  it("keeps one source for the same words pasted twice, whatever their spacing or title, and stores them once", async () => {
    const { service, start, documents, progress, briefs } = setup();
    // The document the text becomes, held under the key it was stored with.
    documents.createText.mockImplementation(async ({ title, key }) => {
      progress.documentsById.set(PRICES, { documentId: PRICES, title, status: "processing", failure: null });
      if (key) progress.keysById.set(PRICES, key);
      return { documentId: PRICES };
    });
    const brief = await start();
    const first = await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "text", text: "Rooms from 120 a night.\r\nBreakfast from 7.", title: "Prices" } });

    const again = await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "text", text: "Rooms from 120 a night.\n\nBreakfast  from 7." } });

    expect(again.sourceIds).toEqual(first.sourceIds);
    expect(briefs.sources).toHaveLength(1);
    expect(documents.createText).toHaveBeenCalledTimes(1);
    expect(again.brief.sources).toEqual([expect.objectContaining({ kind: "text", document: expect.objectContaining({ title: "Prices" }) })]);
  });

  it("adds other words pasted on the same brief as a source of their own", async () => {
    const { service, start, documents, progress, briefs } = setup();
    documents.createText.mockImplementation(async ({ title, content, key }) => {
      const documentId = content.startsWith("Rooms") ? PRICES : BROCHURE;
      progress.documentsById.set(documentId, { documentId, title, status: "processing", failure: null });
      if (key) progress.keysById.set(documentId, key);
      return { documentId };
    });
    const brief = await start();
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "text", text: "Rooms from 120 a night." } });
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "text", text: "Breakfast from 7." } });
    expect(briefs.sources.map((source) => source.documentId)).toEqual([PRICES, BROCHURE]);
  });

  it("records \"I'll tell you myself\" once", async () => {
    const { service, start, briefs } = setup();
    const brief = await start();
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "tell_myself" } });
    const again = await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "tell_myself" } });
    expect(briefs.sources).toHaveLength(1);
    expect(again.brief.sources).toEqual([expect.objectContaining({ kind: "tell_myself", state: "waiting_for_notes" })]);
    expect(again.brief.firstAnswer).toEqual({ state: "waiting", waitingFor: [{ kind: "first_question" }] });
  });
});

describe("recording the first question", () => {
  it("settles the question and ranks every site's pages for it", async () => {
    const { service, start, jobs } = setup();
    const brief = await start();
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } });
    const view = await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "Is there a shuttle from the station?" } });
    expect(view.slots).toContainEqual(expect.objectContaining({ key: "first_question", status: "settled", origin: "operator", value: { text: "Is there a shuttle from the station?", language: null } }));
    expect(jobs.ofKind("onboarding.rank_pages")).toHaveLength(1);
  });

  it("starts the crawl at once, unseeded, when the operator skips the question", async () => {
    const { service, start, jobs } = setup();
    const brief = await start();
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "website", url: "https://stillwater.example" } });
    const view = await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", skip: true } });
    expect(jobs.ofKind("onboarding.start_crawl").map((request) => (request.payload as { trigger: string }).trigger)).toEqual(["timer", "answer"]);
    expect(jobs.ofKind("onboarding.rank_pages")).toHaveLength(0);
    expect(view.firstAnswer).toEqual({ state: "closed", reason: "question_skipped" });
  });

  it("marks material given after the question", async () => {
    const { service, start, progress } = setup();
    progress.documentsById.set(BROCHURE, { documentId: BROCHURE, title: "brochure.pdf", status: "processing", failure: null });
    const brief = await start();
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "Can I bring my dog?" } });
    const result = await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "file", documentIds: [BROCHURE] } });
    expect(result.brief.sources[0]?.beforeFirstQuestion).toBe(false);
  });

  it("refuses a 51st note, or one over 1,000 characters, and keeps the notes already given", async () => {
    const { service, start, briefs } = setup();
    const brief = await start();
    const note = (text: string) => service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "notes", text } });
    for (let n = 1; n <= 50; n += 1) await note(`Note ${n}.`);

    await expectAppError(note("One more."), 400);
    await expectAppError(service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "notes", text: "x".repeat(1001) } }), 400);
    const notes = briefs.slotValue(brief.id, "notes") as { items: { text: string }[] };
    expect(notes.items).toHaveLength(50);
    expect(notes.items.at(-1)?.text).toBe("Note 50.");
  });

  it("refuses a question longer than its slot takes, and records nothing", async () => {
    const { service, start, briefs, jobs } = setup();
    const brief = await start();
    await expectAppError(service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "x".repeat(2001) } }), 400);
    expect(briefs.slotValue(brief.id, "first_question")).toBeUndefined();
    expect(jobs.requests).toEqual([]);
  });

  it("adds each note to the operator's notes", async () => {
    const { service, start } = setup();
    const brief = await start();
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "notes", text: "Check-in is from 3 pm." } });
    const view = await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "notes", text: "Dogs are welcome." } });
    expect(view.slots).toContainEqual(expect.objectContaining({
      key: "notes",
      status: "settled",
      value: { items: [{ text: "Check-in is from 3 pm.", origin: "operator" }, { text: "Dogs are welcome.", origin: "operator" }] },
    }));
  });
});

describe("sync", () => {
  const readyBrochure = { documentId: BROCHURE, title: "brochure.pdf", status: "ready" as const, failure: null };

  it("asks for the first answer once its gate opens, keyed by the question, and only once", async () => {
    const { service, start, progress, jobs } = setup();
    progress.documentsById.set(BROCHURE, { ...readyBrochure, status: "processing" });
    const brief = await start();
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "file", documentIds: [BROCHURE] } });
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "Can I bring my dog?" } });

    const waiting = await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    expect(waiting.firstAnswer).toEqual({ state: "waiting", waitingFor: [{ kind: "document", sourceId: waiting.sources[0]?.id, documentId: BROCHURE }] });
    expect(waiting.waiting).toEqual([{ kind: "source", sourceId: waiting.sources[0]?.id }]);
    expect(jobs.ofKind("onboarding.first_answer")).toHaveLength(0);

    progress.documentsById.set(BROCHURE, readyBrochure);
    const open = await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    expect(open.firstAnswer).toEqual({ state: "open" });
    expect(open.waiting).toEqual([{ kind: "first_answer" }]);
    expect(jobs.ofKind("onboarding.first_answer").map((request) => request.payload)).toEqual([
      { workspaceId: WORKSPACE, briefId: brief.id, questionDigest: questionDigest("Can I bring my dog?") },
    ]);
  });

  it("asks for an ended first answer again only after a new question or a new source", async () => {
    const { service, start, progress, jobs, briefs } = setup();
    progress.documentsById.set(BROCHURE, readyBrochure);
    progress.documentsById.set(PRICES, { documentId: PRICES, title: "prices.pdf", status: "ready", failure: null });
    const brief = await start();
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "file", documentIds: [BROCHURE] } });
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "Can I bring my dog?" } });
    await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    await briefs.recordFirstAnswerEnded({ briefId: brief.id, questionDigest: questionDigest("Can I bring my dog?"), reason: "usage_limit" });
    // The job ended, so its key is free again.
    jobs.requests.length = 0;

    const ended = await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    expect(ended.firstAnswer).toEqual({ state: "closed", reason: "usage_limit" });
    expect(jobs.ofKind("onboarding.first_answer")).toHaveLength(0);

    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "file", documentIds: [PRICES] } });
    const reopened = await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    expect(reopened.firstAnswer).toEqual({ state: "open" });
    expect(jobs.ofKind("onboarding.first_answer")).toHaveLength(1);

    await briefs.recordFirstAnswerEnded({ briefId: brief.id, questionDigest: questionDigest("Can I bring my dog?"), reason: "answer_failed" });
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "Is breakfast included?" } });
    expect((await service.sync({ workspaceId: WORKSPACE, briefId: brief.id })).firstAnswer).toEqual({ state: "open" });
  });

  it("asks for an ended first answer again when the operator records the same question again", async () => {
    const { service, start, progress, jobs, briefs } = setup();
    progress.documentsById.set(BROCHURE, readyBrochure);
    const brief = await start();
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "file", documentIds: [BROCHURE] } });
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "Can I bring my dog?" } });
    await briefs.recordFirstAnswerEnded({ briefId: brief.id, questionDigest: questionDigest("Can I bring my dog?"), reason: "usage_limit" });
    expect((await service.sync({ workspaceId: WORKSPACE, briefId: brief.id })).firstAnswer).toEqual({ state: "closed", reason: "usage_limit" });
    jobs.requests.length = 0;

    // After a plan upgrade, say: the same words, recorded again.
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "Can I bring my dog?" } });
    const reopened = await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    expect(reopened.firstAnswer).toEqual({ state: "open" });
    expect(briefs.briefs.get(brief.id)?.observed.firstAnswerEnded).toBeUndefined();
    expect(jobs.ofKind("onboarding.first_answer")).toHaveLength(1);
  });

  it("reads a file's excerpts once the file first becomes ready", async () => {
    const { service, start, progress, jobs, briefs } = setup();
    progress.documentsById.set(BROCHURE, readyBrochure);
    const brief = await start();
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "file", documentIds: [BROCHURE] } });
    jobs.requests.length = 0;
    await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    expect(jobs.ofKind("onboarding.first_read")).toHaveLength(1);
    expect(briefs.briefs.get(brief.id)?.observed.firstReadDocumentIds).toEqual([BROCHURE]);
  });

  it("names why a file could not be read, so the thread can offer the right rail", async () => {
    const { service, start, progress } = setup();
    progress.documentsById.set(BROCHURE, { documentId: BROCHURE, title: "brochure.pdf", status: "failed", failure: "empty_content" });
    progress.documentsById.set(PRICES, { documentId: PRICES, title: "locked.pdf", status: "failed", failure: "unreadable" });
    const brief = await start();
    await service.addSource({ workspaceId: WORKSPACE, briefId: brief.id, source: { kind: "file", documentIds: [BROCHURE, PRICES] } });
    await service.recordAnswer({ workspaceId: WORKSPACE, briefId: brief.id, answer: { slot: "first_question", text: "Can I bring my dog?" } });
    const view = await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    expect(view.sources.map((source) => [source.state, source.document?.failure])).toEqual([["failed", "empty_content"], ["failed", "unreadable"]]);
    expect(view.firstAnswer).toEqual({ state: "closed", reason: "nothing_readable" });
    expect(view.waiting).toEqual([]);
  });

  it("reports each outcome that moved once, from what it last observed", async () => {
    const { service, start, outcomes, telemetry } = setup();
    const brief = await start();
    const reading: SetupOutcome = { id: "material_read", state: "in_progress", detail: { kind: "processing_file", documentId: BROCHURE } };
    const read: SetupOutcome = { id: "material_read", state: "done", detail: null };
    outcomes.read.mockResolvedValue({ agentId: AGENT, briefId: brief.id, onboardingState: "open", hasProductionConversation: false, outcomes: [reading] });
    await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });
    outcomes.read.mockResolvedValue({ agentId: AGENT, briefId: brief.id, onboardingState: "open", hasProductionConversation: false, outcomes: [read] });
    const view = await service.sync({ workspaceId: WORKSPACE, briefId: brief.id });

    const events = telemetry.emit.mock.calls as unknown as [{ eventType: string; metadata: unknown }][];
    const changes = events.flatMap(([event]) => event.eventType === "onboarding.outcome_changed" ? [event.metadata] : []);
    expect(changes).toEqual([
      expect.objectContaining({ outcomeId: "material_read", from: null, to: "in_progress" }),
      expect.objectContaining({ outcomeId: "material_read", from: "in_progress", to: "done" }),
    ]);
    expect(view.outcomes).toEqual([read]);
  });

  it("shows a brief only its own setup outcomes, never another agent's brief's", async () => {
    const { service, start, outcomes } = setup();
    const brief = await start();
    const read: SetupOutcome = { id: "material_read", state: "done", detail: null };
    outcomes.read.mockResolvedValue({ agentId: AGENT, briefId: "1d2c3b4a-5f6e-4d7c-8b9a-0f1e2d3c4b5a", onboardingState: "open", hasProductionConversation: false, outcomes: [read] });
    expect((await service.getBrief({ workspaceId: WORKSPACE, briefId: brief.id })).outcomes).toEqual([]);
    expect((await service.sync({ workspaceId: WORKSPACE, briefId: brief.id })).outcomes).toEqual([]);

    outcomes.read.mockResolvedValue({ agentId: AGENT, briefId: brief.id, onboardingState: "open", hasProductionConversation: false, outcomes: [read] });
    expect((await service.getBrief({ workspaceId: WORKSPACE, briefId: brief.id })).outcomes).toEqual([read]);
  });

  it("answers 404 for a brief of another workspace", async () => {
    const { service, start } = setup();
    const brief = await start();
    await expectAppError(service.sync({ workspaceId: "2b1a0f9e-8d7c-4b6a-9f4e-3d2c1b0a9f8e", briefId: brief.id }), 404);
  });
});

describe("sync and the first conversation", () => {
  const CONVERSATION = "5c4d3e2f-1a0b-4c9d-8e7f-6a5b4c3d2e1f";
  const sync = (w: ReturnType<typeof setup>, briefId: string) => w.service.sync({ workspaceId: WORKSPACE, briefId });
  const sign = (w: ReturnType<typeof setup>, briefId: string) => w.briefs.briefs.set(briefId, { ...w.briefs.briefs.get(briefId)!, signedAt: new Date("2026-12-18T11:00:00.000Z") });

  it("looks for a conversation since the brief began, and does nothing while there is none", async () => {
    const w = setup();
    const brief = await w.start();
    sign(w, brief.id);
    await sync(w, brief.id);

    expect(w.conversations.lookups).toEqual([{ workspaceId: WORKSPACE, agentId: AGENT, since: new Date("2026-12-18T10:00:00.000Z") }]);
    expect(w.jobs.ofKind("onboarding.first_conversation")).toEqual([]);
    expect(w.briefs.briefs.get(brief.id)?.firstConversationId).toBeNull();
  });

  it("looks for nothing before the job description is signed, then finds the conversation on the sync after signing", async () => {
    const w = setup();
    const brief = await w.start();
    w.conversations.found = { conversationId: CONVERSATION };

    await sync(w, brief.id);
    expect(w.conversations.lookups).toEqual([]);
    expect(w.briefs.briefs.get(brief.id)).toMatchObject({ firstConversationId: null, setupCompletedAt: null });
    expect(w.jobs.ofKind("onboarding.first_conversation")).toEqual([]);

    sign(w, brief.id);
    await sync(w, brief.id);
    expect(w.conversations.lookups).toEqual([{ workspaceId: WORKSPACE, agentId: AGENT, since: new Date("2026-12-18T10:00:00.000Z") }]);
    expect(w.briefs.briefs.get(brief.id)?.firstConversationId).toBe(CONVERSATION);
  });

  it("stores the first conversation it finds and asks for its announcement once, however often it syncs", async () => {
    const w = setup();
    const brief = await w.start();
    sign(w, brief.id);
    w.conversations.found = { conversationId: CONVERSATION };
    const enqueue = vi.spyOn(w.jobs, "enqueue");

    const first = await sync(w, brief.id);
    await sync(w, brief.id);
    await sync(w, brief.id);
    expect(first).toBeDefined();

    expect(w.briefs.briefs.get(brief.id)?.firstConversationId).toBe(CONVERSATION);
    const [job, ...rest] = w.jobs.ofKind("onboarding.first_conversation");
    expect(rest).toEqual([]);
    expect(enqueue.mock.calls.filter(([request]) => request.kind === "onboarding.first_conversation")).toHaveLength(1);
    expect(job?.payload).toEqual({ workspaceId: WORKSPACE, briefId: brief.id, conversationId: CONVERSATION });
    expect(w.conversations.lookups).toHaveLength(1);
  });

  it("enqueues the announcement only when it newly stores the conversation, never on a later sync", async () => {
    const w = setup();
    const brief = await w.start();
    sign(w, brief.id);
    await w.briefs.recordFirstConversation({ briefId: brief.id, conversationId: CONVERSATION });

    await sync(w, brief.id);
    await sync(w, brief.id);

    expect(w.jobs.ofKind("onboarding.first_conversation")).toEqual([]);
    expect(w.conversations.lookups).toEqual([]);
  });

  it("leaves a brief alone once the operator answered whose the conversation was", async () => {
    const w = setup();
    const brief = await w.start();
    sign(w, brief.id);
    await w.briefs.recordFirstConversation({ briefId: brief.id, conversationId: CONVERSATION });
    await w.briefs.markFirstConversation({ briefId: brief.id, conversationId: CONVERSATION, by: "visitor" });
    w.conversations.found = { conversationId: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" };

    await sync(w, brief.id);

    expect(w.jobs.ofKind("onboarding.first_conversation")).toEqual([]);
    expect(w.conversations.lookups).toEqual([]);
  });

  it("keeps the conversation another sync stored first and leaves its announcement to that sync", async () => {
    const w = setup();
    const brief = await w.start();
    sign(w, brief.id);
    w.conversations.found = { conversationId: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d" };
    const store = w.briefs.recordFirstConversation.bind(w.briefs);
    vi.spyOn(w.briefs, "recordFirstConversation").mockImplementationOnce(async (input) => {
      await store({ briefId: input.briefId, conversationId: CONVERSATION });
      return false;
    });

    await sync(w, brief.id);

    expect(w.jobs.ofKind("onboarding.first_conversation")).toEqual([]);
    expect(w.briefs.briefs.get(brief.id)?.firstConversationId).toBe(CONVERSATION);
  });

  it("posts the first-conversation card again when the operator opens the thread and has not answered", async () => {
    const w = setup();
    const posted: Array<{ eventId: string }> = [];
    const messages = {
      openThread: vi.fn(async () => ({ conversationId: "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b" })),
      post: vi.fn(async (input: { eventId: string }) => { posted.push(input); }),
      offerJobDescription: vi.fn(async () => undefined),
    };
    const withThreads = new OnboardingService({
      briefs: w.briefs, progress: w.progress, websites: w.websites, documents: w.documents, jobs: w.jobs, outcomes: w.outcomes, messages, conversations: w.conversations, now: () => new Date("2026-12-18T10:00:00.000Z"),
    });
    const { brief } = await withThreads.startBrief({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, agentId: null, operatorLanguage: "en" });
    await w.briefs.recordFirstConversation({ briefId: brief.id, conversationId: CONVERSATION });
    w.conversations.byId.set(CONVERSATION, {
      conversationId: CONVERSATION, startedAt: new Date(), channel: "website_embed", routine: null, routineHandedOff: false, latestDelivery: null,
    });

    await withThreads.startBrief({ workspaceId: WORKSPACE, operatorUserId: OPERATOR, agentId: null, operatorLanguage: "en" });

    expect(posted.map((post) => post.eventId)).toContain(`onboarding.first_conversation:${CONVERSATION}`);
  });
});
