import { sql } from "kysely";

import type { EeDb } from "../db/eeSchema.js";
import type { VoiceTimeRecordInput } from "../radiosoModuleTypes.js";
import { debitVoiceSeconds, type VoiceDebit } from "./voiceBalance.js";

type VoiceVendorCredential = VoiceTimeRecordInput["vendorCredential"];

interface VoiceSeconds {
  accountId: string;
  periodStart: string;
  vendorCredential: VoiceVendorCredential;
  seconds: number;
}

/** Adds the seconds to the period's total for their credential; returns the total after. */
const recordVoiceSeconds = async (db: EeDb, input: VoiceSeconds): Promise<number> => {
  const row = await db
    .insertInto("ee_usage_limit_voice_seconds")
    .values({
      account_id: input.accountId,
      period_start: sql<string>`${input.periodStart}::date`,
      vendor_credential: input.vendorCredential,
      seconds: input.seconds,
    })
    .onConflict((oc) =>
      oc.columns(["account_id", "period_start", "vendor_credential"]).doUpdateSet({
        seconds: sql<number>`ee_usage_limit_voice_seconds.seconds + ${input.seconds}`,
        updated_at: sql<Date>`now()`,
      }),
    )
    .returning("seconds")
    .executeTakeFirstOrThrow();
  return row.seconds;
};

/** The period's call time: every call's, and the part on Radioso's vendor account. */
export const readVoiceSeconds = async (
  db: EeDb,
  accountId: string,
  periodStart: string,
): Promise<{ seconds: number; platformSeconds: number }> => {
  const rows = await db
    .selectFrom("ee_usage_limit_voice_seconds")
    .select(["vendor_credential", "seconds"])
    .where("account_id", "=", accountId)
    .where("period_start", "=", sql<string>`${periodStart}::date`)
    .execute();
  return {
    seconds: rows.reduce((total, row) => total + row.seconds, 0),
    platformSeconds: rows.find((row) => row.vendor_credential === "platform")?.seconds ?? 0,
  };
};

/** A call's seconds on the workspace's own vendor key: recorded, never priced or refused. The workspace pays its vendor. */
export const recordOwnKeyVoiceSeconds = async (db: EeDb, input: Omit<VoiceSeconds, "vendorCredential">): Promise<void> => {
  await recordVoiceSeconds(db, { ...input, vendorCredential: "workspace" });
};

/**
 * A call's seconds on Radioso's vendor account: debited from the account's prepaid voice balance
 * in the write that records them. A turn the balance can't cover spends and records what was left;
 * the caller refuses it.
 */
export const recordPlatformVoiceSeconds = async (
  db: EeDb,
  input: Omit<VoiceSeconds, "vendorCredential">,
): Promise<VoiceDebit> =>
  db.transaction().execute(async (trx) => {
    const debit = await debitVoiceSeconds(trx, input.accountId, input.seconds);
    if (debit.debitedSeconds > 0) await recordVoiceSeconds(trx, { ...input, seconds: debit.debitedSeconds, vendorCredential: "platform" });
    return debit;
  });
