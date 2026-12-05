import type { PdfPageLayout, PdfTextRun } from "@radioso/document-parser";
import { describe, expect, it } from "vitest";

import { readFigureAnchors, readFigureSpans } from "../../../src/modules/documents/domain/pageReading/figureMarkers.js";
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
  it("names what was read: the file, the page, the reader's profile and how the page was drawn for it", () => {
    const base = { fileSha256: "f".repeat(64), pageNumber: 3, profile: "openai:gpt-5.4-mini:abc", method: "page@3x" };
    const key = pageReadingInputKey(base);

    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(pageReadingInputKey({ ...base })).toBe(key);
    expect(pageReadingInputKey({ ...base, pageNumber: 4 })).not.toBe(key);
    expect(pageReadingInputKey({ ...base, fileSha256: "e".repeat(64) })).not.toBe(key);
    expect(pageReadingInputKey({ ...base, profile: "openai:gpt-5.4:abc" })).not.toBe(key);
    expect(pageReadingInputKey({ ...base, method: "page@3x;pictures" })).not.toBe(key);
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

describe("mergePageReadings, tables drawn inside a picture", () => {
  const PICTURE_BOX = { left: 72, top: 100, right: 392, bottom: 300 };
  const keyOf = (sha256: string) => sha256.slice(0, 16);
  const quotedLines = (markdown: string) => markdown.split("\n").map((line) => `> ${line}`).join("\n");

  /** A page with one picture between its second and third lines, drawn larger than the text around it. */
  const pictured = (key: string, box = PICTURE_BOX): PdfPageLayout => {
    const layout = page(1, ["Plant overview", "The picture below shows it.", "Read on for the details."]);
    layout.runs[2] = { ...layout.runs[2], baseline: box.bottom + 40 };
    layout.pictures = [{ key, box, textOffset: offsetOfLine(layout, "Read on") }];
    return layout;
  };

  const shapes: Array<{ name: string; key: string; figure: PageReadingBlock; tables: PageReadingBlock[] }> = [
    {
      name: "a chart with its data table",
      key: "d".repeat(64),
      figure: { kind: "figure", box: share(70, 105, 395, 298), description: "A bar chart of output per quarter.", markdown: "Unit: tonnes" },
      tables: [{ kind: "table", box: share(80, 220, 380, 295), description: "", markdown: "| Quarter | Tonnes |\n| --- | --- |\n| Q1 | 120 |\n| Q3 | 180 |" }],
    },
    {
      name: "a wiring diagram with a legend table",
      key: "e".repeat(64),
      figure: { kind: "figure", box: share(72, 100, 392, 300), description: "Wiring of the pump relay.", markdown: "K1 -> pump motor\nK2 -> alarm lamp" },
      tables: [{ kind: "table", box: share(300, 240, 392, 300), description: "", markdown: "| Colour | Wire |\n| --- | --- |\n| Brown | Live |\n| Blue | Neutral |" }],
    },
    {
      name: "a scanned form with its field tables",
      key: "f0".repeat(32),
      figure: { kind: "figure", box: share(72, 100, 392, 300), description: "A scanned intake form.", markdown: "" },
      tables: [
        { kind: "table", box: share(80, 110, 380, 200), description: "", markdown: "| Field | Value |\n| --- | --- |\n| Name | A. Example |" },
        { kind: "table", box: share(80, 210, 380, 290), description: "", markdown: "| Signature | Date |\n| --- | --- |\n| signed | 2026-01-05 |" },
      ],
    },
  ];

  it.each(shapes)("puts the tables of $name inside the figure's block, after its lines", ({ key, figure, tables }) => {
    // The reading lists the tables first: what joins them is where they sit, not the order.
    const merged = mergePageReadings({ pages: [pictured(key)], readings: new Map([[1, [...tables, figure]]]) });

    const body = [figure.description, figure.markdown, ...tables.map((table) => table.markdown)].filter((part) => part.length > 0);
    const block = [`<!-- figure ${keyOf(key)} -->`, body.map(quotedLines).join("\n>\n")].join("\n");
    expect(merged).toContain(`The picture below shows it.\n\n${block}\n\nRead on for the details.`);
    for (const table of tables) expect(merged.split(table.markdown.split("\n")[2] ?? "").length).toBe(2);
    const [span] = readFigureSpans(merged);
    expect(span?.key).toBe(keyOf(key));
    expect(merged.slice(span?.start, span?.end)).toBe(block);
  });

  it("gives each picture on a page the tables that sit on it", () => {
    const layout = page(1, ["Two pumps", "Pump A is on the left.", "Pump B is below it.", "Both run on 400 V."]);
    layout.runs[2] = { ...layout.runs[2], baseline: 330 };
    layout.runs[3] = { ...layout.runs[3], baseline: 620 };
    const upper = "1".repeat(64);
    const lower = "2".repeat(64);
    layout.pictures = [
      { key: upper, box: { left: 72, top: 100, right: 392, bottom: 300 }, textOffset: offsetOfLine(layout, "Pump B") },
      { key: lower, box: { left: 72, top: 360, right: 392, bottom: 580 }, textOffset: offsetOfLine(layout, "Both run") },
    ];
    const figureA: PageReadingBlock = { kind: "figure", box: share(72, 100, 392, 300), description: "Pump A's nameplate.", markdown: "" };
    const tableA: PageReadingBlock = { kind: "table", box: share(80, 150, 380, 290), description: "", markdown: "| Rating | Value |\n| --- | --- |\n| Flow | 40 l/min |" };
    const figureB: PageReadingBlock = { kind: "figure", box: share(72, 360, 392, 580), description: "Pump B's nameplate.", markdown: "" };
    const tableB: PageReadingBlock = { kind: "table", box: share(80, 400, 380, 570), description: "", markdown: "| Rating | Value |\n| --- | --- |\n| Flow | 65 l/min |" };

    const merged = mergePageReadings({ pages: [layout], readings: new Map([[1, [tableB, figureA, tableA, figureB]]]) });

    const spans = readFigureSpans(merged);
    const blockOf = (key: string) => {
      const span = spans.find((candidate) => candidate.key === keyOf(key));
      return merged.slice(span?.start, span?.end);
    };
    expect(blockOf(upper)).toContain("> | Flow | 40 l/min |");
    expect(blockOf(upper)).not.toContain("65 l/min");
    expect(blockOf(lower)).toContain("> | Flow | 65 l/min |");
    expect(blockOf(lower)).not.toContain("40 l/min");
    expect(merged).not.toMatch(/^\| Flow/m);
  });

  it("leaves a table beside a picture, not on it, after the text inside its own box", () => {
    const layout = page(1, ["Plant overview", "The picture below shows it.", "Valve Setting", "V1 Open", "Read on for the details."]);
    layout.runs = layout.runs.map((run, index) => (index >= 2 ? { ...run, left: 420, right: 560, baseline: 120 + (index - 2) * 20 } : run));
    layout.runs[4] = { ...layout.runs[4], left: 50, baseline: 340 };
    layout.pictures = [{ key: "3".repeat(64), box: { left: 72, top: 100, right: 392, bottom: 300 }, textOffset: offsetOfLine(layout, "Valve Setting") }];
    const figure: PageReadingBlock = { kind: "figure", box: share(72, 100, 392, 300), description: "The plant seen from above.", markdown: "" };
    const table: PageReadingBlock = { kind: "table", box: share(415, 105, 565, 145), description: "", markdown: "| Valve | Setting |\n| --- | --- |\n| V1 | Open |" };

    const merged = mergePageReadings({ pages: [layout], readings: new Map([[1, [figure, table]]]) });

    expect(merged).toContain(`<!-- figure ${"3".repeat(16)} -->\n> The plant seen from above.\n\n`);
    expect(merged).toContain("V1 Open\n\n| Valve | Setting |\n| --- | --- |\n| V1 | Open |\n\nRead on for the details.");
  });

  it("leaves a table whose cell holds a photo as the page's table, not the photo's", () => {
    const layout = page(1, ["Pump range", "Each model with its photo.", "Prices exclude delivery."]);
    layout.runs[2] = { ...layout.runs[2], baseline: 440 };
    const photo = "6".repeat(64);
    layout.pictures = [{ key: photo, box: { left: 400, top: 150, right: 500, bottom: 230 }, textOffset: offsetOfLine(layout, "Prices") }];
    const figure: PageReadingBlock = { kind: "figure", box: share(400, 150, 500, 230), description: "A photo of the P-40 pump.", markdown: "" };
    const specs: PageReadingBlock = { kind: "table", box: share(72, 100, 520, 400), description: "", markdown: "| Model | Flow | Photo |\n| --- | --- | --- |\n| P-40 | 40 l/min | (photo) |" };

    const merged = mergePageReadings({ pages: [layout], readings: new Map([[1, [specs, figure]]]) });

    const [span] = readFigureSpans(merged);
    expect(merged.slice(span?.start, span?.end)).toBe(`<!-- figure ${keyOf(photo)} -->\n> A photo of the P-40 pump.`);
    expect(merged).toMatch(/^\| P-40 \| 40 l\/min \| \(photo\) \|$/m);
  });

  describe("a full-page scan", () => {
    const SCAN = "7".repeat(64);
    const scanned = (): PdfPageLayout => {
      const layout = page(1, ["Delivery note"]);
      layout.pictures = [{ key: SCAN, box: { left: 0, top: 0, right: WIDTH, bottom: HEIGHT }, textOffset: layout.text.length }];
      return layout;
    };
    const items: PageReadingBlock = { kind: "table", box: share(72, 420, 520, 600), description: "", markdown: "| Item | Qty |\n| --- | --- |\n| Filter cartridge | 4 |" };

    it("leaves its tables to the page when its figure is a photo printed on part of it", () => {
      const photo: PageReadingBlock = { kind: "figure", box: share(72, 100, 300, 250), description: "A photo of the delivered crate.", markdown: "" };

      const merged = mergePageReadings({ pages: [scanned()], readings: new Map([[1, [photo, items]]]) });

      const [span] = readFigureSpans(merged);
      expect(merged.slice(span?.start, span?.end)).toBe(`<!-- figure ${keyOf(SCAN)} -->\n> A photo of the delivered crate.`);
      expect(merged).toMatch(/^\| Filter cartridge \| 4 \|$/m);
    });

    it("puts its tables in its figure when the figure describes the whole scan", () => {
      const note: PageReadingBlock = { kind: "figure", box: share(0, 0, WIDTH, HEIGHT), description: "A scanned delivery note.", markdown: "Supplier: Example Supplies" };

      const merged = mergePageReadings({ pages: [scanned()], readings: new Map([[1, [note, items]]]) });

      const [span] = readFigureSpans(merged);
      expect(merged.slice(span?.start, span?.end)).toContain("> Supplier: Example Supplies\n>\n> | Item | Qty |\n> | --- | --- |\n> | Filter cartridge | 4 |");
    });
  });

  it("leaves a table the page rules with a grid of its own as the page's, even over a picture", () => {
    const layout = pictured("8".repeat(64));
    layout.tables = [{ left: 100, top: 180, right: 360, bottom: 260 }];
    const figure: PageReadingBlock = { kind: "figure", box: share(72, 100, 392, 300), description: "A floor plan of the plant room.", markdown: "" };
    const ruled: PageReadingBlock = { kind: "table", box: share(95, 175, 365, 265), description: "", markdown: "| Room | Area |\n| --- | --- |\n| Pumps | 12 m2 |" };

    const merged = mergePageReadings({ pages: [layout], readings: new Map([[1, [figure, ruled]]]) });

    expect(merged).toContain(`<!-- figure ${"8".repeat(16)} -->\n> A floor plan of the plant room.\n\n`);
    expect(merged).toMatch(/^\| Pumps \| 12 m2 \|$/m);
  });

  it("opens a figure's block with a bare quote line when the reading gave the figure no description", () => {
    const key = "9".repeat(64);
    const figure: PageReadingBlock = { kind: "figure", box: share(72, 100, 392, 300), description: " ", markdown: "Speed: 19200 baud" };
    const table: PageReadingBlock = { kind: "table", box: share(80, 200, 380, 290), description: "", markdown: "| Port | Use |\n| --- | --- |\n| A | Sensor |" };

    const merged = mergePageReadings({ pages: [pictured(key)], readings: new Map([[1, [figure, table]]]) });

    expect(merged).toContain(`<!-- figure ${keyOf(key)} -->\n>\n> Speed: 19200 baud\n>\n> | Port | Use |`);
    expect(readFigureAnchors(merged).size).toBe(0);
  });

  it("leaves a table on a picture no figure describes as it is", () => {
    const layout = pictured("4".repeat(64));
    const table: PageReadingBlock = { kind: "table", box: share(80, 150, 380, 290), description: "", markdown: "| Step | Time |\n| --- | --- |\n| Rinse | 5 min |" };
    // A figure the reading found nothing in says nothing about the picture.
    const empty: PageReadingBlock = { kind: "figure", box: share(72, 100, 392, 300), description: " ", markdown: "" };

    const merged = mergePageReadings({ pages: [layout], readings: new Map([[1, [empty, table]]]) });

    expect(merged).not.toContain("<!-- figure");
    expect(merged).toContain("The picture below shows it.\n\n| Step | Time |\n| --- | --- |\n| Rinse | 5 min |\n\nRead on for the details.");
  });
});
