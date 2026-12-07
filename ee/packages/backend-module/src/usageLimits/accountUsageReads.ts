import { sql } from "kysely";

import type { EeDb } from "../db/eeSchema.js";
import { nextPeriodStart } from "./period.js";

// Account-wide usage the service sums for `/me` and checks a reservation against: what the
// account's workspaces store and answered, plus the reservations still holding room.

export const sumStoredIndexedBytes = async (
  db: EeDb,
  accountId: string,
  includeReservations: boolean,
): Promise<number> => {
  const row = await db
    .selectFrom("documents as d")
    .innerJoin("workspaces as w", "w.id", "d.workspace_id")
    .select(sql<string>`coalesce(sum(d.content_size_bytes), 0)::text`.as("bytes"))
    .where("w.account_id", "=", accountId)
    .executeTakeFirst();
  const documentBytes = Number(row?.bytes ?? "0");
  if (!includeReservations) {
    return documentBytes;
  }

  const reservations = await db
    .selectFrom("ee_usage_limit_storage_reservations")
    .select(sql<string>`coalesce(sum(bytes_reserved), 0)::text`.as("bytes"))
    .where("account_id", "=", accountId)
    .where("expires_at", ">", sql<Date>`now()`)
    .executeTakeFirst();

  return documentBytes + Number(reservations?.bytes ?? "0");
};

export const readMonthlyIndexedBytes = async (db: EeDb, accountId: string, periodStart: string): Promise<number> => {
  const row = await db
    .selectFrom("ee_usage_limit_monthly_indexed_byte_counters")
    .select("used_bytes")
    .where("account_id", "=", accountId)
    .where("period_start", "=", sql<string>`${periodStart}::date`)
    .executeTakeFirst();
  return Number(row?.used_bytes ?? 0);
};

export const countPersistedAssistantAnswers = async (db: EeDb, accountId: string, periodStart: string): Promise<number> => {
  const answers = await db
    .selectFrom("messages as m")
    .innerJoin("workspaces as w", "w.id", "m.workspace_id")
    .select(sql<string>`count(*)::text`.as("count"))
    .where("w.account_id", "=", accountId)
    .where("m.role", "=", "assistant")
    .where("m.created_at", ">=", sql<Date>`${periodStart}::date`)
    .where("m.created_at", "<", sql<Date>`${nextPeriodStart(periodStart)}::timestamptz`)
    .executeTakeFirst();

  return Number(answers?.count ?? "0");
};

export const countStoredDocuments = async (
  db: EeDb,
  accountId: string,
  includeReservations: boolean,
): Promise<number> => {
  const documents = await db
    .selectFrom("documents as d")
    .innerJoin("workspaces as w", "w.id", "d.workspace_id")
    .select(sql<string>`count(*)::text`.as("count"))
    .where("w.account_id", "=", accountId)
    .executeTakeFirst();
  const documentCount = Number(documents?.count ?? "0");
  if (!includeReservations) {
    return documentCount;
  }

  const reservations = await db
    .selectFrom("ee_usage_limit_document_reservations")
    .select(sql<string>`count(*)::text`.as("count"))
    .where("account_id", "=", accountId)
    .where("expires_at", ">", sql<Date>`now()`)
    .executeTakeFirst();

  return documentCount + Number(reservations?.count ?? "0");
};
