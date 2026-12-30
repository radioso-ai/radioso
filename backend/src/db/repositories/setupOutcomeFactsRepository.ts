import { sql } from "kysely";

import {
  HAND_OFF_NOTICE_KINDS,
  type HandOffDestination,
  type HandOffProofFacts,
  type SetupBriefFacts,
  type SetupMaterialFacts,
  type SetupOutcomeFacts,
  type SetupOutcomeFactsStore,
} from "../../modules/onboarding/contracts/setupOutcomes.js";
import { latestNoticeOf } from "../../modules/onboarding/domain/handOffDelivery.js";
import { OPERATOR_TEST_SOURCE_CHANNELS } from "../../shared/domain/conversationSource.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import type { AgentRepositoryPort } from "./agentRepository.js";
import { AgentLiveSurfaceRepository } from "./agentLiveSurfaceRepository.js";
import { visitorConversationsOf } from "./visitorConversations.js";

/** What the delivery log is read for: one agent's hand-offs to the destination they go to now. */
interface HandOffScope {
  readonly workspaceId: string;
  readonly agentId: string;
  readonly destination: HandOffDestination;
}

const RECEIVED_EMAIL_LIMIT = 25;
const WEBHOOK_DELIVERED_LIMIT = 10;
const NOTICE_ROW_LIMIT = 10;

/**
 * The rows the five setup outcomes are read from. Each read names the workspace, and the agent where
 * the outcome belongs to one, so a second agent's activity never turns the first one's outcome green.
 */
export class SetupOutcomeFactsRepository implements SetupOutcomeFactsStore {
  private readonly live: AgentLiveSurfaceRepository;

  constructor(
    private readonly db: Db,
    agents: Pick<AgentRepositoryPort, "findByIdAndWorkspaceId">,
  ) {
    this.live = new AgentLiveSurfaceRepository(db, agents);
  }

  async read(workspaceId: string, destinationOf: (agentId: string) => Promise<HandOffDestination>): Promise<SetupOutcomeFacts> {
    const { agentId, brief } = await this.setupAgent(workspaceId);
    const workspaceHasPublishedAgent = await this.hasPublishedAgent(workspaceId);
    if (agentId === null) {
      return {
        agentId: null,
        brief: null,
        material: await this.material(workspaceId, null),
        handOff: { receivedEmails: [], webhookDelivered: [], latestNotice: null },
        live: { published: false, hasPublicDoor: false },
        workspaceHasPublishedAgent,
        hasFirstConversation: false,
        hasProductionConversation: await this.hasProductionConversation(workspaceId),
      };
    }
    const [material, handOff, live, hasFirstConversation, hasProductionConversation] = await Promise.all([
      this.material(workspaceId, brief?.id ?? null),
      destinationOf(agentId).then((destination) => this.handOffProof({ workspaceId, agentId, destination })),
      this.live.read({ workspaceId, agentId }),
      this.hasVisitorConversation(workspaceId, agentId),
      this.hasProductionConversation(workspaceId),
    ]);
    return { agentId, brief, material, handOff, live, workspaceHasPublishedAgent, hasFirstConversation, hasProductionConversation };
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

  /**
   * Where this agent's hand-offs went and whether they got there, for the destination they go to
   * now. Every read starts at `notification_deliveries_agent_idx` (the agent first) and ends at a
   * LIMIT. The walk over one agent's rows is not bounded when the proof is rare or old: a partial
   * index on `(agent_id, created_at DESC, id DESC) WHERE kind = 'test' OR channel = 'webhook'` is
   * the way to bound it, when an agent's log grows large enough to need one.
   */
  private async handOffProof(scope: HandOffScope): Promise<HandOffProofFacts> {
    const queries = this.handOffQueries(scope);
    const [received, webhooks, notices] = await Promise.all([
      queries.received?.execute() ?? [],
      queries.webhookDelivered?.execute() ?? [],
      queries.latestNotice?.execute() ?? [],
    ]);
    const latest = latestNoticeOf(notices.map((row) => ({ requestId: row.request_id, outcome: row.outcome, channel: row.channel === "webhook" ? "webhook" as const : "email" as const })));
    return {
      receivedEmails: received.flatMap((row) => row.recipient_email === null ? [] : [row.recipient_email.toLowerCase()]),
      webhookDelivered: webhooks.flatMap((row) => row.webhook_host === null ? [] : [{ host: row.webhook_host, at: new Date(row.proof_at) }]),
      latestNotice: latest === null ? null : { outcome: latest.outcome, channel: latest.channel },
    };
  }

  /**
   * The three reads, unexecuted, so a test can plan the very queries production runs. A read the
   * destination makes pointless (no address, no webhook) is null.
   */
  handOffQueries({ workspaceId, agentId, destination }: HandOffScope) {
    const emails = [...new Set(destination.emails.map((email) => email.trim().toLowerCase()))];
    const host = destination.webhookHost;
    const { changedAt } = destination;
    const base = () => this.db
      .selectFrom("notification_deliveries as nd")
      .where("nd.agent_id", "=", agentId)
      .where("nd.workspace_id", "=", workspaceId);

    // Real notices count through a production conversation; a test notice has none.
    const forAgent = () => base()
      .leftJoin("conversations as c", "c.id", "nd.conversation_id")
      .where("nd.kind", "in", HAND_OFF_NOTICE_KINDS)
      .where((eb) => eb.or([
        eb("nd.kind", "=", "test"),
        eb.and([eb("c.workspace_id", "=", workspaceId), eb("c.purpose", "=", "production")]),
      ]));

    const received = emails.length === 0 ? null : base()
      .select("nd.recipient_email")
      .where("nd.kind", "=", "test")
      .where("nd.received_at", "is not", null)
      .where("nd.recipient_email", "in", emails)
      .orderBy("nd.created_at", "desc")
      .orderBy("nd.id", "desc")
      .limit(RECEIVED_EMAIL_LIMIT);

    // A real notice posts through its conversation's pinned release, so it proves the destination
    // only if that release was published after the change as well as the notice being created.
    const webhookDelivered = host === null ? null : forAgent()
      .leftJoin("agent_revisions as r", "r.id", "c.agent_revision_id")
      .select(sql<Date>`least(nd.created_at, coalesce(r.published_at, nd.created_at))`.as("proof_at"))
      .select("nd.webhook_host")
      .where("nd.channel", "=", "webhook")
      .where("nd.outcome", "=", "sent")
      .where("nd.webhook_host", "=", host)
      .$if(changedAt !== null, (query) => query
        // The plain bound lets the index walk stop at the change; the release bound is the exact rule.
        .where("nd.created_at", ">", changedAt)
        .where(sql<boolean>`least(nd.created_at, coalesce(r.published_at, nd.created_at)) > ${changedAt}`))
      .orderBy("nd.created_at", "desc")
      .orderBy("nd.id", "desc")
      .limit(WEBHOOK_DELIVERED_LIMIT);

    const latestNotice = emails.length === 0 && host === null ? null : forAgent()
      .select(["nd.request_id", "nd.outcome", "nd.channel"])
      // A notice from before the destination last changed says nothing about where it goes now,
      // even when the host or address is the same as it was before an edit.
      .$if(changedAt !== null, (query) => query.where("nd.created_at", ">", changedAt))
      .where((eb) => eb.or([
        ...(emails.length > 0 ? [eb.and([eb("nd.channel", "=", "email"), eb("nd.recipient_email", "in", emails)])] : []),
        ...(host !== null ? [eb.and([eb("nd.channel", "=", "webhook"), eb("nd.webhook_host", "=", host)])] : []),
      ]))
      .orderBy("nd.created_at", "desc")
      .orderBy("nd.id", "desc")
      .limit(NOTICE_ROW_LIMIT);

    return { received, webhookDelivered, latestNotice };
  }

  /** The first-conversation rule's definition of a counted conversation (`visitorConversationsOf`), as a yes or no. */
  private async hasVisitorConversation(workspaceId: string, agentId: string): Promise<boolean> {
    const row = await visitorConversationsOf(this.db, workspaceId, agentId).select("c.id").limit(1).executeTakeFirst();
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
