-- One row per voice call Radioso meters: how much of the call it has charged, and up to when. The
-- vendor bills a call from connect to hang-up, but Radioso sees a call only at its caller turns, so
-- each turn advances the meter to its own time and charges the span since the last one; the first
-- turn of a session Radioso started charges from that start, because the greeting plays before
-- the caller speaks. Charged milliseconds are kept exact and the call is charged in whole seconds
-- of the running total, so rounding never adds up across turns. `last_charged_seconds` is the
-- charge the latest advance made, which the upsert that made it returns.
--
-- The vendor credential the call runs on is fixed when the meter starts: a call on the workspace's
-- own vendor key, or one on Radioso's vendor account.
--
-- The row names the call, never its conversation or visitor: voice_sessions maps the session to
-- its conversation. It goes with its workspace or its agent, with its voice session when an erasure
-- removes that, and once it has sat idle past the gap cap, a few at each of its agent's session
-- starts (agent_id, metered_until).
CREATE TABLE voice_call_meters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  vendor TEXT NOT NULL CHECK (length(vendor) BETWEEN 1 AND 64),
  session_key TEXT NOT NULL CHECK (length(session_key) BETWEEN 1 AND 256),
  vendor_credential TEXT NOT NULL CHECK (vendor_credential IN ('workspace', 'platform')),
  started_at TIMESTAMPTZ NOT NULL,
  metered_until TIMESTAMPTZ NOT NULL,
  metered_ms BIGINT NOT NULL DEFAULT 0 CHECK (metered_ms >= 0),
  last_charged_seconds INTEGER NOT NULL DEFAULT 0 CHECK (last_charged_seconds >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT voice_call_meters_agent_vendor_session_key_uniq UNIQUE (agent_id, vendor, session_key)
);

CREATE INDEX voice_call_meters_workspace_id_idx ON voice_call_meters (workspace_id);
CREATE INDEX voice_call_meters_agent_metered_until_idx ON voice_call_meters (agent_id, metered_until);
