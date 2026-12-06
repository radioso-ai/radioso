-- Audience Pulse share links: an operator publishes the latest saved report as a sanitised,
-- read-only snapshot behind a secret link. The snapshot is copied at creation, so a later refresh,
-- dismissal or erasure never changes what a link shows, and it holds only counts, topic titles the
-- census already privacy-audited, and at most one reviewed summary. No conversation, message or
-- visitor text is stored here, so conversation erasure has nothing in this table to remove. A link
-- ends by expiring, by revocation, or with its workspace.
--
-- The token itself is never stored: token_hash is its SHA-256 and token_hint its last four
-- characters, which the operator list shows to tell links apart.
--
-- Locks: one new table, whose foreign keys take SHARE ROW EXCLUSIVE on workspaces, users and
-- agents for the instant it is created. The wait is bounded; a retry is safe.
SET LOCAL lock_timeout = '3s';

CREATE TABLE audience_pulse_shares (
  id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_hint TEXT NOT NULL CHECK (char_length(token_hint) = 4),
  -- The default agent whose name and logo brand the page; the link outlives the agent.
  brand_agent_id UUID REFERENCES agents(id) ON DELETE SET NULL,
  snapshot JSONB NOT NULL,
  report_generated_at TIMESTAMPTZ NOT NULL,
  summary_included BOOLEAN NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  view_count INTEGER NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  last_viewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at > created_at)
);

-- The operator list and the per-workspace cap read a workspace's live links, newest first.
CREATE INDEX audience_pulse_shares_workspace_live_idx
  ON audience_pulse_shares (workspace_id, created_at DESC)
  WHERE revoked_at IS NULL;

-- Deleting a user or an agent clears the referencing column without scanning the table.
CREATE INDEX audience_pulse_shares_created_by_idx
  ON audience_pulse_shares (created_by_user_id)
  WHERE created_by_user_id IS NOT NULL;
CREATE INDEX audience_pulse_shares_brand_agent_idx
  ON audience_pulse_shares (brand_agent_id)
  WHERE brand_agent_id IS NOT NULL;
