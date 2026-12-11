import { randomUUID } from "node:crypto";

import { sql } from "kysely";

import type { EeDb } from "../db/eeSchema.js";
import type { TopUpPackKind } from "./topUpPacks.js";

/** Why the webhook turned auto top-up off: a declined charge, a disputed pack payment (the next
 *  pack would charge the same card), or a refunded pack (the next sweep would buy it straight back). */
export type AutoTopUpDisabledReason = "payment_failed" | "payment_disputed" | "payment_refunded";

/**
 * The account-level opt-in for one pack: whether auto top-up is on, and the monthly pack cap the
 * account chose (1..catalog limit). `disabledReason`/`disabledAt` are set only by the webhook, when a
 * charge fails, or a payment for that pack is disputed or refunded -- never by an operator turning it off
 * themselves.
 */
export interface AutoTopUpSettingsRow {
  accountId: string;
  enabled: boolean;
  maxPacksPerMonth: number;
  disabledReason: AutoTopUpDisabledReason | null;
  disabledAt: Date | null;
  updatedByUserId: string | null;
  updatedAt: Date;
}

/**
 * A field is written on conflict only when explicitly named (checked with `hasOwnProperty`),
 * the same source-gated merge convention `billingCustomerRepository.ts` uses -- an enable-only
 * patch must not reset `max_packs_per_month` to some default, and vice versa.
 */
export interface AutoTopUpSettingsPatch {
  accountId: string;
  enabled?: boolean;
  maxPacksPerMonth?: number;
  disabledReason?: AutoTopUpDisabledReason | null;
  disabledAt?: Date | null;
  updatedByUserId?: string | null;
}

/** One attempted pack purchase, from the sweep's `pending` claim through the webhook's
 *  `paid`/`failed` resolution. */
export interface AutoTopUpRow {
  id: string;
  accountId: string;
  periodStart: string;
  status: "pending" | "paid" | "failed";
  stripeInvoiceId: string | null;
  failureCode: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AutoTopUpRepository {
  getSettings(accountId: string): Promise<AutoTopUpSettingsRow | null>;
  upsertSettings(patch: AutoTopUpSettingsPatch): Promise<AutoTopUpSettingsRow>;
  /**
   * One page of enabled accounts, ordered by `account_id` for keyset paging: `after` is the last
   * id from the previous page (`null` for the first page), each page bounded by `limit`. The
   * caller keeps paging until a page comes back shorter than `limit`, which is how one sweep run
   * covers every enabled account instead of only the same oldest batch every tick.
   */
  listEnabledAccountIds(input: { after: string | null; limit: number }): Promise<string[]>;
  /** `pending` + `paid` rows for this account/period -- the sweep's monthly-cap count, and the
   *  same figure `/me` reports back as `packsThisPeriod`. */
  countForPeriod(accountId: string, periodStart: string): Promise<number>;
  /** Monotonic count of settled packs for the account. The dispatcher snapshots this before
   *  evaluating usage, then gives it back to `claimPending` so a claim based on usage from before
   *  another pack settled can be rejected under the per-account lock. */
  getPaidPackRevision(accountId: string): Promise<number>;
  /**
   * Atomically claims a pending slot for one pack this period, honoring the pending guard (at
   * most one in-flight row per account), the monthly cap, the failure cooldown, and the paid-pack
   * revision captured before the caller evaluated usage. Returns the new row's id, or `null` when
   * none of the conditions hold -- including when another pack settled after the caller's usage
   * snapshot.
   */
  claimPending(input: {
    accountId: string;
    periodStart: string;
    maxPacksPerMonth: number;
    cooldownMs: number;
    paidPackRevision: number;
  }): Promise<string | null>;
  findById(id: string): Promise<AutoTopUpRow | null>;
  markInvoiceCreated(input: { id: string; stripeInvoiceId: string }): Promise<void>;
  /**
   * Atomic `pending -> failed` transition. Returns `true` only when this call is the one that
   * actually changed the row -- `false` when it was already something else (most importantly
   * `paid`, the invoice.paid-vs-payment_failed race). Callers must gate disabling, emailing, and
   * voiding on this return value: a `false` means a DIFFERENT resolution already happened and
   * those actions would be wrong to repeat or would undo the real outcome.
   */
  markFailed(input: { id: string; failureCode: string }): Promise<boolean>;
  /** Idempotent from either `pending` or `failed` -- an `invoice.paid` webhook can arrive after
   *  an earlier `invoice.payment_failed` already marked the row failed (a retried charge that
   *  succeeded, or simple out-of-order delivery). A no-op once the row is already `paid`. */
  markPaid(id: string): Promise<void>;
  /**
   * Atomically claims up to `limit` `pending` rows whose `updated_at` is older than `leaseMs`,
   * excluding anything already past `maxAgeMs` since creation (see `listExpiredPending`) -- stuck
   * because a prior attempt crashed, or failed ambiguously and must be re-driven rather than
   * treated as failed. Bumps `updated_at` immediately (the lease), so a concurrent sweep cannot
   * also claim the same row; `FOR UPDATE SKIP LOCKED` divides the stale set between concurrent
   * sweeps instead of double-claiming. Returns each row's `stripeInvoiceId` so the caller resumes
   * the charge sequence (skip `createTopUpInvoiceDraft` once an invoice id is already known)
   * instead of restarting it.
   */
  claimStalePending(input: {
    leaseMs: number;
    maxAgeMs: number;
    limit: number;
  }): Promise<Array<{ id: string; accountId: string; stripeInvoiceId: string | null }>>;
  /**
   * `pending` rows older than `maxAgeMs` since creation -- past the point a re-drive is safe,
   * because Stripe only keeps an idempotency key for 24h (`maxAgeMs` is chosen well inside that).
   * The caller gives up on these rather than re-driving them: void the draft if one exists, then
   * `markFailed` with a distinct code, never disabling auto top-up for it (unlike a real decline,
   * this is us giving up waiting, not Stripe saying no).
   */
  listExpiredPending(input: {
    maxAgeMs: number;
    limit: number;
  }): Promise<Array<{ id: string; accountId: string; stripeInvoiceId: string | null }>>;
  /** Called only from the webhook, on a failed charge. Never called for an operator's own
   *  opt-out. */
  disable(input: { accountId: string; reason: AutoTopUpDisabledReason }): Promise<void>;
}

interface ClaimPendingInput {
  accountId: string;
  periodStart: string;
  maxPacksPerMonth: number;
  cooldownMs: number;
  paidPackRevision: number;
}

const mapSettingsRow = (row: {
  account_id: string;
  enabled: boolean;
  max_packs_per_month: number;
  disabled_reason: string | null;
  disabled_at: Date | null;
  updated_by_user_id: string | null;
  updated_at: Date;
}): AutoTopUpSettingsRow => ({
  accountId: row.account_id,
  enabled: row.enabled,
  maxPacksPerMonth: row.max_packs_per_month,
  disabledReason: row.disabled_reason as AutoTopUpDisabledReason | null,
  disabledAt: row.disabled_at,
  updatedByUserId: row.updated_by_user_id,
  updatedAt: row.updated_at,
});

const mapAutoTopUpRow = (row: {
  id: string;
  account_id: string;
  period_start: string;
  status: string;
  stripe_invoice_id: string | null;
  failure_code: string | null;
  created_at: Date;
  updated_at: Date;
}): AutoTopUpRow => ({
  id: row.id,
  accountId: row.account_id,
  periodStart: row.period_start,
  status: row.status as AutoTopUpRow["status"],
  stripeInvoiceId: row.stripe_invoice_id,
  failureCode: row.failure_code,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** Auto top-up for one pack: every read and write here is scoped to `pack`. */
export class PostgresAutoTopUpRepository implements AutoTopUpRepository {
  constructor(
    private readonly db: EeDb,
    private readonly pack: TopUpPackKind,
  ) {}

  async getSettings(accountId: string): Promise<AutoTopUpSettingsRow | null> {
    const row = await this.db
      .selectFrom("ee_billing_auto_top_up_settings")
      .selectAll()
      .where("account_id", "=", accountId)
      .where("pack", "=", this.pack)
      .executeTakeFirst();
    return row ? mapSettingsRow(row) : null;
  }

  async upsertSettings(patch: AutoTopUpSettingsPatch): Promise<AutoTopUpSettingsRow> {
    const hasOwn = (key: keyof AutoTopUpSettingsPatch): boolean =>
      Object.prototype.hasOwnProperty.call(patch, key);

    await this.db
      .insertInto("ee_billing_auto_top_up_settings")
      .values({
        account_id: patch.accountId,
        pack: this.pack,
        enabled: patch.enabled ?? false,
        // A bare insert always names a cap -- the route resolves one from the catalog default
        // before calling this -- so there is no catalog dependency here.
        max_packs_per_month: patch.maxPacksPerMonth ?? 1,
        disabled_reason: patch.disabledReason ?? null,
        disabled_at: patch.disabledAt ?? null,
        updated_by_user_id: patch.updatedByUserId ?? null,
      })
      .onConflict((oc) =>
        oc.columns(["account_id", "pack"]).doUpdateSet({
          ...(hasOwn("enabled") ? { enabled: (eb) => eb.ref("excluded.enabled") } : {}),
          ...(hasOwn("maxPacksPerMonth")
            ? { max_packs_per_month: (eb) => eb.ref("excluded.max_packs_per_month") }
            : {}),
          ...(hasOwn("disabledReason") ? { disabled_reason: (eb) => eb.ref("excluded.disabled_reason") } : {}),
          ...(hasOwn("disabledAt") ? { disabled_at: (eb) => eb.ref("excluded.disabled_at") } : {}),
          ...(hasOwn("updatedByUserId")
            ? { updated_by_user_id: (eb) => eb.ref("excluded.updated_by_user_id") }
            : {}),
          updated_at: sql<Date>`now()`,
        }),
      )
      .execute();

    const row = await this.getSettings(patch.accountId);
    if (!row) {
      throw new Error("upsertSettings: row missing immediately after upsert");
    }
    return row;
  }

  async listEnabledAccountIds(input: { after: string | null; limit: number }): Promise<string[]> {
    let query = this.db
      .selectFrom("ee_billing_auto_top_up_settings")
      .select("account_id")
      .where("pack", "=", this.pack)
      .where("enabled", "=", true)
      .orderBy("account_id", "asc")
      .limit(input.limit);
    if (input.after) {
      query = query.where("account_id", ">", input.after);
    }
    const rows = await query.execute();
    return rows.map((row) => row.account_id);
  }

  async countForPeriod(accountId: string, periodStart: string): Promise<number> {
    const row = await this.db
      .selectFrom("ee_billing_auto_top_ups")
      .select(sql<string>`count(*)`.as("count"))
      .where("account_id", "=", accountId)
      .where("pack", "=", this.pack)
      .where("period_start", "=", sql<string>`${periodStart}::date`)
      .where("status", "in", ["pending", "paid"])
      .executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  async getPaidPackRevision(accountId: string): Promise<number> {
    const row = await this.db
      .selectFrom("ee_billing_auto_top_ups")
      .select(sql<string>`count(*)`.as("count"))
      .where("account_id", "=", accountId)
      .where("pack", "=", this.pack)
      .where("status", "=", "paid")
      .executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  async claimPending(input: ClaimPendingInput): Promise<string | null> {
    const root = this.db;
    return root.transaction().execute(async (trx) => {
      // Scoped to this account only (a distinct salt from `usageLimitService`'s own
      // `pg_advisory_xact_lock(hashtextextended(accountId, 0))`, so the two never contend on the
      // same lock key), released automatically at commit/rollback. Serializes this whole
      // check-then-insert per account, which is what makes two concurrent sweeps produce at most
      // one claim: the second blocks here until the first commits, then sees the row it just
      // inserted and returns null instead of racing it.
      await sql`select pg_advisory_xact_lock(hashtextextended(${input.accountId}, 1))`.execute(trx);

      const claimState = await this.readClaimState(trx, input);
      if (
        claimState.hasPending ||
        claimState.paidPackRevision !== input.paidPackRevision ||
        claimState.packsThisPeriod >= input.maxPacksPerMonth ||
        claimState.hasRecentFailure
      ) {
        return null;
      }

      const id = randomUUID();
      await trx
        .insertInto("ee_billing_auto_top_ups")
        .values({
          id,
          account_id: input.accountId,
          pack: this.pack,
          period_start: sql<string>`${input.periodStart}::date`,
          status: "pending",
        })
        .execute();
      return id;
    });
  }

  /**
   * Reads every claim guard from one PostgreSQL statement. At READ COMMITTED, individual
   * statements can each observe a different committed state; one snapshot guarantees a row that
   * becomes paid during a claim is seen either as its earlier pending/recently-failed state or as
   * the advanced paid-pack revision.
   */
  async readClaimState(
    trx: EeDb,
    input: ClaimPendingInput,
  ): Promise<{ hasPending: boolean; paidPackRevision: number; packsThisPeriod: number; hasRecentFailure: boolean }> {
    const result = await sql<{
      has_pending: boolean;
      paid_pack_revision: string;
      packs_this_period: string;
      has_recent_failure: boolean;
    }>`
      SELECT
        COALESCE(bool_or(status = 'pending'), false) AS has_pending,
        count(*) FILTER (WHERE status = 'paid') AS paid_pack_revision,
        count(*) FILTER (
          WHERE period_start = ${input.periodStart}::date AND status IN ('pending', 'paid')
        ) AS packs_this_period,
        COALESCE(
          bool_or(status = 'failed' AND updated_at > now() - (${input.cooldownMs} * interval '1 millisecond')),
          false
        ) AS has_recent_failure
      FROM ee_billing_auto_top_ups
      WHERE account_id = ${input.accountId} AND pack = ${this.pack}
    `.execute(trx);
    const row = result.rows[0];
    if (!row) {
      throw new Error("claimPending: aggregate guard query returned no row");
    }
    return {
      hasPending: row.has_pending,
      paidPackRevision: Number(row.paid_pack_revision),
      packsThisPeriod: Number(row.packs_this_period),
      hasRecentFailure: row.has_recent_failure,
    };
  }

  async findById(id: string): Promise<AutoTopUpRow | null> {
    const row = await this.db
      .selectFrom("ee_billing_auto_top_ups")
      .selectAll()
      .where("id", "=", id)
      .where("pack", "=", this.pack)
      .executeTakeFirst();
    return row ? mapAutoTopUpRow(row) : null;
  }

  async markInvoiceCreated(input: { id: string; stripeInvoiceId: string }): Promise<void> {
    await this.db
      .updateTable("ee_billing_auto_top_ups")
      .set({ stripe_invoice_id: input.stripeInvoiceId, updated_at: sql<Date>`now()` })
      .where("id", "=", input.id)
      .where("pack", "=", this.pack)
      .execute();
  }

  async markFailed(input: { id: string; failureCode: string }): Promise<boolean> {
    const result = await this.db
      .updateTable("ee_billing_auto_top_ups")
      .set({ status: "failed", failure_code: input.failureCode, updated_at: sql<Date>`now()` })
      .where("id", "=", input.id)
      .where("pack", "=", this.pack)
      .where("status", "=", "pending")
      .returning("id")
      .executeTakeFirst();
    return Boolean(result);
  }

  async markPaid(id: string): Promise<void> {
    await this.db
      .updateTable("ee_billing_auto_top_ups")
      .set({ status: "paid", updated_at: sql<Date>`now()` })
      .where("id", "=", id)
      .where("pack", "=", this.pack)
      .where("status", "in", ["pending", "failed"])
      .execute();
  }

  async claimStalePending(input: {
    leaseMs: number;
    maxAgeMs: number;
    limit: number;
  }): Promise<Array<{ id: string; accountId: string; stripeInvoiceId: string | null }>> {
    const rows = await this.db
      .updateTable("ee_billing_auto_top_ups")
      .set({ updated_at: sql<Date>`now()` })
      .where(
        sql<boolean>`id in (
          select id
          from ee_billing_auto_top_ups
          where status = 'pending'
            and pack = ${this.pack}
            and updated_at < now() - (${input.leaseMs} * interval '1 millisecond')
            and created_at > now() - (${input.maxAgeMs} * interval '1 millisecond')
          order by updated_at asc
          limit ${input.limit}
          for update skip locked
        )`,
      )
      .returning(["id", "account_id", "stripe_invoice_id"])
      .execute();
    return rows.map((row) => ({
      id: row.id,
      accountId: row.account_id,
      stripeInvoiceId: row.stripe_invoice_id,
    }));
  }

  async listExpiredPending(input: {
    maxAgeMs: number;
    limit: number;
  }): Promise<Array<{ id: string; accountId: string; stripeInvoiceId: string | null }>> {
    const rows = await this.db
      .selectFrom("ee_billing_auto_top_ups")
      .select(["id", "account_id", "stripe_invoice_id"])
      .where("pack", "=", this.pack)
      .where("status", "=", "pending")
      .where("created_at", "<=", sql<Date>`now() - (${input.maxAgeMs} * interval '1 millisecond')`)
      .orderBy("created_at", "asc")
      .limit(input.limit)
      .execute();
    return rows.map((row) => ({
      id: row.id,
      accountId: row.account_id,
      stripeInvoiceId: row.stripe_invoice_id,
    }));
  }

  async disable(input: { accountId: string; reason: AutoTopUpDisabledReason }): Promise<void> {
    await this.db
      .updateTable("ee_billing_auto_top_up_settings")
      .set({
        enabled: false,
        disabled_reason: input.reason,
        disabled_at: sql<Date>`now()`,
        updated_at: sql<Date>`now()`,
      })
      .where("account_id", "=", input.accountId)
      .where("pack", "=", this.pack)
      .execute();
  }
}
