import { expect, test, type Page } from "@playwright/test";

import { workspaceKey } from "./dashboard-fixtures";
import { manyPagesPdf } from "./fixtures/sample-pdf";
import { createWorld, installOnboardingMocks, pollNow, questionCard, rayMessage, sourcesCard, type Refusal } from "./onboarding-fixtures";

// What the onboarding view does when the server refuses a turn before it runs, refuses a file, or
// reports a turn already running: the refused click leaves no receipt behind, the operator's words
// come back, and nothing can be clicked twice into a running thread.

// Scoped to the view: Next's route announcer is an alert of its own.
const viewAlert = (page: Page) => page.locator("[data-onboarding-brief]").getByRole("alert").first();

const refusal = (status: number, code: string, details?: Record<string, unknown>): Refusal => ({
  status,
  body: { error: { code, message: `Refused: ${code}`, ...(details ? { details } : {}) } },
});

test("a stale card refuses the click: no receipt stays, the thread is read again, and the card takes a click again", async ({ page }) => {
  const world = createWorld();
  world.messages.push(rayMessage("Give me something to read about the retreat.", [sourcesCard()]));
  world.refuseTurn = (turn) => (turn.cardAnswer ? refusal(409, "card_stale") : null);
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const sources = page.locator('[data-card-type="sources"]');
  await expect(sources).toBeVisible();
  const readsBefore = world.conversationReads;
  await sources.getByRole("button", { name: "I'll tell you myself" }).click();

  await expect(viewAlert(page)).toBeVisible();
  await expect.poll(() => world.conversationReads).toBeGreaterThan(readsBefore);
  await expect(sources.getByRole("button", { name: "I'll tell you myself" })).toBeEnabled();
  expect(world.turns).toHaveLength(1);
});

test("the onboarding turn cap refuses a typed message: the words go back to the composer and the dashboard is one click away", async ({ page }) => {
  const world = createWorld();
  world.messages.push(rayMessage("Which question are you most tired of answering?", [questionCard("first_question", [])]));
  world.refuseTurn = () => refusal(429, "usage_limit_exceeded", { resource: "onboarding_turns" });
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const composer = page.getByRole("textbox", { name: "Message Ray" });
  await composer.fill("Where do I park?");
  await composer.press("Enter");

  await expect(viewAlert(page).getByRole("link")).toHaveAttribute("href", `/w/${workspaceKey}`);
  await expect(composer).toHaveValue("Where do I park?");
  expect(world.turns).toHaveLength(1);
});

test("a busy conversation refuses a chip: the cards wait until the head says the turn ended, then the same answer goes through", async ({ page }) => {
  const world = createWorld();
  world.messages.push(rayMessage("Which question are you most tired of answering?", [questionCard("first_question", ["Where do I park?"])]));
  world.refuseTurn = (_turn, current) => {
    if (current.turns.length > 1) return null;
    current.conversationStatus = "running";
    return refusal(409, "turn_in_progress");
  };
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const chip = page.locator('[data-card-type="question"]').getByRole("button", { name: "Where do I park?" });
  await chip.click();
  await expect(viewAlert(page)).toBeVisible();
  await expect(chip).toBeDisabled();

  world.conversationStatus = "idle";
  await expect(async () => {
    await pollNow(page);
    await expect(chip).toBeEnabled({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });

  await chip.click();
  await expect.poll(() => world.turns.length).toBe(2);
  expect(world.turns[1].cardAnswer).toEqual(world.turns[0].cardAnswer);
});

test("a refused file is named in the card, the accepted one is sent, and a refused answer resends it without uploading again", async ({ page }) => {
  const world = createWorld();
  world.messages.push(rayMessage("Give me something to read about the retreat.", [sourcesCard()]));
  world.refuseImport = (fileName) => (fileName === "menu.pdf" ? refusal(413, "payload_too_large") : null);
  world.refuseTurn = (_turn, current) => (current.turns.length === 1 ? refusal(409, "slot_not_open") : null);
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const sources = page.locator('[data-card-type="sources"]');
  const chooser = page.waitForEvent("filechooser");
  await sources.getByRole("button", { name: "Upload files" }).click();
  await (await chooser).setFiles([
    { name: "brochure.pdf", mimeType: "application/pdf", buffer: manyPagesPdf(2) },
    { name: "menu.pdf", mimeType: "application/pdf", buffer: manyPagesPdf(1) },
  ]);

  await expect(sources.getByRole("alert")).toBeVisible();
  await expect.poll(() => world.turns.length).toBe(1);
  expect(world.imports.map((item) => item.fileName)).toEqual(["brochure.pdf"]);
  expect(world.turns[0].cardAnswer?.answer).toEqual({ documentIds: [world.imports[0].documentId] });

  await sources.getByRole("button", { name: "Send the uploaded file" }).click();
  await expect.poll(() => world.turns.length).toBe(2);
  expect(world.turns[1].cardAnswer).toEqual(world.turns[0].cardAnswer);
  expect(world.imports).toHaveLength(1);
});

test("a head that reports a running turn keeps the cards and the send waiting until it ends", async ({ page }) => {
  const world = createWorld();
  world.messages.push(rayMessage("Give me something to read about the retreat.", [sourcesCard()]));
  world.conversationStatus = "running";
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const sources = page.locator('[data-card-type="sources"]');
  const tellMyself = sources.getByRole("button", { name: "I'll tell you myself" });
  const composer = page.getByRole("textbox", { name: "Message Ray" });
  await expect(tellMyself).toBeDisabled();
  await composer.fill("Hello");
  await expect(composer).toBeEditable();
  await expect(page.getByRole("button", { name: "Send to Ray" })).toBeDisabled();

  world.conversationStatus = "idle";
  await expect(async () => {
    await pollNow(page);
    await expect(tellMyself).toBeEnabled({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Send to Ray" })).toBeEnabled();
  expect(world.turns).toHaveLength(0);
});
