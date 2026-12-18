import type { DocumentSourceRepositoryPort } from "../../modules/documents/contracts/documentSources.js";
import { normalizeWebsiteSourceUrl } from "../../modules/documents/domain/websiteSourceUrl.js";
import type { WebsiteCrawlerDocumentIngestionPort } from "../../modules/websiteCrawler/public.js";

/**
 * Adapts the ingestion service into the crawler's port.
 *
 * The port is a structural interface, so a service instance satisfies it directly — and that is the
 * trap: the instance's methods resolve their collaborators through `this`, so a consumer that holds
 * one of them as a value loses the receiver and fails at runtime, with nothing in the type system or
 * in a `vi.fn()`-shaped test double to say so. Composition hands over closures instead, so the
 * crawler cannot lose a receiver it never held.
 *
 * `findWebsiteSource` is answered from the source repository: a read that registers nothing, so a
 * crawl the plan refuses leaves no source behind.
 */
export const createWebsiteCrawlerIngestionPort = (
  documentIngestionService: Omit<Required<WebsiteCrawlerDocumentIngestionPort>, "findWebsiteSource">,
  sources: Pick<DocumentSourceRepositoryPort, "findByExternalId">,
): WebsiteCrawlerDocumentIngestionPort => ({
  findWebsiteSource: ({ workspaceId, url }) =>
    sources.findByExternalId({ workspaceId, kind: "website", externalId: normalizeWebsiteSourceUrl(url) }),
  ingest: (input) => documentIngestionService.ingest(input),
  resolveSource: (input) => documentIngestionService.resolveSource(input),
  updateSourceSyncState: (input) => documentIngestionService.updateSourceSyncState(input),
  reapMissingPages: (input) => documentIngestionService.reapMissingPages(input),
});
