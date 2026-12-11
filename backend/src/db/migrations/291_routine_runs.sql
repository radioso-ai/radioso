-- One row per routine run, keyed by its execution id, kept after the run's routine_states row goes
-- (#2031). A conversation keeps one routine state, which the next run overwrites and which expires,
-- so this is where a run's start, the steps it walked and how it ended are kept for reporting.
--
-- The turn that starts a run opens its row in the turn's transaction: where it ran (the
-- conversation's channel and the agent revision it is pinned to, none for a legacy conversation),
-- how it started, and whether the conversation had already closed a run of the routine. Each later
-- turn writes the step path (step ids, never a slot value); the turn that ends the run closes it
-- with its outcome and last step. A run whose state goes while it is still open closes as
-- `abandoned`: the retention sweep closes it at its state row's last update, and a turn that writes
-- another run's state, or clears it, closes it at the run's last move. `abandoned` is provisional: a
-- turn that loaded the run before then and commits after reopens it, or closes it with its ending.
-- A `resume_existing` re-entry reopens the run under its execution id. Test probes record no run.
--
-- The row goes with its conversation.
--
-- Locks: one new table, whose foreign keys take SHARE ROW EXCLUSIVE on conversations and
-- agent_revisions for the instant it is created. The wait is bounded; a retry is safe.
SET LOCAL lock_timeout = '3s';

CREATE TABLE routine_runs (
  execution_id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  channel TEXT,
  routine_id TEXT NOT NULL,
  agent_revision_id UUID REFERENCES agent_revisions(id) ON DELETE SET NULL,
  start_source TEXT NOT NULL
    CONSTRAINT routine_runs_start_source_check
    CHECK (start_source IN ('visitor_request', 'no_answer', 'clarification_pick', 'direct_invocation')),
  repeat BOOLEAN NOT NULL DEFAULT FALSE,
  path TEXT[] NOT NULL DEFAULT '{}',
  last_step_id TEXT,
  outcome TEXT
    CONSTRAINT routine_runs_outcome_check
    CHECK (outcome IN ('complete', 'handoff', 'action', 'stuck', 'consent_declined', 'abandoned')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT routine_runs_closed_with_outcome_check CHECK ((ended_at IS NULL) = (outcome IS NULL))
);

-- A conversation's runs of a routine: whether a new run repeats one, and the cascade.
CREATE INDEX routine_runs_conversation_routine_idx ON routine_runs (conversation_id, routine_id);
-- A workspace's runs by when they started, for reporting over a period.
CREATE INDEX routine_runs_workspace_started_idx ON routine_runs (workspace_id, started_at);
-- The revision's runs, for the SET NULL when a revision goes.
CREATE INDEX routine_runs_agent_revision_idx ON routine_runs (agent_revision_id) WHERE agent_revision_id IS NOT NULL;
