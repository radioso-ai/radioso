import { describe, expect, it, vi } from "vitest";

import { WorkspaceSummaryService } from "../../src/modules/workspace/services/workspaceSummaryService.js";
import { fixedSetupOutcomes } from "../support/setupSignals.js";
import { InMemoryWorkspaceSetupStateRepository } from "../support/inMemoryWorkspaceSetupState.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

const build = (state: { readyDocuments: boolean; conversations: number; firstConversation?: boolean; published?: boolean }) => {
  const summarizeWorkspace = vi.fn(async () => ({
    documentCount: state.readyDocuments ? 1 : 0,
    readyDocumentCount: state.readyDocuments ? 1 : 0,
    pendingDocumentCount: 0,
    failedDocumentCount: 0,
    sampleDocumentCount: 0,
    sampleDocumentSlugs: [],
  }));
  const countByWorkspaceId = vi.fn(async () => state.conversations);
  const hasReadyDocuments = vi.fn(async () => state.readyDocuments);
  const repository = new InMemoryWorkspaceSetupStateRepository();
  const service = new WorkspaceSummaryService(
    { summarizeWorkspace, hasReadyDocuments } as never,
    { countByWorkspaceId } as never,
    repository,
    {
      websiteCrawlerEnabled: true,
      chatReadiness: { isChatConfigured: async () => true },
      setupOutcomes: fixedSetupOutcomes({ readyDocuments: state.readyDocuments, firstConversation: state.firstConversation, published: state.published }),
    },
  );
  return { service, repository, summarizeWorkspace, countByWorkspaceId };
};

describe("first conversation in the summary", () => {
  it("does not count conversations the first-conversation rule leaves out, however many there are", async () => {
    // Ray probes and Test Chat leave conversation rows; the outcome, not the row count, decides.
    const { service } = build({ readyDocuments: true, conversations: 4, firstConversation: false });
    const summary = await service.getSummary(WORKSPACE_ID);
    expect(summary.conversationCount).toBe(4);
    expect(summary.hasCompletedChat).toBe(false);
    expect(summary.setup.shouldShowFirstRun).toBe(true);
    expect(summary.setup.onboarding).toMatchObject({ state: "eligible", briefId: null });
  });

  it("counts a visitor conversation on the link or the embed and stops showing first run", async () => {
    const { service } = build({ readyDocuments: true, conversations: 1, firstConversation: true, published: true });
    const summary = await service.getSummary(WORKSPACE_ID);
    expect(summary.hasCompletedChat).toBe(true);
    expect(summary.setup.shouldShowFirstRun).toBe(false);
    expect(summary.setup.onboarding.state).toBe("ineligible");
  });

  it("computes the deprecated hand-off fields from the hand-off outcome and lists the five outcomes", async () => {
    const { service } = build({ readyDocuments: false, conversations: 0 });
    const { setup } = await service.getSummary(WORKSPACE_ID);
    expect(setup.outcomes.map((outcome) => outcome.id)).toEqual(["job_description_signed", "material_read", "hand_off_tested", "live", "first_conversation"]);
    expect(setup.hasNotifyDestination).toBe(false);
    expect(setup.hasNotifyDeliveryConfirmed).toBe(false);
  });
});

describe("skips recorded against the six old steps", () => {
  it("are reported as the outcomes that replace them, so an existing workspace does not flip to setup", async () => {
    const { service, repository } = build({ readyDocuments: true, conversations: 1, firstConversation: true, published: true });
    await repository.update(WORKSPACE_ID, { skippedSteps: ["notify_destination", "credential"] });
    const { setup } = await service.getSummary(WORKSPACE_ID);
    expect(setup.skippedOutcomes).toEqual(["hand_off_tested"]);
    expect(setup.skippedSteps).toEqual(["notify_destination", "credential"]);
  });
});

describe("workspace setup signals", () => {
  it.each([
    { name: "a workspace nothing has happened in", state: { readyDocuments: false, conversations: 0 } },
    { name: "a workspace with documents and no conversation", state: { readyDocuments: true, conversations: 0 } },
    { name: "a workspace with documents and conversations", state: { readyDocuments: true, conversations: 12 } },
  ])("reports what the summary reports for $name", async ({ state }) => {
    const { service } = build(state);
    const summary = await service.getSummary(WORKSPACE_ID);
    const signals = await service.getSetupSignals(WORKSPACE_ID);

    expect(signals).toEqual({
      hasReadyDocuments: summary.hasReadyDocuments,
      hasCompletedChat: summary.hasCompletedChat,
      hasProductionConversation: summary.hasCompletedChat,
      setup: summary.setup,
    });
  });

  it("answers without counting or aggregating the workspace's documents and conversations", async () => {
    // Ray reads this on every turn. The summary endpoint counts everything; this must not, because
    // a workspace with a long history would pay a scan for a boolean on each question.
    const { service, summarizeWorkspace, countByWorkspaceId } = build({ readyDocuments: true, conversations: 50_000 });
    await service.getSetupSignals(WORKSPACE_ID);
    expect(summarizeWorkspace).not.toHaveBeenCalled();
    expect(countByWorkspaceId).not.toHaveBeenCalled();
  });
});
