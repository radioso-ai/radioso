import type { PdfPageLayout, PdfTextRun } from "@radioso/document-parser";
import { describe, expect, it } from "vitest";

import { readFigureAnchors } from "../../../src/modules/documents/domain/pageReading/figureMarkers.js";
import { mergePageReadings } from "../../../src/modules/documents/domain/pageReading/pageReadingMerge.js";
import { pageReadingInputKey, selectPagesToRead } from "../../../src/modules/documents/domain/pageReading/pageReadingPlan.js";
import type { PageReadingBlock } from "../../../src/shared/domain/documentPageReading.js";

const WIDTH = 600;
const HEIGHT = 800;
const SCREENSHOT_KEY = "a".repeat(16) + "b".repeat(48);
const DIAGRAM_KEY = "c".repeat(64);

/** A page laid out one line per entry, each line 20 points below the last, starting 40 points down. */
const page = (pageNumber: number, lines: string[], extra: Partial<PdfPageLayout> = {}): PdfPageLayout => {
  let text = "";
  const runs: PdfTextRun[] = [];
  lines.forEach((line, index) => {
    if (index > 0) text += "\n";
    runs.push({ start: text.length, end: text.length + line.length, baseline: 40 + index * 20, left: 50, right: 50 + line.length * 5 });
    text += line;
  });
  return { pageNumber, text, width: WIDTH, height: HEIGHT, runs, pictures: [], tables: [], ...extra };
};

const offsetOfLine = (layout: PdfPageLayout, line: string): number => layout.text.indexOf(line);

/** A box given in points on the test page, as the shares a reading reports. */
const share = (left: number, top: number, right: number, bottom: number) => ({ left: left / WIDTH, top: top / HEIGHT, right: right / WIDTH, bottom: bottom / HEIGHT });

const settingsPage = (): PdfPageLayout => {
  const layout = page(1, [
    "Connecting the harbour light controller",
    "Serial number format:  HL 204   B",
    "Then close the dialog and restart the controller.",
  ]);
  // The screenshot sits between the second line (baseline 60) and the third (baseline 80)... drawn larger.
  layout.runs[2] = { ...layout.runs[2], baseline: 400 };
  layout.pictures = [{ key: SCREENSHOT_KEY, box: { left: 72, top: 100, right: 392, bottom: 300 }, textOffset: offsetOfLine(layout, "Then close") }];
  return layout;
};

const screenshotReading: PageReadingBlock = {
  kind: "figure",
  box: share(70, 110, 400, 290),
  description: "The controller's settings dialog with the speed row highlighted.",
  markdown: "Speed: 19200 baud\nParity: none",
};

describe("selectPagesToRead", () => {
  it("reads pages that carry a picture of their content or a ruled table, and no others", () => {
    const pages = [
      page(1, ["Plain"]),
      page(2, ["Picture"], { pictures: [{ key: SCREENSHOT_KEY, box: { left: 0, top: 0, right: 10, bottom: 10 }, textOffset: 0 }] }),
      page(3, ["Table"], { tables: [{ left: 0, top: 0, right: 10, bottom: 10 }] }),
    ];

    expect(selectPagesToRead(pages)).toEqual([2, 3]);
  });
});

describe("pageReadingInputKey", () => {
  it("names what was read: the file, the page and the reader's profile", () => {
    const key = pageReadingInputKey({ fileSha256: "f".repeat(64), pageNumber: 3, profile: "openai:gpt-5.4-mini:abc" });

    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(pageReadingInputKey({ fileSha256: "f".repeat(64), pageNumber: 3, profile: "openai:gpt-5.4-mini:abc" })).toBe(key);
    expect(pageReadingInputKey({ fileSha256: "f".repeat(64), pageNumber: 4, profile: "openai:gpt-5.4-mini:abc" })).not.toBe(key);
    expect(pageReadingInputKey({ fileSha256: "e".repeat(64), pageNumber: 3, profile: "openai:gpt-5.4-mini:abc" })).not.toBe(key);
    expect(pageReadingInputKey({ fileSha256: "f".repeat(64), pageNumber: 3, profile: "openai:gpt-5.4:abc" })).not.toBe(key);
  });
});

describe("mergePageReadings", () => {
  it("keeps every page's text layer verbatim, each page after the first under a marker naming it", () => {
    const pages = [settingsPage(), page(2, ["A page nobody read."])];

    const merged = mergePageReadings({ pages, readings: new Map([[1, [screenshotReading]]]) });

    // The document still opens with its own first line, where its leading attributes are read.
    expect(merged.startsWith("Connecting the harbour light controller")).toBe(true);
    expect(merged).not.toContain("<!-- page 1 -->");
    expect(merged).toContain("Serial number format:  HL 204   B");
    expect(merged).toContain("<!-- page 2 -->\nA page nobody read.");
  });

  it("puts a figure where the picture it describes sits, keyed by that picture, as a quote that opens with its description", () => {
    const merged = mergePageReadings({ pages: [settingsPage()], readings: new Map([[1, [screenshotReading]]]) });

    const block = [
      `<!-- figure ${SCREENSHOT_KEY.slice(0, 16)} -->`,
      "> The controller's settings dialog with the speed row highlighted.",
      ">",
      "> Speed: 19200 baud",
      "> Parity: none",
    ].join("\n");
    expect(merged).toContain(`Serial number format:  HL 204   B\n\n${block}\n\nThen close the dialog`);
  });

  it("matches figures to pictures by where they sit, whatever order the reading lists them in", () => {
    const layout = settingsPage();
    layout.pictures.push({ key: DIAGRAM_KEY, box: { left: 72, top: 420, right: 392, bottom: 700 }, textOffset: layout.text.length });
    const diagram: PageReadingBlock = { kind: "figure", box: share(80, 430, 380, 690), description: "Wiring of the mast lamp.", markdown: "Red: +12 V" };

    const merged = mergePageReadings({ pages: [layout], readings: new Map([[1, [diagram, screenshotReading]]]) });

    expect(merged.indexOf(`<!-- figure ${SCREENSHOT_KEY.slice(0, 16)} -->\n> The controller's`)).toBeGreaterThan(-1);
    expect(merged.indexOf(`<!-- figure ${DIAGRAM_KEY.slice(0, 16)} -->\n> Wiring of the mast lamp.`)).toBeGreaterThan(-1);
    expect(merged.indexOf("Then close the dialog")).toBeLessThan(merged.indexOf("Wiring of the mast lamp."));
  });

  it("puts a table, and a figure no picture holds, after the text inside its box and before the text below it", () => {
    const layout = page(1, ["Cable lengths", "Model Length", "HL-1 12 m", "HL-2 20 m", "Use the longer cable outdoors."]);
    const table: PageReadingBlock = {
      kind: "table",
      box: share(45, 45, 300, 105),
      description: "",
      markdown: "| Model | Length |\n| --- | --- |\n| HL-1 | 12 m |\n| HL-2 | 20 m |",
    };
    const drawn: PageReadingBlock = { kind: "figure", box: share(45, 130, 300, 300), description: "A drawn arrow from mast to box.", markdown: "" };

    const merged = mergePageReadings({ pages: [layout], readings: new Map([[1, [drawn, table]]]) });

    expect(merged).toContain("HL-2 20 m\n\n| Model | Length |\n| --- | --- |\n| HL-1 | 12 m |\n| HL-2 | 20 m |\n\nUse the longer cable outdoors.");
    expect(merged.endsWith("Use the longer cable outdoors.\n\n<!-- figure -->\n> A drawn arrow from mast to box.")).toBe(true);
  });
});

describe("mergePageReadings, tables on a ruled grid", () => {
  it("puts a table after the grid it sits on, even when the reading's box runs past the grid", () => {
    const layout = page(1, ["Cable lengths", "Model Length", "HL-1 12 m", "HL-2 20 m", "Use the longer cable outdoors.", "Mount it dry."], {
      // The grid holds the three lines from baseline 60 to 100.
      tables: [{ left: 45, top: 45, right: 300, bottom: 105 }],
    });
    const table: PageReadingBlock = {
      kind: "table",
      box: share(40, 50, 320, 125),
      description: "",
      markdown: "| Model | Length |\n| --- | --- |\n| HL-1 | 12 m |\n| HL-2 | 20 m |",
    };

    const merged = mergePageReadings({ pages: [layout], readings: new Map([[1, [table]]]) });

    expect(merged).toContain("HL-2 20 m\n\n| Model | Length |");
    expect(merged).toContain("| HL-2 | 20 m |\n\nUse the longer cable outdoors.");
  });
});

describe("readFigureAnchors", () => {
  it("finds each keyed figure in the stored text: where its description starts and what it says", () => {
    const merged = mergePageReadings({ pages: [settingsPage()], readings: new Map([[1, [screenshotReading]]]) });

    const anchors = readFigureAnchors(merged);

    const anchor = anchors.get(SCREENSHOT_KEY.slice(0, 16));
    expect(anchor?.description).toBe("The controller's settings dialog with the speed row highlighted.");
    expect(merged.slice(anchor?.textOffset).startsWith("> The controller's settings dialog")).toBe(true);
    expect(anchors.size).toBe(1);
  });

  it("finds nothing in text without figure markers", () => {
    expect(readFigureAnchors("Plain text <!-- page 1 --> and > a quote").size).toBe(0);
  });
});
