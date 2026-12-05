import type { PdfPageLayout, PdfTextRun } from "@radioso/document-parser";
import { describe, expect, it } from "vitest";

import type { AddressedDocumentImage, DocumentTextPicture } from "../../../src/modules/documents/contracts/index.js";
import {
  buildDocumentReading,
  storedTextProfileOf,
  textPicturesOf,
  type StoredTextProfile,
} from "../../../src/modules/documents/domain/documentReading.js";
import { storedOriginalOf } from "../../../src/modules/documents/domain/storedDocumentFile.js";
import { mergePageReadings } from "../../../src/modules/documents/domain/pageReading/pageReadingMerge.js";
import type { PageReadingBlock } from "../../../src/shared/domain/documentPageReading.js";

const WIDTH = 600;
const HEIGHT = 800;
const SCREENSHOT_SHA = "a".repeat(16) + "b".repeat(48);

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

const share = (left: number, top: number, right: number, bottom: number) => ({ left: left / WIDTH, top: top / HEIGHT, right: right / WIDTH, bottom: bottom / HEIGHT });

const PDF: StoredTextProfile = { format: "text", pageReadingMarkers: true, placesPictures: true };
const PLAIN_TEXT: StoredTextProfile = { format: "text", pageReadingMarkers: false, placesPictures: true };
const MARKDOWN: StoredTextProfile = { format: "markdown", pageReadingMarkers: false, placesPictures: true };

const picture = (id: string, textOffset: number | null, pageNumber: number | null = null): DocumentTextPicture => ({ id, textOffset, pageNumber });

/**
 * An invented three-page controller manual, read the way the worker reads it: page 1 is text only,
 * page 2 carries a screenshot a figure describes and a ruled table of baud rates, page 3 has no text.
 */
const manual = () => {
  const cover = page(1, ["Harbour light controller", "Contents ........ 2", "Settings ........ 2"]);
  const settings = page(2, [
    "Connecting the controller",
    "Serial number format:  HL 204   B",
    "Then close the dialog and restart the controller.",
    "Supported speeds are listed below.",
  ]);
  settings.runs[2] = { ...settings.runs[2], baseline: 400 };
  settings.runs[3] = { ...settings.runs[3], baseline: 420 };
  settings.pictures = [{ key: SCREENSHOT_SHA, box: { left: 72, top: 100, right: 392, bottom: 300 }, textOffset: settings.text.indexOf("Then close") }];
  settings.tables = [{ left: 50, top: 600, right: 550, bottom: 700 }];
  const blank = page(3, []);
  const screenshot: PageReadingBlock = {
    kind: "figure",
    box: share(70, 110, 400, 290),
    description: "The controller's settings dialog with the speed row highlighted.",
    markdown: "Speed: 19200 baud\nParity: none",
  };
  const speeds: PageReadingBlock = {
    kind: "table",
    box: share(50, 600, 550, 700),
    description: "",
    markdown: "| Speed | Cable |\n| --- | --- |\n| 9600 | 30 m |\n| 19200 | 15 m |",
  };
  const storedText = mergePageReadings({ pages: [cover, settings, blank], readings: new Map([[2, [screenshot, speeds]]]) });
  return { storedText, speeds };
};

describe("buildDocumentReading: a PDF whose pages were read", () => {
  it("reads page by page: the text layer as plain text, the figure and the table read from the page image, and the picture before its figure", () => {
    const { storedText, speeds } = manual();
    const screenshotOffset = storedText.indexOf("> The controller's settings dialog") + 2;

    const pages = buildDocumentReading({
      storedText,
      profile: PDF,
      pictures: [picture("screenshot", screenshotOffset, 2)],
      readTables: new Map([[2, [speeds.markdown]]]),
    });

    expect(pages).toEqual([
      { pageNumber: 1, sections: [{ kind: "text", text: "Harbour light controller\nContents ........ 2\nSettings ........ 2" }] },
      {
        pageNumber: 2,
        sections: [
          { kind: "text", text: "Connecting the controller\nSerial number format:  HL 204   B" },
          { kind: "picture", imageId: "screenshot" },
          {
            kind: "figure",
            description: "The controller's settings dialog with the speed row highlighted.",
            markdown: "Speed: 19200 baud\nParity: none",
          },
          { kind: "text", text: "Then close the dialog and restart the controller.\nSupported speeds are listed below." },
          { kind: "table", description: "", markdown: speeds.markdown },
        ],
      },
      { pageNumber: 3, sections: [] },
    ]);
  });

  it("places a picture a later page's figure or table describes right before that block, on the block's page", () => {
    const { storedText, speeds } = manual();
    const inTheFigure = storedText.indexOf("> The controller's settings dialog") + 2;
    const inTheTable = storedText.indexOf("| 9600 |");

    const pages = buildDocumentReading({
      storedText,
      profile: PDF,
      // Both are first painted on the cover; page 2's reading is the one that describes them.
      pictures: [picture("screenshot", inTheFigure, 1), picture("cable", inTheTable, 1)],
      readTables: new Map([[2, [speeds.markdown]]]),
    });

    expect(pages[0]?.sections).toEqual([{ kind: "text", text: "Harbour light controller\nContents ........ 2\nSettings ........ 2" }]);
    expect(pages[1]?.sections.map((section) => (section.kind === "picture" ? section.imageId : section.kind))).toEqual([
      "text",
      "screenshot",
      "figure",
      "text",
      "cable",
      "table",
    ]);
  });

  it("puts a picture its offset does not place on its own page at the end of that page", () => {
    const { storedText } = manual();

    const pages = buildDocumentReading({ storedText, profile: PDF, pictures: [picture("chart", 0, 2), picture("unplaced", null, 1)], readTables: new Map() });

    expect(pages[0]?.sections.at(-1)).toEqual({ kind: "picture", imageId: "unplaced" });
    expect(pages[1]?.sections.at(-1)).toEqual({ kind: "picture", imageId: "chart" });
  });

  it("places a picture with no page by its offset, and one with neither page nor offset at the end", () => {
    const { storedText } = manual();
    const onTheCover = storedText.indexOf("Contents");

    const pages = buildDocumentReading({ storedText, profile: PDF, pictures: [picture("cover", onTheCover), picture("nowhere", null)], readTables: new Map() });

    expect(pages[0]?.sections).toEqual([
      { kind: "text", text: "Harbour light controller" },
      { kind: "picture", imageId: "cover" },
      { kind: "text", text: "Contents ........ 2\nSettings ........ 2" },
    ]);
    expect(pages.at(-1)?.sections).toEqual([{ kind: "picture", imageId: "nowhere" }]);
  });

  it("keeps a table it cannot find in the text as the text it is", () => {
    const { storedText } = manual();

    const pages = buildDocumentReading({ storedText, profile: PDF, pictures: [], readTables: new Map([[2, ["| A | B |\n| --- | --- |\n| 1 | 2 |"]]]) });

    expect(pages[1]?.sections.filter((section) => section.kind === "table")).toEqual([]);
    expect(pages[1]?.sections.at(-1)).toEqual({ kind: "text", text: expect.stringContaining("| 9600 | 30 m |") });
  });

  it("gives a figure the reading found no description for an empty description", () => {
    const layout = page(1, ["A wiring diagram follows."]);
    layout.pictures = [{ key: SCREENSHOT_SHA, box: { left: 72, top: 100, right: 392, bottom: 300 }, textOffset: layout.text.length }];
    const storedText = mergePageReadings({
      pages: [layout, page(2, ["Back cover"])],
      readings: new Map([[1, [{ kind: "figure", box: share(70, 110, 400, 290), description: "", markdown: "Relay → Fuse → Lamp" }]]]),
    });

    const pages = buildDocumentReading({ storedText, profile: PDF, pictures: [], readTables: new Map() });

    expect(pages[0]?.sections).toEqual([
      { kind: "text", text: "A wiring diagram follows." },
      { kind: "figure", description: "", markdown: "Relay → Fuse → Lamp" },
    ]);
  });
});

describe("buildDocumentReading: an unpaged text", () => {
  it("reads a PDF no page reading marked as one unpaged text, its line breaks kept, pictures at the end of their line", () => {
    const storedText = "Harbour light controller\n\nSerial number format:  HL 204   B\nThen close the dialog.";
    const midLine = storedText.indexOf("HL 204");

    const pages = buildDocumentReading({ storedText, profile: PDF, pictures: [picture("dialog", midLine, 1)], readTables: new Map() });

    expect(pages).toEqual([{
      pageNumber: null,
      sections: [
        { kind: "text", text: "Harbour light controller\n\nSerial number format:  HL 204   B" },
        { kind: "picture", imageId: "dialog" },
        { kind: "text", text: "Then close the dialog." },
      ],
    }]);
  });

  it("reads authored markdown as markdown, a picture after the paragraph it sits in, and never takes its comments for page markers", () => {
    const storedText = "# Alpine flowers\n\nGentians cover the upper meadow\nin early June.\n\n<!-- page 2 -->\nEdelweiss grows on limestone.";
    const midParagraph = storedText.indexOf("meadow");

    const pages = buildDocumentReading({ storedText, profile: MARKDOWN, pictures: [picture("gentians", midParagraph)], readTables: new Map() });

    expect(pages).toEqual([{
      pageNumber: null,
      sections: [
        { kind: "markdown", markdown: "# Alpine flowers\n\nGentians cover the upper meadow\nin early June." },
        { kind: "picture", imageId: "gentians" },
        { kind: "markdown", markdown: "<!-- page 2 -->\nEdelweiss grows on limestone." },
      ],
    }]);
  });

  it("adds no picture section where the text shows its own pictures", () => {
    const storedText = "# Alpine flowers\n\n![Gentians](https://cdn.example/gentians.jpg)";

    const pages = buildDocumentReading({
      storedText,
      profile: { format: "markdown", pageReadingMarkers: false, placesPictures: false },
      pictures: [picture("gentians", storedText.indexOf("!["))],
      readTables: new Map(),
    });

    expect(pages).toEqual([{ pageNumber: null, sections: [{ kind: "markdown", markdown: storedText }] }]);
  });

  it("reads an empty text as one page with nothing on it", () => {
    expect(buildDocumentReading({ storedText: "", profile: PLAIN_TEXT, pictures: [picture("late", 12)], readTables: new Map() }))
      .toEqual([{ pageNumber: null, sections: [{ kind: "picture", imageId: "late" }] }]);
  });
});

describe("storedTextProfileOf", () => {
  const upload = (sourceFilename: string, sourceMimeType: string) => ({ sourceKind: "uploaded_file" as const, sourceFilename, sourceMimeType });

  it("reads a file's extracted text as plain text, and only a PDF's for page reading markers", () => {
    expect(storedTextProfileOf(upload("manual.pdf", "application/pdf"))).toEqual({ format: "text", pageReadingMarkers: true, placesPictures: true });
    expect(storedTextProfileOf(upload("notes.txt", "text/plain"))).toEqual({ format: "text", pageReadingMarkers: false, placesPictures: true });
    expect(storedTextProfileOf(upload("guide.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")))
      .toEqual({ format: "text", pageReadingMarkers: false, placesPictures: true });
  });

  it("reads a Markdown file, a spreadsheet and inline text as markdown, a Markdown file with its own pictures", () => {
    expect(storedTextProfileOf(upload("readme.md", "text/markdown"))).toEqual({ format: "markdown", pageReadingMarkers: false, placesPictures: false });
    expect(storedTextProfileOf(upload("prices.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")))
      .toMatchObject({ format: "markdown", pageReadingMarkers: false });
    expect(storedTextProfileOf({ sourceKind: "inline_text" })).toEqual({ format: "markdown", pageReadingMarkers: false, placesPictures: true });
  });
});

describe("storedOriginalOf", () => {
  const stored = {
    title: "Harbour light manual",
    sourceKind: "uploaded_file" as const,
    sourceFilename: "harbour-light.pdf",
    sourceMimeType: "application/pdf",
    sourceStorageBucket: "documents",
    sourceStorageObject: "workspaces/w/documents/d",
    sourceSizeBytes: 48_213,
    contentSizeBytes: 48_213,
  };

  it("names the uploaded file a document keeps, a PDF as a PDF", () => {
    expect(storedOriginalOf(stored)).toEqual({ filename: "harbour-light.pdf", sizeBytes: 48_213, kind: "pdf" });
    expect(storedOriginalOf({ ...stored, sourceFilename: "harbour-light.docx", sourceMimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }))
      .toEqual({ filename: "harbour-light.docx", sizeBytes: 48_213, kind: "other" });
  });

  it("names none for a document without a stored file", () => {
    expect(storedOriginalOf({ ...stored, sourceKind: "inline_text", sourceFilename: null, sourceStorageBucket: null, sourceStorageObject: null })).toBeNull();
    expect(storedOriginalOf({ ...stored, sourceStorageObject: null })).toBeNull();
  });
});

describe("textPicturesOf", () => {
  const listed = (id: string, textOffset: number | null, summary: Partial<AddressedDocumentImage["summary"]> = {}): AddressedDocumentImage => ({
    summary: { id, role: "inline", status: "stored", alt: "", caption: null, width: 800, height: 600, sourceUrl: `embedded:${id}`, siteWide: false, ...summary },
    textOffset,
  });

  it("gives a reading the stored inline pictures an answer shows as the document's own, each with its place", () => {
    const pictures = textPicturesOf([
      listed("dialog", 40, { pageNumber: 2 }),
      listed("cover", null, { role: "primary" }),
      listed("banner", 0, { siteWide: true }),
      listed("pending", 10, { status: "pending" }),
      listed("skipped", 12, { status: "skipped" }),
      listed("unplaced", null),
    ]);

    expect(pictures).toEqual([picture("dialog", 40, 2), picture("unplaced", null)]);
  });
});
