import { sql } from "kysely";

import type { EeDb } from "../db/eeSchema.js";
import type { UsageLimitReservation, VoiceTimeReservationInput } from "../radiosoModuleTypes.js";
import { UsageLimitExceededError } from "./errors.js";
import { nextPeriodStart } from "./period.js";
import { voiceMinuteTenths } from "./usageWeight.js";

type VoiceVendorCredential = VoiceTimeReservationInput["vendorCredential"];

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

const refundVoiceSeconds = async (db: EeDb, input: VoiceSeconds): Promise<void> => {
  await db
    .updateTable("ee_usage_limit_voice_seconds")
    .set({ seconds: sql<number>`greatest(seconds - ${input.seconds}, 0)`, updated_at: sql<Date>`now()` })
    .where("account_id", "=", input.accountId)
    .where("period_start", "=", sql<string>`${input.periodStart}::date`)
    .where("vendor_credential", "=", input.vendorCredential)
    .execute();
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

/**
 * A call's seconds, recorded for the account whoever pays the vendor for them. Seconds on the
 * workspace's own vendor key are recorded and never refused: the workspace pays its vendor. Seconds
 * on Radioso's spend conversation units at the voice minute's price through `charge`, and are
 * refused while a voice minute has no price. Refused seconds stay recorded: the call used them.
 */
export const reserveVoiceSeconds = async (
  db: EeDb,
  input: VoiceSeconds & { profileKey: string | null },
  charge: (tenths: number) => Promise<UsageLimitReservation>,
): Promise<UsageLimitReservation> => {
  const totalAfter = await recordVoiceSeconds(db, input);
  const refundSeconds = () => refundVoiceSeconds(db, input);
  if (input.vendorCredential === "workspace") {
    return { commit: async () => {}, release: refundSeconds };
  }
  const tenthsPerMinute = voiceMinuteTenths();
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
  const unit = tenths > 0 ? await charge(tenths) : null;
  return {
    commit: async () => {},
    release: async () => {
      await unit?.release();
      await refundSeconds();
    },
  };
};
