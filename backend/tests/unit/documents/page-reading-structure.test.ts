import { describe, expect, it } from "vitest";

import { leavesLargeFigureBare, withSecondReading } from "../../../src/modules/documents/domain/pageReading/pageReadingStructure.js";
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

  it("leaves a large figure whose reading writes its connections as paths alone, whichever arrow it draws", () => {
    for (const arrow of ["→", "->", "=>"]) {
      expect(leavesLargeFigureBare(page, [figure(`${labels(30)}\nClass B2 ${arrow} Adapter harness ${arrow} Update 4.2`)])).toBe(false);
    }
  });

  it("leaves a large settings screen read as one field and its value per line alone", () => {
    const fields = Array.from({ length: 24 }, (_, index) => `Parameter ${index + 1}: Option ${index % 3} (other choices: Off, On)`).join("\n");

    expect(leavesLargeFigureBare(page, [figure(fields)])).toBe(false);
    // A page in a language written with the full-width colon reads the same.
    expect(leavesLargeFigureBare(page, [figure(Array.from({ length: 24 }, (_, index) => `参数${index + 1}：开`).join("\n"))])).toBe(false);
  });

  it("does not take a clock time or an address for a field", () => {
    const times = Array.from({ length: 24 }, (_, index) => `${10 + (index % 10)}:30 https://lights.example/${index}`).join("\n");

    expect(leavesLargeFigureBare(page, [figure(times)])).toBe(true);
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

describe("withSecondReading", () => {
  const bare = figure(labels(30));
  const paths = figure("Class B2 → Update 4.2\nClass A1 -> Adapter harness -> Lamp driver\nClass B3 → Update 4.2");
  const cableTable: PageReadingBlock = { kind: "table", box: share(PHOTO), description: "", markdown: "| Model | Length |\n| --- | --- |\n| HL-1 | 12 m |" };
  const photo = figure("Lamp\nMast", share(PHOTO));

  it("puts the second reading's figure on the same picture in place of the bare one, and keeps every other block of the first", () => {
    const result = withSecondReading(page, [cableTable, bare, photo], [paths]);

    expect(result).toEqual({ improved: true, blocks: [cableTable, paths, photo] });
  });

  it("takes the second reading's figure by the bare figure's own box when it misses the picture", () => {
    // The bare figure's box runs from the poster's middle to well below it; the second sits in its lower part.
    const reaching = figure(labels(30), { left: 72 / 612, top: 0.3, right: 540 / 612, bottom: 0.75 });
    const below = { ...paths, box: { left: 0.2, top: 0.56, right: 0.8, bottom: 0.74 } };

    expect(withSecondReading(page, [reaching], [below])).toEqual({ improved: true, blocks: [below] });
  });

  it("keeps the first reading when the second's figure has no more structure, however long it is", () => {
    expect(withSecondReading(page, [bare], [figure(labels(45))])).toEqual({ improved: false, blocks: [bare] });
    expect(withSecondReading(page, [bare], [])).toEqual({ improved: false, blocks: [bare] });
  });

  it("never takes a figure from another picture, or a table block, for the bare figure", () => {
    const elsewhere = figure("Lamp → Mast", share(PHOTO));
    const table: PageReadingBlock = { ...cableTable, box: share(POSTER) };

    expect(withSecondReading(page, [bare], [elsewhere, table])).toEqual({ improved: false, blocks: [bare] });
  });

  it("takes the most structured of the second reading's figures on the picture", () => {
    const fewer = figure("Class B2 → Update 4.2");

    expect(withSecondReading(page, [bare], [fewer, paths]).blocks).toEqual([paths]);
  });
});
