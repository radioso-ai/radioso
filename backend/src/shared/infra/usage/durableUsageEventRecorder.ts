import { randomUUID } from "node:crypto";

import type {
  EmbeddingUsageEvent,
  ModelUsageEvent,
  UsageEventRecorder,
} from "../../domain/usageEventRecorder.js";
import { classifyDatabaseConnectionFailure } from "../databaseConnectionFailure.js";
import { pgErrorMeta } from "../kysely/sqlHelpers.js";
import type { Db } from "../kysely/types.js";
import type { AppLogger } from "../../observability/logger.js";

const toIsoDate = (date: Date): string =>
  `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;

const resolveAccountId = async (
  db: Db,
  input: { accountId?: string | null; workspaceId: string },
): Promise<string | null> => {
  if (input.accountId) {
    return input.accountId;
  }
  const workspace = await db
    .selectFrom("workspaces")
    .select("account_id")
    .where("id", "=", input.workspaceId)
    .executeTakeFirst();
  return workspace?.account_id ?? null;
};

/** Resolves the account like `resolveAccountId`, warning before it rethrows since callers swallow. */
const resolveAccountIdOrWarn = async (
  db: Db,
  logger: Pick<AppLogger, "warn"> | undefined,
  event: { accountId?: string | null; workspaceId: string; surface?: string; operation?: string },
): Promise<string | null> => {
  try {
    return await resolveAccountId(db, event);
  } catch (error) {
    warnUnrecorded(logger, error, event);
    throw error;
  }
};

const CONVERSATION_LINK_CONSTRAINT = "usage_events_conversation_id_fkey";
const MESSAGE_LINK_CONSTRAINT = "usage_events_message_id_fkey";
const COPILOT_CONVERSATION_LINK_CONSTRAINT = "usage_events_copilot_conversation_id_fkey";
const COPILOT_MESSAGE_LINK_CONSTRAINT = "usage_events_copilot_message_id_fkey";
const DOCUMENT_LINK_CONSTRAINT = "usage_events_document_id_fkey";

/** A link's own foreign key rejected it. */
const violatesLinkConstraint = (error: unknown, constraint: string): boolean =>
  typeof error === "object"
  && error !== null
  && (error as { code?: unknown }).code === "23503"
  && (error as { constraint?: unknown }).constraint === constraint;

/**
 * Callers record usage best-effort and swallow a rejection, so an event the ledger refuses would
 * otherwise vanish without a trace. Names the failure class and where it came from; never the event
 * itself, its ids, or any content.
 */
const warnUnrecorded = (
  logger: Pick<AppLogger, "warn"> | undefined,
  error: unknown,
  event: { workspaceId: string; surface?: string; operation?: string },
): void => {
  const { code, constraint } = pgErrorMeta(error);
  const failure = classifyDatabaseConnectionFailure(error);
  // `error.name` and a bounded connection reason, never the error itself: a pg `detail` carries key values.
  const connection = failure ? (failure.kind === "unavailable" ? failure.reason : failure.kind) : undefined;
  logger?.warn(
    { code, constraint, errorName: error instanceof Error ? error.name : undefined, connection, workspaceId: event.workspaceId, surface: event.surface, operation: event.operation },
    "Usage event could not be recorded",
  );
};

interface UsageEventLinks {
  readonly conversationId: string | null;
  readonly messageId: string | null;
  readonly copilotConversationId: string | null;
  readonly copilotMessageId: string | null;
  readonly documentId: string | null;
  readonly documentRevision: number | null;
}

/** One per constraint this ledger's optional links can hit, plus one final attempt with every
 * matching link cleared -- never more retries than there are constraints to clear. */
const MAX_LINK_FALLBACK_ATTEMPTS = 6;

/**
 * Inserts with the event's optional links, dropping whichever one a foreign key rejects and
 * retrying, bounded so a persistently failing insert cannot loop forever. Two different races
 * produce the same shape of failure: a voice turn's user message is deleted when a newer
 * utterance replaces it while a call it already made may still be recording (the message link),
 * and a Ray conversation or its per-turn message can be deleted mid-turn by another tab, a direct
 * API call, or Ray's own retention sweep racing the call that is still recording against it (the
 * copilot links). A conversation that is gone takes its message with it, so clearing the
 * conversation link also clears the message link rather than leaving an orphaned reference to a
 * row that, if it still exists, no longer means anything without the conversation around it.
 * A document can be deleted while a call made for it -- embedding or metadata extraction -- is
 * still recording (the document link, cleared with the revision it qualifies).
 * A Test Chat side is the third: its conversation and messages live in the test-execution store,
 * so every call it makes names a conversation and message that `conversations` and `messages` never
 * held, and the conversation link is dropped (with the message's) the same way.
 * Either way: the spend is the record, the link is context.
 */
const withLinkFallback = async <T>(
  links: UsageEventLinks,
  insert: (links: UsageEventLinks) => Promise<T>,
  logger: Pick<AppLogger, "warn"> | undefined,
  event: { workspaceId: string; surface?: string; operation?: string },
  attempt = 1,
): Promise<T> => {
  try {
    return await insert(links);
  } catch (error) {
    if (attempt >= MAX_LINK_FALLBACK_ATTEMPTS) {
      warnUnrecorded(logger, error, event);
      throw error;
    }
    if (links.conversationId && violatesLinkConstraint(error, CONVERSATION_LINK_CONSTRAINT)) {
      logger?.warn({ constraint: CONVERSATION_LINK_CONSTRAINT, workspaceId: event.workspaceId, surface: event.surface, operation: event.operation }, "Usage event link dropped after its foreign key rejected it");
      return withLinkFallback({ ...links, conversationId: null, messageId: null }, insert, logger, event, attempt + 1);
    }
    if (links.messageId && violatesLinkConstraint(error, MESSAGE_LINK_CONSTRAINT)) {
      logger?.warn({ constraint: MESSAGE_LINK_CONSTRAINT, workspaceId: event.workspaceId, surface: event.surface, operation: event.operation }, "Usage event link dropped after its foreign key rejected it");
      return withLinkFallback({ ...links, messageId: null }, insert, logger, event, attempt + 1);
    }
    if (links.copilotConversationId && violatesLinkConstraint(error, COPILOT_CONVERSATION_LINK_CONSTRAINT)) {
      logger?.warn({ constraint: COPILOT_CONVERSATION_LINK_CONSTRAINT, workspaceId: event.workspaceId, surface: event.surface, operation: event.operation }, "Usage event link dropped after its foreign key rejected it");
      return withLinkFallback({ ...links, copilotConversationId: null, copilotMessageId: null }, insert, logger, event, attempt + 1);
    }
    if (links.copilotMessageId && violatesLinkConstraint(error, COPILOT_MESSAGE_LINK_CONSTRAINT)) {
      logger?.warn({ constraint: COPILOT_MESSAGE_LINK_CONSTRAINT, workspaceId: event.workspaceId, surface: event.surface, operation: event.operation }, "Usage event link dropped after its foreign key rejected it");
      return withLinkFallback({ ...links, copilotMessageId: null }, insert, logger, event, attempt + 1);
    }
    if (links.documentId && violatesLinkConstraint(error, DOCUMENT_LINK_CONSTRAINT)) {
      logger?.warn({ constraint: DOCUMENT_LINK_CONSTRAINT, workspaceId: event.workspaceId, surface: event.surface, operation: event.operation }, "Usage event link dropped after its foreign key rejected it");
      return withLinkFallback({ ...links, documentId: null, documentRevision: null }, insert, logger, event, attempt + 1);
    }
    warnUnrecorded(logger, error, event);
    throw error;
  }
};

/**
 * OSS durable usage-event recorder. Writes immutable events to `usage_events`
 * (plus `embedding_usage_items`) and best-effort maintains the derived
 * `usage_daily_rollups` cache after the authoritative event transaction commits.
 * Idempotent on `idempotency_key`: a repeated attempt inserts nothing and skips
 * the rollup, so replays never inflate totals.
 *
 * Ledger insertion is authoritative. The daily rollup is a rebuildable cache
 * derived from these events (see migration `067_usage_ledger_oss.sql`); a future
 * delivery phase owns the rebuild/recovery job and richer summary read-models.
 */
export class DurableUsageEventRecorder implements UsageEventRecorder {
  constructor(
    private readonly db: Db,
    private readonly logger?: Pick<AppLogger, "warn">,
  ) {}

  async recordEmbedding(event: EmbeddingUsageEvent): Promise<void> {
    const accountId = await resolveAccountIdOrWarn(this.db, this.logger, event);
    const occurredAt = event.occurredAt ?? new Date();
    const totalTokens = (event.inputTokens ?? 0) + (event.outputTokens ?? 0);
    const eventId = randomUUID();

    const inserted = await withLinkFallback(
      {
        conversationId: event.conversationId ?? null,
        messageId: event.messageId ?? null,
        copilotConversationId: event.copilotConversationId ?? null,
        copilotMessageId: event.copilotMessageId ?? null,
        documentId: event.documentId ?? null,
        documentRevision: event.documentRevision ?? null,
      },
      (links) => this.db.transaction().execute(async (trx) => {
      const insertedRow = await trx
        .insertInto("usage_events")
        .values({
          id: eventId,
          idempotency_key: event.idempotencyKey,
          account_id: accountId,
          workspace_id: event.workspaceId,
          agent_id: event.agentId ?? null,
          source_id: event.sourceId ?? null,
          document_id: links.documentId,
          document_revision: links.documentRevision,
          conversation_id: links.conversationId,
          message_id: links.messageId,
          copilot_conversation_id: links.copilotConversationId,
          copilot_message_id: links.copilotMessageId,
          job_id: event.jobId ?? null,
          surface: event.surface ?? "embedding",
          operation: event.operation ?? "embedding",
          provider: event.provider,
          model: event.model,
          input_tokens: event.inputTokens ?? 0,
          output_tokens: event.outputTokens ?? 0,
          total_tokens: totalTokens,
          input_bytes: event.inputBytes,
          output_bytes: 0,
          vector_count: event.vectorCount,
          event_kind: "embedding",
          status: event.status,
          usage_quality: event.usageQuality,
          provider_request_id: event.providerRequestId ?? null,
          error_code: event.errorCode ?? null,
          occurred_at: occurredAt,
        })
        .onConflict((oc) => oc.column("idempotency_key").doNothing())
        .returning("id")
        .executeTakeFirst();

      if (!insertedRow) {
        return false;
      }
      const insertedId = insertedRow.id;

      if (event.chunks && event.chunks.length > 0) {
        if (!event.documentId || event.documentRevision === null || event.documentRevision === undefined) {
          this.logger?.warn(
            { workspaceId: event.workspaceId, idempotencyKey: event.idempotencyKey },
            "Embedding usage event included chunk items without document lineage",
          );
          return true;
        }
        await this.insertEmbeddingItems(trx, {
          usageEventId: insertedId,
          documentId: event.documentId,
          documentRevision: event.documentRevision,
          chunks: event.chunks,
        });
      }

      return true;
    }),
      this.logger,
      event,
    );

    if (inserted && accountId && event.status === "succeeded") {
      await this.upsertDailyRollupBestEffort(accountId, occurredAt, {
        operation: event.operation ?? "embedding",
        provider: event.provider,
        model: event.model,
        inputTokens: event.inputTokens ?? 0,
        outputTokens: event.outputTokens ?? 0,
        totalTokens,
        inputBytes: event.inputBytes,
        outputBytes: 0,
        vectorCount: event.vectorCount,
      });
    }
  }

  private async insertEmbeddingItems(
    db: Db,
    input: {
      usageEventId: string;
      documentId: string;
      documentRevision: number;
      chunks: NonNullable<EmbeddingUsageEvent["chunks"]>;
    },
  ): Promise<void> {
    await db
      .insertInto("embedding_usage_items")
      .values(
        input.chunks.map((chunk) => ({
          usage_event_id: input.usageEventId,
          document_id: input.documentId,
          document_revision: input.documentRevision,
          chunk_id: chunk.chunkId ?? null,
          chunk_index: chunk.chunkIndex,
          content_bytes: chunk.contentBytes,
          estimated_tokens: chunk.estimatedTokens ?? null,
        })),
      )
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  async recordModelCall(event: ModelUsageEvent): Promise<void> {
    const accountId = await resolveAccountIdOrWarn(this.db, this.logger, event);
    const occurredAt = event.occurredAt ?? new Date();
    const totalTokens = event.totalTokens ?? ((event.inputTokens ?? 0) + (event.outputTokens ?? 0));
    const eventId = randomUUID();

    const inserted = await withLinkFallback(
      {
        conversationId: event.conversationId ?? null,
        messageId: event.messageId ?? null,
        copilotConversationId: event.copilotConversationId ?? null,
        copilotMessageId: event.copilotMessageId ?? null,
        documentId: event.documentId ?? null,
        documentRevision: event.documentRevision ?? null,
      },
      (links) => this.db.transaction().execute(async (trx) => {
      const insertedRow = await trx
        .insertInto("usage_events")
        .values({
          id: eventId,
          idempotency_key: event.idempotencyKey,
          account_id: accountId,
          workspace_id: event.workspaceId,
          agent_id: event.agentId ?? null,
          document_id: links.documentId,
          document_revision: links.documentRevision,
          conversation_id: links.conversationId,
          message_id: links.messageId,
          copilot_conversation_id: links.copilotConversationId,
          copilot_message_id: links.copilotMessageId,
          surface: event.surface,
          operation: event.operation,
          provider: event.provider,
          model: event.model,
          input_tokens: event.inputTokens ?? 0,
          output_tokens: event.outputTokens ?? 0,
          reasoning_tokens: event.reasoningTokens ?? null,
          cached_input_tokens: event.cachedInputTokens ?? null,
          total_tokens: totalTokens,
          input_bytes: event.inputBytes ?? 0,
          output_bytes: event.outputBytes ?? 0,
          vector_count: 0,
          event_kind: "model",
          status: event.status,
          usage_quality: event.usageQuality,
          provider_request_id: event.providerRequestId ?? null,
          error_code: event.errorCode ?? null,
          occurred_at: occurredAt,
        })
        .onConflict((oc) => oc.column("idempotency_key").doNothing())
        .returning("id")
        .executeTakeFirst();

      return Boolean(insertedRow);
    }),
      this.logger,
      event,
    );

    if (inserted && accountId && event.status === "succeeded") {
      await this.upsertDailyRollupBestEffort(accountId, occurredAt, {
        operation: event.operation,
        provider: event.provider,
        model: event.model,
        inputTokens: event.inputTokens ?? 0,
        outputTokens: event.outputTokens ?? 0,
        totalTokens,
        inputBytes: event.inputBytes ?? 0,
        outputBytes: event.outputBytes ?? 0,
        vectorCount: 0,
      });
    }
  }

  private async upsertDailyRollupBestEffort(
    accountId: string,
    occurredAt: Date,
    deltas: {
      operation: string;
      provider: string;
      model: string;
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      inputBytes: number;
      outputBytes: number;
      vectorCount: number;
    },
  ): Promise<void> {
    try {
      await this.upsertDailyRollup(accountId, occurredAt, deltas);
    } catch (error) {
      this.logger?.warn(
        {
          accountId,
          usageDate: toIsoDate(occurredAt),
          operation: deltas.operation,
          provider: deltas.provider,
          model: deltas.model,
          err: error,
        },
        "Failed to update usage daily rollup after recording usage event",
      );
    }
  }

  private async upsertDailyRollup(
    accountId: string,
    occurredAt: Date,
    deltas: {
      operation: string;
      provider: string;
      model: string;
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      inputBytes: number;
      outputBytes: number;
      vectorCount: number;
    },
  ): Promise<void> {
    await this.db
      .insertInto("usage_daily_rollups")
      .values({
        account_id: accountId,
        usage_date: toIsoDate(occurredAt),
        operation: deltas.operation,
        provider: deltas.provider,
        model: deltas.model,
        input_tokens: deltas.inputTokens,
        output_tokens: deltas.outputTokens,
        total_tokens: deltas.totalTokens,
        input_bytes: deltas.inputBytes,
        output_bytes: deltas.outputBytes,
        vector_count: deltas.vectorCount,
      })
      .onConflict((oc) =>
        oc
          .columns(["account_id", "usage_date", "operation", "provider", "model"])
          .doUpdateSet((eb) => ({
            input_tokens: eb("usage_daily_rollups.input_tokens", "+", eb.ref("excluded.input_tokens")),
            output_tokens: eb("usage_daily_rollups.output_tokens", "+", eb.ref("excluded.output_tokens")),
            total_tokens: eb("usage_daily_rollups.total_tokens", "+", eb.ref("excluded.total_tokens")),
            input_bytes: eb("usage_daily_rollups.input_bytes", "+", eb.ref("excluded.input_bytes")),
            output_bytes: eb("usage_daily_rollups.output_bytes", "+", eb.ref("excluded.output_bytes")),
            vector_count: eb("usage_daily_rollups.vector_count", "+", eb.ref("excluded.vector_count")),
          })),
      )
      .execute();
  }
}
