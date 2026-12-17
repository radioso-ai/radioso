import { describe, expect, it } from "vitest";

import { MAX_SEED_URLS, normalizeSeedUrls } from "../../../src/modules/websiteCrawler/seedUrls.js";

describe("crawl seed URLs", () => {
  const base = "https://stillwater.example";

  it("keeps same-site pages in the order given, normalised and each once", () => {
    const result = normalizeSeedUrls(
      ["https://stillwater.example/pricing/", "https://stillwater.example/pricing#plans", "https://STILLWATER.example/about"],
      base,
    );

    expect(result.urls).toEqual(["https://stillwater.example/pricing", "https://stillwater.example/about"]);
    expect(result.dropped).toBe(1);
  });

  it("rejects a seed on another host, a non-http scheme, credentials and an unparsable value", () => {
    const result = normalizeSeedUrls(
      [
        "https://other.example/pricing",
        "https://stillwater.example.evil.example/pricing",
        "ftp://stillwater.example/file",
        "https://user:pass@stillwater.example/private",
        "not a url",
        "https://stillwater.example/contact",
      ],
      base,
    );

    expect(result.urls).toEqual(["https://stillwater.example/contact"]);
    expect(result.dropped).toBe(5);
  });

  it("treats a seed on a different port as another site", () => {
    expect(normalizeSeedUrls(["https://stillwater.example:8443/x"], base).urls).toEqual([]);
  });

  it("accepts the other scheme on the same host, since a site that redirects http to https is one site", () => {
    expect(normalizeSeedUrls(["http://stillwater.example/faq"], base).urls).toEqual(["http://stillwater.example/faq"]);
  });

  it("is scoped to the base URL's host when the base URL has a path", () => {
    expect(normalizeSeedUrls(["https://stillwater.example/other"], "https://stillwater.example/docs").urls).toEqual([
      "https://stillwater.example/other",
    ]);
  });

  it("keeps only the first MAX_SEED_URLS and counts the rest as dropped", () => {
    const seeds = Array.from({ length: MAX_SEED_URLS + 5 }, (_, index) => `https://stillwater.example/p${index}`);

    const result = normalizeSeedUrls(seeds, base);

    expect(result.urls).toHaveLength(MAX_SEED_URLS);
    expect(result.urls[0]).toBe("https://stillwater.example/p0");
    expect(result.dropped).toBe(5);
  });

  it("returns nothing for no seeds", () => {
    expect(normalizeSeedUrls([], base)).toEqual({ urls: [], dropped: 0 });
  });
});
