import { expect, test } from "@playwright/test";

import { busyReport } from "./audience-pulse-fixtures";
import { installDashboardApiMocks, seedDashboardStorage, workspaceKey } from "./dashboard-fixtures";

const openBusyPulse = async (page: import("@playwright/test").Page) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page);
  await page.route("**/backend/api/v1/quality/audience-pulse", async (route) => {
    if (route.request().method() !== "GET") {
      await route.fallback();
      return;
    }
    await route.fulfill({ json: { kind: "completed", report: busyReport } });
  });
  await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);
  await expect(page.getByRole("heading", { name: "Topics" })).toBeVisible();
};

test.describe("Audience Pulse: not assessed", () => {
  test("the answered card states its base and explains the questions left out of it", async ({ page }) => {
    await openBusyPulse(page);
    const card = page.getByTestId("audience-pulse-tile-answered");
    await expect(card).toContainText(/\d[\d,]* of [\d,]+ assessed questions/);
    // The not-assessed questions are no part of the bar or its legend.
    await expect(card.getByRole("listitem").filter({ hasText: "Not assessed" })).toHaveCount(0);

    const note = card.getByTestId("audience-pulse-not-assessed");
    await expect(note).toContainText(/of [\d,]+ questions not assessed/);

    const info = note.getByRole("button", { name: "What not assessed means" });
    await info.click();
    const popover = page.getByRole("dialog");
    await expect(popover).toContainText("No answer check ran on these questions. They are left out of the answered rate.");
    await expect(popover).toContainText("Questions handed off to a person");
    await expect(popover).toContainText("A reply to a routine step, such as a name or an email, is not counted as a question.");

    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(info).toBeFocused();

    await info.click();
    await expect(popover).toBeVisible();
    await page.getByRole("heading", { name: "Topics" }).click();
    await expect(popover).toHaveCount(0);
  });

  test("an opened topic carries its own base and the same explanation", async ({ page }) => {
    await openBusyPulse(page);
    const toggle = page.getByTestId("audience-pulse-topic-row").first().getByRole("button").first();
    await toggle.click();
    const detail = page.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
    await expect(detail).toContainText(/\d[\d,]* of [\d,]+ assessed questions answered/);
    await detail.getByRole("button", { name: "What not assessed means" }).click();
    await expect(page.getByRole("dialog")).toContainText("Greetings, thanks and small talk");
  });

  test("stopped-appearing topics open from the topics header", async ({ page }) => {
    await openBusyPulse(page);
    const trigger = page.getByRole("button", { name: /\d+ stopped appearing/ });
    await trigger.click();
    await expect(page.getByRole("dialog")).toContainText(busyReport.dissolvedTopics[0].title);
  });
});
