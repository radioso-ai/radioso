import { randomUUID } from "node:crypto";

import { sql, type Selectable } from "kysely";

import {
  firstAnswerEndReasons,
  notesIngestEndReasons,
  type BriefObserved,
  type BriefRecord,
  type BriefSlotRecord,
  type BriefSourceKind,
  type BriefSourceRecord,
  type BriefStore,
  type BriefStoreTransaction,
  type CardAnswerClaim,
  type FirstAnswerEndReason,
  type FirstConversationBy,
  type FirstConversationMark,
  type NotesIngestEndReason,
  type RankedPagesEntry,
} from "../../modules/onboarding/contracts/briefs.js";
import type { BriefSigning } from "../../modules/onboarding/contracts/jobDescription.js";
import {
  InvalidSlotValueError,
  RANKED_SOURCES_MAX,
  slotSourceRefSchema,
  slotValueSchemas,
  slotValueToStore,
  type SlotOrigin,
  type SlotStatus,
} from "../../modules/onboarding/contracts/slots.js";
import type { OnboardingBriefs, OnboardingBriefSlots, OnboardingBriefSources } from "../../shared/infra/kysely/schema.js";
import { currentTimestamp, toJsonb } from "../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../shared/infra/kysely/types.js";

const stringList = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;

/** The reconcile snapshot as stored; anything it does not recognise is dropped, never trusted. */
const toFirstAnswerEnded = (value: unknown): BriefObserved["firstAnswerEnded"] => {
  if (typeof value !== "object" || value === null) return undefined;
  const { questionDigest, reason, sources } = value as Record<string, unknown>;
  const known = firstAnswerEndReasons.find((candidate) => candidate === reason);
  return typeof questionDigest === "string" && known && typeof sources === "number" ? { questionDigest, reason: known, sources } : undefined;
};

const toNotesIngestEnded = (value: unknown): BriefObserved["notesIngestEnded"] => {
  if (typeof value !== "object" || value === null) return undefined;
  const known = notesIngestEndReasons.find((candidate) => candidate === (value as Record<string, unknown>).reason);
  return known ? { reason: known } : undefined;
};

const toCardAnswers = (value: unknown): Record<string, string> | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
};

const toObserved = (value: unknown): BriefObserved => {
  if (typeof value !== "object" || value === null) return {};
  const raw = value as Record<string, unknown>;
  const outcomes = typeof raw.outcomes === "object" && raw.outcomes !== null ? raw.outcomes as BriefObserved["outcomes"] : undefined;
  const firstReadDocumentIds = stringList(raw.firstReadDocumentIds);
  const crawlRefusedSourceIds = stringList(raw.crawlRefusedSourceIds);
  const crawlStartFailedSourceIds = stringList(raw.crawlStartFailedSourceIds);
  const firstAnswerEnded = toFirstAnswerEnded(raw.firstAnswerEnded);
  const notesIngestEnded = toNotesIngestEnded(raw.notesIngestEnded);
  const cardAnswers = toCardAnswers(raw.cardAnswers);
  const probeTurns = stringList(raw.probeTurns);
  return {
    ...(outcomes ? { outcomes } : {}),
    ...(firstReadDocumentIds ? { firstReadDocumentIds } : {}),
    ...(crawlRefusedSourceIds ? { crawlRefusedSourceIds } : {}),
    ...(crawlStartFailedSourceIds ? { crawlStartFailedSourceIds } : {}),
    ...(firstAnswerEnded ? { firstAnswerEnded } : {}),
    ...(notesIngestEnded ? { notesIngestEnded } : {}),
    ...(cardAnswers ? { cardAnswers } : {}),
    ...(probeTurns ? { probeTurns } : {}),
    ...(raw.jobDescriptionAwaited === true ? { jobDescriptionAwaited: true as const } : {}),
  };
};

const toBrief = (row: Selectable<OnboardingBriefs>): BriefRecord => ({
  id: row.id,
  workspaceId: row.workspace_id,
  agentId: row.agent_id,
  operatorUserId: row.operator_user_id,
  copilotConversationId: row.copilot_conversation_id,
  version: row.version,
  operatorLanguage: row.operator_language,
  agentLanguage: row.agent_language,
  signedAt: row.signed_at === null ? null : new Date(row.signed_at),
  signedProposalId: row.signed_proposal_id,
  setupCompletedAt: row.setup_completed_at === null ? null : new Date(row.setup_completed_at),
  firstConversationId: row.first_conversation_id,
  // The column's CHECK holds the two values.
  firstConversationBy: row.first_conversation_by === "operator" || row.first_conversation_by === "visitor" ? row.first_conversation_by : null,
  firstConversationAnsweredAt: row.first_conversation_answered_at === null ? null : new Date(row.first_conversation_answered_at),
  observed: toObserved(row.observed),
  createdAt: new Date(row.created_at),
  updatedAt: new Date(row.updated_at),
});

const toSource = (row: Selectable<OnboardingBriefSources>): BriefSourceRecord => ({
  id: row.id,
  briefId: row.brief_id,
  // The column's CHECK holds the kinds.
  kind: row.kind as BriefSourceKind,
  documentSourceId: row.document_source_id,
  documentId: row.document_id,
  crawlJobId: row.crawl_job_id,
  submittedAt: new Date(row.submitted_at),
  beforeFirstQuestion: row.before_first_question,
});

const toSlot = (row: Selectable<OnboardingBriefSlots>): BriefSlotRecord => {
  const sourceRef = row.source_ref === null ? null : slotSourceRefSchema.safeParse(row.source_ref);
  return {
    key: row.slot_key,
    value: row.value,
    // The columns' CHECKs hold the origins and statuses.
    origin: row.origin as SlotOrigin,
    status: row.status as SlotStatus,
    sourceRef: sourceRef?.success ? sourceRef.data : null,
    updatedAt: new Date(row.updated_at),
  };
};

/** The brief, its sources and its slots over `onboarding_briefs` and the tables under it. */
export class OnboardingBriefRepository implements BriefStore, BriefSigning {
  constructor(private readonly db: Db) {}

  async resolveAgentId({ workspaceId, agentId }: { workspaceId: string; agentId: string | null }): Promise<string | null> {
    if (agentId !== null) {
      const agent = await this.db.selectFrom("agents").select("id").where("workspace_id", "=", workspaceId).where("id", "=", agentId).executeTakeFirst();
      return agent?.id ?? null;
    }
    const workspace = await this.db.selectFrom("workspaces").select("default_agent_id").where("id", "=", workspaceId).executeTakeFirst();
    return workspace?.default_agent_id ?? null;
  }

  async findOrCreate(input: { workspaceId: string; agentId: string; operatorUserId: string; operatorLanguage: string | null }): Promise<{ brief: BriefRecord; created: boolean }> {
    const inserted = await this.db
      .insertInto("onboarding_briefs")
      .values({
        id: randomUUID(),
        workspace_id: input.workspaceId,
        agent_id: input.agentId,
        operator_user_id: input.operatorUserId,
        operator_language: input.operatorLanguage,
      })
      .onConflict((conflict) => conflict.column("agent_id").doNothing())
      .returningAll()
      .executeTakeFirst();
    if (inserted) return { brief: toBrief(inserted), created: true };
    const existing = await this.db
      .selectFrom("onboarding_briefs")
      .selectAll()
      .where("workspace_id", "=", input.workspaceId)
      .where("agent_id", "=", input.agentId)
      .executeTakeFirstOrThrow();
    return { brief: toBrief(existing), created: false };
  }

  async find({ workspaceId, briefId }: { workspaceId: string; briefId: string }): Promise<BriefRecord | null> {
    const row = await this.db.selectFrom("onboarding_briefs").selectAll().where("workspace_id", "=", workspaceId).where("id", "=", briefId).executeTakeFirst();
    return row ? toBrief(row) : null;
  }

  async findByConversation({ workspaceId, conversationId }: { workspaceId: string; conversationId: string }): Promise<BriefRecord | null> {
    const row = await this.db.selectFrom("onboarding_briefs").selectAll().where("workspace_id", "=", workspaceId).where("copilot_conversation_id", "=", conversationId).executeTakeFirst();
    return row ? toBrief(row) : null;
  }

  async listConversationIds(workspaceId: string): Promise<string[]> {
    const rows = await this.db.selectFrom("onboarding_briefs").select("copilot_conversation_id").where("workspace_id", "=", workspaceId).where("copilot_conversation_id", "is not", null).execute();
    return rows.flatMap((row) => (row.copilot_conversation_id ? [row.copilot_conversation_id] : []));
  }

  async bindConversation({ briefId, conversationId }: { briefId: string; conversationId: string }): Promise<boolean> {
    const updated = await this.db
      .updateTable("onboarding_briefs")
      .set({ copilot_conversation_id: conversationId, updated_at: currentTimestamp() })
      .where("id", "=", briefId)
      .where("copilot_conversation_id", "is", null)
      .executeTakeFirst();
    return Number(updated.numUpdatedRows) > 0;
  }

  async listSources(briefId: string): Promise<BriefSourceRecord[]> {
    const rows = await this.db.selectFrom("onboarding_brief_sources").selectAll().where("brief_id", "=", briefId).orderBy("submitted_at", "asc").orderBy("id", "asc").execute();
    return rows.map(toSource);
  }

  async listSlots(briefId: string): Promise<BriefSlotRecord[]> {
    const rows = await this.db.selectFrom("onboarding_brief_slots").selectAll().where("brief_id", "=", briefId).orderBy("slot_key", "asc").execute();
    return rows.map(toSlot);
  }

  async addSource(input: Parameters<BriefStore["addSource"]>[0]): Promise<BriefSourceRecord> {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto("onboarding_brief_sources")
        .values({
          id: randomUUID(),
          brief_id: input.briefId,
          kind: input.kind,
          document_source_id: input.documentSourceId ?? null,
          document_id: input.documentId ?? null,
          before_first_question: input.beforeFirstQuestion,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.bumpVersion(trx, input.briefId);
      return toSource(row);
    });
  }

  async countWebsiteSourcesSince({ briefId, since }: { briefId: string; since: Date }): Promise<number> {
    const row = await this.db
      .selectFrom("onboarding_brief_sources")
      .select((eb) => eb.fn.countAll<string>().as("count"))
      .where("brief_id", "=", briefId)
      .where("kind", "=", "website")
      .where("submitted_at", ">=", since)
      .executeTakeFirstOrThrow();
    return Number(row.count);
  }

  async attachCrawl(input: { briefId: string; sourceId: string; crawlJobId: string; documentSourceId: string | null }): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable("onboarding_brief_sources")
        .set((eb) => ({
          crawl_job_id: input.crawlJobId,
          document_source_id: eb.fn.coalesce("document_source_id", eb.val(input.documentSourceId)),
        }))
        .where("id", "=", input.sourceId)
        .where("brief_id", "=", input.briefId)
        .where("crawl_job_id", "is", null)
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) === 0) return false;
      await this.bumpVersion(trx, input.briefId);
      return true;
    });
  }

  async writeSlot(input: Parameters<BriefStore["writeSlot"]>[0]): Promise<boolean> {
    const value = slotValueToStore(input);
    return this.db.transaction().execute(async (trx) => {
      const values = {
        value: toJsonb(value),
        origin: input.origin,
        status: input.status,
        source_ref: input.sourceRef === null ? null : toJsonb(input.sourceRef),
        updated_at: currentTimestamp(),
      };
      const replaceOnly = input.replaceOnlyOrigins;
      const written = await trx
        .insertInto("onboarding_brief_slots")
        .values({ brief_id: input.briefId, slot_key: input.key, ...values })
        .onConflict((conflict) => {
          const target = conflict.columns(["brief_id", "slot_key"]);
          if (replaceOnly === undefined) return target.doUpdateSet(values);
          if (replaceOnly.length === 0) return target.doNothing();
          return target.doUpdateSet(values).where("onboarding_brief_slots.origin", "in", [...replaceOnly]);
        })
        .returning("slot_key")
        .executeTakeFirst();
      if (!written) return false;
      await this.bumpVersion(trx, input.briefId);
      return true;
    });
  }

  /**
   * Runs on the signing's transaction, so it opens none of its own. A slot it rewrites keeps its
   * source: signing settles a choice or declines an item, it never changes where a value came from.
   */
  async sign(input: Parameters<BriefSigning["sign"]>[0]): Promise<boolean> {
    const signed = await this.db
      .updateTable("onboarding_briefs")
      .set((eb) => ({
        signed_at: currentTimestamp(),
        signed_by_user_id: input.signedByUserId,
        signed_version: input.expectedVersion,
        signed_proposal_id: input.proposalId,
        version: eb("version", "+", 1),
        updated_at: currentTimestamp(),
      }))
      .where("id", "=", input.briefId)
      .where("version", "=", input.expectedVersion)
      .where("signed_at", "is", null)
      .executeTakeFirst();
    if (Number(signed.numUpdatedRows) === 0) return false;
    for (const write of input.slotWrites) {
      const values = { value: toJsonb(slotValueToStore(write)), origin: write.origin, status: write.status, updated_at: currentTimestamp() };
      await this.db
        .insertInto("onboarding_brief_slots")
        .values({ brief_id: input.briefId, slot_key: write.key, source_ref: null, ...values })
        .onConflict((conflict) => conflict.columns(["brief_id", "slot_key"]).doUpdateSet(values))
        .execute();
    }
    return true;
  }

  async recordRankedPages({ briefId, entry }: { briefId: string; entry: RankedPagesEntry }): Promise<void> {
    if (!slotValueSchemas.ranked_pages.shape.sources.element.safeParse(entry).success) throw new InvalidSlotValueError("ranked_pages");
    const entryJson = toJsonb(entry);
    const others = sql`COALESCE((
      SELECT jsonb_agg(entry) FROM jsonb_array_elements(COALESCE(onboarding_brief_slots.value -> 'sources', '[]'::jsonb)) AS entry
      WHERE entry ->> 'sourceId' <> ${entry.sourceId}
    ), '[]'::jsonb)`;
    await this.db.transaction().execute(async (trx) => {
      // One statement, so two sites ranked at once each keep the other's entry. A full list keeps
      // the sites it holds, so the whole list always reads back under its schema.
      await trx
        .insertInto("onboarding_brief_slots")
        .values({
          brief_id: briefId,
          slot_key: "ranked_pages",
          value: sql`jsonb_build_object('sources', jsonb_build_array(${entryJson}))`,
          origin: "generated",
          status: "settled",
          source_ref: null,
          updated_at: currentTimestamp(),
        })
        .onConflict((conflict) => conflict.columns(["brief_id", "slot_key"]).doUpdateSet({
          value: sql`CASE WHEN jsonb_array_length(${others}) >= ${RANKED_SOURCES_MAX}::int THEN onboarding_brief_slots.value
            ELSE jsonb_build_object('sources', ${others} || jsonb_build_array(${entryJson})) END`,
          updated_at: currentTimestamp(),
        }))
        .execute();
      await this.bumpVersion(trx, briefId);
    });
  }

  async setAgentLanguage({ briefId, tag }: { briefId: string; tag: string }): Promise<void> {
    await this.db
      .updateTable("onboarding_briefs")
      .set({ agent_language: tag.slice(0, 35), updated_at: currentTimestamp() })
      .where("id", "=", briefId)
      .where("agent_language", "is", null)
      .execute();
  }

  async replaceObserved({ briefId, expected, next }: { briefId: string; expected: BriefObserved; next: BriefObserved }): Promise<boolean> {
    const updated = await this.db
      .updateTable("onboarding_briefs")
      .set({ observed: toJsonb(next), updated_at: currentTimestamp() })
      .where("id", "=", briefId)
      .where(sql<boolean>`observed = ${toJsonb(expected)}`)
      .executeTakeFirst();
    return Number(updated.numUpdatedRows) > 0;
  }

  async recordCrawlRefused({ briefId, sourceId }: { briefId: string; sourceId: string }): Promise<void> {
    const refused = sql`COALESCE(observed -> 'crawlRefusedSourceIds', '[]'::jsonb)`;
    await this.db
      .updateTable("onboarding_briefs")
      .set({
        observed: sql`jsonb_set(observed, '{crawlRefusedSourceIds}', ${refused} || jsonb_build_array(${sourceId}::text))`,
        updated_at: currentTimestamp(),
      })
      .where("id", "=", briefId)
      .where(sql<boolean>`NOT (${refused} @> jsonb_build_array(${sourceId}::text))`)
      .execute();
  }

  async recordCrawlStartFailed({ briefId, sourceId }: { briefId: string; sourceId: string }, transaction?: BriefStoreTransaction): Promise<void> {
    const failed = sql`COALESCE(observed -> 'crawlStartFailedSourceIds', '[]'::jsonb)`;
    await (transaction ?? this.db)
      .updateTable("onboarding_briefs")
      .set({
        observed: sql`jsonb_set(observed, '{crawlStartFailedSourceIds}', ${failed} || jsonb_build_array(${sourceId}::text))`,
        updated_at: currentTimestamp(),
      })
      .where("id", "=", briefId)
      .where(sql<boolean>`NOT (${failed} @> jsonb_build_array(${sourceId}::text))`)
      .execute();
  }

  async clearCrawlStartFailed({ briefId, sourceId }: { briefId: string; sourceId: string }): Promise<void> {
    await this.db
      .updateTable("onboarding_briefs")
      .set({ observed: sql`jsonb_set(observed, '{crawlStartFailedSourceIds}', (observed -> 'crawlStartFailedSourceIds') - ${sourceId}::text)`, updated_at: currentTimestamp() })
      .where("id", "=", briefId)
      .where(sql<boolean>`observed -> 'crawlStartFailedSourceIds' @> jsonb_build_array(${sourceId}::text)`)
      .execute();
  }

  async markDocumentsRead({ briefId, documentIds }: { briefId: string; documentIds: readonly string[] }): Promise<void> {
    if (documentIds.length === 0) return;
    const read = sql`COALESCE(observed -> 'firstReadDocumentIds', '[]'::jsonb)`;
    const added = sql`(SELECT COALESCE(jsonb_agg(id), '[]'::jsonb) FROM unnest(${[...documentIds]}::text[]) AS id WHERE NOT (${read} ? id))`;
    await this.db
      .updateTable("onboarding_briefs")
      .set({ observed: sql`jsonb_set(observed, '{firstReadDocumentIds}', ${read} || ${added})`, updated_at: currentTimestamp() })
      .where("id", "=", briefId)
      .execute();
  }

  async recordFirstAnswerEnded(
    { briefId, questionDigest, reason }: { briefId: string; questionDigest: string; reason: FirstAnswerEndReason },
    transaction?: BriefStoreTransaction,
  ): Promise<void> {
    const sources = sql`(SELECT count(*)::int FROM onboarding_brief_sources WHERE brief_id = ${briefId})`;
    // The digest `questionDigest` in jobs.ts takes: the first 16 hex of the text's UTF-8 SHA-256.
    const currentQuestion = sql<boolean>`EXISTS (
      SELECT 1 FROM onboarding_brief_slots
      WHERE brief_id = ${briefId} AND slot_key = 'first_question' AND status = 'settled'
        AND left(encode(sha256(convert_to(value ->> 'text', 'UTF8')), 'hex'), 16) = ${questionDigest}
    )`;
    await (transaction ?? this.db)
      .updateTable("onboarding_briefs")
      .set({
        observed: sql`jsonb_set(observed, '{firstAnswerEnded}', jsonb_build_object('questionDigest', ${questionDigest}::text, 'reason', ${reason}::text, 'sources', ${sources}))`,
        updated_at: currentTimestamp(),
      })
      .where("id", "=", briefId)
      .where(currentQuestion)
      .execute();
  }

  async clearFirstAnswerEnded({ briefId }: { briefId: string }): Promise<void> {
    await this.db
      .updateTable("onboarding_briefs")
      .set({ observed: sql`observed - 'firstAnswerEnded'`, updated_at: currentTimestamp() })
      .where("id", "=", briefId)
      .where(sql<boolean>`observed ? 'firstAnswerEnded'`)
      .execute();
  }

  async recordNotesIngestEnded({ briefId, reason }: { briefId: string; reason: NotesIngestEndReason }, transaction?: BriefStoreTransaction): Promise<void> {
    await (transaction ?? this.db)
      .updateTable("onboarding_briefs")
      .set({ observed: sql`jsonb_set(observed, '{notesIngestEnded}', jsonb_build_object('reason', ${reason}::text))`, updated_at: currentTimestamp() })
      .where("id", "=", briefId)
      .execute();
  }

  async recordFirstConversation({ briefId, conversationId }: { briefId: string; conversationId: string }): Promise<boolean> {
    const updated = await this.db
      .updateTable("onboarding_briefs")
      .set({ first_conversation_id: conversationId, updated_at: currentTimestamp() })
      .where("id", "=", briefId)
      .where("first_conversation_id", "is", null)
      .where("first_conversation_by", "is", null)
      .executeTakeFirst();
    return Number(updated.numUpdatedRows) > 0;
  }

  async markFirstConversation({ briefId, conversationId, by }: { briefId: string; conversationId: string; by: FirstConversationBy }): Promise<FirstConversationMark> {
    // One statement: the answer and the end of setup land together, and two answers cannot both win.
    const marked = await this.db
      .updateTable("onboarding_briefs")
      .set({
        first_conversation_by: by,
        first_conversation_answered_at: currentTimestamp(),
        setup_completed_at: currentTimestamp(),
        updated_at: currentTimestamp(),
      })
      .where("id", "=", briefId)
      .where("first_conversation_id", "=", conversationId)
      .where("first_conversation_by", "is", null)
      .executeTakeFirst();
    if (Number(marked.numUpdatedRows) > 0) return "marked";
    const row = await this.db
      .selectFrom("onboarding_briefs")
      .select(["first_conversation_id", "first_conversation_by"])
      .where("id", "=", briefId)
      .executeTakeFirst();
    if (row?.first_conversation_id !== conversationId) return "stale";
    return row.first_conversation_by === by ? "same" : "different";
  }

  async claimCardAnswer({ briefId, cardId, answerDigest }: { briefId: string; cardId: string; answerDigest: string }): Promise<CardAnswerClaim> {
    // One statement, so two clicks on the same card cannot both claim it.
    const claimed = await this.db
      .updateTable("onboarding_briefs")
      .set({
        observed: sql`jsonb_set(observed, '{cardAnswers}', COALESCE(observed -> 'cardAnswers', '{}'::jsonb) || jsonb_build_object(${cardId}::text, ${answerDigest}::text))`,
        updated_at: currentTimestamp(),
      })
      .where("id", "=", briefId)
      .where(sql<boolean>`NOT (COALESCE(observed -> 'cardAnswers', '{}'::jsonb) ? ${cardId}::text)`)
      .executeTakeFirst();
    if (Number(claimed.numUpdatedRows) > 0) return "claimed";
    const row = await this.db
      .selectFrom("onboarding_briefs")
      .select(sql<string | null>`observed -> 'cardAnswers' ->> ${cardId}::text`.as("digest"))
      .where("id", "=", briefId)
      .executeTakeFirst();
    return row?.digest === answerDigest ? "same" : "different";
  }

  async releaseCardAnswer({ briefId, cardId, answerDigest }: { briefId: string; cardId: string; answerDigest: string }): Promise<void> {
    await this.db
      .updateTable("onboarding_briefs")
      .set({ observed: sql`observed #- ARRAY['cardAnswers', ${cardId}::text]`, updated_at: currentTimestamp() })
      .where("id", "=", briefId)
      .where(sql<boolean>`observed -> 'cardAnswers' ->> ${cardId}::text = ${answerDigest}::text`)
      .execute();
  }

  private async bumpVersion(trx: Db, briefId: string): Promise<void> {
    await trx
      .updateTable("onboarding_briefs")
      .set((eb) => ({ version: eb("version", "+", 1), updated_at: currentTimestamp() }))
      .where("id", "=", briefId)
      .execute();
  }
}
