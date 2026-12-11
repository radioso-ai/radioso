import { expect, test, type Page } from "@playwright/test";

import type { AudiencePulseHydratedReport, AudiencePulseTopicQuestion } from "@/lib/api-audience-pulse";

import { busyReport, fixtureTopicId, quietReport, topicQuestionList } from "./audience-pulse-fixtures";
import {
  accountId,
  installDashboardApiMocks,
  nowIso,
  seedDashboardStorage,
  workspaceId,
  workspaceKey,
} from "./dashboard-fixtures";

const period = { start: "2026-04-01T00:00:00.000Z", end: "2026-05-01T00:00:00.000Z" };

const conversationOne = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const conversationTwo = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const evidenceMessageOne = "bbbbbbbb-bbbb-4bbb-8bbb-000000000001";
const evidenceMessageTwo = "bbbbbbbb-bbbb-4bbb-8bbb-000000000002";
const createdDocumentId = "dddddddd-dddd-4ddd-8ddd-000000000001";
const refundTopicId = "eeeeeeee-eeee-4eee-8eee-000000000001";

const completedReport: AudiencePulseHydratedReport = {
  period,
  generatedAt: nowIso,
  isFirstCensus: false,
  narrativeGeneratedAt: nowIso,
  narrativeReuseCount: 0,
  narrativeReuseMaxDrift: 0.2,
  coverage: { populationSize: 240, sampleSize: 240, sampled: false, facetReadyQuestionCount: 240 },
  weeklyVolume: [
    { weekStart: "2026-04-01T00:00:00.000Z", visitorQuestionCount: 40, conversationCount: 22 },
    { weekStart: "2026-04-08T00:00:00.000Z", visitorQuestionCount: 55, conversationCount: 30 },
    { weekStart: "2026-04-15T00:00:00.000Z", visitorQuestionCount: 70, conversationCount: 35 },
    { weekStart: "2026-04-22T00:00:00.000Z", visitorQuestionCount: 75, conversationCount: 39 },
  ],
  summary: "Visitors mainly asked about refunds and shipping windows in the last 30 days.",
  dissolvedTopics: [],
  themes: [
    {
      id: refundTopicId,
      title: "Refund timing",
      description: "Repeat questions about how long refunds take after a return is accepted.",
      memberCount: 30,
      previousMemberCount: null,
      previousShare: null,
      transition: null,
      share: 0.125,
      distinctQuestionCount: 2,
      weeklyPulse: [
        { weekStart: "2026-04-01T00:00:00.000Z", count: 2 },
        { weekStart: "2026-04-08T00:00:00.000Z", count: 3 },
        { weekStart: "2026-04-15T00:00:00.000Z", count: 4 },
        { weekStart: "2026-04-22T00:00:00.000Z", count: 3 },
      ],
      grounding: { grounded: 2, degraded: 4, noSupport: 3, unknown: 3, contentGapEligible: 6 },
      coverage: { answered: 18, partial: 4, unanswered: 3, unclear: 1, unassessed: 2, legacy: 2, reasons: { insufficient_evidence: 3 } },
      answers: { answered: 18, partial: 4, unanswered: 3, unclear: 1, outOfScope: 0, notAssessed: 4 },
      evidence: [
        {
          reference: "ev-1",
          conversationId: conversationOne,
          messageId: evidenceMessageOne,
          question: "How long until I get my refund after returning?",
          occurrenceCount: 1,
          answerCoverage: { availability: "assessed", coverage: "unanswered", reason: "insufficient_evidence" },
          answerStatus: "unanswered",
        },
        {
          reference: "ev-2",
          conversationId: conversationTwo,
          messageId: evidenceMessageTwo,
          question: "When does a refund show up on my card?",
          occurrenceCount: 1,
          answerStatus: "not_assessed",
        },
      ],
    },
  ],
  contentGaps: [
    { themeId: refundTopicId, eligibleEvidenceCount: 6, distinctConversationCount: 4, dismissedAt: null, latestDraft: null },
  ],
  recommendations: [
    {
      id: "rec-1",
      themeId: refundTopicId,
      title: "Explain refund timelines end-to-end",
      rationale: "Visitors repeatedly ask when the refund lands and whether their bank changes it.",
      questions: [
        "How long does the refund take after we approve it?",
        "How long does the bank take to post it?",
      ],
      evidenceReferences: ["ev-1", "ev-2"],
      startDraft: {
        title: "Refund timelines: after approval, at the bank, and reconciliations",
        questions: [
          "How long does the refund take after we approve it?",
          "How long does the bank take to post it?",
          "What should a customer do if it does not appear after 10 days?",
        ],
      },
    },
  ],
  caveats: [],
  unclassifiedQuestionCount: 0,
  totals: {
    questionCount: 240,
    conversationCount: 120,
    answers: { answered: 168, partial: 24, unanswered: 23, unclear: 6, outOfScope: 10, notAssessed: 9 },
    contentGapEligibleCount: 18,
    unclassified: {
      questionCount: 210,
      answers: { answered: 150, partial: 20, unanswered: 20, unclear: 5, outOfScope: 10, notAssessed: 5 },
      contentGapEligibleCount: 12,
    },
  },
  dailyVolume: Array.from({ length: 30 }, (_, day) => ({
    day: new Date(Date.parse(period.start) + day * 86_400_000).toISOString().slice(0, 10),
    questionCount: 8,
    conversationCount: 4,
    answeredCount: day % 3 === 0 ? 5 : 6,
    contentGapEligibleCount: day % 5 === 0 ? 1 : 0,
  })),
  previousPeriod: {
    period: { start: "2026-03-02T00:00:00.000Z", end: "2026-04-01T00:00:00.000Z" },
    questionCount: 200,
    conversationCount: 110,
    answeredCount: 130,
    contentGapEligibleCount: 20,
  },
  channels: [
    { channel: "website_embed", questionCount: 180, answeredCount: 130, contentGapEligibleCount: 12 },
    { channel: "voice", questionCount: 60, answeredCount: 38, contentGapEligibleCount: 6 },
  ],
  previousGeneratedAt: "2026-04-19T12:00:00.000Z",
};

/** The ways a topic's question list is refused, by the status and code each answers with. */
const topicQuestionsFailures = {
  report_predates_question_lists: { status: 409, code: "AUDIENCE_PULSE_REPORT_PREDATES_QUESTION_LISTS" },
  report_changed: { status: 409, code: "AUDIENCE_PULSE_REPORT_CHANGED" },
  topic_not_in_report: { status: 404, code: "AUDIENCE_PULSE_TOPIC_NOT_IN_REPORT" },
  forbidden: { status: 403, code: "FORBIDDEN" },
} as const;
type TopicQuestionsFailure = keyof typeof topicQuestionsFailures;

interface AudiencePulseMocks {
  state: {
    read: "not_generated" | "completed";
    refreshOutcome: "completed" | "busy" | "capacity" | "provider_unavailable";
    getCount: number;
    postCount: number;
    report: AudiencePulseHydratedReport;
    /** Every topic-state write, in the order the page sent them. */
    topicWrites: Array<{ method: string; path: string; body: unknown }>;
    /** Every topic's full list, or the failure a read of it answers with. */
    topicQuestions: AudiencePulseTopicQuestion[] | TopicQuestionsFailure;
    /** The path and query of every question-page read. */
    questionPageReads: string[];
  };
}

const installEffectiveRole = async (page: Page, effectiveRole: "owner" | "admin" | "member") => {
  await page.route(`**/backend/api/v1/account/workspaces/${workspaceId}/api-access`, async (route) => {
    await route.fulfill({
      json: {
        effectiveRole,
        capabilities: { manageOwnPersonalTokens: true, auditWorkspacePersonalTokens: false, manageServiceAccounts: effectiveRole !== "member" },
        defaults: { personalTokenLifetimeDays: 90, serviceCredentialLifetimeDays: 365 },
        limits: { personalTokensPerUser: 10, serviceAccountsPerWorkspace: 50, credentialsPerServiceAccount: 5, maximumPageSize: 100 },
        legacyCredentialMigration: { active: false },
      },
    });
  });
};

const installAudiencePulseMocks = async (
  page: Page,
  initial: Partial<Omit<AudiencePulseMocks["state"], "topicWrites" | "questionPageReads">> & { role?: "owner" | "member" } = {},
): Promise<AudiencePulseMocks> => {
  const mocks: AudiencePulseMocks = {
    state: {
      read: initial.read ?? "not_generated",
      refreshOutcome: initial.refreshOutcome ?? "completed",
      getCount: 0,
      postCount: 0,
      report: initial.report ?? completedReport,
      topicWrites: [],
      topicQuestions: initial.topicQuestions ?? topicQuestionList(30),
      questionPageReads: [],
    },
  };

  await installEffectiveRole(page, initial.role ?? "owner");

  await page.route("**/backend/api/v1/quality/audience-pulse/topics/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname.endsWith("/questions")) {
      mocks.state.questionPageReads.push(`${url.pathname.replace(/^.*\/audience-pulse/, "")}${url.search}`);
      const list = mocks.state.topicQuestions;
      if (typeof list === "string") {
        const failure = topicQuestionsFailures[list];
        await route.fulfill({ status: failure.status, json: { error: { code: failure.code, message: "Refused" } } });
        return;
      }
      // The list belongs to the report the page shows; a read naming another one is a page bug.
      if (url.searchParams.get("reportGeneratedAt") !== mocks.state.report.generatedAt) {
        await route.fulfill({ status: 400, json: { error: { code: "VALIDATION_ERROR", message: "Wrong report" } } });
        return;
      }
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const end = offset + limit;
      await route.fulfill({
        json: { questions: list.slice(offset, end), total: list.length, nextOffset: end < list.length ? end : null },
      });
      return;
    }
    mocks.state.topicWrites.push({
      method: request.method(),
      path: new URL(request.url()).pathname.replace(/^.*\/audience-pulse/, ""),
      body: request.postData() ? request.postDataJSON() : null,
    });
    await route.fulfill({ status: 204 });
  });

  await page.route("**/backend/api/v1/quality/audience-pulse", async (route) => {
    const method = route.request().method();
    if (method === "GET") {
      mocks.state.getCount += 1;
      const body = mocks.state.read === "completed"
        ? { kind: "completed", report: mocks.state.report }
        : { kind: "not_generated" };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      return;
    }
    if (method === "POST") {
      mocks.state.postCount += 1;
      if (mocks.state.refreshOutcome === "busy") {
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "AUDIENCE_PULSE_REFRESH_IN_PROGRESS",
              message: "Audience Pulse refresh is already in progress",
            },
          }),
        });
        return;
      }
      if (mocks.state.refreshOutcome === "capacity") {
        await route.fulfill({
          status: 429,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "AUDIENCE_PULSE_USAGE_LIMITED",
              message: "Audience Pulse refresh capacity is exhausted",
            },
          }),
        });
        return;
      }
      if (mocks.state.refreshOutcome === "provider_unavailable") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ kind: "unavailable", reason: "provider" }),
        });
        return;
      }
      // Successful completion: subsequent GETs should return the saved report.
      mocks.state.read = "completed";
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ kind: "completed", report: mocks.state.report }),
      });
      return;
    }
    await route.fallback();
  });

  return mocks;
};

const openPulse = async (page: Page) => {
  await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);
  await expect(page.getByRole("heading", { name: "Topics" })).toBeVisible();
};

const topicsSection = (page: Page) => page.locator('section[aria-labelledby="audience-pulse-topics"]');
const queueSection = (page: Page) => page.locator('section[aria-labelledby="audience-pulse-content"]');
const topicRow = (page: Page, title: string) =>
  topicsSection(page).getByTestId("audience-pulse-topic-row").filter({ hasText: title });
const queueRow = (page: Page, title: string) =>
  queueSection(page).getByTestId("audience-pulse-queue-row").filter({ hasText: title });
/** Expands a topic and returns the region its toggle controls. */
const expandTopic = async (page: Page, title: string) => {
  const toggle = topicRow(page, title).getByRole("button", { name: title, exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  return page.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
};

/** Serves one conversation's detail and tail, and records what the drawer asked of each. */
const installConversation = async (
  page: Page,
  conversationId: string,
  messages: unknown[],
  window: { messagesTotal?: number; hasOlderMessages?: boolean; detail?: Record<string, unknown> } = {},
) => {
  const requests = { detailCursors: [] as Array<string | null>, tailRequests: [] as string[] };
  await page.route(`**/backend/api/v1/history/chat/${conversationId}**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/consents")) {
      await route.fallback();
      return;
    }
    if (url.pathname.endsWith("/tail")) {
      requests.tailRequests.push(url.pathname);
      await route.fulfill({ json: { messages: [], cursor: null } });
      return;
    }
    requests.detailCursors.push(url.searchParams.get("cursor"));
    const messagesTotal = window.messagesTotal ?? messages.length;
    await route.fulfill({
      json: {
        conversationId,
        workspaceId,
        agentId: null,
        sourceChannel: "website_embed",
        sourceOrigin: null,
        channelContext: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        messageCount: messagesTotal,
        userMessageCount: Math.ceil(messagesTotal / 2),
        assistantMessageCount: Math.floor(messagesTotal / 2),
        messagesTotal,
        messageWindowOffset: window.hasOlderMessages ? 2 : 0,
        messageWindowLimit: 50,
        hasOlderMessages: window.hasOlderMessages ?? false,
        nextCursor: window.hasOlderMessages ? "older-window" : null,
        tailCursor: null,
        messages,
        ...window.detail,
      },
    });
  });
  return requests;
};

/** Serves the bounded evidence window and returns the bodies it was asked with. */
const installEvidenceAnchor = async (page: Page, anchor: unknown) => {
  const bodies: unknown[] = [];
  await page.route("**/backend/api/v1/quality/audience-pulse/evidence-anchor", async (route) => {
    expect(route.request().method()).toBe("POST");
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ json: anchor });
  });
  return bodies;
};

test.describe("Audience Pulse dashboard", () => {
  test("initial → analyze → completed report journey renders tiles, topics, and content to write", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const mocks = await installAudiencePulseMocks(page);

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);

    // Page loaded — the audience-pulse view rendered its header.
    await expect(page.getByRole("heading", { name: "Audience Pulse" })).toBeVisible();

    // Initial saved-report read (GET only), no provider call yet.
    await expect(page.getByText("No saved report yet")).toBeVisible();
    expect(mocks.state.getCount).toBeGreaterThanOrEqual(1);
    expect(mocks.state.postCount).toBe(0);

    // Explicit analyze runs the provider once and renders the completed report.
    await page.getByRole("button", { name: "Analyze last 30 days" }).first().click();
    await expect(page.getByRole("heading", { name: "Topics" })).toBeVisible();
    await expect(topicRow(page, "Refund timing")).toBeVisible();
    await expect(queueRow(page, "Explain refund timelines end-to-end")).toBeVisible();
    await expect(page.getByTestId("audience-pulse-tiles")).toBeVisible();
    // The sampling caveat is specific to the legacy sampled path and must not appear for a census report.
    await expect(page.getByText(/questions we read, not total demand/i)).toHaveCount(0);
    expect(mocks.state.postCount).toBe(1);
  });

  test("background facet work does not start an Audience Pulse refresh on page load", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const mocks = await installAudiencePulseMocks(page, { read: "completed" });

    await page.route("**/backend/api/v1/quality/audience-pulse/refresh-status", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ pending: true }),
      });
    });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);

    const topicsSection = page.locator('section[aria-labelledby="audience-pulse-topics"]');
    await expect(topicsSection.getByText("Refund timing", { exact: true })).toBeVisible();
    await expect(page.getByText(/Preparing your report from all pending visitor questions/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Refresh" })).toBeEnabled();
    expect(mocks.state.postCount).toBe(0);
  });

  test("a reused narrative shows when its wording was generated", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, {
      read: "completed",
      report: {
        ...completedReport,
        narrativeGeneratedAt: "2026-04-10T00:00:00.000Z",
        narrativeReuseCount: 2,
      },
    });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);

    await expect(page.getByText("Wording unchanged since Apr 10, 2026.")).toBeVisible();
  });

  test("a newly generated narrative has no unchanged-since line", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed", report: completedReport });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);

    await expect(page.getByText(/Wording unchanged since/)).toHaveCount(0);
  });

  test("an explicit refresh waits for facet preparation and completes automatically", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed" });

    let postCount = 0;
    let statusCount = 0;
    await page.route("**/backend/api/v1/quality/audience-pulse", async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      postCount += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(postCount === 1
          ? { kind: "preparing" }
          : { kind: "completed", report: completedReport }),
      });
    });
    await page.route("**/backend/api/v1/quality/audience-pulse/refresh-status", async (route) => {
      statusCount += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ pending: statusCount === 1 }),
      });
    });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);
    await page.getByRole("button", { name: "Refresh" }).click();

    await expect(page.getByText(/Preparing your report from all pending visitor questions/i)).toBeVisible();
    await expect.poll(() => postCount).toBe(2);
    await expect(page.getByText(/Preparing your report from all pending visitor questions/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Refresh" })).toBeEnabled();
  });

  test("both Analyze controls are disabled while the first refresh is running", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page);

    let refreshStartedResolve: (() => void) | undefined;
    const refreshStarted = new Promise<void>((resolve) => {
      refreshStartedResolve = resolve;
    });
    let releaseRefreshResolve: (() => void) | undefined;
    const releaseRefresh = new Promise<void>((resolve) => {
      releaseRefreshResolve = resolve;
    });
    await page.route("**/backend/api/v1/quality/audience-pulse", async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      refreshStartedResolve?.();
      await releaseRefresh;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ kind: "completed", report: completedReport }),
      });
    });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);
    const analyzeControls = page.getByRole("button", { name: "Analyze last 30 days" });
    await expect(analyzeControls).toHaveCount(2);
    await analyzeControls.nth(1).click();
    await refreshStarted;

    await expect(analyzeControls.nth(0)).toBeDisabled();
    await expect(analyzeControls.nth(1)).toBeDisabled();

    releaseRefreshResolve?.();
    await expect(page.getByRole("heading", { name: "Topics" })).toBeVisible();
  });

  test("refresh is disabled while running and surfaces 409 as a busy state, not a provider failure", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const mocks = await installAudiencePulseMocks(page, { read: "completed", refreshOutcome: "busy" });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);
    const topicsSection = page.locator('section[aria-labelledby="audience-pulse-topics"]');
    await expect(topicsSection.getByText("Refund timing", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(page.getByText(/Another refresh is already running/i)).toBeVisible();
    // Old saved report is still visible after a busy response.
    await expect(topicsSection.getByText("Refund timing", { exact: true })).toBeVisible();
    // A 409 must not be presented as a generic refresh failure or capacity ceiling.
    await expect(page.getByText(/Refresh failed\./i)).toHaveCount(0);
    await expect(page.getByText(/capacity reached/i)).toHaveCount(0);
    expect(mocks.state.postCount).toBe(1);
  });

  test("Draft opens the composer with a seed and never puts its text in the URL", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed" });

    await openPulse(page);

    const beforeUrl = page.url();
    await queueRow(page, "Explain refund timelines end-to-end").getByRole("button", { name: "Draft" }).click();

    // The URL never carries recommendation title or question text.
    await expect(page).toHaveURL(/\/knowledge/);
    const currentUrl = new URL(page.url());
    expect(currentUrl.search + currentUrl.pathname).not.toContain("Refund timelines");
    expect(currentUrl.search + currentUrl.pathname).not.toContain("after we approve");
    expect(beforeUrl).not.toBe(page.url());

    // The composer opens pre-populated with the recommendation seed.
    await expect(page.getByRole("dialog", { name: "Add Document" })).toBeVisible();
    const titleField = page.getByLabel("Title");
    await expect(titleField).toHaveValue("Refund timelines: after approval, at the bank, and reconciliations");
    const contentField = page.getByLabel("Content");
    await expect(contentField).toHaveValue(/How long does the refund take after we approve it\?/);

    // Seed is single-use: sessionStorage was cleared on consumption.
    const remaining = await page.evaluate(() => window.sessionStorage.getItem("radioso.audiencePulseDraftSeed"));
    expect(remaining).toBeNull();
  });

  test("a direct Audience Pulse draft handoff populates before its transient anchor is cleared", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await page.addInitScript(({ accountId, workspaceId }) => {
      window.sessionStorage.setItem(
        "radioso.audiencePulseDraftSeed",
        JSON.stringify({
          accountId,
          workspaceId,
          title: "Direct handoff title",
          questions: ["Direct handoff question?"],
          writtenAt: new Date().toISOString(),
        }),
      );
    }, { accountId, workspaceId });

    await page.goto(`/w/${workspaceKey}/knowledge?anchor=audience-pulse-draft`);

    await expect(page.getByRole("dialog", { name: "Add Document" })).toBeVisible();
    await expect(page.getByLabel("Title")).toHaveValue("Direct handoff title");
    await expect(page.getByLabel("Content")).toHaveValue("- Direct handoff question?");
    await expect.poll(() => new URL(page.url()).searchParams.get("anchor")).toBeNull();
    await expect(page.getByLabel("Title")).toHaveValue("Direct handoff title");
  });

  test("a cancelled draft cannot reopen after navigating away from a document", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed" });

    await openPulse(page);
    await queueRow(page, "Explain refund timelines end-to-end").getByRole("button", { name: "Draft" }).click();

    const addDocumentDialog = page.getByRole("dialog", { name: "Add Document" });
    await expect(addDocumentDialog).toBeVisible();
    await addDocumentDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(addDocumentDialog).toBeHidden();

    // Opening then leaving a document changes selectedDocumentId twice. A stale
    // seed used to reapply at this point and reopen the cancelled composer.
    await page.getByRole("button", { name: "Course Guide", exact: true }).click();
    await expect(page.getByRole("button", { name: "Back to documents" })).toBeVisible();
    await page.getByRole("button", { name: "Back to documents" }).click();
    await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();
    await expect(addDocumentDialog).toBeHidden();
  });

  test("an example opens its conversation over the report through one bounded evidence window, and closing it leaves the report as it was", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    // The first example's visitor sent a photo with the question: the report carries the words they
    // typed and the photo count, never the agent's reading of the photo.
    await installAudiencePulseMocks(page, {
      read: "completed",
      report: {
        ...completedReport,
        themes: [{
          ...completedReport.themes[0],
          evidence: [{ ...completedReport.themes[0].evidence[0], questionPhotoCount: 1 }, completedReport.themes[0].evidence[1]],
        }],
      },
    });
    // A conversation far longer than its recent window: the cited question has scrolled out of it.
    const recentMessages = Array.from({ length: 50 }, (_, index) => ({
      id: `dddddddd-dddd-4ddd-8ddd-${String(index + 1).padStart(12, "0")}`,
      role: index % 2 === 0 ? "user" : "assistant",
      source: index % 2 === 0 ? "customer" : "ai_agent",
      content: `Recent conversation message ${index + 1}`,
      createdAt: nowIso,
      ...(index % 2 === 0 ? {} : { citations: [], answerSegments: [{ text: `Recent conversation message ${index + 1}` }] }),
    }));
    const conversation = await installConversation(page, conversationOne, recentMessages, { messagesTotal: 10_000, hasOlderMessages: true });
    const evidenceAnchorBodies = await installEvidenceAnchor(page, {
      conversationId: conversationOne,
      source: {
        messageId: evidenceMessageOne,
        role: "user",
        source: "customer",
        content: "How long until I get my refund after returning?",
        photoCount: 1,
        createdAt: nowIso,
      },
      nextAssistant: {
        messageId: "cccccccc-cccc-4ccc-8ccc-000000000001",
        role: "assistant",
        source: "ai_agent",
        content: "Refunds usually arrive after the return is accepted.",
        createdAt: nowIso,
      },
    });

    await openPulse(page);
    const pulseUrl = page.url();
    const refundTopic = await expandTopic(page, "Refund timing");
    await expect(refundTopic.getByRole("button", { name: "How long until I get my refund after returning? · 1 photo" })).toBeVisible();
    await expect(page.getByText("attached_photo")).toHaveCount(0);
    await refundTopic.getByRole("button", { name: "How long until I get my refund after returning?" }).click();

    const details = page.getByLabel("Conversation details");
    await expect(details).toBeVisible();
    expect(page.url()).toBe(pulseUrl);
    expect(page.url()).not.toContain(conversationOne);
    expect(page.url()).not.toContain(evidenceMessageOne);
    const evidence = page.locator(`[data-message-id="${evidenceMessageOne}"]`);
    // The window shows the visitor's words with the photo count, not a reading's markup.
    await expect(evidence).toContainText("How long until I get my refund after returning? · 1 photo");
    await expect(details.getByText("attached_photo")).toHaveCount(0);
    await expect(page.locator(`[data-message-id="${evidenceMessageOne}"] .ring-1`)).toHaveCount(1);
    expect(conversation.detailCursors).toEqual([null]);
    expect(evidenceAnchorBodies).toEqual([{ conversationId: conversationOne, messageId: evidenceMessageOne }]);
    // A live-tail poll returns the newest messages, which would dilute the report's evidence window.
    await page.waitForTimeout(150);
    expect(conversation.tailRequests).toEqual([]);

    await page.getByLabel("Close details panel").click();
    await expect(details).toBeHidden();
    expect(page.url()).toBe(pulseUrl);
    await expect(topicRow(page, "Refund timing").getByRole("button", { name: "Refund timing", exact: true }))
      .toHaveAttribute("aria-expanded", "true");
    await expect(refundTopic.getByRole("button", { name: "When does a refund show up on my card?" })).toBeVisible();
  });

  test("an example already in the recent window opens on the full conversation, not just the cited exchange", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed" });
    const otherMessageId = "dddddddd-dddd-4ddd-8ddd-000000000001";
    const conversationMessages = [
      { id: "eeeeeeee-eeee-4eee-8eee-000000000001", role: "user", source: "customer", content: "Hi, quick question before I book.", createdAt: nowIso },
      { id: otherMessageId, role: "assistant", source: "ai_agent", content: "Sure, go ahead.", createdAt: nowIso, citations: [], answerSegments: [{ text: "Sure, go ahead." }] },
      { id: evidenceMessageOne, role: "user", source: "customer", content: "How long until I get my refund after returning?", createdAt: nowIso },
      {
        id: "eeeeeeee-eeee-4eee-8eee-000000000002",
        role: "assistant",
        source: "ai_agent",
        content: "Refunds usually arrive after the return is accepted.",
        createdAt: nowIso,
        citations: [],
        answerSegments: [{ text: "Refunds usually arrive after the return is accepted." }],
      },
    ];
    await installConversation(page, conversationOne, conversationMessages);
    // The evidence window is only for a question that scrolled out of the recent window.
    const evidenceAnchorBodies = await installEvidenceAnchor(page, {});

    await openPulse(page);
    await expandTopic(page, "Refund timing");
    await page.getByRole("button", { name: "How long until I get my refund after returning?" }).click();

    await expect(page.getByLabel("Conversation details")).toBeVisible();
    await expect(page.locator(`[data-message-id="${evidenceMessageOne}"] .ring-1`)).toHaveCount(1);
    await expect(page.locator(`[data-message-id="${otherMessageId}"]`)).toBeVisible();
    await expect(page.locator("[data-message-id]")).toHaveCount(conversationMessages.length);
    await page.waitForTimeout(150);
    expect(evidenceAnchorBodies).toEqual([]);
  });

  test("a previous conversation of the visitor opens in the same drawer, whole and live", async ({ page }) => {
    const visitorId = "99999999-9999-4999-8999-000000000001";
    const previousConversation = "aaaaaaaa-aaaa-4aaa-8aaa-000000000009";
    const previousMessage = "dddddddd-dddd-4ddd-8ddd-000000000009";
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page, {
      visitorConversations: {
        [visitorId]: {
          conversations: [{
            id: previousConversation,
            agentId: null,
            agentName: null,
            agentInternalName: null,
            sourceChannel: "website_embed",
            sourceOrigin: "https://shop.example",
            channelContext: null,
            anonymousSessionId: "visitor-session-a",
            entryPageUrl: null,
            visitorCountry: null,
            createdAt: "2026-04-02T09:00:00.000Z",
            updatedAt: "2026-04-02T09:00:00.000Z",
            messageCount: 1,
            userMessageCount: 1,
            assistantMessageCount: 0,
            preview: "Do you ship abroad?",
            title: "Shipping abroad",
          }],
          total: 1,
          nextCursor: null,
          hasMore: false,
        },
      },
    });
    await installAudiencePulseMocks(page, { read: "completed" });
    await installConversation(page, conversationOne, [
      { id: evidenceMessageOne, role: "user", source: "customer", content: "How long until I get my refund after returning?", createdAt: nowIso },
    ], { detail: { visitor: { id: visitorId, firstSeenAt: "2026-04-01T09:00:00.000Z", conversationCount: 2, verified: false } } });
    const previous = await installConversation(page, previousConversation, [
      { id: previousMessage, role: "user", source: "customer", content: "Do you ship abroad?", createdAt: "2026-04-02T09:00:00.000Z" },
    ]);
    const evidenceAnchorBodies = await installEvidenceAnchor(page, {});
    await openPulse(page);
    const reportUrl = page.url();

    await expandTopic(page, "Refund timing");
    await page.getByRole("button", { name: "How long until I get my refund after returning?" }).click();
    await page.getByRole("button", { name: /Shipping abroad/ }).click();

    await expect(page.locator(`[data-message-id="${previousMessage}"]`)).toBeVisible();
    await expect(page.locator(`[data-message-id="${evidenceMessageOne}"]`)).toHaveCount(0);
    await expect.poll(() => previous.tailRequests.length).toBeGreaterThan(0);
    // Read as any conversation is: from its newest messages, with no question to hold it at.
    expect(previous.detailCursors.length).toBeGreaterThan(0);
    expect(previous.detailCursors.every((cursor) => cursor === null)).toBe(true);
    expect(evidenceAnchorBodies).toEqual([]);
    expect(page.url()).toBe(reportUrl);

    await page.getByLabel("Close details panel").click();
    await expect(page.getByLabel("Conversation details")).toBeHidden();
    await expect(page.getByRole("button", { name: "How long until I get my refund after returning?" })).toBeVisible();
  });

  test("All questions lists every question in a topic a page at a time, and a row opens its conversation in place", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const mocks = await installAudiencePulseMocks(page, { read: "completed" });
    const list = topicQuestionList(30);
    const opened = list[26];
    await installConversation(page, opened.conversationId, [
      { id: opened.messageId, role: "user", source: "customer", content: opened.question, createdAt: opened.askedAt },
    ]);

    await openPulse(page);
    const refundTopic = await expandTopic(page, "Refund timing");
    await refundTopic.getByRole("button", { name: "All 30 questions" }).click();
    const rows = refundTopic.getByRole("listitem").filter({ has: page.getByRole("button") });
    await expect(rows).toHaveCount(25);
    await expect(rows.first()).toHaveText(/Refund question 1.*Answered/);
    await expect(rows.nth(1)).toHaveText(/Refund question 2.*No answer/);
    const reportQuery = `reportGeneratedAt=${encodeURIComponent(nowIso)}`;
    expect(mocks.state.questionPageReads).toEqual([`/topics/${refundTopicId}/questions?${reportQuery}&offset=0`]);

    await refundTopic.getByRole("button", { name: "Show more" }).click();
    await expect(rows).toHaveCount(30);
    await expect(refundTopic.getByRole("button", { name: "Show more" })).toHaveCount(0);
    expect(mocks.state.questionPageReads.at(-1)).toBe(`/topics/${refundTopicId}/questions?${reportQuery}&offset=25`);

    await refundTopic.getByRole("button", { name: /Refund question 27\b/ }).click();
    await expect(page.locator(`[data-message-id="${opened.messageId}"]`)).toBeVisible();
    expect(page.url()).not.toContain(opened.conversationId);
    await page.getByLabel("Close details panel").click();
    await expect(page.getByLabel("Conversation details")).toBeHidden();
    await expect(rows).toHaveCount(30);

    await refundTopic.getByRole("button", { name: "Back to examples" }).click();
    await expect(refundTopic.getByRole("button", { name: "How long until I get my refund after returning?" })).toBeVisible();
  });

  test("a report saved without question lists asks for a refresh instead of listing a topic", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed", topicQuestions: "report_predates_question_lists" });

    await openPulse(page);
    const refundTopic = await expandTopic(page, "Refund timing");
    await refundTopic.getByRole("button", { name: "All 30 questions" }).click();

    await expect(refundTopic.getByText("Refresh the report to list every question.")).toBeVisible();
    await expect(refundTopic.getByRole("button", { name: "Show more" })).toHaveCount(0);
  });

  for (const [failure, message] of [
    ["report_changed", "This report has changed. Reload the page to see the new one."],
    ["topic_not_in_report", "This report has changed. Reload the page to see the new one."],
    ["forbidden", "You don’t have access to these conversations."],
  ] as const) {
    test(`a ${failure.replaceAll("_", " ")} answer says why the list is missing and offers no retry`, async ({ page }) => {
      await seedDashboardStorage(page);
      await installDashboardApiMocks(page);
      await installAudiencePulseMocks(page, { read: "completed", topicQuestions: failure });

      await openPulse(page);
      const refundTopic = await expandTopic(page, "Refund timing");
      await refundTopic.getByRole("button", { name: "All 30 questions" }).click();

      await expect(refundTopic.getByText(message)).toBeVisible();
      await expect(refundTopic.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await expect(refundTopic.getByRole("button", { name: "Show more" })).toHaveCount(0);
    });
  }

  test("the tiles show the window's counts against the previous 30 days, and an older report hides them", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const mocks = await installAudiencePulseMocks(page, { read: "completed", report: busyReport });

    await openPulse(page);
    const tiles = page.getByTestId("audience-pulse-tiles");
    await expect(tiles.getByTestId(/^audience-pulse-tile-/)).toHaveCount(3);
    await expect(page.getByTestId("audience-pulse-tile-questions")).toContainText("11,454");
    await expect(page.getByTestId("audience-pulse-tile-questions")).toContainText("+12% vs previous 30 days");
    await expect(page.getByTestId("audience-pulse-tile-answered")).toContainText("+3 pts vs previous 30 days");
    // The no-answer share's own change sits beside its legend line, in points and without the period.
    await expect(page.getByTestId("audience-pulse-tile-answered").getByRole("listitem").filter({ hasText: "No answer in your content" })).toContainText("−1 pt");

    mocks.state.report = { ...busyReport, previousPeriod: null };
    await page.reload();
    await expect(page.getByTestId("audience-pulse-tile-answered")).toContainText("Not enough data to compare");

    // A report saved before the whole-window counts existed: the fields are absent on the wire.
    mocks.state.report = { ...busyReport, totals: undefined, dailyVolume: undefined, previousPeriod: undefined };
    await page.reload();
    await expect(page.getByRole("heading", { name: "Topics" })).toBeVisible();
    await expect(page.getByTestId("audience-pulse-tiles")).toHaveCount(0);
    await expect(topicRow(page, "Class schedule and timetable")).toBeVisible();
  });

  test("filter chips narrow the topics to new, rising, or content to write", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed", report: busyReport });

    await openPulse(page);
    const rows = topicsSection(page).getByTestId("audience-pulse-topic-row");
    await expect(rows).toHaveCount(10);
    await topicsSection(page).getByRole("button", { name: "Show all 14" }).click();
    await expect(rows).toHaveCount(14);

    await topicsSection(page).getByRole("button", { name: /^New/ }).click();
    await expect(rows).toHaveCount(2);
    await expect(topicRow(page, "Getting to the retreat centre")).toBeVisible();
    await expect(topicRow(page, "Parking near the city studio")).toBeVisible();

    await topicsSection(page).getByRole("button", { name: /^Rising/ }).click();
    await expect(rows).toHaveCount(3);
    await expect(topicRow(page, "Retreat dates and availability")).toBeVisible();
    await expect(topicRow(page, "Teacher training")).toBeVisible();
    await expect(topicRow(page, "Online classes and replays")).toBeVisible();

    await topicsSection(page).getByRole("button", { name: /^Content to write/ }).click();
    await expect(rows).toHaveCount(7);
    await expect(topicRow(page, "Accommodation and rooms")).toBeVisible();

    await topicsSection(page).getByRole("button", { name: /^All/ }).click();
    await expect(rows).toHaveCount(10);
  });

  test("expanding a topic shows how it was answered, five examples, and Draft only when it is in the queue", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed", report: busyReport });

    await openPulse(page);
    const schedule = await expandTopic(page, "Class schedule and timetable");
    await expect(schedule.getByText("When classes run, at which studio, and with which teacher.")).toBeVisible();
    await expect(schedule.getByRole("img", { name: /^Assessed questions: Answered 1,626, No answer in your content 21/ })).toBeVisible();
    await expect(schedule.getByRole("listitem").filter({ has: page.getByRole("button") })).toHaveText([
      /What time is the Saturday morning vinyasa class\?.*asked 64×.*Answered/,
      /Ci sono lezioni la sera dopo le 19\?/,
      /Is the Thursday yin class still on in December\?.*Partly answered/,
      /Gibt es Kurse am Sonntagvormittag\?/,
      /Do you have lunchtime classes on weekdays\?/,
    ]);
    await expect(schedule.getByRole("button", { name: "Draft" })).toHaveCount(0);

    const travel = await expandTopic(page, "Getting to the retreat centre");
    await expect(travel.getByRole("button", { name: "Draft" })).toBeVisible();
  });

  test("a topic name in the queue reveals its row", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed", report: busyReport });

    await openPulse(page);
    await topicsSection(page).getByRole("button", { name: /^New/ }).click();
    await queueRow(page, "Visas and invitation letters for trainees")
      .getByRole("button", { name: "Visas and travel documents" })
      .click();

    const toggle = topicRow(page, "Visas and travel documents").getByRole("button", { name: "Visas and travel documents" });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toBeInViewport();
  });

  test("a saved document from Draft is recorded against its topic, and a failed record goes unnoticed", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const mocks = await installAudiencePulseMocks(page, { read: "completed" });
    const documentBodies: unknown[] = [];
    await page.route("**/backend/api/v1/document", async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      documentBodies.push(route.request().postDataJSON());
      await route.fulfill({ status: 201, json: { documentId: createdDocumentId, status: "pending" } });
    });

    await openPulse(page);
    await queueRow(page, "Explain refund timelines end-to-end").getByRole("button", { name: "Draft" }).click();
    const composer = page.getByRole("dialog", { name: "Add Document" });
    await expect(page.getByLabel("Title")).toHaveValue("Refund timelines: after approval, at the bank, and reconciliations");
    await composer.getByRole("button", { name: "Add Document" }).click();
    await expect(composer).toBeHidden();

    // The save waits for the link, so the composer closes only once it is recorded.
    expect(mocks.state.topicWrites).toEqual([
      { method: "POST", path: `/topics/${refundTopicId}/drafts`, body: { documentId: createdDocumentId } },
    ]);
    expect(documentBodies).toHaveLength(1);

    // The link is bookkeeping: when it fails, the saved document stands and nothing is shown.
    await page.route("**/backend/api/v1/quality/audience-pulse/topics/**", async (route) => {
      await route.fulfill({ status: 500, json: { error: { code: "INTERNAL", message: "boom" } } });
    });
    await openPulse(page);
    await queueRow(page, "Explain refund timelines end-to-end").getByRole("button", { name: "Draft" }).click();
    await composer.getByRole("button", { name: "Add Document" }).click();
    await expect(composer).toBeHidden();
    expect(documentBodies).toHaveLength(2);
    await expect(page.getByText(/Failed to save document/)).toHaveCount(0);
  });

  test("a report saved with legacy topic ids drafts without recording the topic and offers no Not for us", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const legacyReport: AudiencePulseHydratedReport = {
      ...completedReport,
      themes: [{ ...completedReport.themes[0], id: "theme-1" }],
      contentGaps: [{ ...completedReport.contentGaps[0], themeId: "theme-1" }],
      recommendations: [{ ...completedReport.recommendations[0], themeId: "theme-1" }],
    };
    const mocks = await installAudiencePulseMocks(page, { read: "completed", report: legacyReport });
    await page.route("**/backend/api/v1/document", async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      await route.fulfill({ status: 201, json: { documentId: createdDocumentId, status: "pending" } });
    });

    await openPulse(page);
    const refund = queueRow(page, "Explain refund timelines end-to-end");
    await expect(refund.getByRole("button", { name: "Draft" })).toBeVisible();
    await expect(refund.getByRole("button", { name: /^More for/ })).toHaveCount(0);

    await refund.getByRole("button", { name: "Draft" }).click();
    const composer = page.getByRole("dialog", { name: "Add Document" });
    await expect(page.getByLabel("Title")).toHaveValue("Refund timelines: after approval, at the bank, and reconciliations");
    await composer.getByRole("button", { name: "Add Document" }).click();
    await expect(composer).toBeHidden();
    expect(mocks.state.topicWrites).toEqual([]);
  });

  test("when every gap is marked not for us, the queue offers Restore and claims no empty period", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const dismissedAt = "2026-11-18T10:00:00.000Z";
    await installAudiencePulseMocks(page, {
      read: "completed",
      report: { ...quietReport, contentGaps: quietReport.contentGaps.map((gap) => ({ ...gap, dismissedAt })) },
    });

    await openPulse(page);
    await expect(queueSection(page).getByRole("button", { name: "1 not for us · Restore" })).toBeVisible();
    await expect(queueSection(page).getByText("No content gaps in this period.")).toHaveCount(0);
    await queueSection(page).getByRole("button", { name: "1 not for us · Restore" }).click();
    await expect(queueRow(page, "Parking and directions to the studio")).toBeVisible();
  });

  test("a topic with a saved draft says when it was added instead of offering Draft", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed", report: busyReport });

    await openPulse(page);
    const rooms = queueRow(page, "Room types and what's included");
    await expect(rooms.getByText(/^Added /)).toBeVisible();
    await expect(rooms.getByRole("button", { name: "Draft" })).toHaveCount(0);
  });

  test("Not for us takes a topic out of the queue until Undo or Restore brings it back", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const mocks = await installAudiencePulseMocks(page, { read: "completed", report: busyReport });

    await openPulse(page);
    const meals = queueRow(page, "Meals, allergies and dietary options");
    await expect(meals).toBeVisible();

    await meals.getByRole("button", { name: "More for Meals, allergies and dietary options" }).click();
    await page.getByRole("menuitem", { name: "Not for us" }).click();
    await expect(meals).toHaveCount(0);
    await expect(topicRow(page, "Food and dietary needs")).toBeVisible();
    await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
    await expect(meals).toBeVisible();
    await expect.poll(() => mocks.state.topicWrites.map((write) => `${write.method} ${write.path}`)).toEqual([
      `PUT /topics/${fixtureTopicId("food")}/dismissal`,
      `DELETE /topics/${fixtureTopicId("food")}/dismissal`,
    ]);

    await meals.getByRole("button", { name: "More for Meals, allergies and dietary options" }).click();
    await page.getByRole("menuitem", { name: "Not for us" }).click();
    await expect(meals).toHaveCount(0);
    await queueSection(page).getByRole("button", { name: "1 not for us · Restore" }).click();
    await expect(meals).toBeVisible();
    await expect.poll(() => mocks.state.topicWrites).toHaveLength(4);
  });

  test("a teammate who cannot manage the workspace sees the queue without Draft or Not for us", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed", report: busyReport, role: "member" });

    await openPulse(page);
    const travel = queueRow(page, "Directions and transfers to the retreat centre");
    await expect(travel).toBeVisible();
    await expect(travel.getByRole("button", { name: "Draft" })).toHaveCount(0);
    await expect(travel.getByRole("button", { name: /^More for/ })).toHaveCount(0);
  });

  test("a quiet month shows counts under the sample floor and no channel breakdown", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, { read: "completed", report: quietReport });

    await openPulse(page);
    // 38 questions is under the floor: no change is shown; answered reads as a count of its 37 assessed.
    const prices = topicRow(page, "Prices and memberships");
    await expect(prices).toContainText("32 of 37 · 1 no answer");
    await expect(prices).not.toContainText(/[+−]\d/);
    const schedule = topicRow(page, "Class schedule and timetable");
    await expect(schedule).toContainText("of 5");
    await expect(topicRow(page, "Parking and getting to the studio")).toContainText("New");
    await expect(page.getByRole("heading", { name: "By channel" })).toHaveCount(0);
    await expect(queueRow(page, "Parking and directions to the studio")).toBeVisible();
  });

  test("topics read as new only after the first census", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    const mocks = await installAudiencePulseMocks(page, { read: "completed", report: quietReport });

    await openPulse(page);
    await expect(topicsSection(page).getByRole("button", { name: /^New\s*1$/ })).toBeVisible();

    mocks.state.report = { ...quietReport, isFirstCensus: true };
    await page.reload();
    await expect(page.getByRole("heading", { name: "Topics" })).toBeVisible();
    // A filter with nothing in it is not offered.
    await expect(topicsSection(page).getByRole("button", { name: /^New/ })).toHaveCount(0);
  });

  test("a topic from an API without answer summaries shows its questions but no answered figures", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);
    await installAudiencePulseMocks(page, {
      read: "completed",
      report: { ...completedReport, themes: [{ ...completedReport.themes[0], answers: null }] },
    });

    await openPulse(page);
    const detail = await expandTopic(page, "Refund timing");
    await expect(detail.getByText(completedReport.themes[0].description)).toBeVisible();
    await expect(detail.getByRole("img", { name: /^Answered/ })).toHaveCount(0);
    await expect(detail.getByRole("button", { name: /How long until I get my refund after returning\?/ })).toBeVisible();
  });

  test("ungrouped majority notice appears when most questions were not grouped into a topic", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);

    const highUnclassifiedReport = {
      ...completedReport,
      unclassifiedQuestionCount: 150, // 150 > 240 / 2 = 120
    };

    await page.route("**/backend/api/v1/quality/audience-pulse", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ kind: "completed", report: highUnclassifiedReport }) });
        return;
      }
      await route.fallback();
    });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);

    await expect(topicsSection(page)).toContainText("150 of 240 questions not grouped");
  });

  test("a period with nothing processed yet says so instead of claiming there are no themes", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);

    // Every question counted, none facet-ready: historical traffic predating extraction, or a
    // backfill still draining. Reporting "no recurring themes" here would describe the audience
    // when the truth is that nothing has been computed.
    const awaitingReport = {
      ...completedReport,
      coverage: { populationSize: 104, sampleSize: 104, sampled: false, facetReadyQuestionCount: 0 },
      summary: undefined,
      themes: [],
      recommendations: [],
      contentGaps: [],
      unclassifiedQuestionCount: 104,
    };

    await page.route("**/backend/api/v1/quality/audience-pulse", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ kind: "completed", report: awaitingReport }) });
        return;
      }
      await route.fallback();
    });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);

    await expect(page.getByText(/Topic analysis is still being prepared/)).toBeVisible();
    await expect(page.getByText(/Topics appear here once the questions/)).toBeVisible();
    // The ungrouped warning must not fire: 104 of 104 unclassified is a progress state here, not
    // a finding about the audience.
    await expect(page.getByText(/questions not grouped/)).toHaveCount(0);
    await expect(page.getByText(/did not identify any recurring themes/)).toHaveCount(0);
  });

  test("partially processed period says how much of it the topics cover", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);

    const partialReport = {
      ...completedReport,
      coverage: { populationSize: 240, sampleSize: 240, sampled: false, facetReadyQuestionCount: 90 },
    };

    await page.route("**/backend/api/v1/quality/audience-pulse", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ kind: "completed", report: partialReport }) });
        return;
      }
      await route.fallback();
    });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);

    await expect(page.getByText(/Processed 90 of 240 questions so far/)).toBeVisible();
  });

  test("legacy sampled reports do not render as in-progress facet processing", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);

    const sampledReport = {
      ...completedReport,
      coverage: { populationSize: 240, sampleSize: 80, sampled: true, facetReadyQuestionCount: 80 },
      unclassifiedQuestionCount: 150,
    };

    await page.route("**/backend/api/v1/quality/audience-pulse", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ kind: "completed", report: sampledReport }) });
        return;
      }
      await route.fallback();
    });

    await page.goto(`/w/${workspaceKey}/quality?view=audience-pulse`);

    await expect(page.getByText(/Read 80 of 240 questions\./)).toBeVisible();
    await expect(page.getByText(/questions so far/)).toHaveCount(0);
    await expect(topicsSection(page)).toContainText("150 of 80 questions not grouped");
  });

  test("a seed keyed to a different workspace is discarded and never leaks into the composer", async ({ page }) => {
    await seedDashboardStorage(page);
    await installDashboardApiMocks(page);

    await page.goto(`/w/${workspaceKey}/knowledge`);
    await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();

    // Plant a mismatched seed and then navigate back to Documents with the
    // handoff anchor. The consume path must clear it and not open the composer.
    await page.evaluate(({ accountId, wrongWorkspaceId }) => {
      window.sessionStorage.setItem(
        "radioso.audiencePulseDraftSeed",
        JSON.stringify({
          accountId,
          workspaceId: wrongWorkspaceId,
          title: "Should not appear",
          questions: ["Should not appear"],
          writtenAt: new Date().toISOString(),
        }),
      );
    }, { accountId, wrongWorkspaceId: "different-workspace" });

    await page.goto(`/w/${workspaceKey}/knowledge?anchor=audience-pulse-draft`);
    await expect(page.getByRole("heading", { name: "Documents" })).toBeVisible();

    // The seed was cleared by the mismatch guard and never appears in the UI.
    const remaining = await page.evaluate(() => window.sessionStorage.getItem("radioso.audiencePulseDraftSeed"));
    expect(remaining).toBeNull();
    await expect(page.getByText("Should not appear")).toHaveCount(0);
  });
});
