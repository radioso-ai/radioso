import { sql } from "kysely";

import type { EeDb } from "../db/eeSchema.js";
import { UsageLimitAccountNotFoundError } from "./errors.js";
import { newlyReturned, unspentOfGrant } from "./grantReversal.js";

/**
 * One minute: the least prepaid balance a call on Radioso's vendor account starts with. A balance
 * under it has run out, since no call can start on it.
 */
export const PLATFORM_CALL_MIN_SECONDS = 60;

/**
 * Ten minutes: the prepaid balance below which voice auto top-up buys a pack. The sweep looks
 * every 60 s and a call start asks for one straight away, and a card charge settles in seconds,
 * so ten minutes keeps a few concurrent calls running while the pack lands, without buying a pack
 * for an account that still holds a meaningful share of the last one.
 */
export const VOICE_AUTO_TOP_UP_BELOW_SECONDS = 600;

/** Where a voice-minute grant came from: a checkout, an auto top-up charge, or staff. */
export type VoiceGrantSource = "purchase" | "auto_top_up" | "staff" | "refund";

export interface VoiceGrantInput {
  accountId: string;
  seconds: number;
  /** Idempotency key: a Stripe event or invoice id, or any other caller-supplied unique string. */
  reference: string;
  source: VoiceGrantSource;
}

/** The account's prepaid voice balance, in seconds; 0 for an account that never bought any. */
export const readVoiceBalance = async (db: EeDb, accountId: string): Promise<number> => {
  const row = await db
    .selectFrom("ee_usage_limit_voice_balances")
    .select("balance_seconds")
    .where("account_id", "=", accountId)
    .executeTakeFirst();
  return row?.balance_seconds ?? 0;
};

const assertGrantInput = (input: VoiceGrantInput): void => {
  if (!Number.isInteger(input.seconds) || input.seconds <= 0) {
    throw new Error("seconds must be a positive integer");
  }
  if (!input.reference || input.reference.length > 200) {
    throw new Error("reference must be a non-empty string of at most 200 characters");
  }
};

/**
 * Adds `seconds` to the account's prepaid voice balance, once per `reference`: a replayed grant
 * applies nothing. A grant that lifts the balance back over a minute re-arms the run-out notice.
 */
export const grantVoiceSeconds = async (
  db: EeDb,
  input: VoiceGrantInput,
): Promise<{ balanceSeconds: number; applied: boolean }> => {
  assertGrantInput(input);
  return db.transaction().execute(async (trx) => {
    const account = await trx.selectFrom("accounts").select("id").where("id", "=", input.accountId).executeTakeFirst();
    if (!account) throw new UsageLimitAccountNotFoundError({ accountId: input.accountId });

    const grant = await trx
      .insertInto("ee_usage_limit_voice_grants")
      .values({ account_id: input.accountId, reference: input.reference, seconds: input.seconds, source: input.source })
      .onConflict((oc) => oc.columns(["account_id", "reference"]).doNothing())
      .returning("account_id")
      .executeTakeFirst();
    if (!grant) return { balanceSeconds: await readVoiceBalance(trx, input.accountId), applied: false };

    const rearmed = sql<boolean>`ee_usage_limit_voice_balances.balance_seconds + excluded.balance_seconds >= ${PLATFORM_CALL_MIN_SECONDS}`;
    const balance = await trx
      .insertInto("ee_usage_limit_voice_balances")
      .values({ account_id: input.accountId, balance_seconds: input.seconds })
      .onConflict((oc) =>
        oc.column("account_id").doUpdateSet({
          balance_seconds: sql<number>`ee_usage_limit_voice_balances.balance_seconds + excluded.balance_seconds`,
          ran_out_at: sql<Date | null>`CASE WHEN ${rearmed} THEN NULL ELSE ee_usage_limit_voice_balances.ran_out_at END`,
          ran_out_notified_at: sql<Date | null>`CASE WHEN ${rearmed} THEN NULL ELSE ee_usage_limit_voice_balances.ran_out_notified_at END`,
          updated_at: sql<Date>`now()`,
        }),
      )
      .returning("balance_seconds")
      .executeTakeFirstOrThrow();
    return { balanceSeconds: balance.balance_seconds, applied: true };
  });
};

/**
 * Told when a call's debit leaves an account's prepaid voice balance under
 * {@link VOICE_AUTO_TOP_UP_BELOW_SECONDS}. Returns at once and never throws: what it sets off runs in
 * the background, so a call's turn never waits on it.
 */
export interface VoiceBalanceLowListener {
  voiceBalanceLow(accountId: string): void;
}

/** What one debit spent: the seconds it took, whether they covered the turn, and the balance after. */
export interface VoiceDebit {
  debitedSeconds: number;
  covered: boolean;
  balanceSeconds: number;
}

/**
 * Debits `seconds` from the account's prepaid voice balance inside the caller's transaction. A
 * balance short of them is spent to zero and the turn is not `covered`, so a call that outran its
 * balance pays for what it used and every later turn finds nothing to spend. A balance left under
 * a minute, which can start no call, is marked run out, once per run-out; an account that never
 * bought any has no balance to run out.
 */
export const debitVoiceSeconds = async (trx: EeDb, accountId: string, seconds: number): Promise<VoiceDebit> => {
  const row = await trx
    .selectFrom("ee_usage_limit_voice_balances")
    .select("balance_seconds")
    .where("account_id", "=", accountId)
    .forUpdate()
    .executeTakeFirst();
  if (!row) return { debitedSeconds: 0, covered: false, balanceSeconds: 0 };

  const debitedSeconds = Math.min(row.balance_seconds, seconds);
  const after = row.balance_seconds - debitedSeconds;
  await trx
    .updateTable("ee_usage_limit_voice_balances")
    .set({
      balance_seconds: after,
      ...(after < PLATFORM_CALL_MIN_SECONDS ? { ran_out_at: sql<Date>`COALESCE(ran_out_at, now())` } : {}),
      updated_at: sql<Date>`now()`,
    })
    .where("account_id", "=", accountId)
    .execute();
  return { debitedSeconds, covered: debitedSeconds === seconds, balanceSeconds: after };
};

export interface VoiceGrantReversalInput {
  accountId: string;
  /** The `reference` the grant was made under. */
  reference: string;
  /** How much of the pack's price the customer has had back, from 0 to 1, counting every refund
   *  and dispute on that payment so far. */
  share: number;
}

/**
 * Both counts belong to this call alone: `reversedSeconds` is what it took back, and
 * `unrecoverableSeconds` is what the money it newly accounted for would have bought but the account
 * already spent. Summing either across calls gives the grant's totals.
 */
export type VoiceGrantReversal = { found: false } | { found: true; reversedSeconds: number; unrecoverableSeconds: number };

/**
 * Takes back the unspent part of one voice-minute grant after its payment was refunded or
 * disputed. The balance belongs to the newest grants first, the same oldest-first spending the
 * conversation ledger uses. `share` is absolute and the grant remembers what it already accounted
 * for, so a repeated call does nothing and a larger refund handles only the difference. A balance
 * the reversal leaves under a minute is marked run out, the same as a debit that does.
 */
export const reverseVoiceGrant = async (db: EeDb, input: VoiceGrantReversalInput): Promise<VoiceGrantReversal> =>
  db.transaction().execute(async (trx) => {
    const { accountId, reference } = input;
    const balance = await trx
      .selectFrom("ee_usage_limit_voice_balances")
      .select("balance_seconds")
      .where("account_id", "=", accountId)
      .forUpdate()
      .executeTakeFirst();
    const grant = await trx
      .selectFrom("ee_usage_limit_voice_grants")
      .select(["seconds", "refunded_seconds", "reversed_seconds"])
      .where("account_id", "=", accountId)
      .where("reference", "=", reference)
      .executeTakeFirst();
    if (!grant) return { found: false };

    const grants = await trx
      .selectFrom("ee_usage_limit_voice_grants")
      .select(["reference", "seconds", "reversed_seconds"])
      .where("account_id", "=", accountId)
      .orderBy("created_at", "desc")
      .orderBy("reference", "desc")
      .execute();
    const newestFirst = grants.map((row) => ({ reference: row.reference, held: row.seconds - row.reversed_seconds }));
    const balanceSeconds = balance?.balance_seconds ?? 0;
    const returnedSeconds = newlyReturned(grant.seconds, input.share, grant.refunded_seconds);
    const reversedSeconds = Math.min(returnedSeconds, unspentOfGrant(reference, balanceSeconds, newestFirst));

    if (returnedSeconds > 0) {
      await trx
        .updateTable("ee_usage_limit_voice_grants")
        .set({
          refunded_seconds: grant.refunded_seconds + returnedSeconds,
          reversed_seconds: grant.reversed_seconds + reversedSeconds,
        })
        .where("account_id", "=", accountId)
        .where("reference", "=", reference)
        .execute();
    }
    if (reversedSeconds > 0) {
      const after = balanceSeconds - reversedSeconds;
      await trx
        .updateTable("ee_usage_limit_voice_balances")
        .set({
          balance_seconds: after,
          ...(after < PLATFORM_CALL_MIN_SECONDS ? { ran_out_at: sql<Date>`COALESCE(ran_out_at, now())` } : {}),
          updated_at: sql<Date>`now()`,
        })
        .where("account_id", "=", accountId)
        .execute();
    }
    return { found: true, reversedSeconds, unrecoverableSeconds: returnedSeconds - reversedSeconds };
  });
