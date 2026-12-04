import request from "supertest";
import { describe, expect, it } from "vitest";

import { InMemoryDocumentImageRows } from "../support/inMemoryDocumentImageRows.js";
import { adminSessionHeaders, createTestApp, issueTestSession } from "../support/testApp.js";

describe("document detail images", () => {
  it("lists the pictures a document's content names, with the addresses of each stored copy", async () => {
    const documentImageRows = new InMemoryDocumentImageRows();
    const { app, repositories } = createTestApp({ documentImageRows });
    const session = await issueTestSession(app, "document-images@example.com");
    const created = await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "A Field Guide to Alpine Flowers", content: "The guide walks through every meadow above the tree line." })
      .expect(202);
    const documentId = created.body.documentId as string;
    const workspaceId = repositories.documentRepository.items.get(documentId)?.workspaceId ?? "";
    const cover = documentImageRows.seed({
      workspaceId, documentId, sourceUrl: "https://cdn.shop.example/cover.jpg", role: "primary", position: 0, status: "stored",
      width: 1200, height: 900, sha256: "sha-cover",
      renditions: [320, 640, 2048].map((width) => ({ width, height: width, bucket: "b", objectPath: `p${width}`, generation: null, sizeBytes: 10 })),
    });
    const pixel = documentImageRows.seed({
      workspaceId, documentId, sourceUrl: "https://track.shop.example/pixel.gif", role: "inline", position: 1, status: "skipped",
    });

    const response = await request(app).get(`/api/v1/document/${documentId}`).set(adminSessionHeaders(session)).expect(200);

    expect(response.body.images).toEqual([
      expect.objectContaining({
        id: cover.id,
        role: "primary",
        status: "stored",
        width: 1200,
        height: 900,
        sourceUrl: "https://cdn.shop.example/cover.jpg",
        siteWide: false,
        src: expect.stringMatching(new RegExp(`/api/v1/public/reply-images/${cover.id}/640$`)),
        srcSet: expect.stringMatching(new RegExp(`/${cover.id}/320 320w, .+/${cover.id}/640 640w$`)),
        fullSizeSrc: expect.stringMatching(new RegExp(`/api/v1/public/reply-images/${cover.id}/2048$`)),
      }),
      {
        id: pixel.id, role: "inline", status: "skipped", alt: "", caption: null, width: null, height: null,
        sourceUrl: "https://track.shop.example/pixel.gif", siteWide: false,
      },
    ]);
  });

  it("marks a main picture that more than five documents share as site-wide, as answers treat it", async () => {
    const documentImageRows = new InMemoryDocumentImageRows();
    const { app, repositories } = createTestApp({ documentImageRows });
    const session = await issueTestSession(app, "document-images-banner@example.com");
    const documentIds: string[] = [];
    for (const index of [1, 2, 3, 4, 5, 6]) {
      const created = await request(app)
        .post("/api/v1/document/")
        .set(adminSessionHeaders(session))
        .send({ title: `Page ${index}`, content: `Page ${index} of the shop.` })
        .expect(202);
      documentIds.push(created.body.documentId as string);
    }
    const workspaceId = repositories.documentRepository.items.get(documentIds[0] ?? "")?.workspaceId ?? "";
    for (const documentId of documentIds) {
      documentImageRows.seed({
        workspaceId, documentId, sourceUrl: "https://cdn.shop.example/banner.jpg", role: "primary", position: 0, status: "stored",
        width: 1600, height: 400, sha256: "sha-banner",
        renditions: [{ width: 640, height: 160, bucket: "b", objectPath: "p", generation: null, sizeBytes: 10 }],
      });
    }

    const response = await request(app).get(`/api/v1/document/${documentIds[0] ?? ""}`).set(adminSessionHeaders(session)).expect(200);

    expect(response.body.images).toEqual([expect.objectContaining({ role: "primary", status: "stored", siteWide: true })]);
  });

  it("lists a pending picture after five hundred stored ones as over the limit, and one before them as pending", async () => {
    const documentImageRows = new InMemoryDocumentImageRows();
    const { app, repositories } = createTestApp({ documentImageRows });
    const session = await issueTestSession(app, "document-images-limit@example.com");
    const created = await request(app)
      .post("/api/v1/document/")
      .set(adminSessionHeaders(session))
      .send({ title: "A Field Guide to Alpine Meadows", content: "Fifty-two meadows, one picture each." })
      .expect(202);
    const documentId = created.body.documentId as string;
    const workspaceId = repositories.documentRepository.items.get(documentId)?.workspaceId ?? "";
    for (const position of Array.from({ length: 52 }, (_unused, index) => index)) {
      documentImageRows.seed({
        workspaceId, documentId, sourceUrl: `https://cdn.shop.example/meadow-${position}.jpg`, role: "inline", position,
        ...(position !== 49 && position !== 51
          ? { status: "stored" as const, width: 800, height: 600, sha256: `sha-${position}`, renditions: [{ width: 640, height: 480, bucket: "b", objectPath: `p${position}`, generation: null, sizeBytes: 10 }] }
          : {}),
      });
    }

    const response = await request(app).get(`/api/v1/document/${documentId}`).set(adminSessionHeaders(session)).expect(200);

    expect((response.body.images as Array<{ status: string }>).map((image) => image.status)).toEqual([
      ...Array.from({ length: 49 }, () => "stored"), "pending", "stored", "over_limit",
    ]);
  });
});
