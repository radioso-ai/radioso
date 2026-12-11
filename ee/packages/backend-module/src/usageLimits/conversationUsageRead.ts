import { sql } from "kysely";

import { PLAN_CATALOG } from "@radioso/plan-catalog";

import type { EeDb } from "../db/eeSchema.js";
import type { AccountUsageSummary } from "./accountUsageSummary.js";
import { conversationUsageLevel, TENTHS_PER_CONVERSATION } from "./conversationUsageLevel.js";
import { clampCreditBalance } from "./creditLedger.js";
import { nextPeriodStart } from "./period.js";
import type { UsageLimitProfile } from "./usageLimitProfile.js";
import { tenthsFor, USAGE_KINDS, type UsageKind } from "./usageWeight.js";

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
