-- What a turn's skills returned that its reply told the visitor (#2045), such as a ticket number:
-- a JSON list of {skillName, output, value}, on the reply's own row. A later answer reads it as
-- something the conversation records, so "what was my reference number again?" is answered.
--
-- On the message, so it follows the message everywhere: it commits with the reply, goes with the
-- conversation's erasure and retention through the row, is cleared when a consent withdrawal
-- withholds the message, and is exported with the transcript. Null when a reply told nothing.
--
-- Locks. A nullable column with no default changes only the catalog, so ACCESS EXCLUSIVE on
-- messages is held for the commit alone. The timeout bounds the wait for that lock; a deploy that
-- hits it rolls back and a retry is safe.
SET LOCAL lock_timeout = '3s';

ALTER TABLE messages ADD COLUMN action_results JSONB;
