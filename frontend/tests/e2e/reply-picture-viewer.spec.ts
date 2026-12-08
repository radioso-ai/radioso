import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";

import { ask, mockPublicChat, publicToken, type ReplyBlock } from "./reply-blocks-fixtures";

// A reply's picture shown smaller than it is opens in a full-size viewer: fitted to the screen,
// switchable to its real pixels, with the full title, and stepping between the block's pictures.

// The embed test serves its host page through a route, which Chromium treats as a public address.
test.use({ launchOptions: { args: ["--disable-features=LocalNetworkAccessChecks"] } });

const imageBase = "https://app.example/backend/api/v1/public/reply-images";
const posterId = "a1111111-1111-4111-8111-111111111111";
const secondPosterId = "a2222222-2222-4222-8222-222222222222";
const linkedPosterId = "a3333333-3333-4333-8333-333333333333";
const tinyId = "a4444444-4444-4444-8444-444444444444";

const longTitle = "Valley Ridge Walking Routes, autumn edition: the full trail map with distances and huts";

const poster = (imageId: string, alt: string, width = 2048, height = 1448) => ({
  src: `${imageBase}/${imageId}/640`,
  srcSet: `${imageBase}/${imageId}/320 320w, ${imageBase}/${imageId}/640 640w`,
  fullSizeSrc: `${imageBase}/${imageId}/2048`,
  alt,
  width,
  height,
});

const posters: ReplyBlock = {
  type: "item_list",
  id: "block-posters",
  layout: "grid",
  selection: "none",
  caption: "Route posters",
  items: [
    { key: posterId, title: longTitle, image: poster(posterId, "Map of the valley ridge routes"), actions: [] },
    { key: secondPosterId, title: "Hut timetable", image: poster(secondPosterId, "Timetable of the mountain huts"), actions: [] },
    {
      key: tinyId,
      title: "Trail marker",
      image: { src: `${imageBase}/${tinyId}/640`, alt: "A small trail marker", width: 120, height: 90 },
      actions: [],
    },
  ],
};

const legacyPoster: ReplyBlock = {
  type: "item_list",
  id: "block-legacy",
  layout: "grid",
  selection: "none",
  caption: "Older poster",
  items: [{
    key: "a5555555-5555-4555-8555-555555555555",
    title: "Older poster",
    // A picture with no full-size copy: the viewer shows its 640 copy.
    image: { src: `${imageBase}/a5555555-5555-4555-8555-555555555555/640`, alt: "An older poster", width: 2048, height: 1448 },
    actions: [],
  }],
};

const linkedPosters: ReplyBlock = {
  type: "item_list",
  id: "block-linked",
  layout: "carousel",
  selection: "none",
  caption: "Linked posters",
  items: [{
    key: linkedPosterId,
    title: "Ridge Walks poster",
    image: poster(linkedPosterId, "Poster of the ridge walks"),
    actions: [{ type: "open", url: "https://shop.example/posters/ridge-walks" }],
  }],
};

/** A detailed poster: small text and boxes, unreadable as a tile and legible at its real size. */
const posterSvg = (width: number) => {
  const scale = width / 2048;
  const boxes = Array.from({ length: 24 }, (_, index) => {
    const x = 80 + (index % 6) * 320;
    const y = 220 + Math.floor(index / 6) * 270;
    return `<rect x="${x}" y="${y}" width="290" height="230" fill="#e9efe6" stroke="#3f6f5a" stroke-width="3"/>`
      + `<text x="${x + 14}" y="${y + 40}" font-size="26" font-family="sans-serif" fill="#1f2937">Stage ${index + 1} - 14.${index} km</text>`
      + `<text x="${x + 14}" y="${y + 80}" font-size="20" font-family="sans-serif" fill="#4b5563">Hut stop, water, shelter</text>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${Math.round(1448 * scale)}" viewBox="0 0 2048 1448">`
    + `<rect width="2048" height="1448" fill="#f8fafc"/><text x="80" y="120" font-size="80" font-family="sans-serif" fill="#14532d">Valley Ridge Routes</text>${boxes}</svg>`;
};

const servePictures = async (page: Page) => {
  await page.route("**/public/reply-images/**", async (route) => {
    const parts = new URL(route.request().url()).pathname.split("/");
    const width = Number(parts.at(-1));
    const imageId = parts.at(-2);
    await route.fulfill({
      contentType: "image/svg+xml",
      body: imageId === tinyId ? `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="120" height="90" fill="#3f6f5a"/></svg>` : posterSvg(width),
    });
  });
};

const serveShopPages = (context: BrowserContext) =>
  context.route("https://shop.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Poster</title><h1>Poster</h1>" }));

const openChat = async (page: Page, blocks: ReplyBlock[]) => {
  await servePictures(page);
  await mockPublicChat(page, { question: "Show me the posters", answer: "Here are the posters.", blocks });
  await page.goto(`/chat/${publicToken}`);
  await ask(page, "Show me the posters");
  await expect(page.getByText("Here are the posters.")).toBeVisible();
};

test("a large picture opens in a viewer with its full title, zooms to actual size and back, and Esc returns to the tile", async ({ page }) => {
  await openChat(page, [posters]);
  const tile = page.getByRole("button", { name: new RegExp(`Enlarge picture: ${longTitle}`) });
  await tile.click();

  const viewer = page.getByRole("dialog");
  await expect(viewer.getByText(longTitle)).toBeVisible();
  const stage = viewer.getByTestId("picture-viewer-stage");
  await expect(stage).toHaveAttribute("data-zoom", "fit");
  const picture = viewer.getByRole("img", { name: "Map of the valley ridge routes" });
  await expect(picture).toBeVisible();

  await viewer.getByRole("button", { name: "View at actual size" }).click();
  await expect(stage).toHaveAttribute("data-zoom", "actual");
  await expect.poll(async () => (await picture.boundingBox())?.width).toBe(2048);

  await viewer.getByRole("button", { name: "Fit to screen" }).click();
  await expect(stage).toHaveAttribute("data-zoom", "fit");

  // Clicking the picture zooms too, and clicking it again fits it.
  await picture.click();
  await expect(stage).toHaveAttribute("data-zoom", "actual");
  await picture.click();
  await expect(stage).toHaveAttribute("data-zoom", "fit");

  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(tile).toBeFocused();
});

test("the arrow keys step between a block's large pictures, and Open original points at the full-size address", async ({ page }) => {
  await openChat(page, [posters]);
  await page.getByRole("button", { name: /Enlarge picture: Valley Ridge/ }).click();

  const viewer = page.getByRole("dialog");
  // The tiny trail marker is not offered, so the block has two pictures to step through.
  await expect(viewer.getByText("1 / 2")).toBeVisible();
  await expect(viewer.getByRole("link", { name: "Open original" })).toHaveAttribute("href", `${imageBase}/${posterId}/2048`);
  await expect(viewer.getByRole("link", { name: "Open original" })).toHaveAttribute("target", "_blank");

  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByText("2 / 2")).toBeVisible();
  await expect(viewer.getByText("Hut timetable")).toBeVisible();
  await expect(viewer.getByRole("link", { name: "Open original" })).toHaveAttribute("href", `${imageBase}/${secondPosterId}/2048`);

  await page.keyboard.press("ArrowLeft");
  await expect(viewer.getByText("1 / 2")).toBeVisible();

  await viewer.getByRole("button", { name: "Next picture" }).click();
  await expect(viewer.getByText("2 / 2")).toBeVisible();
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toHaveCount(0);
});

test("Esc after stepping to another picture returns focus to that picture's tile", async ({ page }) => {
  await openChat(page, [posters]);
  await page.getByRole("button", { name: /Enlarge picture: Valley Ridge/ }).click();
  const viewer = page.getByRole("dialog");
  await page.keyboard.press("ArrowRight");
  await expect(viewer.getByText("2 / 2")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Enlarge picture: Hut timetable/ })).toBeFocused();
});

test("a picture without a full-size copy opens its src", async ({ page }) => {
  await openChat(page, [legacyPoster]);
  await page.getByRole("button", { name: /Enlarge picture: Older poster/ }).click();
  const viewer = page.getByRole("dialog");
  await expect(viewer.getByRole("img", { name: "An older poster" })).toHaveAttribute("src", /\/a5555555-5555-4555-8555-555555555555\/640$/);
  await expect(viewer.getByRole("link", { name: "Open original" })).toHaveAttribute("href", /\/640$/);
});

test("a picture no larger than its tile has no viewer button", async ({ page }) => {
  await openChat(page, [posters]);
  const gallery = page.getByRole("list", { name: "Route posters" });
  await expect(gallery.getByRole("img", { name: "A small trail marker" })).toBeVisible();
  await expect(gallery.getByRole("button", { name: /Enlarge picture/ })).toHaveCount(2);
  await expect(gallery.getByRole("button", { name: /Trail marker/ })).toHaveCount(0);
});

test("a linked card opens its page from the title and its picture opens the viewer", async ({ page, context }) => {
  await serveShopPages(context);
  await openChat(page, [linkedPosters]);
  const cards = page.getByRole("list", { name: "Linked posters" });
  await expect(cards.getByRole("button", { name: /Enlarge picture: Ridge Walks poster/ })).toBeVisible();

  const opened = page.waitForEvent("popup");
  await cards.getByText("Ridge Walks poster", { exact: true }).click();
  const shopPage = await opened;
  await shopPage.waitForLoadState();
  expect(shopPage.url()).toBe("https://shop.example/posters/ridge-walks");
  await shopPage.close();

  await cards.getByRole("button", { name: /Enlarge picture/ }).click();
  await expect(page.getByRole("dialog").getByText("Ridge Walks poster")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a picture opens full screen and closes again", async ({ page }) => {
    await openChat(page, [posters]);
    await page.getByRole("button", { name: /Enlarge picture: Valley Ridge/ }).tap();
    const viewer = page.getByRole("dialog");
    await expect(viewer.getByText(longTitle)).toBeVisible();
    await expect(viewer.getByRole("button", { name: "View at actual size" })).toBeVisible();
    await viewer.getByRole("button", { name: "Close" }).tap();
    await expect(viewer).toHaveCount(0);
  });
});

test.describe("in the website embed", () => {
  const fulfillJson = (route: Route, body: unknown) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

  test("keys pressed in the viewer do not reach the composer", async ({ page }) => {
    await page.route("**/backend/api/v1/**", (route) => route.fulfill({ status: 204, body: "" }));
    await servePictures(page);
    await mockPublicChat(page, { question: "Show me the posters", answer: "Here are the posters.", blocks: [posters] });
    await page.route("**/api/embed/config/**", (route) => fulfillJson(route, {}));
    await page.route("**/api/embed/session/**", (route) => fulfillJson(route, {
      workspaceName: "Trail Books", agentId: "agent-1", agentName: "Wren", assistantLinkUtmEnabled: false,
      citationDisplayEnabled: true, publicChatToken: publicToken, publicSessionId: "11111111-1111-4111-8111-111111111111",
      publicSessionToken: "public-session-token", resumeToken: "resume-token", assistantBootstrapActive: false,
      expiresAt: new Date(Date.now() + 600_000).toISOString(), resumeExpiresAt: new Date(Date.now() + 600_000).toISOString(),
    }));
    await page.route((url) => url.pathname === "/embed-test", async (route) => {
      const response = await route.fetch();
      const headers = Object.fromEntries(Object.entries(response.headers())
        .filter(([name]) => name !== "content-security-policy" && name !== "permissions-policy"));
      await route.fulfill({ response, headers });
    });
    const host = new URL(test.info().project.use.baseURL!);
    const appHost = new URL(host);
    appHost.hostname = "localhost";
    await page.goto(`${host.origin}/embed-test?token=${publicToken}&appOrigin=${encodeURIComponent(appHost.origin)}`);
    await page.locator(".radioso-launcher").click();
    const frame = page.frameLocator('iframe[src*="/embed-frame"]');
    const composer = frame.getByRole("textbox");
    await composer.fill("Show me the posters");
    await frame.getByRole("button", { name: "Send message" }).click();

    await frame.getByRole("button", { name: /Enlarge picture: Valley Ridge/ }).click();
    const viewer = frame.getByRole("dialog");
    await viewer.getByRole("img", { name: "Map of the valley ridge routes" }).click();
    await expect(viewer.getByTestId("picture-viewer-stage")).toHaveAttribute("data-zoom", "actual");
    await expect(viewer.getByTestId("picture-viewer-stage")).toBeFocused();

    await page.keyboard.press("Space");
    await page.keyboard.type("hello");
    await frame.getByRole("button", { name: "Close" }).click();
    await expect(composer).toHaveValue("");
  });
});
