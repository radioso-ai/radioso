import { expect, test, type Locator, type Page } from "@playwright/test";

import type { AudiencePulseHydratedReport } from "@/lib/api-audience-pulse";

import { classBookingStoppedRuns, routinesOnlyReport, routinesReport, routinesSection, sharedSnapshot } from "./audience-pulse-fixtures";
import { installDashboardApiMocks, nowIso, seedDashboardStorage, workspaceId, workspaceKey } from "./dashboard-fixtures";

const TOKEN = "Rt5Ux8_kQ2mZe7LpA3vB9nWc4HdJ1uSgF6oIiKaM0Pz";
const SCREENSHOTS = process.env.PULSE_ROUTINES_SCREENSHOT_DIR;

const shot = async (target: Locator, name: string) => {
  if (!SCREENSHOTS) return;
  // Tall enough that an opened routine's run list fits in one picture.
  await target.page().setViewportSize({ width: 1280, height: 1800 });
  await target.screenshot({ path: `${SCREENSHOTS}/${name}.png` });
};

const installRole = async (page: Page) => {
  await page.route(`**/backend/api/v1/account/workspaces/${workspaceId}/api-access`, async (route) => {
    await route.fulfill({
      json: {
        effectiveRole: "owner",
        capabilities: { manageOwnPersonalTokens: true, auditWorkspacePersonalTokens: false, manageServiceAccounts: true },
        defaults: { personalTokenLifetimeDays: 90, serviceCredentialLifetimeDays: 365 },
        limits: { personalTokensPerUser: 10, serviceAccountsPerWorkspace: 50, credentialsPerServiceAccount: 5, maximumPageSize: 100 },
        legacyCredentialMigration: { active: false },
      },
    });
  });
};

/** Serves the saved report and Class booking's stopped runs, and records the path and query of every run page read. */
const installReport = async (page: Page, report: AudiencePulseHydratedReport) => {
  const runPageReads: string[] = [];
  const runs = classBookingStoppedRuns();
  await page.route("**/backend/api/v1/quality/audience-pulse", async (route) => {
    await route.fulfill({ json: { kind: "completed", report } });
  });
  await page.route("**/backend/api/v1/quality/audience-pulse/routines/**", async (route) => {
    const url = new URL(route.request().url());
    runPageReads.push(`${url.pathname.replace(/^.*\/audience-pulse/, "")}${url.search}`);
    // The runs belong to the report the page shows; a read naming another one is a page bug.
    if (url.searchParams.get("reportGeneratedAt") !== report.generatedAt) {
      await route.fulfill({ status: 400, json: { error: { code: "VALIDATION_ERROR", message: "Wrong report" } } });
      return;
    }
    const stepId = url.searchParams.get("stepId");
    const matching = stepId === null ? runs : runs.filter((run) => run.stepId === stepId);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const end = offset + Number(url.searchParams.get("limit") ?? 25);
    await route.fulfill({ json: { runs: matching.slice(offset, end), total: matching.length, nextOffset: end < matching.length ? end : null } });
  });
  return runPageReads;
};

/** Serves one conversation's detail, and records the cursor each detail read asked from. */
const installConversation = async (page: Page, conversationId: string, content: string) => {
  const detailCursors: Array<string | null> = [];
  await page.route(`**/backend/api/v1/history/chat/${conversationId}**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/consents")) {
      await route.fallback();
      return;
    }
    if (url.pathname.endsWith("/tail")) {
      await route.fulfill({ json: { messages: [], cursor: null } });
      return;
    }
    detailCursors.push(url.searchParams.get("cursor"));
    await route.fulfill({
      json: {
        conversationId,
        workspaceId,
        agentId: null,
        sourceChannel: "website_embed",
        sourceOrigin: null,
        channelContext: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        messageCount: 1,
        userMessageCount: 1,
        assistantMessageCount: 0,
        messagesTotal: 1,
        messageWindowOffset: 0,
        messageWindowLimit: 50,
        hasOlderMessages: false,
        nextCursor: null,
        tailCursor: null,
        messages: [{ id: "dddddddd-dddd-4ddd-8ddd-000000000101", role: "user", source: "customer", content, createdAt: nowIso }],
      },
    });
  });
  return detailCursors;
};

const routinesSectionOf = (page: Page) => page.getByTestId("audience-pulse-routines");
const routineRow = (page: Page, name: string) => routinesSectionOf(page).getByTestId("audience-pulse-routine-row").filter({ hasText: name });

/** Opens a routine and returns the region its toggle controls. */
const openRoutine = async (page: Page, name: string) => {
  const toggle = routineRow(page, name).getByRole("button", { name, exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  return page.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
};

test.describe("Audience Pulse routines", () => {
  test("the report shows how routines did, and an opened routine lists its steps and the runs that stopped, each opening its conversation", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installRole(page);
    const runPageReads = await installReport(page, routinesReport);
    const opened = classBookingStoppedRuns()[0];
    const detailCursors = await installConversation(page, opened.conversationId, "I'd like the Saturday vinyasa class");

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);
    const tile = page.getByTestId("audience-pulse-tile-routines");
    await expect(tile).toContainText("Routines completed");
    await expect(tile).toContainText("70%");
    await expect(tile).toContainText("118 of 168 started");
    await expect(tile).toContainText("+7 pts vs previous 30 days");
    await expect(tile).toContainText("22 started after a no-answer");
    await shot(page.getByTestId("audience-pulse-tiles"), "routines-tile");

    const section = routinesSectionOf(page);
    await expect(section.getByRole("heading", { name: "Routines" })).toBeVisible();
    await expect(section).toContainText("168 runs started · 22 after a no-answer · 2 more routines ran; the totals count them");
    await expect(section.getByTestId("audience-pulse-routine-row")).toHaveCount(3);
    await expect(routineRow(page, "Class booking")).toContainText(/118\s*84 of 118 · 71%.*\+8 pts.*Ask for email/);
    // Eight runs started: a count, and no change to read into.
    await expect(routineRow(page, "Membership freeze")).toContainText("6 of 8");
    await expect(routineRow(page, "Membership freeze")).not.toContainText("pts");
    await shot(section, "routines-section");
    expect(runPageReads).toEqual([]);

    const detail = await openRoutine(page, "Class booking");
    await expect(detail).toContainText("Completed 84 (3 handed off) · Dropped 27 · Stuck 3 · Declined consent 2 · In progress 2");
    await expect(detail).toContainText("Started after a no-answer 14×");
    const steps = detail.getByRole("list", { name: "Steps" }).getByRole("listitem");
    await expect(steps).toHaveCount(5);
    await expect(steps.nth(2)).toContainText(/Ask for email.*106 reached \(90%\).*19 stopped here/);
    await expect(steps.nth(4)).toContainText("Ask for phone · no longer in the routine");
    // Its steps account for every dropped and stuck run, the 30 its list holds.
    await expect(detail).not.toContainText("steps not listed");
    await expect(detail).toContainText("Dropped or stuck · 30");

    const runs = detail.getByRole("listitem").filter({ has: page.getByRole("button", { name: /^(Dropped|Stuck)( at |\b)/ }) });
    await expect(runs).toHaveCount(25);
    await expect(runs.first()).toContainText("Dropped at Ask for email");
    await expect(runs.nth(3)).toContainText("Stuck at Ask for email");
    const reportQuery = `reportGeneratedAt=${encodeURIComponent(routinesReport.generatedAt)}`;
    expect(runPageReads).toEqual([`/routines/class-booking/stopped-runs?${reportQuery}&offset=0`]);
    await detail.getByRole("button", { name: "Show more" }).click();
    await expect(runs).toHaveCount(30);
    expect(runPageReads.at(-1)).toBe(`/routines/class-booking/stopped-runs?${reportQuery}&offset=25`);

    await steps.nth(2).getByRole("button", { name: "19 stopped here" }).click();
    await expect(detail).toContainText("Stopped at Ask for email");
    await expect(runs).toHaveCount(19);
    // The header names the step, so each run says only how it stopped.
    await expect(runs.first()).toContainText("Dropped");
    await expect(runs.first()).not.toContainText(" at ");
    await expect(runs.nth(2)).toContainText("Stuck");
    expect(runPageReads.at(-1)).toBe(`/routines/class-booking/stopped-runs?${reportQuery}&offset=0&stepId=ask_email`);
    await shot(section, "routine-opened");

    await runs.first().getByRole("button").click();
    await expect(page.getByLabel("Conversation details")).toBeVisible();
    await expect(page.getByText("I'd like the Saturday vinyasa class")).toBeVisible();
    // Read as any conversation is: from its newest messages, with no question to hold it at.
    expect(detailCursors.length).toBeGreaterThan(0);
    expect(detailCursors.every((cursor) => cursor === null)).toBe(true);
    expect(page.url()).not.toContain(opened.conversationId);
    await page.getByLabel("Close details panel").click();
    await expect(page.getByLabel("Conversation details")).toBeHidden();
    await expect(detail).toContainText("Stopped at Ask for email");

    await detail.getByRole("button", { name: "All steps" }).click();
    await expect(detail).toContainText("Dropped or stuck · 30");
  });

  test("a period whose visitors ran routines and asked nothing shows the routines beside empty question figures", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installRole(page);
    await installReport(page, routinesOnlyReport);

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);
    await expect(page.getByTestId("audience-pulse-tile-routines")).toContainText("118 of 168 started");
    await expect(page.getByText("No recurring topics in this period.")).toBeVisible();
    await expect(routinesSectionOf(page).getByTestId("audience-pulse-routine-row")).toHaveCount(3);
    await shot(page.locator("body"), "routines-only-report");
  });

  test("a report with no routine runs, or saved before routines, shows no routines", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installRole(page);
    await installReport(page, { ...routinesReport, routines: { ...routinesSection, totals: { ...routinesSection.totals, started: 0 }, routines: [] } });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);
    await expect(page.getByRole("heading", { name: "Topics" })).toBeVisible();
    await expect(page.getByTestId("audience-pulse-tile-routines")).toHaveCount(0);
    await expect(routinesSectionOf(page)).toHaveCount(0);
  });

  test("a shared report shows how routines did and their steps, and lists no conversation", async ({ page }) => {
    const runReads: string[] = [];
    await page.route("**/backend/api/v1/public/audience-pulse-shares/*/logo", async (route) => {
      await route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "No logo" } } });
    });
    await page.route(`**/backend/api/v1/public/audience-pulse-shares/${TOKEN}`, async (route) => {
      await route.fulfill({
        json: {
          sharedAt: "2026-11-19T08:00:00.000Z",
          expiresAt: "2026-12-19T08:00:00.000Z",
          report: { ...sharedSnapshot, routines: routinesSection },
        },
      });
    });
    await page.route("**/backend/api/v1/quality/audience-pulse/routines/**", async (route) => {
      runReads.push(route.request().url());
      await route.abort();
    });

    await page.goto(`/pulse/${TOKEN}`);
    await expect(page.getByTestId("audience-pulse-tile-routines")).toContainText("118 of 168 started");
    const detail = await openRoutine(page, "Class booking");
    await expect(detail.getByRole("list", { name: "Steps" }).getByRole("listitem")).toHaveCount(5);
    await expect(detail).toContainText("19 stopped here");
    await expect(detail.getByRole("button", { name: "19 stopped here" })).toHaveCount(0);
    await expect(detail).not.toContainText("Dropped or stuck");
    expect(runReads).toEqual([]);
  });
});
