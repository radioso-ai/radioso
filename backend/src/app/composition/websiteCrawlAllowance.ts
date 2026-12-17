import type { CrawlDocumentAllowancePort } from "../../modules/websiteCrawler/planCap.js";
import type { UsageLimitPolicy } from "../../shared/domain/usageLimitPolicy.js";

/**
 * The plan's document allowance a crawl is capped at, read through the usage limit policy that
 * already knows a workspace's plan. A policy without plans (self-hosted, the OSS default) answers
 * none, so no crawl is capped.
 */
export const crawlAllowanceFromUsageLimits = (
  usageLimits: Pick<UsageLimitPolicy, "getDocumentAllowance">,
): CrawlDocumentAllowancePort => ({
  documentAllowance: async (input) => (await usageLimits.getDocumentAllowance?.(input)) ?? null,
});
