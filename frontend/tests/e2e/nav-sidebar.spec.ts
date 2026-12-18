import { expect, test } from "@playwright/test";

import {
  defaultAgentId,
  installDashboardApiMocks,
  nowIso,
  seedDashboardStorage,
  workspaceKey,
} from "./dashboard-fixtures";

const pendingDecisions = [
  { agentId: defaultAgentId, handle: "decision-1", conversationId: "conv-1", reason: "Refund needs approval", createdAt: nowIso },
  { agentId: defaultAgentId, handle: "decision-2", conversationId: "conv-2", reason: "Escalation requested", createdAt: nowIso },
  { agentId: defaultAgentId, handle: "decision-3", conversationId: "conv-3", reason: "Policy exception", createdAt: nowIso },
] as never;

test("Settings leads to Members and the labeled navigation controls remain discoverable", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page);
  await page.route("**/backend/api/v1/account/users", async (route) => {
    await route.fulfill({
      json: {
        accountId: "account-1",
        currentUserId: "user-1",
        users: [{
          membershipId: "membership-1",
          userId: "user-1",
          email: "operator@example.com",
          displayName: null,
          role: "admin",
          status: "active",
          createdAt: nowIso,
        }],
        invitations: [],
        workspaceGrants: [],
      },
    });
  });

  await page.goto(`/w/${workspaceKey}/knowledge`);

  const sidebar = page.locator('[data-slot="sidebar-container"]');
  await expect(sidebar.getByRole("link", { name: "Agents", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Knowledge Base", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Settings", exact: true })).toBeVisible();

  const workspaceSwitcher = sidebar.getByRole("button", { name: /Radioso Test/ });
  await expect(workspaceSwitcher).toBeVisible();
  await workspaceSwitcher.click();
  await expect(page.getByRole("menuitem", { name: "Default", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  await expect(sidebar.getByRole("button", { name: /operator@example\.com/ })).toBeVisible();

  await sidebar.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("link", { name: "Manage members", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Manage members", exact: true }).click();
  await expect(page).toHaveURL(/\/account(?:$|\?)/);
  await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeVisible();
  await expect(page.getByRole("table").getByText("operator@example.com", { exact: true })).toBeVisible();
});

test("Settings hides member management from organization members", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page);
  await page.route("**/backend/api/v1/account/accounts", async (route) => {
    await route.fulfill({
      json: {
        accounts: [{
          accountId: "account-1",
          organizationName: "Radioso Test",
          role: "member",
          status: "active",
        }],
      },
    });
  });

  await page.goto(`/w/${workspaceKey}/settings`);

  await expect(page.getByText("Only owners and admins can rename the organization.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Manage members", exact: true })).toHaveCount(0);
});

test("active section's sub-nav nests inline in the rail; other sections stay collapsed", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page);

  const sidebar = page.locator('[data-slot="sidebar-container"]');

  await page.goto(`/w/${workspaceKey}/knowledge`);
  // Knowledge is active → its items are revealed nested under the rail row.
  await expect(sidebar.getByRole("link", { name: "Sources" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Ingestion" })).toBeVisible();

  // Switching sections collapses the previous section's items and reveals the
  // selected agent's compact navigation.
  await sidebar.getByRole("link", { name: "Agents" }).click();
  await expect(sidebar.getByRole("link", { name: "Ingestion" })).toHaveCount(0);
  await expect(sidebar.getByRole("link", { name: /^Build/ })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Test", exact: true })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: /^Channels/ })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Profile" })).toHaveCount(0);
  await expect(sidebar.getByRole("link", { name: "Skills" })).toHaveCount(0);
  // The Agents rail entry lands on the agent's Build page, so the Build row is the current one.
  await expect(sidebar.getByRole("link", { name: /^Build/ })).toHaveAttribute("aria-current", "page");

  // The top-level Agents destination remains the rail entry; the selected
  // agent and its compact children are nested beneath it.
  await expect(sidebar.getByRole("button", { name: /Marta/ })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Agents" })).toBeVisible();

  // Inbox is a flat top-level rail item — no Activity section, no nested
  // sub-nav; the Needs-you/All split lives inside the page as a lens toggle.
  await expect(sidebar.getByRole("link", { name: "Inbox" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Activity" })).toHaveCount(0);
  await sidebar.getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(/\/activity/);
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Conversations" })).toHaveCount(0);

  // Audience Pulse and Quality are top-level rail items, not nested under Inbox.
  await expect(sidebar.getByRole("link", { name: "Audience Pulse" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Quality", exact: true })).toBeVisible();
  // Eval no longer has its own top-level rail entry — it lives under Quality.
  await expect(sidebar.getByRole("link", { name: "Eval", exact: true })).toHaveCount(0);

  // Quality nests its own views (Review / Evals) when active.
  await sidebar.getByRole("link", { name: "Quality", exact: true }).click();
  await expect(page).toHaveURL(/\/quality/);
  await expect(sidebar.getByRole("link", { name: "Review" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "Evals" })).toBeVisible();
});

test("Inbox is promoted with a needs-attention badge reflecting the inbox count", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { pendingDecisions });

  await page.goto(`/w/${workspaceKey}/knowledge`);

  const sidebar = page.locator('[data-slot="sidebar-container"]');
  const links = sidebar.getByRole("link");
  // Inbox is promoted to the first position, above Agents.
  await expect(links.nth(0)).toContainText("Inbox");
  await expect(links.nth(1)).toContainText("Agents");

  await expect(sidebar.getByLabel("3 items need attention")).toHaveText("3");
});

test("the Inbox badge counts commented negative feedback too, matching the tab title and lens toggle count", async ({ page }) => {
  // A feedback-only workspace: zero pending decisions, zero human-owned
  // conversations, but one open commented-negative-feedback turn — an open
  // inbox item the badge previously ignored entirely (it only summed
  // decisions + human-owned conversations).
  const feedbackTurn = {
    assistantMessageId: "assistant-badge-feedback",
    conversationId: "conversation-badge-feedback",
    agentId: defaultAgentId,
    agentName: "Marta",
    channel: "website_embed",
    question: "Do you offer gift wrapping?",
    answerPreview: "We don't offer gift wrapping at checkout.",
    skillName: "retrieval.answer",
    skillOutcome: "grounded",
    skillStatus: "completed",
    totalLatencyMs: 700,
    createdAt: nowIso,
    feedback: {
      upCount: 0,
      downCount: 1,
      latestDownUpdatedAt: nowIso,
      comments: [{
        value: "down",
        comment: "Doesn't mention holiday wrapping options.",
        createdAt: nowIso,
        updatedAt: nowIso,
      }],
    },
    triage: { state: "open", version: 0, resolution: null, legacyReason: null, closedAt: null, updatedAt: null },
    verification: null,
  };

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page);
  await page.route("**/backend/api/v1/quality/turns**", async (route) => {
    const url = new URL(route.request().url());
    const isCommentedFeedbackQuery =
      url.searchParams.get("feedback") === "down" && url.searchParams.get("hasComment") === "true";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: isCommentedFeedbackQuery ? [feedbackTurn] : [],
        total: isCommentedFeedbackQuery ? 1 : 0,
        page: 1,
        pageSize: isCommentedFeedbackQuery ? 25 : 1,
        totalPages: 1,
      }),
    });
  });

  await page.goto(`/w/${workspaceKey}/knowledge`);

  const sidebar = page.locator('[data-slot="sidebar-container"]');
  await expect(sidebar.getByLabel("1 items need attention")).toHaveText("1");
});

test("an established workspace lands on the Inbox after login, not the agent chat surface", async ({ page }) => {
  // At least one prior conversation — an established workspace, not a
  // genuinely first-run one, so onboarding must not activate and hijack the
  // landing section (see app/(workspace-app)/page.tsx's onboarding.shouldShowOnboarding gate).
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {
    historyList: { conversations: [], total: 1, nextCursor: null, hasMore: false },
  });

  await page.goto("/");

  // Landing here resolves auth bootstrap, workspace, the agent list, and the
  // onboarding summary in sequence before app/(workspace-app)/page.tsx redirects — a longer
  // chain than a direct section navigation, so this gets a longer timeout
  // than the default 5s.
  await expect(page).toHaveURL(new RegExp(`/w/${workspaceKey}/activity(\\?|$)`), { timeout: 15000 });
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  const sidebar = page.locator('[data-slot="sidebar-container"]');
  await expect(sidebar.getByRole("link", { name: "Inbox" })).toBeVisible();
});
