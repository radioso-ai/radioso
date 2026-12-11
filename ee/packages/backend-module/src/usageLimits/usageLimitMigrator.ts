import { PLAN_CATALOG } from "@radioso/plan-catalog";

import type { ApplicationDatabaseMigrator } from "../radiosoModuleTypes.js";
import { TENTHS_PER_CONVERSATION } from "./conversationUsageLevel.js";
import { SUPERSEDED_PROFILE_COLUMNS, SUPERSEDED_PROFILE_SEEDS, profileSeedFromPlan, seedValueForColumn } from "./planCatalogSeed.js";

// NOTE: the durable usage-event ledger (usage_events / embedding_usage_items /
// usage_daily_rollups) is now owned by OSS (backend migration
// 067_usage_ledger_oss.sql) and written by the OSS DurableUsageEventRecorder.
// This EE migrator owns only the usage-LIMIT tables (profiles, assignments,
// counters, reservations). It must not create the event tables — OSS migrations
// run first at boot and rename the legacy ee_usage_* tables in place.
export const usageLimitMigrator: ApplicationDatabaseMigrator = {
  id: "ee-usage-limits",
  async migrate(database) {
    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_profiles (
        key TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        monthly_answer_limit INTEGER,
        stored_document_limit INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT ee_usage_limit_profiles_monthly_answer_limit_check
          CHECK (monthly_answer_limit IS NULL OR monthly_answer_limit >= 0),
        CONSTRAINT ee_usage_limit_profiles_stored_document_limit_check
          CHECK (stored_document_limit IS NULL OR stored_document_limit >= 0)
      )
    `);

    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_account_assignments (
        account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        profile_key TEXT NOT NULL REFERENCES ee_usage_limit_profiles(key) ON DELETE RESTRICT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_answer_counters (
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        period_start DATE NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, period_start)
      )
    `);

    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_document_reservations (
        id UUID PRIMARY KEY,
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL
      )
    `);

    await database.query(`
      CREATE INDEX IF NOT EXISTS idx_ee_usage_limit_document_reservations_account_active
        ON ee_usage_limit_document_reservations (account_id, expires_at)
    `);

    await database.query(`
      ALTER TABLE ee_usage_limit_profiles
      ADD COLUMN IF NOT EXISTS stored_indexed_byte_limit BIGINT
    `);

    await database.query(`
      ALTER TABLE ee_usage_limit_profiles
      ADD COLUMN IF NOT EXISTS monthly_indexed_byte_limit BIGINT
    `);

    await database.query(`
      ALTER TABLE ee_usage_limit_profiles
      DROP CONSTRAINT IF EXISTS ee_usage_limit_profiles_stored_indexed_byte_limit_check
    `);

    await database.query(`
      ALTER TABLE ee_usage_limit_profiles
      ADD CONSTRAINT ee_usage_limit_profiles_stored_indexed_byte_limit_check
      CHECK (stored_indexed_byte_limit IS NULL OR stored_indexed_byte_limit >= 0)
    `);

    await database.query(`
      ALTER TABLE ee_usage_limit_profiles
      DROP CONSTRAINT IF EXISTS ee_usage_limit_profiles_monthly_indexed_byte_limit_check
    `);

    await database.query(`
      ALTER TABLE ee_usage_limit_profiles
      ADD CONSTRAINT ee_usage_limit_profiles_monthly_indexed_byte_limit_check
      CHECK (monthly_indexed_byte_limit IS NULL OR monthly_indexed_byte_limit >= 0)
    `);

    // Conversation metering. One unit for everything, in tenths of a
    // conversation so that "ten test runs count as one" stays integer math.
    await database.query(`
      ALTER TABLE ee_usage_limit_profiles
      ADD COLUMN IF NOT EXISTS monthly_conversation_limit INTEGER
      CHECK (monthly_conversation_limit IS NULL OR monthly_conversation_limit >= 0)
    `);

    await database.query(`
      ALTER TABLE ee_usage_limit_profiles
      ADD COLUMN IF NOT EXISTS replies_per_conversation INTEGER NOT NULL DEFAULT 10
      CHECK (replies_per_conversation >= 1)
    `);

    // Public chat messages per minute across all of one workspace's visitors. NULL keeps the
    // deployment's PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS, so no seeded plan changes.
    await database.query(`
      ALTER TABLE ee_usage_limit_profiles
      ADD COLUMN IF NOT EXISTS public_chat_messages_per_minute INTEGER
      CHECK (public_chat_messages_per_minute IS NULL OR public_chat_messages_per_minute >= 1)
    `);

    // Replies seen per conversation this period. Only the first reply of each
    // block of replies_per_conversation is charged.
    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_conversation_replies (
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        period_start DATE NOT NULL,
        conversation_id UUID NOT NULL,
        reply_count INTEGER NOT NULL DEFAULT 0 CHECK (reply_count >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, period_start, conversation_id)
      )
    `);

    // The account's monthly unit counter, in tenths, plus a per-kind breakdown
    // so the usage view can show where the month went.
    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_unit_counters (
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        period_start DATE NOT NULL,
        used_tenths INTEGER NOT NULL DEFAULT 0 CHECK (used_tenths >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, period_start)
      )
    `);

    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_unit_kind_counters (
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        period_start DATE NOT NULL,
        kind TEXT NOT NULL,
        used_tenths INTEGER NOT NULL DEFAULT 0 CHECK (used_tenths >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, period_start, kind)
      )
    `);

    // The month's voice call time per account, by whose vendor account the calls ran on. Kept for
    // every account; seconds on Radioso's account (`platform`) also debit the prepaid voice balance.
    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_voice_seconds (
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        period_start DATE NOT NULL,
        vendor_credential TEXT NOT NULL CHECK (vendor_credential IN ('workspace', 'platform')),
        seconds INTEGER NOT NULL DEFAULT 0 CHECK (seconds >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, period_start, vendor_credential)
      )
    `);

    // Prepaid voice minutes on Radioso's vendor account, in seconds. A product of its own: calls
    // on Radioso's account debit this balance and never spend conversation units. It never goes
    // negative (a turn the balance can't cover is refused) and its grants never expire.
    // `ran_out_at` marks the run-out the voice-balance notice reports, once; a grant that lifts
    // the balance back over a minute clears it, and `ran_out_notified_at` with it.
    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_voice_balances (
        account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        balance_seconds INTEGER NOT NULL DEFAULT 0 CHECK (balance_seconds >= 0),
        ran_out_at TIMESTAMPTZ,
        ran_out_notified_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    // Voice-minute grants, one row per idempotency reference (a Stripe event or invoice id, or a
    // staff-supplied string), so a replayed purchase grants nothing.
    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_voice_grants (
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        reference TEXT NOT NULL,
        seconds INTEGER NOT NULL CHECK (seconds > 0),
        source TEXT NOT NULL CHECK (source IN ('purchase', 'auto_top_up', 'staff', 'refund')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, reference)
      )
    `);

    // A refunded or disputed voice grant: how much of it the payment has had back, and how much of
    // that was still unspent and so taken back. Neither can exceed the grant.
    await database.query(`
      ALTER TABLE ee_usage_limit_voice_grants
      ADD COLUMN IF NOT EXISTS refunded_seconds INTEGER NOT NULL DEFAULT 0
        CHECK (refunded_seconds >= 0 AND refunded_seconds <= seconds),
      ADD COLUMN IF NOT EXISTS reversed_seconds INTEGER NOT NULL DEFAULT 0
        CHECK (reversed_seconds >= 0 AND reversed_seconds <= refunded_seconds)
    `);

    // Prepaid top-ups use one aggregate counter; dated grant rows let the service expire
    // each grant after 12 months and consume oldest credit first. The balance may go negative
    // once a customer conversation borrows against its grace allowance (reserveTenths in
    // usageLimitService.ts), so a fresh install must not recreate the old nonnegative CHECK.
    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_credits (
        account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
        balance_tenths INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await database.query(`
      ALTER TABLE ee_usage_limit_credits
      DROP CONSTRAINT IF EXISTS ee_usage_limit_credits_balance_tenths_check
    `);

    // Prepaid top-up grants, one row per idempotency reference (a pack's checkout
    // session or invoice, or any other caller-supplied unique string). `addCredits` inserts here
    // ON CONFLICT DO NOTHING and only bumps ee_usage_limit_credits when a row
    // was actually inserted, so replaying the same reference is a no-op.
    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_credit_grants (
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        reference TEXT NOT NULL,
        conversations INTEGER NOT NULL CHECK (conversations > 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, reference)
      )
    `);

    // A refunded or disputed grant: how much of it the payment has had back (`refunded_tenths`),
    // and how much of that was still unspent and so taken back (`reversed_tenths`). Neither can
    // exceed the grant, and only a returned part is ever reversed.
    await database.query(`
      ALTER TABLE ee_usage_limit_credit_grants
      ADD COLUMN IF NOT EXISTS refunded_tenths INTEGER NOT NULL DEFAULT 0
        CHECK (refunded_tenths >= 0 AND refunded_tenths <= conversations * ${TENTHS_PER_CONVERSATION}),
      ADD COLUMN IF NOT EXISTS reversed_tenths INTEGER NOT NULL DEFAULT 0
        CHECK (reversed_tenths >= 0 AND reversed_tenths <= refunded_tenths)
    `);

    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_storage_reservations (
        id UUID PRIMARY KEY,
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        bytes_reserved BIGINT NOT NULL CHECK (bytes_reserved >= 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL
      )
    `);

    await database.query(`
      CREATE INDEX IF NOT EXISTS idx_ee_usage_limit_storage_reservations_account_active
        ON ee_usage_limit_storage_reservations (account_id, expires_at)
    `);

    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_monthly_indexed_byte_counters (
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        period_start DATE NOT NULL,
        used_bytes BIGINT NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (account_id, period_start)
      )
    `);

    // One claim per (account, period, level) crossed upward, delivered by the alert
    // dispatcher's periodic sweep. `ON CONFLICT DO NOTHING` on insert makes claiming
    // idempotent; re-arm (a credit grant or profile change) deletes the current period's
    // rows outright rather than resetting them, so a level reached again claims fresh.
    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_usage_limit_alerts (
        account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        period_start DATE NOT NULL,
        level TEXT NOT NULL CHECK (level IN ('nearing_limit', 'limit_reached', 'grace_exhausted')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        sent_at TIMESTAMPTZ,
        outcome TEXT CHECK (outcome IN ('sent', 'no_recipients', 'superseded', 'failed')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_error_code TEXT,
        -- The email built on the first send attempt, so a retry resends byte-identical content.
        -- The provider's idempotency key is a hash of this claim's identity, not its content;
        -- resending different content under the same key is a permanent (non-retryable) error
        -- at the provider, not just a wasted attempt.
        PRIMARY KEY (account_id, period_start, level)
      )
    `);

    // A deployment whose `ee_usage_limit_alerts` already exists from before this column was
    // part of the CREATE above needs it added explicitly; the CREATE's own column list only
    // applies to a fresh install.
    await database.query(`
      ALTER TABLE ee_usage_limit_alerts
      ADD COLUMN IF NOT EXISTS email_snapshot JSONB
    `);

    await database.query(`
      CREATE INDEX IF NOT EXISTS idx_ee_usage_limit_alerts_due
        ON ee_usage_limit_alerts (next_attempt_at)
        WHERE sent_at IS NULL
    `);

    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_org_creation_counters (
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        period_start DATE NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, period_start)
      )
    `);

    await database.query(`
      CREATE TABLE IF NOT EXISTS ee_org_creation_overrides (
        user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        monthly_limit INTEGER,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT ee_org_creation_overrides_monthly_limit_check
          CHECK (monthly_limit IS NULL OR monthly_limit >= 0)
      )
    `);

    await database.query(`
      INSERT INTO ee_usage_limit_profiles (
        key,
        display_name,
        monthly_answer_limit,
        stored_document_limit
      )
      VALUES
        ('starter_100', 'Starter 100', 100, 100),
        ('starter_250', 'Starter 250', 250, 250)
      ON CONFLICT (key) DO NOTHING
    `);

    // One profile per @radioso/plan-catalog plan. `DO NOTHING` on conflict so a console edit
    // to a seeded profile is never reverted by a later boot.
    for (const plan of PLAN_CATALOG.plans) {
      const seed = profileSeedFromPlan(plan, PLAN_CATALOG.repliesPerConversation);
      await database.query(
        `
        INSERT INTO ee_usage_limit_profiles (
          key,
          display_name,
          monthly_answer_limit,
          stored_document_limit,
          stored_indexed_byte_limit,
          monthly_indexed_byte_limit,
          monthly_conversation_limit,
          replies_per_conversation
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        ON CONFLICT (key) DO NOTHING
        `,
        [
          seed.key,
          seed.displayName,
          seed.monthlyAnswerLimit,
          seed.storedDocumentLimit,
          seed.storedIndexedByteLimit,
          seed.monthlyIndexedByteLimit,
          seed.monthlyConversationLimit,
          seed.repliesPerConversation,
        ],
      );
      // The insert above never touches an existing profile, so a catalog change to one of these
      // caps reaches existing profiles only here, and only where a profile still holds a value an
      // earlier catalog seeded. The column names come from a fixed list, never from input.
      for (const column of SUPERSEDED_PROFILE_COLUMNS) {
        const superseded = SUPERSEDED_PROFILE_SEEDS[column][plan.id] ?? [];
        if (superseded.length === 0) continue;
        await database.query(
          `
          UPDATE ee_usage_limit_profiles
          SET ${column} = $2, updated_at = NOW()
          WHERE key = $1 AND ${column} = ANY($3::bigint[])
          `,
          [seed.key, seedValueForColumn(seed, column), superseded],
        );
      }
    }
  },
};
