-- The page an uploaded PDF's picture is painted on, so a document's detail names it ("Page 7") and
-- its reading places the picture on its page. A PDF's stored text marks its pages only when its
-- pages were read, so the page is recorded when the images job reads the file. Null for every other
-- image, and for a PDF picture recorded before this column until its document is processed again.
--
-- Locks: ACCESS EXCLUSIVE on document_images while the column is added and its check reads the
-- rows, every one of them null. The table holds a few rows per document; a retry is safe.
SET LOCAL lock_timeout = '3s';

ALTER TABLE document_images
  ADD COLUMN IF NOT EXISTS page_number integer CHECK (page_number > 0);
