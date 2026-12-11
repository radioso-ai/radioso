import { sql } from "kysely";

import type { EeDb } from "../db/eeSchema.js";
import { TENTHS_PER_CONVERSATION } from "./conversationUsageLevel.js";

/** How long a prepaid credit grant stays spendable after it is created. */
export const CREDIT_GRANT_LIFETIME_MONTHS = 12;

/**
 * Reconcile the aggregate counter with grants that have not reached their exact
 * 12-month boundary. Consumption is oldest-first, so any balance above the sum
 * of unexpired grants belongs to expired grants and can be dropped. A negative
 * balance is grace debt, not credit, and must survive unchanged for the next
 * grant to repay. Locks the account's credits row for the rest of `trx`, so every
 * caller that changes the balance or a grant goes through here first.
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
  const grants = await trx
    .selectFrom("ee_usage_limit_credit_grants")
    .select(sql<number>`coalesce(sum(conversations), 0)`.as("valid_conversations"))
    .where("account_id", "=", accountId)
    .where(sql<boolean>`created_at + ${CREDIT_GRANT_LIFETIME_MONTHS} * interval '1 month' > ${now}`)
    .executeTakeFirstOrThrow();
  const validGrantTenths = Number(grants.valid_conversations) * TENTHS_PER_CONVERSATION;
  const balanceTenths = Math.min(credits.balance_tenths, validGrantTenths);

  if (balanceTenths !== credits.balance_tenths) {
    await trx
      .updateTable("ee_usage_limit_credits")
      .set({ balance_tenths: balanceTenths, updated_at: sql<Date>`now()` })
      .where("account_id", "=", accountId)
      .execute();
  }

  return balanceTenths;
};
