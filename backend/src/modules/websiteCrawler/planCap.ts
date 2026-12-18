/** What a plan allows an account to store and what the account stores, as a crawl of one source reads it. */
export interface DocumentAllowance {
  /** Null when the plan sets no limit. */
  limit: number | null;
  /** Documents the whole account stores. */
  used: number;
  /** Of `used`, the documents the crawled source stores; 0 for a source that does not exist yet. */
  sourceDocuments: number;
}

/** The plan's document allowance. Null means the deployment has no plans. */
export interface CrawlDocumentAllowancePort {
  documentAllowance(input: {
    accountId?: string | null;
    workspaceId: string;
    /** The source the crawl feeds, or null for a site with no source yet. */
    sourceId: string | null;
  }): Promise<DocumentAllowance | null>;
}

export type CrawlCap =
  | { kind: "uncapped"; limit: number }
  | { kind: "capped"; limit: number; remaining: number }
  | { kind: "exhausted"; remaining: number; limit: number; used: number };

/**
 * The page limit a crawl may start with: what it asked for, or what the source can hold, whichever
 * is smaller. A source holds the pages it already stores, which a crawl replaces, plus every
 * document the plan has left, less the `reserve` a start holds back for documents other than the
 * crawl's. `exhausted` when that is no page at all.
 */
export const capCrawlToAllowance = (input: { requested: number; allowance: DocumentAllowance | null; reserve?: number }): CrawlCap => {
  const { requested, allowance } = input;
  if (!allowance || allowance.limit === null) return { kind: "uncapped", limit: requested };
  const remaining = Math.max(allowance.limit - allowance.used, 0);
  const room = remaining + allowance.sourceDocuments - Math.max(input.reserve ?? 0, 0);
  if (room < 1) return { kind: "exhausted", remaining, limit: allowance.limit, used: allowance.used };
  if (room >= requested) return { kind: "uncapped", limit: requested };
  return { kind: "capped", limit: room, remaining };
};
