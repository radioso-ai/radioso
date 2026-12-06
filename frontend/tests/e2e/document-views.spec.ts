import { expect, test, type Page } from "@playwright/test";

import { installDashboardApiMocks, nowIso, seedDashboardStorage, workspaceKey } from "./dashboard-fixtures";
import { festivalProgrammePdf, jpxPicturePdf, manyPagesPdf } from "./fixtures/sample-pdf";

// A PDF document opens on the file as uploaded and switches to what the agent reads, page by page.
// Other documents show what the agent reads only. Pictures sit in one strip that opens a viewer.

// A 1x1 GIF the browser decodes, served as the stored copy of a picture.
const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=", "base64");
const heroId = "5b1f0c2e-7a3d-4e8b-9c61-2d4f6a8b0c13";
const mapId = "8e2a4c6d-1b3f-4d5e-a7c9-0f1e2d3c4b5a";
const heroSrc = `https://agents.example/backend/api/v1/public/reply-images/${heroId}/640`;
const mapSrc = `https://agents.example/backend/api/v1/public/reply-images/${mapId}/640`;

const pdfDocument = {
  id: "pdf-1",
  title: "Lakeside Walking Festival",
  status: "processed",
  ragStatus: "processed",
  createdAt: nowIso,
  updatedAt: nowIso,
  metadata: {},
  sourceKind: "uploaded_file",
  sourceId: "11111111-1111-4111-8111-111111111111",
  sourceFilename: "festival-programme.pdf",
  content: "Lakeside Walking Festival Contents Welcome Guided walks",
  original: { filename: "festival-programme.pdf", sizeBytes: 2048, kind: "pdf" },
  images: [
    {
      id: heroId, role: "inline", status: "stored", alt: "Lake at dawn", caption: null, width: 1200, height: 800,
      sourceUrl: "https://cdn.example/lake.jpg", siteWide: false, pageNumber: 1, src: heroSrc, srcSet: `${heroSrc} 640w`,
    },
    {
      id: mapId, role: "inline", status: "stored", alt: "Route map", caption: null, width: 1200, height: 800,
      sourceUrl: "https://cdn.example/map.jpg", siteWide: false, pageNumber: 3, src: mapSrc, srcSet: `${mapSrc} 640w`,
    },
  ],
};

const contentsText = "Contents\nWelcome ........ 1\nGuided walks ........ 2\nTimetable ........ 2";

const reading = {
  documentId: pdfDocument.id,
  pages: [
    {
      pageNumber: 1,
      sections: [
        { kind: "text", text: contentsText },
        { kind: "picture", imageId: heroId },
      ],
    },
    {
      pageNumber: 2,
      sections: [
        {
          kind: "table",
          description: "",
          markdown: "| Walk | Start | Distance |\n| --- | --- | --- |\n| Heron Point | 09:30 | 6 km |\n| Birch Hollow | 11:00 | 9 km |",
        },
        { kind: "figure", description: "A sketch of the route.", markdown: "Route sketch\nHeron Point\nBirch Hollow\nLake shore" },
      ],
    },
  ],
};

const openDocument = async (
  page: Page,
  document: { id: string } & Record<string, unknown>,
  documentReading: unknown = reading,
  pdf: Buffer = festivalProgrammePdf(),
) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {
    documentList: { documents: [document], total: 1, nextCursor: null, hasMore: false },
    documentDetails: { [document.id]: document },
  });
  for (const src of [heroSrc, mapSrc]) {
    await page.route(src, (route) => route.fulfill({ status: 200, contentType: "image/gif", body: PIXEL }));
  }
  await page.route(`**/document/${document.id}/reading`, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(documentReading) }));
  await page.route(`**/document/${document.id}/original`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/pdf",
      headers: { "content-disposition": "attachment; filename*=UTF-8''festival-programme.pdf" },
      body: pdf,
    }));
  await page.goto(`/w/${workspaceKey}/knowledge/documents/${document.id}`);
};

test("a PDF opens on its original, drawn page by page, and a page opens full size", async ({ page }) => {
  await openDocument(page, pdfDocument);

  const pages = page.getByRole("list", { name: "Pages of the original" }).getByRole("listitem");
  await expect(pages).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Original" })).toHaveAttribute("aria-pressed", "true");

  // The first page is drawn onto its canvas: the festival picture's blue and green are on it.
  const canvas = pages.first().locator("canvas");
  await expect
    .poll(() =>
      canvas.evaluate((element: HTMLCanvasElement) => {
        const context = element.getContext("2d");
        if (!context || element.width === 0) return false;
        const { data } = context.getImageData(0, 0, element.width, element.height);
        for (let index = 0; index < data.length; index += 4) {
          if (data[index + 3] === 255 && (data[index] < 200 || data[index + 1] < 200 || data[index + 2] < 200)) return true;
        }
        return false;
      }),
    )
    .toBe(true);

  await pages.first().getByRole("button", { name: "Open page 1 full size" }).click();
  const viewer = page.getByRole("dialog");
  await expect(viewer.getByRole("img", { name: "Page 1" })).toBeVisible();
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toBeHidden();
});

test("As read shows each page with its text lines kept, its table, and its picture", async ({ page }) => {
  await openDocument(page, pdfDocument);
  await expect(page.getByRole("list", { name: "Pages of the original" }).getByRole("listitem")).toHaveCount(2);

  await page.getByRole("button", { name: "As read" }).click();

  const first = page.getByRole("region", { name: "Page 1" });
  const second = page.getByRole("region", { name: "Page 2" });
  await expect(first.getByRole("heading", { name: "Page 1" })).toBeVisible();
  await expect(second.getByRole("heading", { name: "Page 2" })).toBeVisible();

  // The contents lines stay separate lines, not one run-on paragraph.
  const lines = await first.getByText("Welcome ........ 1").evaluate((element) => (element as HTMLElement).innerText.split("\n"));
  expect(lines).toEqual(["Contents", "Welcome ........ 1", "Guided walks ........ 2", "Timetable ........ 2"]);

  await expect(second.getByText("Read from the page image").first()).toBeVisible();
  await expect(second.getByRole("table").getByRole("row")).toHaveCount(3);
  await expect(second.getByRole("cell", { name: "Heron Point" })).toBeVisible();

  // A figure's labels, read line by line from the page image, stay on separate lines.
  const figureLines = await second.getByText("Route sketch").evaluate((element) => (element as HTMLElement).innerText.split("\n"));
  expect(figureLines).toEqual(["Route sketch", "Heron Point", "Birch Hollow", "Lake shore"]);

  await first.getByRole("button", { name: "Open Lake at dawn full size" }).click();
  await expect(page.getByRole("dialog").getByRole("img", { name: "Lake at dawn" })).toBeVisible();
});

test("a web page shows what the agent reads, with no switch", async ({ page }) => {
  const webDocument = {
    id: "web-1",
    title: "Visiting the lakeside",
    status: "processed",
    ragStatus: "processed",
    createdAt: nowIso,
    updatedAt: nowIso,
    metadata: { sourceUrl: "https://lakeside.example/visit" },
    sourceKind: "inline_text",
    sourceId: "22222222-2222-4222-8222-222222222222",
    content: "# Visiting\n\nOpen daily.",
    original: null,
    images: [],
  };
  await openDocument(page, webDocument, {
    documentId: webDocument.id,
    pages: [{ pageNumber: null, sections: [{ kind: "markdown", markdown: "# Visiting\n\nOpen daily from nine." }] }],
  });

  await expect(page.getByRole("heading", { name: "Visiting", level: 1, exact: true })).toBeVisible();
  await expect(page.getByText("Open daily from nine.")).toBeVisible();
  await expect(page.getByRole("button", { name: "As read" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Download" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^Page \d/ })).toHaveCount(0);
});

test("Download saves the original under its filename", async ({ page }) => {
  await openDocument(page, pdfDocument);

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  expect((await download).suggestedFilename()).toBe("festival-programme.pdf");
});

test("the pictures strip names a PDF picture's page and steps between pictures in the viewer", async ({ page }) => {
  await openDocument(page, pdfDocument);

  const strip = page.getByRole("region", { name: "Pictures (2)" });
  await expect(strip.getByText("Page 3")).toBeVisible();

  await strip.getByRole("button", { name: "Open Lake at dawn full size" }).click();
  const viewer = page.getByRole("dialog");
  await expect(viewer.getByRole("img", { name: "Lake at dawn" })).toBeVisible();
  await viewer.getByRole("button", { name: "Next picture" }).click();
  await expect(viewer.getByRole("img", { name: "Route map" })).toBeVisible();
});

test("a PDF with non-embedded fonts draws its text, with the standard font data served from the app", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));

  await openDocument(page, pdfDocument);
  const second = page.getByRole("list", { name: "Pages of the original" }).getByRole("listitem").nth(1);
  await second.scrollIntoViewIfNeeded();

  // Page 2 is only text and a rule: dark pixels on it are the Helvetica text, drawn.
  await expect
    .poll(() =>
      second.locator("canvas").evaluate((element: HTMLCanvasElement) => {
        const context = element.getContext("2d");
        if (!context || element.width === 0) return false;
        const { data } = context.getImageData(0, 0, element.width, element.height);
        for (let index = 0; index < data.length; index += 4) {
          if (data[index + 3] === 255 && data[index] < 80 && data[index + 1] < 80 && data[index + 2] < 80) return true;
        }
        return false;
      }),
    )
    .toBe(true);

  // The data pdf.js reads for CJK pages, standard fonts and JPEG 2000 pictures is served by the app.
  for (const asset of ["cmaps/UniJIS-UTF16-H.bcmap", "standard_fonts/LiberationSans-Regular.ttf", "wasm/openjpeg.wasm"]) {
    const response = await page.request.get(`/pdfjs/${asset}`);
    expect(response.status(), asset).toBe(200);
  }
  expect(problems.filter((text) => /font|pdfjs|standard|wasm/i.test(text))).toEqual([]);
});

test("a long PDF shows every sheet at once and draws only the pages near the reader", async ({ page }) => {
  await openDocument(page, pdfDocument, reading, manyPagesPdf(200));

  const sheets = page.getByRole("list", { name: "Pages of the original" }).getByRole("listitem");
  await expect(sheets).toHaveCount(200);

  // The first page is drawn while the pages far below it are still placeholders.
  await expect.poll(() => sheets.first().locator("canvas").evaluate((element: HTMLCanvasElement) => element.width)).toBeGreaterThan(0);
  expect(await sheets.last().locator("canvas").evaluate((element: HTMLCanvasElement) => element.width)).toBe(0);
  const drawn = await page.locator("canvas").evaluateAll((canvases) => canvases.filter((element) => (element as HTMLCanvasElement).width > 0).length);
  expect(drawn).toBeLessThan(20);
});

test("a JPEG 2000 picture in a PDF is decoded without WebAssembly and without a policy violation", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") problems.push(message.text()); });
  page.on("pageerror", (error) => problems.push(error.message));

  await openDocument(page, pdfDocument, reading, jpxPicturePdf());
  const canvas = page.getByRole("list", { name: "Pages of the original" }).getByRole("listitem").first().locator("canvas");

  // The picture's strongly red pixels are on the page, so the decoder ran.
  await expect
    .poll(() =>
      canvas.evaluate((element: HTMLCanvasElement) => {
        const context = element.getContext("2d");
        if (!context || element.width === 0) return false;
        const { data } = context.getImageData(0, 0, element.width, element.height);
        for (let index = 0; index < data.length; index += 4) {
          if (data[index] > 200 && data[index + 1] < 90 && data[index + 3] === 255) return true;
        }
        return false;
      }),
    )
    .toBe(true);
  expect(problems.filter((text) => /content security policy|csp|wasm|webassembly/i.test(text))).toEqual([]);
});
