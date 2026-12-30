import { describe, expect, it, vi } from "vitest";

import { buildCopilotSetupOutcomeLink } from "../../../src/modules/operatorCopilot/dashboardLinks.js";
import {
  WorkspaceSetupContext,
  deriveWorkspaceSetupGuidance,
} from "../../../src/modules/operatorCopilot/context/workspaceSetup.js";
import {
  collectCopilotContext,
  renderCopilotContextBlocks,
} from "../../../src/modules/operatorCopilot/context/contributor.js";
import { setupSignals, type SetupFixture } from "../../support/setupSignals.js";
import type { CopilotWorkspaceSetupStatePort } from "../../../src/modules/operatorCopilot/tools/workspaceSetupState.js";
import type { CopilotTurnMode } from "../../../src/modules/operatorCopilot/contracts/onboardingAuthoring.js";

type Summary = Awaited<ReturnType<CopilotWorkspaceSetupStatePort["getSetupSignals"]>>;

/** A workspace where nothing has happened yet: the state Ray's empty state must be constructive about. */
const freshSummary = (fixture: SetupFixture = {}): Summary => setupSignals(fixture);

/** Every completable outcome is done or skipped: the operator skipped the hand-off test. */
const completeSummary = (): Summary => setupSignals({
  signed: true, readyDocuments: true, firstConversation: true, published: true, handOffDestination: true,
  skippedOutcomes: ["hand_off_tested"],
});

describe("setup outcome links", () => {
  it("points each completable outcome at the dashboard surface that completes it", () => {
    expect(buildCopilotSetupOutcomeLink("acme", "material_read")).toBe("/w/acme/knowledge");
    // Where the agent's notify skill is set and tested.
    expect(buildCopilotSetupOutcomeLink("acme", "hand_off_tested")).toBe("/w/acme/agents?tab=behavior&anchor=assistant-skills");
    expect(buildCopilotSetupOutcomeLink("acme", "live")).toBe("/w/acme/agents?tab=channels&anchor=web-chat");
    // Test Chat can never complete this one, so it points at the web chat channel.
    expect(buildCopilotSetupOutcomeLink("acme", "first_conversation")).toBe("/w/acme/agents?tab=channels&anchor=web-chat");
  });

  it("has no link for an outcome no dashboard surface completes", () => {
    expect(buildCopilotSetupOutcomeLink("acme", "job_description_signed")).toBeNull();
  });

  it("encodes the workspace key like every other handoff link", () => {
    expect(buildCopilotSetupOutcomeLink("a b", "material_read")).toBe("/w/a%20b/knowledge");
  });
});

describe("workspace setup guidance", () => {
  const outcomeStatus = (guidance: ReturnType<typeof deriveWorkspaceSetupGuidance>, id: string) => guidance.outcomes.find((entry) => entry.outcome === id)?.status;

  it("names the next open outcomes in flow order on a fresh workspace", () => {
    const guidance = deriveWorkspaceSetupGuidance(freshSummary());
    expect(guidance.phase).toBe("setup");
    expect(guidance.firstConversationHappened).toBe(false);
    expect(guidance.nextOutcomes).toEqual(["material_read", "hand_off_tested", "live"]);
    expect(outcomeStatus(guidance, "material_read")).toBe("todo");
  });

  it("never offers an outcome the state reports as done", () => {
    const guidance = deriveWorkspaceSetupGuidance(freshSummary({ readyDocuments: true }));
    expect(outcomeStatus(guidance, "material_read")).toBe("done");
    expect(guidance.nextOutcomes).toEqual(["hand_off_tested", "live", "first_conversation"]);
  });

  it("never offers an outcome the operator skipped", () => {
    const guidance = deriveWorkspaceSetupGuidance(freshSummary({ readyDocuments: true, skippedOutcomes: ["live", "first_conversation"] }));
    expect(outcomeStatus(guidance, "live")).toBe("skipped");
    expect(guidance.nextOutcomes).toEqual(["hand_off_tested"]);
  });

  it("counts an outcome as done when it happened even if the operator also skipped it", () => {
    const guidance = deriveWorkspaceSetupGuidance(freshSummary({ readyDocuments: true, skippedOutcomes: ["material_read"] }));
    expect(outcomeStatus(guidance, "material_read")).toBe("done");
  });

  it("never reopens setup for an untested hand-off on a workspace whose setup is over", () => {
    const finished = { readyDocuments: true, firstConversation: true, published: true, handOffDestination: true } as const;
    for (const onboardingState of ["done", "ineligible"] as const) {
      const guidance = deriveWorkspaceSetupGuidance(freshSummary({ ...finished, onboardingState }));
      expect(outcomeStatus(guidance, "hand_off_tested")).toBe("in_progress");
      expect(guidance.phase).toBe("open");
      expect(guidance.nextOutcomes).toEqual([]);
    }
    // Other open outcomes are still offered, the hand-off test is not added to them.
    const unpublished = deriveWorkspaceSetupGuidance(freshSummary({ readyDocuments: true, handOffDestination: true, onboardingState: "ineligible" }));
    expect(unpublished.nextOutcomes).toEqual(["live", "first_conversation"]);
  });

  it("holds setup open for an untested hand-off while setup is in progress, and releases it on a receipt", () => {
    const sent = deriveWorkspaceSetupGuidance(freshSummary({
      readyDocuments: true, firstConversation: true, published: true, handOffDestination: true, handOffDelivery: "sent", onboardingState: "open",
    }));
    expect(outcomeStatus(sent, "hand_off_tested")).toBe("in_progress");
    expect(sent.phase).toBe("setup");
    expect(sent.nextOutcomes).toEqual(["hand_off_tested"]);
    const received = deriveWorkspaceSetupGuidance(freshSummary({
      readyDocuments: true, firstConversation: true, published: true, handOffDestination: true, handOffDelivery: "sent", handOffReceived: true, onboardingState: "open",
    }));
    expect(outcomeStatus(received, "hand_off_tested")).toBe("done");
    expect(received.phase).toBe("open");
  });

  it("opens the open-ended phase once every completable outcome is done or skipped", () => {
    const complete = deriveWorkspaceSetupGuidance(completeSummary());
    expect(complete.phase).toBe("open");
    expect(complete.nextOutcomes).toEqual([]);
    expect(complete.firstConversationHappened).toBe(true);
  });

  it("opens the open-ended phase when the operator dismissed setup, without inventing a first conversation", () => {
    const guidance = deriveWorkspaceSetupGuidance(freshSummary({ dismissed: true }));
    expect(guidance.phase).toBe("open");
    expect(guidance.nextOutcomes).toEqual([]);
    expect(guidance.firstConversationHappened).toBe(false);
  });

  it("does not hold setup open for an outcome no dashboard surface can complete", () => {
    const guidance = deriveWorkspaceSetupGuidance(setupSignals({
      readyDocuments: true, firstConversation: true, published: true, handOffDestination: true, skippedOutcomes: ["hand_off_tested"],
    }));
    expect(outcomeStatus(guidance, "job_description_signed")).toBe("todo");
    expect(guidance.phase).toBe("open");
    expect(guidance.nextOutcomes).toEqual([]);
  });
});

describe("workspace setup context contributor", () => {
  const port = (summary: Summary): CopilotWorkspaceSetupStatePort & { getSetupSignals: ReturnType<typeof vi.fn> } => ({
    getSetupSignals: vi.fn(async () => summary),
  });
  const scope = (permissions: string[] = ["workspace.summary.read"], mode: CopilotTurnMode = { mode: "default" }) => ({
    workspaceId: "workspace-1",
    workspaceKey: "acme",
    permissions: new Set(permissions),
    conversationId: "conversation-1",
    mode,
  });

  it("contributes the fresh-workspace state with a deep link for every next outcome", async () => {
    const context = new WorkspaceSetupContext({ workspaceSetupState: port(freshSummary()) });
    const block = await context.contribute(scope());
    expect(block).toEqual({
      id: "workspace_setup",
      data: {
        phase: "setup",
        firstConversationHappened: false,
        outcomes: expect.arrayContaining([{ outcome: "material_read", status: "todo", detail: null }]),
        nextOutcomes: [
          { outcome: "material_read", dashboardUrl: "/w/acme/knowledge" },
          { outcome: "hand_off_tested", dashboardUrl: "/w/acme/agents?tab=behavior&anchor=assistant-skills" },
          { outcome: "live", dashboardUrl: "/w/acme/agents?tab=channels&anchor=web-chat" },
        ],
      },
    });
  });

  it("reports the hand-off as a destination that has not been tested, as a typed detail", async () => {
    const context = new WorkspaceSetupContext({ workspaceSetupState: port(freshSummary({ handOffDestination: true })) });
    const block = await context.contribute(scope());
    expect((block?.data as { outcomes: unknown[] }).outcomes).toContainEqual({ outcome: "hand_off_tested", status: "in_progress", detail: { kind: "destination_only", to: "owner" } });
  });

  it("lets Ray talk about conversations when the workspace has them on a channel other than the link or embed", async () => {
    const context = new WorkspaceSetupContext({ workspaceSetupState: port(freshSummary({ conversationsExist: true })) });
    const block = await context.contribute(scope());
    expect(block?.data).toMatchObject({ firstConversationHappened: true });
    expect((block?.data as { outcomes: Array<{ outcome: string; status: string }> }).outcomes.find((entry) => entry.outcome === "first_conversation")?.status).toBe("todo");
  });

  it("keeps Ray from talking about conversations on a workspace with none", async () => {
    const context = new WorkspaceSetupContext({ workspaceSetupState: port(freshSummary()) });
    expect((await context.contribute(scope()))?.data).toMatchObject({ firstConversationHappened: false });
  });

  it("contributes nothing once setup is complete and a conversation has happened", async () => {
    const context = new WorkspaceSetupContext({ workspaceSetupState: port(completeSummary()) });
    expect(await context.contribute(scope())).toBeNull();
  });

  it("still tells Ray no conversation has happened after setup was dismissed", async () => {
    const context = new WorkspaceSetupContext({ workspaceSetupState: port(freshSummary({ dismissed: true })) });
    const block = await context.contribute(scope());
    expect(block?.data).toMatchObject({ phase: "open", firstConversationHappened: false, nextOutcomes: [] });
  });

  it("leaves an onboarding thread to the brief's own block", async () => {
    const setupPort = port(freshSummary());
    const context = new WorkspaceSetupContext({ workspaceSetupState: setupPort });
    expect(await context.contribute(scope(undefined, { mode: "onboarding", briefId: "brief-1", threadIds: ["conversation-1"] }))).toBeNull();
    expect(setupPort.getSetupSignals).not.toHaveBeenCalled();
  });

  it("reads nothing for an operator who cannot read the workspace summary", async () => {
    const setupPort = port(freshSummary());
    const context = new WorkspaceSetupContext({ workspaceSetupState: setupPort });
    expect(await context.contribute(scope(["workspace.agents.read"]))).toBeNull();
    expect(await context.guidance(scope(["workspace.agents.read"]))).toBeNull();
    expect(setupPort.getSetupSignals).not.toHaveBeenCalled();
  });
});

describe("copilot context collection", () => {
  const scope = { workspaceId: "workspace-1", workspaceKey: "acme", permissions: new Set<string>(), conversationId: "conversation-1", mode: { mode: "default" as const } };

  it("keeps the blocks of the contributors that answered and reports the ones that failed", async () => {
    const onFailure = vi.fn();
    const blocks = await collectCopilotContext([
      { id: "broken", contribute: async () => { throw new Error("database unavailable"); } },
      { id: "quiet", contribute: async () => null },
      { id: "good", contribute: async () => ({ id: "good", data: { ok: true } }) },
    ], scope, onFailure);
    expect(blocks).toEqual([{ id: "good", data: { ok: true } }]);
    expect(onFailure).toHaveBeenCalledWith("broken", expect.any(Error));
  });

  it("renders nothing when no contributor has anything to say", () => {
    expect(renderCopilotContextBlocks([])).toBe("");
  });

  it("renders the blocks as one trusted-data object keyed by block id", () => {
    const rendered = renderCopilotContextBlocks([{ id: "workspace_setup", data: { phase: "setup" } }]);
    expect(rendered).toContain("trusted runtime data");
    expect(rendered.trim().endsWith(JSON.stringify({ workspace_setup: { phase: "setup" } }))).toBe(true);
  });
});
