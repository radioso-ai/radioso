-- What a voice session remembers between its requests, for every instance that serves it (#1508).
--
-- A voice runtime's requests carry no cookie affinity, so the requests of one call land on whichever
-- backend instance the load balancer picks. Each instance keeps its own requests in memory and stays
-- exact for them; this row is how the instances see each other's: which request of the session is
-- the newest, the last bridge line spoken, and the last exchange a re-request may hear again or
-- report as interrupted. A `NOTIFY` on `radioso_voice_sessions` wakes the instance running a request
-- another instance's newer request overtook; the row stays the truth.
--
-- Every write locks the session's row, so arrivals, settles and bridge records of one session are
-- ordered here, and `arrivals` (the session's own counter, drawn under that lock) numbers its
-- requests in arrival order across instances. An arrival whose statement reached the database
-- after another instance registered a request that arrived later is refused, so a slow statement
-- never overtakes a newer request. A row recreated after it was deleted gets a new `id`, which
-- notices carry, so a restarted count never names another incarnation's request.
--
-- Retention. Times are the writing instance's epoch milliseconds (`touched_at` the same instant as a
-- timestamp). A session idle for longer than the replay window with nothing in flight forgets its
-- exchange at its next arrival, and settles delete forgotten rows a batch at a time. A request in
-- `requests` stops counting as in flight five minutes after it arrived, well past the turn limit and
-- the post-disconnect ceiling, so a crashed instance's entry lapses. The conversation retention sweep
-- deletes a row untouched for five minutes with nothing in flight. The row holds a copy of the
-- agent's reply and a digest of the caller's words that a short phrase can be guessed from, so it
-- goes with its conversation, with its call's voice session when that is erased, and with its agent
-- or workspace.
--
-- Locks. Creating the foreign keys takes SHARE ROW EXCLUSIVE on `workspaces`, `agents` and
-- `conversations` until this file commits; the table is new and empty, so the hold is short. The
-- wait for the locks is bounded to three seconds, because writes queue behind a waiting lock; a
-- deploy that hits the bound rolls back and a retry is safe.
--
-- Rollback is app-only: the previous release neither reads nor writes this table, and an instance
-- that cannot reach it runs its voice turns on its own memory.
SET LOCAL lock_timeout = '3s';

CREATE TABLE voice_session_memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  vendor TEXT NOT NULL CHECK (length(vendor) BETWEEN 1 AND 64),
  session_key TEXT NOT NULL CHECK (length(session_key) BETWEEN 1 AND 256),
  -- How many requests of the session have arrived; the newest request's number.
  arrivals BIGINT NOT NULL CHECK (arrivals > 0),
  touched_at TIMESTAMPTZ NOT NULL,
  -- When the session's newest request arrived, by the clock of the instance running it, and which
  -- instance that is. A request of another instance that arrived earlier by its own clock is
  -- refused rather than numbered: its statement reached the database late, after a newer request.
  last_arrival_at_ms BIGINT NOT NULL,
  last_arrival_instance TEXT NOT NULL CHECK (length(last_arrival_instance) BETWEEN 1 AND 128),
  -- The session's requests in flight, by number: the instance running each and when it arrived.
  -- Every request below `arrivals` was overtaken by a newer one. A request leaves when it settles.
  requests JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(requests) = 'object'),
  -- The last bridge line spoken in the session: whose request spoke it, on which instance, when,
  -- and whether that request lost its caller before its outcome (null until it settles).
  last_bridge_sequence BIGINT,
  last_bridge_instance TEXT CHECK (length(last_bridge_instance) BETWEEN 1 AND 128),
  last_bridge_at_ms BIGINT,
  last_bridge_cut_off BOOLEAN,
  -- The newest exchange whose user message the conversation keeps: the stored reply and what was
  -- spoken of it, with a SHA-256 digest of the caller's utterance that re-requests are compared by.
  last_exchange_sequence BIGINT,
  last_exchange_conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE,
  last_exchange JSONB,
  -- Where the note of the exchange's interruption stands, so it is recorded once whichever instance
  -- the report reaches. A `pending` claim names its holder and lapses after a minute.
  last_exchange_note TEXT NOT NULL DEFAULT 'none' CHECK (last_exchange_note IN ('none', 'pending', 'recorded')),
  last_exchange_note_claim UUID,
  last_exchange_note_claimed_at TIMESTAMPTZ,
  CONSTRAINT voice_session_memories_session_uniq UNIQUE (agent_id, vendor, session_key),
  CONSTRAINT voice_session_memories_bridge_whole CHECK (
    (last_bridge_sequence IS NULL) = (last_bridge_at_ms IS NULL)
    AND (last_bridge_sequence IS NULL) = (last_bridge_instance IS NULL)
  ),
  CONSTRAINT voice_session_memories_exchange_whole CHECK (
    (last_exchange_sequence IS NULL) = (last_exchange IS NULL)
    AND (last_exchange_sequence IS NULL) = (last_exchange_conversation_id IS NULL)
  ),
  CONSTRAINT voice_session_memories_note_claim_whole CHECK (
    (last_exchange_note = 'pending') = (last_exchange_note_claim IS NOT NULL)
    AND (last_exchange_note_claim IS NULL) = (last_exchange_note_claimed_at IS NULL)
  )
);

CREATE INDEX voice_session_memories_touched_at_idx ON voice_session_memories (touched_at);
CREATE INDEX voice_session_memories_workspace_id_idx ON voice_session_memories (workspace_id);
CREATE INDEX voice_session_memories_last_exchange_conversation_id_idx
  ON voice_session_memories (last_exchange_conversation_id);
