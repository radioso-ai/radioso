import { stringifyUnknown } from "../../shared/text/stringifyUnknown.js";

/**
 * Reading a site's homepage and key pages: the fetch the website analysis runs before its model
 * call, and that onboarding's first read uses on its own. Fetching only; no model, no storage.
 */

/** The homepage and up to nine key pages. */
const MAX_ANALYSIS_PAGES = 10;

export interface CrawlerPort {
  fetchPageWithScreenshot(
    url: string,
    options?: {
      signal?: AbortSignal;
      validateNavigationUrl?: (url: string) => Promise<void> | void;
    },
  ): Promise<{
    url: string;
    title: string | null;
    text: string;
    links: string[];
    screenshot: Uint8Array | null;
    faviconUrl: string | null;
  }>;
  crawlSite(
    params: {
      baseUrl: string;
      pageLimit: number;
      seedPendingUrls?: string[];
      includeBaseUrl?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<Array<{
    url: string;
    title: string | null;
    text: string;
    status: string;
    links?: string[];
    httpStatus?: number | null;
    error?: string | null;
  }>>;
  isBrowserTransportAvailable(): Promise<boolean>;
}

export type AgentWizardErrorCode =
  | "site_unreachable"
  | "authentication_required"
  | "analysis_timeout"
  | "content_too_sparse"
  | "analysis_not_found"
  | "llm_unavailable"
  | "rate_limited"
  | "cancelled"
  | "invalid_url";

export class AgentWizardError extends Error {
  constructor(
    readonly code: AgentWizardErrorCode,
    message: string,
    readonly statusCode = 422,
  ) {
    super(message);
    this.name = "AgentWizardError";
  }
}

export interface AgentWizardProgressEvent {
  type: "progress";
  step: "crawling" | "analyzing" | "generating" | "complete";
  page?: number;
  total?: number;
  url?: string;
  title?: string | null;
}

const selectKeyPageUrls = (links: string[], baseUrl: string, limit: number): string[] => {
  const baseOrigin = new URL(baseUrl).origin;
  const candidates = links
    .filter((link) => {
      try {
        return new URL(link).origin === baseOrigin;
      } catch {
        return false;
      }
    })
    .map((link, index) => {
      const parsed = new URL(link);
      return {
        url: parsed.toString(),
        depth: parsed.pathname.split("/").filter(Boolean).length,
        length: parsed.pathname.length,
        index,
      };
    })
    .sort((a, b) => a.depth - b.depth || a.length - b.length || a.index - b.index);

  const seen = new Set<string>();
  const selected: string[] = [];
  for (const candidate of candidates) {
    if (selected.length >= limit) break;
    const normalized = candidate.url.replace(/\/$/, "");
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    selected.push(candidate.url);
  }
  return selected;
};

const isAbortError = (error: unknown) =>
  error instanceof Error && (error.name === "AbortError" || error.message.toLowerCase().includes("aborted"));

const classifyFetchError = (error: unknown): AgentWizardError => {
  if (error instanceof AgentWizardError) {
    return error;
  }

  const statusCode = typeof (error as { statusCode?: unknown })?.statusCode === "number"
    ? (error as { statusCode: number }).statusCode
    : typeof (error as { status?: unknown })?.status === "number"
      ? (error as { status: number }).status
      : undefined;
  const code = typeof (error as { code?: unknown })?.code === "string"
    ? (error as { code: string }).code
    : "";
  const message = error instanceof Error ? error.message : stringifyUnknown(error);
  const normalized = `${code} ${message}`.toLowerCase();

  if (statusCode === 401 || statusCode === 403 || normalized.includes("401") || normalized.includes("403")) {
    return new AgentWizardError(
      "authentication_required",
      "The website requires authentication before we can analyze it.",
    );
  }

  if (isAbortError(error) || normalized.includes("timeout") || normalized.includes("timed out")) {
    return new AgentWizardError(
      "analysis_timeout",
      "Website analysis timed out. Try again, or reduce the amount of content to analyze.",
      504,
    );
  }

  if (
    normalized.includes("enotfound") ||
    normalized.includes("econnrefused") ||
    normalized.includes("econnreset") ||
    normalized.includes("network") ||
    normalized.includes("could not fetch")
  ) {
    return new AgentWizardError(
      "site_unreachable",
      "We could not reach that website. Check the URL and make sure it is publicly accessible.",
    );
  }

  return new AgentWizardError(
    "site_unreachable",
    "We could not reach that website. Check the URL and make sure it is publicly accessible.",
  );
};

/** The homepage over plain HTTP: one page, and a typed wizard error when it does not load. */
const fetchHomepageViaHttp = async (
  crawler: CrawlerPort,
  url: string,
  signal: AbortSignal,
  upstreamError: unknown,
): Promise<FetchedHomepage> => {
  const httpPages = await crawler.crawlSite({
    baseUrl: url,
    pageLimit: 1,
    includeBaseUrl: true,
    signal,
  });
  const first = httpPages[0];
  if (!first || first.status !== "success") {
    // Pass full failure metadata (httpStatus + error message) to the
    // classifier so a 401/403/429 from the HTTP path surfaces as
    // authentication_required instead of generic site_unreachable.
    const failureSignal = first
      ? { httpStatus: first.httpStatus ?? undefined, status: first.httpStatus, message: first.error ?? `HTTP fetch ${first.status}` }
      : upstreamError ?? new Error("HTTP fetch failed");
    throw classifyFetchError(failureSignal);
  }
  return {
    url: first.url,
    title: first.title,
    text: first.text,
    links: (first as { links?: string[] }).links ?? [],
    screenshot: null,
    faviconUrl: null,
  };
};

/** An http(s) URL whose host the public-website policy accepts, else an `invalid_url` wizard error. */
export const assertSafeWebsiteUrl = async (policy: (url: string) => Promise<void>, value: string): Promise<void> => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new AgentWizardError("invalid_url", "URL must be valid", 400);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AgentWizardError("invalid_url", "URL must use http or https", 400);
  }
  try {
    await policy(parsed.toString());
  } catch (error) {
    const message = error instanceof Error ? error.message : "URL must resolve to a publicly routable host";
    throw new AgentWizardError("invalid_url", message, 400);
  }
};

/** A page as the key-page read saw it. */
export interface KeyPage {
  url: string;
  title: string | null;
  text: string;
  links?: string[];
}

type FetchedHomepage = Awaited<ReturnType<CrawlerPort["fetchPageWithScreenshot"]>>;
type CrawledPage = Awaited<ReturnType<CrawlerPort["crawlSite"]>>[number];

export interface KeyPagesRead {
  homepage: FetchedHomepage;
  /** The homepage first, then each key page that loaded with text. */
  pages: KeyPage[];
  /** Every key page the read asked for, loaded or not. */
  additionalPages: CrawledPage[];
  screenshotUnavailableReason: string | null;
}

export interface KeyPageReaderDependencies {
  crawler: CrawlerPort;
  assertPublicWebsiteUrl: (url: string) => Promise<void>;
}

const throwCancelledIfAborted = (signal: AbortSignal) => () => {
  if (signal.aborted) throw new AgentWizardError("cancelled", "Website analysis was cancelled.", 499);
};

/**
 * A site's homepage and up to nine key pages, the shallowest same-origin links it shows, fetched
 * under the public-website policy. Every URL the read follows, redirects included, is checked
 * before it is fetched. The pages carry their own text and are not stored anywhere.
 */
export const readKeyPages = async (
  dependencies: KeyPageReaderDependencies,
  input: {
    url: string;
    signal: AbortSignal;
    /** Throws the caller's own error once the signal fired; the default throws `cancelled`. */
    throwIfAborted?: () => void;
    onProgress?: (event: AgentWizardProgressEvent) => void;
  },
): Promise<KeyPagesRead> => {
  const { crawler } = dependencies;
  const assertSafeUrl = (value: string) => assertSafeWebsiteUrl(dependencies.assertPublicWebsiteUrl, value);
  const throwIfAborted = input.throwIfAborted ?? throwCancelledIfAborted(input.signal);
  await assertSafeUrl(input.url);

  let homepage: FetchedHomepage;
  let screenshotUnavailableReason: string | null = null;

  throwIfAborted();
  input.onProgress?.({ type: "progress", step: "crawling", page: 1, total: MAX_ANALYSIS_PAGES, url: input.url });

  const browserAvailable = await crawler.isBrowserTransportAvailable();
  if (browserAvailable) {
    try {
      homepage = await crawler.fetchPageWithScreenshot(input.url, {
        signal: input.signal,
        // Validate every navigation URL before the browser hits the wire,
        // so a redirect to localhost / RFC1918 / cloud metadata is aborted
        // before any request reaches the target.
        validateNavigationUrl: (hopUrl: string) => assertSafeUrl(hopUrl),
      });
    } catch (error) {
      throwIfAborted();
      // Don't fall back for terminal classifications (auth-required,
      // SSRF policy, abort). HTTP would either repeat the same failure
      // or be wrong (e.g. authentication_required → "site_unreachable").
      if (error instanceof AgentWizardError) {
        throw error;
      }
      const classified = classifyFetchError(error);
      if (classified.code === "authentication_required" || classified.code === "invalid_url") {
        throw classified;
      }
      // Browser was available but navigation failed at runtime (timeout,
      // network error, etc.). Fall back to HTTP so a single page-load
      // failure doesn't kill the whole wizard.
      screenshotUnavailableReason = "browser_navigation_failed";
      homepage = await fetchHomepageViaHttp(crawler, input.url, input.signal, error);
    }
  } else {
    screenshotUnavailableReason = "browser_unavailable";
    homepage = await fetchHomepageViaHttp(crawler, input.url, input.signal, null);
  }
  // Re-validate the loaded URL: page.goto follows redirects, and a public
  // input URL can redirect to localhost / RFC1918 / cloud metadata.
  // Re-running the public-host policy on the final URL closes that gap.
  if (homepage.url !== input.url) {
    await assertSafeUrl(homepage.url);
  }
  input.onProgress?.({ type: "progress", step: "crawling", page: 1, total: MAX_ANALYSIS_PAGES, url: homepage.url, title: homepage.title });

  // Use the loaded URL as the scope for link selection and follow-up
  // crawling. Common www-prefix redirects (e.g. example.com → www.example.com)
  // would otherwise drop every link on the loaded page because they don't
  // match the input origin, leaving the read to a single page.
  const baseForFollowUp = homepage.url;
  const keyPageUrls = selectKeyPageUrls(
    homepage.links,
    baseForFollowUp,
    MAX_ANALYSIS_PAGES - 1,
  );

  let additionalPages: CrawledPage[] = [];
  try {
    additionalPages = keyPageUrls.length > 0
      ? await crawler.crawlSite({
          baseUrl: baseForFollowUp,
          pageLimit: keyPageUrls.length,
          seedPendingUrls: keyPageUrls,
          includeBaseUrl: false,
          signal: input.signal,
        })
      : [];
  } catch {
    throwIfAborted();
    additionalPages = [];
  }
  additionalPages.forEach((page, index) => {
    if (page.status === "success") {
      input.onProgress?.({
        type: "progress",
        step: "crawling",
        page: index + 2,
        total: Math.min(MAX_ANALYSIS_PAGES, keyPageUrls.length + 1),
        url: page.url,
        title: page.title,
      });
    }
  });
  throwIfAborted();

  const pages: KeyPage[] = [
    { url: homepage.url, title: homepage.title, text: homepage.text, links: homepage.links },
    ...additionalPages
      .filter((p) => p.status === "success" && p.text)
      .map((p) => ({
        url: p.url,
        title: p.title,
        text: p.text,
        links: p.links,
      })),
  ];
  return { homepage, pages, additionalPages, screenshotUnavailableReason };
};
