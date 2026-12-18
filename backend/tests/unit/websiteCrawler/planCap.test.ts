import { describe, expect, it } from "vitest";

import { capCrawlToAllowance } from "../../../src/modules/websiteCrawler/planCap.js";

const allowance = (limit: number | null, used: number, sourceDocuments = 0) => ({ limit, used, sourceDocuments });

describe("capping a crawl at the plan's documents", () => {
  it("leaves the limit alone when there is no allowance to read", () => {
    expect(capCrawlToAllowance({ requested: 1000, allowance: null })).toEqual({ kind: "uncapped", limit: 1000 });
  });

  it("leaves the limit alone when the plan has no document limit", () => {
    expect(capCrawlToAllowance({ requested: 1000, allowance: allowance(null, 40) })).toEqual({ kind: "uncapped", limit: 1000 });
  });

  it("leaves the limit alone when it fits in what remains", () => {
    expect(capCrawlToAllowance({ requested: 100, allowance: allowance(300, 50) })).toEqual({ kind: "uncapped", limit: 100 });
    expect(capCrawlToAllowance({ requested: 250, allowance: allowance(300, 50) })).toEqual({ kind: "uncapped", limit: 250 });
  });

  it("caps a 1,000 page crawl of a new source on a 300 document plan at everything that remains", () => {
    expect(capCrawlToAllowance({ requested: 1000, allowance: allowance(300, 20) })).toEqual({ kind: "capped", limit: 280, remaining: 280 });
  });

  it("lets a source crawl as many pages as it already stores plus what remains", () => {
    // 300 stored of 300, 250 of them this source's: a recrawl may rewrite those 250 and add nothing.
    expect(capCrawlToAllowance({ requested: 1000, allowance: allowance(300, 300, 250) })).toEqual({ kind: "capped", limit: 250, remaining: 0 });
    expect(capCrawlToAllowance({ requested: 1000, allowance: allowance(300, 290, 250) })).toEqual({ kind: "capped", limit: 260, remaining: 10 });
  });

  it("is exhausted when nothing remains and the source stores nothing", () => {
    expect(capCrawlToAllowance({ requested: 1000, allowance: allowance(300, 300) })).toEqual({ kind: "exhausted", remaining: 0, limit: 300, used: 300 });
    expect(capCrawlToAllowance({ requested: 1000, allowance: allowance(300, 400) })).toMatchObject({ kind: "exhausted", remaining: 0 });
  });

  it("holds back the documents a start reserves, and marks the crawl capped when they bind", () => {
    expect(capCrawlToAllowance({ requested: 500, allowance: allowance(300, 0), reserve: 10 })).toEqual({ kind: "capped", limit: 290, remaining: 300 });
    expect(capCrawlToAllowance({ requested: 100, allowance: allowance(300, 0), reserve: 10 })).toEqual({ kind: "uncapped", limit: 100 });
    expect(capCrawlToAllowance({ requested: 1000, allowance: allowance(300, 290, 250), reserve: 10 })).toEqual({ kind: "capped", limit: 250, remaining: 10 });
    // 295 of 300 stored: nothing is left once ten are held back.
    expect(capCrawlToAllowance({ requested: 100, allowance: allowance(300, 295), reserve: 10 })).toMatchObject({ kind: "exhausted", remaining: 5 });
  });
});
