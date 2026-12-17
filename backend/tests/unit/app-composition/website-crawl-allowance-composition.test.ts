import { describe, expect, it, vi } from "vitest";

import { crawlAllowanceFromUsageLimits } from "../../../src/app/composition/websiteCrawlAllowance.js";
import { NoopUsageLimitPolicy } from "../../../src/shared/domain/usageLimitPolicy.js";

describe("website crawl allowance composition", () => {
  it("reads the plan's document allowance from the usage limit policy", async () => {
    const getDocumentAllowance = vi.fn().mockResolvedValue({ limit: 300, used: 42 });
    const allowance = crawlAllowanceFromUsageLimits({ getDocumentAllowance });

    await expect(allowance.documentAllowance({ accountId: "account-1", workspaceId: "workspace-1" }))
      .resolves.toEqual({ limit: 300, used: 42 });
    expect(getDocumentAllowance).toHaveBeenCalledWith({ accountId: "account-1", workspaceId: "workspace-1" });
  });

  it("sets no cap for a policy without plans, or one that has no allowance for the workspace", async () => {
    await expect(crawlAllowanceFromUsageLimits({}).documentAllowance({ workspaceId: "workspace-1" })).resolves.toBeNull();
    await expect(crawlAllowanceFromUsageLimits({ getDocumentAllowance: async () => null })
      .documentAllowance({ workspaceId: "workspace-1" })).resolves.toBeNull();
  });

  it("sets no cap in the OSS default policy", async () => {
    await expect(crawlAllowanceFromUsageLimits(new NoopUsageLimitPolicy()).documentAllowance({ workspaceId: "workspace-1" }))
      .resolves.toBeNull();
  });
});
