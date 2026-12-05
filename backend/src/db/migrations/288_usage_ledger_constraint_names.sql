-- Migration 067 renamed the ee_usage_* ledger tables and their indexes to the OSS names but left
-- their constraints (primary keys, unique keys, foreign keys) under the old ee_ prefix. Databases
-- that predate 067 therefore name the link foreign keys ee_usage_events_conversation_id_fkey and so
-- on, while fresh databases name them usage_events_conversation_id_fkey. The usage recorder drops a
-- stale conversation/message/document link by the canonical constraint name, so on the older
-- databases the fallback never matched and the event was lost.
--
-- Rename every ee_-prefixed constraint on the three ledger tables to its canonical name. Fresh
-- databases have none, so this is a no-op there; a constraint is skipped if its canonical name is
-- already taken, which also makes re-running it safe.
-- Locks. RENAME CONSTRAINT takes ACCESS EXCLUSIVE and every usage insert queues behind it, so give
-- up after 3s instead of waiting behind an open transaction (the runner disables lock_timeout).
SET LOCAL lock_timeout = '3s';

DO $$
DECLARE
  legacy RECORD;
  canonical TEXT;
BEGIN
  FOR legacy IN
    SELECT con.conname, con.conrelid AS table_oid, con.conrelid::regclass::TEXT AS table_name
    FROM pg_constraint con
    WHERE con.conrelid IN (
      to_regclass('usage_events'),
      to_regclass('embedding_usage_items'),
      to_regclass('usage_daily_rollups')
    )
      AND con.conname LIKE 'ee\_%'
  LOOP
    canonical := substr(legacy.conname, 4);
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint other
      WHERE other.conname = canonical AND other.conrelid = legacy.table_oid
    ) AND NOT EXISTS (
      SELECT 1 FROM pg_class relation
      WHERE relation.relname = canonical
        AND relation.relnamespace = (SELECT relnamespace FROM pg_class WHERE oid = legacy.table_oid)
    ) THEN
      EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', legacy.table_name, legacy.conname, canonical);
    END IF;
  END LOOP;
END
$$;
