-- Reading tables and figures in PDF pages (#1935).
--
-- * ingestion_settings.pdf_page_reading_enabled: the workspace switch, on by default.
-- * documents.page_reading: what reading the pages of the document's current revision did (pages
--   read, failed, left to their text layer). Null when the stage did not run for the revision.
-- * document_page_readings: one row per page a model read, keyed by what was read (the file, the
--   page, the model and the prompt), so a run the worker's time budget cut short resumes where it
--   stopped and a reprocess of an unchanged file does not pay for its pages again. A failed page is
--   kept for the revision it failed on only, so the next revision tries it again.
--
-- Locks: ACCESS EXCLUSIVE on ingestion_settings and documents for the instant each column is added
-- (a nullable column, and a constant default, change only the catalog).
SET LOCAL lock_timeout = '3s';

ALTER TABLE ingestion_settings
  ADD COLUMN IF NOT EXISTS pdf_page_reading_enabled boolean NOT NULL DEFAULT true;

ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS page_reading jsonb;

CREATE TABLE IF NOT EXISTS document_page_readings (
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  page_number integer NOT NULL CHECK (page_number > 0),
  input_key text NOT NULL CHECK (char_length(input_key) = 64),
  outcome text NOT NULL CHECK (outcome IN ('read', 'failed')),
  document_revision integer NOT NULL,
  blocks jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, page_number)
);
