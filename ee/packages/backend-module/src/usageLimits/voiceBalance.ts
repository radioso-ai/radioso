import { sql } from "kysely";

import type { EeDb } from "../db/eeSchema.js";
import { UsageLimitAccountNotFoundError } from "./errors.js";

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
 * Debits `seconds` from the account's prepaid voice balance inside the caller's transaction, or
 * debits nothing when the balance can't cover them. A balance that can no longer start a call, or
 * could not pay for a turn, is marked run out, once per run-out; an account that never bought any
 * has no balance to run out.
 */
export const debitVoiceSeconds = async (
  trx: EeDb,
  accountId: string,
  seconds: number,
): Promise<{ debited: boolean; balanceSeconds: number }> => {
  const row = await trx
    .selectFrom("ee_usage_limit_voice_balances")
    .select("balance_seconds")
    .where("account_id", "=", accountId)
    .forUpdate()
    .executeTakeFirst();
  if (!row) return { debited: false, balanceSeconds: 0 };

  const debited = row.balance_seconds >= seconds;
  const after = debited ? row.balance_seconds - seconds : row.balance_seconds;
  await trx
    .updateTable("ee_usage_limit_voice_balances")
    .set({
      balance_seconds: after,
      ...(!debited || after < PLATFORM_CALL_MIN_SECONDS ? { ran_out_at: sql<Date>`COALESCE(ran_out_at, now())` } : {}),
      updated_at: sql<Date>`now()`,
    })
    .where("account_id", "=", accountId)
    .execute();
  return { debited, balanceSeconds: after };
};
