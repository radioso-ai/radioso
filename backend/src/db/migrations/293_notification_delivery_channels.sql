-- The delivery log gains a second channel. A notice's webhook that is posted now leaves a row
-- beside its email rows, so "did the hand-off go out?" can be answered from one log. A notice the
-- conversation's dispatch cap stops posts nothing, and leaves no webhook row.
--
-- A webhook row names only the webhook URL's host, lowercased. The URL is the webhook's signing
-- secret and never reaches the log. A notice has at most one webhook row; email rows keep
-- UNIQUE (request_id, recipient_email).
--
-- Shapes for a notice that has no conversation: `conversation_id` and `recipient_email` become
-- nullable, and the kind `test` and the `received_at` column exist for a test notice, which holds
-- an operator's own address and no visitor data. Only a `test` row may have no conversation, so a
-- real notice still follows its conversation's erasure through ON DELETE CASCADE. Nothing writes
-- `test` rows or `received_at` yet.
--
-- Locks. The file is one transaction, so the first ALTER takes ACCESS EXCLUSIVE on
-- notification_deliveries and holds it until the commit, through the checks' scan of the existing
-- rows and the index build. The table is small and append-mostly, so that is brief. The lock
-- timeout bounds only the wait for the lock, not the time it is held; a deploy that hits it rolls
-- back and a retry is safe.
SET LOCAL lock_timeout = '3s';

ALTER TABLE notification_deliveries
  ADD COLUMN channel TEXT NOT NULL DEFAULT 'email',
  ADD COLUMN webhook_host TEXT,
  ADD COLUMN received_at TIMESTAMPTZ,
  ALTER COLUMN recipient_email DROP NOT NULL,
  ALTER COLUMN conversation_id DROP NOT NULL,
  DROP CONSTRAINT notification_deliveries_kind_check,
  ADD CONSTRAINT notification_deliveries_kind_check
    CHECK (kind IN ('contact_request', 'approval', 'handoff', 'completion', 'test')),
  ADD CONSTRAINT notification_deliveries_channel_check
    CHECK (channel IN ('email', 'webhook')),
  ADD CONSTRAINT notification_deliveries_channel_address_check
    CHECK ((channel = 'email') = (recipient_email IS NOT NULL)
       AND (channel = 'webhook') = (webhook_host IS NOT NULL)
       AND (webhook_host IS NULL OR (webhook_host = lower(webhook_host) AND length(webhook_host) <= 253))),
  ADD CONSTRAINT notification_deliveries_conversation_check
    CHECK (kind = 'test' OR conversation_id IS NOT NULL);

CREATE UNIQUE INDEX notification_deliveries_request_webhook_key
  ON notification_deliveries (request_id) WHERE channel = 'webhook';
