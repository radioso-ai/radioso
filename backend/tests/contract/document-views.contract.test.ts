import request from "supertest";
import { describe, expect, it } from "vitest";

import { InMemoryDocumentImageRows } from "../support/inMemoryDocumentImageRows.js";
import { adminSessionHeaders, createTestApp, issueTestSession } from "../support/testApp.js";

type TestApp = ReturnType<typeof createTestApp>;

const PDF_BYTES = Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");

const importFile = async (
  app: TestApp["app"],
  session: Awaited<ReturnType<typeof issueTestSession>>,
  file: { bytes: Buffer; filename: string; contentType: string },
): Promise<string> => {
  const response = await request(app)
    .post("/api/v1/document/import")
    .set(adminSessionHeaders(session))
    .attach("file", file.bytes, { filename: file.filename, contentType: file.contentType })
    .expect(202);
  return response.body.documentId as string;
};

const typeDocument = async (app: TestApp["app"], session: Awaited<ReturnType<typeof issueTestSession>>, content: string): Promise<string> => {
  const response = await request(app)
    .post("/api/v1/document/")
    .set(adminSessionHeaders(session))
    .send({ title: "Opening hours", content })
    .expect(202);
  return response.body.documentId as string;
};

/** Sets stored fields directly: the text the worker would have written, or a name the upload gave. */
const storeFields = (repositories: TestApp["repositories"], documentId: string, fields: { markdownContent?: string; sourceFilename?: string }): void => {
  const document = repositories.documentRepository.items.get(documentId);
  if (!document) throw new Error(`No document ${documentId}`);
  repositories.documentRepository.items.set(documentId, { ...document, ...fields });
};

describe("a document's original file", () => {
  it("names the stored file on the detail, and none for a document typed in", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "document-original-detail@example.com");
    const uploaded = await importFile(app, session, { bytes: PDF_BYTES, filename: "harbour-light.pdf", contentType: "application/pdf" });
    const typed = await typeDocument(app, session, "Open from nine to five.");

    const uploadedDetail = await request(app).get(`/api/v1/document/${uploaded}`).set(adminSessionHeaders(session)).expect(200);
    const typedDetail = await request(app).get(`/api/v1/document/${typed}`).set(adminSessionHeaders(session)).expect(200);

    expect(uploadedDetail.body.original).toEqual({ filename: "harbour-light.pdf", sizeBytes: PDF_BYTES.length, kind: "pdf" });
    expect(typedDetail.body.original).toBeNull();
  });

  it("keeps an uploaded file's name as the browser sent it, in any script", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "document-original-name@example.com");
    const documentId = await importFile(app, session, { bytes: PDF_BYTES, filename: "Größe 価格表.pdf", contentType: "application/pdf" });

    const detail = await request(app).get(`/api/v1/document/${documentId}`).set(adminSessionHeaders(session)).expect(200);

    expect(detail.body.original).toMatchObject({ filename: "Größe 価格表.pdf" });
  });

  it("serves a PDF's bytes as an attachment that never runs in the page", async () => {
    const { app, repositories } = createTestApp();
    const session = await issueTestSession(app, "document-original-pdf@example.com");
    const documentId = await importFile(app, session, { bytes: PDF_BYTES, filename: "harbour-light.pdf", contentType: "application/pdf" });
    storeFields(repositories, documentId, { sourceFilename: "Hafenlicht Größe 2.pdf" });

    const response = await request(app)
      .get(`/api/v1/document/${documentId}/original`)
      .set(adminSessionHeaders(session))
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);

    expect((response.body as Buffer).equals(PDF_BYTES)).toBe(true);
    expect(response.headers["content-type"]).toBe("application/pdf");
    expect(response.headers["content-length"]).toBe(String(PDF_BYTES.length));
    expect(response.headers["content-disposition"]).toBe(
      "attachment; filename=\"Hafenlicht Gr__e 2.pdf\"; filename*=UTF-8''Hafenlicht%20Gr%C3%B6%C3%9Fe%202.pdf",
    );
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["content-security-policy"]).toBe("sandbox; default-src 'none'");
    expect(response.headers["cache-control"]).toBe("private, no-store");
  });

  it("decides the type from the bytes, never from the type the upload declared", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "document-original-type@example.com");
    const documentId = await importFile(app, session, {
      bytes: Buffer.from("<html><script>alert(1)</script></html>"),
      filename: "notes.pdf",
      contentType: "application/pdf",
    });

    const response = await request(app).get(`/api/v1/document/${documentId}/original`).set(adminSessionHeaders(session)).expect(200);

    expect(response.headers["content-type"]).toBe("application/octet-stream");
    expect(response.headers["content-disposition"]).toBe("attachment; filename=\"notes.pdf\"; filename*=UTF-8''notes.pdf");
  });

  it("answers 404 for a document that keeps no file, and for one that does not exist", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "document-original-missing@example.com");
    const typed = await typeDocument(app, session, "Open from nine to five.");

    const none = await request(app).get(`/api/v1/document/${typed}/original`).set(adminSessionHeaders(session)).expect(404);
    await request(app).get("/api/v1/document/7d0f3b8e-1c1a-4c55-9b8b-2a4f0f6f1d10/original").set(adminSessionHeaders(session)).expect(404);

    expect(none.body.error).toMatchObject({ message: "The document has no stored file" });
  });

  it("asks for a session", async () => {
    const { app } = createTestApp();

    await request(app).get("/api/v1/document/7d0f3b8e-1c1a-4c55-9b8b-2a4f0f6f1d10/original").expect(401);
    await request(app).get("/api/v1/document/7d0f3b8e-1c1a-4c55-9b8b-2a4f0f6f1d10/reading").expect(401);
  });
});

describe("a document's text as the agent reads it", () => {
  it("reads a PDF page by page, its pictures in their place and its figures apart from its text", async () => {
    const documentImageRows = new InMemoryDocumentImageRows();
    const { app, repositories } = createTestApp({ documentImageRows });
    const session = await issueTestSession(app, "document-reading-pdf@example.com");
    const documentId = await importFile(app, session, { bytes: PDF_BYTES, filename: "harbour-light.pdf", contentType: "application/pdf" });
    const storedText = [
      "Harbour light controller",
      "",
      "<!-- page 2 -->",
      "Connecting the controller",
      "",
      `<!-- figure ${"ab".repeat(8)} -->`,
      "> The settings dialog with the speed row highlighted.",
      ">",
      "> Speed: 19200 baud",
      "",
      "Then restart the controller.",
    ].join("\n");
    storeFields(repositories, documentId, { markdownContent: storedText });
    const workspaceId = repositories.documentRepository.items.get(documentId)?.workspaceId ?? "";
    const dialog = documentImageRows.seed({
      workspaceId, documentId, sourceUrl: `embedded:${"ab".repeat(32)}`, role: "inline", status: "stored", sha256: "ab".repeat(32),
      textOffset: storedText.indexOf("> The settings dialog"), pageNumber: 2, width: 800, height: 600,
      renditions: [320, 640, 2048].map((width) => ({ width, height: width, bucket: "b", objectPath: `p${width}`, generation: null, sizeBytes: 10 })),
    });
    documentImageRows.seed({ workspaceId, documentId, sourceUrl: `embedded:${"cd".repeat(32)}`, role: "inline", status: "skipped", textOffset: 0, pageNumber: 1 });

    const reading = await request(app).get(`/api/v1/document/${documentId}/reading`).set(adminSessionHeaders(session)).expect(200);
    const detail = await request(app).get(`/api/v1/document/${documentId}`).set(adminSessionHeaders(session)).expect(200);

    expect(reading.body).toEqual({
      documentId,
      pages: [
        { pageNumber: 1, sections: [{ kind: "text", text: "Harbour light controller" }] },
        {
          pageNumber: 2,
          sections: [
            { kind: "text", text: "Connecting the controller" },
            { kind: "picture", imageId: dialog.id },
            { kind: "figure", description: "The settings dialog with the speed row highlighted.", markdown: "Speed: 19200 baud" },
            { kind: "text", text: "Then restart the controller." },
          ],
        },
      ],
    });
    expect(detail.body.images).toEqual([
      expect.objectContaining({
        id: dialog.id,
        pageNumber: 2,
        fullSizeSrc: expect.stringMatching(new RegExp(`/api/v1/public/reply-images/${dialog.id}/2048$`)),
      }),
      expect.objectContaining({ status: "skipped", pageNumber: 1 }),
    ]);
    expect(detail.body.images[0]).not.toHaveProperty("textOffset");
  });

  it("reads typed text as markdown in one unpaged section", async () => {
    const { app, repositories } = createTestApp();
    const session = await issueTestSession(app, "document-reading-typed@example.com");
    const documentId = await typeDocument(app, session, "## Hours\n\nOpen from nine to five.");
    const markdownContent = repositories.documentRepository.items.get(documentId)?.markdownContent ?? "";

    const response = await request(app).get(`/api/v1/document/${documentId}/reading`).set(adminSessionHeaders(session)).expect(200);

    expect(response.body).toEqual({ documentId, pages: [{ pageNumber: null, sections: [{ kind: "markdown", markdown: markdownContent }] }] });
  });

  it("answers 404 for a document that does not exist", async () => {
    const { app } = createTestApp();
    const session = await issueTestSession(app, "document-reading-missing@example.com");

    await request(app).get("/api/v1/document/7d0f3b8e-1c1a-4c55-9b8b-2a4f0f6f1d10/reading").set(adminSessionHeaders(session)).expect(404);
  });
});
