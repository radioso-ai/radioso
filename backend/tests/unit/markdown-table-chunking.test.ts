import { describe, expect, it } from "vitest";

import type { ChunkOutput } from "../../src/modules/retrieval/domain/chunking/chunkingStrategy.js";
import { FixedWindowChunkingStrategy } from "../../src/modules/retrieval/domain/chunking/fixedWindowChunkingStrategy.js";
import { findMarkdownTables } from "../../src/modules/retrieval/domain/chunking/markdownTables.js";

const chunk = (content: string, size: number, overlap = 0): Promise<ChunkOutput[]> =>
  new FixedWindowChunkingStrategy().chunk({
    title: "Price list",
    content,
    config: {
      fixedWindowChunkSize: size,
      fixedWindowChunkOverlap: overlap,
      structuredMinChunkSize: 24,
      structuredMaxChunkSize: 220,
    },
  });

const HEADER = "| Product | Unit price | Stock |";
const SEPARATOR = "| --- | --- | --- |";
const row = (index: number): string => `| Widget ${index} | ${index}.50 EUR | ${index * 3} |`;
const tableOf = (rows: number, separator = SEPARATOR): string =>
  [HEADER, separator, ...Array.from({ length: rows }, (_, index) => row(index + 1))].join("\n");

describe("Markdown tables in fixed-window chunking", () => {
  it("keeps a table that fits one chunk whole, starting a new chunk for it", async () => {
    const intro = "The spring price list covers every widget we sell and is revised each quarter by the shop team. ".repeat(3).trim();
    const table = tableOf(4);
    const text = `${intro}\n\n${table}\n\nPrices exclude delivery.`;

    const chunks = await chunk(text, 330);

    const holders = chunks.filter((entry) => entry.content.includes(HEADER));
    expect(holders).toHaveLength(1);
    expect(holders[0].content).toContain(row(4));
    expect(holders[0].content).toContain(SEPARATOR);
    for (const entry of chunks) {
      expect(entry.content.length).toBeLessThanOrEqual(330);
    }
  });

  it("splits a large table between rows and repeats the header and separator in every continuation chunk", async () => {
    const text = `Spring prices\n\n${tableOf(40)}\n\nPrices exclude delivery.`;

    const chunks = await chunk(text, 300, 60);
    const tableChunks = chunks.filter((entry) => entry.content.includes("| Widget "));

    expect(tableChunks.length).toBeGreaterThan(2);
    for (const entry of tableChunks.slice(1)) {
      expect(entry.content.startsWith(`${HEADER}\n${SEPARATOR}\n| Widget `)).toBe(true);
      expect(entry.content.length).toBeLessThanOrEqual(300);
      for (const line of entry.content.split("\n").slice(2)) {
        expect(line).toMatch(/^\| Widget \d+ \| [\d.]+ EUR \| \d+ \|$/);
      }
    }
    const seenRows = tableChunks.flatMap((entry) => entry.content.split("\n").filter((line) => line.startsWith("| Widget ")));
    expect(seenRows).toEqual(Array.from({ length: 40 }, (_, index) => row(index + 1)));
  });

  it("keeps offsets on the real span of the rows a continuation chunk carries", async () => {
    const text = tableOf(40);

    const chunks = await chunk(text, 300);

    for (const entry of chunks) {
      const span = text.slice(entry.startOffset, entry.endOffset);
      expect(span.startsWith("| ")).toBe(true);
      expect(entry.content.endsWith(span)).toBe(true);
      if (entry.startOffset > 0) {
        expect(text[entry.startOffset - 1]).toBe("\n");
      }
    }
    expect(chunks[0].startOffset).toBe(0);
    expect(chunks.at(-1)?.endOffset).toBe(text.length);
    for (let index = 1; index < chunks.length; index += 1) {
      expect(chunks[index].startOffset).toBeGreaterThanOrEqual(chunks[index - 1].endOffset);
    }
  });

  it("keeps a table with alignment colons and escaped pipes whole", async () => {
    const table = [
      "| Code | Note | Price |",
      "|:---|:---:|---:|",
      "| A1 | in stock \\| shelf 2 | 4.00 |",
      "| B2 | back order | 5.00 |",
    ].join("\n");
    const text = `${"Filler sentence about the shop. ".repeat(8).trim()}\n\n${table}`;

    const chunks = await chunk(text, 320);

    expect(chunks.filter((entry) => entry.content.includes("| Code | Note | Price |"))).toHaveLength(1);
    expect(chunks.find((entry) => entry.content.includes("| Code |"))?.content).toContain(table);
  });

  it("repeats an alignment separator verbatim on continuation chunks", async () => {
    const separator = "|:---|---:|:---:|";
    const chunks = await chunk(tableOf(40, separator), 300);

    expect(chunks.length).toBeGreaterThan(2);
    for (const entry of chunks) {
      expect(entry.content.startsWith(`${HEADER}\n${separator}\n`)).toBe(true);
    }
  });

  it("chunks text without a table exactly as plain windows", async () => {
    const text = Array.from({ length: 30 }, (_, index) => `Sentence number ${index} describes the shop in plain words.`).join(" ");

    const chunks = await chunk(text, 200, 40);

    expect(chunks.length).toBeGreaterThan(3);
    for (const entry of chunks) {
      expect(entry.content).toBe(text.slice(entry.startOffset, entry.endOffset));
    }
  });

  it("leaves no chunk inside another when overlap meets a table larger than a chunk", async () => {
    const sentence = "The spring price list covers every widget we sell.";

    for (const before of [3, 4, 5, 6]) {
      for (const after of [2, 3, 4, 5]) {
       for (const caption of [0, 10, 20, 30, 40, 50]) {
        const text = `${Array(before).fill(sentence).join(" ")}\n${"c".repeat(caption)}\n${tableOf(40)}\n\n${Array(after).fill(sentence).join(" ")}`;

        const chunks = await chunk(text, 300, 60);

        for (const [index, entry] of chunks.entries()) {
          for (const other of chunks.filter((_, otherIndex) => otherIndex !== index)) {
            expect(other.startOffset <= entry.startOffset && entry.endOffset <= other.endOffset).toBe(false);
          }
        }
       }
      }
    }
  });

  it("starts the table's first chunk at the caption before it when both fit", async () => {
    const intro = "The spring price list covers every widget we sell and is revised each quarter. ".repeat(2).trim();
    const text = `${intro}\n\nSpring prices\n${tableOf(40)}`;

    const chunks = await chunk(text, 300, 60);

    const first = chunks.find((entry) => entry.content.includes(HEADER));
    expect(first?.content).toContain("Spring prices\n| Product");
    expect(chunks.some((entry) => entry.content.endsWith("Spring prices"))).toBe(false);
  });

  it("ends a table at a line that opens another block", async () => {
    const blocks = ["# Next | section", "```", "~~~", "- item | one", "1. item | one", "> quote | here"];
    for (const opener of blocks) {
      const text = `${tableOf(2)}\n${opener}`;
      const [table] = findMarkdownTables(text);
      expect(text.slice(table.startOffset, table.endOffset)).toBe(tableOf(2));
    }
  });

  it("does not treat a pipe table inside a code fence as a table", async () => {
    const fenced = `\`\`\`\n${tableOf(40)}\n\`\`\``;

    const chunks = await chunk(fenced, 300);

    for (const entry of chunks) {
      expect(entry.content).toBe(fenced.slice(entry.startOffset, entry.endOffset));
    }
  });
});

describe("Markdown tables inside a blockquote", () => {
  const QUOTED_HEADER = "> | Vessel class | Harbour | Coastal |";
  const QUOTED_SEPARATOR = "> | --- | --- | --- |";
  const quotedRow = (index: number): string => `> | Vessel ${index} | Quick pulse ${index} | Long flash |`;
  const figure = (rows: number): string => [
    "<!-- figure 0123456789abcdef -->",
    "> A workshop poster mapping vessel classes to beacon profiles.",
    ">",
    QUOTED_HEADER,
    QUOTED_SEPARATOR,
    ...Array.from({ length: rows }, (_, index) => quotedRow(index + 1)),
    ">",
    "> Beacons are tested every spring.",
  ].join("\n");

  it("finds a quoted table by its prefixed lines and stops at quoted text", () => {
    const text = figure(2);

    const [table, ...rest] = findMarkdownTables(text);

    expect(rest).toEqual([]);
    expect(table.headerBlock).toBe(`${QUOTED_HEADER}\n${QUOTED_SEPARATOR}`);
    expect(table.rows.map((entry) => text.slice(entry.startOffset, entry.endOffset))).toEqual([quotedRow(1), quotedRow(2)]);
    expect(text.slice(table.startOffset, table.endOffset)).toBe([QUOTED_HEADER, QUOTED_SEPARATOR, quotedRow(1), quotedRow(2)].join("\n"));
  });

  it("ends a quoted table at a line with a different or no prefix", () => {
    for (const next of ["| Vessel 9 | x | y |", ">> | Vessel 9 | x | y |"]) {
      const text = [QUOTED_HEADER, QUOTED_SEPARATOR, quotedRow(1), next].join("\n");
      const [table] = findMarkdownTables(text);
      expect(table.rows).toHaveLength(1);
    }
  });

  it("keeps a quoted table that fits whole", async () => {
    const text = figure(3);

    const chunks = await chunk(text, 600);

    expect(chunks.filter((entry) => entry.content.includes(QUOTED_HEADER))).toHaveLength(1);
    expect(chunks.find((entry) => entry.content.includes(QUOTED_HEADER))?.content).toContain(quotedRow(3));
  });

  it("repeats the quoted header and separator on every continuation chunk", async () => {
    const text = figure(40);

    const chunks = await chunk(text, 300, 60);
    const tableChunks = chunks.filter((entry) => entry.content.includes("| Vessel "));

    expect(tableChunks.length).toBeGreaterThan(2);
    for (const entry of tableChunks.slice(1)) {
      expect(entry.content.startsWith(`${QUOTED_HEADER}\n${QUOTED_SEPARATOR}\n> | Vessel `)).toBe(true);
      expect(entry.content.length).toBeLessThanOrEqual(300);
    }
    const seenRows = tableChunks.flatMap((entry) => entry.content.split("\n").filter((line) => /^> \| Vessel \d+ /.test(line)));
    expect(seenRows).toEqual(Array.from({ length: 40 }, (_, index) => quotedRow(index + 1)));
    expect(chunks.some((entry) => entry.content.includes("> Beacons are tested every spring."))).toBe(true);
    expect(tableChunks.some((entry) => entry.content.split("\n").some((line) => line === "> Beacons are tested every spring."
      && entry.content.indexOf(line) < entry.content.lastIndexOf("> | Vessel ")))).toBe(false);
  });
});

describe("findMarkdownTables", () => {
  it("finds the header, separator, and rows of each table with their offsets", () => {
    const text = `Intro\n\n${tableOf(2)}\n\nOutro | with a pipe`;

    const [table, ...rest] = findMarkdownTables(text);

    expect(rest).toEqual([]);
    expect(text.slice(table.startOffset, table.endOffset)).toBe(tableOf(2));
    expect(table.headerBlock).toBe(`${HEADER}\n${SEPARATOR}`);
    expect(table.rows.map((entry) => text.slice(entry.startOffset, entry.endOffset))).toEqual([row(1), row(2)]);
  });

  it("requires a separator row whose cell count matches the header", () => {
    expect(findMarkdownTables("| a | b |\n| --- |\n| 1 | 2 |")).toEqual([]);
    expect(findMarkdownTables("| a | b |\n| 1 | 2 |")).toEqual([]);
  });
});

describe("Markdown tables and code fences inside a blockquote", () => {
  const quoted = (text: string): string => text.split("\n").map((line) => `> ${line}`).join("\n");
  const quotedCode = (fence: string): string => quoted(`${fence}\n${tableOf(3)}\n${fence}`);

  it("does not treat pipe lines inside a quoted code fence as a table", () => {
    expect(findMarkdownTables(quotedCode("```"))).toEqual([]);
    expect(findMarkdownTables(quotedCode("~~~"))).toEqual([]);
    expect(findMarkdownTables(`> > \`\`\`\n${quoted(quoted(tableOf(2)))}\n> > \`\`\``)).toEqual([]);
  });

  it("still finds a quoted table after a closed quoted fence", () => {
    const text = `${quotedCode("```")}\n>\n${quoted(tableOf(2))}`;
    const tables = findMarkdownTables(text);
    expect(tables).toHaveLength(1);
    expect(text.slice(tables[0].startOffset, tables[0].endOffset)).toBe(quoted(tableOf(2)));
  });

  it("keeps a quoted fence open past a shorter or different closer, and past a closer at another depth", () => {
    const text = quoted(`\`\`\`\`\n\`\`\`\n${tableOf(2)}\n~~~\n\`\`\`\``);
    expect(findMarkdownTables(text)).toEqual([]);
    expect(findMarkdownTables(`> \`\`\`\n> > \`\`\`\n${quoted(quoted(tableOf(2)))}`)).toEqual([]);
  });

  it("ends an unclosed quoted fence with its quote", () => {
    const text = `> \`\`\`\n> code | here\n\n${tableOf(2)}`;
    const tables = findMarkdownTables(text);
    expect(tables).toHaveLength(1);
    expect(text.slice(tables[0].startOffset, tables[0].endOffset)).toBe(tableOf(2));
  });

  it("keeps top-level fences as they were", () => {
    expect(findMarkdownTables(`\`\`\`\n${tableOf(2)}\n\`\`\``)).toEqual([]);
    expect(findMarkdownTables(`\`\`\`\`\n\`\`\`\n${tableOf(2)}\n\`\`\`\n\`\`\`\``)).toEqual([]);
    expect(findMarkdownTables(`\`\`\`\ncode\n\`\`\`\n${tableOf(2)}`)).toHaveLength(1);
    // A fence opened inside a quote does not swallow a top-level table after the quote.
    expect(findMarkdownTables(`> \`\`\`\n${tableOf(2)}`)).toHaveLength(1);
  });

  it("keeps a fence open past a line that only starts like a closer", () => {
    expect(findMarkdownTables(`\`\`\`\n\`\`\`python\n${tableOf(2)}\n\`\`\``)).toEqual([]);
    expect(findMarkdownTables(quoted(`\`\`\`\n\`\`\`python\n${tableOf(2)}\n\`\`\``))).toEqual([]);
  });

  it("finds a table after a line that looks like a fence opener but is not one", () => {
    expect(findMarkdownTables(`\`\`\`a\`b\n${tableOf(2)}`)).toHaveLength(1);
  });
});
