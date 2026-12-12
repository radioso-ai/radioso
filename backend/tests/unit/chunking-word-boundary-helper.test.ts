import { describe, expect, it } from "vitest";

import type { ChunkOutput } from "../../src/modules/retrieval/domain/chunking/chunkingStrategy.js";
import { findLinkSpans } from "../../src/modules/retrieval/domain/chunking/linkBoundaries.js";
import { settleChunkBoundaries } from "../../src/modules/retrieval/domain/chunking/settleChunkBoundaries.js";
import {
  MAX_WORD_BOUNDARY_SHIFT,
  keepWordsWhole,
} from "../../src/modules/retrieval/domain/chunking/wordBoundaries.js";

/** Chunks cut at the given offsets, the way a provider that ignores word edges would. */
const cutAt = (source: string, ...cuts: number[]): ChunkOutput[] => {
  const edges = [0, ...cuts, source.length];
  return edges.slice(0, -1).map((startOffset, chunkIndex) => ({
    chunkIndex,
    content: source.slice(startOffset, edges[chunkIndex + 1]),
    startOffset,
    endOffset: edges[chunkIndex + 1],
  }));
};

const contents = (chunks: ChunkOutput[]): string[] => chunks.map((chunk) => chunk.content);

const expectWellFormed = (source: string, chunks: ChunkOutput[]): void => {
  let previousEnd = 0;
  chunks.forEach((chunk, index) => {
    expect(chunk.chunkIndex).toBe(index);
    expect(chunk.content).toBe(source.slice(chunk.startOffset, chunk.endOffset));
    expect(chunk.content.trim().length).toBeGreaterThan(0);
    expect(chunk.startOffset).toBeGreaterThanOrEqual(previousEnd);
    previousEnd = chunk.endOffset;
  });
  // Nothing but whitespace is lost between chunks.
  expect(chunks.map((chunk) => chunk.content).join("").replace(/\s/g, "")).toBe(source.replace(/\s/g, ""));
};

describe("keepWordsWhole", () => {
  it("moves a mid-word cut back to the space before the word", () => {
    const source = "the reading room is open on weekdays and the library is quiet";
    const cut = source.indexOf("weekdays") + 4;
    const chunks = keepWordsWhole(source, cutAt(source, cut));

    expect(contents(chunks)).toEqual(["the reading room is open on", "weekdays and the library is quiet"]);
    expectWellFormed(source, chunks);
  });

  it("moves a cut forward to the end of the word when no space is within the bound behind it", () => {
    const longWord = "x".repeat(MAX_WORD_BOUNDARY_SHIFT + 30);
    const source = `${longWord}tail and more text after it`;
    const cut = MAX_WORD_BOUNDARY_SHIFT + 10;
    const chunks = keepWordsWhole(source, cutAt(source, cut));

    expect(contents(chunks)).toEqual([`${longWord}tail`, "and more text after it"]);
    expectWellFormed(source, chunks);
  });

  it("leaves the cut where it is when whitespace is out of reach both ways", () => {
    const source = `${"x".repeat(MAX_WORD_BOUNDARY_SHIFT * 3)} end`;
    const chunks = cutAt(source, MAX_WORD_BOUNDARY_SHIFT * 1.5);

    expect(keepWordsWhole(source, chunks)).toBe(chunks);
  });

  it.each([
    ["on a space", "alpha beta gamma", 10],
    ["next to punctuation", "alpha, beta; gamma", 6],
    ["at a line break", "alpha beta\ngamma delta", 11],
  ])("leaves a cut already %s alone", (_name, source, cut) => {
    const chunks = cutAt(source, cut);
    expect(keepWordsWhole(source, chunks)).toBe(chunks);
  });

  it("leaves chunks the provider already trimmed alone", () => {
    const source = "alpha beta gamma delta";
    const chunks: ChunkOutput[] = [
      { chunkIndex: 0, content: "alpha beta", startOffset: 0, endOffset: 10 },
      { chunkIndex: 1, content: "gamma delta", startOffset: 11, endOffset: 22 },
    ];
    expect(keepWordsWhole(source, chunks)).toBe(chunks);
  });

  it.each([
    ["accented Latin", "la città è bellissima durante tutta la primavera", "bellissima"],
    ["Cyrillic", "мы встретимся в библиотеке завтра утром", "библиотеке"],
    ["digits inside a word", "order ref AB12345CD ships on monday", "AB12345CD"],
    ["combining marks", "the cafe\u0301 au lait is served at the corner", "cafe\u0301"],
    ["astral letters", "the \u{10400}\u{10401}\u{10402}\u{10403} symbols are listed here", "\u{10400}\u{10401}\u{10402}\u{10403}"],
  ])("treats %s as part of a word", (_name, source, word) => {
    const cut = source.indexOf(word) + Math.floor(word.length / 2);
    // Never land between the two halves of an astral pair.
    const safeCut = /[\udc00-\udfff]/.test(source[cut]) ? cut + 1 : cut;
    const chunks = keepWordsWhole(source, cutAt(source, safeCut));

    expect(chunks).toHaveLength(2);
    expect(chunks[0].content.endsWith(word)).toBe(false);
    expect(chunks[1].content.startsWith(word)).toBe(true);
    expectWellFormed(source, chunks);
  });

  it("leaves text written without spaces as the provider cut it", () => {
    const source = "今日は図書館で友達と会って、一緒に勉強をする予定です。".repeat(8);
    const chunks = cutAt(source, 17, 90);

    expect(keepWordsWhole(source, chunks)).toBe(chunks);
  });

  it("does not touch a shaped chunk or the boundaries next to it", () => {
    const source = "alpha beta gamma delta epsilon zeta";
    const cut = source.indexOf("gamma") + 2;
    // A table chunk repeats its header rows, so its content is not a plain source slice.
    const shaped: ChunkOutput = {
      chunkIndex: 0,
      content: `| Item |\n| --- |\n${source.slice(0, cut)}`,
      startOffset: 0,
      endOffset: cut,
    };
    const plain: ChunkOutput = {
      chunkIndex: 1,
      content: source.slice(cut),
      startOffset: cut,
      endOffset: source.length,
    };
    const chunks = [shaped, plain];

    expect(keepWordsWhole(source, chunks)).toBe(chunks);
    const mirrored = [plain, { ...shaped, chunkIndex: 1, startOffset: source.length, endOffset: source.length + 1 }];
    expect(keepWordsWhole(source, mirrored)).toBe(mirrored);
  });

  it("finishes quickly on 1 MB without whitespace", () => {
    const source = "a".repeat(1_000_000);
    const cuts = Array.from({ length: 1250 }, (_, i) => (i + 1) * 800);
    const chunks = cutAt(source, ...cuts);

    const started = performance.now();
    const result = keepWordsWhole(source, chunks);

    expect(performance.now() - started).toBeLessThan(500);
    expect(result).toBe(chunks);
  });
});

describe("settleChunkBoundaries", () => {
  const cutsInsideLink = (source: string, chunks: ChunkOutput[]): number[] => {
    const spans = findLinkSpans(source);
    return chunks
      .slice(0, -1)
      .map((chunk) => chunk.endOffset)
      .filter((end) => spans.some((span) => span.start < end && end < span.end));
  };

  it("moves a mid-word cut next to a link without cutting the link", () => {
    const source = "Read the guide at https://docs.example/guide/getting-started and then continue with setup";
    const url = "https://docs.example/guide/getting-started";
    const afterLink = source.indexOf(" and then") + 6;
    const inLink = source.indexOf(url) + 20;

    for (const cut of [afterLink, inLink]) {
      const chunks = settleChunkBoundaries(source, cutAt(source, cut), 800);

      expect(cutsInsideLink(source, chunks)).toEqual([]);
      expectWellFormed(source, chunks);
      expect(chunks.some((chunk) => chunk.content.includes(url))).toBe(true);
    }
  });

  it("keeps a Markdown link with spaces in its text whole when the word cut backs up into it", () => {
    const source = "See [the long installation guide for beginners](https://docs.example/install) before you begin";
    const cut = source.indexOf("installation") + 4;
    const chunks = settleChunkBoundaries(source, cutAt(source, cut), 800);

    expect(cutsInsideLink(source, chunks)).toEqual([]);
    expectWellFormed(source, chunks);
  });

  it("does not move a word cut into a link or across one", () => {
    const source = "Read more at https://docs.example/guide/start-here and also the extraordinary notes";
    const url = "https://docs.example/guide/start-here";
    // The cut sits mid-word just after the link; backing up would cross the link.
    const cut = source.indexOf("extraordinary") + 5;
    const chunks = keepWordsWhole(source, cutAt(source, cut));
    expect(chunks.map((chunk) => chunk.content).join(" ")).toContain(url);
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.endOffset).toBeGreaterThanOrEqual(source.indexOf(url) + url.length);
    }
  });

  it("leaves a cut inside a link to the link pass", () => {
    const source = "Course page: https://courses.example/edition/spring/ and more";
    const cut = source.indexOf("edition") + 3;
    const chunks = cutAt(source, cut);
    expect(keepWordsWhole(source, chunks)).toBe(chunks);
  });
});

