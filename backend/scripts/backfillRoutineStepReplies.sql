-- Marks the visitor messages a routine took as a field's value before chat turns marked them
-- (#2029), so Audience Pulse counts the previous period on the same rule as the current one.
--
-- A message is marked when a successful `chat.answer` or `chat.suspended` audit event names it as
-- `userMessageId` and the turn it records took it as a routine step's reply: its
-- `turnTrace.spine.stages` hold an applied `routine_resume` or `routine_slot_correction` stage, its
-- `answerOutcome` is `non_retrieval_response`, its reply cites nothing (`citationCount` 0), no
-- `answer_coverage_head` stage assessed an answer, and no `routine_step_lookup` stage searched for
-- the visitor's own question. A turn whose lookup was for the step (`askedBy` `step`) is marked
-- whatever its outcome and citations. It is the rule `isRoutineStepReplyTurn` (backend/src/modules/chat/services/routines/
-- visitorMessageMarks.ts) applies when a turn commits. A marked message's facets are deleted, as
-- the turn's commit deletes them.
--
-- A read-only session is a dry run: it prints the counts and writes nothing. The db-support job
-- runs read-only unless given `--write`. The run prints counts only, never a message.
--
-- Settings, each optional:
--   radioso_backfill.days          how many days of audit events to read; 61 when unset
--   radioso_backfill.workspace_id  one workspace's id; every workspace when unset
-- Set one with a line above the block, such as `SET radioso_backfill.workspace_id = '<uuid>';`,
-- or with PGOPTIONS, such as `PGOPTIONS='-c radioso_backfill.days=90'`. The db-support job sets its
-- own PGOPTIONS, so there only a `SET` line in a copy of this file takes effect.
--
-- The block runs as one transaction: it marks every message it finds or none.
--
-- Running it again marks nothing new: a marked message is counted as already marked.

DO $backfill$
DECLARE
  window_days integer := coalesce(nullif(current_setting('radioso_backfill.days', true), ''), '61')::integer;
  only_workspace uuid := nullif(current_setting('radioso_backfill.workspace_id', true), '')::uuid;
  dry_run boolean := current_setting('transaction_read_only') = 'on';
  reply_ids uuid[];
  unmarked_ids uuid[];
  facet_count bigint;
BEGIN
  IF window_days <= 0 THEN
    RAISE EXCEPTION 'radioso_backfill.days must be a positive number of days, got %', window_days;
  END IF;

  WITH turns AS (
    SELECT
      a.workspace_id,
      CASE
        WHEN a.metadata_json ->> 'userMessageId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN (a.metadata_json ->> 'userMessageId')::uuid
      END AS message_id,
      a.metadata_json #> '{turnTrace,spine,stages}' AS stages,
      a.metadata_json ->> 'answerOutcome' = 'non_retrieval_response'
        AND coalesce(a.metadata_json -> 'citationCount', '0'::jsonb) = '0'::jsonb AS answered_nothing
    FROM audit_events a
    WHERE a.event_type IN ('chat.answer', 'chat.suspended')
      AND a.event_status = 'success'
      AND a.created_at >= now() - make_interval(days => window_days)
      AND (only_workspace IS NULL OR a.workspace_id = only_workspace)
  ),
  step_replies AS (
    SELECT DISTINCT m.id, m.metadata_json @> '{"routineStepReply": true}'::jsonb AS marked
    FROM turns t
    JOIN messages m ON m.id = t.message_id AND m.workspace_id = t.workspace_id AND m.role = 'user'
    WHERE (t.stages @> '[{"kind": "routine_resume", "status": "applied"}]'::jsonb
        OR t.stages @> '[{"kind": "routine_slot_correction", "status": "applied"}]'::jsonb)
      AND NOT t.stages @> '[{"kind": "answer_coverage_head", "outputs": {"availability": "assessed"}}]'::jsonb
      AND NOT t.stages @> '[{"kind": "routine_step_lookup", "outputs": {"askedBy": "visitor"}}]'::jsonb
      AND (t.answered_nothing
        OR t.stages @> '[{"kind": "routine_step_lookup", "outputs": {"askedBy": "step"}}]'::jsonb)
  )
  SELECT
    coalesce(array_agg(id), '{}'),
    coalesce(array_agg(id) FILTER (WHERE NOT marked), '{}')
  INTO reply_ids, unmarked_ids
  FROM step_replies;

  SELECT count(*) INTO facet_count FROM message_facets WHERE message_id = ANY (reply_ids);

  IF dry_run THEN
    RAISE NOTICE 'routine step replies: % to mark, % already marked; facets: % to delete; dry run, nothing written',
      cardinality(unmarked_ids), cardinality(reply_ids) - cardinality(unmarked_ids), facet_count;
    RETURN;
  END IF;

  UPDATE messages
  SET metadata_json = metadata_json || '{"routineStepReply": true}'::jsonb
  WHERE id = ANY (unmarked_ids);
  DELETE FROM message_facets WHERE message_id = ANY (reply_ids);

  RAISE NOTICE 'routine step replies: % marked, % already marked; facets: % deleted',
    cardinality(unmarked_ids), cardinality(reply_ids) - cardinality(unmarked_ids), facet_count;
END
$backfill$;
