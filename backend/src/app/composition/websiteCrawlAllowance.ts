import type { CrawlDocumentAllowancePort } from "../../modules/websiteCrawler/planCap.js";
import type { DocumentSourceRepositoryPort } from "../../modules/documents/contracts/documentSources.js";
import type { DocumentCapacityReadPort } from "../../shared/domain/usageLimitPolicy.js";

/**
 * The plan's document allowance a crawl is capped at: the account's stored documents and limit, as
 * the capacity reader the deployment registered reports them, and how many of those the crawled
 * source holds. A deployment without plans reports no limit, so no crawl is capped.
 */
export const crawlAllowanceFromCapacity = (deps: {
  capacity: Pick<DocumentCapacityReadPort, "getDocumentCapacityUsage">;
  sources: Pick<DocumentSourceRepositoryPort, "countDocumentsBySource">;
}): CrawlDocumentAllowancePort => ({
  documentAllowance: async ({ accountId, workspaceId, sourceId }) => {
    const { storedDocuments } = await deps.capacity.getDocumentCapacityUsage({ accountId, workspaceId });
    if (storedDocuments.limit === null) return null;
    return {
      limit: storedDocuments.limit,
      used: storedDocuments.used,
      sourceDocuments: sourceId ? await deps.sources.countDocumentsBySource(sourceId, workspaceId) : 0,
    };
  },
});
