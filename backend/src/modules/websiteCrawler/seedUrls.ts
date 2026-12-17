import { normalizePageUrl } from "./pageUrls.js";

/** The pages a crawl may be seeded with: enough for the few a caller ranked first, not a second frontier. */
export const MAX_SEED_URLS = 50;

/**
 * The seeds that are pages of the crawled site, as the crawl will queue them: normalised, each once,
 * in the order given, the first {@link MAX_SEED_URLS} only. A seed on another host or port, with
 * another scheme than http(s), with credentials, or that is not an address is dropped rather than
 * failing the crawl: the caller's list may come from a ranking, and the crawl still reads the site.
 * The crawl applies its own network, scope and policy checks to every seed it queues.
 */
export const normalizeSeedUrls = (
  seeds: readonly string[],
  baseUrl: string,
): { urls: string[]; dropped: number } => {
  const siteHost = new URL(baseUrl).host;
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const seed of seeds) {
    if (urls.length >= MAX_SEED_URLS) break;
    let page: string;
    try {
      const parsed = new URL(seed);
      if (parsed.host !== siteHost) continue;
      page = normalizePageUrl(parsed.toString());
    } catch {
      continue;
    }
    if (seen.has(page)) continue;
    seen.add(page);
    urls.push(page);
  }
  return { urls, dropped: seeds.length - urls.length };
};
