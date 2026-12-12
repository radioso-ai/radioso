import { describe, expect, it, vi } from "vitest";

import { ChonkieChunkingProvider } from "../../src/modules/retrieval/infra/chonkieChunkingProvider.js";
import { RecursiveTextChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/recursiveTextChunkingStrategy.js";
import { toChunkerSafeText } from "../../src/modules/retrieval/infra/chunkerSafeText.js";
import { StructuredSemanticChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/structuredSemanticChunkingStrategy.js";
import type { TextChunkingProviderPort } from "../../src/modules/retrieval/domain/chunking/chunkingProvider.js";
import type { ChunkOutput } from "../../src/modules/retrieval/domain/chunking/chunkingStrategy.js";

const config = {
  fixedWindowChunkSize: 800,
  fixedWindowChunkOverlap: 120,
  structuredMinChunkSize: 28,
  structuredMaxChunkSize: 220,
};

const WORD = /[\p{L}\p{N}\p{M}]/u;

/** Cuts where a chunk ends and the next begins with no whitespace between two word characters. */
const midWordCuts = (source: string, chunks: ChunkOutput[]): string[] =>
  chunks.slice(0, -1).flatMap((chunk, i) => {
    const end = chunk.endOffset;
    return end === chunks[i + 1].startOffset && WORD.test(source[end - 1] ?? "") && WORD.test(source[end] ?? "")
      ? [`${source.slice(end - 20, end)}|${source.slice(end, end + 20)}`]
      : [];
  });

const words = ["garden", "lantern", "harvest", "weaving", "journey", "workshop", "ceramics", "evening", "community"];
const accented = ["café", "naïve", "façade", "über", "Zoë", "città", "perché", "così", "è", "più"];
const prose = (seed: number, length: number, vocabulary: string[] = words, separator = " "): string => {
  let out = "";
  let i = seed;
  while (out.length < length) {
    out += `${vocabulary[i % vocabulary.length]}${separator}`;
    i += 5;
  }
  return out.trim();
};

const catalog = (count: number): string =>
  Array.from({ length: count }, (_, i) =>
    [
      `### Workshop ${i}`,
      "Category: Crafts. Duration: weekend.",
      `${prose(i, 600 + ((i * 97) % 500))} and that is all about it.`,
      `Page: https://shop.example/workshops/${1000 + i}/`,
      "Reception can confirm the details.",
    ].join("\n"),
  ).join("\n\n");

const unpunctuated = (count: number, vocabulary: string[] = words, separator = " "): string =>
  Array.from({ length: count }, (_, i) => prose(i * 3 + 1, 900 + ((i * 131) % 900), vocabulary, separator)).join("\n\n");

describe("recursive chunking ends chunks between words", () => {
  const strategy = new RecursiveTextChunkingStrategy(new ChonkieChunkingProvider());

  it.each([
    ["a catalogue-shaped document", catalog(40)],
    ["long paragraphs with spaces and little punctuation", unpunctuated(40)],
    ["long paragraphs with accented letters", unpunctuated(40, [...words, ...accented])],
    ["long paragraphs with typographic quotes and dashes", unpunctuated(40, [...words, "\u201cquoted\u201d", "it\u2019s", "x\u2013y", "dash\u2014word"])],
    ["long paragraphs separated by doubled spaces", unpunctuated(40, words, "  ")],
    ["long paragraphs separated by tabs", unpunctuated(40, words, "\t")],
  ])("never cuts a word in two for %s", async (_name, source) => {
    const chunks = await strategy.chunk({ title: "doc.md", content: source, config });

    expect(chunks.length).toBeGreaterThan(10);
    expect(midWordCuts(source, chunks)).toEqual([]);
    for (const chunk of chunks) {
      expect(chunk.content).toBe(source.slice(chunk.startOffset, chunk.endOffset));
    }
  });
});

describe("toChunkerSafeText", () => {
  it("keeps one UTF-16 unit per source unit so offsets found on it hold in the source", () => {
    const source = "città\u2014è  più\tperché \u{10400}x\u00a0y\r\nend";
    const safe = toChunkerSafeText(source);

    expect(safe).toHaveLength(source.length);
    expect(safe).toBe("cittx-x _pix perchx xxx y\r\nend");
  });
});

/** Every non-whitespace character is in exactly one chunk, and chunks are plain source slices. */
const expectTiling = (source: string, chunks: ChunkOutput[]): void => {
  const covered = new Uint8Array(source.length);
  for (const chunk of chunks) {
    expect(chunk.content).toBe(source.slice(chunk.startOffset, chunk.endOffset));
    for (let i = chunk.startOffset; i < chunk.endOffset; i += 1) covered[i] += 1;
  }
  const bad: number[] = [];
  for (let i = 0; i < source.length; i += 1) {
    if (/\s/.test(source[i])) continue;
    if (covered[i] !== 1) bad.push(i);
  }
  expect(bad).toEqual([]);
};

const expectNoLoneSurrogateEdges = (chunks: ChunkOutput[]): void => {
  for (const chunk of chunks) {
    expect(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(chunk.content)).toBe(false);
  }
};

const seededRandom = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

describe("chunk ranges tile the source", () => {
  const strategy = new RecursiveTextChunkingStrategy(new ChonkieChunkingProvider());

  it("keeps the last character of a piece that starts with a space", async () => {
    for (let prefix = 0; prefix < 120; prefix += 3) {
      for (const repeats of [100, 130, 160]) {
        const source = `${"Alpha beta gamma. ".repeat(prefix % 7)}${"x".repeat(prefix % 40)} sentence ends here. Then ${"word ".repeat(repeats)}finalX; and more text follows. Last bit.`.trim();
        const chunks = await strategy.chunk({ title: "doc.md", content: source, config });

        expectTiling(source, chunks);
      }
    }
  });

  it("never leaves a chunk edge between the halves of an emoji", async () => {
    const source = `a${"\u{1F600}".repeat(500)}`;
    const chunks = await strategy.chunk({ title: "doc.md", content: source, config });

    expect(chunks.length).toBeGreaterThan(1);
    expectNoLoneSurrogateEdges(chunks);
    expectTiling(source, chunks);
  });

  it("holds for random accented, spaced, tabbed and emoji text", async () => {
    const pieces = [...words, ...accented, "\u{1F600}", "\u{1F469}\u200d\u{1F4BB}", "end.", "so;", "(x)", "\u201cq\u201d", "\u2014"];
    const separators = [" ", " ", " ", "  ", "\t", "\n", "\n\n", ". ", ", "];
    for (let seed = 1; seed <= 40; seed += 1) {
      const random = seededRandom(seed);
      let source = "";
      const target = 1500 + Math.floor(random() * 4000);
      while (source.length < target) {
        source += pieces[Math.floor(random() * pieces.length)] + separators[Math.floor(random() * separators.length)];
      }
      source = source.trim();
      const chunks = await strategy.chunk({ title: "doc.md", content: source, config });

      expectTiling(source, chunks);
      expectNoLoneSurrogateEdges(chunks);
      expect(midWordCuts(source, chunks)).toEqual([]);
    }
  });
});

describe("semantic chunking reads offsets in the source", () => {
  it("splits accented text by sentence on source offsets and embeds the real words", async () => {
    const sentences = Array.from({ length: 24 }, (_, i) => `Caf\u00e9 number ${i} opens at nine, the na\u00efve visitor waits. `);
    const source = sentences.join("").trim();
    const embedded: string[] = [];
    const provider = new ChonkieChunkingProvider({
      embedForClustering: vi.fn(async (request: { texts: readonly string[] }) => {
        embedded.push(...request.texts);
        return { vectors: request.texts.map((text) => [text.length % 7, 1]) };
      }),
    });

    const chunks = await provider.chunkText({
      method: "semantic",
      content: source,
      chunkSize: 160,
      minCharactersPerChunk: 8,
      embeddingUsageContext: { workspaceId: "w", requestId: "r", surface: "documents", operation: "semantic_chunking_embedding", attemptKey: "a" },
    });

    expect(chunks.length).toBeGreaterThan(2);
    expect(embedded.length).toBeGreaterThan(0);
    expect(embedded.every((text) => !text.includes("xxx") && text.includes("Caf\u00e9"))).toBe(true);
    // Each embedded sentence starts where a source sentence starts; byte-offset slicing would not.
    expect(embedded.every((text) => text.trimStart().startsWith("Caf\u00e9 number"))).toBe(true);
    const asOutput = chunks.map((chunk, chunkIndex) => ({ ...chunk, chunkIndex }));
    expectTiling(source, asOutput);
    expect(midWordCuts(source, asOutput)).toEqual([]);
  });
});

describe("a mid-word cut inside a URL keeps the URL with its label", () => {
  const url = "https://courses.example/edition/spring-session-2027/";
  const source = [
    "Spring pottery session for adults. ".repeat(6).trim(),
    `Course page: ${url}`,
    "Autumn weaving session for adults. ".repeat(6).trim(),
  ].join("\n");
  const cut = source.indexOf(url) + url.indexOf("edition") + 4;
  const stub: TextChunkingProviderPort = {
    name: "stub",
    chunkText: async (request) => [
      { content: request.content.slice(0, cut), startOffset: 0, endOffset: cut },
      { content: request.content.slice(cut), startOffset: cut, endOffset: request.content.length },
    ],
  };

  it.each([
    ["recursive", new RecursiveTextChunkingStrategy(stub)],
    ["semantic", new StructuredSemanticChunkingStrategy(stub)],
  ])("on the %s path", async (_name, chunker) => {
    const chunks = await chunker.chunk({ title: "doc.md", content: source, config });

    const holder = chunks.filter((chunk) => chunk.content.includes(url));
    expect(holder).toHaveLength(1);
    expect(holder[0].content).toContain("Course page:");
    expectTiling(source, chunks);
  });
});
