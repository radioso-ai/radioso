import { normalizePageUrl } from "./pageUrls.js";

/** The pages a crawl may be seeded with: enough for the few a caller ranked first, not a second frontier. */
export const MAX_SEED_URLS = 50;

/** Whether a page belongs to the crawl of a base URL. The crawl's own rule decides it. */
export interface CrawlScopePort {
  isInScope(candidateUrl: string, baseUrl: string): Promise<boolean>;
}

/**
 * The seeds that are pages of the crawled site, as the crawl will queue them: normalised, each once,
 * in the order given, the first {@link MAX_SEED_URLS} only. `isInScope` is the rule the crawl applies
 * to every URL it queues (host with or without `www.`, and the base URL's path), so a seed is kept
 * exactly when the crawl would keep it. A seed outside it, with another scheme than http(s), with
 * credentials, or that is not an address is dropped rather than failing the crawl: the caller's
 * list may come from a ranking, and the crawl still reads the site.
 */
export const normalizeSeedUrls = async (
  seeds: readonly string[],
  baseUrl: string,
  isInScope: CrawlScopePort["isInScope"],
): Promise<{ urls: string[]; dropped: number }> => {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const seed of seeds) {
    if (urls.length >= MAX_SEED_URLS) break;
    let page: string;
    try {
      page = normalizePageUrl(new URL(seed).toString());
    } catch {
      continue;
    }
    if (seen.has(page) || !await isInScope(page, baseUrl)) continue;
    seen.add(page);
    urls.push(page);
  }
  return { urls, dropped: seeds.length - urls.length };
};
