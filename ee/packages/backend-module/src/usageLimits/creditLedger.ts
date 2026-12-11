import { sql } from "kysely";

import type { EeDb } from "../db/eeSchema.js";
import { TENTHS_PER_CONVERSATION } from "./conversationUsageLevel.js";
import { newlyReturned, unspentOfGrant } from "./grantReversal.js";

/** How long a prepaid credit grant stays spendable after it is created. */
const CREDIT_GRANT_LIFETIME_MONTHS = 12;

/** A grant still counts while it is younger than its lifetime, to the exact instant. */
const grantStillValid = (now: Date) =>
  sql<boolean>`created_at + ${CREDIT_GRANT_LIFETIME_MONTHS} * interval '1 month' > ${now}`;

/**
 * Reconcile the aggregate counter with grants that have not reached their exact
 * 12-month boundary. Consumption is oldest-first, so any balance above the sum
 * of unexpired grants (less whatever a refund took back from them) belongs to
 * expired grants and can be dropped. A negative balance is grace debt, not credit,
 * and must survive unchanged for the next grant to repay. Locks the account's
 * credits row for the rest of `trx`, so every caller that changes the balance or a
 * grant goes through here first.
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
    .select(
      sql<number>`coalesce(sum(conversations * ${TENTHS_PER_CONVERSATION} - reversed_tenths), 0)`.as("valid_tenths"),
    )
    .where("account_id", "=", accountId)
    .where(grantStillValid(now))
    .executeTakeFirstOrThrow();
  const validGrantTenths = Number(grants.valid_tenths);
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

export interface CreditGrantReversalInput {
  accountId: string;
  /** The `reference` the grant was made under. */
  reference: string;
  /** How much of the grant's price the customer has had back, from 0 to 1, counting every
   *  refund and dispute on that payment so far. */
  share: number;
}

/**
 * Both counts belong to this call alone. `reversedConversations` is what it took back;
 * `unrecoverableConversations` is what the money it newly accounted for would have bought but the
 * account already spent (or that expired, or repaid grace debt). Summing either across calls gives
 * the grant's totals without counting anything twice.
 */
export type CreditGrantReversal =
  | { found: false }
  | { found: true; reversedConversations: number; unrecoverableConversations: number };

/**
 * Takes back the unspent part of one grant after its payment was refunded or disputed. `share` is
 * absolute, and the grant remembers how much of itself it has already accounted for as returned
 * (`refunded_tenths`), so each call handles only the newly returned part: a retried or repeated
 * call does nothing, and a later, larger refund handles only the difference. Never reverses more
 * than is left of the grant, so the balance never drops below zero on its account.
 */
export const reverseCreditGrant = async (
  trx: EeDb,
  input: CreditGrantReversalInput,
  now: Date,
): Promise<CreditGrantReversal> => {
  const { accountId, reference } = input;
  const balanceTenths = await clampCreditBalance(trx, accountId, now);

  const grant = await trx
    .selectFrom("ee_usage_limit_credit_grants")
    .select(["conversations", "refunded_tenths", "reversed_tenths"])
    .where("account_id", "=", accountId)
    .where("reference", "=", reference)
    .executeTakeFirst();
  if (!grant) {
    return { found: false };
  }

  const validGrants = await trx
    .selectFrom("ee_usage_limit_credit_grants")
    .select(["reference", "conversations", "reversed_tenths"])
    .where("account_id", "=", accountId)
    .where(grantStillValid(now))
    .orderBy("created_at", "desc")
    .orderBy("reference", "desc")
    .execute();
  const newestFirst = validGrants.map((row) => ({
    reference: row.reference,
    held: row.conversations * TENTHS_PER_CONVERSATION - row.reversed_tenths,
  }));

  const newlyReturnedTenths = newlyReturned(grant.conversations * TENTHS_PER_CONVERSATION, input.share, grant.refunded_tenths);
  const reversedTenths = Math.min(newlyReturnedTenths, unspentOfGrant(reference, balanceTenths, newestFirst));

  if (newlyReturnedTenths > 0) {
    await trx
      .updateTable("ee_usage_limit_credit_grants")
      .set({
        refunded_tenths: grant.refunded_tenths + newlyReturnedTenths,
        reversed_tenths: grant.reversed_tenths + reversedTenths,
      })
      .where("account_id", "=", accountId)
      .where("reference", "=", reference)
      .execute();
  }
  if (reversedTenths > 0) {
    await trx
      .updateTable("ee_usage_limit_credits")
      .set({ balance_tenths: balanceTenths - reversedTenths, updated_at: sql<Date>`now()` })
      .where("account_id", "=", accountId)
      .execute();
  }

  return {
    found: true,
    reversedConversations: reversedTenths / TENTHS_PER_CONVERSATION,
    unrecoverableConversations: (newlyReturnedTenths - reversedTenths) / TENTHS_PER_CONVERSATION,
  };
};
