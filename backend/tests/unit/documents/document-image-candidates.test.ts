import { describe, expect, it } from "vitest";

import {
  embeddedImageSource,
  hasPendingKeptImage,
  isEmbeddedImageSource,
  listedImageStatuses,
  placeDocumentImages,
  unfinishedKeptImages,
} from "../../../src/modules/documents/domain/documentImageCandidates.js";

const CONTENT = [
  "# Alpine Flowers",
  "",
  "The guide walks through every meadow above the tree line.",
  "",
  "Gentians on the ridge above the village",
  "",
  "Edelweiss grows on limestone ledges.",
].join("\n");

const offsetAfter = (text: string, passage: string): number => text.indexOf(passage) + passage.length;

describe("placeDocumentImages", () => {
  it("keeps metadata images first, then inline ones, each address once, numbered in that order", () => {
    const placed = placeDocumentImages({
      content: CONTENT,
      storedText: CONTENT,
      candidates: [
        { sourceUrl: "https://cdn.shop.example/ridge.jpg", role: "inline", alt: "Gentians", textOffset: offsetAfter(CONTENT, "tree line.") },
        { sourceUrl: "https://cdn.shop.example/cover.jpg", role: "primary" },
        { sourceUrl: "https://cdn.shop.example/ridge.jpg", role: "inline", alt: "Again", textOffset: 0 },
      ],
    });

    expect(placed).toEqual([
      { sourceUrl: "https://cdn.shop.example/cover.jpg", role: "primary", alt: "", caption: null, position: 0, textOffset: null },
      { sourceUrl: "https://cdn.shop.example/ridge.jpg", role: "inline", alt: "Gentians", caption: null, position: 1, textOffset: offsetAfter(CONTENT, "tree line.") },
    ]);
  });

  it("drops an address that is not absolute http(s), too long, or an SVG file", () => {
    const placed = placeDocumentImages({
      content: CONTENT,
      storedText: CONTENT,
      candidates: [
        { sourceUrl: "/relative.jpg", role: "primary" },
        { sourceUrl: "data:image/png;base64,AAAA", role: "primary" },
        { sourceUrl: "ftp://files.shop.example/a.jpg", role: "primary" },
        { sourceUrl: `https://cdn.shop.example/${"a".repeat(2100)}.jpg`, role: "primary" },
        { sourceUrl: "https://cdn.shop.example/logo.SVG", role: "inline", textOffset: 0 },
        { sourceUrl: "https://cdn.shop.example/kept.jpg", role: "primary" },
      ],
    });

    expect(placed.map((image) => image.sourceUrl)).toEqual(["https://cdn.shop.example/kept.jpg"]);
  });

  it("keeps alt text and caption on one line, without control characters, and within bounds", () => {
    const [image] = placeDocumentImages({
      content: CONTENT,
      storedText: CONTENT,
      candidates: [{
        sourceUrl: "https://cdn.shop.example/ridge.jpg",
        role: "inline",
        alt: "  Gentians\u0000 in\nbloom  ",
        caption: "x".repeat(800),
        textOffset: 0,
      }],
    });

    expect(image?.alt).toBe("Gentians in bloom");
    expect(image?.caption).toHaveLength(500);
  });

  it("caps metadata images at three and inline images at twenty-four", () => {
    const placed = placeDocumentImages({
      content: CONTENT,
      storedText: CONTENT,
      candidates: [
        ...Array.from({ length: 5 }, (_value, index) => ({ sourceUrl: `https://cdn.shop.example/p${index}.jpg`, role: "primary" as const })),
        ...Array.from({ length: 30 }, (_value, index) => ({ sourceUrl: `https://cdn.shop.example/i${index}.jpg`, role: "inline" as const, textOffset: 0 })),
      ],
    });

    expect(placed.filter((image) => image.role === "primary")).toHaveLength(3);
    expect(placed.filter((image) => image.role === "inline")).toHaveLength(24);
  });

  it("moves an inline image's offset to where the same text sits in the stored document", () => {
    const stored = `Alpine Flowers\n\nThe guide walks through every meadow above the tree line.\n\nGentians on the ridge above the village\n\nEdelweiss grows on limestone ledges.`;

    const [image] = placeDocumentImages({
      content: CONTENT,
      storedText: stored,
      candidates: [{ sourceUrl: "https://cdn.shop.example/ridge.jpg", role: "inline", textOffset: offsetAfter(CONTENT, "tree line.") }],
    });

    expect(stored.slice(0, image?.textOffset ?? 0)).toMatch(/tree line\.$/);
  });

  it("leaves an inline image unplaced when its text is not in the stored document, and gives a primary image no offset", () => {
    const placed = placeDocumentImages({
      content: CONTENT,
      storedText: "Something else entirely, cropped by the sanitiser.",
      candidates: [
        { sourceUrl: "https://cdn.shop.example/ridge.jpg", role: "inline", textOffset: offsetAfter(CONTENT, "tree line.") },
        { sourceUrl: "https://cdn.shop.example/cover.jpg", role: "primary", textOffset: 12 },
        { sourceUrl: "https://cdn.shop.example/nowhere.jpg", role: "inline", textOffset: -4 },
      ],
    });

    expect(placed.map((image) => [image.sourceUrl, image.textOffset])).toEqual([
      ["https://cdn.shop.example/cover.jpg", null],
      ["https://cdn.shop.example/ridge.jpg", null],
      ["https://cdn.shop.example/nowhere.jpg", null],
    ]);
  });

  it("places an image at the start of the text at offset zero", () => {
    const [image] = placeDocumentImages({
      content: CONTENT,
      storedText: CONTENT,
      candidates: [{ sourceUrl: "https://cdn.shop.example/ridge.jpg", role: "inline", textOffset: 0 }],
    });

    expect(image?.textOffset).toBe(0);
  });

  describe("pictures embedded in an uploaded file", () => {
    const key = embeddedImageSource("ab".repeat(32));

    it("keeps an embedded picture's key only from the document's own file, never from a page or a connector", () => {
      const candidates = [{ sourceUrl: key, role: "inline" as const, textOffset: 0 }];

      expect(placeDocumentImages({ content: CONTENT, storedText: CONTENT, candidates })).toEqual([]);
      expect(placeDocumentImages({ content: CONTENT, storedText: CONTENT, candidates, embedded: true }).map((image) => image.sourceUrl)).toEqual([key]);
      expect(placeDocumentImages({
        content: CONTENT, storedText: CONTENT, embedded: true,
        candidates: [{ sourceUrl: "embedded:not-a-hash", role: "inline", textOffset: 0 }],
      })).toEqual([]);
      expect(isEmbeddedImageSource(key)).toBe(true);
      expect(isEmbeddedImageSource("https://cdn.shop.example/ridge.jpg")).toBe(false);
    });

    it("anchors a picture at the figure the stored text names it by, with that figure's description as its alt text", () => {
      const stored = [
        "# Alpine Flowers",
        "",
        "The guide walks through every meadow above the tree line.",
        "",
        `<!-- figure ${"ab".repeat(8)} -->`,
        "> Gentians in flower on the ridge.",
        ">",
        "> Colour: blue",
        "",
        "Gentians on the ridge above the village",
      ].join("\n");

      const [image] = placeDocumentImages({
        content: CONTENT, storedText: stored, embedded: true,
        candidates: [{ sourceUrl: key, role: "inline", alt: "", textOffset: CONTENT.indexOf("Gentians on the ridge") }],
      });

      expect(image?.textOffset).toBe(stored.indexOf("> Gentians in flower"));
      expect(image?.alt).toBe("Gentians in flower on the ridge.");
    });

    it("keeps the offset as it is when the text read is the start of the stored text", () => {
      const start = CONTENT.slice(0, CONTENT.indexOf("Edelweiss") - 2);
      const [image] = placeDocumentImages({
        content: start, storedText: CONTENT, embedded: true,
        candidates: [{ sourceUrl: key, role: "inline", textOffset: start.indexOf("Gentians on the ridge") }],
      });

      expect(image?.textOffset).toBe(CONTENT.indexOf("Gentians on the ridge"));
    });
  });
});

describe("the per-document image limit", () => {
  const imagesWith = (statuses: Array<"pending" | "stored" | "skipped">) =>
    statuses.map((status, position) => ({ id: `image-${position}`, position, status }));

  it("lists a pending image past the first twelve the document keeps as over the limit, a skipped one holding no place", () => {
    const images = imagesWith([
      ...Array.from({ length: 11 }, () => "stored" as const),
      "skipped",
      "pending",
      "stored",
      "pending",
      "pending",
    ]);

    expect(listedImageStatuses(images).map((image) => image.status)).toEqual([
      ...Array.from({ length: 11 }, () => "stored"),
      "skipped",
      "pending",
      "stored",
      "over_limit",
      "over_limit",
    ]);
  });

  it("lists as pending, never over the limit, a picture the next capture fetches because pictures before it are still pending", () => {
    const images = imagesWith(["pending", "pending", ...Array.from({ length: 5 }, () => "stored" as const), ...Array.from({ length: 7 }, () => "pending" as const)]);

    expect(listedImageStatuses(images).map((image) => image.status)).toEqual([
      "pending", "pending", ...Array.from({ length: 5 }, () => "stored"), ...Array.from({ length: 7 }, () => "pending"),
    ]);
    expect(hasPendingKeptImage(images)).toBe(true);
  });

  it("finds the pending images a run left among those the document keeps, counting only stored ones before them", () => {
    const busy = imagesWith(["stored", "pending", ...Array.from({ length: 11 }, () => "stored" as const), "pending"]);
    const full = imagesWith([...Array.from({ length: 12 }, () => "stored" as const), "pending", "pending"]);
    const unreached = imagesWith(["stored", "pending", "pending", "skipped"]);

    expect(unfinishedKeptImages(busy).map((image) => image.id)).toEqual(["image-1"]);
    expect(unfinishedKeptImages(full)).toEqual([]);
    expect(unfinishedKeptImages(unreached).map((image) => image.id)).toEqual(["image-1", "image-2"]);
  });
});
