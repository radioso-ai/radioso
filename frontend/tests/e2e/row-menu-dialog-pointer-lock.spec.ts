import { expect, test, type Page } from "@playwright/test";

import {
  defaultAgentId,
  installDashboardApiMocks,
  seedDashboardStorage,
  workspaceKey,
  type AgentChannelCredentialFixture,
} from "./dashboard-fixtures";

const credential: AgentChannelCredentialFixture = {
  id: "existing-rest-grant",
  audience: "rest",
  label: "Existing REST client",
  prefix: "radioso_rest_old",
  status: "active",
  createdAt: "2026-04-26T12:00:00.000Z",
  expiresAt: "2030-11-29T23:59:59.000Z",
  lastUsedAt: null,
  revokedAt: null,
};

const ROUNDS = 6;

const openRowMenu = (page: Page) => page.getByRole("button", { name: `Actions for ${credential.label}` }).click();

// The page must take pointer input again the moment the dialog is gone: a leftover
// pointer-events lock on <body> makes every control unclickable.
const expectPageClickable = async (page: Page, round: number) => {
  const field = page.locator("#api-channel").getByLabel("Credential label");
  await field.click({ timeout: 3_000 });
  await field.fill(`label ${round}`);
  await expect(field).toHaveValue(`label ${round}`);
};

test.describe("a dialog opened from a row menu", () => {
  test.beforeEach(async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page, { agentChannelCredentials: [credential] });
    await page.route("**/runtime-config", (route) =>
      route.fulfill({ json: { mcpUrl: "", publicApiUrl: "https://api.example.com" } }));
    await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=channels&anchor=api-channel`);
    await expect(page.getByRole("button", { name: `Actions for ${credential.label}` })).toBeVisible();
  });

  test("leaves the page clickable after Escape and after the close button", async ({ page }) => {
    for (let round = 0; round < ROUNDS; round += 1) {
      await openRowMenu(page);
      await page.getByRole("menuitem", { name: "Details" }).click();
      const dialog = page.getByRole("dialog", { name: credential.label });
      await expect(dialog).toBeVisible();
      if (round % 2 === 0) await page.keyboard.press("Escape");
      else await dialog.getByRole("button", { name: "Done" }).click();
      await expect(dialog).toHaveCount(0);
      await expectPageClickable(page, round);
    }
  });

  test("leaves the page clickable after cancelling a confirmation", async ({ page }) => {
    for (let round = 0; round < ROUNDS; round += 1) {
      await openRowMenu(page);
      await page.getByRole("menuitem", { name: "Rotate" }).click();
      const dialog = page.getByRole("alertdialog", { name: `Rotate ${credential.label}?` });
      await expect(dialog).toBeVisible();
      if (round % 2 === 0) await page.keyboard.press("Escape");
      else await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      await expectPageClickable(page, round);
    }
  });

  test("returns keyboard focus to the row menu button after the dialog closes", async ({ page }) => {
    const trigger = page.getByRole("button", { name: `Actions for ${credential.label}` });
    await trigger.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Details" }).press("Enter");
    await expect(page.getByRole("dialog", { name: credential.label })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});
