import type { Router } from "express";
import type { QueryResultRow } from "pg";
import type {
  ConversationChannelContext,
  ReplyBlock,
  ReplyBlockLayout,
  ReplyDraft,
  ReplyOutcome,
  ReviewTurnFacts,
} from "@radioso/conversation-contract";
import type { ConfigFieldDefinition } from "./configSchema.js";

/**
 * Connector-owned host ports. Concrete app services are adapted into these ports by the registry.
 */
export interface ConnectorLogger {
  info(entry: unknown, message?: string): void;
  warn(entry: unknown, message?: string): void;
  error(entry: unknown, message?: string): void;
}

export interface ConnectorDatabasePort {
  query<T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]): Promise<T[]>;
}

/** How a turn answered: the host's reply outcome codes. */
export type ConnectorChatOutcome = ReplyOutcome;

/**
 * A customer message a connector records without running a turn. The connector allocates both
 * ids, so a retry with the same ids records nothing twice: an existing conversation (even one
 * named by `kind: "new"`) and an existing message are left as they are.
 */
export interface ConnectorIngestInput {
  workspaceId: string;
  agentId: string | null;
  conversation:
    | { kind: "new"; conversationId: string; sourceChannel: string; channelContext: ConversationChannelContext }
    | { kind: "existing"; conversationId: string };
  message: { id: string; text: string; receivedAt: Date };
  /** Hands the conversation to a person, with this reason, when the AI owns it; null leaves ownership as it is. */
  humanOwnership: { reason: string } | null;
}

export interface ConnectorIngestResult {
  conversationId: string;
  messageId: string;
  conversationCreated: boolean;
  messageCreated: boolean;
  /** Ownership as the ingest left it; version 0 while no ownership row exists. */
  ownership: { state: "ai_owned" | "human_owned"; version: number };
}

/** The only execution mode a connector may ask `respond` for. */
export type ConnectorTurnExecutionMode = "review";

/** A turn on a recorded customer message (from `ingest`) whose reply comes back unpublished. */
export interface ConnectorRespondInput {
  workspaceId: string;
  agentId: string;
  conversationId: string;
  /** The recorded customer message the turn answers. */
  respondToMessageId: string;
  executionMode: ConnectorTurnExecutionMode;
  /** The most earlier messages the turn reads as conversation history. */
  historyWindow: { maxMessages: number };
  /** The Markdown the channel the reply goes out on draws; without it, every Markdown the host writes. */
  // Message-queue impact: synchronous host port only; no AMQP or worker payload changes.
  replyMarkdown?: ConnectorReplyMarkdownCapability;
}

/**
 * What the turn recorded about itself, for the connector's publication decision. A
 * connector decides on these facts and never on the reply's text. `unknown`,
 * `not_assessed` and `unavailable` mean the host could not tell; treat them as not publishable.
 */
export type ConnectorTurnFacts = ReviewTurnFacts;

/**
 * An unpublished reply. Its presentation is host-owned; a connector stores it and hands it back
 * unchanged, never inspecting it.
 */
export type ConnectorReplyDraft = ReplyDraft;

/**
 * How a `respond` turn ended. `ownershipVersion` is the ownership the turn read; a
 * connector compares it before publishing, since a person may have taken over meanwhile.
 */
export type ConnectorTurnResult =
  | { kind: "draft"; conversationId: string; ownershipVersion: number; facts: ReviewTurnFacts; draft: ReplyDraft }
  /** No reviewable reply: no text, or the model could not be reached. `facts.handoff` names who should take it. */
  | { kind: "no_draft"; conversationId: string; ownershipVersion: number; facts: ReviewTurnFacts }
  /** A person owns the conversation, so no turn ran. */
  | { kind: "human_owned"; conversationId: string; ownershipVersion: number };

/**
 * A photo the customer sent on the channel. `key` names it for the connector (for WhatsApp, the
 * message id) and comes back on its receipt.
 *
 * It is the photo's `bytes` as the channel delivered them: the host reads the type from the bytes,
 * re-encodes the photo and reads it with the agent's chat model, and a connector never judges
 * whether the bytes are an image. Or it is the `receipt` an earlier attempt at the same message got
 * for the same photo, so a retry neither downloads, reads nor pays for it again; the host uses the
 * stored photo while it is unclaimed, and refuses with `visitor_images_stale` when it is not.
 */
export type ConnectorInboundImage =
  | { key: string; bytes: Uint8Array; receipt?: undefined }
  | { key: string; receipt: string; bytes?: undefined };

/** A photo the host stored for a turn, and the receipt that names it for a retry. The receipt is opaque. */
export interface ConnectorStoredImage {
  key: string;
  receipt: string;
}

/** What one turn may carry in photos. */
export interface ConnectorImageAllowance {
  /** The most photos `answer` takes in one turn. */
  maxImages: number;
}

/**
 * The reply blocks a connector's channel draws, as it declares them on a turn: each block kind,
 * with the layouts it draws. `buttonLabels` says the channel has no copy of its own for buttons,
 * so the reply writes their labels (`ReplyBlock.buttonLabels`). Declaring it offers cards only
 * where the agent shows them; a reply carries no blocks otherwise.
 */
export interface ConnectorReplyBlocksCapability {
  item_list?: { layouts: readonly ReplyBlockLayout[]; buttonLabels?: boolean };
}

/**
 * The Markdown a connector's channel draws in a reply's text, as it declares it on a turn.
 * `tables: false` says the channel shows a table's pipes as text, so a reply gives the rows a table
 * would hold as lines instead. A channel that declares nothing gets tables.
 */
export interface ConnectorReplyMarkdownCapability {
  tables: boolean;
}

/** A card the customer picked, by the ids of the reply that showed it (`ConnectorReplyBlocks`). */
export interface ConnectorItemSelection {
  messageId: string;
  blockId: string;
  itemKey: string;
}

/**
 * Who the customer is, as the channel's provider attests it: the key the host keeps person-level
 * values under for this channel, read only on this channel. The host binds each connector to the
 * kind of key it may attest, and ignores a key from a connector it binds none to. The host never
 * logs it.
 */
export interface ConnectorPersonKey {
  id: string;
}

/** The blocks a reply carries, and the id of the message that stored them, which a pick names. */
export interface ConnectorReplyBlocks {
  messageId: string;
  blocks: readonly ReplyBlock[];
}

export interface ConnectorChatPort {
  /**
   * Whether a turn on this conversation (a new one when `conversationId` is omitted) reads photos
   * now, and how many: the agent that answers it has photos on and its chat model reads them.
   * Null when it reads none. A connector asks before it downloads a photo, and treats photos as
   * messages it does not support when the answer is null.
   */
  // Message-queue impact: synchronous host port only; no AMQP or worker payload changes.
  imageAllowance(input: {
    workspaceId: string;
    agentId?: string;
    conversationId?: string;
  }): Promise<ConnectorImageAllowance | null>;
  /**
   * Records the customer's message, and the human ownership asked for, in one unit of work. Runs
   * no turn and reserves no usage.
   */
  // Message-queue impact: synchronous host port only; no AMQP or worker payload changes.
  ingest(input: ConnectorIngestInput): Promise<ConnectorIngestResult>;
  /**
   * Runs a turn on a recorded customer message and returns its reply unpublished, with the
   * facts a publication decision needs. Writes no reply, applies no hand-off, runs no
   * skill effect and starts no routine; reserves usage as a conversation reply.
   */
  // Message-queue impact: synchronous host port only; no AMQP or worker payload changes.
  respond(input: ConnectorRespondInput): Promise<ConnectorTurnResult>;
  answer(input: {
    workspaceId: string;
    agentId?: string;
    conversationId?: string;
    query: string;
    sourceChannel?: string | null;
    // Message-queue impact: synchronous connector chat port only; no AMQP or worker payload changes.
    channelContext?: ConversationChannelContext | null;
    /**
     * The person the message is from, when the channel's provider attests it. The turn reads the
     * values kept for that person, and a routine saves its person values to them. Without it, or
     * with one the host cannot read, the turn runs with no person key on this channel.
     */
    // Message-queue impact: synchronous connector chat port only; no AMQP or worker payload changes.
    personKey?: ConnectorPersonKey;
    /**
     * The photos the customer sent with this message, at most `imageAllowance().maxImages`.
     * `query` is what they typed with them and may be empty. The host stores and reads each photo,
     * runs the turn on the text and the readings, and keeps the photos with the conversation. A
     * photo it cannot use is left out. When none is usable and `query` is empty, the turn is
     * refused with an error whose `code` is `visitor_images_unusable`, and when the agent stops
     * taking photos between `imageAllowance` and the turn, with `visitor_images_unavailable`
     * (409); a connector treats those messages as ones it does not support. A receipt the host
     * cannot use is refused with `visitor_images_stale` (409); the connector sends the photos'
     * bytes instead. Every other refusal (`usage_limit_exceeded`, and `visitor_image_busy` (503)
     * when the host is decoding other photos) is the error a text turn would raise, so a connector
     * retries it as it retries a text turn.
     */
    images?: readonly ConnectorInboundImage[];
    /**
     * Called with the photos the host has just stored, before the turn runs and even when the turn
     * then fails: the connector keeps the receipts with the message and sends them back on a retry.
     * Photos stored before another photo's upload failed are reported too.
     */
    onImagesStored?: (stored: readonly ConnectorStoredImage[]) => Promise<void>;
    /**
     * Called with the conversation's id as soon as the host has stored the customer's message in it,
     * before the turn runs and even when the turn then fails: a connector records what it keeps
     * about the conversation here, so readers find it from the first turn on. A rejection fails the
     * turn.
     */
    // Message-queue impact: synchronous connector chat port only; no AMQP or worker payload changes.
    onMessageStored?: (stored: { conversationId: string; messageId: string }) => Promise<void>;
    /**
     * The message `onMessageStored` reported for an earlier attempt of this same turn, which then
     * failed, in `conversationId`. The turn answers that message instead of storing the text again,
     * so a retry leaves one message. Only a text turn can resume: a turn with `images` or a `selection` is refused with a 400.
     */
    // Message-queue impact: synchronous connector chat port only; no AMQP or worker payload changes.
    resumeMessageId?: string;
    /** The reply blocks the channel draws; without it, a reply carries none. */
    // Message-queue impact: synchronous connector chat port only; no AMQP or worker payload changes.
    replyBlocks?: ConnectorReplyBlocksCapability;
    /** The Markdown the channel draws in a reply's text; without it, every Markdown the host writes. */
    // Message-queue impact: synchronous connector chat port only; no AMQP or worker payload changes.
    replyMarkdown?: ConnectorReplyMarkdownCapability;
    /**
     * A card the customer picked from an earlier reply in `conversationId`, sent alone, with no
     * images. The host reads the item from the block stored on that reply, never from the
     * connector, exactly as the web chat's pick, and runs the turn on it; `query` is the card's
     * title. A pick that names no card the conversation can pick (a reply from another
     * conversation, another card of a reply already picked from) is refused, as the web chat
     * refuses it, with an error whose `code` is `connector_pick_refused` (409): nothing is stored
     * and no turn runs, and a connector treats the tap as a message it does not support.
     */
    selection?: ConnectorItemSelection;
  }): Promise<{
    conversationId: string;
    answer: string;
    /** The reply's blocks, when the channel declared `replyBlocks` and the reply carries any. */
    replyBlocks?: ConnectorReplyBlocks;
    /**
     * The turn's typed result. `no_context` is an in-remit content gap a connector may
     * escalate; `out_of_scope` is a correct decline for a request outside the agent's
     * configured remit; `unavailable` means the system could not obtain a usable
     * model-authored answer, rather than lacking relevant content.
     */
    outcome: ConnectorChatOutcome;
  }>;
  /**
   * Waits, up to `withinMs`, until every picture the blocks of reply `messageId` show is stored and
   * served at its address, copying at once the ones that are still waiting (a skill's pictures are
   * copied after the reply is written). True when they all are. A connector whose provider fetches
   * a card's picture by its address when the cards are sent asks before it sends them.
   */
  // Message-queue impact: synchronous host port only; no AMQP or worker payload changes.
  awaitReplyPictures(input: { workspaceId: string; messageId: string; withinMs: number }): Promise<boolean>;
}

export interface ConnectorStatePort {
  getConfig(workspaceId: string): Promise<{
    enabled: boolean;
    config: Record<string, string>;
  } | null>;
  setErrorStatus(workspaceId: string, errorStatus: string | null): Promise<void>;
}

export interface ConnectorHttpHost {
  mount(path: string, router: Router): void;
}

/** Connection-bound HTTP access for tenant-configured public endpoints. */
export interface ConnectorPublicHttpPort {
  assertPublicUrl(url: string): Promise<void>;
  fetch(input: string | URL, init?: RequestInit): Promise<Response>;
}

/**
 * Source descriptor a connector hands to the ingestion port so that documents
 * and the "Sources" view are tagged with the upstream channel they belong to.
 *
 * `externalId` is the connector-scoped identity of the channel (e.g.
 * `"wordpress:https://example.com"`); it scopes the upsert key alongside the
 * workspace, so the connector owns the namespace. Start it with
 * `<connectorId>:`: `ConnectorSourcesPort` lists a connector's sources by that
 * prefix.
 */
export interface ConnectorSourceDescriptor {
  externalId: string;
  name: string;
  /**
   * Merged over the stored config at the top level on every ingest, delete, and
   * `ensureSource`: keys you supply win; keys you omit, including settings an
   * operator set on the source, are kept. A nested value you supply replaces
   * the stored one as a whole.
   */
  config?: Record<string, unknown>;
  /** Merged over the stored metadata the same way as `config`. */
  metadata?: Record<string, unknown>;
}

/**
 * A source the host already holds, named by its id. Writing through a
 * reference never creates a source: a reference to one that has since been
 * deleted writes nothing.
 */
export interface ConnectorSourceReference {
  id: string;
}

/** A source the host already holds for a connector channel, with the host's id for it. */
export interface ConnectorRegisteredSource {
  id: string;
  source: ConnectorSourceDescriptor;
}

/** The document sources a connector has registered, as the host binds them to that connector. */
export interface ConnectorSourcesPort {
  /**
   * The workspace's sources whose `externalId` starts with this connector's
   * `<connectorId>:` prefix, oldest first. Read-only: a connector uses it to
   * check an upstream channel against the ones already registered before it
   * writes on that channel's behalf.
   */
  // Message-queue impact: synchronous host read only; no AMQP or worker payload changes.
  listSources(workspaceId: string): Promise<ConnectorRegisteredSource[]>;
}

/**
 * How the connector's `content` payload should be interpreted by the ingestion
 * pipeline.
 *
 * - `text` (default): treat the payload as already-clean text/markdown.
 * - `html`: run the payload through the application's HTML-to-text normalizer
 *   before sanitisation. Connectors that ingest HTML (e.g. WordPress post
 *   bodies, which include block-builder wrappers and inline styles) opt into
 *   this so they don't have to ship their own extractor.
 */
export type ConnectorIngestContentFormat = "text" | "html";

/**
 * A value a connector publishes for retrieval to filter and boost on — a
 * product's price, a catalogue item's stock status. Scalars only: metadata
 * rules compare a single value per key, so an array never matches.
 */
export type ConnectorIndexedFieldValue = string | number | boolean;

/** A picture of an ingested item, by its absolute http(s) address. */
export interface ConnectorIngestImage {
  url: string;
  /** What the picture shows, as the source describes it; empty when it does not. */
  alt?: string;
}

/**
 * Document ingestion port exposed to connectors. Encapsulates the full ingest
 * pipeline (sanitization, externalDocumentId upsert, queueing, audit, analytics,
 * usage limits) so connector plugins never touch the documents schema directly.
 */
export interface ConnectorIngestionPort {
  ingest(input: {
    workspaceId: string;
    title: string;
    content: string;
    contentFormat?: ConnectorIngestContentFormat;
    externalDocumentId: string;
    metadata?: Record<string, unknown>;
    /**
     * Facts the upstream system wants retrieval to act on. They are merged into
     * the document's metadata under their bare key, so an operator's metadata
     * rule reads `price` rather than a connector-specific path, and the
     * connector's own metadata wins a name collision.
     *
     * The distinction from `metadata` is re-indexing: `metadata` carries
     * provenance the upstream rewrites on every save (a modification stamp,
     * a status), so folding it into the change check would re-embed a document
     * that nobody edited. These values are read at query time, so a change to
     * one of them must reach the chunks.
     */
    indexedFields?: Record<string, ConnectorIndexedFieldValue>;
    /**
     * A descriptor registers the source when it is missing. A reference writes
     * only into a source that still exists and rejects otherwise.
     */
    source?: ConnectorSourceDescriptor | ConnectorSourceReference;
    /**
     * Pictures of the item itself, such as a post's featured image, by
     * address. Radioso fetches each through its public-network policy and
     * keeps a re-encoded copy an agent can show with an answer about the item.
     * Absent leaves the document's images as they are; an empty list says the
     * item has none.
     */
    images?: ConnectorIngestImage[];
  }): Promise<{ documentId: string; status: string }>;

  /**
   * Delete the document keyed by
   * (workspaceId, source, externalDocumentId), if any.
   * Returns true when a document was found and deleted, false when no document
   * matched — including a reference to a source that no longer exists.
   * Idempotent — safe to call for unknown external ids.
   */
  deleteByExternalId(input: {
    workspaceId: string;
    externalDocumentId: string;
    source: ConnectorSourceDescriptor | ConnectorSourceReference;
  }): Promise<boolean>;

  /**
   * Upsert the document source row for a connector channel without ingesting
   * any documents. Used by connector lifecycle hooks (e.g. onEnable) so the
   * Sources view reflects the wired channel before the first document arrives.
   * On an existing source the descriptor's `config` and `metadata` merge over
   * the stored ones, so a re-run keeps settings an operator set on the source.
   */
  ensureSource(input: {
    workspaceId: string;
    source: ConnectorSourceDescriptor;
  }): Promise<{ id: string }>;
}

export interface ConnectorContext {
  db: ConnectorDatabasePort;
  logger: ConnectorLogger;
  chat: ConnectorChatPort;
  state: ConnectorStatePort;
  http: ConnectorHttpHost;
  publicHttp: ConnectorPublicHttpPort;
  ingestion: ConnectorIngestionPort;
  /** Bound to this connector's own `<connectorId>:` sources. */
  sources: ConnectorSourcesPort;
}

/**
 * Lifecycle contract that every connector plugin must implement.
 */
export interface ConnectorPlugin {
  /** Unique identifier (for example, "sms"). Used as DB key and URL segment. */
  readonly id: string;

  /** Human-readable name shown in the Settings UI. */
  readonly name: string;

  /** Short description shown on the connector card. */
  readonly description: string;

  /** Declarative config schema rendered generically by the frontend. */
  configSchema(): ConfigFieldDefinition[];

  /**
   * Run connector-specific database migrations.
   * Called after core migrations, before initialize().
   */
  migrate(db: ConnectorDatabasePort): Promise<void>;

  /**
   * Start the connector: mount webhook routes, start background jobs, etc.
   * Only called for connectors that have at least one enabled workspace config.
   */
  initialize(context: ConnectorContext): Promise<void>;

  /**
   * Graceful shutdown: cancel timers, close connections, etc.
   */
  shutdown(): Promise<void>;

  /**
   * Returns the webhook URL template for this connector.
   * The host portion is filled in by the registry/UI.
   * Example: "/api/connectors/sms/:workspaceId/webhook"
   */
  getWebhookPath(): string;

  /**
   * Optional: declare which config field must be globally unique across workspaces.
   * Used by ConnectorRegistry to enforce FR-012 (e.g. one phone_number_id per workspace).
   * The check compares the field's current value only, not channels a connector still
   * accepts through sources a workspace registered earlier.
   * Return null if no uniqueness constraint applies.
   */
  uniqueChannelField(): string | null;

  /**
   * Optional policy for connectors whose generated credentials authenticate a
   * unique upstream channel. When true, changing the unique channel field
   * rotates every generated_secret, so the copy a previous channel holds stops
   * authenticating its events. A connector that keeps accepting an earlier
   * channel (WordPress accepts every site the workspace still holds a source
   * for) needs the new secret on that channel as well.
   */
  rotateGeneratedSecretsOnUniqueChannelChange?(): boolean;

  /**
   * Validate connector-specific config beyond basic schema field requirements.
   * Return an array of validation issues (empty = valid).
   */
  validateConfig(config: Record<string, string>): ConnectorValidationIssue[];

  /**
   * Best-effort hook called after a workspace successfully enables this
   * connector. Use it for one-off side effects like registering a source row
   * so the channel shows up in the Sources view immediately.
   *
   * Throwing here does not roll back the enable; the registry logs and moves on.
   */
  onEnable?(input: { workspaceId: string }): Promise<void>;

  /**
   * Optional manual sync entry point for admin UI actions. Connector plugins
   * decide what "sync now" means for their upstream, but it should be safe to
   * call repeatedly. Implementations should accept work quickly and report an
   * already-running sync instead of starting overlapping work.
   */
  syncNow?(input: { workspaceId: string }): Promise<{ accepted: boolean; alreadyRunning?: boolean }>;
}

export interface ConnectorValidationIssue {
  key: string;
  message: string;
}

/**
 * Summary returned when listing available connectors.
 */
export interface ConnectorSummary {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  errorStatus: string | null;
  supportsManualSync: boolean;
  webhookPath: string;
}

export interface ConnectorSyncState {
  backfillCompletedAt: string | null;
  syncRequestedAt: string | null;
  syncStartedAt: string | null;
  lastRunAt: string | null;
  lastModifiedAt: string | null;
  lastIngestedCount: number | null;
  /** Operator-safe reason for the latest failed sync; cleared after success. */
  lastError: string | null;
}

/**
 * Detail returned when viewing a single connector's configuration.
 */
export interface ConnectorDetail extends ConnectorSummary {
  configSchema: ConfigFieldDefinition[];
  config: Record<string, string> | null;
  syncState: ConnectorSyncState;
}
