-- Whose vendor account a voice connection, a call and a recording live on: the workspace's own
-- vendor key (`workspace`), or Radioso's own account at the vendor (`platform`), which Radioso
-- Cloud offers a workspace that stores no key of its own.
--
-- Connect decides it once, for the connection, and everything after reads it from the row: a
-- sync, a session start, the release of the vendor agent, a recording's play, and its deletion.
-- Saving or removing a workspace key never moves a connection; disconnecting and connecting again
-- does. A call keeps the account its session started on, and a recording the account its call ran
-- on, so a recording made under one account is read and deleted with that account's key alone.
--
-- Every row written before this migration ran on the workspace's own key.
ALTER TABLE agent_voice_runtime_connections
  ADD COLUMN vendor_credential TEXT NOT NULL DEFAULT 'workspace'
    CONSTRAINT agent_voice_runtime_connections_vendor_credential_check CHECK (vendor_credential IN ('workspace', 'platform'));

ALTER TABLE voice_sessions
  ADD COLUMN vendor_credential TEXT NOT NULL DEFAULT 'workspace'
    CONSTRAINT voice_sessions_vendor_credential_check CHECK (vendor_credential IN ('workspace', 'platform'));

-- A recording on Radioso's account needs no sealed key: the erasure job deletes it with Radioso's
-- key, read when it runs. A recording on the workspace's own key keeps the erasure's sealed key.
ALTER TABLE voice_recording_erasure_items
  ADD COLUMN vendor_credential TEXT NOT NULL DEFAULT 'workspace'
    CONSTRAINT voice_recording_erasure_items_vendor_credential_check CHECK (vendor_credential IN ('workspace', 'platform'));
