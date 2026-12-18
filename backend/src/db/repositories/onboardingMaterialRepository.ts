import { sql } from "kysely";

import { storedTextProfileOf } from "../../modules/documents/domain/documentReading.js";
import { readPageMarkers } from "../../modules/documents/domain/pageReading/figureMarkers.js";
import type {
  CrawlProgress,
  DocumentExcerpt,
  DocumentExcerpts,
  DocumentFailure,
  DocumentProgress,
  RankedPageState,
  ReadPosition,
  SourceProgress,
  WebsiteProgress,
} from "../../modules/onboarding/contracts/reading.js";
import type { Db } from "../../shared/infra/kysely/types.js";

const RUNNING_CRAWL_STATUSES = new Set(["queued", "processing", "paused"]);
const READY_DOCUMENT_STATUSES = ["ready", "indexed"];

/** A page marker line is short; reading this far past an offset takes in a marker that starts at it. */
const MARKER_LINE_ROOM = 32;

/** The rail's reason, from the typed code the failed processing job kept. */
const failureOf = (code: string | null): DocumentFailure => {
  switch (code) {
    case "empty_content":
    case "empty_file":
      return "empty_content";
    case "document_too_large":
      return "too_large";
    case "usage_limit_exceeded":
      return "usage_limit";
    default:
      return "unreadable";
  }
};

const statusOf = (status: string): DocumentProgress["status"] =>
  READY_DOCUMENT_STATUSES.includes(status) ? "ready" : status === "failed" ? "failed" : "processing";

/** The forms one page's address takes: as given, and with or without its trailing slash. */
const addressForms = (url: string): string[] => {
  const bare = url.replace(/#.*$/, "");
  const trimmed = bare.endsWith("/") ? bare.slice(0, -1) : bare;
  return [...new Set([url, bare, trimmed, `${trimmed}/`])];
};

const checkpointLength = (key: string) =>
  sql<number>`COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(checkpoint_json -> ${key}) = 'array' THEN checkpoint_json -> ${key} ELSE '[]'::jsonb END), 0)`;

/**
 * The documents and crawls behind a brief's sources, and the first chunks of a ready document. Every
 * read names the workspace; chunks are partitioned by it.
 */
export class OnboardingMaterialRepository implements SourceProgress, DocumentExcerpts {
  constructor(private readonly db: Db) {}

  async documents({ workspaceId, documentIds }: { workspaceId: string; documentIds: readonly string[] }): Promise<DocumentProgress[]> {
    if (documentIds.length === 0) return [];
    const rows = await this.db
      .selectFrom("documents as d")
      .select(["d.id", "d.title", "d.status"])
      .select((eb) => eb
        .selectFrom("document_processing_jobs as j")
        .select("j.last_error_code")
        .whereRef("j.document_id", "=", "d.id")
        .whereRef("j.workspace_id", "=", "d.workspace_id")
        .where("j.status", "=", "failed")
        .orderBy("j.updated_at", "desc")
        .limit(1)
        .as("failure_code"))
      .where("d.workspace_id", "=", workspaceId)
      .where("d.id", "in", [...documentIds])
      .execute();
    return rows.map((row) => {
      const status = statusOf(row.status);
      return { documentId: row.id, title: row.title, status, failure: status === "failed" ? failureOf(row.failure_code ?? null) : null };
    });
  }

  /** A key is the document's external id, which `DocumentIntake` stores pasted text under. */
  async documentKeys({ workspaceId, documentIds }: { workspaceId: string; documentIds: readonly string[] }): Promise<Map<string, string>> {
    if (documentIds.length === 0) return new Map();
    const rows = await this.db
      .selectFrom("documents")
      .select(["id", "external_document_id"])
      .where("workspace_id", "=", workspaceId)
      .where("id", "in", [...documentIds])
      .where("external_document_id", "is not", null)
      .execute();
    return new Map(rows.flatMap((row) => (row.external_document_id ? [[row.id, row.external_document_id] as const] : [])));
  }

  async website({ workspaceId, documentSourceId, crawlJobId, rankedUrls }: Parameters<SourceProgress["website"]>[0]): Promise<WebsiteProgress> {
    const source = await this.db
      .selectFrom("document_sources")
      .select(sql<string | null>`config ->> 'url'`.as("url"))
      .where("workspace_id", "=", workspaceId)
      .where("id", "=", documentSourceId)
      .where("kind", "=", "website")
      .executeTakeFirst();
    if (!source) return { url: null, crawl: null, rankedPages: [] };
    const [crawl, rankedPages] = await Promise.all([
      crawlJobId === null ? Promise.resolve(null) : this.crawl(workspaceId, documentSourceId, crawlJobId),
      this.rankedPages(workspaceId, documentSourceId, crawlJobId, rankedUrls),
    ]);
    return { url: source.url, crawl, rankedPages };
  }

  async readPositions({ workspaceId, documentIds }: { workspaceId: string; documentIds: readonly string[] }): Promise<Map<string, ReadPosition>> {
    if (documentIds.length === 0) return new Map();
    const ids = [...documentIds];
    const rows = await this.db
      .selectFrom((eb) => eb
        .selectFrom("documents as d")
        .innerJoin("document_sources as s", (join) => join.onRef("s.id", "=", "d.source_id").onRef("s.workspace_id", "=", "d.workspace_id"))
        .select("d.id")
        .select(sql<string>`row_number() OVER (PARTITION BY d.source_id ORDER BY d.created_at, d.id)`.as("position"))
        .select(sql<string>`count(*) OVER (PARTITION BY d.source_id)`.as("of"))
        .where("d.workspace_id", "=", workspaceId)
        .where("s.kind", "=", "website")
        .where("d.source_id", "in", (inner) => inner
          .selectFrom("documents")
          .select("source_id")
          .where("workspace_id", "=", workspaceId)
          .where("id", "in", ids)
          .where("source_id", "is not", null))
        .as("ranked"))
      .selectAll()
      .where("ranked.id", "in", ids)
      .execute();
    return new Map(rows.map((row) => [row.id, { position: Number(row.position), of: Number(row.of) }]));
  }

  async firstExcerpts({ workspaceId, documentId, limit }: { workspaceId: string; documentId: string; limit: number }): Promise<DocumentExcerpt[]> {
    const chunks = await this.db
      .selectFrom("chunks")
      .select(["id", "content", "start_offset"])
      .where("workspace_id", "=", workspaceId)
      .where("document_id", "=", documentId)
      .orderBy("chunk_index", "asc")
      .limit(limit)
      .execute();
    const pages = await this.pagesAt(workspaceId, documentId, chunks.map((chunk) => chunk.start_offset));
    return chunks.map((chunk, index) => ({ chunkId: chunk.id, page: pages[index] ?? null, text: chunk.content }));
  }

  async chunkPages({ workspaceId, chunkIds }: { workspaceId: string; chunkIds: readonly string[] }): Promise<Map<string, number | null>> {
    if (chunkIds.length === 0) return new Map();
    const chunks = await this.db
      .selectFrom("chunks")
      .select(["id", "document_id", "start_offset"])
      .where("workspace_id", "=", workspaceId)
      .where("id", "in", [...chunkIds])
      .execute();
    const pages = new Map<string, number | null>();
    for (const documentId of new Set(chunks.map((chunk) => chunk.document_id))) {
      const own = chunks.filter((chunk) => chunk.document_id === documentId);
      const found = await this.pagesAt(workspaceId, documentId, own.map((chunk) => chunk.start_offset));
      own.forEach((chunk, index) => pages.set(chunk.id, found[index] ?? null));
    }
    return pages;
  }

  /** The crawl's state, with the source's documents counted ready and still processing. */
  private async crawl(workspaceId: string, documentSourceId: string, crawlJobId: string): Promise<CrawlProgress | null> {
    const [job, counts] = await Promise.all([
      this.db
        .selectFrom("website_crawl_jobs")
        .select("status")
        .select(sql<boolean>`COALESCE((result_json ->> 'limitedByPlan') = 'true', false)`.as("limited_by_plan"))
        .select(sql<string>`GREATEST(${checkpointLength("discoveredUrls")}, ${checkpointLength("processedCanonicalUrls")} + ${checkpointLength("queuedUrls")} + ${checkpointLength("processingUrls")})`.as("pages_known"))
        .where("workspace_id", "=", workspaceId)
        .where("id", "=", crawlJobId)
        .executeTakeFirst(),
      this.db
        .selectFrom("documents")
        .select(sql<string>`count(*) FILTER (WHERE status IN ('ready', 'indexed'))`.as("ready"))
        .select(sql<string>`count(*) FILTER (WHERE status IN ('queued', 'processing'))`.as("processing"))
        .where("workspace_id", "=", workspaceId)
        .where("source_id", "=", documentSourceId)
        .executeTakeFirstOrThrow(),
    ]);
    if (!job) return null;
    const pagesReady = Number(counts.ready);
    return {
      status: RUNNING_CRAWL_STATUSES.has(job.status) ? "running" : "ended",
      pagesReady,
      pagesKnown: Math.max(Number(job.pages_known), pagesReady),
      pagesProcessing: Number(counts.processing),
      limitedByPlan: job.limited_by_plan,
    };
  }

  /**
   * Each ranked page: ready once its document is, failed when its document failed or the crawl
   * fetched it and kept no document, pending otherwise.
   */
  private async rankedPages(workspaceId: string, documentSourceId: string, crawlJobId: string | null, rankedUrls: readonly string[]): Promise<RankedPageState[]> {
    if (rankedUrls.length === 0) return [];
    const forms = [...new Set(rankedUrls.flatMap(addressForms))];
    const [documents, processed] = await Promise.all([
      this.db
        .selectFrom("documents")
        .select(["status"])
        .select(sql<string | null>`metadata ->> 'canonicalUrl'`.as("canonical_url"))
        .select(sql<string | null>`metadata ->> 'sourceUrl'`.as("source_url"))
        .where("workspace_id", "=", workspaceId)
        .where("source_id", "=", documentSourceId)
        .where((eb) => eb.or([
          eb(sql<string>`metadata ->> 'canonicalUrl'`, "in", forms),
          eb(sql<string>`metadata ->> 'sourceUrl'`, "in", forms),
        ]))
        .execute(),
      crawlJobId === null ? Promise.resolve([]) : sql<{ url: string }>`
        SELECT processed.url FROM website_crawl_jobs AS j,
          LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(j.checkpoint_json -> 'processedCanonicalUrls') = 'array'
            THEN j.checkpoint_json -> 'processedCanonicalUrls' ELSE '[]'::jsonb END) AS processed(url)
        WHERE j.workspace_id = ${workspaceId} AND j.id = ${crawlJobId} AND processed.url = ANY(${forms}::text[])
      `.execute(this.db).then((result) => result.rows),
    ]);
    const processedForms = new Set(processed.map((row) => row.url));
    return rankedUrls.map((url) => {
      const own = new Set(addressForms(url));
      const statuses = documents
        .filter((row) => (row.canonical_url !== null && own.has(row.canonical_url)) || (row.source_url !== null && own.has(row.source_url)))
        .map((row) => statusOf(row.status));
      if (statuses.includes("ready")) return { url, state: "ready" };
      if (statuses.includes("processing")) return { url, state: "pending" };
      if (statuses.includes("failed") || [...own].some((form) => processedForms.has(form))) return { url, state: "failed" };
      return { url, state: "pending" };
    });
  }

  /**
   * The PDF page each offset starts on, read from the page markers a PDF's page reading writes into
   * the stored text. Null for a document without them; only the text before the last offset crosses
   * the wire.
   */
  private async pagesAt(workspaceId: string, documentId: string, offsets: ReadonlyArray<number | null>): Promise<Array<number | null>> {
    const known = offsets.filter((offset): offset is number => offset !== null);
    if (known.length === 0) return offsets.map(() => null);
    const document = await this.db
      .selectFrom("documents")
      .select(["source_kind", "source_filename", "source_mime_type"])
      .select(sql<boolean>`strpos(markdown_content, '<!-- page ') > 0`.as("has_markers"))
      .select(sql<string>`substring(markdown_content from 1 for ${Math.max(...known) + MARKER_LINE_ROOM})`.as("prefix"))
      .where("workspace_id", "=", workspaceId)
      .where("id", "=", documentId)
      .executeTakeFirst();
    if (!document?.has_markers) return offsets.map(() => null);
    const sourceKind = document.source_kind === "uploaded_file" ? "uploaded_file" : "inline_text";
    const profile = storedTextProfileOf({ sourceKind, sourceFilename: document.source_filename, sourceMimeType: document.source_mime_type });
    if (!profile.pageReadingMarkers) return offsets.map(() => null);
    const markers = readPageMarkers(document.prefix);
    return offsets.map((offset) => {
      if (offset === null) return null;
      const opened = markers.filter((marker) => marker.start <= offset).at(-1);
      return opened?.pageNumber ?? 1;
    });
  }
}
