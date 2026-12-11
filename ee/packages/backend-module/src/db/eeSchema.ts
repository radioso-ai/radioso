import {
  type Generated,
  Kysely,
  PostgresDialect,
  type Transaction,
} from "kysely";
import type { Pool } from "pg";

/**
 * EE's self-contained Kysely schema + builder.
 *
 * This package owns its OWN Kysely instance and `EeDatabase` interface. It must
 * NOT import the OSS `DB` type or any OSS `kysely` internals — the EE/OSS
 * boundary forbids EE from reaching into `backend/src`. At runtime the OSS
 * `Database` is handed to EE's registration callbacks (typed locally as
 * `UsageLimitDatabasePort`); it exposes the underlying `pg.Pool`, and EE builds
 * its own `Kysely<EeDatabase>` on that pool via `createEeKysely`.
 *
 * The pool is OWNED by the OSS `Database` (it configures timeouts/lifecycle and
 * closes it). EE never owns or destroys the pool, so the Kysely instances built
 * here must never have `.destroy()` called on them.
 *
 * Column-type conventions (match the authoritative DDL in
 * `usageLimits/usageLimitMigrator.ts`):
 *   - TEXT / UUID / DATE  -> string
 *   - INTEGER             -> number
 *   - BIGINT              -> string (node-postgres returns int8 as string)
 *   - TIMESTAMPTZ         -> Date
 *   - DB-defaulted cols   -> Generated<...>
 *
 * The per-table row interfaces below are intentionally NOT exported: callers
 * outside this file reach columns through `EeDb`/`EeDatabase` (via Kysely's
 * `selectFrom`/`insertInto`/...), never by importing a table's row type
 * directly. Keep it that way — an unused `export` here is dead code the
 * lint:dead-code gate will flag.
 */

interface EeUsageLimitProfilesTable {
  key: string;
  display_name: string;
  monthly_answer_limit: number | null;
  stored_document_limit: number | null;
  stored_indexed_byte_limit: string | null;
  monthly_indexed_byte_limit: string | null;
  monthly_conversation_limit: number | null;
  replies_per_conversation: Generated<number>;
  public_chat_messages_per_minute: number | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

interface EeUsageLimitConversationRepliesTable {
  account_id: string;
  period_start: string;
  conversation_id: string;
  reply_count: Generated<number>;
  updated_at: Generated<Date>;
}

interface EeUsageLimitUnitCountersTable {
  account_id: string;
  period_start: string;
  used_tenths: Generated<number>;
  updated_at: Generated<Date>;
}

interface EeUsageLimitUnitKindCountersTable {
  account_id: string;
  period_start: string;
  kind: string;
  used_tenths: Generated<number>;
  updated_at: Generated<Date>;
}

interface EeUsageLimitVoiceSecondsTable {
  account_id: string;
  period_start: string;
  vendor_credential: "workspace" | "platform";
  seconds: Generated<number>;
  updated_at: Generated<Date>;
}

interface EeUsageLimitVoiceBalancesTable {
  account_id: string;
  balance_seconds: Generated<number>;
  ran_out_at: Date | null;
  ran_out_notified_at: Date | null;
  updated_at: Generated<Date>;
}

interface EeUsageLimitVoiceGrantsTable {
  account_id: string;
  reference: string;
  seconds: number;
  source: "purchase" | "auto_top_up" | "staff" | "refund";
  /** Seconds of the grant its payment has had back through refunds and disputes, as accounted so far. */
  refunded_seconds: Generated<number>;
  /** Seconds of the grant actually taken back: the refunded part that was still unspent. */
  reversed_seconds: Generated<number>;
  created_at: Generated<Date>;
}

interface EeUsageLimitCreditsTable {
  account_id: string;
  balance_tenths: Generated<number>;
  updated_at: Generated<Date>;
}

interface EeUsageLimitCreditGrantsTable {
  account_id: string;
  reference: string;
  conversations: number;
  /** Tenths of the grant its payment has had back through refunds and disputes, as accounted so far. */
  refunded_tenths: Generated<number>;
  /** Tenths of the grant actually taken back: the refunded part that was still unspent. */
  reversed_tenths: Generated<number>;
  created_at: Generated<Date>;
}

interface EeUsageLimitAlertsTable {
  account_id: string;
  period_start: string;
  level: "nearing_limit" | "limit_reached" | "grace_exhausted";
  created_at: Generated<Date>;
  sent_at: Date | null;
  outcome: "sent" | "no_recipients" | "superseded" | "failed" | null;
  attempts: Generated<number>;
  next_attempt_at: Generated<Date>;
  last_error_code: string | null;
  // JSONB -> unknown: `pg` parses/serializes it transparently (a plain object round-trips as
  // one), so there is no primitive column type to narrow to; callers cast at the boundary.
  email_snapshot: unknown;
}

interface EeUsageLimitAccountAssignmentsTable {
  account_id: string;
  profile_key: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

interface EeUsageLimitAnswerCountersTable {
  account_id: string;
  period_start: string;
  used_count: Generated<number>;
  updated_at: Generated<Date>;
}

interface EeUsageLimitDocumentReservationsTable {
  id: string;
  account_id: string;
  workspace_id: string;
  created_at: Generated<Date>;
  expires_at: Date;
}

interface EeUsageLimitStorageReservationsTable {
  id: string;
  account_id: string;
  workspace_id: string;
  bytes_reserved: string;
  created_at: Generated<Date>;
  expires_at: Date;
}

interface EeUsageLimitMonthlyIndexedByteCountersTable {
  account_id: string;
  period_start: string;
  used_bytes: Generated<string>;
  updated_at: Generated<Date>;
}

interface EeOrgCreationCountersTable {
  user_id: string;
  period_start: string;
  used_count: Generated<number>;
  updated_at: Generated<Date>;
}

interface EeOrgCreationOverridesTable {
  user_id: string;
  monthly_limit: number | null;
  updated_at: Generated<Date>;
}

interface EeBillingCustomersTable {
  account_id: string;
  stripe_customer_id: string;
  stripe_subscription_id: string | null;
  price_id: string | null;
  interval: string | null;
  status: Generated<string>;
  billing_email: string | null;
  current_period_end: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

interface EeBillingProcessedEventsTable {
  event_id: string;
  event_type: string;
  account_id: string | null;
  outcome: string;
  processed_at: Generated<Date>;
}

interface EeBillingAutoTopUpSettingsTable {
  account_id: string;
  pack: "conversations" | "voice_minutes";
  enabled: Generated<boolean>;
  max_packs_per_month: number;
  disabled_reason: "payment_failed" | "payment_disputed" | "payment_refunded" | null;
  disabled_at: Date | null;
  updated_by_user_id: string | null;
  updated_at: Generated<Date>;
}

interface EeBillingAutoTopUpsTable {
  id: string;
  account_id: string;
  pack: "conversations" | "voice_minutes";
  period_start: string;
  status: "pending" | "paid" | "failed";
  stripe_invoice_id: string | null;
  failure_code: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

interface EeStaffUsersTable {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  google_subject: string | null;
  role: "support_read" | "billing_write" | "owner";
  status: "active" | "disabled";
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  last_login_at: Date | null;
}

interface EeStaffSessionsTable {
  id: string;
  staff_id: string;
  session_token_hash: string;
  created_at: Generated<Date>;
  expires_at: Date;
  last_seen_at: Generated<Date>;
  revoked_at: Date | null;
}

/**
 * Shared (OSS-owned) tables this module only reads to resolve account scope, to
 * count stored documents / persisted assistant answers, and to estimate model
 * spend from the usage ledger. EE neither migrates nor writes these; the column
 * subset here is just what those reads touch.
 */
interface EeWorkspacesTable {
  id: string;
  account_id: string;
}

interface EeDocumentsTable {
  id: string;
  workspace_id: string;
  content_size_bytes: number | null;
  external_document_id: string | null;
  source_kind: string | null;
}

interface EeMessagesTable {
  id: string;
  workspace_id: string;
  role: string;
  created_at: Date;
}

interface EeAccountsTable {
  id: string;
  name: string;
  email: string;
  created_at: Date;
  updated_at: Date;
}

interface EeAccountMembershipsTable {
  account_id: string;
  user_id: string;
  role: string;
  status: string;
  created_at: Date;
}

interface EeUsersTable {
  id: string;
  email: string;
}

interface EeConversationsTable {
  id: string;
}

/** The usage ledger's token counts, read to estimate model spend. Prompts and completions are
 *  never stored here, so this read touches counts and model names only. */
interface EeUsageEventsTable {
  account_id: string | null;
  conversation_id: string | null;
  provider: string;
  model: string;
  input_tokens: string;
  output_tokens: string;
  status: string;
  usage_quality: string;
  occurred_at: Date;
}

export interface EeDatabase {
  ee_usage_limit_profiles: EeUsageLimitProfilesTable;
  ee_usage_limit_account_assignments: EeUsageLimitAccountAssignmentsTable;
  ee_usage_limit_answer_counters: EeUsageLimitAnswerCountersTable;
  ee_usage_limit_conversation_replies: EeUsageLimitConversationRepliesTable;
  ee_usage_limit_unit_counters: EeUsageLimitUnitCountersTable;
  ee_usage_limit_unit_kind_counters: EeUsageLimitUnitKindCountersTable;
  ee_usage_limit_voice_seconds: EeUsageLimitVoiceSecondsTable;
  ee_usage_limit_voice_balances: EeUsageLimitVoiceBalancesTable;
  ee_usage_limit_voice_grants: EeUsageLimitVoiceGrantsTable;
  ee_usage_limit_credits: EeUsageLimitCreditsTable;
  ee_usage_limit_credit_grants: EeUsageLimitCreditGrantsTable;
  ee_usage_limit_alerts: EeUsageLimitAlertsTable;
  ee_usage_limit_document_reservations: EeUsageLimitDocumentReservationsTable;
  ee_usage_limit_storage_reservations: EeUsageLimitStorageReservationsTable;
  ee_usage_limit_monthly_indexed_byte_counters: EeUsageLimitMonthlyIndexedByteCountersTable;
  ee_org_creation_counters: EeOrgCreationCountersTable;
  ee_org_creation_overrides: EeOrgCreationOverridesTable;
  ee_staff_users: EeStaffUsersTable;
  ee_staff_sessions: EeStaffSessionsTable;
  ee_billing_customers: EeBillingCustomersTable;
  ee_billing_processed_events: EeBillingProcessedEventsTable;
  ee_billing_auto_top_up_settings: EeBillingAutoTopUpSettingsTable;
  ee_billing_auto_top_ups: EeBillingAutoTopUpsTable;
  accounts: EeAccountsTable;
  account_memberships: EeAccountMembershipsTable;
  users: EeUsersTable;
  workspaces: EeWorkspacesTable;
  documents: EeDocumentsTable;
  messages: EeMessagesTable;
  conversations: EeConversationsTable;
  usage_events: EeUsageEventsTable;
}

export type EeDb = Kysely<EeDatabase> | Transaction<EeDatabase>;

/**
 * Memoize one Kysely instance per `pg.Pool`. Services/guards are constructed
 * multiple times (per request, per registration callback) against the same OSS
 * `Database` pool; building a fresh `Kysely` each time is wasteful, so reuse one
 * instance per pool. A `WeakMap` lets the entry be collected if the pool itself
 * is ever discarded.
 */
const kyselyByPool = new WeakMap<Pool, Kysely<EeDatabase>>();

export const createEeKysely = (pool: Pool): Kysely<EeDatabase> => {
  const existing = kyselyByPool.get(pool);
  if (existing) {
    return existing;
  }
  const instance = new Kysely<EeDatabase>({
    dialect: new PostgresDialect({ pool }),
  });
  kyselyByPool.set(pool, instance);
  return instance;
};
