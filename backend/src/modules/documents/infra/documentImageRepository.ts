import { sql } from "kysely";

import { widestRenditionWithin } from "../../../shared/domain/widestRenditionWithin.js";
import { currentTimestamp, toJsonb } from "../../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../../shared/infra/kysely/types.js";
import type {
  CapturableDocumentImage,
  DocumentImageCandidateWriter,
  DocumentImageCaptureStore,
  DocumentImageEvidenceReader,
  DocumentImageObjectLookup,
  DocumentImageRows,
  DocumentImageRendition,
  DocumentImageRole,
  DocumentImageStatus,
  ListedDocumentImage,
  PlacedDocumentImage,
  ReleasedDocumentImageStore,
  StoredDocumentImageRef,
  UploadCaptureCandidate,
  UploadCaptureCandidates,
} from "../contracts/documentImages.js";
import { MAX_STORED_IMAGES_PER_DOCUMENT } from "../contracts/documentImages.js";
import type { StoredDocumentObject } from "../contracts/storage.js";
import { FIGURE_KEYS_METADATA_KEY } from "../domain/pageReading/chunkFigureKeys.js";
import { FIGURE_KEY_LENGTH } from "../domain/pageReading/figureMarkers.js";
import { hasPendingKeptImage, listedImageStatuses } from "../domain/documentImageCandidates.js";

const isRendition = (value: unknown): value is Record<string, unknown> & { width: number; bucket: string; objectPath: string; sizeBytes: number } => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.width === "number"
    && typeof record.bucket === "string"
    && typeof record.objectPath === "string"
    && typeof record.sizeBytes === "number";
};

/** The stored copies `document_images.renditions` lists; an entry that does not read as one is left out. */
const readRenditions = (value: unknown): DocumentImageRendition[] =>
  (Array.isArray(value) ? value : []).filter(isRendition).map((entry) => ({
    width: entry.width,
    height: typeof entry.height === "number" ? entry.height : 0,
    bucket: entry.bucket,
    objectPath: entry.objectPath,
    generation: typeof entry.generation === "string" ? entry.generation : null,
    sizeBytes: entry.sizeBytes,
  }));

/**
 * Per stored image of the `image` alias, how many documents carry the same picture in the same
 * role, counted from the covering index and only up to the limit: past it, the answer no longer
 * changes.
 */
const sharedDocumentCount = (limit: number) => sql<number>`CASE WHEN image.status = 'stored' THEN (
  SELECT count(*)::int FROM (
    SELECT DISTINCT other.document_id
    FROM document_images AS other
    WHERE other.workspace_id = image.workspace_id
      AND other.role = image.role
      AND other.sha256 = image.sha256
      AND other.status = 'stored'
      AND other.document_id IS NOT NULL
    LIMIT ${Math.max(1, Math.trunc(limit))}
  ) AS sharing
) ELSE 0 END`.as("shared_document_count");

/**
 * The stored images an answer's evidence carries, as `(id, cited_chunk_id)`: the primary images
 * of the cited documents, and each inline image found through a cited chunk, either the chunk it
 * is anchored to or a chunk whose figure keys name it. An inline image is found once, by the cited
 * chunk that comes first in evidence order (`chunkIds` is in that order). Both inline paths start
 * from the cited chunks, so the read is bounded by the cited documents, never by the workspace.
 */
const evidenceImagePicks = (input: { workspaceId: string; documentIds: readonly string[]; chunkIds: readonly string[] }) => {
  const documents = [...input.documentIds];
  const chunks = [...input.chunkIds];
  const parts = [
    ...(documents.length > 0
      ? [sql`(
        SELECT primary_image.id, NULL::uuid AS cited_chunk_id
        FROM document_images AS primary_image
        WHERE primary_image.workspace_id = ${input.workspaceId}
          AND primary_image.role = 'primary'
          AND primary_image.status = 'stored'
          AND primary_image.document_id = ANY(${documents}::uuid[])
      )`]
      : []),
    ...(chunks.length > 0
      ? [sql`(
        SELECT DISTINCT ON (found.image_id) found.image_id AS id, found.chunk_id AS cited_chunk_id
        FROM (
          SELECT anchored.id AS image_id, anchored.chunk_id, array_position(${chunks}::uuid[], anchored.chunk_id) AS evidence_order
          FROM document_images AS anchored
          WHERE anchored.workspace_id = ${input.workspaceId}
            AND anchored.role = 'inline'
            AND anchored.status = 'stored'
            AND anchored.document_id IS NOT NULL
            AND anchored.chunk_id = ANY(${chunks}::uuid[])
          UNION ALL
          SELECT named.id, figure_keys.chunk_id, figure_keys.evidence_order
          FROM (
            SELECT cited.id AS chunk_id,
                   cited.document_id,
                   array_position(${chunks}::uuid[], cited.id) AS evidence_order,
                   jsonb_array_elements_text(
                     CASE WHEN jsonb_typeof(cited.metadata -> ${FIGURE_KEYS_METADATA_KEY}::text) = 'array'
                       THEN cited.metadata -> ${FIGURE_KEYS_METADATA_KEY}::text ELSE '[]'::jsonb END
                   ) AS figure_key
            FROM chunks AS cited
            WHERE cited.workspace_id = ${input.workspaceId}
              AND cited.id = ANY(${chunks}::uuid[])
          ) AS figure_keys
          JOIN document_images AS named
            ON named.document_id = figure_keys.document_id
           AND left(named.sha256, ${sql.lit(FIGURE_KEY_LENGTH)}) = figure_keys.figure_key
          WHERE named.workspace_id = ${input.workspaceId}
            AND named.role = 'inline'
            AND named.status = 'stored'
        ) AS found
        ORDER BY found.image_id, found.evidence_order
      )`]
      : []),
  ];
  return sql<{ id: string; cited_chunk_id: string | null }>`(${sql.join(parts, sql` UNION ALL `)})`;
};

const isRole = (value: string): value is DocumentImageRole => value === "primary" || value === "inline";
const isStatus = (value: string): value is DocumentImageStatus => value === "pending" || value === "stored" || value === "skipped";

/**
 * The `document_images` rows: the images ingestion records for a document, what the capture job
 * reads and fills, what an answer reads about the stored ones, and the stored copy the public
 * image route serves. Only `stored` rows of a live document are ever read for an answer or served;
 * a row whose document is gone (`document_id` NULL) waits for the worker's sweep.
 */
export class DocumentImageRepository implements
  DocumentImageEvidenceReader,
  DocumentImageObjectLookup,
  DocumentImageCandidateWriter,
  DocumentImageCaptureStore,
  DocumentImageRows,
  ReleasedDocumentImageStore,
  UploadCaptureCandidates {
  constructor(private readonly db: Db) {}

  async listStoredForEvidence(input: {
    workspaceId: string;
    documentIds: readonly string[];
    chunkIds: readonly string[];
    sharedDocumentCountLimit: number;
  }): Promise<StoredDocumentImageRef[]> {
    if (input.documentIds.length === 0 && input.chunkIds.length === 0) {
      return [];
    }
    const rows = await this.db
      .selectFrom("document_images as image")
      .innerJoin(evidenceImagePicks(input).as("pick"), "pick.id", "image.id")
      .select(["image.id", "image.document_id", "image.chunk_id", "image.role", "image.position", "image.alt", "image.caption", "image.width", "image.height", "image.sha256", "pick.cited_chunk_id"])
      .select(sharedDocumentCount(input.sharedDocumentCountLimit))
      .orderBy("image.document_id")
      .orderBy("image.position")
      .execute();
    return rows.flatMap((row) => {
      if (!isRole(row.role) || row.document_id === null || row.width === null || row.height === null || row.sha256 === null) {
        return [];
      }
      return [{
        id: row.id,
        documentId: row.document_id,
        chunkId: row.chunk_id,
        citedChunkId: row.cited_chunk_id,
        role: row.role,
        position: row.position,
        alt: row.alt,
        caption: row.caption,
        width: row.width,
        height: row.height,
        sha256: row.sha256,
        sharedDocumentCount: Number(row.shared_document_count),
      }];
    });
  }

  async findServable(input: { imageId: string; width: number }): Promise<StoredDocumentObject | null> {
    const row = await this.db
      .selectFrom("document_images")
      .select(["renditions"])
      .where("id", "=", input.imageId)
      .where("status", "=", "stored")
      .where("document_id", "is not", null)
      .executeTakeFirst();
    const rendition = widestRenditionWithin(readRenditions(row?.renditions), input.width);
    return rendition
      ? { bucket: rendition.bucket, objectPath: rendition.objectPath, generation: rendition.generation, sizeBytes: rendition.sizeBytes }
      : null;
  }

  async recordCandidates(input: {
    workspaceId: string;
    documentId: string;
    images: readonly PlacedDocumentImage[];
    complete?: boolean;
  }): Promise<{ captureNeeded: boolean }> {
    return this.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom("document_images")
        .select(["id", "source_url", "role", "position", "text_offset", "page_number", "alt", "caption", "status"])
        .where("document_id", "=", input.documentId)
        .forUpdate()
        .execute();
      const byUrl = new Map(existing.map((row) => [row.source_url, row]));
      // An image the document keeps that is still pending (its fetch timed out, the codec was busy, the
      // job ran out of time, or its row was written after the job ran) is captured on this sync too.
      const keptStatuses = input.images.map((image) => {
        const status = byUrl.get(image.sourceUrl)?.status;
        return { position: image.position, status: status !== undefined && isStatus(status) ? status : "pending" as const };
      });
      const named = new Set(input.images.map((image) => image.sourceUrl));
      const released = input.complete === false ? [] : existing.filter((row) => !named.has(row.source_url)).map((row) => row.id);
      if (released.length > 0) {
        await trx
          .updateTable("document_images")
          .set({ document_id: null, updated_at: currentTimestamp() })
          .where("id", "in", released)
          .execute();
      }
      let captureNeeded = hasPendingKeptImage(keptStatuses);
      for (const image of input.images) {
        const kept = byUrl.get(image.sourceUrl);
        if (!kept) {
          const inserted = await trx
            .insertInto("document_images")
            .values({
              workspace_id: input.workspaceId,
              document_id: input.documentId,
              role: image.role,
              position: image.position,
              text_offset: image.textOffset,
              page_number: image.pageNumber,
              source_url: image.sourceUrl,
              alt: image.alt,
              caption: image.caption,
            })
            .onConflict((oc) => oc.columns(["document_id", "source_url"]).doNothing())
            .executeTakeFirst();
          captureNeeded ||= Number(inserted.numInsertedOrUpdatedRows ?? 0) > 0;
          continue;
        }
        // A kept image moves with its content: a new role or a new place in the text needs a new anchor.
        captureNeeded ||= kept.role !== image.role || (image.role === "inline" && kept.text_offset !== image.textOffset);
        // A file read again run after run names its pictures as it did: a row it leaves as it is is not written.
        if (
          kept.role === image.role && kept.position === image.position && kept.text_offset === image.textOffset
          && kept.page_number === image.pageNumber && kept.alt === image.alt && kept.caption === image.caption
        ) continue;
        await trx
          .updateTable("document_images")
          .set({
            role: image.role,
            position: image.position,
            text_offset: image.textOffset,
            page_number: image.pageNumber,
            alt: image.alt,
            caption: image.caption,
            updated_at: currentTimestamp(),
          })
          .where("id", "=", kept.id)
          .execute();
      }
      return { captureNeeded };
    });
  }

  async listUploadCaptureCandidates(input: { limit: number; afterDocumentId: string | null }): Promise<UploadCaptureCandidate[]> {
    let query = this.db
      .selectFrom("documents as document")
      .select(["document.id", "document.workspace_id", "document.revision", "document.source_filename", "document.source_mime_type"])
      .where("document.source_kind", "=", "uploaded_file")
      .where("document.status", "=", "ready")
      .where(({ exists, selectFrom }) => exists(selectFrom("document_images as image")
        .select("image.id")
        .whereRef("image.document_id", "=", "document.id")
        .where("image.status", "=", "pending")))
      .where((eb) => eb(
        eb.selectFrom("document_images as image")
          .select((count) => count.fn.countAll<number>().as("stored"))
          .whereRef("image.document_id", "=", "document.id")
          .where("image.status", "=", "stored"),
        "<",
        MAX_STORED_IMAGES_PER_DOCUMENT,
      ))
      // A revision whose capture is still to run needs none queued; one whose capture failed is left alone, so it never loops.
      .where(({ not, exists, selectFrom }) => not(exists(selectFrom("document_processing_jobs as job")
        .select("job.id")
        .whereRef("job.document_id", "=", "document.id")
        .whereRef("job.document_revision", "=", "document.revision")
        .where("job.kind", "=", "images")
        .where("job.status", "!=", "completed"))));
    if (input.afterDocumentId) query = query.where("document.id", ">", input.afterDocumentId);
    const rows = await query.orderBy("document.id", "asc").limit(input.limit).execute();
    return rows.map((row) => ({
      documentId: row.id,
      workspaceId: row.workspace_id,
      documentRevision: row.revision,
      sourceFilename: row.source_filename,
      sourceMimeType: row.source_mime_type,
    }));
  }

  async listForDocument(input: { workspaceId: string; documentId: string; sharedDocumentCountLimit: number }): Promise<ListedDocumentImage[]> {
    const rows = await this.db
      .selectFrom("document_images as image")
      .select([
        "image.id", "image.role", "image.status", "image.position", "image.text_offset", "image.page_number",
        "image.alt", "image.caption", "image.width", "image.height", "image.source_url",
      ])
      .select(sharedDocumentCount(input.sharedDocumentCountLimit))
      .where("image.workspace_id", "=", input.workspaceId)
      .where("image.document_id", "=", input.documentId)
      .orderBy("image.position")
      .execute();
    const images = rows.flatMap((row) => !isRole(row.role) || !isStatus(row.status)
      ? []
      : [{
          id: row.id,
          role: row.role,
          status: row.status,
          position: row.position,
          textOffset: row.text_offset,
          pageNumber: row.page_number,
          alt: row.alt,
          caption: row.caption,
          width: row.width,
          height: row.height,
          sourceUrl: row.source_url,
          sharedDocumentCount: Number(row.shared_document_count),
        }]);
    return listedImageStatuses(images).map(({ position: _position, ...image }) => image);
  }

  async hasImages(documentId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom("document_images")
      .select("id")
      .where("document_id", "=", documentId)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  async listForCapture(input: { workspaceId: string; documentId: string }): Promise<CapturableDocumentImage[]> {
    const rows = await this.db
      .selectFrom("document_images")
      .select(["id", "role", "status", "position", "text_offset", "chunk_id", "source_url", "source_etag", "sha256", "renditions"])
      .where("workspace_id", "=", input.workspaceId)
      .where("document_id", "=", input.documentId)
      .orderBy("position")
      .execute();
    return rows.flatMap((row) => !isRole(row.role) || !isStatus(row.status)
      ? []
      : [{
          id: row.id,
          role: row.role,
          status: row.status,
          position: row.position,
          textOffset: row.text_offset,
          chunkId: row.chunk_id,
          sourceUrl: row.source_url,
          sourceEtag: row.source_etag,
          sha256: row.sha256,
          renditions: readRenditions(row.renditions),
        }]);
  }

  async markStored(input: {
    id: string;
    chunkId: string | null;
    width: number;
    height: number;
    sha256: string;
    sourceEtag: string | null;
    renditions: readonly DocumentImageRendition[];
  }): Promise<boolean> {
    const result = await this.db
      .updateTable("document_images")
      .set({
        status: "stored",
        chunk_id: input.chunkId,
        width: input.width,
        height: input.height,
        sha256: input.sha256,
        source_etag: input.sourceEtag,
        renditions: toJsonb(input.renditions),
        updated_at: currentTimestamp(),
      })
      .where("id", "=", input.id)
      // A row its document released while capture worked stays released: the caller deletes what it wrote.
      .where("document_id", "is not", null)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  }

  async addMissingRenditions(input: { id: string; sha256: string; renditions: readonly DocumentImageRendition[] }): Promise<DocumentImageRendition[]> {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom("document_images")
        .select(["renditions", "sha256"])
        .where("id", "=", input.id)
        .where("status", "=", "stored")
        .where("document_id", "is not", null)
        .forUpdate()
        .executeTakeFirst();
      if (!row || row.sha256 !== input.sha256) return [...input.renditions];
      const existing = readRenditions(row.renditions);
      const appended = input.renditions.filter((rendition) => !existing.some((entry) => entry.width === rendition.width));
      if (appended.length === 0) return [...input.renditions];
      await trx
        .updateTable("document_images")
        .set({ renditions: toJsonb([...existing, ...appended].sort((left, right) => left.width - right.width)), updated_at: currentTimestamp() })
        .where("id", "=", input.id)
        .execute();
      return input.renditions.filter((rendition) => !appended.includes(rendition));
    });
  }

  async reanchor(input: { id: string; chunkId: string | null }): Promise<void> {
    await this.db
      .updateTable("document_images")
      .set({ chunk_id: input.chunkId, updated_at: currentTimestamp() })
      .where("id", "=", input.id)
      .where("document_id", "is not", null)
      .execute();
  }

  async markSkipped(id: string): Promise<DocumentImageRendition[]> {
    return this.clearCopies(id, "skipped");
  }

  async resetToPending(id: string): Promise<DocumentImageRendition[]> {
    return this.clearCopies(id, "pending");
  }

  async skipPending(input: { workspaceId: string; documentId: string; ids: readonly string[] }): Promise<void> {
    if (input.ids.length === 0) return;
    await this.db
      .updateTable("document_images")
      .set({ status: "skipped", updated_at: currentTimestamp() })
      .where("workspace_id", "=", input.workspaceId)
      .where("document_id", "=", input.documentId)
      .where("status", "=", "pending")
      .where("id", "in", [...input.ids])
      .execute();
  }

  async resetSkipped(input: { workspaceId: string; documentId: string }): Promise<void> {
    await this.db
      .updateTable("document_images")
      .set({ status: "pending", updated_at: currentTimestamp() })
      .where("workspace_id", "=", input.workspaceId)
      .where("document_id", "=", input.documentId)
      .where("status", "=", "skipped")
      .execute();
  }

  async listReleased(limit: number): Promise<Array<{ id: string; renditions: DocumentImageRendition[] }>> {
    const rows = await this.db
      .selectFrom("document_images")
      .select(["id", "renditions"])
      .where("document_id", "is", null)
      .orderBy("updated_at")
      .limit(limit)
      .execute();
    return rows.map((row) => ({ id: row.id, renditions: readRenditions(row.renditions) }));
  }

  /**
   * Every image row of the workspaces, released ones included: they hold alt text, captions and
   * source addresses, and outlive their documents. The workspaces' storage purge deletes the copies.
   */
  async deleteForWorkspaces(workspaceIds: readonly string[]): Promise<void> {
    if (workspaceIds.length === 0) {
      return;
    }
    await this.db
      .deleteFrom("document_images")
      .where("workspace_id", "in", [...workspaceIds])
      .execute();
  }

  async touchReleased(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.db
      .updateTable("document_images")
      .set({ updated_at: currentTimestamp() })
      .where("id", "in", [...ids])
      .where("document_id", "is", null)
      .execute();
  }

  async deleteReleased(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.db
      .deleteFrom("document_images")
      .where("id", "in", [...ids])
      .where("document_id", "is", null)
      .execute();
  }

  /** Leaves the row without copies; returns the ones it listed, for the caller to delete. */
  private async clearCopies(id: string, status: Exclude<DocumentImageStatus, "stored">): Promise<DocumentImageRendition[]> {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom("document_images")
        .select("renditions")
        .where("id", "=", id)
        .forUpdate()
        .executeTakeFirst();
      await trx
        .updateTable("document_images")
        .set({
          status,
          renditions: toJsonb([]),
          width: null,
          height: null,
          sha256: null,
          source_etag: null,
          updated_at: currentTimestamp(),
        })
        .where("id", "=", id)
        .execute();
      return readRenditions(row?.renditions);
    });
  }
}
