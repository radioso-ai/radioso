import { sql } from "kysely";

import type { EeDb } from "../db/eeSchema.js";
import type { VoiceTimeRecordInput } from "../radiosoModuleTypes.js";
import { UsageLimitExceededError } from "./errors.js";
import { nextPeriodStart } from "./period.js";
import { voiceMinuteTenths } from "./usageWeight.js";

type VoiceVendorCredential = VoiceTimeRecordInput["vendorCredential"];

interface VoiceSeconds {
  accountId: string;
  periodStart: string;
  vendorCredential: VoiceVendorCredential;
  seconds: number;
}

/** Tenths `seconds` of call time cost at `tenthsPerMinute`, rounded up. */
const tenthsAt = (seconds: number, tenthsPerMinute: number): number =>
  // The epsilon keeps a product that lands a float's width past a whole tenth from rounding up.
  Math.ceil((seconds * tenthsPerMinute) / 60 - 1e-9);

/**
 * Tenths a call's seconds cost as the period's running total grows from `beforeSeconds` to
 * `afterSeconds`. Rounding the running total up, rather than each turn's share, charges the period
 * exactly what its whole time costs, however its turns split it.
 */
export const voiceTenthsBetween = (beforeSeconds: number, afterSeconds: number, tenthsPerMinute: number): number =>
  tenthsAt(afterSeconds, tenthsPerMinute) - tenthsAt(beforeSeconds, tenthsPerMinute);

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
 * A call's seconds on Radioso's vendor account, and their price: conversation units at the voice
 * minute's price, spent through `charge` in the same transaction. A refused or failed charge rolls
 * the seconds back with it, so no seconds stay recorded and unbilled. Refused while a voice minute
 * has no price.
 */
export const recordPlatformVoiceSeconds = async (
  db: EeDb,
  input: Omit<VoiceSeconds, "vendorCredential"> & { profileKey: string | null },
  charge: (trx: EeDb, tenths: number) => Promise<unknown>,
): Promise<void> => {
  const tenthsPerMinute = voiceMinuteTenths();
  await db.transaction().execute(async (trx) => {
    const totalAfter = await recordVoiceSeconds(trx, { ...input, vendorCredential: "platform" });
    if (tenthsPerMinute === null) {
      throw new UsageLimitExceededError({
        profileKey: input.profileKey,
        resource: "monthly_voice_minutes",
        limit: 0,
        used: Math.ceil(totalAfter / 60),
        periodStart: input.periodStart,
        resetAt: nextPeriodStart(input.periodStart),
      });
    }
    const tenths = voiceTenthsBetween(totalAfter - input.seconds, totalAfter, tenthsPerMinute);
    if (tenths > 0) await charge(trx, tenths);
  });
};
