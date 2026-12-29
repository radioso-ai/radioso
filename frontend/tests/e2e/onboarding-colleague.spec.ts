import { expect, test, type Page } from "@playwright/test";

import { nowIso, workspaceKey } from "./dashboard-fixtures";
import { manyPagesPdf } from "./fixtures/sample-pdf";
import {
  createWorld,
  firstAnswerCard,
  installOnboardingMocks,
  nextId,
  outcomes,
  pollNow,
  questionCard,
  rayMessage,
  sourcesCard,
  type OnboardingWorld,
} from "./onboarding-fixtures";

const fileSource = (documentId: string, title: string, status: "processing" | "ready" | "failed", failure: string | null = null) => ({
  id: `source-${documentId}`,
  kind: "file",
  submittedAt: nowIso,
  beforeFirstQuestion: true,
  state: status === "ready" ? "read" : status === "failed" ? "failed" : "reading",
  website: null,
  document: { documentId, title, status, failure },
});

const websiteSource = (site: { state: string; pagesReady: number; pagesKnown: number; rankedUrls: string[] | null }) => ({
  id: "source-site",
  kind: "website",
  submittedAt: nowIso,
  beforeFirstQuestion: true,
  state: site.state,
  website: { url: "https://stillwater.example", crawlJobId: nextId(), limitedByPlan: false, ...site },
  document: null,
});

const settle = (world: OnboardingWorld, key: string, value: unknown) => {
  world.brief.slots = [...world.brief.slots.filter((slot) => slot.key !== key), { key, status: "settled", origin: "operator", value, sourceRef: null, updatedAt: nowIso }];
};

/** Polls until the view shows what a background step wrote: the sync and the head read both wake on focus. */
const pollUntilVisible = async (page: Page, selector: string) => {
  await expect(async () => {
    await pollNow(page);
    await expect(page.locator(selector).first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
};

test("upload first: files become the first source, a scanned PDF shows its rail, and the first answer arrives by the polled head", async ({ page }) => {
  const world = createWorld();
  // Ray's opening line is written by a background job after the brief starts, so it reaches the
  // thread through the polled head rather than through a turn.
  world.onHead = (current) => {
    if (current.messages.length === 0) current.messages.push(rayMessage("Hi, I'm Ray. Give me something to read about the retreat.", [sourcesCard()]));
  };
  world.onTurn = (turn, current) => {
    const answer = turn.cardAnswer?.answer ?? {};
    if (Array.isArray(answer.documentIds)) {
      const [brochure, scan] = current.imports;
      current.brief.sources = [fileSource(brochure.documentId, "brochure.pdf", "processing"), fileSource(scan.documentId, "scan.pdf", "processing")];
      current.brief.outcomes = outcomes({ material_read: ["in_progress", { kind: "processing_file", documentId: brochure.documentId }] });
      current.brief.waiting = [{ kind: "source", sourceId: `source-${brochure.documentId}` }];
      return { reply: "Reading both. Which question are you most tired of answering?", cards: [questionCard("first_question", ["Where do I park?", "Is there a shuttle from the station?"])] };
    }
    if (typeof answer.chip === "number") {
      settle(current, "first_question", { text: answer.text });
      current.brief.firstAnswer = { state: "waiting", waitingFor: [{ kind: "document", documentId: current.imports[0].documentId }] };
      return { reply: "Your assistant will try that once brochure.pdf is read." };
    }
    return { reply: "Noted." };
  };
  // The workers finish: the brochure is read, the scan has no text layer, and the first answer is posted.
  world.onSync = (current) => {
    if (current.brief.slots.length === 0 || current.brief.firstAnswer.state === "answered") return;
    const [brochure, scan] = current.imports;
    current.brief.sources = [fileSource(brochure.documentId, "brochure.pdf", "ready"), fileSource(scan.documentId, "scan.pdf", "failed", "empty_content")];
    current.brief.outcomes = outcomes({ material_read: ["done", null] });
    current.brief.firstAnswer = { state: "answered" };
    current.brief.waiting = [];
    current.messages.push(rayMessage("Your assistant answered from brochure.pdf. scan.pdf has no text I could read.", [firstAnswerCard({
      question: "Where do I park?",
      answer: "Guests park for free in the lot behind the main house.",
      cited: [{ documentId: brochure.documentId, title: "brochure.pdf", url: null, page: 6, readPosition: null }],
      readSoFar: { pages: 0, files: 1 },
    })]));
  };
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  await pollUntilVisible(page, '[data-card-type="sources"]');
  expect(world.startRequests).toHaveLength(1);

  const sources = page.locator('[data-card-type="sources"]');
  const chooser = page.waitForEvent("filechooser");
  await sources.getByRole("button", { name: "Upload files" }).click();
  await (await chooser).setFiles([
    { name: "brochure.pdf", mimeType: "application/pdf", buffer: manyPagesPdf(2) },
    { name: "scan.pdf", mimeType: "application/pdf", buffer: manyPagesPdf(1) },
  ]);

  const question = page.locator('[data-card-type="question"]');
  await expect(question).toBeVisible();
  expect(world.imports.map((item) => item.fileName)).toEqual(["brochure.pdf", "scan.pdf"]);
  expect(world.turns[0].cardAnswer?.answer).toEqual({ documentIds: world.imports.map((item) => item.documentId) });
  // The answered card collapses to its receipt: no upload control is left to click.
  await expect(sources.getByRole("button", { name: "Upload files" })).toHaveCount(0);

  await question.getByRole("button", { name: "Where do I park?" }).click();
  await expect.poll(() => world.turns.length).toBe(2);
  expect(world.turns[1].cardAnswer?.answer).toEqual({ chip: 0, text: "Where do I park?" });

  await pollUntilVisible(page, '[data-card-type="first_answer"]');
  await expect(page.locator('[data-source-kind="file"][data-source-state="failed"]')).toHaveCount(1);
  await expect(page.locator('[data-outcome="material_read"]')).toContainText("Done");

  const firstAnswer = page.locator('[data-card-type="first_answer"]');
  await firstAnswer.getByRole("button", { name: "That's right" }).click();
  await expect.poll(() => world.turns.length).toBe(3);
  expect(world.turns[2].cardAnswer?.answer).toEqual({ verdict: "right" });
  await expect(firstAnswer.getByRole("button", { name: "That's right" })).toHaveCount(0);
});

test("page not read yet: Ray keeps the interview going while the pages for the question are read, and the answer follows", async ({ page }) => {
  const rankedUrls = ["https://stillwater.example/getting-here", "https://stillwater.example/parking", "https://stillwater.example/faq"];
  const world = createWorld();
  world.messages.push(rayMessage("Hi, I'm Ray. Give me something to read about the retreat.", [sourcesCard()]));
  world.onTurn = (turn, current) => {
    if (typeof turn.cardAnswer?.answer.url === "string") {
      current.brief.sources = [websiteSource({ state: "waiting_to_start", pagesReady: 0, pagesKnown: 0, rankedUrls: null })];
      current.brief.outcomes = outcomes({ material_read: ["in_progress", { kind: "reading", pagesReady: 0, pagesKnown: 0 }] });
      current.brief.waiting = [{ kind: "source", sourceId: "source-site" }];
      return { reply: "Reading stillwater.example. Which question are you most tired of answering?", cards: [questionCard("first_question", [])] };
    }
    settle(current, "first_question", { text: turn.message });
    current.brief.sources = [websiteSource({ state: "reading", pagesReady: 5, pagesKnown: 41, rankedUrls })];
    current.brief.firstAnswer = { state: "waiting", waitingFor: [{ kind: "ranked_pages", sourceId: "source-site", pending: 2 }] };
    current.brief.waiting = [{ kind: "source", sourceId: "source-site" }, { kind: "first_answer" }];
    return { reply: "Two of the pages about getting here are not read yet. Your assistant will answer once they are." };
  };
  let pagesRead = false;
  world.onSync = (current) => {
    if (!pagesRead) return;
    current.brief.sources = [websiteSource({ state: "reading", pagesReady: 12, pagesKnown: 41, rankedUrls })];
    current.brief.firstAnswer = { state: "answered" };
    current.brief.waiting = [{ kind: "source", sourceId: "source-site" }];
    if (current.messages.some((message) => ((message.cards as Array<{ cardType: string }> | undefined) ?? []).some((card) => card.cardType === "first_answer"))) return;
    current.messages.push(rayMessage("Your assistant answered from the pages it read first.", [firstAnswerCard({
      question: "Parking. And whether there's a shuttle from the station.",
      answer: "There is free parking behind the main house, and a shuttle meets the 4 pm train.",
      cited: [{ documentId: nextId(), title: "Getting here", url: rankedUrls[0], page: null, readPosition: { position: 2, of: 41 } }],
      readSoFar: { pages: 12, files: 0 },
      stillReading: true,
    })]));
  };
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const sources = page.locator('[data-card-type="sources"]');
  await sources.getByRole("textbox").fill("stillwater.example");
  await sources.getByRole("textbox").press("Enter");
  await expect(page.locator('[data-card-type="question"]')).toBeVisible();
  expect(world.turns[0].cardAnswer?.answer).toEqual({ url: "stillwater.example" });

  // Typed words go through the composer, not the card.
  const composer = page.getByRole("textbox", { name: "Message Ray" });
  await composer.fill("Parking. And whether there's a shuttle from the station.");
  await composer.press("Enter");
  await expect.poll(() => world.turns.length).toBe(2);
  expect(world.turns[1].cardAnswer).toBeUndefined();

  await pollUntilVisible(page, '[data-reading="ranked_pages_pending"]');
  await expect(page.locator('[data-card-type="first_answer"]')).toHaveCount(0);
  await expect(composer).toBeEditable();

  pagesRead = true;
  await pollUntilVisible(page, '[data-card-type="first_answer"]');
  await expect(page.locator('[data-reading="ranked_pages_pending"]')).toHaveCount(0);

  const firstAnswer = page.locator('[data-card-type="first_answer"]');
  await firstAnswer.getByRole("button", { name: "Not quite" }).click();
  await firstAnswer.getByRole("textbox").fill("The shuttle only runs on Fridays.");
  await firstAnswer.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => world.turns.length).toBe(3);
  expect(world.turns[2].cardAnswer?.answer).toEqual({ verdict: "not_quite", correction: "The shuttle only runs on Fridays." });
});

test("a question the material does not cover: the first answer card says why it could not answer, not only that no page was cited", async ({ page }) => {
  const world = createWorld();
  world.messages.push(rayMessage("Your assistant could not answer that from what it has read.", [firstAnswerCard({
    question: "Is there a shuttle from the station?",
    answer: "I could not find that in the material I have.",
    cited: [],
    why: "not_in_material",
    readSoFar: { pages: 12, files: 0 },
  })]));
  await installOnboardingMocks(page, world);

  await page.goto(`/w/${workspaceKey}/onboarding`);
  const firstAnswer = page.locator('[data-card-type="first_answer"]');
  await expect(firstAnswer.locator('[data-answer-why="not_in_material"]')).toHaveText("Nothing in your material covers this.");
  await expect(firstAnswer.getByText("No page was cited.")).toHaveCount(0);
});

test.describe("in German", () => {
  test.use({ locale: "de-DE" });

  test("pasted text becomes the first source and a skipped question is sent as a skip", async ({ page }) => {
    const world = createWorld();
    world.messages.push(rayMessage("Hallo, ich bin Ray.", [sourcesCard()]));
    world.onTurn = (turn, current) => {
      if (typeof turn.cardAnswer?.answer.text === "string") {
        current.brief.sources = [{ id: "source-text", kind: "text", submittedAt: nowIso, beforeFirstQuestion: true, state: "reading", website: null, document: { documentId: nextId(), title: "Hausordnung", status: "processing", failure: null } }];
        return { reply: "Danke. Welche Frage beantworten Sie am häufigsten?", cards: [questionCard("first_question", ["Wann ist der Check-in?"])] };
      }
      return { reply: "Gut, dann weiter." };
    };
    await installOnboardingMocks(page, world);

    await page.goto(`/w/${workspaceKey}/onboarding`);
    const sources = page.locator('[data-card-type="sources"]');
    await expect(sources).toBeVisible();
    expect(world.startRequests[0]).toEqual({ operatorLanguage: "de-DE" });

    await sources.getByRole("button", { name: "Text einfügen" }).click();
    await sources.getByRole("textbox", { name: "Titel (optional)" }).fill("Hausordnung");
    await sources.getByRole("textbox", { name: "Text hier einfügen" }).fill("Check-in ab 15 Uhr. Parken hinter dem Haupthaus.");
    await sources.getByRole("button", { name: "Text hinzufügen" }).click();
    await expect.poll(() => world.turns.length).toBe(1);
    expect(world.turns[0].cardAnswer?.answer).toEqual({ text: "Check-in ab 15 Uhr. Parken hinter dem Haupthaus.", title: "Hausordnung" });

    const question = page.locator('[data-card-type="question"]');
    await question.getByRole("button", { name: "Überspringen" }).click();
    await expect.poll(() => world.turns.length).toBe(2);
    expect(world.turns[1].cardAnswer?.answer).toEqual({ skip: true });
  });
});
