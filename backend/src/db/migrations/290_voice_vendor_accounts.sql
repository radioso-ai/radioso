-- Whose vendor account a voice session's call runs on, which decides who pays the vendor for it:
-- the workspace's own vendor key (`workspace`), or Radioso's own account (`platform`), whose calls
-- the account pays for from its prepaid voice minutes. The call's meter takes it from the session
-- at its first advance and keeps it for the rest of the call.
--
-- Every session written before this migration ran on the workspace's own key.
ALTER TABLE voice_sessions
  ADD COLUMN vendor_credential TEXT NOT NULL DEFAULT 'workspace'
    CONSTRAINT voice_sessions_vendor_credential_check CHECK (vendor_credential IN ('workspace', 'platform'));
