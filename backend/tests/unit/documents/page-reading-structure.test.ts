import { describe, expect, it } from "vitest";

import { leavesLargeFigureBare, readsBetter } from "../../../src/modules/documents/domain/pageReading/pageReadingStructure.js";
import type { PageReadingBlock } from "../../../src/shared/domain/documentPageReading.js";

/** A letter page in points, with a workshop poster covering about a third of it and a small photo below. */
const POSTER = { left: 72, top: 72, right: 540, bottom: 432 };
const PHOTO = { left: 72, top: 480, right: 252, bottom: 600 };
const page = {
  width: 612,
  height: 792,
  pictures: [
    { key: "a".repeat(64), box: POSTER, textOffset: 0 },
    { key: "b".repeat(64), box: PHOTO, textOffset: 10 },
  ],
};

const share = (box: typeof POSTER) => ({ left: box.left / 612, top: box.top / 792, right: box.right / 612, bottom: box.bottom / 792 });

const figure = (markdown: string, box = share(POSTER)): PageReadingBlock => ({
  kind: "figure",
  box,
  description: "A workshop poster matching vessel classes to beacon profiles.",
  markdown,
});

/** The labels of an invented retrofit poster, one per line, as a reading that lost its structure writes them. */
const labels = (count: number): string =>
  Array.from({ length: count }, (_, index) => (index % 3 === 0 ? `Class B${index}` : index % 3 === 1 ? "Harbour profile" : `Kit 77${index}`)).join("\n");

describe("leavesLargeFigureBare", () => {
  it("finds a large figure written as dozens of labels with no table row and no path", () => {
    expect(leavesLargeFigureBare(page, [figure(labels(30))])).toBe(true);
  });

  it("starts at twenty lines, and leaves a large figure with fewer labels alone", () => {
    expect(leavesLargeFigureBare(page, [figure(labels(20))])).toBe(true);
    expect(leavesLargeFigureBare(page, [figure(labels(19))])).toBe(false);
    // A photo of a control panel with a handful of callouts is a genuine label list.
    expect(leavesLargeFigureBare(page, [figure(labels(8))])).toBe(false);
  });

  it("leaves a large figure whose reading holds a table alone", () => {
    const table = "| Class | Profile |\n| --- | --- |\n| B2 Ferry | Harbour |\n| B2 Tug | Coastal |";

    expect(leavesLargeFigureBare(page, [figure(`${labels(30)}\n${table}`)])).toBe(false);
  });

  it("leaves a large figure whose reading writes its connections as paths alone", () => {
    expect(leavesLargeFigureBare(page, [figure(`${labels(30)}\nClass B2 → Adapter harness → Update 4.2`)])).toBe(false);
  });

  it("leaves a small picture alone, however many labels its reading lists", () => {
    expect(leavesLargeFigureBare(page, [figure(labels(30), share(PHOTO))])).toBe(false);
    expect(leavesLargeFigureBare(page, [figure("Lamp\nMast\nCable", share(PHOTO))])).toBe(false);
  });

  it("leaves a page with no large picture alone", () => {
    const smallOnly = { ...page, pictures: [{ key: "b".repeat(64), box: PHOTO, textOffset: 10 }] };

    expect(leavesLargeFigureBare(smallOnly, [figure(labels(30))])).toBe(false);
  });

  it("judges figures only: a table block is never a bare label list", () => {
    expect(leavesLargeFigureBare(page, [{ ...figure(labels(30)), kind: "table", description: "" }])).toBe(false);
  });

  it("finds the bare figure among the page's other blocks", () => {
    const table: PageReadingBlock = { kind: "table", box: share(PHOTO), description: "", markdown: "| A | B |\n| --- | --- |\n| 1 | 2 |" };

    expect(leavesLargeFigureBare(page, [table, figure(labels(30))])).toBe(true);
  });
});

describe("readsBetter", () => {
  const bare = [figure(labels(30))];
  const withTable = [figure("| Class | Profile |\n| --- | --- |\n| B2 Ferry | Harbour |\n| B2 Tug | Coastal |")];
  const withPaths = [figure("Class B2 → Update 4.2\nClass A1 → Adapter harness → Lamp driver\nClass B3 → Update 4.2")];

  it("prefers the reading with more table rows and path lines, however long the other is", () => {
    expect(readsBetter(withTable, bare)).toBe(true);
    expect(readsBetter(withPaths, bare)).toBe(true);
    expect(readsBetter(bare, withTable)).toBe(false);
  });

  it("counts table rows and path lines alike, leaving out a table's separator row", () => {
    // Three rows against three paths: a tie on structure, settled by length, and the paths run longer.
    expect(withPaths[0]?.markdown.length).toBeGreaterThan(withTable[0]?.markdown.length ?? 0);
    expect(readsBetter(withTable, withPaths)).toBe(false);
    expect(readsBetter(withPaths, withTable)).toBe(true);
  });

  it("settles a tie on structure by length, and keeps the first of two equal readings", () => {
    expect(readsBetter([figure(labels(31))], bare)).toBe(true);
    expect(readsBetter([figure(labels(12))], bare)).toBe(false);
    expect(readsBetter(bare, bare)).toBe(false);
    expect(readsBetter([], bare)).toBe(false);
  });
});
