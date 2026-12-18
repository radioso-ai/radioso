import { describe, expect, it, vi } from "vitest";

import { crawlAllowanceFromCapacity } from "../../../src/app/composition/websiteCrawlAllowance.js";
import { NoopDocumentCapacityReadPort } from "../../../src/shared/domain/usageLimitPolicy.js";

const usage = (storedDocuments: { used: number; limit: number | null }) => ({
  storedDocuments,
  storedIndexedBytes: { used: 0, limit: null },
  monthlyIndexedBytes: { used: 0, limit: null },
});

describe("website crawl allowance composition", () => {
  it("reads the account's stored documents and limit, and the documents the crawled source holds", async () => {
    const getDocumentCapacityUsage = vi.fn().mockResolvedValue(usage({ used: 42, limit: 300 }));
    const countDocumentsBySource = vi.fn().mockResolvedValue(30);
    const allowance = crawlAllowanceFromCapacity({ capacity: { getDocumentCapacityUsage }, sources: { countDocumentsBySource } });

    await expect(allowance.documentAllowance({ accountId: "account-1", workspaceId: "workspace-1", sourceId: "source-1" }))
      .resolves.toEqual({ limit: 300, used: 42, sourceDocuments: 30 });
    expect(getDocumentCapacityUsage).toHaveBeenCalledWith({ accountId: "account-1", workspaceId: "workspace-1" });
    expect(countDocumentsBySource).toHaveBeenCalledWith("source-1", "workspace-1");
  });

  it("counts no source documents for a site with no source yet", async () => {
    const countDocumentsBySource = vi.fn();
    const allowance = crawlAllowanceFromCapacity({
      capacity: { getDocumentCapacityUsage: async () => usage({ used: 5, limit: 300 }) },
      sources: { countDocumentsBySource },
    });

    await expect(allowance.documentAllowance({ workspaceId: "workspace-1", sourceId: null }))
      .resolves.toEqual({ limit: 300, used: 5, sourceDocuments: 0 });
    expect(countDocumentsBySource).not.toHaveBeenCalled();
  });

  it("sets no cap when the plan has no document limit, and does not count the source", async () => {
    const countDocumentsBySource = vi.fn();
    const allowance = crawlAllowanceFromCapacity({
      capacity: new NoopDocumentCapacityReadPort(),
      sources: { countDocumentsBySource },
    });

    await expect(allowance.documentAllowance({ workspaceId: "workspace-1", sourceId: "source-1" })).resolves.toBeNull();
    expect(countDocumentsBySource).not.toHaveBeenCalled();
  });
});
