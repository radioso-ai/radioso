import { RobotsTxtFile } from "crawlee";
import type { ValidateNavigationUrl } from "./crawler.js";
import {
  fetchPageWithCrawlee,
  fetchText,
  normalizeSameOriginFetchUrl,
  parseSitemapUrls,
  toOriginScopeUrl,
  unique,
} from "./pageFetchTransport.js";
import { canonicalizeUrlIdentity, classifyCrawlCandidateUrl } from "./url.js";

/** A page a site offers, and how many path segments deep it sits. */
export type DiscoveredSiteUrl = { url: string; depth: number };

type DiscoverSiteUrlsParams = {
  baseUrl: string;
  /** The most URLs returned. Clamped to {@link MAX_DISCOVERED_URLS}. */
  max: number;
  userAgent?: string;
  validateNavigationUrl?: ValidateNavigationUrl;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  /** Overrides for the defaults below; tests use them to keep a run short. */
  limits?: { timeBudgetMs?: number; maxRawUrls?: number };
};

const MAX_DISCOVERED_URLS = 1_000;
/** A sitemap index points at child sitemaps; this many are read, one level down. */
const MAX_CHILD_SITEMAPS = 10;
/** Raw candidates held before they are ranked by depth, so one huge sitemap cannot grow memory without bound. */
const MAX_RAW_URLS = 20_000;
/** Sitemaps read from the ones robots.txt lists; the rest are not asked for. */
const MAX_LISTED_SITEMAPS = 10;
/** All reads together: robots.txt, every sitemap and the homepage. What is read by then is what is returned. */
const DISCOVERY_TIME_BUDGET_MS = 20_000;

const depthOf = (url: string): number => new URL(url).pathname.split("/").filter(Boolean).length;

/**
 * The pages a site offers a reader, before any crawl: the sitemaps its robots.txt lists, its
 * `/sitemap.xml`, and the links on its homepage, through the same navigation guard and fetch a crawl
 * uses. Same-site pages only, each once, shallowest first; within a depth the sitemap's order holds
 * and homepage links follow it. A part the site does not answer is skipped, so a site with no
 * sitemap still yields its homepage links, and one that answers nothing yields none.
 */
export const discoverSiteUrls = async (params: DiscoverSiteUrlsParams): Promise<DiscoveredSiteUrl[]> => {
  const { baseUrl, userAgent, validateNavigationUrl } = params;
  const budget = AbortSignal.timeout(params.limits?.timeBudgetMs ?? DISCOVERY_TIME_BUDGET_MS);
  const signal = params.signal ? AbortSignal.any([params.signal, budget]) : budget;
  const maxRawUrls = params.limits?.maxRawUrls ?? MAX_RAW_URLS;
  const fetchImpl = params.fetchImpl ?? fetch;
  const max = Math.max(0, Math.min(Math.floor(params.max), MAX_DISCOVERED_URLS));
  if (max === 0) return [];

  const origin = toOriginScopeUrl(baseUrl);
  const read = (url: string) => fetchText(url, { signal, userAgent, validateNavigationUrl, fetchImpl });

  const listedSitemaps = async (): Promise<string[]> => {
    try {
      const robotsUrl = new URL("/robots.txt", origin).toString();
      const robots = await read(robotsUrl);
      if (!robots.ok) return [];
      return RobotsTxtFile.from(robotsUrl, robots.body).getSitemaps();
    } catch {
      return [];
    }
  };

  const sitemapPages = async (sitemapUrl: string, followIndex: boolean): Promise<string[]> => {
    try {
      const sitemap = await read(sitemapUrl);
      if (!sitemap.ok) return [];
      const locations = parseSitemapUrls(sitemap.body, sitemap.contentType);
      if (!/<sitemapindex\b/i.test(sitemap.body)) return locations;
      if (!followIndex) return [];
      const children = unique(
        locations
          .map((location) => normalizeSameOriginFetchUrl(location, origin))
          .filter((location): location is string => location !== null),
      ).slice(0, MAX_CHILD_SITEMAPS);
      const pages: string[] = [];
      for (const child of children) {
        pages.push(...await sitemapPages(child, false));
      }
      return pages;
    } catch {
      return [];
    }
  };

  const homepageLinks = async (): Promise<string[]> => {
    try {
      const page = await fetchPageWithCrawlee(baseUrl, {
        scopeBaseUrl: baseUrl,
        userAgent,
        validateNavigationUrl,
        fetchImpl,
        signal,
      });
      return page.links;
    } catch {
      return [];
    }
  };

  const sitemapUrls = unique([
    ...(await listedSitemaps()).slice(0, MAX_LISTED_SITEMAPS).map((url) => normalizeSameOriginFetchUrl(url, origin)),
    normalizeSameOriginFetchUrl(new URL("/sitemap.xml", origin).toString(), origin),
  ].filter((url): url is string => url !== null));

  const raw: string[] = [];
  const collect = (urls: string[]): void => {
    for (const url of urls) {
      if (raw.length >= maxRawUrls) return;
      raw.push(url);
    }
  };
  for (const sitemapUrl of sitemapUrls) {
    if (signal.aborted || raw.length >= maxRawUrls) break;
    collect(await sitemapPages(sitemapUrl, true));
  }
  if (!signal.aborted && raw.length < maxRawUrls) collect(await homepageLinks());

  const rootIdentity = canonicalizeUrlIdentity(baseUrl)?.canonicalUrl ?? null;
  const seen = new Set<string>();
  const candidates: DiscoveredSiteUrl[] = [];
  for (const candidate of raw) {
    const classified = classifyCrawlCandidateUrl(candidate, baseUrl);
    if (classified.reason !== "accepted" || seen.has(classified.canonicalUrl) || classified.canonicalUrl === rootIdentity) continue;
    seen.add(classified.canonicalUrl);
    candidates.push({ url: classified.canonicalUrl, depth: depthOf(classified.canonicalUrl) });
  }
  // Array.prototype.sort is stable: equal depths keep sitemap order, then homepage order.
  return candidates.sort((a, b) => a.depth - b.depth).slice(0, max);
};
