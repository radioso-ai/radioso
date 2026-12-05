import { describe, expect, it } from "vitest";

import { InMemoryDocumentImages } from "../support/inMemoryDocumentImages.js";

const KEY = "c0ffee1234567890";

const seed = () => {
  const images = new InMemoryDocumentImages();
  images.add("ws", {
    id: "img-figure", documentId: "doc-1", chunkId: "chunk-4", role: "inline", position: 1, alt: "", caption: null,
    width: 10, height: 10, sha256: `${KEY}${"0".repeat(48)}`,
  });
  for (const chunk of ["chunk-4", "chunk-5", "chunk-6"]) images.addChunkFigureKeys("doc-1", chunk, [KEY]);
  return images;
};
const read = (images: InMemoryDocumentImages, chunkIds: string[]) =>
  images.listStoredForEvidence({ workspaceId: "ws", documentIds: ["doc-1"], chunkIds, sharedDocumentCountLimit: 6 });

describe("InMemoryDocumentImages evidence reading", () => {
  it("carries a figure's picture on the first cited chunk in evidence order, once", async () => {
    const images = seed();

    expect((await read(images, ["chunk-6", "chunk-9", "chunk-4"])).map((row) => [row.id, row.citedChunkId])).toEqual([["img-figure", "chunk-6"]]);
    expect((await read(images, ["chunk-4", "chunk-6"])).map((row) => row.citedChunkId)).toEqual(["chunk-4"]);
  });

  it("finds nothing through a chunk outside the reading or of another document", async () => {
    const images = seed();
    images.addChunkFigureKeys("doc-2", "chunk-7", [KEY]);

    expect(await read(images, ["chunk-7", "chunk-9"])).toEqual([]);
  });
});
