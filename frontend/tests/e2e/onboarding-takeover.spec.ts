import { expect, test } from "@playwright/test";

import {
  defaultAgentId,
  installDashboardApiMocks,
  seedDashboardStorage,
  workspaceKey,
} from "./dashboard-fixtures";
import { createWorld, installOnboardingMocks, rayMessage, sourcesCard } from "./onboarding-fixtures";

test.describe.configure({ mode: "serial" });

const settledWorkspaceSummary = () => ({
  documentCount: 4,
  readyDocumentCount: 4,
  pendingDocumentCount: 0,
  sampleDocumentCount: 0,
  sampleDocumentSlugs: [],
  conversationCount: 0,
  hasDocuments: true,
  hasPendingDocuments: false,
  hasReadyDocuments: true,
  hasCompletedChat: false,
  sampleDocumentsImported: false,
  websiteCrawlerEnabled: true,
  setup: {
    purpose: null,
    dismissed: false,
    skippedSteps: [],
    skippedOutcomes: [],
    shouldShowFirstRun: false,
    hasDirectivesOrRoutines: false,
    hasNotifyDestination: false,
    hasNotifyDeliveryConfirmed: false,
    hasCredential: false,
    agentId: null,
    outcomes: [],
    onboarding: { state: "done", briefId: null },
  },
});

test("a workspace whose setup is open gets Ray's onboarding on the agent's Test chat, and every Build page stays", async ({ page }) => {
  const world = createWorld();
  world.onHead = (current) => {
    if (current.messages.length === 0) current.messages.push(rayMessage("Hi, I'm Ray. Give me something to read about the retreat.", [sourcesCard()]));
  };
  await installOnboardingMocks(page, world);

  // The bare agent link opens Build, Profile, with no onboarding takeover and no wait on it.
  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}`);
  await expect(page.getByRole("heading", { name: "Profile", level: 1, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up your assistant" })).toHaveCount(0);

  // So does a link into another Build page, such as Ray's "give the agent a rule" step.
  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-directives`);
  await expect(page.getByRole("heading", { name: "Directives", level: 1, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up your assistant" })).toHaveCount(0);

  // The chat tab is where onboarding lives, with the sidebar around it.
  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=chat`);
  await expect(page.getByRole("heading", { name: "Set up your assistant" })).toBeVisible();
  await expect(page.locator('[data-card-type="sources"]')).toBeVisible({ timeout: 15_000 });
  expect(world.startRequests.length).toBeGreaterThan(0);
});

test("the home page lands a workspace whose setup is open on the onboarding thread", async ({ page }) => {
  const world = createWorld();
  await installOnboardingMocks(page, world);

  await page.goto("/");
  await expect(page).toHaveURL(new RegExp(`/w/${workspaceKey}/agents/${defaultAgentId}\\?tab=chat`), { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Set up your assistant" })).toBeVisible();
});

test("a workspace whose setup is complete opens the ordinary Test chat", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { workspaceSummary: settledWorkspaceSummary() });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=chat`);
  await expect(page.getByRole("heading", { name: "Set up your assistant" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Test chat", level: 1 })).toBeVisible();
});

test("a setup that finished since the dashboard read it opens the ordinary Test chat, not a closed notice", async ({ page }) => {
  const world = createWorld();
  // The summary the shell read says setup is open; the view's own read says it is done.
  world.setupState = { ...settledWorkspaceSummary().setup, onboarding: { state: "done", briefId: null } };
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=chat`);
  await expect(page.getByRole("heading", { name: "Test chat", level: 1 })).toBeVisible();
  await expect(page.getByText("Setup with Ray is not open for this workspace.")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Set up your assistant" })).toHaveCount(0);
});

test("another agent's Test chat is the ordinary one while the first agent is being set up", async ({ page }) => {
  const world = createWorld();
  await installOnboardingMocks(page, world, { extraAgents: [{ settings: { id: "6b1d3f0e-0000-4000-8000-0000000000aa", name: "Sales", internalName: "sales", isDefault: false } }] });

  await page.goto(`/w/${workspaceKey}/agents/6b1d3f0e-0000-4000-8000-0000000000aa?tab=chat`);
  await expect(page.getByRole("heading", { name: "Test chat", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up your assistant" })).toHaveCount(0);
});

test("skipping setup opens the ordinary dashboard, and the skip stays reachable until setup is complete", async ({ page }) => {
  const world = createWorld();
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=chat`);
  await expect(page.getByRole("heading", { name: "Set up your assistant" })).toBeVisible();
  await page.getByRole("button", { name: "Skip setup" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Skip setup" }).click();

  await expect(page.getByRole("heading", { name: "Test chat", level: 1 })).toBeVisible();
  expect(world.setupPatches).toEqual([{ dismissed: true }]);
});
