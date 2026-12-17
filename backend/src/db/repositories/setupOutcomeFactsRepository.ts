import type {
  HandOffDeliveryOutcome,
  SetupBriefFacts,
  SetupMaterialFacts,
  SetupOutcomeFacts,
  SetupOutcomeFactsStore,
} from "../../modules/onboarding/contracts/setupOutcomes.js";
import { HUMAN_AUTHORED_MESSAGE_SOURCES } from "../../shared/domain/messageAuthorship.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import type { AgentRepositoryPort } from "./agentRepository.js";

/** The channels a visitor reaches a published agent on: the hosted link and the website embed. */
const VISITOR_SOURCE_CHANNELS = ["anonymous", "website_embed"];

const HAND_OFF_DELIVERY_KINDS = ["handoff", "contact_request"];

const asStringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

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
      };
    }
    const [material, latestHandOffDelivery, live, hasFirstConversation] = await Promise.all([
      this.material(workspaceId, brief?.id ?? null),
      this.latestHandOffDelivery(workspaceId, agentId),
      this.liveSurface(workspaceId, agentId),
      this.hasVisitorConversation(workspaceId, agentId),
    ]);
    return { agentId, brief, material, latestHandOffDelivery, live, workspaceHasPublishedAgent, hasFirstConversation };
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

  /** The documents and crawl in scope: the brief's own sources when it has some, else everything in the workspace. */
  private async material(workspaceId: string, briefId: string | null): Promise<SetupMaterialFacts> {
    const sources = briefId === null ? [] : await this.db
      .selectFrom("onboarding_brief_sources")
      .select(["kind", "document_id", "document_source_id", "crawl_job_id"])
      .where("brief_id", "=", briefId)
      .execute();
    const scoped = sources.length > 0;

    const documentIds = sources.flatMap((source) => source.document_id ? [source.document_id] : []);
    const sourceIds = sources.flatMap((source) => source.document_source_id ? [source.document_source_id] : []);
    let documents = this.db
      .selectFrom("documents")
      .select(["id", "status"])
      .where("workspace_id", "=", workspaceId);
    if (scoped) {
      documents = documents.where((eb) => eb.or([
        ...(documentIds.length > 0 ? [eb("id", "in", documentIds)] : []),
        ...(sourceIds.length > 0 ? [eb("source_id", "in", sourceIds)] : []),
      ]));
    }
    // A scoped read with no documents or document sources (a crawl or notes only) matches nothing.
    const rows = scoped && documentIds.length === 0 && sourceIds.length === 0 ? [] : await documents.execute();
    const unfinished = rows.find((row) => row.status === "queued" || row.status === "processing");

    const crawlJobIds = sources.flatMap((source) => source.crawl_job_id ? [source.crawl_job_id] : []);
    let running: Array<{ checkpoint_json: unknown }> = [];
    if (!scoped || crawlJobIds.length > 0) {
      let crawls = this.db
        .selectFrom("website_crawl_jobs")
        .select(["checkpoint_json"])
        .where("workspace_id", "=", workspaceId)
        .where("status", "in", ["queued", "processing", "paused"]);
      if (scoped) crawls = crawls.where("id", "in", crawlJobIds);
      running = await crawls.execute();
    }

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
      readyDocuments: rows.filter((row) => row.status === "ready").length,
      failedDocuments: rows.filter((row) => row.status === "failed").length,
      unfinishedDocumentId: unfinished?.id ?? null,
      crawl: running.length === 0 ? null : crawlProgress(running.map((job) => job.checkpoint_json)),
      tellMyselfSettled,
    };
  }
}

/** Pages read and pages known across the running crawls, from each checkpoint's URL lists. */
const crawlProgress = (checkpoints: ReadonlyArray<unknown>): { pagesReady: number; pagesKnown: number } => {
  let pagesReady = 0;
  let pagesKnown = 0;
  for (const checkpoint of checkpoints) {
    const record = (checkpoint !== null && typeof checkpoint === "object" ? checkpoint : {}) as Record<string, unknown>;
    const processed = asStringList(record.processedCanonicalUrls).length;
    const outstanding = asStringList(record.queuedUrls).length + asStringList(record.processingUrls).length;
    pagesReady += processed;
    pagesKnown += Math.max(asStringList(record.discoveredUrls).length, processed + outstanding);
  }
  return { pagesReady, pagesKnown };
};
