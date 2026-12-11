import { describe, expect, it } from "vitest";

import { ChonkieChunkingProvider } from "../../src/modules/retrieval/infra/chonkieChunkingProvider.js";
import { RecursiveTextChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/recursiveTextChunkingStrategy.js";
import type { ChunkOutput } from "../../src/modules/retrieval/domain/chunking/chunkingStrategy.js";
import { findLinkSpans, keepLinksWhole } from "../../src/modules/retrieval/domain/chunking/linkBoundaries.js";

const config = {
  fixedWindowChunkSize: 800,
  fixedWindowChunkOverlap: 120,
  structuredMinChunkSize: 28,
  structuredMaxChunkSize: 220,
};

const filler = (seed: number, length: number): string => {
  const words = ["journey", "stillness", "silence", "practice", "circle", "breath", "listening", "pathway"];
  let out = "";
  let i = seed;
  while (out.length < length) {
    out += `${words[i % words.length]} `;
    i += 3;
  }
  return out.trim().slice(0, length);
};

const buildCatalog = (count: number): string =>
  Array.from({ length: count }, (_, i) => {
    const slug = `${String(1234500 + i)}-sample-retreat-${filler(i, 40).replace(/ /g, "-")}`;
    return [
      `### Retreat ${i}`,
      "Residential retreat at Harbour House. Category: Meditation. Duration: WEEKEND.",
      // One unpunctuated paragraph longer than the chunk size: the provider has no delimiter to
      // cut at, so it cuts by length, wherever that lands.
      `${filler(i, 700 + ((i * 53) % 300))} This is the start of a great journey! Course page: https://courses.example/edition/${slug}/`,
      "Dates, times, costs and signup: not in this document. They are on the course page above and on the calendar https://courses.example/calendar/ ; reception confirms.",
    ].join("\n");
  }).join("\n\n");

const toChunks = (source: string, ranges: Array<[number, number]>): ChunkOutput[] =>
  ranges.map(([startOffset, endOffset], chunkIndex) => ({
    chunkIndex,
    content: source.slice(startOffset, endOffset),
    startOffset,
    endOffset,
  }));

const SEPARATOR = "| --- | --- |";
const tableOf = (rows: number): string =>
  ["| Item | Price |", SEPARATOR, ...Array.from({ length: rows }, (_, i) => `| Item ${i} | ${10 + i} EUR |`)].join("\n");

const cutsInsideLink = (source: string, chunks: ChunkOutput[]): number[] => {
  const spans = findLinkSpans(source);
  return chunks
    .slice(0, -1)
    .map((chunk) => chunk.endOffset)
    .filter((end) => spans.some((span) => span.start < end && end < span.end));
};

describe("recursive chunking keeps links whole", () => {
  it("never ends a chunk inside a URL for a catalogue-shaped document", async () => {
    const source = buildCatalog(40);
    const strategy = new RecursiveTextChunkingStrategy(new ChonkieChunkingProvider());

    const chunks = await strategy.chunk({ title: "Catalogue", content: source, config });

    expect(chunks.length).toBeGreaterThan(10);
    expect(cutsInsideLink(source, chunks)).toEqual([]);
    for (const chunk of chunks) {
      expect(chunk.content).toBe(source.slice(chunk.startOffset, chunk.endOffset));
      expect(chunk.content.length).toBeGreaterThan(0);
    }
    for (let i = 1; i < chunks.length; i += 1) {
      expect(chunks[i].startOffset).toBeGreaterThanOrEqual(chunks[i - 1].endOffset);
    }
    expect(chunks.map((chunk) => chunk.chunkIndex)).toEqual(chunks.map((_, i) => i));
  });
});

describe("keepLinksWhole", () => {
  it("keeps the header rows of split table chunks when a prose boundary moves", () => {
    const link = "https://shop.example/catalog/with-a-fairly-long-path-segment/";
    const prose = `${"Opening words for the catalog. ".repeat(20)}See ${link} for the full range.`;
    const source = `${prose}\n\n${tableOf(60)}\n\nPrices exclude delivery.`;
    const cut = source.indexOf(link) + 12;

    const provided = [
      { chunkIndex: 0, content: source.slice(0, cut), startOffset: 0, endOffset: cut },
      { chunkIndex: 1, content: source.slice(cut, source.indexOf("| Item 0")), startOffset: cut, endOffset: source.indexOf("| Item 0") },
      {
        chunkIndex: 2,
        content: `| Item | Price |\n${SEPARATOR}\n| Item 0 | 10 EUR |`,
        startOffset: source.indexOf("| Item 0"),
        endOffset: source.indexOf("| Item 1 "),
      },
      {
        chunkIndex: 3,
        content: `| Item | Price |\n${SEPARATOR}\n| Item 1 | 11 EUR |`,
        startOffset: source.indexOf("| Item 1 "),
        endOffset: source.indexOf("| Item 2 "),
      },
    ];

    const result = keepLinksWhole(source, provided, 800);

    expect(result[0].endOffset).toBe(source.indexOf(link) + link.length);
    expect(result.at(-2)).toBe(provided[2]);
    expect(result.at(-1)).toBe(provided[3]);
    expect(result.at(-1)?.content.startsWith("| Item | Price |")).toBe(true);
    expect(result.map((chunk) => chunk.chunkIndex)).toEqual(result.map((_, i) => i));
  });

  it("leaves a boundary alone when the next chunk is provider-shaped", () => {
    const source = "Intro see https://shop.example/catalog/path/ now\n\n| a | b |\n| - | - |\n| 1 | 2 |";
    const cut = source.indexOf("shop.example") + 4;
    const chunks: ChunkOutput[] = [
      { chunkIndex: 0, content: source.slice(0, cut), startOffset: 0, endOffset: cut },
      { chunkIndex: 1, content: `HEADER\n${source.slice(cut)}`, startOffset: cut, endOffset: source.length },
    ];

    expect(keepLinksWhole(source, chunks, 800)).toBe(chunks);
  });

  const url = "https://courses.example/edition/0012345-some-long-slug/";
  const text = `Intro text here. Course page: ${url} and then more words follow after it.`;
  const urlStart = text.indexOf(url);
  const urlEnd = urlStart + url.length;

  it("moves a boundary inside a bare URL to the URL end and drops the empty tail", () => {
    const cut = urlStart + 10;
    const result = keepLinksWhole(text, toChunks(text, [[0, cut], [cut, text.length]]), 800);

    expect(result.map((c) => c.endOffset)).toEqual([urlEnd, text.length]);
    expect(result[1].startOffset).toBe(urlEnd + 1);
    expect(result[1].content).toBe("and then more words follow after it.");
  });

  it("removes a following chunk that lies entirely inside the extension", () => {
    const a = urlStart + 5;
    const b = urlStart + 20;
    const result = keepLinksWhole(text, toChunks(text, [[0, a], [a, b], [b, text.length]]), 800);

    expect(result.map((c) => [c.startOffset, c.endOffset])).toEqual([
      [0, urlEnd],
      [urlEnd + 1, text.length],
    ]);
    expect(result.map((c) => c.chunkIndex)).toEqual([0, 1]);
  });

  it("keeps boundaries at a link's start or end unchanged", () => {
    const atStart = toChunks(text, [[0, urlStart - 1], [urlStart, text.length]]);
    const atEnd = toChunks(text, [[0, urlEnd], [urlEnd + 1, text.length]]);

    expect(keepLinksWhole(text, atStart, 800)).toEqual(atStart);
    expect(keepLinksWhole(text, atEnd, 800)).toEqual(atEnd);
  });

  it("keeps a Markdown link whole when the boundary is in its text or its target", () => {
    const md = "See the [course page for details](https://courses.example/edition/abc/) today, thanks.";
    const linkEnd = md.indexOf(")") + 1;
    for (const cut of [md.indexOf("course") + 3, md.indexOf("https") + 8]) {
      const result = keepLinksWhole(md, toChunks(md, [[0, cut], [cut, md.length]]), 800);
      expect(result[0].content).toBe(md.slice(0, linkEnd));
      expect(result[1].content).toBe("today, thanks.");
    }
  });

  it("keeps an image and an autolink whole", () => {
    const img = "Look ![a diagram](https://img.example/d.png) here and <https://auto.example/x/y> there.";
    const cutImg = img.indexOf("diagram");
    const cutAuto = img.indexOf("auto.example") + 2;
    const result = keepLinksWhole(img, toChunks(img, [[0, cutImg], [cutImg, cutAuto], [cutAuto, img.length]]), 800);

    expect(result[0].content).toBe("Look ![a diagram](https://img.example/d.png)");
    expect(result[1].content).toBe("here and <https://auto.example/x/y>");
    expect(result[2].content).toBe("there.");
  });

  it("moves the boundary to the link start when the link tail exceeds the overflow bound", () => {
    const longUrl = `https://long.example/${"a".repeat(2000)}`;
    const source = `Lead sentence. ${longUrl} trailing.`;
    const cut = source.indexOf(longUrl) + 1000;
    const result = keepLinksWhole(source, toChunks(source, [[0, cut], [cut, source.length]]), 800);

    expect(result[0].content).toBe("Lead sentence.");
    expect(result[1].content).toBe(`${longUrl} trailing.`);
    expect(result[1].startOffset).toBe(source.indexOf(longUrl));
  });

  it("leaves a link that fills its whole chunk and is too long untouched", () => {
    const longUrl = `https://long.example/${"a".repeat(2000)}`;
    const chunks = toChunks(longUrl, [[0, 1000], [1000, longUrl.length]]);

    expect(keepLinksWhole(longUrl, chunks, 800)).toEqual(chunks);
  });

  it("handles adjacent links across consecutive boundaries", () => {
    const source = "A https://one.example/aaaa B https://two.example/bbbb C";
    const c1 = source.indexOf("one.example") + 3;
    const c2 = source.indexOf("two.example") + 3;
    const result = keepLinksWhole(source, toChunks(source, [[0, c1], [c1, c2], [c2, source.length]]), 800);

    expect(result.map((c) => c.content)).toEqual(["A https://one.example/aaaa", "B https://two.example/bbbb", "C"]);
  });

  it("scans adversarial megabyte inputs in bounded time", () => {
    const inputs = ["a".repeat(1_000_000), "[".repeat(1_000_000), "[a](".repeat(250_000)];
    const started = Date.now();

    for (const input of inputs) {
      expect(findLinkSpans(input)).toEqual([]);
    }

    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("ends a bare URL at the first character that cannot be part of one", () => {
    const cjk = "詳細はhttps://x.example/page。これは続きの文章であり、リンクではありません。";
    const cell = "| a | https://b.example/y|next|cell |";
    const sentence = "Visit https://x.example/page/one, then https://y.example/two. Done (see https://z.example/three).";

    const texts = (input: string): string[] => findLinkSpans(input).map((span) => input.slice(span.start, span.end));

    expect(texts(cjk)).toEqual(["https://x.example/page"]);
    expect(texts(cell)).toEqual(["https://b.example/y"]);
    expect(texts(sentence)).toEqual([
      "https://x.example/page/one",
      "https://y.example/two",
      "https://z.example/three",
    ]);
  });

  it("does not touch text without links, including CJK text", () => {
    const cjk = "これは文章です。".repeat(20);
    const chunks = toChunks(cjk, [[0, 50], [50, cjk.length]]);

    expect(keepLinksWhole(cjk, chunks, 800)).toBe(chunks);
  });
});
