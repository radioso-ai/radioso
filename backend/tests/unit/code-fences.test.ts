import { describe, expect, it } from "vitest";

import { findFencedCodeRanges } from "../../src/modules/retrieval/domain/chunking/codeFences.js";

const rangesOf = (text: string): string[] => findFencedCodeRanges(text).map(([from, to]) => text.slice(from, to));

describe("findFencedCodeRanges", () => {
  it("finds top-level fences, and runs an unclosed one to the end", () => {
    expect(rangesOf("a\n```\ncode\n```\nb")).toEqual(["```\ncode\n```"]);
    expect(rangesOf("a\n```\ncode\nmore")).toEqual(["```\ncode\nmore"]);
  });

  it("closes a fence only on the same character, at least as long", () => {
    expect(rangesOf("````\n```\n~~~\n````\nafter")).toEqual(["````\n```\n~~~\n````"]);
  });

  it("finds a fence inside a blockquote, closed at the same quote depth", () => {
    const text = "> intro\n> ```ts\n> const a = 1;\n> ```\n> outro";
    expect(rangesOf(text)).toEqual(["> ```ts\n> const a = 1;\n> ```"]);
  });

  it("ends an unclosed quoted fence when its quote ends", () => {
    expect(rangesOf("> ```\n> code\n\nplain text")).toEqual(["> ```\n> code"]);
    expect(rangesOf("> ```\n> code\nlazy line")).toEqual(["> ```\n> code"]);
  });

  it("does not close a quoted fence with a closer at a deeper quote depth", () => {
    expect(rangesOf("> ```\n> > ```\n> code\n> ```\nend")).toEqual(["> ```\n> > ```\n> code\n> ```"]);
  });

  it("ends a nested quoted fence when a line leaves the inner quote", () => {
    expect(rangesOf("> > ```\n> > code\n> outer\nend")).toEqual(["> > ```\n> > code"]);
  });

  it("closes a fence only on a closer with nothing but whitespace after the marker", () => {
    expect(rangesOf("```\n```python\ncode\n```  \nafter")).toEqual(["```\n```python\ncode\n```  "]);
    expect(rangesOf("> ```\n> ```python\n> ```\nafter")).toEqual(["> ```\n> ```python\n> ```"]);
  });

  it("reads a quote prefix with spaces before each marker, and a space or a tab after it", () => {
    expect(rangesOf(">  > ```\n>  > code\n>  > ```\nafter")).toEqual([">  > ```\n>  > code\n>  > ```"]);
    expect(rangesOf(">\t```\n>\tcode\n>\t```\nafter")).toEqual([">\t```\n>\tcode\n>\t```"]);
  });

  it("does not open a backtick fence whose info string holds a backtick", () => {
    expect(rangesOf("```a`b\ncode")).toEqual([]);
    expect(rangesOf("> ```a`b\n> code")).toEqual([]);
    expect(rangesOf("~~~a`b\ncode\n~~~")).toEqual(["~~~a`b\ncode\n~~~"]);
  });
});
