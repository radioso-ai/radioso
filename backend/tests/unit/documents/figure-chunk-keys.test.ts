import { describe, expect, it } from "vitest";

import { readFigureSpans } from "../../../src/modules/documents/domain/pageReading/figureMarkers.js";
import { withFigureOpening } from "../../../src/modules/documents/domain/pageReading/chunkFigureOpening.js";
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

  it("reads a figure drawn on the page, which names no picture, without a key", () => {
    const text = "Body.\n<!-- figure -->\n> A drawn arrow from mast to box.\n> Mast: M1";
    const [span] = readFigureSpans(text);

    expect(span?.key).toBeNull();
    expect(text.slice(span?.start, span?.end)).toBe("<!-- figure -->\n> A drawn arrow from mast to box.\n> Mast: M1");
    expect(readFigureSpans("Plain text, no figures.")).toEqual([]);
  });

  it("names each figure's opening line, its description, and where it starts", () => {
    const text = `Intro.\n<!-- figure ${KEY_A} -->\n> Harbour light controller wiring.\n> Terminal labels: T1, T2.`;
    const [span] = readFigureSpans(text);

    const line = "> Harbour light controller wiring.";
    expect(span?.opening).toEqual({ line, end: text.indexOf(line) + line.length });
    expect(readFigureSpans(`<!-- figure ${KEY_A} -->\nNot quoted.`)[0]?.opening).toBeNull();
  });

  it("names no opening for a figure the reading gave no description, whose first line is bare", () => {
    const [span] = readFigureSpans(`<!-- figure ${KEY_A} -->\n>\n> Speed: 19200 baud\n>\n> | Port | Use |`);

    expect(span?.opening).toBeNull();
  });
});

describe("withChunkFigureKeys", () => {
  const spans = [
    { key: KEY_A, start: 100, end: 400, opening: null },
    { key: null, start: 500, end: 600, opening: null },
    { key: KEY_B, start: 900, end: 950, opening: null },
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

  it("names no key for a figure drawn on the page", () => {
    expect(withChunkFigureKeys(base, { startOffset: 450, endOffset: 650 }, spans)).toEqual({ author: "Ops" });
  });

  it("lists a key once when it names the same picture twice", () => {
    const twice = [{ key: KEY_A, start: 0, end: 10, opening: null }, { key: KEY_A, start: 20, end: 30, opening: null }];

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

describe("withFigureOpening", () => {
  const text = [
    "Intro paragraph.",
    `<!-- figure ${KEY_A} -->`,
    "> A calibration chart of the flow sensor.",
    ">",
    "> | Reading | Flow |",
    "> | --- | --- |",
    "> | 4 mA | 0 l/min |",
    "> | 20 mA | 80 l/min |",
    "",
    "<!-- figure -->",
    "> A drawn sketch of the sensor's mounting.",
    "> Bracket: B2",
    "> Screw: M4",
    "",
    "Closing paragraph.",
  ].join("\n");
  const figures = readFigureSpans(text);
  const chunkFrom = (needle: string, until = text.length) => {
    const startOffset = text.indexOf(needle);
    return { startOffset, content: text.slice(startOffset, until) };
  };

  it("opens a chunk cut from inside a figure with the figure's description, as a line of the same quote", () => {
    const rows = chunkFrom("> | 20 mA", text.indexOf("\n\n<!-- figure -->"));

    expect(withFigureOpening(rows, figures)).toBe(`> A calibration chart of the flow sensor.\n>\n${rows.content}`);
  });

  it("does so for a figure without a table, and one drawn on the page rather than embedded", () => {
    const labels = chunkFrom("> Screw: M4", text.indexOf("\n\nClosing"));

    expect(withFigureOpening(labels, figures)).toBe(`> A drawn sketch of the sensor's mounting.\n>\n> Screw: M4`);
  });

  it("leaves a chunk that holds its figure's opening, or part of it, or starts outside every figure, as it is", () => {
    const chunks = [chunkFrom("Intro"), chunkFrom(`<!-- figure ${KEY_A}`), chunkFrom("> A calibration"), chunkFrom("chart of the flow"), chunkFrom("Closing")];
    for (const chunk of chunks) {
      expect(withFigureOpening(chunk, figures)).toBe(chunk.content);
    }
  });
});
