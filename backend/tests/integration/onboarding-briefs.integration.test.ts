import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OnboardingBriefRepository } from "../../src/db/repositories/onboardingBriefRepository.js";
import { OnboardingMaterialRepository } from "../../src/db/repositories/onboardingMaterialRepository.js";
import { InvalidSlotValueError } from "../../src/modules/onboarding/contracts/slots.js";
import { questionDigest } from "../../src/modules/onboarding/jobs.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("onboarding briefs and their material (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const briefs = new OnboardingBriefRepository(database.kysely);
  const material = new OnboardingMaterialRepository(database.kysely);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const agentId = randomUUID();
  const operatorId = randomUUID();

  const insertDocument = async (input: { status: string; sourceId?: string | null; markdown?: string; filename?: string | null; mime?: string | null; metadata?: Record<string, unknown>; createdAt?: string }) => {
    const id = randomUUID();
    await database.query(
      `INSERT INTO documents (id, workspace_id, title, source_content, markdown_content, status, source_id, source_kind, source_filename, source_mime_type, metadata, created_at)
       VALUES ($1,$2,'Guest handbook',$3,$3,$4,$5,$6,$7,$8,$9::jsonb,COALESCE($10::timestamptz, now()))`,
      [id, workspaceId, input.markdown ?? "text", input.status, input.sourceId ?? null, input.filename ? "uploaded_file" : "inline_text", input.filename ?? null, input.mime ?? null, JSON.stringify(input.metadata ?? {}), input.createdAt ?? null],
    );
    return id;
  };
  const insertChunk = async (documentId: string, index: number, startOffset: number) => {
    const id = randomUUID();
    await database.query(
      `INSERT INTO chunks (id, document_id, workspace_id, chunk_index, content, search_text, start_offset, end_offset, metadata)
       VALUES ($1,$2,$3,$4,'chunk text','chunk text',$5,$6,'{}'::jsonb)`,
      [id, documentId, workspaceId, index, startOffset, startOffset + 10],
    );
    return id;
  };
  const insertWebsiteSource = async (url: string) => {
    const id = randomUUID();
    await database.query("INSERT INTO document_sources (id, workspace_id, kind, name, config) VALUES ($1,$2,'website',$3,$4::jsonb)", [id, workspaceId, url, JSON.stringify({ url })]);
    return id;
  };

  beforeAll(async () => {
    await database.query("INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)", [accountId, "Stillwater Retreat", `onboarding-${accountId}@example.com`, "hash"]);
    for (const id of [workspaceId, otherWorkspaceId]) {
      await database.query("INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)", [id, accountId, `Onboarding ${id}`, `onboarding-${id}`]);
    }
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1,$2,'Mira')", [agentId, workspaceId]);
    await database.query("UPDATE workspaces SET default_agent_id = $1 WHERE id = $2", [agentId, workspaceId]);
  });

  afterAll(async () => {
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  describe("the brief store", () => {
    it("resolves the default agent, and no agent from another workspace", async () => {
      expect(await briefs.resolveAgentId({ workspaceId, agentId: null })).toBe(agentId);
      expect(await briefs.resolveAgentId({ workspaceId: otherWorkspaceId, agentId })).toBeNull();
    });

    it("keeps one brief per agent", async () => {
      const first = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId: operatorId, operatorLanguage: "en" });
      const second = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId: randomUUID(), operatorLanguage: "de" });
      expect(first.created).toBe(true);
      expect(second).toMatchObject({ created: false, brief: { id: first.brief.id, operatorUserId: operatorId, operatorLanguage: "en", version: 1 } });
      expect(await briefs.find({ workspaceId: otherWorkspaceId, briefId: first.brief.id })).toBeNull();
    });

    it("bumps the version on every source and slot write, and keeps an operator's slot from a reread", async () => {
      const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId: operatorId, operatorLanguage: "en" });
      const source = await briefs.addSource({ briefId: brief.id, kind: "tell_myself", beforeFirstQuestion: true });
      expect(source).toMatchObject({ kind: "tell_myself", beforeFirstQuestion: true, crawlJobId: null });
      expect(await briefs.writeSlot({ briefId: brief.id, key: "business_name", value: { text: "Stillwater", confidence: "high" }, origin: "operator", status: "settled", sourceRef: null })).toBe(true);
      const reread = await briefs.writeSlot({
        briefId: brief.id,
        key: "business_name",
        value: { text: "Stillwater Retreat", confidence: "medium" },
        origin: "source",
        status: "proposed",
        sourceRef: { kind: "page", documentId: null, url: "https://stillwater.example/" },
        replaceOnlyOrigins: ["source", "assumed", "generated"],
      });
      expect(reread).toBe(false);
      const [slot] = await briefs.listSlots(brief.id);
      expect(slot).toMatchObject({ key: "business_name", origin: "operator", value: { text: "Stillwater" } });
      expect((await briefs.find({ workspaceId, briefId: brief.id }))?.version).toBe(3);
    });

    it("merges two sites' rankings into one slot", async () => {
      const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId: operatorId, operatorLanguage: "en" });
      const [one, two] = [randomUUID(), randomUUID()];
      await briefs.recordRankedPages({ briefId: brief.id, entry: { sourceId: one, urls: ["https://stillwater.example/rooms"], outcome: "ranked" } });
      await briefs.recordRankedPages({ briefId: brief.id, entry: { sourceId: two, urls: [], outcome: "no_candidates" } });
      await briefs.recordRankedPages({ briefId: brief.id, entry: { sourceId: one, urls: ["https://stillwater.example/prices"], outcome: "ranked" } });
      const slot = (await briefs.listSlots(brief.id)).find((entry) => entry.key === "ranked_pages");
      expect(slot?.value).toEqual({ sources: [
        { sourceId: two, urls: [], outcome: "no_candidates" },
        { sourceId: one, urls: ["https://stillwater.example/prices"], outcome: "ranked" },
      ] });
    });

    it("replaces the reconcile snapshot only from the one it read, and records a refused crawl once", async () => {
      const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId: operatorId, operatorLanguage: "en" });
      expect(await briefs.replaceObserved({ briefId: brief.id, expected: {}, next: { outcomes: { material_read: "in_progress" } } })).toBe(true);
      expect(await briefs.replaceObserved({ briefId: brief.id, expected: {}, next: { outcomes: { material_read: "done" } } })).toBe(false);
      const sourceId = randomUUID();
      await briefs.recordCrawlRefused({ briefId: brief.id, sourceId });
      await briefs.recordCrawlRefused({ briefId: brief.id, sourceId });
      expect((await briefs.find({ workspaceId, briefId: brief.id }))?.observed).toEqual({ outcomes: { material_read: "in_progress" }, crawlRefusedSourceIds: [sourceId] });
    });

    it("records what the jobs observed in a shape the reconcile snapshot still swaps against", async () => {
      const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId: operatorId, operatorLanguage: "en" });
      const sourceId = randomUUID();
      const question = "Gibt es Parkplätze am Haus?";
      await briefs.writeSlot({ briefId: brief.id, key: "first_question", value: { text: question, language: null }, origin: "operator", status: "settled", sourceRef: null });
      await briefs.recordFirstAnswerEnded({ briefId: brief.id, questionDigest: questionDigest(question), reason: "usage_limit" });
      // An earlier question's job never replaces the current question's end.
      await briefs.recordFirstAnswerEnded({ briefId: brief.id, questionDigest: questionDigest("Do you have a sauna?"), reason: "answer_failed" });
      await briefs.recordCrawlStartFailed({ briefId: brief.id, sourceId });
      await briefs.recordCrawlStartFailed({ briefId: brief.id, sourceId });
      await briefs.markDocumentsRead({ briefId: brief.id, documentIds: ["doc-a", "doc-b"] });
      await briefs.markDocumentsRead({ briefId: brief.id, documentIds: ["doc-b", "doc-c"] });
      await briefs.recordNotesIngestEnded({ briefId: brief.id, reason: "limited_by_plan" });
      const sources = (await briefs.listSources(brief.id)).length;

      const observed = (await briefs.find({ workspaceId, briefId: brief.id }))!.observed;
      expect(observed).toMatchObject({
        firstAnswerEnded: { questionDigest: questionDigest(question), reason: "usage_limit", sources },
        crawlStartFailedSourceIds: [sourceId],
        firstReadDocumentIds: ["doc-a", "doc-b", "doc-c"],
        notesIngestEnded: { reason: "limited_by_plan" },
      });
      expect(await briefs.replaceObserved({ briefId: brief.id, expected: observed, next: { ...observed, outcomes: { material_read: "done" } } })).toBe(true);

      await briefs.clearCrawlStartFailed({ briefId: brief.id, sourceId });
      expect((await briefs.find({ workspaceId, briefId: brief.id }))?.observed.crawlStartFailedSourceIds).toEqual([]);
      await briefs.clearFirstAnswerEnded({ briefId: brief.id });
      expect((await briefs.find({ workspaceId, briefId: brief.id }))?.observed.firstAnswerEnded).toBeUndefined();
    });

    it("keeps a full ranking list as it is, so the whole list reads back under its schema", async () => {
      const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId: operatorId, operatorLanguage: "en" });
      for (let n = 0; n < 25; n += 1) {
        await briefs.recordRankedPages({ briefId: brief.id, entry: { sourceId: randomUUID(), urls: [], outcome: "no_picks" } });
      }
      const ranked = async () => ((await briefs.listSlots(brief.id)).find((entry) => entry.key === "ranked_pages")?.value as { sources: { sourceId: string; outcome: string }[] }).sources;
      const full = await ranked();
      expect(full).toHaveLength(20);

      await briefs.recordRankedPages({ briefId: brief.id, entry: { sourceId: full[0].sourceId, urls: ["https://stillwater.example/rooms"], outcome: "ranked" } });
      const replaced = await ranked();
      expect(replaced).toHaveLength(20);
      expect(replaced.find((entry) => entry.sourceId === full[0].sourceId)?.outcome).toBe("ranked");
    });

    it("refuses a slot value its key's schema does not take, and keeps a skipped slot's empty value", async () => {
      const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId: operatorId, operatorLanguage: "en" });
      const tooMany = { items: Array.from({ length: 51 }, (_, n) => ({ text: `Note ${n}`, origin: "operator" })) };
      await expect(briefs.writeSlot({ briefId: brief.id, key: "notes", value: tooMany, origin: "operator", status: "settled", sourceRef: null })).rejects.toThrow(InvalidSlotValueError);
      await expect(briefs.recordRankedPages({ briefId: brief.id, entry: { sourceId: "not-a-uuid", urls: [], outcome: "ranked" } })).rejects.toThrow(InvalidSlotValueError);
      expect(await briefs.writeSlot({ briefId: brief.id, key: "procedure", value: {}, origin: "operator", status: "skipped", sourceRef: null })).toBe(true);
      expect((await briefs.listSlots(brief.id)).find((slot) => slot.key === "procedure")).toMatchObject({ value: {}, status: "skipped" });
    });

    it("names a site's crawl once", async () => {
      const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId: operatorId, operatorLanguage: "en" });
      const documentSourceId = await insertWebsiteSource("https://stillwater.example");
      const source = await briefs.addSource({ briefId: brief.id, kind: "website", documentSourceId, beforeFirstQuestion: true });
      const [first, second] = [randomUUID(), randomUUID()];
      for (const id of [first, second]) {
        await database.query("INSERT INTO website_crawl_jobs (id, workspace_id, source_id, requested_url, crawl_limit, status) VALUES ($1,$2,$3,'https://stillwater.example',50,'queued')", [id, workspaceId, documentSourceId]);
      }
      expect(await briefs.attachCrawl({ briefId: brief.id, sourceId: source.id, crawlJobId: first, documentSourceId })).toBe(true);
      expect(await briefs.attachCrawl({ briefId: brief.id, sourceId: source.id, crawlJobId: second, documentSourceId })).toBe(false);
      expect((await briefs.listSources(brief.id)).find((row) => row.id === source.id)?.crawlJobId).toBe(first);
      expect(await briefs.countWebsiteSourcesSince({ briefId: brief.id, since: new Date(Date.now() - 60_000) })).toBe(1);
    });
  });

  describe("the material read", () => {
    it("names a scanned file's failure from its job's code", async () => {
      const scanned = await insertDocument({ status: "failed", filename: "scan.pdf", mime: "application/pdf" });
      await database.query(
        "INSERT INTO document_processing_jobs (id, document_id, workspace_id, document_revision, status, last_error_code) VALUES ($1,$2,$3,1,'failed','empty_content')",
        [randomUUID(), scanned, workspaceId],
      );
      const ready = await insertDocument({ status: "ready" });
      const progress = await material.documents({ workspaceId, documentIds: [scanned, ready] });
      expect(progress).toEqual(expect.arrayContaining([
        { documentId: scanned, title: "Guest handbook", status: "failed", failure: "empty_content" },
        { documentId: ready, title: "Guest handbook", status: "ready", failure: null },
      ]));
      expect(await material.documents({ workspaceId: otherWorkspaceId, documentIds: [ready] })).toEqual([]);
    });

    it("reads the key pasted text was stored under, and none for a document stored without one", async () => {
      const keyed = await insertDocument({ status: "processing" });
      await database.query("UPDATE documents SET external_document_id = $1 WHERE id = $2", ["onboarding-text:brief:digest", keyed]);
      const unkeyed = await insertDocument({ status: "ready" });

      expect(await material.documentKeys({ workspaceId, documentIds: [keyed, unkeyed] })).toEqual(new Map([[keyed, "onboarding-text:brief:digest"]]));
      expect(await material.documentKeys({ workspaceId: otherWorkspaceId, documentIds: [keyed] })).toEqual(new Map());
    });

    it("reads a PDF chunk's page from the page markers, and none for text without them", async () => {
      const markdown = "Welcome\n<!-- page 2 -->\nRooms and prices\n<!-- page 3 -->\nCancellation";
      const pdf = await insertDocument({ status: "ready", filename: "handbook.pdf", mime: "application/pdf", markdown });
      const first = await insertChunk(pdf, 0, 0);
      const second = await insertChunk(pdf, 1, markdown.indexOf("Rooms"));
      const third = await insertChunk(pdf, 2, markdown.indexOf("Cancellation"));
      const plain = await insertDocument({ status: "ready", markdown: "<!-- page 2 -->\nnot a PDF" });
      const plainChunk = await insertChunk(plain, 0, 16);

      expect((await material.firstExcerpts({ workspaceId, documentId: pdf, limit: 2 })).map((excerpt) => [excerpt.chunkId, excerpt.page])).toEqual([[first, 1], [second, 2]]);
      const pages = await material.chunkPages({ workspaceId, chunkIds: [third, plainChunk] });
      expect(pages.get(third)).toBe(3);
      expect(pages.get(plainChunk)).toBeNull();
    });

    it("counts a site's pages, its ranked pages' states and each page's read position", async () => {
      const url = "https://lakeside.example";
      const documentSourceId = await insertWebsiteSource(url);
      const crawlJobId = randomUUID();
      await database.query(
        "INSERT INTO website_crawl_jobs (id, workspace_id, source_id, requested_url, crawl_limit, status, checkpoint_json, result_json) VALUES ($1,$2,$3,$4,50,'processing',$5::jsonb,NULL)",
        [crawlJobId, workspaceId, documentSourceId, url, JSON.stringify({ discoveredUrls: Array.from({ length: 12 }, (_, index) => `${url}/p${index}`), processedCanonicalUrls: [`${url}/rooms`, `${url}/gone`] })],
      );
      const rooms = await insertDocument({ status: "ready", sourceId: documentSourceId, metadata: { canonicalUrl: `${url}/rooms`, sourceUrl: `${url}/rooms` }, createdAt: "2026-12-01T10:00:00Z" });
      await insertDocument({ status: "processing", sourceId: documentSourceId, metadata: { canonicalUrl: `${url}/prices/` }, createdAt: "2026-12-01T10:01:00Z" });

      const site = await material.website({ workspaceId, documentSourceId, crawlJobId, rankedUrls: [`${url}/rooms`, `${url}/prices`, `${url}/gone`, `${url}/faq`] });
      expect(site).toEqual({
        url,
        crawl: { status: "running", pagesReady: 1, pagesKnown: 12, pagesProcessing: 1, limitedByPlan: false },
        rankedPages: [
          { url: `${url}/rooms`, state: "ready" },
          { url: `${url}/prices`, state: "pending" },
          { url: `${url}/gone`, state: "failed" },
          { url: `${url}/faq`, state: "pending" },
        ],
      });
      expect((await material.readPositions({ workspaceId, documentIds: [rooms] })).get(rooms)).toEqual({ position: 1, of: 2 });

      await database.query("UPDATE website_crawl_jobs SET status = 'completed', result_json = '{\"limitedByPlan\": true}'::jsonb WHERE id = $1", [crawlJobId]);
      expect((await material.website({ workspaceId, documentSourceId, crawlJobId, rankedUrls: [] })).crawl).toMatchObject({ status: "ended", limitedByPlan: true });
      expect(await material.website({ workspaceId: otherWorkspaceId, documentSourceId, crawlJobId, rankedUrls: [] })).toEqual({ url: null, crawl: null, rankedPages: [] });
    });
  });
});
