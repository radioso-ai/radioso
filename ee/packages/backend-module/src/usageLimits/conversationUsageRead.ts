import { sql } from "kysely";

import { PLAN_CATALOG } from "@radioso/plan-catalog";

import type { EeDb } from "../db/eeSchema.js";
import type { AccountUsageSummary } from "./accountUsageSummary.js";
import { conversationUsageLevel, TENTHS_PER_CONVERSATION } from "./conversationUsageLevel.js";
import { nextPeriodStart } from "./period.js";
import type { UsageLimitProfile } from "./usageLimitProfile.js";
import { tenthsFor, USAGE_KINDS, type UsageKind } from "./usageWeight.js";

/** How long a prepaid credit grant stays spendable. */
const CREDIT_GRANT_LIFETIME_MONTHS = 12;

/** The credits the account's unexpired grants still cover, in tenths: the most its balance may be. */
const validGrantTenths = async (db: EeDb, accountId: string, now: Date): Promise<number> => {
  const grants = await db
    .selectFrom("ee_usage_limit_credit_grants")
    .select(sql<number>`coalesce(sum(conversations), 0)`.as("valid_conversations"))
    .where("account_id", "=", accountId)
    .where(sql<boolean>`created_at + ${CREDIT_GRANT_LIFETIME_MONTHS} * interval '1 month' > ${now}`)
    .executeTakeFirstOrThrow();
  return Number(grants.valid_conversations) * TENTHS_PER_CONVERSATION;
};

/**
 * Reconcile the aggregate counter with grants that have not reached their exact
 * 12-month boundary. Consumption is oldest-first, so any balance above the sum
 * of unexpired grants belongs to expired grants and can be dropped. A negative
 * balance is grace debt, not credit, and must survive unchanged for the next
 * grant to repay.
 */
export const clampCreditBalance = async (trx: EeDb, accountId: string, now: Date): Promise<number> => {
  await trx
    .insertInto("ee_usage_limit_credits")
    .values({ account_id: accountId, balance_tenths: 0 })
    .onConflict((oc) => oc.column("account_id").doNothing())
    .execute();

  const credits = await trx
    .selectFrom("ee_usage_limit_credits")
    .select("balance_tenths")
    .where("account_id", "=", accountId)
    .forUpdate()
    .executeTakeFirstOrThrow();
  const balanceTenths = Math.min(credits.balance_tenths, await validGrantTenths(trx, accountId, now));

  if (balanceTenths !== credits.balance_tenths) {
    await trx
      .updateTable("ee_usage_limit_credits")
      .set({ balance_tenths: balanceTenths, updated_at: sql<Date>`now()` })
      .where("account_id", "=", accountId)
      .execute();
  }

  return balanceTenths;
};

/**
 * The account's conversation usage this period, as `/me`, the staff console and Ray's tool report
 * it: null when the profile meters no conversations.
 */
export const readConversationUsage = async (
  db: EeDb,
  input: { accountId: string; profile: UsageLimitProfile; periodStart: string; now: Date },
): Promise<AccountUsageSummary["monthlyConversations"]> => {
  const { accountId, profile, periodStart, now } = input;
  if (typeof profile.monthlyConversationLimit !== "number") {
    return null;
  }
  const monthlyConversationLimit = profile.monthlyConversationLimit;
  return db.transaction().execute(async (trx) => {
    // Match reserveTenths' counter-then-credits lock order. Holding both rows makes the
    // counter, clamped credit balance, and per-kind breakdown one coherent read while
    // avoiding the serialization failures a write inside REPEATABLE READ could introduce.
    await trx
      .insertInto("ee_usage_limit_unit_counters")
      .values({ account_id: accountId, period_start: sql<string>`${periodStart}::date`, used_tenths: 0 })
      .onConflict((oc) => oc.columns(["account_id", "period_start"]).doNothing())
      .execute();
    const counter = await trx
      .selectFrom("ee_usage_limit_unit_counters")
      .select("used_tenths")
      .where("account_id", "=", accountId)
      .where("period_start", "=", sql<string>`${periodStart}::date`)
      .forUpdate()
      .executeTakeFirstOrThrow();
    const balanceTenths = await clampCreditBalance(trx, accountId, now);
    const kinds = await trx
      .selectFrom("ee_usage_limit_unit_kind_counters")
      .select(["kind", "used_tenths"])
      .where("account_id", "=", accountId)
      .where("period_start", "=", sql<string>`${periodStart}::date`)
      .execute();

    const byKind = Object.fromEntries(USAGE_KINDS.map((kind) => [kind, 0])) as Record<UsageKind, number>;
    for (const row of kinds) {
      if ((USAGE_KINDS as readonly string[]).includes(row.kind)) {
        byKind[row.kind as UsageKind] = row.used_tenths / TENTHS_PER_CONVERSATION;
      }
    }
    const usedTenths = counter.used_tenths;
    const { capacity, grace, level } = conversationUsageLevel({
      usedTenths,
      limitTenths: monthlyConversationLimit * TENTHS_PER_CONVERSATION,
      balanceTenths,
      graceShare: PLAN_CATALOG.conversationGraceShare,
      conversationWeightTenths: tenthsFor("conversation"),
    });
    return {
      periodStart,
      resetAt: nextPeriodStart(periodStart),
      used: usedTenths / TENTHS_PER_CONVERSATION,
      limit: monthlyConversationLimit,
      credits: Math.max(0, balanceTenths) / TENTHS_PER_CONVERSATION,
      capacity,
      grace,
      level,
      byKind,
    };
  });
};

/**
 * What a charge of a kind that never borrows (every kind but a customer conversation) may still
 * spend this period, in tenths: the allowance left plus the positive part of the clamped credit
 * balance, as `reserveTenths` would let it. Read without locks or writes, so a charge racing it may
 * spend the room first; that charge refuses itself then.
 */
export const readSpendableTenths = async (
  db: EeDb,
  input: { accountId: string; limitTenths: number; periodStart: string; now: Date },
): Promise<number> => {
  const { accountId, periodStart, now } = input;
  const counter = await db
    .selectFrom("ee_usage_limit_unit_counters")
    .select("used_tenths")
    .where("account_id", "=", accountId)
    .where("period_start", "=", sql<string>`${periodStart}::date`)
    .executeTakeFirst();
  const credits = await db
    .selectFrom("ee_usage_limit_credits")
    .select("balance_tenths")
    .where("account_id", "=", accountId)
    .executeTakeFirst();
  const balanceTenths = Math.min(credits?.balance_tenths ?? 0, await validGrantTenths(db, accountId, now));
  return Math.max(input.limitTenths - (counter?.used_tenths ?? 0), 0) + Math.max(balanceTenths, 0);
};
