import { expect, test, type Page } from "@playwright/test";

import type { AudiencePulseShareSummary } from "@/lib/api-audience-pulse-shares";

import { busyReport, sharedSnapshot } from "./audience-pulse-fixtures";
import {
  installDashboardApiMocks,
  seedDashboardStorage,
  workspaceId,
  workspaceKey,
} from "./dashboard-fixtures";

const TOKEN = "Zk3Qw9_rT7mXe2LpA5vB8nYc1HdJ4uSgF6oIiKaM0Rq";
const SCREENSHOTS = process.env.PULSE_SHARE_SCREENSHOT_DIR;

const logoSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#5096e7"/><circle cx="20" cy="20" r="9" fill="#ffc720"/></svg>';

const shot = async (page: Page, name: string, options: { fullPage?: boolean } = {}) => {
  if (SCREENSHOTS) await page.screenshot({ path: `${SCREENSHOTS}/${name}.png`, fullPage: options.fullPage ?? false });
};

const installShareApi = async (page: Page, options: { summaryIncluded?: boolean } = {}) => {
  const state = { shares: [] as AudiencePulseShareSummary[], revoked: [] as string[], createBodies: [] as unknown[], };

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
  await page.route("**/backend/api/v1/quality/audience-pulse", async (route) => {
    await route.fulfill({ json: { kind: "completed", report: busyReport } });
  });
  await page.route("**/backend/api/v1/quality/audience-pulse/shares", async (route) => {
    if (route.request().method() === "POST") {
      state.createBodies.push(route.request().postDataJSON());
      const share: AudiencePulseShareSummary = {
        id: "11111111-1111-4111-8111-111111111111",
        tokenHint: TOKEN.slice(-4),
        createdAt: "2026-11-19T08:00:00.000Z",
        expiresAt: "2026-12-19T08:00:00.000Z",
        viewCount: 0,
        lastViewedAt: null,
        reportPeriod: busyReport.period,
        reportGeneratedAt: busyReport.generatedAt,
        summaryIncluded: options.summaryIncluded ?? true,
      };
      state.shares = [share];
      await route.fulfill({ status: 201, json: { token: TOKEN, share } });
      return;
    }
    await route.fulfill({ json: { shares: state.shares } });
  });
  await page.route("**/backend/api/v1/quality/audience-pulse/shares/*", async (route) => {
    state.revoked.push(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    state.shares = [];
    await route.fulfill({ status: 204 });
  });
  await page.route("**/backend/api/v1/public/audience-pulse-shares/*/logo", async (route) => {
    await route.fulfill({ contentType: "image/svg+xml", body: logoSvg });
  });
  await page.route(`**/backend/api/v1/public/audience-pulse-shares/${TOKEN}`, async (route) => {
    await route.fulfill({
      json: {
        sharedAt: "2026-11-19T08:00:00.000Z",
        expiresAt: "2026-12-19T08:00:00.000Z",
        report: options.summaryIncluded === false ? { ...sharedSnapshot, summary: undefined } : sharedSnapshot,
      },
    });
  });
  return state;
};

test.describe("Audience Pulse share link", () => {
  test("an operator creates a link, copies it once, and can revoke it", async ({ page, baseURL }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const state = await installShareApi(page);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Share this report" });
    await dialog.getByLabel("Link expires after").selectOption("90");
    await dialog.getByRole("button", { name: "Create link" }).click();

    const created = dialog.getByTestId("audience-pulse-share-created");
    await expect(created).toContainText(`/pulse/${TOKEN}`);
    await expect(created).toContainText("isn't shown again");
    expect(state.createBodies).toEqual([{ expiresInDays: 90 }]);
    await created.getByRole("button", { name: "Copy link" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${baseURL}/pulse/${TOKEN}`);
    await expect(dialog.getByTestId("audience-pulse-share-row")).toContainText(`…${TOKEN.slice(-4)}`);
    await shot(page, "share-dialog");

    await dialog.getByRole("button", { name: /Revoke link ending/ }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
    await expect(dialog.getByTestId("audience-pulse-share-row")).toHaveCount(0);
    expect(state.revoked).toEqual(["11111111-1111-4111-8111-111111111111"]);

    // Closing and reopening never shows the token again.
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect(dialog.getByTestId("audience-pulse-share-created")).toHaveCount(0);
  });

  test("a signed-out visitor reads the report: figures, no visitor words, noindex, printable", async ({ page }) => {
    await installShareApi(page);
    await page.goto(`/pulse/${TOKEN}`);

    await expect(page.getByRole("heading", { name: "Audience Pulse" })).toBeVisible();
    await expect(page.getByText("Lotus Yoga Studio")).toBeVisible();
    await expect(page.getByTestId("audience-pulse-tile-questions")).toContainText("11,454");
    await expect(page.getByTestId("shared-pulse-topic-row").first()).toContainText("Class schedule and timetable");
    await expect(page.getByRole("heading", { name: "Content to write" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "How this is counted" })).toBeVisible();
    const madeWith = page.getByRole("link", { name: /Made with Radioso/ });
    await expect(madeWith).toHaveAttribute("rel", "nofollow noopener noreferrer");
    await expect(madeWith).toHaveAttribute("href", /utm_source=pulse_share/);
    await expect(madeWith).toContainText("radioso.ai");
    await expect(page.getByText("Is the 200-hour training Yoga Alliance certified?")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /draft|not for us/i })).toHaveCount(0);
    expect(await page.locator('meta[name="robots"]').getAttribute("content")).toContain("noindex");
    expect(await page.locator('meta[name="referrer"]').getAttribute("content")).toBe("no-referrer");
    await expect(page.getByTestId("shared-pulse-topic-row").first()).toContainText("−118");
    await expect(page.getByRole("img", { name: /questions per week/ })).toHaveCount(0);
    await shot(page, "shared-page-light", { fullPage: true });

    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await expect(page.getByRole("heading", { name: "Audience Pulse" })).toBeVisible();
    await shot(page, "shared-page-dark", { fullPage: true });

    await page.emulateMedia({ media: "print", colorScheme: "dark" });
    await expect(page.getByRole("button", { name: "Save as PDF" })).toBeHidden();
    await shot(page, "shared-page-print", { fullPage: true });
  });

  test("a revoked or expired link reads as unavailable", async ({ page }) => {
    await page.route(`**/backend/api/v1/public/audience-pulse-shares/${TOKEN}`, async (route) => {
      await route.fulfill({ status: 404, json: { error: { code: "not_found", message: "Not found" } } });
    });
    await page.goto(`/pulse/${TOKEN}`);
    await expect(page.getByRole("heading", { name: "This link has expired or was turned off" })).toBeVisible();
    await expect(page.getByTestId("audience-pulse-tile-questions")).toHaveCount(0);
    await shot(page, "shared-page-expired");
  });

  test("a link made without a summary says so and the page has no summary", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installShareApi(page, { summaryIncluded: false });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Share this report" });
    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect(dialog.getByTestId("audience-pulse-share-created")).toContainText("summary was left out");

    await page.goto(`/pulse/${TOKEN}`);
    await expect(page.getByRole("heading", { name: "Top topics" })).toBeVisible();
    await expect(page.getByText(/Visitors asked mostly about/)).toHaveCount(0);
  });
});
