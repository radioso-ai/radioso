/** Documents the plan keeps free for uploads and notes while a crawl fills the rest. */
export const RESERVED_DOCUMENTS = 10;

/** What a workspace's plan has stored, and what it allows. A null limit means the plan sets none. */
export interface DocumentAllowance {
  limit: number | null;
  used: number;
}

/** The plan's document allowance, as a website crawl reads it. Null means the deployment has no plans. */
export interface CrawlDocumentAllowancePort {
  documentAllowance(input: { accountId?: string | null; workspaceId: string }): Promise<DocumentAllowance | null>;
}

export type CrawlCap =
  | { kind: "uncapped"; limit: number }
  | { kind: "capped"; limit: number; remaining: number }
  | { kind: "exhausted"; remaining: number };

/**
 * The page limit a crawl may start with: what it asked for, or what the plan has left after the
 * documents kept for uploads, whichever is smaller. `exhausted` when nothing is left to crawl.
 */
export const capCrawlToAllowance = (input: { requested: number; allowance: DocumentAllowance | null }): CrawlCap => {
  const { requested, allowance } = input;
  if (!allowance || allowance.limit === null) return { kind: "uncapped", limit: requested };
  const remaining = Math.max(allowance.limit - allowance.used, 0);
  const crawlable = remaining - RESERVED_DOCUMENTS;
  if (crawlable < 1) return { kind: "exhausted", remaining };
  if (crawlable >= requested) return { kind: "uncapped", limit: requested };
  return { kind: "capped", limit: crawlable, remaining };
};
