import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DocumentImageRepository } from "../../src/modules/documents/composition.js";
import { MAX_STORED_IMAGES_PER_DOCUMENT } from "../../src/modules/documents/contracts/index.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const rendition = (width: number) => ({
  width,
  height: width,
  bucket: "local",
  objectPath: `workspaces/w/document-image-${width}`,
  generation: null,
  sizeBytes: 1000 + width,
});

describeIntegration("DocumentImageRepository (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const repository = new DocumentImageRepository(database.kysely);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  let documentId: string;
  let otherDocumentId: string;
  const chunkId = randomUUID();

  const insertDocument = async (id: string, workspace: string) => {
    await database.query(
      `INSERT INTO documents (id, workspace_id, title, source_content, markdown_content, status, revision, metadata)
       VALUES ($1, $2, 'Field Guide', 'content', 'content', 'ready', 1, '{}'::jsonb)`,
      [id, workspace],
    );
  };

  const insertImage = async (input: {
    documentId: string;
    workspaceId: string;
    role: "primary" | "inline";
    status: "pending" | "stored" | "skipped";
    position: number;
    chunkId?: string | null;
    sourceUrl: string;
  }): Promise<string> => {
    const stored = input.status === "stored";
    const rows = await database.query<{ id: string }>(
      `INSERT INTO document_images
         (workspace_id, document_id, chunk_id, role, status, position, source_url, alt, caption, width, height, sha256, renditions)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'Gentians on the ridge', NULL, $8, $9, $10, $11::jsonb)
       RETURNING id`,
      [
        input.workspaceId,
        input.documentId,
        input.chunkId ?? null,
        input.role,
        input.status,
        input.position,
        input.sourceUrl,
        stored ? 1280 : null,
        stored ? 960 : null,
        stored ? `sha-${input.sourceUrl}` : null,
        JSON.stringify(stored ? [rendition(320), rendition(640)] : []),
      ],
    );
    return rows[0].id;
  };

  beforeAll(async () => {
    await database.query(`INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)`, [
      accountId,
      "Document Images Co",
      `document-images-${accountId}@example.com`,
      "hash",
    ]);
    for (const id of [workspaceId, otherWorkspaceId]) {
      await database.query(`INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)`, [
        id,
        accountId,
        "Document Images WS",
        `route-${id}`,
      ]);
    }
  });

  beforeEach(async () => {
    await database.query("DELETE FROM documents WHERE workspace_id = ANY($1)", [[workspaceId, otherWorkspaceId]]);
    // Deleted documents release their images; the sweep is not under test here.
    await database.query("DELETE FROM document_images WHERE workspace_id = ANY($1)", [[workspaceId, otherWorkspaceId]]);
    documentId = randomUUID();
    otherDocumentId = randomUUID();
    await insertDocument(documentId, workspaceId);
    await insertDocument(otherDocumentId, otherWorkspaceId);
  });

  afterAll(async () => {
    await database.query("DELETE FROM documents WHERE workspace_id = ANY($1)", [[workspaceId, otherWorkspaceId]])
      .catch(() => undefined);
    await database.query("DELETE FROM document_images WHERE workspace_id = ANY($1)", [[workspaceId, otherWorkspaceId]])
      .catch(() => undefined);
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("reads only stored images: primaries of the documents and inline images of the chunks", async () => {
    const primary = await insertImage({ documentId, workspaceId, role: "primary", status: "stored", position: 0, sourceUrl: "https://shop.example/cover.jpg" });
    const inline = await insertImage({ documentId, workspaceId, role: "inline", status: "stored", position: 1, chunkId, sourceUrl: "https://shop.example/ridge.jpg" });
    await insertImage({ documentId, workspaceId, role: "inline", status: "pending", position: 2, chunkId, sourceUrl: "https://shop.example/pending.jpg" });
    await insertImage({ documentId, workspaceId, role: "inline", status: "stored", position: 3, chunkId: randomUUID(), sourceUrl: "https://shop.example/elsewhere.jpg" });

    const rows = await repository.listStoredForEvidence({ workspaceId, documentIds: [documentId], chunkIds: [chunkId], sharedDocumentCountLimit: 6 });

    expect(rows.map((row) => row.id).sort()).toEqual([primary, inline].sort());
    expect(rows.find((row) => row.id === primary)).toEqual({
      id: primary,
      documentId,
      chunkId: null,
      citedChunkId: null,
      role: "primary",
      position: 0,
      alt: "Gentians on the ridge",
      caption: null,
      width: 1280,
      height: 960,
      sha256: "sha-https://shop.example/cover.jpg",
      sharedDocumentCount: 1,
    });
    expect(rows.find((row) => row.id === inline)?.chunkId).toBe(chunkId);
    expect(rows.find((row) => row.id === inline)?.citedChunkId).toBe(chunkId);
  });

  describe("a figure whose reading spans several chunks", () => {
    const figureSha = `${"c0ffee1234567890"}${"0".repeat(48)}`;
    const figureKey = figureSha.slice(0, 16);
    const insertChunk = async (id: string, document: string, workspace: string, index: number, metadata: Record<string, unknown>) => {
      await database.query(
        `INSERT INTO chunks (id, document_id, workspace_id, chunk_index, content, search_text, start_offset, end_offset, metadata)
         VALUES ($1, $2, $3, $4, 'Harbour light controller manual', 'Harbour light controller manual', 0, 10, $5::jsonb)`,
        [id, document, workspace, index, JSON.stringify(metadata)],
      );
    };
    const insertFigure = async (document: string, workspace: string, anchor: string | null) => {
      const id = await insertImage({ documentId: document, workspaceId: workspace, role: "inline", status: "stored", position: 1, chunkId: anchor, sourceUrl: `embedded:${figureSha}` });
      await database.query("UPDATE document_images SET sha256 = $2 WHERE id = $1", [id, figureSha]);
      return id;
    };
    const read = (chunkIds: string[]) =>
      repository.listStoredForEvidence({ workspaceId, documentIds: [documentId], chunkIds, sharedDocumentCountLimit: 6 });
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];

    beforeEach(async () => {
      await insertChunk(first, documentId, workspaceId, 0, { figureKeys: [figureKey] });
      await insertChunk(second, documentId, workspaceId, 1, { figureKeys: [figureKey] });
      await insertChunk(third, documentId, workspaceId, 2, { figureKeys: [figureKey] });
    });

    it("returns the picture for the cited chunk it continues into, though it is anchored to the first", async () => {
      const figure = await insertFigure(documentId, workspaceId, first);

      const rows = await read([third]);

      expect(rows.map((row) => [row.id, row.chunkId, row.citedChunkId])).toEqual([[figure, first, third]]);
    });

    it("returns the picture once when several chunks of the reading are cited", async () => {
      const figure = await insertFigure(documentId, workspaceId, first);

      const rows = await read([third, first]);

      expect(rows.map((row) => row.id)).toEqual([figure]);
    });

    it("names the cited chunk that comes first in evidence order, across the anchor and the reading", async () => {
      const figure = await insertFigure(documentId, workspaceId, first);

      expect((await read([third, second])).map((row) => [row.id, row.citedChunkId])).toEqual([[figure, third]]);
      expect((await read([second, third])).map((row) => [row.id, row.citedChunkId])).toEqual([[figure, second]]);
      expect((await read([third, first])).map((row) => [row.id, row.citedChunkId])).toEqual([[figure, third]]);
      expect((await read([first, third])).map((row) => [row.id, row.citedChunkId])).toEqual([[figure, first]]);
    });

    it("reads a chunk whose tag named figureKeys as something other than a list as naming no picture", async () => {
      const tagged = randomUUID();
      await insertChunk(tagged, documentId, workspaceId, 5, { figureKeys: "harbour" });
      await insertFigure(documentId, workspaceId, null);

      expect(await read([tagged])).toEqual([]);
    });

    it("finds a picture with no anchor through the chunks that name it", async () => {
      const figure = await insertFigure(documentId, workspaceId, null);

      expect((await read([second])).map((row) => [row.id, row.citedChunkId])).toEqual([[figure, second]]);
    });

    it("does not return a picture of another document that has the same key", async () => {
      const elsewhere = randomUUID();
      await insertDocument(elsewhere, workspaceId);
      await insertFigure(elsewhere, workspaceId, null);

      expect(await read([third])).toEqual([]);
    });

    it("does not return the picture for a cited chunk outside its reading", async () => {
      const outside = randomUUID();
      await insertChunk(outside, documentId, workspaceId, 3, {});
      await insertFigure(documentId, workspaceId, first);

      expect(await read([outside])).toEqual([]);
    });

    it("keeps finding a picture through its anchor when the chunks carry no figure keys", async () => {
      const legacy = randomUUID();
      await insertChunk(legacy, documentId, workspaceId, 4, {});
      const figure = await insertFigure(documentId, workspaceId, legacy);

      expect((await read([legacy])).map((row) => [row.id, row.citedChunkId])).toEqual([[figure, legacy]]);
    });
  });

  it("never reads another workspace's images", async () => {
    await insertImage({ documentId: otherDocumentId, workspaceId: otherWorkspaceId, role: "primary", status: "stored", position: 0, sourceUrl: "https://other.example/cover.jpg" });

    const rows = await repository.listStoredForEvidence({ workspaceId, documentIds: [otherDocumentId], chunkIds: [], sharedDocumentCountLimit: 6 });

    expect(rows).toEqual([]);
  });

  it("asks nothing of the database for empty evidence", async () => {
    await expect(repository.listStoredForEvidence({ workspaceId, documentIds: [], chunkIds: [], sharedDocumentCountLimit: 6 })).resolves.toEqual([]);
  });

  it("finds the widest stored rendition no wider than the width, and nothing for a pending image or a width below every copy", async () => {
    const stored = await insertImage({ documentId, workspaceId, role: "primary", status: "stored", position: 0, sourceUrl: "https://shop.example/cover.jpg" });
    const pending = await insertImage({ documentId, workspaceId, role: "inline", status: "pending", position: 1, chunkId, sourceUrl: "https://shop.example/pending.jpg" });

    await expect(repository.findServable({ imageId: stored, width: 640 })).resolves.toEqual({
      bucket: "local",
      objectPath: "workspaces/w/document-image-640",
      generation: null,
      sizeBytes: 1640,
    });
    await expect(repository.findServable({ imageId: stored, width: 2048 })).resolves.toMatchObject({ objectPath: "workspaces/w/document-image-640" });
    await expect(repository.findServable({ imageId: stored, width: 480 })).resolves.toMatchObject({ objectPath: "workspaces/w/document-image-320" });
    await expect(repository.findServable({ imageId: stored, width: 200 })).resolves.toBeNull();
    await expect(repository.findServable({ imageId: pending, width: 640 })).resolves.toBeNull();
    await expect(repository.findServable({ imageId: randomUUID(), width: 640 })).resolves.toBeNull();
  });

  it("appends a missing width once, never rewriting a listed copy, and refuses it for changed bytes or a width another run added", async () => {
    const url = "https://shop.example/append.jpg";
    const id = await insertImage({ documentId, workspaceId, role: "primary", status: "stored", position: 0, sourceUrl: url });
    const added = { ...rendition(2048), objectPath: "workspaces/w/document-image-2048-aaaa" };
    const raced = { ...rendition(2048), objectPath: "workspaces/w/document-image-2048-bbbb" };

    await expect(repository.addMissingRenditions({ id, sha256: "sha-other", renditions: [added] })).resolves.toEqual([added]);
    await expect(repository.addMissingRenditions({ id, sha256: `sha-${url}`, renditions: [added] })).resolves.toEqual([]);
    await expect(repository.addMissingRenditions({ id, sha256: `sha-${url}`, renditions: [raced] })).resolves.toEqual([raced]);

    await expect(repository.findServable({ imageId: id, width: 2048 })).resolves.toMatchObject({ objectPath: added.objectPath });
    await expect(repository.findServable({ imageId: id, width: 640 })).resolves.toMatchObject({ objectPath: "workspaces/w/document-image-640" });
  });

  it("releases a deleted document's images: no longer served, listed for the sweep until it deletes them", async () => {
    const stored = await insertImage({ documentId, workspaceId, role: "primary", status: "stored", position: 0, sourceUrl: "https://shop.example/cover.jpg" });

    await database.query("DELETE FROM documents WHERE id = $1", [documentId]);

    await expect(repository.findServable({ imageId: stored, width: 640 })).resolves.toBeNull();
    const released = await repository.listReleased(500);
    expect(released.find((image) => image.id === stored)?.renditions.map((entry) => entry.objectPath)).toEqual([
      "workspaces/w/document-image-320",
      "workspaces/w/document-image-640",
    ]);
    await repository.deleteReleased([stored]);
    await expect(database.query("SELECT id FROM document_images WHERE id = $1", [stored])).resolves.toEqual([]);
  });

  it("counts, for each stored picture, the documents in the workspace that carry it in the same role", async () => {
    const shared = "https://shop.example/banner.jpg";
    const logo = "embedded:logo";
    const documents = [documentId, randomUUID(), randomUUID()];
    for (const id of documents.slice(1)) await insertDocument(id, workspaceId);
    for (const id of documents) {
      await insertImage({ documentId: id, workspaceId, role: "primary", status: "stored", position: 0, sourceUrl: shared });
    }
    await insertImage({ documentId: otherDocumentId, workspaceId: otherWorkspaceId, role: "primary", status: "stored", position: 0, sourceUrl: shared });
    // The same picture inline in two documents, and once more as a primary: a different role is not counted.
    for (const id of documents.slice(0, 2)) {
      await insertImage({ documentId: id, workspaceId, role: "inline", status: "stored", position: 1, chunkId, sourceUrl: logo });
    }
    await insertImage({ documentId: documents[2] ?? documentId, workspaceId, role: "primary", status: "stored", position: 1, sourceUrl: logo });

    const rows = await repository.listStoredForEvidence({ workspaceId, documentIds: [documentId], chunkIds: [chunkId], sharedDocumentCountLimit: 6 });

    expect(rows.filter((row) => row.documentId === documentId).map((row) => [row.role, row.sharedDocumentCount])).toEqual([["primary", 3], ["inline", 2]]);
  });

  it("stops counting the documents that share a primary at the limit asked for", async () => {
    const shared = "https://shop.example/site-banner.jpg";
    const documents = [documentId, ...Array.from({ length: 7 }, () => randomUUID())];
    for (const id of documents.slice(1)) await insertDocument(id, workspaceId);
    for (const id of documents) {
      await insertImage({ documentId: id, workspaceId, role: "primary", status: "stored", position: 0, sourceUrl: shared });
    }

    const rows = await repository.listStoredForEvidence({ workspaceId, documentIds: [documentId], chunkIds: [], sharedDocumentCountLimit: 6 });

    expect(rows.map((row) => row.sharedDocumentCount)).toEqual([6]);
  });

  it("records what the content names: new addresses pending, kept ones re-placed, the rest released", async () => {
    const place = (sourceUrl: string, position: number, role: "primary" | "inline" = "primary", textOffset: number | null = null) =>
      ({ sourceUrl, role, alt: "", caption: null, position, textOffset, pageNumber: null });
    const named = [place("https://shop.example/cover.jpg", 0), place("https://shop.example/ridge.jpg", 1, "inline", 40)];
    const first = await repository.recordCandidates({ workspaceId, documentId, images: named });
    const stillPending = await repository.recordCandidates({ workspaceId, documentId, images: named });
    for (const row of await repository.listForCapture({ workspaceId, documentId })) {
      await repository.markStored({ id: row.id, chunkId, width: 800, height: 600, sha256: `sha-${row.id}`, sourceEtag: null, renditions: [rendition(320)] });
    }
    const unchanged = await repository.recordCandidates({ workspaceId, documentId, images: named });
    const moved = await repository.recordCandidates({
      workspaceId, documentId,
      images: [place("https://shop.example/ridge.jpg", 0, "inline", 90)],
    });

    expect([first.captureNeeded, stillPending.captureNeeded, unchanged.captureNeeded, moved.captureNeeded]).toEqual([true, true, false, true]);
    const rows = await repository.listForCapture({ workspaceId, documentId });
    expect(rows.map((row) => [row.sourceUrl, row.status, row.position, row.textOffset])).toEqual([
      ["https://shop.example/ridge.jpg", "stored", 0, 90],
    ]);
    expect((await repository.listReleased(500)).length).toBeGreaterThan(0);
    await expect(repository.hasImages(documentId)).resolves.toBe(true);
    await expect(repository.hasImages(otherDocumentId)).resolves.toBe(false);
  });

  it("writes nothing to a kept row whose role, place, alt text and caption are unchanged, and updates one that moved", async () => {
    const place = (sourceUrl: string, position: number, alt = "") => ({ sourceUrl, role: "inline" as const, alt, caption: null, position, textOffset: position * 40, pageNumber: null });
    const named = [place("embedded:ridge", 0, "The ridge"), place("embedded:ledge", 1)];
    await repository.recordCandidates({ workspaceId, documentId, images: named });
    await database.query("UPDATE document_images SET updated_at = now() - interval '1 hour' WHERE document_id = $1", [documentId]);
    const touched = async () => (await database.query<{ source_url: string; recent: boolean }>(
      "SELECT source_url, updated_at > now() - interval '1 minute' AS recent FROM document_images WHERE document_id = $1 ORDER BY position",
      [documentId],
    )).map((row) => [row.source_url, row.recent]);

    await repository.recordCandidates({ workspaceId, documentId, images: named });
    expect(await touched()).toEqual([["embedded:ridge", false], ["embedded:ledge", false]]);

    await repository.recordCandidates({ workspaceId, documentId, images: [place("embedded:ridge", 0, "The north ridge"), place("embedded:ledge", 1)] });
    expect(await touched()).toEqual([["embedded:ridge", true], ["embedded:ledge", false]]);
  });

  it("keeps the page an uploaded PDF's picture is painted on, moves it with the file, and lists each image's place and page", async () => {
    const place = (sourceUrl: string, position: number, pageNumber: number | null) =>
      ({ sourceUrl, role: "inline" as const, alt: "", caption: null, position, textOffset: 10 + position, pageNumber });
    await repository.recordCandidates({ workspaceId, documentId, images: [place("embedded:ridge", 0, 3), place("embedded:ledge", 1, null)] });
    await repository.recordCandidates({ workspaceId, documentId, images: [place("embedded:ridge", 0, 4), place("embedded:ledge", 1, null)] });

    const listed = await repository.listForDocument({ workspaceId, documentId, sharedDocumentCountLimit: 6 });

    expect(listed.map((image) => [image.sourceUrl, image.textOffset, image.pageNumber])).toEqual([
      ["embedded:ridge", 10, 4],
      ["embedded:ledge", 11, null],
    ]);
    await expect(database.query("UPDATE document_images SET page_number = 0 WHERE document_id = $1", [documentId])).rejects.toThrow();
  });

  it("lists as capture candidates the published uploads with a pending picture, fewer than 50 stored and no unfinished capture job, by id after the one given", async () => {
    const key = (index: number) => `embedded:${index.toString(16).padStart(64, "0")}`;
    const upload = async (status = "ready") => {
      const id = randomUUID();
      await database.query(
        `INSERT INTO documents (id, workspace_id, title, source_content, markdown_content, status, revision, metadata, source_kind)
         VALUES ($1, $2, 'Field Guide', 'content', 'content', $3, 2, '{}'::jsonb, 'uploaded_file')`,
        [id, workspaceId, status],
      );
      return id;
    };
    const withPictures = async (id: string, statuses: Array<"pending" | "stored" | "skipped">, sourceUrl = key) => {
      for (const [position, status] of statuses.entries()) {
        await insertImage({ documentId: id, workspaceId, role: "inline", status, position, sourceUrl: sourceUrl(position) });
      }
    };
    const captureJob = async (id: string, status: string, revision = 2) => {
      await database.query(
        `INSERT INTO document_processing_jobs (id, document_id, workspace_id, document_revision, kind, status)
         VALUES ($1, $2, $3, $4, 'images', $5)`,
        [randomUUID(), id, workspaceId, revision, status],
      );
    };

    const neverQueued = await upload();
    await withPictures(neverQueued, ["stored", "pending"]);
    const capturedUnderLowerLimit = await upload();
    await withPictures(capturedUnderLowerLimit, ["stored", "stored", "pending", "pending"]);
    await captureJob(capturedUnderLowerLimit, "completed");
    await captureJob(capturedUnderLowerLimit, "queued", 1);
    const queued = await upload();
    await withPictures(queued, ["pending"]);
    await captureJob(queued, "queued");
    const running = await upload();
    await withPictures(running, ["pending"]);
    await captureJob(running, "processing");
    const failed = await upload();
    await withPictures(failed, ["pending"]);
    await captureJob(failed, "failed");
    const settled = await upload();
    await withPictures(settled, ["stored", "skipped"]);
    const linkedOnly = await upload();
    await withPictures(linkedOnly, ["pending"], (position) => `https://cdn.shop.example/meadow-${position}.jpg`);
    const processing = await upload("processing");
    await withPictures(processing, ["pending"]);
    const full = await upload();
    await database.query(
      `INSERT INTO document_images (workspace_id, document_id, role, status, position, source_url, width, height, sha256, renditions)
       SELECT $1, $2, 'inline', 'stored', n, 'embedded:' || lpad(to_hex(n), 64, '0'), 800, 600, 'sha-' || n, $3::jsonb
       FROM generate_series(0, ${MAX_STORED_IMAGES_PER_DOCUMENT - 1}) AS n`,
      [workspaceId, full, JSON.stringify([rendition(320)])],
    );
    await insertImage({ documentId: full, workspaceId, role: "inline", status: "pending", position: MAX_STORED_IMAGES_PER_DOCUMENT, sourceUrl: key(MAX_STORED_IMAGES_PER_DOCUMENT) });
    await insertImage({ documentId, workspaceId, role: "inline", status: "pending", position: 0, sourceUrl: "https://shop.example/ridge.jpg" });
    const ours = new Set([neverQueued, capturedUnderLowerLimit, queued, running, failed, settled, linkedOnly, processing, full, documentId]);

    const candidates = (await repository.listUploadCaptureCandidates({ limit: 1_000, afterDocumentId: null })).filter((upload) => ours.has(upload.documentId));

    const expected = [neverQueued, capturedUnderLowerLimit, linkedOnly].sort();
    expect(candidates).toEqual(expected.map((id) => ({ documentId: id, workspaceId, documentRevision: 2, sourceFilename: null, sourceMimeType: null })));
    await expect(repository.listUploadCaptureCandidates({ limit: 1, afterDocumentId: null })).resolves.toHaveLength(1);
    const after = (await repository.listUploadCaptureCandidates({ limit: 1_000, afterDocumentId: expected[0] })).map((upload) => upload.documentId);
    expect(after.filter((id) => ours.has(id))).toEqual(expected.slice(1));
  });

  it("releases nothing the list leaves out when the list is only what a cut-short read reached", async () => {
    const place = (sourceUrl: string, position: number) =>
      ({ sourceUrl, role: "inline" as const, alt: "", caption: null, position, textOffset: position * 40, pageNumber: null });
    await repository.recordCandidates({ workspaceId, documentId, images: [place("embedded:ridge", 0), place("embedded:ledge", 1)] });

    await repository.recordCandidates({ workspaceId, documentId, images: [place("embedded:ridge", 0)], complete: false });

    const rows = await repository.listForCapture({ workspaceId, documentId });
    expect(rows.map((row) => row.sourceUrl)).toEqual(["embedded:ridge", "embedded:ledge"]);
  });

  it("stores, re-anchors, skips and resets an image as capture decides", async () => {
    const id = await insertImage({ documentId, workspaceId, role: "inline", status: "pending", position: 0, sourceUrl: "https://shop.example/ridge.jpg" });

    await expect(repository.markStored({
      id, chunkId, width: 800, height: 600, sha256: "sha-ridge", sourceEtag: '"r1"', renditions: [rendition(320), rendition(640)],
    })).resolves.toBe(true);
    const otherChunk = randomUUID();
    await repository.reanchor({ id, chunkId: otherChunk });
    const [stored] = await repository.listForCapture({ workspaceId, documentId });
    expect(stored).toMatchObject({ status: "stored", chunkId: otherChunk, sourceEtag: '"r1"', sha256: "sha-ridge" });
    await expect(repository.findServable({ imageId: id, width: 320 })).resolves.not.toBeNull();

    const cleared = await repository.markSkipped(id);
    expect(cleared.map((entry) => entry.width)).toEqual([320, 640]);
    await expect(repository.findServable({ imageId: id, width: 320 })).resolves.toBeNull();
    const [skipped] = await repository.listForCapture({ workspaceId, documentId });
    expect(skipped).toMatchObject({ status: "skipped", renditions: [], sha256: null });
    await expect(repository.markStored({ id: randomUUID(), chunkId: null, width: 1, height: 1, sha256: "x", sourceEtag: null, renditions: [rendition(320)] }))
      .resolves.toBe(false);

    const otherSkipped = await insertImage({ documentId: otherDocumentId, workspaceId: otherWorkspaceId, role: "inline", status: "skipped", position: 0, sourceUrl: "https://shop.example/other.jpg" });
    await repository.resetSkipped({ workspaceId, documentId });
    const [again] = await repository.listForCapture({ workspaceId, documentId });
    expect(again).toMatchObject({ id, status: "pending", renditions: [] });
    const [untouched] = await repository.listForCapture({ workspaceId: otherWorkspaceId, documentId: otherDocumentId });
    expect(untouched).toMatchObject({ id: otherSkipped, status: "skipped" });
  });

  it("skips only the pending rows it is given, in one update, and never touches a stored one", async () => {
    const pending = await insertImage({ documentId, workspaceId, role: "inline", status: "pending", position: 0, sourceUrl: "embedded:a" });
    const racing = await insertImage({ documentId, workspaceId, role: "inline", status: "pending", position: 1, sourceUrl: "embedded:b" });
    const other = await insertImage({ documentId, workspaceId, role: "inline", status: "pending", position: 2, sourceUrl: "embedded:c" });
    await repository.markStored({ id: racing, chunkId, width: 800, height: 600, sha256: "sha-b", sourceEtag: null, renditions: [rendition(320)] });

    await repository.skipPending({ workspaceId, documentId, ids: [pending, racing] });

    const rows = await repository.listForCapture({ workspaceId, documentId });
    expect(rows.map((row) => [row.id, row.status])).toEqual([[pending, "skipped"], [racing, "stored"], [other, "pending"]]);
    expect(rows[1]?.renditions).toHaveLength(1);
  });

  it("never stores or re-anchors an image its document released, and sends a released one it could not sweep to the back", async () => {
    const released = await insertImage({ documentId, workspaceId, role: "inline", status: "pending", position: 0, sourceUrl: "https://shop.example/a.jpg" });
    const later = await insertImage({ documentId, workspaceId, role: "inline", status: "pending", position: 1, sourceUrl: "https://shop.example/b.jpg" });
    await database.query("UPDATE document_images SET document_id = NULL, updated_at = now() - interval '1 hour' WHERE id = $1", [released]);
    await database.query("UPDATE document_images SET document_id = NULL, updated_at = now() - interval '30 minutes' WHERE id = $1", [later]);

    await expect(repository.markStored({
      id: released, chunkId, width: 800, height: 600, sha256: "sha-a", sourceEtag: null, renditions: [rendition(320)],
    })).resolves.toBe(false);
    await repository.reanchor({ id: released, chunkId });
    const [row] = await database.query<{ status: string; chunk_id: string | null }>("SELECT status, chunk_id FROM document_images WHERE id = $1", [released]);
    expect(row).toEqual({ status: "pending", chunk_id: null });

    await repository.touchReleased([released]);
    const order = (await repository.listReleased(500)).map((image) => image.id).filter((id) => id === released || id === later);
    expect(order).toEqual([later, released]);
  });
});
