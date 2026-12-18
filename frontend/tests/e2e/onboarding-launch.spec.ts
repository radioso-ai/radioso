import { expect, test, type Page } from "@playwright/test";

import { nowIso, workspaceKey } from "./dashboard-fixtures";
import {
  bundleMessage,
  createWorld,
  firstConversationCard,
  goLiveCard,
  installOnboardingMocks,
  nameCard,
  nextId,
  outcomes,
  pollNow,
  questionCard,
  rayMessage,
  voiceCard,
  type OnboardingWorld,
} from "./onboarding-fixtures";

const signedBrief = (world: OnboardingWorld) => {
  Object.assign(world.brief, { signed: true, version: 5 });
  world.brief.outcomes = outcomes({ job_description_signed: ["done", null] });
  world.brief.slots = [{ key: "name", status: "settled", origin: "operator_choice", value: { text: "Mira" }, sourceRef: null, updatedAt: nowIso }];
};

/** What the workers do once the description is signed: Ray's go-live line and card arrive on the thread. */
const signing = (world: OnboardingWorld) => {
  world.onApply = (_id, body) => {
    world.signedWith = body;
    signedBrief(world);
    world.messages.push(rayMessage("Signed. Nothing is live yet. When you are ready, go live.", [goLiveCard()]));
    return { status: "applied", appliedRef: { briefId: "brief" } };
  };
};

const pollUntilVisible = async (page: Page, selector: string) => {
  await expect(async () => {
    await pollNow(page);
    await expect(page.locator(selector).first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
};

test("sign the job description with a rule left out, go live, and say whose first conversation it was", async ({ page }) => {
  const world = createWorld();
  signing(world);
  world.messages.push(bundleMessage(world));
  world.onTurn = (turn, current) => {
    if (turn.cardAnswer?.answer.published === true) return { reply: "Open the link on your phone and ask for something that needs a person." };
    if (turn.cardAnswer?.answer.by) {
      Object.assign(current.brief, { setupCompleted: true });
      current.brief.outcomes = outcomes({ job_description_signed: ["done", null], hand_off_tested: ["done", null], live: ["done", null], first_conversation: ["done", null] });
      return { reply: "That is all of it. Mira is answering." };
    }
    return { reply: "Noted." };
  };
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const description = page.locator('[data-job-description="open"]');
  await expect(description).toBeVisible();
  // Nothing is published, so the card says guests see nothing yet; the fixed items cannot be unticked.
  await expect(description).toContainText("Nothing changes for guests until you go live.");
  await expect(description.getByRole("checkbox")).toHaveCount(4);
  await expect(description.locator('[data-item-kind="ai_disclosure"]')).toContainText("Says it is an AI assistant");
  await description.getByRole("checkbox", { name: "Include: Never promise a room is free" }).uncheck();
  await description.getByRole("button", { name: "Show exact text" }).click();
  await expect(description.getByText("Welcome to Stillwater! How can I help?")).toHaveCount(2);

  await description.getByRole("button", { name: "Sign off" }).click();
  await expect.poll(() => world.signedWith).toEqual({ excludedItemKeys: ["rule-2"] });
  await expect(page.locator('[data-outcome="job_description_signed"]')).toContainText("Done", { timeout: 15_000 });

  // Go live: the card lists what guests get, and the click publishes first and turns the link on after.
  await pollUntilVisible(page, '[data-card-type="go_live"]');
  const goLive = page.locator('[data-card-type="go_live"]');
  await expect(goLive).toContainText("2 rules it never breaks");
  await expect(goLive).toContainText("The routine Take a booking request");
  await goLive.getByRole("button", { name: "Go live" }).click();
  await expect(goLive.locator("[data-chat-link]")).toBeVisible();
  expect(world.agentCalls).toEqual(["candidate", "publish", "link"]);
  await expect(goLive.getByText("/chat/public-token")).toBeVisible();
  await expect(goLive.getByRole("button", { name: "Copy link" })).toBeVisible();
  await expect(goLive.getByRole("img", { name: "QR code for the chat link" })).toBeVisible();

  // The click's answer reaches Ray without the link.
  await expect.poll(() => world.turns.length).toBe(1);
  expect(world.turns[0].cardAnswer?.answer).toEqual({ published: true, linkEnabled: true });
  expect(JSON.stringify(world.turns)).not.toContain("/chat/");
  // The link stays on the card after the answer.
  await expect(goLive.locator("[data-chat-link]")).toBeVisible();

  // A guest uses the link; the first-conversation card reports the hand-off and asks whose it was.
  world.messages.push(rayMessage("Someone just used your link.", [firstConversationCard({ kind: "mail_not_sent", reason: null })]));
  await pollUntilVisible(page, '[data-card-type="first_conversation"]');
  const first = page.locator('[data-card-type="first_conversation"]');
  await expect(first).toContainText("Notice recorded, not sent: this server has no mail set up");
  await expect(first.getByRole("link", { name: "How to set up mail" })).toHaveAttribute("href", /\/operators\/mail-setup$/u);
  await first.getByRole("button", { name: "That was me" }).click();
  await expect.poll(() => world.turns.length).toBe(2);
  expect(world.turns[1].cardAnswer?.answer).toEqual({ by: "operator" });

  // Setup is complete: the plan collapses to one green light.
  await expect(page.getByRole("status").filter({ hasText: "Mira is answering" })).toBeVisible();
  await expect(page.locator("#onboarding-plan-panel")).toHaveCount(0);
});

test("a publish that is refused leaves the link off, and a link that fails is retried alone", async ({ page }) => {
  const world = createWorld();
  signedBrief(world);
  world.messages.push(rayMessage("Ready to go live.", [goLiveCard()]));
  world.onTurn = () => ({ reply: "Open the link on your phone." });
  let publishRefusals = 1;
  let linkRefusals = 1;
  world.refuseAgentCall = (call) => {
    if (call === "publish" && publishRefusals-- > 0) return 500;
    if (call === "link" && linkRefusals-- > 0) return 500;
    return null;
  };
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const goLive = page.locator('[data-card-type="go_live"]');
  await goLive.getByRole("button", { name: "Go live" }).click();
  await expect(goLive.getByRole("alert")).toContainText("Publishing did not go through. Nothing is live.");
  expect(world.agentCalls).toEqual(["candidate", "publish"]);
  expect(world.turns).toHaveLength(0);

  await goLive.getByRole("button", { name: "Go live" }).click();
  await expect(goLive.getByRole("alert")).toContainText("Published, but the chat link did not turn on.");
  // The retry replays the publication the first click made: no second candidate.
  expect(world.agentCalls).toEqual(["candidate", "publish", "publish", "link"]);
  expect(world.turns).toHaveLength(0);

  // Only the link is tried again.
  await goLive.getByRole("button", { name: "Turn the link on" }).click();
  await expect(goLive.locator("[data-chat-link]")).toBeVisible();
  expect(world.agentCalls.slice(4)).toEqual(["link"]);
  await expect.poll(() => world.turns.length).toBe(1);
  expect(world.turns[0].cardAnswer?.answer).toEqual({ published: true, linkEnabled: true });
});

test("a publish whose response was lost goes on to the link instead of saying nothing is live", async ({ page }) => {
  const world = createWorld();
  signedBrief(world);
  world.messages.push(rayMessage("Ready to go live.", [goLiveCard()]));
  world.losePublishResponse = true;
  world.onTurn = () => ({ reply: "Open the link on your phone." });
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const goLive = page.locator('[data-card-type="go_live"]');
  await goLive.getByRole("button", { name: "Go live" }).click();
  await expect(goLive.locator("[data-chat-link]")).toBeVisible();
  expect(world.agentCalls).toEqual(["candidate", "publish", "link"]);
  await expect.poll(() => world.turns.length).toBe(1);
});

test("an agent that is live already shows its link, not a Go live button", async ({ page }) => {
  const world = createWorld();
  signedBrief(world);
  world.published = true;
  world.messages.push(rayMessage("You are live.", [goLiveCard({ published: true, publicDoor: true })]));
  await installOnboardingMocks(page, world, { chatLinkOn: true });

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const goLive = page.locator('[data-card-type="go_live"]');
  await expect(goLive.locator("[data-chat-link]")).toBeVisible();
  await expect(goLive.getByRole("button", { name: "Go live" })).toHaveCount(0);
  expect(world.agentCalls).toEqual([]);
});

test("with the link switch off, going live publishes and leaves the link alone", async ({ page }) => {
  const world = createWorld();
  signedBrief(world);
  world.messages.push(rayMessage("Ready to go live.", [goLiveCard()]));
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const goLive = page.locator('[data-card-type="go_live"]');
  await goLive.getByRole("switch", { name: /Turn the chat link on/u }).click();
  await goLive.getByRole("button", { name: "Go live" }).click();
  await expect.poll(() => world.turns.length).toBe(1);
  expect(world.agentCalls).toEqual(["candidate", "publish"]);
  expect(world.turns[0].cardAnswer?.answer).toEqual({ published: true, linkEnabled: false });
  await expect(goLive).toContainText("The chat link is off.");
});

test("a job description that changed since it was drafted says so and offers no signing", async ({ page }) => {
  const world = createWorld();
  world.messages.push(bundleMessage(world, { currentVersionMatches: false }));
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const description = page.locator('[data-job-description="open"]');
  await expect(description.getByRole("alert")).toContainText("This changed since it was drafted. Ask Ray to draft it again.");
  await expect(description.getByRole("button", { name: "Sign off" })).toHaveCount(0);
});

test("the voice and the name are chosen on their cards, and a stale signing names what moved", async ({ page }) => {
  const world = createWorld();
  world.messages.push(rayMessage("Here are three voices.", [voiceCard()]), rayMessage("And three names.", [nameCard()]), bundleMessage(world));
  world.onApply = () => ({ status: "stale", reason: "brief_changed" });
  world.onTurn = () => ({ reply: "Noted." });
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const voice = page.locator('[data-card-type="voice"]');
  await voice.getByRole("textbox", { name: "Adjust this voice" }).fill("a little shorter");
  await voice.locator('[data-voice-index="1"]').getByRole("button", { name: "Use this voice" }).click();
  await expect.poll(() => world.turns.length).toBe(1);
  expect(world.turns[0].cardAnswer?.answer).toEqual({ index: 1, adjustment: "a little shorter" });

  const name = page.locator('[data-card-type="name"]');
  await name.getByRole("textbox", { name: "A name of your own" }).fill("Juniper Hall");
  await name.getByRole("button", { name: "Use this name" }).click();
  await expect.poll(() => world.turns.length).toBe(2);
  expect(world.turns[1].cardAnswer?.answer).toEqual({ name: "Juniper Hall", how: "typed" });

  await page.locator('[data-job-description="open"]').getByRole("button", { name: "Sign off" }).click();
  await expect(page.locator('[data-job-description="open"]').getByRole("alert")).toContainText("Your answers changed since it was drafted.");
});

test("an answered question card offers no controls, typed live or after a reload", async ({ page }) => {
  const world = createWorld();
  const question = questionCard("procedure", ["Collect the dates and email, then send them to the desk"]);
  world.messages.push(rayMessage("What should happen when a guest wants a room?", [question]));
  world.onTurn = (turn, current) => {
    // Typed words answer the brief's question without answering the card.
    current.brief.slots = [{ key: "procedure", status: "settled", origin: "operator", value: { text: turn.message }, sourceRef: null, updatedAt: nowIso }];
    current.brief.version = 2;
    return { reply: "Recorded." };
  };
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const card = page.locator('[data-card-type="question"]');
  await expect(card.getByRole("button", { name: "Skip" })).toBeVisible();
  const composer = page.getByRole("textbox", { name: "Message Ray" });
  await composer.fill("Take the dates and send them to the front desk.");
  await composer.press("Enter");
  await expect.poll(() => world.turns.length).toBe(1);
  await expect(card.getByRole("button", { name: "Skip" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Collect the dates and email, then send them to the desk" })).toHaveCount(0);

  // After a reload the server presents the card as settled.
  Object.assign(question.data, { status: "settled" });
  await page.reload();
  await expect(page.getByRole("main").getByText("Recorded.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Skip" })).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the open plan panel scrolls to the last line of the reading strip", async ({ page }) => {
    const world = createWorld();
    world.brief.sources = [{
      id: "source-site",
      kind: "website",
      submittedAt: nowIso,
      beforeFirstQuestion: true,
      state: "reading",
      website: { url: "https://stillwater.example", crawlJobId: nextId(), pagesReady: 9, pagesKnown: 41, limitedByPlan: false, rankedUrls: ["https://stillwater.example/getting-here", "https://stillwater.example/parking", "https://stillwater.example/faq"] },
      document: null,
    }];
    world.brief.outcomes = outcomes({ material_read: ["in_progress", { kind: "reading", pagesReady: 9, pagesKnown: 41 }] });
    world.messages.push(rayMessage("Reading.", []));
    await installOnboardingMocks(page, world);

    await page.goto(`/w/${workspaceKey}/onboarding`);
    await page.getByRole("button", { name: "Show setup" }).click();
    const panel = page.locator("#onboarding-plan-panel");
    await expect(panel).toBeVisible();
    // More lies below the panel's edge, so the panel says so; scrolled to the end it does not.
    await expect(panel).toHaveAttribute("data-more-below", "true");
    await panel.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(panel).toHaveAttribute("data-more-below", "false");
    const lastPage = panel.getByText("/faq");
    await expect(lastPage).toBeVisible();
    const [panelBox, lineBox] = [await panel.boundingBox(), await lastPage.boundingBox()];
    expect(lineBox!.y + lineBox!.height).toBeLessThanOrEqual(panelBox!.y + panelBox!.height);
  });
});

test.describe("in German", () => {
  test.use({ locale: "de-DE" });

  test("the cards that close the interview speak German", async ({ page }) => {
    const world = createWorld();
    signedBrief(world);
    world.messages.push(rayMessage("Bereit.", [goLiveCard()]), rayMessage("Jemand hat den Link benutzt.", [firstConversationCard({ kind: "notice_refused", reason: "skipped_cap" })]));
    await installOnboardingMocks(page, world);

    await page.goto(`/w/${workspaceKey}/onboarding`);
    await expect(page.locator('[data-card-type="go_live"]').getByRole("button", { name: "Live gehen" })).toBeVisible();
    const first = page.locator('[data-card-type="first_conversation"]');
    await expect(first).toContainText("Nachricht nicht gesendet: das Limit für Nachrichten ist erreicht");
    await expect(first.getByRole("button", { name: "Das war ich" })).toBeVisible();
  });
});
