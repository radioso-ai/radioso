import { describe, expect, it } from "vitest";

import { readFigureSpans } from "../../../src/modules/documents/domain/pageReading/figureMarkers.js";
import {
  FIGURE_KEYS_METADATA_KEY,
  withChunkFigureKeys,
  withoutFigureKeys,
} from "../../../src/modules/documents/domain/pageReading/chunkFigureKeys.js";

const KEY_A = "a1b2c3d4e5f60718";
const KEY_B = "0f1e2d3c4b5a6978";

describe("readFigureSpans", () => {
  it("runs a figure from its marker through its last blockquoted line", () => {
    const text = `Intro line.\n<!-- figure ${KEY_A} -->\n> Harbour light controller wiring.\n> Terminal labels: T1, T2.\n\nNext paragraph.`;
    const [span] = readFigureSpans(text);

    expect(span?.key).toBe(KEY_A);
    expect(text.slice(span?.start, span?.end)).toBe(`<!-- figure ${KEY_A} -->\n> Harbour light controller wiring.\n> Terminal labels: T1, T2.`);
  });

  it("keeps a blockquoted table, and the bare quote lines around it, inside the figure", () => {
    const text = [
      `<!-- figure ${KEY_A} -->`,
      "> Flash codes.",
      ">",
      "> | Code | Meaning |",
      "> | --- | --- |",
      "> | 3 | Lamp fault |",
      "",
      "After.",
    ].join("\n");
    const [span] = readFigureSpans(text);

    expect(text.slice(span?.start, span?.end).split("\n")).toHaveLength(6);
    expect(text.slice(span?.start, span?.end)).toContain("| 3 | Lamp fault |");
    expect(text.slice(span?.start, span?.end)).not.toContain("After.");
  });

  it("finds each figure of a text, in order", () => {
    const text = `<!-- figure ${KEY_A} -->\n> First.\n\nBody.\n\n<!-- figure ${KEY_B} -->\n> Second.`;

    expect(readFigureSpans(text).map((span) => span.key)).toEqual([KEY_A, KEY_B]);
  });

  it("ends a figure at the end of the text", () => {
    const text = `Body.\n<!-- figure ${KEY_A} -->\n> Last figure.`;
    const [span] = readFigureSpans(text);

    expect(span?.end).toBe(text.length);
  });

  it("skips a figure no picture is named for, and a text without figures", () => {
    expect(readFigureSpans("<!-- figure -->\n> Unmatched.")).toEqual([]);
    expect(readFigureSpans("Plain text, no figures.")).toEqual([]);
  });
});

describe("withChunkFigureKeys", () => {
  const spans = [
    { key: KEY_A, start: 100, end: 400 },
    { key: KEY_B, start: 900, end: 950 },
  ];
  const base = { author: "Ops" };

  it("names the key of every figure a chunk overlaps", () => {
    expect(withChunkFigureKeys(base, { startOffset: 0, endOffset: 120 }, spans)).toEqual({ author: "Ops", [FIGURE_KEYS_METADATA_KEY]: [KEY_A] });
    expect(withChunkFigureKeys(base, { startOffset: 300, endOffset: 920 }, spans)[FIGURE_KEYS_METADATA_KEY]).toEqual([KEY_A, KEY_B]);
    expect(withChunkFigureKeys(base, { startOffset: 150, endOffset: 160 }, spans)[FIGURE_KEYS_METADATA_KEY]).toEqual([KEY_A]);
  });

  it("leaves a chunk outside every figure without the key, and the shared metadata unchanged", () => {
    const outside = withChunkFigureKeys(base, { startOffset: 400, endOffset: 900 }, spans);

    expect(outside).toEqual({ author: "Ops" });
    expect(FIGURE_KEYS_METADATA_KEY in outside).toBe(false);
    withChunkFigureKeys(base, { startOffset: 0, endOffset: 500 }, spans);
    expect(base).toEqual({ author: "Ops" });
  });

  it("lists a key once when it names the same picture twice", () => {
    const twice = [{ key: KEY_A, start: 0, end: 10 }, { key: KEY_A, start: 20, end: 30 }];

    expect(withChunkFigureKeys(base, { startOffset: 0, endOffset: 40 }, twice)[FIGURE_KEYS_METADATA_KEY]).toEqual([KEY_A]);
  });
});

describe("withoutFigureKeys", () => {
  it("drops the key for prompts that read metadata as plain facts", () => {
    expect(withoutFigureKeys({ author: "Ops", [FIGURE_KEYS_METADATA_KEY]: [KEY_A] })).toEqual({ author: "Ops" });
    const plain = { author: "Ops" };
    expect(withoutFigureKeys(plain)).toBe(plain);
  });
});
