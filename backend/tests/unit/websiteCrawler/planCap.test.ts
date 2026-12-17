import { describe, expect, it } from "vitest";

import { RESERVED_DOCUMENTS, capCrawlToAllowance } from "../../../src/modules/websiteCrawler/planCap.js";

describe("capping a crawl at the plan's documents", () => {
  it("leaves the limit alone when there is no allowance to read", () => {
    expect(capCrawlToAllowance({ requested: 1000, allowance: null })).toEqual({ kind: "uncapped", limit: 1000 });
  });

  it("leaves the limit alone when the plan has no document limit", () => {
    expect(capCrawlToAllowance({ requested: 1000, allowance: { limit: null, used: 40 } })).toEqual({ kind: "uncapped", limit: 1000 });
  });

  it("leaves the limit alone when it fits in what remains after the uploads reserve", () => {
    expect(capCrawlToAllowance({ requested: 100, allowance: { limit: 300, used: 50 } })).toEqual({ kind: "uncapped", limit: 100 });
  });

  it("caps a 1,000 page crawl on a 300 document plan at what remains, keeping the reserve", () => {
    expect(capCrawlToAllowance({ requested: 1000, allowance: { limit: 300, used: 20 } })).toEqual({
      kind: "capped",
      limit: 300 - 20 - RESERVED_DOCUMENTS,
      remaining: 280,
    });
  });

  it("caps at a few pages when little remains beyond the reserve", () => {
    expect(capCrawlToAllowance({ requested: 1000, allowance: { limit: 300, used: 285 } })).toMatchObject({ kind: "capped", limit: 5 });
  });

  it("is exhausted when nothing remains beyond the reserve", () => {
    expect(capCrawlToAllowance({ requested: 1000, allowance: { limit: 300, used: 290 } })).toEqual({ kind: "exhausted", remaining: 10 });
    expect(capCrawlToAllowance({ requested: 1000, allowance: { limit: 300, used: 400 } })).toEqual({ kind: "exhausted", remaining: 0 });
  });
});
