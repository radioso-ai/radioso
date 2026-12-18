import { isUrlInScope } from "@radioso/crawler";
import { describe, expect, it } from "vitest";

import { MAX_SEED_URLS, normalizeSeedUrls } from "../../../src/modules/websiteCrawler/seedUrls.js";

// The rule a crawl applies to every URL it queues.
const crawlScope = async (candidate: string, base: string) => isUrlInScope(candidate, base);

describe("crawl seed URLs", () => {
  const base = "https://stillwater.example";

  it("keeps same-site pages in the order given, normalised and each once", async () => {
    const result = await normalizeSeedUrls(
      ["https://stillwater.example/pricing/", "https://stillwater.example/pricing#plans", "https://STILLWATER.example/about"],
      base,
      crawlScope,
    );

    expect(result.urls).toEqual(["https://stillwater.example/pricing", "https://stillwater.example/about"]);
    expect(result.dropped).toBe(1);
  });

  it("rejects a seed on another host, a non-http scheme, credentials and an unparsable value", async () => {
    const result = await normalizeSeedUrls(
      [
        "https://other.example/pricing",
        "https://stillwater.example.evil.example/pricing",
        "ftp://stillwater.example/file",
        "https://user:pass@stillwater.example/private",
        "not a url",
        "https://stillwater.example/contact",
      ],
      base,
      crawlScope,
    );

    expect(result.urls).toEqual(["https://stillwater.example/contact"]);
    expect(result.dropped).toBe(5);
  });

  it("follows the crawl's rule for www: a seed without it belongs to a base with it, and the reverse", async () => {
    expect((await normalizeSeedUrls(["https://stillwater.example/pricing"], "https://www.stillwater.example", crawlScope)).urls)
      .toEqual(["https://stillwater.example/pricing"]);
    expect((await normalizeSeedUrls(["https://www.stillwater.example/pricing"], base, crawlScope)).urls)
      .toEqual(["https://www.stillwater.example/pricing"]);
  });

  it("follows the crawl's rule for scheme and port", async () => {
    expect((await normalizeSeedUrls(["http://stillwater.example/faq"], base, crawlScope)).urls).toEqual(["http://stillwater.example/faq"]);
    expect((await normalizeSeedUrls(["https://stillwater.example:8443/x"], base, crawlScope)).urls).toEqual(["https://stillwater.example:8443/x"]);
  });

  it("keeps a seed to the base URL's path, as the crawl does", async () => {
    const result = await normalizeSeedUrls(
      ["https://stillwater.example/docs/setup", "https://stillwater.example/blog"],
      "https://stillwater.example/docs",
      crawlScope,
    );

    expect(result.urls).toEqual(["https://stillwater.example/docs/setup"]);
  });

  it("keeps only the first MAX_SEED_URLS and counts the rest as dropped", async () => {
    const seeds = Array.from({ length: MAX_SEED_URLS + 5 }, (_, index) => `https://stillwater.example/p${index}`);

    const result = await normalizeSeedUrls(seeds, base, crawlScope);

    expect(result.urls).toHaveLength(MAX_SEED_URLS);
    expect(result.urls[0]).toBe("https://stillwater.example/p0");
    expect(result.dropped).toBe(5);
  });

  it("returns nothing for no seeds", async () => {
    await expect(normalizeSeedUrls([], base, crawlScope)).resolves.toEqual({ urls: [], dropped: 0 });
  });
});
