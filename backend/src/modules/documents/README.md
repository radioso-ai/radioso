# Documents Module

Documents owns document records, upload/import flows, source content,
processing jobs, storage ports, worker execution, and document search history
support.

For the broader repository map, see
[`docs/architecture/code-map.md`](../../../../docs/architecture/code-map.md).

## Boundaries

Documents knows about persisted documents, source metadata, storage adapters,
processing state, job dispatch, parsing inputs, and worker recovery.

Documents should not own retrieval ranking policy, assistant persona, chat
session behavior, frontend presentation rules, or embedding provider/model
selection. Embedding-only profile jobs carry an opaque durable space ID and
workspace generation; Embedding Profiles resolves that pin to provider-owned
generation details.

Chunk persistence belongs to Documents because chunks are canonical document
records. Vector-specific write details are delegated through the retrieval-owned
chunk vector storage/vector-index adapter so Documents does not own vector index
behavior. Search-time hydration of ranked vector candidates also goes back
through canonical chunk storage before chunks are used by retrieval.

## Public Surfaces

- `contracts/`: document records, repository ports, storage ports, queue ports,
  and history DTOs shared outside the module.
- `composition.ts`: storage, dispatcher, and module wiring for application
  composition, including the exported `DocumentSourceRecrawlService`.
- `historySupport.ts`: narrow support surface for chat history presentation.
- `public.ts`: document rules other modules validate against, including
  `documentMetadataRecordSchema` — the scalar map and 16 KB ceiling every writer
  of document metadata honours, whether it arrives over HTTP or from an applied
  operator-copilot proposal — and `domain/documentRequestFields.ts`'s
  `documentRetrievalUpdateFieldsSchema` and `inlineDocumentFieldsSchema`, the
  shared field definitions the REST document routes
  (`app/http/routes/documentRouteSchemas.ts`) and the operator-copilot document
  proposal tools (`operatorCopilot/tools/documentProposals.ts`) both build their
  own request shape on top of, so the two surfaces cannot silently drift apart
  on a field name.

Production code outside this module should prefer these entry points over direct
imports from `services/` or `infra/`.

## Read First

- `services/documentIngestionService.ts`: upload and ingestion entry point.
- `services/documentImportService.ts`: import flows and source metadata.
- `services/documentSourceRecrawlService.ts`: validates a stored website source,
  resolves its persisted crawl configuration, and queues the recrawl shared by
  HTTP and operator-copilot callers.
- `services/documentProcessingService.ts`: processing orchestration.
- `domain/enrichment/generatedTagOwnership.ts`: who owns a metadata tag —
  extraction or the operator, built-in `dateFrom`/`dateTo` included — what a
  new revision projects onto its chunks, what an enrichment run and a manual
  metadata write may do to a tag, and the provenance the document API
  publishes.
  Processing and enrichment services call into it; they never decide tag
  ownership themselves.
- `services/documentEnrichmentService.ts`: one extraction run — the output
  schema, the single retry on a reply it cannot use (unreadable, cut off, or a
  dated reply with every fact dropped), and applying what the reply holds.
  Provider errors are left to the adapters' own transport retries. It asks the model through the
  `domain/enrichment/enrichmentGateway.ts` port; the adapter that implements it
  over the inference pipeline is `infra/modelDocumentEnrichmentGateway.ts`.
  Each run ends in one coded `DocumentEnrichmentRunOutcome`, which the
  processing service logs, audits, and emits as the
  `document.worker.enrichment_completed` telemetry event.
- `domain/enrichment/enrichmentReplyStore.ts`: the request fingerprint (which
  folds in the gateway's `requestProfile`) and the port for a document's last
  usable reply. A run whose request matches the stored fingerprint applies that
  reply without a model call, unless its job carries `refreshDocumentEnrichment`
  (single-document reprocess only). Saves and clears match the revision the run
  read; the adapter is `db/repositories/documentEnrichmentReplyRepository.ts`
  (`documents.enrichment_reply`), and `DocumentRepository` writes that change a
  document's title or text clear the column.
- `domain/enrichment/factQuoteLocation.ts`: places each extracted date by the
  text the model quoted, in the body offsets chunks use. A date that cannot be
  placed is dropped and counted, never fatal.
- `services/embeddingProfileJobService.ts`: resumable, generation-fenced
  embedding-only work that cannot mutate document or canonical chunk state.
- `services/documentProcessingWorker.ts`: worker runtime behavior.
- `infra/chunkRepository.ts`: canonical chunk persistence adapter.
- `infra/documentImageRepository.ts` (contracts in `contracts/documentImages.ts`):
  the `document_images` rows, the pictures a document's content carries. A
  `primary` image is the one its metadata names; an `inline` one sits in its text,
  anchored to a chunk. A row is `pending` until its renditions, re-encoded at each
  of `DOCUMENT_IMAGE_RENDITION_WIDTHS`, are written, then `stored`; `skipped` is
  one capture will not keep. `listForDocument` lists a pending row met once 50
  stored ones come before it as `over_limit` (`listedImageStatuses`), so a
  listed `pending` is always one capture will fetch. Only stored rows of a live
  document are read.
  `listStoredForEvidence` gives retrieval the stored images of an answer's
  documents and chunks, with how many documents in the workspace share each
  primary, never where the bytes live; `findServable` gives the public image
  route the stored rendition at a width. Rows own their objects' paths.
- `services/documentJobMessage.ts`: durable job message shape.
- `services/documentJobDispatcher.ts` and `services/documentJobConsumer.ts`:
  dispatch and consume ports.

## Queue And Worker Model

The PostgreSQL job table is authoritative for status, retries, leases, and
recovery. Queue integrations such as AMQP or Cloud Tasks are wake-up mechanisms
around durable jobs, not the source of truth. Keep retry semantics aligned with
the job table and `available_at`.

When changing worker payloads or dispatch behavior, review message queue docs,
contract tests, and worker recovery tests.

Job kinds: `vectorize` makes a revision queryable; `enrich` and `images` are
its follow-ups, claimed after vectorize and embedding-profile work and never
touching the document's status. A follow-up is created through
`ensureFollowUpJob`, once per revision and kind; an `images` job that finished
is queued again when the content names new images, and one whose capture
answers `retry` goes back to the queue after the retry delay, within the job's
three attempts. The message payload stays `{ jobId }`: the worker reads the
kind from the row.

A vectorize job's terminal write records its revision's workspace event in the
same transaction: `document.processed` when the job completes, from the normal
run, the startup reconcile, or the recovery that finds the revision already
published, and `document.failed`, with the job's error code and never its
message, when the job fails the document. Every terminal write in
`db/repositories/documentProcessingJobOutcomes.ts` is fenced on the caller's
claim (`status = 'processing'` and the `attempt_count` it claimed), so a run
that lost its lease ends nothing, and an event is recorded only when the fence
hits. `document.processed:{documentId}:{revision}` keys one completion per
revision; `document.failed:{documentId}:{revision}:{attemptCount}` keys one per
failed attempt, so a revision a credential fix queues again records its next
failure too. `services/documentWorkspaceEvents.ts` builds the events, and the
worker wakes event subscription delivery once one has committed. Deleting
documents (by id, by source, or a sync's prune) removes their events in the same
transaction through the `DocumentEventEraser` the composition hands
`DocumentRepository`, because a title can name a person.

## Document Images

Ingestion records the images a document's content names; the worker captures them.

- `DocumentIngestionPort.ingest({ images })` takes candidates by address: a
  website page's metadata picture and the images in its main content, a
  WordPress featured image. `domain/documentImageCandidates.ts` keeps valid
  http(s) addresses once each, at most 3 primary and 24 inline addresses
  (for a page, a connector's document or an uploaded Markdown file; an
  uploaded file's own pictures count apart, up to `MAX_FILE_IMAGES`, 100),
  and moves each
  inline image's offset from the ingested text into the stored text the chunks
  index. `images` absent leaves a document's images alone; an empty list says
  the content names none.
- An uploaded DOCX, PDF or Markdown file names its pictures in the `images`
  job instead: `services/uploadedFileImages.ts` reads the stored upload through
  `@radioso/document-parser`'s `extractDocumentImages` (bounded: 100
  pictures, 200 PDF images decoded, 45 seconds) and records them through the
  same `DocumentImageCandidateWriter`; a read a budget cut short passes
  `complete: false`, so it releases none of the rows past the cut. The read
  lists every picture it reaches by the SHA-256 of its bytes and holds the
  bytes only of the ones the document has not stored or skipped
  (`knownImages`), in reading order, until 32 MB are held (the first one
  still wanted whatever its size); a picture it listed past that has no bytes
  this run (outcome `deferred`, not counted) and waits for the next, and one
  it never reached, the file unreadable or the read cut short, is
  `unreachable`. A PDF is read in two passes: it lists every page first, then
  reads again only the pages of the pictures it holds, so a picture painted
  on many pages, which the read leaves out, never spends the budget; listing
  leaves a quarter of the 45 seconds to holding. That keeps a 10 MB PDF of
  50 photographs within a 512 MB worker. An embedded picture's source key is
  `embedded:<sha256 of its bytes>` (`embeddedImageSource`); only this reader may
  name one (`placeDocumentImages({ embedded: true })`), and capture takes its
  bytes from the file it read rather than a fetch. Markdown's linked images
  keep their address and are fetched like a page's. Only the WebP copies are
  written; the upload stays the one copy of the original bytes.
- `services/documentImageCaptureQueue.ts` records them through the
  `DocumentImageCandidateWriter`: a new address becomes a `pending` row, a kept
  one takes its new place, and one the content no longer names is released.
  It queues the `images` job after a vectorize job publishes a revision of a
  document that names any image or of an upload whose type carries pictures
  (`uploadedImageSource`), and at once when an unchanged page names a new
  one or still has one it keeps pending (`hasPendingKeptImage`: the first
  `MAX_STORED_IMAGES_PER_DOCUMENT` that are not skipped), so a timeout, a busy
  codec or a spent budget is retried on the next sync.
  For an upload whose type carries pictures, each published revision first
  puts its skipped images back to `pending` (`resetSkipped`), so a reprocess
  judges them again; a page's skipped images stay skipped.
- `services/documentImageCaptureService.ts` runs the `images` job: for an
  upload it first records the file's pictures, then it fetches each image
  through `fetchPublicBytes` (public addresses only, every redirect re-checked,
  8 seconds, 15 MB), conditionally with the stored entity tag, or takes an
  embedded one's bytes from the file (a file it could not read leaves them
  as they are, outcome `unreachable`),
  re-encodes it through `shared/infra/images` (`infra/documentImageCodec.ts`),
  stores the WebP copies as `document-image-<id>-w<width>` under the
  workspace's documents folder, and anchors an inline image to the chunk whose
  offsets hold it. Images under 200 px on the short side, unreadable types and
  refused addresses are `skipped`; a timeout leaves the row `pending`. A
  stored embedded picture is reused without its bytes, since its key is their
  hash. A document keeps at most `MAX_STORED_IMAGES_PER_DOCUMENT` (50)
  images: walking them in document order, capture fetches an image while
  fewer than 50 are stored, and leaves every one after that `pending` and
  unfetched (outcome `over_limit`, counted on every run), until one of the 50
  is released or skipped. `imageLimitWalk` in
  `domain/documentImageCandidates.ts` is that walk, one image at a time as
  capture settles them; `imageLimitPlaces` walks a whole list for
  `hasPendingKeptImage`, `unfinishedKeptImages` and the listing. A failed image
  never fails the job. `recordCandidates` writes only the rows whose role,
  place, alt text or caption changed, since a file read run after run names its
  pictures as it did.
- A page's picture that failed to fetch waits, pending, for the page's next
  sync (on a source with no schedule, the next manual sync); a page's skipped
  pictures are not reset by a sync. A job that fails terminally never reaches
  its own settling step, for instance a worker that dies on the last attempt so
  that `releaseOrFailExpiredClaim` reports the claim exhausted:
  `failJobTerminally` calls `DocumentImageCaptureStage.settleAfterFailure`,
  which skips an upload's `unfinishedKeptImages` (outcome `out_of_attempts`) in
  one update fenced on `status = 'pending'` (`skipPending`), so a picture a live
  run stored meanwhile is never touched; reprocessing the upload tries them
  again. A page's pending pictures stay pending for its next sync. Skipped rows
  carry no stored reason; the outcome is the counter label and the log line. An upload has no next sync, so when a
  run leaves one of the images its document keeps pending
  (`unfinishedKeptImages`: past the read's 32 MB, a timeout, a busy codec, a
  file it could not read, or the 150 s budget), capture answers `continue` if
  the run stored or skipped any pending image, and the worker requeues the job
  at once without spending the attempt (`requeueToContinue`); every continued
  run settles at least one image, so the runs end. A run that settled none
  answers `retry`, and the worker reschedules the job with its retry delays
  (1 s, then 5 s), spending the attempt. The worker tells capture when a run is
  the job's last attempt (`lastAttempt`, the third); a run there that settled
  none skips what is still pending (outcome `out_of_attempts`), which frees its
  place for an image past the limit.
- At start, and then at most every ten minutes on its tick, the worker queues
  the `images` job again for uploads that still have pictures to capture and no
  job to capture them (`DocumentImageCaptureQueue.requeueAwaitingUploads`): a
  file captured under an earlier, lower limit, or a revision whose capture could
  not be queued. `listUploadCaptureCandidates` is the cheap first cut, 20
  published uploads per sweep by document id after the last one examined, each
  with a pending image, fewer than 50 stored, and a capture job for its
  revision that completed or was never queued. A candidate is queued only when
  its type is one capture reads pictures from and `uploadHasImageToCapture`, the
  limit walk over its rows within the placement caps, says capture would fetch
  one. A settled upload is therefore never queued again, and a job that ended
  failed is left alone. Each sweep that queues any logs the document ids and the
  count.
- A deleted document releases its images (`document_id` turns NULL), so they
  stop being served at once, and `markStored` and `reanchor` leave a released
  row alone (capture then deletes the copies it wrote). Once a minute, on the
  worker's tick, idle or not, the sweep deletes a batch of released rows'
  copies, then each row whose copies are all gone; a row with a copy left goes
  to the back of the queue. Every way a document goes (one at a time, with its
  source, reaped by a crawl) cleans up the same way; deleting a workspace
  deletes its image rows in the deletion (`deleteForWorkspaces`, from
  `app/composition/workspaceDeletion.ts`), and its storage purge takes the
  copies.
- `getDocument` lists the document's images (`DocumentImageListing`) with
  their role, listed status (`pending`, `stored`, `skipped` or `over_limit`) and
  `siteWide` (retrieval's banner rule, as an answer
  applies it), and the public image route's address of each stored copy,
  which composition adds (`addressedDocumentImageListing` over
  `DocumentImageRows`).
- The answer side asks `listStoredForEvidence` to count the documents carrying
  each stored picture in the same role only up to `sharedDocumentCountLimit`
  (retrieval's banner rule passes one past its threshold), so a logo on every
  upload is demoted like a site banner; the partial index on
  `(workspace_id, role, sha256)` covers `document_id`.
- Observability: `document_image_capture_total{source, outcome}` (`source`
  is `crawler_metadata`, `crawler_inline`, `wordpress_featured`,
  `wordpress_inline`, `docx`, `pdf` or `markdown`; `outcome` includes
  `over_limit`, counted on every capture run, and `out_of_attempts`),
  `document_image_capture_duration_seconds`, the `document.images.capture`
  span under `document.worker.job` (outcome `completed`, `continue`, `retry`,
  `stale` or `deleted`), the `document.worker.job_continued` and
  `document.worker.job_retry_scheduled` telemetry events, an info line with the
  counts (settled, deferred, unfinished, stored) on every continued run, and a
  warning with the count when a last attempt skips an upload's images. Logs
  carry ids and counts only, never addresses, alt text or bytes.

## PDF Page Reading

A vectorize job for a PDF reads the pages that carry a non-decorative picture or
a ruled table, between parse and chunk, when `pdfPageReadingEnabled` is on.

- `services/documentPageReadingStage.ts` runs the stage: `readPdfPages` and
  `openPdfPageRenderer` from `@radioso/document-parser` give the text layer, the
  embedded pictures and the page's PNG, plus up to four of the page's largest
  pictures (each at most 60% of the page, clipped to it) drawn again closer
  (`render` with a `region`, ~1.6 MP each) and sent after the page with their
  boxes; the `DocumentPageReader` port
  (`shared/domain/documentPageReading.ts`, adapter
  `shared/infra/llm/modelDocumentPageReader.ts`, prompt
  `backend/prompts/ingestion/document-page-reading.md`) reads a page. The prompt
  asks for tables row by row, a figure's marked option as its field's value, and
  each line or arrow joining a diagram's labels as one path
  (`<start> → <next> → <end>`), so a case keeps its link to its action. A model
  that cannot read images skips the stage (`model_cannot_read`).
- A reading can come back as a bare label list by chance: a figure on a large
  picture (one covering at least a quarter of the page) written in 20 or more
  lines, none of them a Markdown table row, a path (`→`, `->` or `=>`) or a
  `<field>: <value>` line. `leavesLargeFigureBare` in
  `domain/pageReading/pageReadingStructure.ts` finds it from those formats alone,
  so it holds for every language. The page then goes to the back of the run's
  queue, after every unread page, and is read once more with
  `rereadOf: "bare_label_list"` on the request, which adds
  `backend/prompts/ingestion/document-page-rereading.md` after the page's prompt.
  `withSecondReading` puts the second reading's figure on the same picture (or
  over the bare figure's box) in place of the bare one when it has more
  structured lines, and keeps every other block of the first reading. A second
  reading, kept or not, is stored under the page's re-read key: the reading
  method plus `;reread:` and a fingerprint of the second-read note
  (`DocumentPageReader.rereadFingerprint`) and the check's thresholds
  (`BARE_LABEL_LIST_RULE`), so no later run reads the page a third time and a
  change to either reads again only the pages read twice. A reprocess checks
  every stored reading under the first key and reads a bare one once more the
  same way; the note stays out of the read profile, so every other page keeps its
  key and is reused. A second read that fails, or would start past the run's
  reading deadline or the plan's usage, leaves the first reading under its own
  key, and a later run or reprocess tries again, once per run.
- `domain/pageReading/` is pure: page selection and the run plan (a picture
  repeated on 3+ pages or under 200 px on the short side is decoration), the
  merge into the document text (`<!-- page N -->` markers from page 2, figure
  blocks at their picture's offset, tables after the text inside their grid,
  vector figures in reading order), the bare-label-list check and the second
  reading's swap (`pageReadingStructure.ts`, sharing the overlap rule in
  `pageBoxes.ts`), figure
  markers (`readFigureSpans` gives each figure block's span), `chunkFigureKeys.ts`
  (the `figureKeys` a chunk's metadata names for every figure it overlaps, so the
  reply finds a picture from any chunk of its reading), the store port, and the
  `pageReading` report.
- `infra/documentPageReadingRepository.ts` stores `document_page_readings`, one
  row per page, keyed by the file hash, page number, read profile (model plus a
  fingerprint of the prompt, schema and request settings) and the stage's
  reading method (how the page and its pictures are drawn, plus the `;reread:`
  fingerprint once the page was read a second time). An unchanged key is reused without a call; a
  `failed` row is retried on the next revision. Composition:
  `app/composition/documentPageReading.ts`.
- A page is tried twice, then keeps its text and the document is `degraded`;
  the stage never fails the job. Each read, a second read included, is a
  `page_read` usage event (`document_page_read` on surface `documents`), reserved
  before the call, committed on a read, released on a failure; a page past the
  plan's usage is `pagesOverQuota`. A second read is one attempt, and never makes
  a page over quota or degraded.
- A run has a budget inside the 300 s request (layout 45 s, reading 120 s,
  merge-by 150 s, 4 pages at once). Pages left over end the run with the
  `continued` outcome: `requeueToContinue` sets the job back to `queued` with
  `attempt_count - 1` and dispatches it again with the same payload, so the
  queue message is unchanged. The document stays `processing` until every page
  is read or failed.
- `DocumentSummary.pageReading` is `{ outcome, reason, pagesSelected,
  pagesRead, pagesFailed, pagesOverQuota }`, null when the document has no such
  page, is not a PDF, or the setting is off.
- Observability: `document_page_reading_pages_total{outcome}` (`read`, `reused`,
  `failed`, `over_quota`; one count per page, by where its first reading came
  from, so a stored reading read a second time counts as `reused`),
  `document_page_reading_page_duration_seconds{outcome}` (every attempt's
  duration, a second read's included, as `read`, `timed_out` or `failed`),
  `document_page_reading_rereads_total{outcome}` (`improved`, `not_improved`,
  `failed`, `skipped`), the `document.worker.page_reading_completed` (outcome
  `read`, `degraded`, `skipped`, `continued`; `pagesReread` among its counts) and
  `document.worker.job_continued` telemetry events, and the
  `document.processing.page_reading` span. Logs carry ids and counts, never page
  content.

## Stored Files Of Deleted Workspaces

Every object a storage adapter writes sits under `workspaces/<workspaceId>/`,
so `DocumentStorageInventoryPort` (`contracts/storage.ts`) finds a workspace's
objects by its id alone, whatever path an older release gave them below it.
Composition wires a `DocumentStorageAdapter`: the object port, the locator and
the inventory together, in the GCS and local adapters alike. `locate` says where
an upload with given ids lands before anything is written, so a caller (visitor
photos) records the object first and never leaves one no row names.

- `services/workspaceStoragePurge.ts`: the `documents.workspace_storage_purge`
  background job, keyed `<origin>:<workspaceId>`. A workspace or organization
  deletion enqueues one per workspace inside its own transaction
  (`handOffWorkspaceStoragePurges`, origin `workspace_deletion`, wired by
  `app/composition/workspaceDeletion.ts`), so the hand-off commits with the
  deletion. A run deletes up to ten batches of 100 objects, asks for a rerun
  when more remain, retries failed deletes over about a day, and records a
  `workspace.stored_files.deleted` audit event with the count. It keeps the
  files of a workspace that still exists, and, for origin `orphan_sweep`, of a
  prefix written to in the last 24 hours, checked when it runs. Its payload
  accepts only a canonical lowercase workspace id.
- `services/orphanedWorkspaceStorageReport.ts`: what an orphan sweep would
  queue, read from the whole store. The operator command
  (`src/workspaceStorageSweep.ts`, logic in
  `src/app/cli/workspaceStorageSweepCommand.ts`) prints it as a dry run, and with
  `--apply --expect-orphans <n>` scans again, refuses a different count, and
  queues one `orphan_sweep` purge per workspace in the report it printed;
  nothing queues purges on its own. The report counts only canonical lowercase
  workspace ids absent from the database whose newest object is more than a day
  old. Its ownership check proves only that the store holds some of this
  database's files: a store shared with another deployment passes it, and that
  deployment's workspaces read as orphaned, which is why the step is manual and
  each deployment needs its own bucket or folder.

Purges reach only the store composition is configured with
(`DOCUMENT_STORAGE_BUCKET` or `DOCUMENT_STORAGE_LOCAL_PATH`). Upload paths and
listings derive from `WORKSPACE_STORAGE_ROOT` and `workspaceStoragePrefix`, so
the layout the inventory relies on is decided in one place.

Purge payloads carry a workspace id and an origin only. An object path never
goes into a job, a log line, or an audit event, because paths written before
storage dropped filenames carry them.

## Tests

Focused starting points:

- `cd backend && pnpm test -- tests/unit/document-ingestion.test.ts`
- `cd backend && pnpm test -- tests/unit/document-processing-worker-runtime.test.ts`
- `cd backend && pnpm test -- tests/unit/documents/embeddingProfileJobService.test.ts`
- `cd backend && pnpm test -- tests/unit/document-import-service.test.ts`
- `cd backend && pnpm test -- tests/unit/document-source-recrawl-service.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/document-date-ownership.test.ts tests/unit/document-generated-tag-ownership.test.ts`
  for tag ownership across PUT, reprocess, failed runs, and manual edits.
- `cd backend && pnpm exec vitest run tests/unit/document-enrichment-service.test.ts tests/unit/document-enrichment-gateway.test.ts tests/unit/document-enrichment-quote-location.test.ts`
  for extraction retries, reply reading, and placing dates by their quotes.
- `cd backend && pnpm exec vitest run tests/unit/document-enrichment-reply-reuse.test.ts tests/unit/document-enrichment-unchanged-content.test.ts`
  for reusing a stored reply, and re-crawls, re-sent documents, reprocesses,
  and metadata edits that make no model call.
- `cd backend && pnpm exec vitest run tests/unit/workspace-storage-cleanup.test.ts tests/unit/workspace-storage-sweep-command.test.ts tests/unit/local-document-storage.test.ts tests/unit/gcs-document-storage.test.ts`
  for removing a deleted workspace's stored files, and
  `tests/integration/workspace-storage-purge.integration.test.ts` for the
  hand-off committing with the deletion.
- `cd backend && pnpm run test:integration` for processing and import flows.
- `cd backend && pnpm exec vitest run tests/unit/documents/document-image-candidates.test.ts tests/unit/documents/document-image-capture.test.ts tests/unit/documents/document-image-capture-queue.test.ts tests/unit/documents/document-worker-images.test.ts`
  for placing, recording, capturing and sweeping document images.
- `cd backend && pnpm exec vitest run tests/integration/document-image-repository.integration.test.ts tests/integration/document-image-capture.integration.test.ts`
  for the image rows, and a crawled page through the worker to an answer's offer.
- `cd backend && pnpm exec vitest run tests/unit/documents/document-page-reading-stage.test.ts tests/unit/documents/document-page-reading-merge.test.ts tests/unit/documents/page-reading-structure.test.ts tests/unit/document-parser-pages.test.ts tests/unit/model-document-page-reader.test.ts tests/integration/document-page-reading.integration.test.ts`
  for selecting, reading, merging, storing and resuming PDF page reading.
- `cd backend && pnpm exec vitest run tests/integration/document-workspace-events.integration.test.ts`
  for `document.processed` and `document.failed`: once per revision across
  takeovers and restarts, the code without the message, and the push.

Use contract tests when document API response shape changes.
