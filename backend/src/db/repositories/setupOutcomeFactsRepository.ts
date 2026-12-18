import { sql } from "kysely";

import type {
  HandOffDeliveryOutcome,
  SetupBriefFacts,
  SetupMaterialFacts,
  SetupOutcomeFacts,
  SetupOutcomeFactsStore,
} from "../../modules/onboarding/contracts/setupOutcomes.js";
import { OPERATOR_TEST_SOURCE_CHANNELS } from "../../shared/domain/conversationSource.js";
import { HUMAN_AUTHORED_MESSAGE_SOURCES } from "../../shared/domain/messageAuthorship.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import type { AgentRepositoryPort } from "./agentRepository.js";

/** The channels a visitor reaches a published agent on: the hosted link and the website embed. */
const VISITOR_SOURCE_CHANNELS = ["anonymous", "website_embed"];

const HAND_OFF_DELIVERY_KINDS = ["handoff", "contact_request"];

/**
 * The rows the five setup outcomes are read from. Each read names the workspace, and the agent where
 * the outcome belongs to one, so a second agent's activity never turns the first one's outcome green.
 */
export class SetupOutcomeFactsRepository implements SetupOutcomeFactsStore {
  constructor(
    private readonly db: Db,
    private readonly agents: Pick<AgentRepositoryPort, "findByIdAndWorkspaceId">,
  ) {}

  async read(workspaceId: string): Promise<SetupOutcomeFacts> {
    const { agentId, brief } = await this.setupAgent(workspaceId);
    const workspaceHasPublishedAgent = await this.hasPublishedAgent(workspaceId);
    if (agentId === null) {
      return {
        agentId: null,
        brief: null,
        material: await this.material(workspaceId, null),
        latestHandOffDelivery: null,
        live: { published: false, hasPublicDoor: false },
        workspaceHasPublishedAgent,
        hasFirstConversation: false,
        hasProductionConversation: await this.hasProductionConversation(workspaceId),
      };
    }
    const [material, latestHandOffDelivery, live, hasFirstConversation, hasProductionConversation] = await Promise.all([
      this.material(workspaceId, brief?.id ?? null),
      this.latestHandOffDelivery(workspaceId, agentId),
      this.liveSurface(workspaceId, agentId),
      this.hasVisitorConversation(workspaceId, agentId),
      this.hasProductionConversation(workspaceId),
    ]);
    return { agentId, brief, material, latestHandOffDelivery, live, workspaceHasPublishedAgent, hasFirstConversation, hasProductionConversation };
  }

  /** The open brief's agent, else the workspace's default agent, else none. */
  private async setupAgent(workspaceId: string): Promise<{ agentId: string | null; brief: SetupBriefFacts | null }> {
    const open = await this.briefRow(workspaceId, { open: true });
    if (open !== null) return { agentId: open.agentId, brief: open.brief };
    const workspace = await this.db.selectFrom("workspaces").select("default_agent_id").where("id", "=", workspaceId).executeTakeFirst();
    const agentId = workspace?.default_agent_id ?? null;
    if (agentId === null) return { agentId: null, brief: null };
    const own = await this.briefRow(workspaceId, { agentId });
    return { agentId, brief: own?.brief ?? null };
  }

  private async briefRow(workspaceId: string, filter: { open: true } | { agentId: string }): Promise<{ agentId: string; brief: SetupBriefFacts } | null> {
    let query = this.db
      .selectFrom("onboarding_briefs as b")
      .select(["b.id", "b.agent_id", "b.signed_at", "b.setup_completed_at", "b.first_conversation_by"])
      .select((eb) => eb
        .selectFrom("onboarding_brief_slots as s")
        .select((inner) => inner.fn.countAll<string>().as("count"))
        .whereRef("s.brief_id", "=", "b.id")
        .where("s.status", "=", "settled")
        .as("settled_slots"))
      .where("b.workspace_id", "=", workspaceId);
    query = "open" in filter
      ? query.where("b.setup_completed_at", "is", null).orderBy("b.created_at", "asc")
      : query.where("b.agent_id", "=", filter.agentId);
    const row = await query.limit(1).executeTakeFirst();
    if (!row) return null;
    return {
      agentId: row.agent_id,
      brief: {
        id: row.id,
        signed: row.signed_at !== null,
        setupCompleted: row.setup_completed_at !== null,
        settledSlotCount: Number(row.settled_slots ?? 0),
        firstConversationBy: row.first_conversation_by === "operator" || row.first_conversation_by === "visitor" ? row.first_conversation_by : null,
      },
    };
  }

  private async hasPublishedAgent(workspaceId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom("agents")
      .select("id")
      .where("workspace_id", "=", workspaceId)
      .where("published_revision_id", "is not", null)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  private async liveSurface(workspaceId: string, agentId: string): Promise<SetupOutcomeFacts["live"]> {
    const agent = await this.agents.findByIdAndWorkspaceId(agentId, workspaceId);
    const published = await this.db
      .selectFrom("agents as a")
      .innerJoin("agent_revisions as r", (join) => join
        .onRef("r.id", "=", "a.published_revision_id")
        .onRef("r.agent_id", "=", "a.id")
        .onRef("r.workspace_id", "=", "a.workspace_id"))
      .select("r.id")
      .where("a.workspace_id", "=", workspaceId)
      .where("a.id", "=", agentId)
      .executeTakeFirst();
    const surfaces = agent?.surfaceSettings;
    return {
      published: published !== undefined,
      hasPublicDoor: surfaces !== undefined && (surfaces.anonymousChat.enabled === true || surfaces.websiteEmbed.enabled === true),
    };
  }

  /** The latest notice a visitor's conversation with this agent produced; the owner's own test conversations send none. */
  private async latestHandOffDelivery(workspaceId: string, agentId: string): Promise<HandOffDeliveryOutcome | null> {
    const row = await this.db
      .selectFrom("notification_deliveries as nd")
      .innerJoin("conversations as c", "c.id", "nd.conversation_id")
      .select("nd.outcome")
      .where("nd.workspace_id", "=", workspaceId)
      .where("nd.agent_id", "=", agentId)
      .where("nd.kind", "in", HAND_OFF_DELIVERY_KINDS)
      .where("c.workspace_id", "=", workspaceId)
      .where("c.purpose", "=", "production")
      .orderBy("nd.created_at", "desc")
      .orderBy("nd.id", "desc")
      .limit(1)
      .executeTakeFirst();
    if (!row) return null;
    return row.outcome === "sent" ? "sent" : row.outcome === "not_dispatched" ? "not_dispatched" : "refused";
  }

  /**
   * A production conversation on the hosted link or the website embed whose agent replied. The
   * channel filter leaves out Test Chat, Ray's probe turns and every API channel, and the message
   * filter leaves out a teammate's takeover reply, which is stored as an assistant message too.
   */
  private async hasVisitorConversation(workspaceId: string, agentId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom("conversations as c")
      .select("c.id")
      .where("c.workspace_id", "=", workspaceId)
      .where("c.agent_id", "=", agentId)
      .where("c.purpose", "=", "production")
      .where("c.source_channel", "in", VISITOR_SOURCE_CHANNELS)
      .where((eb) => eb.exists(eb
        .selectFrom("messages as m")
        .select("m.id")
        .where("m.workspace_id", "=", workspaceId)
        .whereRef("m.conversation_id", "=", "c.id")
        .where("m.role", "=", "assistant")
        .where((inner) => inner.or([
          inner("m.source", "is", null),
          inner("m.source", "not in", [...HUMAN_AUTHORED_MESSAGE_SOURCES]),
        ]))))
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /**
   * Any production conversation in the workspace, on any channel, that is not operator-test
   * traffic. It decides whether Ray may talk about conversations at all, so a workspace whose
   * traffic is email, WhatsApp or a second agent is not treated as one nobody has talked to.
   */
  private async hasProductionConversation(workspaceId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom("conversations as c")
      .select("c.id")
      .where("c.workspace_id", "=", workspaceId)
      .where("c.purpose", "=", "production")
      .where((eb) => eb.or([
        eb("c.source_channel", "is", null),
        eb("c.source_channel", "not in", [...OPERATOR_TEST_SOURCE_CHANNELS]),
      ]))
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** The documents and crawl in scope: the brief's own sources when it has some, else everything in the workspace. */
  private async material(workspaceId: string, briefId: string | null): Promise<SetupMaterialFacts> {
    const sources = briefId === null ? [] : await this.db
      .selectFrom("onboarding_brief_sources")
      .select(["id", "kind", "document_id", "document_source_id", "crawl_job_id"])
      .where("brief_id", "=", briefId)
      .execute();
    const scoped = sources.length > 0;
    const documentIds = sources.flatMap((source) => source.document_id ? [source.document_id] : []);
    const sourceIds = sources.flatMap((source) => source.document_source_id ? [source.document_source_id] : []);
    const crawlJobIds = sources.flatMap((source) => source.crawl_job_id ? [source.crawl_job_id] : []);
    // A scoped read with no documents or document sources (a crawl or notes only) matches no document.
    const noDocumentsInScope = scoped && documentIds.length === 0 && sourceIds.length === 0;

    // One LIMIT 1 probe per status: the outcome needs to know whether a document is ready, failed
    // or unfinished, never how many, so a large workspace costs three index probes, not a scan.
    const firstDocumentWhere = async (statuses: string[]): Promise<string | null> => {
      if (noDocumentsInScope) return null;
      let query = this.db
        .selectFrom("documents")
        .select("id")
        .where("workspace_id", "=", workspaceId)
        .where("status", "in", statuses);
      if (scoped) {
        query = query.where((eb) => eb.or([
          ...(documentIds.length > 0 ? [eb("id", "in", documentIds)] : []),
          ...(sourceIds.length > 0 ? [eb("source_id", "in", sourceIds)] : []),
        ]));
      }
      return (await query.limit(1).executeTakeFirst())?.id ?? null;
    };
    const [ready, failed, unfinished, crawl] = await Promise.all([
      firstDocumentWhere(["ready"]),
      firstDocumentWhere(["failed"]),
      firstDocumentWhere(["queued", "processing"]),
      scoped && crawlJobIds.length === 0 ? Promise.resolve(null) : this.crawlProgress(workspaceId, scoped ? crawlJobIds : null),
    ]);

    // A site waits up to a minute for the first question before its crawl starts; the plan may refuse it then, or the start give up.
    const { refused, startFailed } = briefId === null ? { refused: [], startFailed: [] } : await this.crawlStartOutcomes(briefId);
    const notStarted = sources.filter((source) => source.kind === "website" && source.crawl_job_id === null);
    const websiteAwaitingCrawl = notStarted.some((source) => !refused.includes(source.id) && !startFailed.includes(source.id));
    const crawlStartFailed = notStarted.some((source) => startFailed.includes(source.id));
    const limitedByPlan = refused.length > 0 || (crawlJobIds.length > 0 && await this.anyCrawlLimitedByPlan(workspaceId, crawlJobIds));

    const tellMyselfSettled = briefId !== null && sources.some((source) => source.kind === "tell_myself")
      && (await this.db
        .selectFrom("onboarding_brief_slots")
        .select("slot_key")
        .where("brief_id", "=", briefId)
        .where("slot_key", "=", "notes")
        .where("status", "=", "settled")
        .executeTakeFirst()) !== undefined;

    return {
      scope: scoped ? "brief" : "workspace",
      sourceCount: sources.length,
      hasReadyDocument: ready !== null,
      hasFailedDocument: failed !== null,
      unfinishedDocumentId: unfinished,
      crawl,
      tellMyselfSettled,
      websiteAwaitingCrawl,
      limitedByPlan,
      crawlStartFailed,
    };
  }

  /** The brief's sites whose crawl the plan left no room to start, or whose start gave up, as onboarding's start job recorded them. */
  private async crawlStartOutcomes(briefId: string): Promise<{ refused: string[]; startFailed: string[] }> {
    const row = await this.db
      .selectFrom("onboarding_briefs")
      .select([sql<unknown>`observed -> 'crawlRefusedSourceIds'`.as("refused"), sql<unknown>`observed -> 'crawlStartFailedSourceIds'`.as("start_failed")])
      .where("id", "=", briefId)
      .executeTakeFirst();
    const ids = (value: unknown): string[] => Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
    return { refused: ids(row?.refused), startFailed: ids(row?.start_failed) };
  }

  /** Whether a brief's crawl ended at the page limit the plan's documents set. */
  private async anyCrawlLimitedByPlan(workspaceId: string, jobIds: string[]): Promise<boolean> {
    const row = await this.db
      .selectFrom("website_crawl_jobs")
      .select("id")
      .where("workspace_id", "=", workspaceId)
      .where("id", "in", jobIds)
      .where(sql<boolean>`(result_json ->> 'limitedByPlan') = 'true'`)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /**
   * Pages read and pages known across the running crawls, counted in SQL from each checkpoint's
   * URL lists so no checkpoint (up to thousands of URLs) crosses the wire. Null when none runs.
   */
  private async crawlProgress(workspaceId: string, jobIds: string[] | null): Promise<{ pagesReady: number; pagesKnown: number } | null> {
    const length = (key: string) => sql<number>`COALESCE(jsonb_array_length(CASE WHEN jsonb_typeof(checkpoint_json -> ${key}) = 'array' THEN checkpoint_json -> ${key} ELSE '[]'::jsonb END), 0)`;
    let query = this.db
      .selectFrom("website_crawl_jobs")
      .select(() => [
        sql<string>`COUNT(*)`.as("running"),
        sql<string>`COALESCE(SUM(${length("processedCanonicalUrls")}), 0)`.as("pages_ready"),
        sql<string>`COALESCE(SUM(GREATEST(${length("discoveredUrls")}, ${length("processedCanonicalUrls")} + ${length("queuedUrls")} + ${length("processingUrls")})), 0)`.as("pages_known"),
      ])
      .where("workspace_id", "=", workspaceId)
      .where("status", "in", ["queued", "processing", "paused"]);
    if (jobIds !== null) query = query.where("id", "in", jobIds);
    const row = await query.executeTakeFirstOrThrow();
    return Number(row.running) === 0 ? null : { pagesReady: Number(row.pages_ready), pagesKnown: Number(row.pages_known) };
  }
}
