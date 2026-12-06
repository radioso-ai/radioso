import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  defaultAgentId,
  installDashboardApiMocks,
  seedDashboardStorage,
  type RoutineMutationFixture,
  workspaceKey,
} from "./dashboard-fixtures";

test("author, validate, and read a routine through the Document tab", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {
    routineUpdates,
    routineSkillCatalog: [{
      skillName: "orders.check_eligibility",
      displayName: "Check eligibility",
      category: "external_mcp",
      inputs: [{ key: "order_total", type: "number", required: true }],
      outcomes: [{ name: "approved", displayName: "Approved", status: "approved" }],
      hasDataOutputs: false,
    }],
  });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();

  await page.getByLabel("Name", { exact: true }).fill("Check order eligibility");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await expect(documentEditor).toBeVisible();

  // The editor's rest state is the reader rendering. Each piece of document prose opens
  // its existing controls only after the author selects that row.
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a customer asks whether an order is eligible.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const chatInstruction = documentEditor.getByLabel("Step 1 instruction");
  await chatInstruction.click();
  await chatInstruction.pressSequentially("Ask for @order_total");
  await page.getByRole("option", { name: /Create variable “order_total”/ }).click();
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();
  // Collected information and Endings live inside the collapsed "Endings & information" disclosure.
  await documentEditor.getByRole("button", { name: "Toggle details", exact: true }).click();
  await documentEditor.getByRole("button", { name: "order_total", exact: true }).click();
  await documentEditor.getByLabel("Slot order_total type").selectOption("number");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Check eligibility" }).first().click();
  const skillStep = documentEditor.getByRole("button", { name: "Check eligibility", exact: true }).locator("xpath=ancestor::li[1]");
  await skillStep.getByRole("button", { name: "Check eligibility", exact: true }).click();
  await skillStep.getByRole("button", { name: "Done", exact: true }).click();
  await skillStep.getByRole("button", { name: "Check eligibility", exact: true }).click();
  const skillInstruction = documentEditor.getByLabel("Step 2 instruction");
  await skillInstruction.click();
  await skillInstruction.pressSequentially("Check eligibility for the order.");
  await skillStep.getByRole("button", { name: "Done", exact: true }).click();

  // A field comparison goes to a hand-off ending, while a separate judgment branch is
  // retained as an AI-decides route in the reader view.
  await skillStep.getByRole("button", { name: "Check eligibility", exact: true }).click();
  // The uses/sets summary lives in the step editor the step's own token opens, not as a
  // line that hovers into view on the row itself.
  await expect(skillStep.getByText("uses nothing → sets nothing")).toBeVisible();
  await skillStep.getByRole("button", { name: "Condition", exact: true }).click();
  await skillStep.getByLabel("Rule variable").selectOption("order_total");
  await skillStep.getByLabel("Rule operator").selectOption("lt");
  await skillStep.getByLabel("Rule value").fill("50");
  await skillStep.getByRole("button", { name: "New hand-off" }).click();
  await skillStep.getByLabel("Ending message").fill("Hand this order to the billing team.");
  await skillStep.getByRole("button", { name: "Done", exact: true }).click();

  await skillStep.getByRole("button", { name: "Check eligibility", exact: true }).click();
  await skillStep.getByRole("button", { name: "Condition", exact: true }).click();
  await skillStep.getByLabel("Decision kind").selectOption("llm");
  await skillStep.getByLabel("AI condition").fill("The customer needs a nuanced eligibility explanation.");
  await skillStep.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Finish ending", exact: true }).filter({ hasText: "Confirm completion." }).click();
  await documentEditor.getByLabel("complete message").fill("Eligibility check finished.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  // What was authored reads back in the document itself: the skill step, the rule branch
  // that hands off, and the judgment branch beside it.
  await expect(documentEditor).toContainText("Check eligibility");
  await expect(documentEditor).toContainText("Hand this order to the billing team.");
  await expect(documentEditor).toContainText("The customer needs a nuanced eligibility explanation.");
  // Both non-default branches read as an "IF" box on the rail, the rule and the AI judgment
  // alike; only the plain onward path skips it.
  await expect(documentEditor.getByText("If", { exact: true }).first()).toBeVisible();

  await expect.poll(
    () => routineUpdates.some((update) => update.method === "POST"),
    { timeout: 15_000 },
  ).toBe(true);
  await expect(page.getByRole("status", { name: "Routine valid" })).toBeVisible({ timeout: 15_000 });

  const editableRestText = await documentEditor.innerText();
  const documentLines = [
    "Ask for @order_total",
    "Check eligibility for the order.",
    "order_total is less than 50",
    "The customer needs a nuanced eligibility explanation.",
    "Hand off: Hand this order to the billing team.",
    "Finish: Eligibility check finished.",
  ];
  for (const line of documentLines) expect(editableRestText).toContain(line);

  // Authoring saves as it goes, with no publish step in between, so what the server returns
  // on a reload is the same document — still editable.
  await page.reload();
  const reloadedEditor = page.getByRole("article", { name: "Routine document editor" });
  await expect(reloadedEditor).toBeVisible();
  const reloadedText = await reloadedEditor.innerText();
  for (const line of documentLines) expect(reloadedText).toContain(line);
  await expect(reloadedEditor.getByRole("button", { name: "Step", exact: true })).toBeVisible();

  // Creating a routine replaces the /new route. Going back and starting another one must not
  // restore the just-created document from new-draft recovery storage.
  await page.getByRole("button", { name: "Back to routines" }).click();
  await page.getByRole("button", { name: "New routine" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("");
  await expect(page.getByRole("article", { name: "Routine document editor" })).not.toContainText("Check order eligibility");
});

test("a step instruction keeps the lines its author wrote", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Multi-line step");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();

  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Greet the visitor.");
  await instruction.press("Enter");
  await instruction.pressSequentially("Then ask what they need.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  // The row reads back both lines, and reopening the editor shows the same document.
  const row = documentEditor.getByRole("button", { name: "Instruction" }).first();
  await expect(row).toContainText("Greet the visitor.");
  await expect(row).toContainText("Then ask what they need.");

  await expect.poll(
    () => routineUpdates.find((update) => update.method === "POST")?.body,
    { timeout: 15_000 },
  ).toMatchObject({
    steps: [{ instruction: "Greet the visitor.\nThen ask what they need." }],
  });

  await row.click();
  await expect(documentEditor.getByLabel("Step 1 instruction")).toContainText("Then ask what they need.");
});

test("exposes a routine as a tool, shows the name diagnostic, and saves the corrected name", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Start a return");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a customer wants to return an order.");
  // The exposure controls sit inside the "Starts when" editor; the name and description
  // fields only appear once the switch is on.
  await expect(documentEditor.getByLabel("Tool name")).toHaveCount(0);
  await documentEditor.getByRole("switch", { name: "Expose as a tool" }).click();
  await documentEditor.getByLabel("Tool name").fill("Start Return");
  await documentEditor.getByLabel("Tool description").fill("Start a return for an order.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask for the order number.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  // The reader line names the tool, and the saved draft carries the block as typed: the
  // grammar is a validator diagnostic, not a refused save.
  await expect(documentEditor.getByRole("button", { name: "Starts when", exact: true })).toContainText("Start Return");
  await expect.poll(
    () => routineUpdates.find((update) => update.method === "POST")?.body?.exposure,
    { timeout: 15_000 },
  ).toEqual({ enabled: true, toolName: "Start Return", description: "Start a return for an order." });
  await expect(page.getByText(/invalid tool name: "Start Return"/u)).toBeVisible({ timeout: 15_000 });

  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Tool name").fill("start_return");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await expect.poll(
    () => routineUpdates.filter((update) => update.method === "PATCH").at(-1)?.body?.exposure,
    { timeout: 15_000 },
  ).toEqual({ enabled: true, toolName: "start_return", description: "Start a return for an order." });
  await expect(page.getByText(/invalid tool name/u)).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Routine valid" })).toBeVisible({ timeout: 15_000 });
});

test("marks an information field sensitive, saves it, and reads it back after a reload", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Book a class");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor wants to book a class.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask about any @injury");
  await page.getByRole("option", { name: /Create variable “injury”/ }).click();
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Toggle details", exact: true }).click();
  await documentEditor.getByRole("button", { name: "injury", exact: true }).click();
  await documentEditor.getByRole("switch", { name: "Slot injury sensitive" }).click();
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  // The reader line says so, and the saved routine carries the authored field.
  await expect(documentEditor.getByRole("button", { name: "injury", exact: true })).toContainText("sensitive");
  await expect.poll(
    () => routineUpdates.filter((update) => update.method === "POST" || update.method === "PATCH").at(-1)?.body?.slots?.find((slot) => slot.key === "injury")?.sensitivity,
    { timeout: 15_000 },
  ).toBe("sensitive");

  await page.reload();
  const reloadedEditor = page.getByRole("article", { name: "Routine document editor" });
  await reloadedEditor.getByRole("button", { name: "Toggle details", exact: true }).click();
  await expect(reloadedEditor.getByRole("button", { name: "injury", exact: true })).toContainText("sensitive");

  // Set back to normal, the saved field carries no sensitivity at all.
  await reloadedEditor.getByRole("button", { name: "injury", exact: true }).click();
  await reloadedEditor.getByRole("switch", { name: "Slot injury sensitive" }).click();
  await reloadedEditor.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(
    () => routineUpdates.filter((update) => update.method === "PATCH").at(-1)?.body?.slots?.find((slot) => slot.key === "injury"),
    { timeout: 15_000 },
  ).not.toHaveProperty("sensitivity");
});

test("turns a field's Editable after completion on and off, saves it, and reads it back after a reload", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Book a class");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor wants to book a class.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask for the @email");
  await page.getByRole("option", { name: /Create variable “email”/ }).click();

  // The chip menu shows the flag but the field row owns it, so the menu item is not offered as a
  // control that does nothing.
  await documentEditor.locator("[data-routine-chip='variable']").first().click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Editable after completion" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  const savedMutable = () => routineUpdates
    .filter((update) => update.method === "POST" || update.method === "PATCH")
    .at(-1)?.body?.slots?.find((slot) => slot.key === "email")?.mutable;

  await documentEditor.getByRole("button", { name: "Toggle details", exact: true }).click();
  await documentEditor.getByRole("button", { name: "email", exact: true }).click();
  const editable = documentEditor.getByRole("switch", { name: "Slot email editable after completion" });
  await expect(editable).not.toBeChecked();
  await editable.click();
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await expect(documentEditor.getByRole("button", { name: "email", exact: true })).toContainText("editable after completion");
  await expect.poll(savedMutable, { timeout: 15_000 }).toBe(true);

  await page.reload();
  const reloadedEditor = page.getByRole("article", { name: "Routine document editor" });
  await reloadedEditor.getByRole("button", { name: "Toggle details", exact: true }).click();
  await expect(reloadedEditor.getByRole("button", { name: "email", exact: true })).toContainText("editable after completion");

  // Switched back off, the saved field says so and a reload keeps it off.
  await reloadedEditor.getByRole("button", { name: "email", exact: true }).click();
  const reloadedSwitch = reloadedEditor.getByRole("switch", { name: "Slot email editable after completion" });
  await expect(reloadedSwitch).toBeChecked();
  await reloadedSwitch.click();
  await reloadedEditor.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(savedMutable, { timeout: 15_000 }).toBe(false);

  await page.reload();
  const offEditor = page.getByRole("article", { name: "Routine document editor" });
  await offEditor.getByRole("button", { name: "Toggle details", exact: true }).click();
  await expect(offEditor.getByRole("button", { name: "email", exact: true })).not.toContainText("editable after completion");
  await offEditor.getByRole("button", { name: "email", exact: true }).click();
  await expect(offEditor.getByRole("switch", { name: "Slot email editable after completion" })).not.toBeChecked();
});

test("a variable chip shows its type read-only and follows the type its field row sets", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Book a class");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor wants to book a class.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask for the @start_date");
  await page.getByRole("option", { name: /Create variable “start_date”/ }).click();

  // The field row owns the type, so the chip menu shows it without offering a picker that does nothing.
  await instruction.locator("[data-routine-chip='variable']").click();
  await expect(page.getByRole("menuitemradio", { name: "text" })).toBeChecked();
  await expect(page.getByRole("menuitemradio", { name: "text" })).toBeDisabled();
  await expect(page.getByRole("menuitemradio", { name: "date" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Toggle details", exact: true }).click();
  await documentEditor.getByRole("button", { name: "start_date", exact: true }).click();
  await documentEditor.getByLabel("Slot start_date type").selectOption("date");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(
    () => routineUpdates
      .filter((update) => update.method === "POST" || update.method === "PATCH")
      .at(-1)?.body?.slots?.find((slot) => slot.key === "start_date")?.type,
    { timeout: 15_000 },
  ).toBe("date");

  // Reopened, the chip reads the type the field row set.
  await documentEditor.getByRole("button", { name: "Instruction" }).first().click();
  await documentEditor.getByLabel("Step 1 instruction").locator("[data-routine-chip='variable']").click();
  await expect(page.getByRole("menuitemradio", { name: "date" })).toBeChecked();
  await expect(page.getByRole("menuitemradio", { name: "date" })).toBeDisabled();
});

test("says Editable after completion has no effect once every ending of the routine sends what it collects", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates: [] });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Book a stay");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask for the @arrival");
  await page.getByRole("option", { name: /Create variable “arrival”/ }).click();
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  const hint = documentEditor.getByText("No effect: this routine always sends it on before it ends.");
  const editable = documentEditor.getByRole("switch", { name: "Slot arrival editable after completion" });

  // The routine finishes without telling anyone, so a visitor can still change the date.
  await documentEditor.getByRole("button", { name: "Toggle details", exact: true }).click();
  await documentEditor.getByRole("button", { name: "arrival", exact: true }).click();
  await editable.click();
  await expect(editable).toBeChecked();
  await expect(hint).toBeHidden();
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  // Once its only ending hands off, the team already has the date, so the switch does nothing.
  await documentEditor.getByRole("button", { name: "Finish ending", exact: true }).click();
  await documentEditor.getByLabel("complete kind").selectOption("handoff");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();
  await documentEditor.getByRole("button", { name: "arrival", exact: true }).click();
  await expect(editable).toBeChecked();
  await expect(hint).toBeVisible();

  // The hint goes with the switch.
  await editable.click();
  await expect(hint).toBeHidden();
});

const addChatStep = async (page: Page, documentEditor: Locator, text: string) => {
  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).last().click();
  const instruction = documentEditor.getByLabel(/Step \d+ instruction/).last();
  await instruction.click();
  await instruction.pressSequentially(text);
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();
};

// #1763: a chat step after a tool step shows the tool's results as cards, and the visitor's pick
// fills an item field the author makes beside it.
test("shows a tool step's results as cards on the next step, saves the pick's field, and reads it back after a reload", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {
    routineUpdates,
    routineSkillCatalog: [{
      skillName: "search_homes",
      displayName: "Search homes",
      category: "external_mcp",
      inputs: [],
      outcomes: [{ name: "completed", displayName: "Completed", status: "completed" }],
      hasDataOutputs: true,
    }],
  });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Find a home");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor is looking for a home to rent.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();
  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Search homes" }).first().click();
  const searchStep = documentEditor.getByRole("button", { name: "Search homes", exact: true }).locator("xpath=ancestor::li[1]");
  await searchStep.getByRole("button", { name: "Search homes", exact: true }).click();
  const searchInstruction = documentEditor.getByLabel("Step 1 instruction");
  await searchInstruction.click();
  await searchInstruction.pressSequentially("Search the homes to rent.");
  await searchStep.getByRole("button", { name: "Done", exact: true }).click();
  await addChatStep(page, documentEditor, "Show the homes that match and ask which one they would like to view.");

  await documentEditor.getByRole("button", { name: "Chat", exact: true }).last().click();
  const cardsFrom = documentEditor.getByLabel("Step 2 cards from");
  await cardsFrom.selectOption({ index: 1 });
  await documentEditor.getByLabel("Step 2 pick fills").selectOption("New item field");
  const source = await cardsFrom.inputValue();
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await expect(documentEditor.getByText(`Shows cards from @${source} → @chosen_${source}`)).toBeVisible();
  const saved = () => routineUpdates.filter((update) => update.method === "POST" || update.method === "PATCH").at(-1)?.body;
  await expect.poll(() => saved()?.steps?.find((step) => step.kind === "chat")?.metadata, { timeout: 15_000 })
    .toEqual({ present: { from: source, selection: "single", slot: `chosen_${source}` } });
  expect(saved()?.slots?.find((slot) => slot.key === `chosen_${source}`)?.type).toBe("item");

  await page.reload();
  await expect(page.getByRole("article", { name: "Routine document editor" }).getByText(`Shows cards from @${source} → @chosen_${source}`)).toBeVisible();
});

test("reorders a step from its collapsed row, with no editor panel open", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Reorder from the collapsed row");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await addChatStep(page, documentEditor, "First step text");
  await addChatStep(page, documentEditor, "Second step text");

  // Both rows are collapsed now — no step editor panel is open. The boundary controls are
  // disabled from the start.
  await expect(documentEditor.getByRole("button", { name: "Move step 1 up" })).toBeDisabled();
  await expect(documentEditor.getByRole("button", { name: "Move step 2 down" })).toBeDisabled();

  await documentEditor.getByRole("button", { name: "Move step 1 down" }).click();

  const afterMove = await documentEditor.innerText();
  expect(afterMove.indexOf("Second step text")).toBeLessThan(afterMove.indexOf("First step text"));
  await expect(documentEditor.getByRole("button", { name: "Move step 1 up" })).toBeDisabled();
  await expect(documentEditor.getByRole("button", { name: "Move step 2 down" })).toBeDisabled();

  await expect.poll(
    () => routineUpdates.find((update) => update.method === "POST")?.body,
    { timeout: 15_000 },
  ).toMatchObject({
    steps: [{ instruction: "Second step text" }, { instruction: "First step text" }],
  });
});

test("inserts a step between two existing rows", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Insert between two rows");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await addChatStep(page, documentEditor, "First step text");
  await addChatStep(page, documentEditor, "Second step text");

  // The insert control between the two rows offers the same step-kind choices as the top
  // "+ Step" control, but splices the new step in after step 1 instead of appending it.
  await documentEditor.getByRole("button", { name: "Insert step after step 1" }).click();
  await page.getByRole("menuitem", { name: "Ask or tell" }).click();

  // The new step lands at position 2, between the two original rows: last position, and the
  // original order of the two authored steps is undisturbed around it.
  const newStepInstructionButton = documentEditor.getByRole("button", { name: "Instruction" }).filter({ hasText: "Write what this step should do…" });
  await expect(newStepInstructionButton).toBeVisible();
  await expect(documentEditor.getByRole("button", { name: "Move step 1 up" })).toBeDisabled();
  await expect(documentEditor.getByRole("button", { name: "Move step 3 down" })).toBeDisabled();
  const afterInsert = await documentEditor.innerText();
  expect(afterInsert.indexOf("First step text")).toBeLessThan(afterInsert.indexOf("Second step text"));

  // Give the inserted step an instruction so the routine is valid again, then confirm the
  // save carries the full, correctly ordered three-step document.
  await newStepInstructionButton.click();
  const newStepEditor = documentEditor.getByLabel("Step 2 instruction");
  await newStepEditor.click();
  await newStepEditor.pressSequentially("Inserted step text");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await expect.poll(
    () => routineUpdates.find((update) => update.method === "POST")?.body,
    { timeout: 15_000 },
  ).toMatchObject({
    steps: [{ instruction: "First step text" }, { instruction: "Inserted step text" }, { instruction: "Second step text" }],
  });
});

test("a step instruction offers only the variable menu, never a skill or flow-target menu", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {
    routineUpdates,
    routineSkillCatalog: [{
      skillName: "orders.check_eligibility",
      displayName: "Check eligibility",
      category: "external_mcp",
      inputs: [],
      outcomes: [],
      hasDataOutputs: false,
    }],
  });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Step text stays plain");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();

  // A step's instruction is stored as text plus slot references only, so `#` — the skill
  // trigger everywhere else in a routine — must not open a menu here: a skill is called
  // through a tool step, never through step text.
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask via #valmora_books_mcp");
  await expect(page.getByRole("listbox")).toHaveCount(0);

  // `@` still opens the variable menu, undisturbed by `#` finding nothing.
  await instruction.pressSequentially(" then @order_total");
  await expect(page.getByRole("listbox", { name: "Insert a variable" })).toBeVisible();
  await page.getByRole("option", { name: /Create variable “order_total”/ }).click();

  // The same menu offers what the agent already knows about the visitor. "Current page"
  // places a context chip the step reads — it is not a slot the visitor is asked for, so
  // nothing new appears under Information.
  await instruction.pressSequentially(" on @Current");
  await page.getByRole("option", { name: "Current page", exact: true }).click();
  await expect(instruction.locator('[data-routine-chip="context"]')).toHaveCount(1);
  await expect(instruction.locator('[data-routine-chip="variable"]')).toHaveCount(1);
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  // The `#` text was never converted to a chip: it reads back exactly as typed.
  await expect(documentEditor).toContainText("Ask via #valmora_books_mcp then @order_total on Current page");
});

test("Escape dismisses the @ menu and keeps the step being edited open", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page);

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Menu dismissal");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();

  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask for @");
  await expect(page.getByRole("listbox", { name: "Insert a variable" })).toBeVisible();

  await instruction.press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(instruction).toBeFocused();

  // The text typed so far is kept, and the author carries on typing in the same editor.
  await instruction.pressSequentially("the order number");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();
  await expect(documentEditor).toContainText("Ask for @the order number");
});

// Whether the page's selection covers the element whole, not just part of it.
const isSelectedWhole = (element: Locator) =>
  element.evaluate((node) => window.getSelection()?.containsNode(node, false) ?? false);

test("a variable chip is clickable and selectable, and either selection path removes it as a whole", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Chip selection");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask for @order_total");
  await page.getByRole("option", { name: /Create variable “order_total”/ }).click();

  const chip = instruction.locator('[data-routine-chip="variable"]');
  await expect(chip).toHaveCount(1);

  // A click selects the chip and opens its existing editing affordance in the same action —
  // the caret does not have to be placed on it first.
  await chip.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");

  // The click's selection survives the menu closing: Backspace now acts on the whole selected
  // chip, not a character of the surrounding text.
  await page.keyboard.press("Backspace");
  await expect(chip).toHaveCount(0);
  await expect(instruction).toContainText("Ask for");
  await expect(instruction).not.toContainText("order_total");

  // A second chip, reached by caret instead of a click: Shift+ArrowLeft from just past it
  // extends the selection across it as one unit (Lexical's own decorator-node caret
  // behaviour, not the click path above), and Backspace removes it the same way.
  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).last().click();
  const secondInstruction = documentEditor.getByLabel("Step 2 instruction");
  await secondInstruction.click();
  await secondInstruction.pressSequentially("Then @order_total");
  await page.getByRole("option", { name: "@order_total" }).click();

  const secondChip = secondInstruction.locator('[data-routine-chip="variable"]');
  await expect(secondChip).toHaveCount(1);
  // Picking the option leaves the caret past the space the insertion adds behind the chip, so
  // the line's end is one character beyond the chip: ArrowLeft steps back over that space first.
  // From the end itself, Shift+ArrowLeft selects the space, not the chip.
  await secondInstruction.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(() => isSelectedWhole(secondChip)).toBe(true);
  await page.keyboard.press("Backspace");
  await expect(secondChip).toHaveCount(0);
  await expect(secondInstruction).toContainText("Then");
  await expect(secondInstruction).not.toContainText("order_total");
});

test("double-clicking a variable chip drops it to editable text, and re-resolving round-trips the same persisted slot reference", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Chip re-resolve");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask for @order_total");
  await page.getByRole("option", { name: /Create variable “order_total”/ }).click();

  const chip = instruction.locator('[data-routine-chip="variable"]');
  await expect(chip).toHaveCount(1);

  // A double-click drops the chip back to its raw "@name" text and reopens the typeahead at
  // that position, so a mistyped or abandoned edit resolves as ordinary text — never a
  // broken-looking bound chip.
  await chip.dblclick();
  await expect(chip).toHaveCount(0);
  await expect(page.getByRole("listbox", { name: "Insert a variable" })).toBeVisible();
  await expect(instruction).toContainText("@order_total");

  // Re-picking the same variable from the reopened menu re-resolves it to a bound chip, and
  // the persisted instruction is exactly what it would have been without the round trip.
  await page.getByRole("option", { name: "@order_total" }).click();
  await expect(chip).toHaveCount(1);
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await expect.poll(
    () => routineUpdates.find((update) => update.method === "POST")?.body?.steps?.[0]?.instruction,
    { timeout: 15_000 },
  ).toBe("Ask for {{slot.order_total}} ");
});

test("leaving a chip's raw text unresolved persists as plain step text, not a broken chip", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Chip left unresolved");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask for @order_total");
  await page.getByRole("option", { name: /Create variable “order_total”/ }).click();

  const chip = instruction.locator('[data-routine-chip="variable"]');
  await chip.dblclick();
  await expect(chip).toHaveCount(0);
  await expect(page.getByRole("listbox", { name: "Insert a variable" })).toBeVisible();

  // Walk away from the reopened menu without picking anything — the raw text stays exactly
  // that: text, not a slot reference, so the routine still saves cleanly. The variable it
  // was going to bind stays declared with nothing referencing it, which is a real (and
  // separately surfaced) validation diagnostic, not a save failure or a broken chip.
  await page.keyboard.press("Escape");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await expect.poll(
    () => routineUpdates.find((update) => update.method === "POST")?.body?.steps?.[0]?.instruction,
    { timeout: 15_000 },
  ).toBe("Ask for @order_total ");
  await expect(page.getByRole("status", { name: "Routine has validation issues" })).toBeVisible({ timeout: 15_000 });
});

test("Backspace on an empty step deletes it and focuses the previous step", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Backspace deletes an empty step");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await addChatStep(page, documentEditor, "First step text");

  // A second step, created but left empty — no text, no chips.
  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).last().click();
  const secondInstruction = documentEditor.getByLabel("Step 2 instruction");
  await expect(secondInstruction).toBeVisible();
  await secondInstruction.click();

  await page.keyboard.press("Backspace");

  // The empty step is gone, and typing lands in the previous step's editor, at its end —
  // continuing its sentence rather than overwriting the start of it.
  await expect(documentEditor.getByLabel("Step 2 instruction")).toHaveCount(0);
  const firstInstruction = documentEditor.getByLabel("Step 1 instruction");
  await expect(firstInstruction).toBeVisible();
  await page.keyboard.type(" continued");
  await expect(firstInstruction).toContainText("First step text continued");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await expect.poll(
    () => routineUpdates.find((update) => update.method === "POST")?.body?.steps,
    { timeout: 15_000 },
  ).toMatchObject([{ instruction: "First step text continued" }]);
});

test("Backspace on an empty first step is a no-op — nothing before it to focus", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {});

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("First step Backspace is a no-op");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const firstInstruction = documentEditor.getByLabel("Step 1 instruction");
  await expect(firstInstruction).toBeVisible();
  await firstInstruction.click();

  await page.keyboard.press("Backspace");

  // Still there — an empty first step has no previous step to remove it in favor of.
  await expect(documentEditor.getByLabel("Step 1 instruction")).toBeVisible();
  await expect(documentEditor.getByRole("button", { name: "Add step" })).toBeVisible();
});

test("the gutter's hover trash deletes a step and persists the removal through autosave", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Hover trash deletes a step");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await addChatStep(page, documentEditor, "First step text");
  await addChatStep(page, documentEditor, "Second step text");

  const firstRow = documentEditor.getByRole("button", { name: "Instruction" }).filter({ hasText: "First step text" }).locator("xpath=ancestor::li[1]");
  await firstRow.hover();
  // Disambiguated from the step editor panel's own "Remove step" trash — both can be on
  // screen at once, so the gutter one needs its own name.
  await firstRow.getByRole("button", { name: "Delete step", exact: true }).click();

  await expect(documentEditor).not.toContainText("First step text");
  await expect(documentEditor).toContainText("Second step text");

  await expect.poll(
    () => routineUpdates.find((update) => update.method === "POST")?.body?.steps,
    { timeout: 15_000 },
  ).toMatchObject([{ instruction: "Second step text" }]);
});

const newRoutineUrl = new RegExp(`/agents/${defaultAgentId}/routines/new$`);
const savedRoutineUrl = new RegExp(`/agents/${defaultAgentId}/routines/55555555-[0-9a-f-]+$`);

// Holds every create request until released, so keystrokes land while a new routine's first
// save is in flight. Registered after the dashboard mocks, so it sees each request first and
// then hands it on to them.
const holdRoutineCreates = async (page: Page) => {
  let requests = 0;
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route(
    (url) => url.pathname === `/backend/api/v1/agents/${defaultAgentId}/routines`,
    async (route) => {
      if (route.request().method() === "POST") {
        requests += 1;
        await released;
      }
      await route.fallback();
    },
  );
  return { requests: () => requests, release: () => release() };
};

type HeldAddressMoves = { heldRoutineAddressMoves: () => number; releaseRoutineAddressMoves: () => void };

// Holds the editor's move to a saved routine's address until released. Unheld, the moment
// between a create returning and the route naming the saved routine lasts about one render.
const holdRoutineAddressMove = async (page: Page) => {
  await page.evaluate(() => {
    const history = window.history;
    const replaceState = history.replaceState.bind(history);
    const held: Parameters<History["replaceState"]>[] = [];
    Object.assign(window, {
      heldRoutineAddressMoves: () => held.length,
      releaseRoutineAddressMoves: () => {
        history.replaceState = replaceState;
        for (const move of held.splice(0)) replaceState(...move);
      },
    });
    history.replaceState = (...move) => {
      const url = move[2];
      if (typeof url === "string" && /\/routines\/(?!new\b)/.test(url)) held.push(move);
      else replaceState(...move);
    };
  });
  return {
    requested: () => expect.poll(() => page.evaluate(() => (window as unknown as HeldAddressMoves).heldRoutineAddressMoves())).toBe(1),
    release: () => page.evaluate(() => (window as unknown as HeldAddressMoves).releaseRoutineAddressMoves()),
  };
};

// Opens a new routine with a name and trigger, then its first step's empty instruction, focused:
// one keystroke short of a draft valid enough to save.
const openNewRoutineStep = async (page: Page, name: string) => {
  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await page.getByRole("button", { name: "New routine" }).click();
  await expect(page).toHaveURL(newRoutineUrl);
  await page.getByLabel("Name", { exact: true }).fill(name);

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor opens a conversation.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  return instruction;
};

test("a new routine's first save keeps the step being edited open, focused, and holding every keystroke", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });
  const creates = await holdRoutineCreates(page);
  const instruction = await openNewRoutineStep(page, "Typed across the first save");
  const addressMove = await holdRoutineAddressMove(page);

  // The first keystrokes make the draft valid, which starts the first autosave: a create.
  await instruction.pressSequentially("Greet the visitor.");
  await expect.poll(creates.requests, { timeout: 15_000 }).toBe(1);
  // Typed while the create is in flight.
  await page.keyboard.type(" Ask what they need.");
  creates.release();
  // Typed after the create returns, while the route still names a new routine.
  await addressMove.requested();
  await page.keyboard.type(" Offer help.");
  await expect(page).toHaveURL(newRoutineUrl);
  await addressMove.release();
  await expect(page).toHaveURL(savedRoutineUrl);
  // Typed once the address names the saved routine.
  await page.keyboard.type(" Thank them.");

  const typed = "Greet the visitor. Ask what they need. Offer help. Thank them.";
  await expect(instruction).toBeFocused();
  await expect(instruction).toHaveText(typed);
  // The next autosave updates the routine the first one created, with every keystroke in it.
  await expect.poll(
    () => routineUpdates.filter((update) => update.method === "PATCH").at(-1)?.body?.steps?.[0]?.instruction,
    { timeout: 15_000 },
  ).toBe(typed);
  expect(routineUpdates.filter((update) => update.method === "POST")).toHaveLength(1);

  // The list carries the new routine, and the next new routine starts blank: the keystrokes
  // typed while the route still named a new routine did not write this one back as a draft
  // to recover.
  await page.getByRole("button", { name: "Back to routines" }).click();
  await expect(page.getByRole("button", { name: /^Typed across the first save/ })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("");
  await expect(page.getByRole("article", { name: "Routine document editor" })).not.toContainText("Greet the visitor.");

  // The history entry the first save rewrote opens the saved routine, not a blank new one.
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(savedRoutineUrl);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Typed across the first save");
  await expect(page.getByRole("article", { name: "Routine document editor" })).toContainText(typed);
});

test("saves that start while a new routine's create is in flight update the routine it creates", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  // The page's timers run on Playwright's clock, so the autosave debounce can be made to fire
  // while the create is held, however slow the runner.
  await page.clock.install();
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });
  const creates = await holdRoutineCreates(page);
  const instruction = await openNewRoutineStep(page, "Created once");

  await instruction.pressSequentially("Greet the visitor.");
  await expect.poll(creates.requests, { timeout: 15_000 }).toBe(1);
  // An edit while the create is held, then the whole autosave debounce: the next autosave
  // starts before there is an id to update.
  await page.getByLabel("Name", { exact: true }).fill("Created once, renamed");
  await page.clock.runFor(1_600);
  creates.release();

  await expect(page).toHaveURL(savedRoutineUrl);
  const routineId = new URL(page.url()).pathname.split("/").at(-1);
  // Test flushes any unsaved edit into the routine before leaving for Test Chat.
  await page.getByRole("button", { name: "Test", exact: true }).click();
  await expect(page).not.toHaveURL(/\/routines\//);

  expect(creates.requests()).toBe(1);
  const updates = routineUpdates.filter((update) => update.method === "PATCH");
  expect(updates.map((update) => update.routineId)).toEqual(updates.map(() => routineId));
  expect(updates.at(-1)?.body).toMatchObject({
    name: "Created once, renamed",
    steps: [{ instruction: "Greet the visitor." }],
  });

  // Back on the routine the address names, the edit made during the create is in it.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/routines/${routineId}$`));
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Created once, renamed");
  await expect(page.getByRole("article", { name: "Routine document editor" })).toContainText("Greet the visitor.");
});

test("taking a new routine out of service while its create is in flight reaches the routine it creates", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, { routineUpdates });
  const creates = await holdRoutineCreates(page);
  const instruction = await openNewRoutineStep(page, "Paused during its create");

  await instruction.pressSequentially("Greet the visitor.");
  await expect.poll(creates.requests, { timeout: 15_000 }).toBe(1);
  // A new routine starts live, and its create already carries that.
  await page.getByRole("button", { name: "Disable routine" }).click();
  creates.release();

  await expect(page).toHaveURL(savedRoutineUrl);
  const routineId = new URL(page.url()).pathname.split("/").at(-1);
  await expect.poll(
    () => routineUpdates.filter((update) => update.method === "PATCH" && update.body?.enabled !== undefined),
    { timeout: 15_000 },
  ).toEqual([{ method: "PATCH", routineId, body: { enabled: false } }]);
  await expect(page.getByRole("button", { name: "Enable routine" })).toBeVisible();

  // The header reads back what the server stored.
  await page.reload();
  await expect(page.getByRole("button", { name: "Enable routine" })).toBeVisible();
});

test("reloading an unsaved new routine recovers its draft", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page);

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await page.getByRole("button", { name: "New routine" }).click();
  await expect(page).toHaveURL(new RegExp(`/agents/${defaultAgentId}/routines/new$`));
  // A name alone leaves the draft invalid, so nothing saves it: only recovery can bring it back.
  await page.getByLabel("Name", { exact: true }).fill("Not saved yet");

  await page.reload();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Not saved yet");
  await expect(page).toHaveURL(new RegExp(`/agents/${defaultAgentId}/routines/new$`));
});

test("saves an information field to an attribute the operator picks, for the person, and stops saving it (#1884)", async ({ page }) => {
  const routineUpdates: RoutineMutationFixture[] = [];
  const attribute = (id: string, name: string, valueType: "string" | "number") => ({
    id, workspaceId: "workspace-1", name, description: null, valueType, options: null, trustTier: "unverified" as const,
    sensitivity: "normal" as const, defaultSurfacing: "on_reference" as const, createdAt: "2026-11-24T00:00:00.000Z", updatedAt: "2026-11-24T00:00:00.000Z",
  });
  const enablement = (variableId: string) => ({
    id: `enablement-${variableId}`, agentId: defaultAgentId, variableId, source: "pushed" as const, resolverSkillId: null, maxAgeSeconds: null,
    resolverTimeoutMs: null, surfacing: "on_reference" as const, enabled: true, createdAt: "2026-11-24T00:00:00.000Z", updatedAt: "2026-11-24T00:00:00.000Z",
  });

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {
    routineUpdates,
    contextVariables: [attribute("var-email", "contact_email", "string"), attribute("var-party", "party_size", "number")],
    contextVariableEnablements: [enablement("var-email"), enablement("var-party")],
  });

  await page.goto(`/w/${workspaceKey}/agents/${defaultAgentId}?tab=behavior&anchor=assistant-routines`);
  await expect(page.getByRole("heading", { name: "Routines", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New routine" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Request a callback");

  const documentEditor = page.getByRole("article", { name: "Routine document editor" });
  await documentEditor.getByRole("button", { name: "Starts when", exact: true }).click();
  await documentEditor.getByLabel("Activation trigger", { exact: true }).fill("a visitor wants a callback.");
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();
  await documentEditor.getByRole("button", { name: "Step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Chat" }).click();
  await documentEditor.getByRole("button", { name: "Chat", exact: true }).click();
  const instruction = documentEditor.getByLabel("Step 1 instruction");
  await instruction.click();
  await instruction.pressSequentially("Ask for the @email");
  await page.getByRole("option", { name: /Create variable “email”/ }).click();
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  const savedTo = () => routineUpdates
    .filter((update) => update.method === "POST" || update.method === "PATCH")
    .at(-1)?.body?.slots?.find((slot) => slot.key === "email");

  // A text field is offered the Text attribute only, and saves to the one the operator picks.
  await documentEditor.getByRole("button", { name: "Toggle details", exact: true }).click();
  await documentEditor.getByRole("button", { name: "email", exact: true }).click();
  await documentEditor.getByRole("combobox", { name: "Slot email save to" }).click();
  await expect(page.getByRole("option", { name: "party_size" })).toHaveCount(0);
  await page.getByRole("option", { name: "contact_email" }).click();
  await documentEditor.getByRole("combobox", { name: "Slot email save for" }).click();
  await page.getByRole("option", { name: "The verified person" }).click();
  await documentEditor.getByRole("button", { name: "Done", exact: true }).click();

  await expect(documentEditor.getByRole("button", { name: "email", exact: true })).toContainText("saves to contact_email for the person");
  await expect.poll(() => savedTo()?.saveTo, { timeout: 15_000 }).toEqual({ contextVariable: "contact_email", scope: "person" });

  await page.reload();
  const reloadedEditor = page.getByRole("article", { name: "Routine document editor" });
  await reloadedEditor.getByRole("button", { name: "Toggle details", exact: true }).click();
  await expect(reloadedEditor.getByRole("button", { name: "email", exact: true })).toContainText("saves to contact_email for the person");

  await reloadedEditor.getByRole("button", { name: "email", exact: true }).click();
  await reloadedEditor.getByRole("combobox", { name: "Slot email save to" }).click();
  await page.getByRole("option", { name: "Don't save" }).click();
  await reloadedEditor.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(() => savedTo(), { timeout: 15_000 }).not.toHaveProperty("saveTo");
  await expect(reloadedEditor.getByRole("button", { name: "email", exact: true })).not.toContainText("saves to");
});
