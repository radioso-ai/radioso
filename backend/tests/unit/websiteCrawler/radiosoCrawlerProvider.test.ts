import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createRadiosoCrawlerUtilityProvider,
  createRadiosoWebsitePageProbe,
  RadiosoCrawlerProvider,
} from "../../../src/modules/websiteCrawler/radiosoCrawlerProvider.js";
import {
  createRadiosoCrawlScope,
  createRadiosoSiteUrlDiscovery,
  type DiscoveredSiteUrl,
  type SiteUrlDiscoveryPort,
} from "../../../src/modules/websiteCrawler/public.js";
import { fetchPublicUrl } from "../../../src/shared/infra/http/publicUrlFetch.js";

const mocks = vi.hoisted(() => ({
  crawlSite: vi.fn(),
  crawlSiteStream: vi.fn(),
  discoverSiteUrls: vi.fn(),
  isUrlInScope: vi.fn(),
  fetchPageWithScreenshot: vi.fn(),
  isPlaywrightAvailable: vi.fn(),
  probePages: vi.fn(),
}));

vi.mock("@radioso/crawler", () => ({
  crawlSite: mocks.crawlSite,
  crawlSiteStream: mocks.crawlSiteStream,
  discoverSiteUrls: mocks.discoverSiteUrls,
  isUrlInScope: mocks.isUrlInScope,
  fetchPageWithScreenshot: mocks.fetchPageWithScreenshot,
  isPlaywrightAvailable: mocks.isPlaywrightAvailable,
  probePages: mocks.probePages,
}));

describe("RadiosoCrawlerProvider", () => {
  beforeEach(() => {
    mocks.crawlSite.mockReset();
    mocks.crawlSiteStream.mockReset();
    mocks.discoverSiteUrls.mockReset();
    mocks.fetchPageWithScreenshot.mockReset();
    mocks.isPlaywrightAvailable.mockReset();
    delete process.env.WEBSITE_CRAWLER_USER_AGENT;
  });

  afterEach(() => {
    delete process.env.WEBSITE_CRAWLER_USER_AGENT;
  });

  it("maps crawled pages into the website crawler provider contract", async () => {
    mocks.crawlSite.mockResolvedValue([{
      url: "https://example.com/docs",
      frontierUrl: "https://example.com",
      title: "Docs",
      text: "Documentation",
      html: "<main>Documentation</main>",
      httpStatus: 200,
      links: [],
      status: "success",
      etag: "\"abc\"",
      lastModified: "Wed, 01 Jan 2025 00:00:00 GMT",
      transportUsed: "http",
      httpAttempted: true,
      browserAttempted: false,
      browserFallbackReason: null,
      httpQualityScore: 0.95,
      images: [
        { url: "https://cdn.example.com/cover.jpg", role: "primary", alt: "", caption: null, textOffset: null },
        { url: "https://cdn.example.com/ridge.jpg", role: "inline", alt: "Ridge", caption: "The ridge", textOffset: 13 },
      ],
    }]);

    const provider = new RadiosoCrawlerProvider();
    const result = await provider.crawl({
      url: "https://example.com",
      limit: 5,
    });

    expect(mocks.crawlSite).toHaveBeenCalledWith(expect.objectContaining({
      baseUrl: "https://example.com",
      pageLimit: 5,
      pageConcurrency: 1,
      userAgent: "RadiosoCrawler/1.0",
      signal: undefined,
      seedPendingUrls: [],
      includeBaseUrl: true,
    }));
    expect(result).toEqual({
      provider: "radioso-crawler",
      status: "completed",
      pages: [{
        sourceUrl: "https://example.com/docs",
        canonicalUrl: "https://example.com/docs",
        title: "Docs",
        content: "Documentation",
        images: [
          { sourceUrl: "https://cdn.example.com/cover.jpg", role: "primary", alt: "", caption: null, textOffset: null },
          { sourceUrl: "https://cdn.example.com/ridge.jpg", role: "inline", alt: "Ridge", caption: "The ridge", textOffset: 13 },
        ],
        metadata: {
          frontierUrl: "https://example.com",
          crawlerStatus: "success",
          httpStatus: 200,
          etag: "\"abc\"",
          lastModified: "Wed, 01 Jan 2025 00:00:00 GMT",
          transportUsed: "http",
          httpAttempted: true,
          browserAttempted: false,
          browserFallbackReason: null,
          httpQualityScore: 0.95,
          pageType: null,
          qualityScore: null,
          skipReason: null,
          extractedContainer: null,
          normalizedContentHash: null,
          error: null,
        },
      }],
    });
  });

  it("passes the configured crawler user agent to the crawler package", async () => {
    process.env.WEBSITE_CRAWLER_USER_AGENT = "ExampleDocsCrawler/1.0 (+https://example.com/crawler)";
    mocks.crawlSite.mockResolvedValue([]);

    const provider = new RadiosoCrawlerProvider();
    await provider.crawl({
      url: "https://example.com",
      limit: 5,
    });

    expect(mocks.crawlSite).toHaveBeenCalledWith(expect.objectContaining({
      userAgent: "ExampleDocsCrawler/1.0 (+https://example.com/crawler)",
    }));
  });

  it("passes the public URL validator and connection-bound fetcher to batch and streaming crawler calls", async () => {
    mocks.crawlSite.mockResolvedValue([]);
    mocks.crawlSiteStream.mockResolvedValue({ pages: 0 });

    const provider = new RadiosoCrawlerProvider();
    await provider.crawl({
      url: "https://example.com",
      limit: 5,
    });
    await provider.crawlStream({
      url: "https://example.com",
      limit: 5,
    }, async () => {});

    const batchParams = mocks.crawlSite.mock.calls[0]?.[0] as {
      validateNavigationUrl?: (url: string) => Promise<void> | void;
      fetchImpl?: typeof fetch;
    };
    const streamParams = mocks.crawlSiteStream.mock.calls[0]?.[0] as {
      validateNavigationUrl?: (url: string) => Promise<void> | void;
      fetchImpl?: typeof fetch;
    };

    expect(batchParams.validateNavigationUrl).toEqual(expect.any(Function));
    expect(streamParams.validateNavigationUrl).toEqual(expect.any(Function));
    expect(batchParams.fetchImpl).toEqual(expect.any(Function));
    expect(streamParams.fetchImpl).toEqual(expect.any(Function));
    await expect(batchParams.validateNavigationUrl?.("http://127.0.0.1/")).rejects.toThrow("publicly routable host");
    await expect(streamParams.validateNavigationUrl?.("http://127.0.0.1/")).rejects.toThrow("publicly routable host");
  });

  it("keeps browser transport disabled until it has connection-bound egress", async () => {
    mocks.isPlaywrightAvailable.mockResolvedValue(true);
    const utility = createRadiosoCrawlerUtilityProvider();

    await expect(utility.isBrowserTransportAvailable()).resolves.toBe(false);
    await expect(utility.fetchPageWithScreenshot("https://example.com"))
      .rejects.toThrow("connection-bound egress");
    expect(mocks.isPlaywrightAvailable).not.toHaveBeenCalled();
    expect(mocks.fetchPageWithScreenshot).not.toHaveBeenCalled();
  });

  it("does not seed already-processed checkpoint URLs back into the crawler", async () => {
    mocks.crawlSite.mockResolvedValue([]);

    const provider = new RadiosoCrawlerProvider();
    await provider.crawl({
      url: "https://example.com",
      limit: 1,
      checkpoint: {
        discoveredUrls: ["https://example.com/docs"],
        queuedUrls: ["https://example.com/docs", "https://example.com/next"],
        processingUrls: ["https://example.com/current"],
        processedCanonicalUrls: ["https://example.com/docs", "https://example.com/current"],
        accepted: 1,
        skipped: 0,
        failed: 0,
        lastProcessedAt: "2026-05-11T10:00:00.000Z",
      },
    });

    expect(mocks.crawlSite).toHaveBeenCalledWith(expect.objectContaining({
      seedPendingUrls: ["https://example.com/next"],
      includeBaseUrl: false,
    }));
  });

  it("yields a streaming crawl when its execution slice expires", async () => {
    vi.useFakeTimers();
    mocks.crawlSiteStream.mockImplementation(async ({ signal }: { signal?: AbortSignal }) => {
      if (!signal) {
        return { pages: 0 };
      }
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
      });
      return { pages: 0 };
    });

    try {
      const provider = new RadiosoCrawlerProvider();
      const resultPromise = provider.crawlStream({
        url: "https://example.com",
        limit: 100,
        maxDurationMs: 240_000,
      }, async () => {});

      await vi.advanceTimersByTimeAsync(240_000);

      await expect(resultPromise).resolves.toMatchObject({
        provider: "radioso-crawler",
        outcome: "yielded",
        frontierExhausted: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not mask checkpoint callback failures after its execution slice expires", async () => {
    vi.useFakeTimers();
    const checkpointError = new Error("checkpoint persistence failed");
    mocks.crawlSiteStream.mockImplementation(async ({
      signal,
      onCandidateUrl,
    }: {
      signal?: AbortSignal;
      onCandidateUrl: (decision: { decision: "accepted"; canonicalUrl: string }) => Promise<void>;
    }) => {
      await new Promise<void>((resolve) => {
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      await onCandidateUrl({
        decision: "accepted",
        canonicalUrl: "https://example.com/docs",
      });
      return { pages: 0 };
    });

    try {
      const provider = new RadiosoCrawlerProvider();
      const resultPromise = provider.crawlStream({
        url: "https://example.com",
        limit: 100,
        maxDurationMs: 240_000,
        onCheckpointEvent: vi.fn().mockRejectedValue(checkpointError),
      }, async () => {});
      const rejection = expect(resultPromise).rejects.toBe(checkpointError);

      await vi.advanceTimersByTimeAsync(240_000);

      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not mask unrelated crawler failures after its execution slice expires", async () => {
    vi.useFakeTimers();
    const crawlerError = new Error("crawler cleanup failed");
    mocks.crawlSiteStream.mockImplementation(async ({ signal }: { signal?: AbortSignal }) => {
      await new Promise<void>((resolve) => {
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      throw crawlerError;
    });

    try {
      const provider = new RadiosoCrawlerProvider();
      const resultPromise = provider.crawlStream({
        url: "https://example.com",
        limit: 100,
        maxDurationMs: 240_000,
      }, async () => {});
      const rejection = expect(resultPromise).rejects.toBe(crawlerError);

      await vi.advanceTimersByTimeAsync(240_000);

      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports whether the crawler exhausted its frontier, sizing discovery from the whole crawl's limit", async () => {
    mocks.crawlSiteStream.mockResolvedValueOnce({ pages: 2, frontierExhausted: true });
    mocks.crawlSiteStream.mockResolvedValueOnce({ pages: 3, frontierExhausted: false });
    const provider = new RadiosoCrawlerProvider();

    const exhausted = await provider.crawlStream({ url: "https://example.com", limit: 3, totalLimit: 10 }, async () => {});
    const capped = await provider.crawlStream({ url: "https://example.com", limit: 3, totalLimit: 10 }, async () => {});

    expect(mocks.crawlSiteStream).toHaveBeenCalledWith(expect.objectContaining({ pageLimit: 3, totalPageLimit: 10 }));
    expect(exhausted).toMatchObject({ outcome: "completed", frontierExhausted: true });
    expect(capped).toMatchObject({ outcome: "completed", frontierExhausted: false });
  });

  it("records a link the crawler dropped at its discovery limit as a checkpoint event", async () => {
    mocks.crawlSiteStream.mockImplementation(async ({ onCandidateUrl }: {
      onCandidateUrl: (decision: { url: string; decision: "rejected"; reason: string; canonicalUrl: string | null }) => Promise<void>;
    }) => {
      await onCandidateUrl({ url: "https://example.com/dup", decision: "rejected", reason: "duplicate", canonicalUrl: "https://example.com/dup" });
      await onCandidateUrl({ url: "https://example.com/late", decision: "rejected", reason: "page_limit_reached", canonicalUrl: "https://example.com/late" });
      return { pages: 1, frontierExhausted: false };
    });
    const onCheckpointEvent = vi.fn().mockResolvedValue(undefined);

    await new RadiosoCrawlerProvider().crawlStream({ url: "https://example.com", limit: 3, onCheckpointEvent }, async () => {});

    expect(onCheckpointEvent.mock.calls).toEqual([
      [{ type: "dropped", url: "https://example.com/late", canonicalUrl: "https://example.com/late" }],
    ]);
  });

  it("records a sitemap the crawler could not read as a checkpoint event", async () => {
    mocks.crawlSiteStream.mockImplementation(async ({ onSitemapUnread }: { onSitemapUnread: () => Promise<void> }) => {
      await onSitemapUnread();
      return { pages: 1, frontierExhausted: false };
    });
    const onCheckpointEvent = vi.fn().mockResolvedValue(undefined);

    await new RadiosoCrawlerProvider().crawlStream({ url: "https://example.com", limit: 3, onCheckpointEvent }, async () => {});

    expect(onCheckpointEvent.mock.calls).toEqual([[{ type: "sitemap_unread" }]]);
  });

  it("asks a site about pages through the crawler's guarded fetch, a few at a time", async () => {
    process.env.WEBSITE_CRAWLER_USER_AGENT = "RadiosoBot/1.0";
    mocks.probePages.mockResolvedValue([
      { kind: "answered", status: 404, url: "https://example.com/gone" },
      { kind: "unreachable" },
    ]);
    const signal = new AbortController().signal;

    const answers = await createRadiosoWebsitePageProbe().probePages(["https://example.com/gone", "https://example.com/down"], { signal });

    expect(answers).toEqual([
      { kind: "answered", status: 404, url: "https://example.com/gone" },
      { kind: "unreachable" },
    ]);
    const [urls, options] = mocks.probePages.mock.calls[0] as [string[], {
      validateNavigationUrl: (url: string) => Promise<void>;
      fetchImpl: typeof fetch;
      userAgent: string;
      concurrency: number;
      signal: AbortSignal;
    }];
    expect(urls).toEqual(["https://example.com/gone", "https://example.com/down"]);
    expect(options).toMatchObject({ fetchImpl: fetchPublicUrl, userAgent: "RadiosoBot/1.0", signal });
    expect(options.concurrency).toBeGreaterThan(1);
    expect(options.concurrency).toBeLessThanOrEqual(8);
    await expect(options.validateNavigationUrl("http://127.0.0.1/admin")).rejects.toThrow();
  });

  it("does not turn caller cancellation into a yielded slice", async () => {
    const controller = new AbortController();
    mocks.crawlSiteStream.mockImplementation(async ({ signal }: { signal?: AbortSignal }) => {
      signal?.throwIfAborted();
      await new Promise<void>((resolve) => {
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return { pages: 0 };
    });

    const provider = new RadiosoCrawlerProvider();
    const resultPromise = provider.crawlStream({
      url: "https://example.com",
      limit: 100,
      maxDurationMs: 240_000,
      signal: controller.signal,
    }, async () => {});
    controller.abort(new Error("job cancelled"));

    await expect(resultPromise).rejects.toThrow("job cancelled");
  });

  it("queues a seeded checkpoint's pages ahead of the base URL, which a seeded first slice still reads", async () => {
    mocks.crawlSite.mockResolvedValue([]);

    await new RadiosoCrawlerProvider().crawl({
      url: "https://stillwater.example",
      limit: 10,
      checkpoint: {
        discoveredUrls: [],
        queuedUrls: ["https://stillwater.example/pricing", "https://stillwater.example/about"],
        processingUrls: [],
        processedCanonicalUrls: [],
        accepted: 0,
        skipped: 0,
        failed: 0,
        lastProcessedAt: null,
      },
    });

    expect(mocks.crawlSite).toHaveBeenCalledWith(expect.objectContaining({
      seedPendingUrls: ["https://stillwater.example/pricing", "https://stillwater.example/about"],
      includeBaseUrl: true,
    }));
  });
});

describe("site URL discovery", () => {
  const discovery: SiteUrlDiscoveryPort = createRadiosoSiteUrlDiscovery({ enabled: () => true });

  beforeEach(() => {
    mocks.discoverSiteUrls.mockReset();
    delete process.env.WEBSITE_CRAWLER_USER_AGENT;
  });

  it("asks the crawler for a normalised public site's pages through the public-network guard", async () => {
    mocks.discoverSiteUrls.mockResolvedValue([{ url: "https://93.184.216.34/pricing", depth: 1 }]);
    process.env.WEBSITE_CRAWLER_USER_AGENT = "RadiosoTest/1.0";

    const found: DiscoveredSiteUrl[] = await discovery.discoverSiteUrls("https://93.184.216.34/", 150);

    expect(found).toEqual([{ url: "https://93.184.216.34/pricing", depth: 1 }]);
    const params = mocks.discoverSiteUrls.mock.calls[0][0];
    expect(params).toMatchObject({ baseUrl: "https://93.184.216.34", max: 150, userAgent: "RadiosoTest/1.0", fetchImpl: fetchPublicUrl });
    await expect(params.validateNavigationUrl("http://127.0.0.1/")).rejects.toThrow("publicly routable host");
  });

  it("refuses a site that is not on the public network before fetching anything", async () => {
    await expect(discovery.discoverSiteUrls("http://127.0.0.1/", 10)).rejects.toThrow("publicly routable host");
    expect(mocks.discoverSiteUrls).not.toHaveBeenCalled();
  });

  it("fetches nothing while crawling is switched off", async () => {
    const off = createRadiosoSiteUrlDiscovery({ enabled: () => false });

    await expect(off.discoverSiteUrls("https://93.184.216.34", 10)).rejects.toThrow("Website crawling is disabled");
    expect(mocks.discoverSiteUrls).not.toHaveBeenCalled();
  });

  it("never asks for more than the crawler's page ceiling", async () => {
    mocks.discoverSiteUrls.mockResolvedValue([]);

    await discovery.discoverSiteUrls("https://93.184.216.34", 50_000);

    expect(mocks.discoverSiteUrls.mock.calls[0][0].max).toBeLessThanOrEqual(1000);
  });
});

describe("crawl scope", () => {
  it("is the crawler's own rule", async () => {
    mocks.isUrlInScope.mockReturnValueOnce(true).mockReturnValueOnce(false);
    const scope = createRadiosoCrawlScope();

    await expect(scope.isInScope("https://a.example/x", "https://www.a.example")).resolves.toBe(true);
    await expect(scope.isInScope("https://b.example/x", "https://www.a.example")).resolves.toBe(false);
    expect(mocks.isUrlInScope).toHaveBeenCalledWith("https://a.example/x", "https://www.a.example");
  });
});
