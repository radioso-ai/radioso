import { expect, test } from "@playwright/test";

import {
  installDashboardApiMocks,
  nowIso,
  seedDashboardStorage,
  workspaceKey,
} from "./dashboard-fixtures";

const websiteSourceId = "44444444-4444-4444-4444-444444444444";
const websiteSourceName = "valmora-europe.example";
const sourceDocument = {
  id: "doc-1",
  title: "Course Guide",
  status: "ready",
  ragStatus: "processed",
  createdAt: nowIso,
  updatedAt: nowIso,
  metadata: { sourceUrl: "https://valmora-europe.example/course-guide" },
  sourceKind: "inline_text" as const,
  sourceId: websiteSourceId,
  source: {
    id: websiteSourceId,
    kind: "website" as const,
    name: websiteSourceName,
    externalId: "https://valmora-europe.example",
  },
};

test("expanding a source reveals actions; View documents deep-links to the filtered Documents tab", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {
    documentList: {
      documents: [sourceDocument],
      total: 1,
      nextCursor: null,
      hasMore: false,
    },
  });

  await page.route("**/backend/api/v1/document/sources", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sources: [
          {
            id: websiteSourceId,
            kind: "website",
            name: websiteSourceName,
            externalId: "https://valmora-europe.example",
            documentCount: 1,
            lastSyncedAt: nowIso,
          },
        ],
      }),
    });
  });

  await page.route("**/backend/api/v1/document/crawl/jobs**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        jobs: [
          {
            id: "job-1",
            sourceId: websiteSourceId,
            requestedUrl: "https://valmora-europe.example",
            status: "completed",
            limit: 1000,
            documentCount: 1,
            failedPageCount: 0,
            skippedPageCount: 0,
            failures: [],
            lastError: null,
            createdAt: nowIso,
            updatedAt: nowIso,
            completedAt: nowIso,
          },
        ],
        total: 1,
        nextCursor: null,
        hasMore: false,
      }),
    });
  });

  await page.route(
    `**/backend/api/v1/document/sources/${websiteSourceId}/documents**`,
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          documents: [sourceDocument],
          total: 1,
          nextCursor: null,
          hasMore: false,
        }),
      });
    },
  );

  await page.goto(`/w/${workspaceKey}/knowledge?tab=sources`);

  // Expand the source row.
  const sourceRow = page.getByRole("button", { name: new RegExp(websiteSourceName) }).first();
  await expect(sourceRow).toBeVisible();
  await sourceRow.click();

  // View documents deep-links to the Documents tab with a source filter chip.
  // (Documents is the default knowledge tab, so the URL keeps `?source=…` without an explicit tab param.)
  await page.getByRole("button", { name: "View documents" }).click();
  await expect(page).toHaveURL(/\?(?:.*&)?source=/);
  await expect(
    page.getByRole("button", { name: "Remove filter: Source" }).filter({ hasText: websiteSourceName }),
  ).toBeVisible();

  // The documents list is rendered through the filtered endpoint.
  await page.getByRole("button", { name: /Course Guide/ }).first().click();
  await expect(page.getByRole("button", { name: "Back to documents" }).first()).toBeVisible();

  // Properties panel renamed and shows the source.
  await page.getByRole("button", { name: "Properties" }).click();
  await expect(page.getByText("Source", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(websiteSourceName).last()).toBeVisible();
});

test("connector sources reopen setup with sync status and manual sync", async ({ page }) => {
  await seedDashboardStorage(page);
  await installDashboardApiMocks(page);

  const connectorSourceId = "55555555-5555-5555-5555-555555555555";
  const connectorDetail = {
    id: "wordpress",
    name: "WordPress",
    description: "Auto-ingest WordPress pages and posts.",
    enabled: true,
    errorStatus: "sync_failed",
    supportsManualSync: true,
    schema: [
      {
        key: "site_url",
        label: "WordPress site URL",
        type: "text",
        required: true,
      },
    ],
    config: {
      site_url: "https://example.com",
    },
    webhookUrl: "https://radioso.test/api/connectors/wordpress/workspace-1/webhook",
    syncState: {
      backfillCompletedAt: nowIso,
      syncRequestedAt: null,
      syncStartedAt: null,
      lastRunAt: nowIso,
      lastModifiedAt: nowIso,
      lastIngestedCount: 4,
      lastError: "WordPress REST returned 401 Unauthorized.",
    },
  };

  await page.route("**/backend/api/v1/document/sources", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sources: [
          {
            id: connectorSourceId,
            kind: "connector",
            name: "example.com",
            externalId: "wordpress:https://example.com",
            documentCount: 4,
            lastSyncedAt: nowIso,
          },
        ],
      }),
    });
  });

  await page.route("**/backend/api/v1/document/crawl/jobs**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ jobs: [], total: 0, nextCursor: null, hasMore: false }),
    });
  });

  await page.route("**/backend/api/v1/connectors/wordpress", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(connectorDetail),
    });
  });

  await page.route("**/backend/api/v1/connectors/wordpress/sync", async (route) => {
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({ accepted: true }),
    });
  });

  await page.goto(`/w/${workspaceKey}/knowledge?tab=sources`);

  await page.getByText("wordpress:https://example.com").click();
  await expect(page.getByText("Sync failed: WordPress REST returned 401 Unauthorized.")).toBeVisible();
  await page.getByRole("button", { name: "Connector setup", exact: true }).click();

  const dialog = page.getByRole("dialog", { name: /WordPress/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Sync status")).toBeVisible();
  await expect(dialog.getByText("4 documents")).toBeVisible();
  await expect(dialog.getByText("WordPress REST returned 401 Unauthorized.")).toBeVisible();

  await page.getByRole("button", { name: "Sync now" }).click();
  await expect(page.getByText("Sync started.")).toBeVisible();
});

test("operator toggles metadata extraction and reprocesses one source", async ({ page }) => {
  const ingestionSettingsUpdates: unknown[] = [];
  const sourceRequests: Array<{ method: string; url: string; body?: unknown }> = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {
    ingestionSettingsUpdates,
    ingestionSettings: {
      workspaceId: "workspace-1",
      chunkingStrategy: "fixed_window",
      fixedWindowChunkSize: 1000,
      fixedWindowChunkOverlap: 200,
      structuredMinChunkSize: 200,
      structuredMaxChunkSize: 1200,
      embeddingModel: "text-embedding-3-small",
      pendingEmbeddingModel: null,
      documentEnrichmentEnabled: false,
      pdfPageReadingEnabled: true,
      manualDocumentEnrichmentOverride: "inherit",
      supportedEmbeddingModels: ["text-embedding-3-small", "text-embedding-3-large", "text-embedding-ada-002", "gemini-embedding-001"],
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  });

  await page.route("**/backend/api/v1/document/sources", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sources: [
          {
            id: websiteSourceId,
            kind: "website",
            name: websiteSourceName,
            externalId: "https://valmora-europe.example",
            documentCount: 2,
            documentEnrichmentOverride: "inherit",
            lastSyncedAt: nowIso,
          },
        ],
      }),
    });
  });

  await page.route(`**/backend/api/v1/document/sources/${websiteSourceId}`, async (route) => {
    sourceRequests.push({
      method: route.request().method(),
      url: route.request().url(),
      body: route.request().postDataJSON(),
    });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: websiteSourceId,
        kind: "website",
        name: websiteSourceName,
        externalId: "https://valmora-europe.example",
        documentCount: 2,
        documentEnrichmentOverride: "on",
        lastSyncedAt: nowIso,
      }),
    });
  });

  await page.route(`**/backend/api/v1/document/sources/${websiteSourceId}/reprocess`, async (route) => {
    sourceRequests.push({
      method: route.request().method(),
      url: route.request().url(),
      body: route.request().postDataJSON(),
    });
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        sourceId: websiteSourceId,
        workspaceId: "workspace-1",
        queuedDocumentCount: 2,
        skippedDocumentCount: 0,
        status: "queued",
      }),
    });
  });

  await page.goto(`/w/${workspaceKey}/knowledge?tab=ingestion`);
  await page.getByRole("switch", { name: "Metadata extraction" }).click();

  await expect.poll(() => ingestionSettingsUpdates.length).toBeGreaterThanOrEqual(1);
  expect(ingestionSettingsUpdates.at(-1)).toMatchObject({
    documentEnrichmentEnabled: true,
  });

  await page.goto(`/w/${workspaceKey}/knowledge?tab=sources`);
  await page.getByRole("button", { name: new RegExp(websiteSourceName) }).first().click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByText("Metadata extraction")).toBeVisible();
  // Scoped by accessible name: the Settings tab also carries the per-row value
  // type selects of the document tags editor.
  await page.getByRole("combobox", { name: "Metadata extraction" }).click();
  await page.getByRole("option", { name: "Always on for this source" }).click();

  await expect.poll(() => sourceRequests.some((entry) =>
    entry.method === "PATCH" &&
    JSON.stringify(entry.body).includes("documentEnrichmentOverride"),
  )).toBe(true);
  expect(sourceRequests).toContainEqual(expect.objectContaining({
    method: "PATCH",
    body: { documentEnrichmentOverride: "on" },
  }));

  await page.getByRole("button", { name: "Reprocess source" }).click();
  await expect(page.getByText("Queued 2 documents for reprocessing. Skipped 0.")).toBeVisible();
  expect(sourceRequests).toEqual(expect.arrayContaining([
    expect.objectContaining({
      method: "POST",
      body: null,
    }),
  ]));
});

test("operator edits the document tags a source stamps onto its documents", async ({ page }) => {
  const sourceRequests: Array<{ method: string; body?: unknown }> = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page);

  await page.route("**/backend/api/v1/document/sources", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sources: [
          {
            id: websiteSourceId,
            kind: "website",
            name: websiteSourceName,
            externalId: "https://valmora-europe.example",
            documentCount: 2,
            documentEnrichmentOverride: "inherit",
            documentMetadata: { department: "outreach" },
            lastSyncedAt: nowIso,
          },
        ],
      }),
    });
  });

  await page.route(`**/backend/api/v1/document/sources/${websiteSourceId}`, async (route) => {
    sourceRequests.push({
      method: route.request().method(),
      body: route.request().postDataJSON(),
    });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: websiteSourceId,
        kind: "website",
        name: websiteSourceName,
        externalId: "https://valmora-europe.example",
        documentCount: 2,
        documentEnrichmentOverride: "inherit",
        documentMetadata: { department: "outreach", priority: 2 },
        lastSyncedAt: nowIso,
      }),
    });
  });

  await page.goto(`/w/${workspaceKey}/knowledge?tab=sources`);
  await page.getByRole("button", { name: new RegExp(websiteSourceName) }).first().click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();

  // The stored template seeds the editor.
  await expect(page.getByLabel("Document tag key 1")).toHaveValue("department");
  await expect(page.getByLabel("Document tag value 1")).toHaveValue("outreach");

  // Saving is offered only once the template actually changes.
  const saveTags = page.getByRole("button", { name: "Save document tags" });
  await expect(saveTags).toBeDisabled();

  await page.getByRole("button", { name: "Add document tag" }).click();
  await page.getByRole("combobox", { name: "Document tag value type 2" }).click();
  await page.getByRole("option", { name: "Number" }).click();
  await page.getByLabel("Document tag key 2").fill("priority");
  await page.getByLabel("Document tag value 2").fill("2");

  await saveTags.click();

  await expect.poll(() => sourceRequests.length).toBeGreaterThanOrEqual(1);
  expect(sourceRequests.at(-1)).toMatchObject({
    method: "PATCH",
    body: { documentMetadata: { department: "outreach", priority: 2 } },
  });
});

const manuallyAddedSourceId = "00000000-0000-0000-0000-000000000001";

test("operator sets metadata extraction for manually added documents and reprocesses them", async ({ page }) => {
  const ingestionSettingsUpdates: unknown[] = [];
  const reprocessRequests: Array<{ method: string; url: string; body?: unknown }> = [];

  await seedDashboardStorage(page);
  await installDashboardApiMocks(page, {
    ingestionSettingsUpdates,
    ingestionSettings: {
      workspaceId: "workspace-1",
      chunkingStrategy: "fixed_window",
      fixedWindowChunkSize: 1000,
      fixedWindowChunkOverlap: 200,
      structuredMinChunkSize: 200,
      structuredMaxChunkSize: 1200,
      embeddingModel: "text-embedding-3-small",
      pendingEmbeddingModel: null,
      documentEnrichmentEnabled: false,
      pdfPageReadingEnabled: true,
      manualDocumentEnrichmentOverride: "inherit",
      supportedEmbeddingModels: ["text-embedding-3-small", "text-embedding-3-large", "text-embedding-ada-002", "gemini-embedding-001"],
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  });

  await page.route("**/backend/api/v1/document/sources", async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sources: [
          {
            id: manuallyAddedSourceId,
            kind: "manual",
            name: "Manually added documents",
            externalId: null,
            documentCount: 3,
            lastSyncedAt: null,
          },
        ],
      }),
    });
  });

  await page.route(`**/backend/api/v1/document/sources/${manuallyAddedSourceId}/reprocess`, async (route) => {
    reprocessRequests.push({
      method: route.request().method(),
      url: route.request().url(),
      body: route.request().postDataJSON(),
    });
    await route.fulfill({
      status: 202,
      contentType: "application/json",
      body: JSON.stringify({
        sourceId: manuallyAddedSourceId,
        workspaceId: "workspace-1",
        queuedDocumentCount: 3,
        skippedDocumentCount: 0,
        status: "queued",
      }),
    });
  });

  await page.goto(`/w/${workspaceKey}/knowledge?tab=sources`);
  await page.getByRole("button", { name: /Manually added documents/ }).first().click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByText("Metadata extraction")).toBeVisible();

  await page.getByRole("combobox").click();
  await page.getByRole("option", { name: "Always on for this source" }).click();

  await expect.poll(() => ingestionSettingsUpdates.length).toBeGreaterThanOrEqual(1);
  expect(ingestionSettingsUpdates.at(-1)).toMatchObject({
    manualDocumentEnrichmentOverride: "on",
  });

  await page.getByRole("button", { name: "Reprocess source" }).click();
  await expect(page.getByText("Queued 3 documents for reprocessing. Skipped 0.")).toBeVisible();
  expect(reprocessRequests).toEqual(expect.arrayContaining([
    expect.objectContaining({ method: "POST" }),
  ]));
});
