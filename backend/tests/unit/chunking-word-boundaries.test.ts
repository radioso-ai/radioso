import { describe, expect, it } from "vitest";

import { ChonkieChunkingProvider } from "../../src/modules/retrieval/infra/chonkieChunkingProvider.js";
import { RecursiveTextChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/recursiveTextChunkingStrategy.js";
import { toChunkerSafeText } from "../../src/modules/retrieval/infra/chunkerSafeText.js";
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
